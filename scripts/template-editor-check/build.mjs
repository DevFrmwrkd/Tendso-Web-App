/** One real Astro build of every requested design and page version, in a scratch folder. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

export class CheckError extends Error {}

const INSTALL = 'Run `npm ci --omit=dev` in astro-site-template, then run this check again.';
const INLINE_STYLES = "inlineStylesheets: 'always'";
const BUILD_LIMIT_MS = 10 * 60_000;

const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));

/** The page is only the page customers get if it is built with the locked packages. */
export async function checkAstroPackages(modules, lockFile) {
  const { packages } = await readJson(lockFile), wrong = [];
  await Promise.all(Object.entries(packages).map(async ([location, locked]) => {
    // Optional packages are per platform; peers are absent from the production install.
    if (!location || locked.dev || locked.optional || locked.devOptional || locked.peer) return;
    const installed = await readJson(path.join(modules, location.replace(/^node_modules\//, ''), 'package.json')).catch(() => null);
    if (installed?.version !== locked.version) wrong.push(`${location.replace(/^node_modules\//, '')} (locked ${locked.version}, ${installed ? `installed ${installed.version}` : 'not installed'})`);
  }));
  if (!wrong.length) return;
  const more = wrong.length > 3 ? ` and ${wrong.length - 3} more` : '';
  throw new CheckError(`The Astro template packages do not match astro-site-template/package-lock.json: ${wrong.sort().slice(0, 3).join(', ')}${more}. ${INSTALL}`);
}

/** The build worker as shipped, except that shared CSS stays in shared files. Inlined, the output is over 600 MB. */
export function sharedStylesWorker(source) {
  if (source.split(INLINE_STYLES).length !== 2) throw new CheckError(`astro-site-template/build-worker.mjs no longer has exactly one "${INLINE_STYLES}". Update scripts/template-editor-check/build.mjs.`);
  return source.replace(INLINE_STYLES, "inlineStylesheets: 'never'");
}

/** `business:CA` -> the wrapper import line in the production router. */
export function routerImports(router, codes) {
  return codes.map(code => {
    const letter = code.split(':')[1];
    const match = router.match(new RegExp(`import (Page${letter}) from '\\.\\./([^']+)';`));
    if (!match) throw new CheckError(`astro-site-template/src/pages/index.astro does not import a page for ${code}.`);
    return { code, name: match[1], file: match[2] };
  });
}

export const pageFolder = code => code.replace(':', '-');

/** Import the whole catalog for a result that counts: production ships the CSS of every design on every page. */
export function routeSource(imports, pages) {
  return `---
import versions from '../../data/versions.json';
${imports.map(({ name, file }) => `import ${name} from '../../${file}';`).join('\n')}
export function getStaticPaths() {
  return ${JSON.stringify(pages)}.map(([code, version]) => ({ params: { design: code.replace(':', '-'), version }, props: { code, version } }));
}
const { code, version } = Astro.props;
const base = (versions as any)[version];
const data = { ...base, customizations: { heroStyle: code }, layout: { ...base.layout, fontPairing: code.startsWith('business:') ? 'auto' : 'modern' } };
---
${imports.map(({ code, name }) => `{code === '${code}' && <${name} siteData={data} />}`).join('\n')}
`;
}

async function runWorker(worker, folder) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, folder], {
      cwd: folder, windowsHide: true, timeout: BUILD_LIMIT_MS, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' },
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-4000); });
    child.once('error', reject);
    child.once('close', (status, signal) => status === 0 ? resolve()
      : reject(new CheckError(`The Astro build ${signal ? `was stopped (${signal}); the limit is ${BUILD_LIMIT_MS / 60_000} minutes` : `failed with exit code ${status}`}.\n${output}`)));
  });
}

/** Builds into `scratch/site` and returns the folder holding `<design>/<version>/index.html`. */
export async function buildPages({ root, modules, scratch, codes, pages, versions }) {
  const astro = path.join(root, 'astro-site-template'), site = path.join(scratch, 'site');
  const router = await fs.readFile(path.join(astro, 'src/pages/index.astro'), 'utf8');
  await fs.cp(path.join(astro, 'src'), path.join(site, 'src'), { recursive: true });
  // The shipped page and its data are a real submission; neither belongs in this build.
  await fs.rm(path.join(site, 'src/pages'), { recursive: true });
  await fs.rm(path.join(site, 'src/data'), { recursive: true });
  await fs.mkdir(path.join(site, 'src/pages/[design]'), { recursive: true });
  await fs.mkdir(path.join(site, 'src/data'));
  await fs.writeFile(path.join(site, 'src/data/versions.json'), JSON.stringify(versions));
  await fs.writeFile(path.join(site, 'src/pages/[design]/[version].astro'), routeSource(routerImports(router, codes), pages));
  await fs.writeFile(path.join(site, 'package.json'), '{"type":"module","private":true}\n');
  const worker = path.join(site, 'build-worker.mjs');
  await fs.writeFile(worker, sharedStylesWorker(await fs.readFile(path.join(astro, 'build-worker.mjs'), 'utf8')));
  await fs.symlink(modules, path.join(site, 'node_modules'), 'junction');
  await runWorker(worker, site);
  return path.join(site, 'dist');
}

/** Removes the link to the installed packages first, so nothing can follow it into them. */
export async function removeScratch(scratch) {
  const link = path.join(scratch, 'site/node_modules');
  if (await fs.lstat(link).catch(() => null)) await fs.unlink(link);
  if (await fs.lstat(link).catch(() => null)) throw new Error(`Could not unlink ${link}; remove that link by hand before deleting ${scratch}.`);
  await fs.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
