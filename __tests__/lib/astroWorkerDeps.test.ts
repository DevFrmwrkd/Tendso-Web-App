/**
 * The website builder must have every package its worker needs on Vercel.
 *
 * Vercel installs astro-site-template through the root `npm run build`, and
 * npm passes the root .npmrc settings (legacy-peer-deps) down to that nested
 * install. Peer dependencies are then dropped, so a package that is only a
 * peer, as `vite` was, is missing in production but present in a plain install.
 *
 * This runs the same nested install as a dry lockfile update: no downloads, no
 * node_modules. It then checks the resulting tree from the worker's imports.
 */
import { execFile, execSync } from 'child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { builtinModules } from 'module';
import os from 'os';
import path from 'path';
import { buildAstroSite } from '@/lib/astro-builder';
import { studioDraftContent } from '@/lib/studioDraftContent';

jest.mock('child_process', () => ({ ...jest.requireActual('child_process'), execFile: jest.fn() }));

type LockPackage = {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};
type Lock = { packages: Record<string, LockPackage> };

// Astro loads zod-to-ts only to write types for content collections, which the template does not have.
const UNUSED_PEERS = new Set(['node_modules/zod-to-ts > typescript']);

const ROOT = process.cwd();
const TEMPLATE = 'astro-site-template';
const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

/** The template's dependency tree after the install step of the root build. */
function installedTree(): Lock {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astro-worker-deps-'));
    try {
        const install = (readJson(path.join(ROOT, 'package.json')).scripts.build as string).split(' && cd ..')[0];
        expect(install).toBe(`cd ${TEMPLATE} && npm install --omit=dev`);
        mkdirSync(path.join(dir, TEMPLATE));
        copyFileSync(path.join(ROOT, '.npmrc'), path.join(dir, '.npmrc'));
        copyFileSync(path.join(ROOT, TEMPLATE, 'package.json'), path.join(dir, TEMPLATE, 'package.json'));
        writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
            name: 'deploy', private: true, scripts: { build: `${install} --package-lock-only --offline --no-audit --no-fund` },
        }));

        // npm may download the bundled wasm fallbacks just to read their contents. No real host uses them.
        const lockFile = path.join(dir, TEMPLATE, 'package-lock.json');
        const lock: Lock = readJson(path.join(ROOT, TEMPLATE, 'package-lock.json'));
        for (const [key, pkg] of Object.entries(lock.packages)) {
            if (key.includes('wasm32')) delete lock.packages[key];
            for (const name of Object.keys(pkg.optionalDependencies ?? {})) {
                if (name.includes('wasm32')) delete pkg.optionalDependencies![name];
            }
        }
        writeFileSync(lockFile, JSON.stringify(lock));

        // Only the copied .npmrc may set npm options, not the npm run that started jest.
        const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name)));
        execSync('npm run build', {
            cwd: dir, stdio: 'pipe', timeout: 60_000,
            env: { ...env, npm_config_cache: path.join(dir, 'cache') } as unknown as NodeJS.ProcessEnv,
        });
        return readJson(lockFile);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/** Finds a package the way Node does: nearest node_modules first, then upwards. */
function resolve(lock: Lock, from: string, name: string): string | null {
    for (let base = from; ;) {
        const key = `${base ? `${base}/` : ''}node_modules/${name}`;
        if (lock.packages[key]) return key;
        if (!base) return null;
        const parent = base.lastIndexOf('/node_modules/');
        base = parent < 0 ? '' : base.slice(0, parent);
    }
}

it('installs every package build-worker.mjs needs under the root npm settings', () => {
    const worker = readFileSync(path.join(ROOT, TEMPLATE, 'build-worker.mjs'), 'utf8');
    const imports = [...worker.matchAll(/^import .* from '([^'.][^']*)'/gm)]
        .map(([, id]) => id.split('/').slice(0, id.startsWith('@') ? 2 : 1).join('/'))
        .filter((id) => !id.startsWith('node:') && !builtinModules.includes(id));
    expect(imports).toEqual(expect.arrayContaining(['astro', '@tailwindcss/vite']));

    const lock = installedTree();
    const missing: string[] = [];
    const seen = new Set<string>();
    const queue = imports.map((name) => ({ from: '', name }));
    while (queue.length) {
        const { from, name } = queue.pop()!;
        const key = resolve(lock, from, name);
        if (!key) {
            missing.push(`${name} (needed by ${from || 'build-worker.mjs'})`);
            continue;
        }
        if (seen.has(key)) continue;
        seen.add(key);
        const pkg = lock.packages[key];
        const peers = Object.keys(pkg.peerDependencies ?? {}).filter((peer) =>
            !pkg.peerDependenciesMeta?.[peer]?.optional && !UNUSED_PEERS.has(`${key} > ${peer}`));
        for (const next of [...Object.keys(pkg.dependencies ?? {}), ...peers]) queue.push({ from: key, name: next });
    }
    expect(missing).toEqual([]);
}, 90_000);

it('gives the worker a writable home folder', async () => {
    let home: string | undefined;
    (execFile as unknown as jest.Mock).mockImplementation((_node, [, astroDir], options, done) => {
        home = options.env.HOME;
        mkdirSync(path.join(astroDir, 'dist'));
        writeFileSync(path.join(astroDir, 'dist', 'index.html'), '<html></html>');
        done(null, { stdout: 'ASTRO_BUILD_SUCCESS' });
    });
    const content = studioDraftContent(
        { heroHeadline: 'Clear advice', aboutDescription: 'A real office.' },
        { businessName: 'Test Office', businessType: 'Law Office', city: 'Makati', address: '1 Main St', coordinates: { lat: 14.55, lng: 121.02 } },
    );
    await buildAstroSite(content as never, { heroStyle: 'services:AS' }, []);
    expect(home).toBe(os.tmpdir());
}, 60_000);
