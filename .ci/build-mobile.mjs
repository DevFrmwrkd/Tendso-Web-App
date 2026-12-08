#!/usr/bin/env node
// Run the existing preview + Android + iOS scripts without cross-drive Metro inputs.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupProjection, createProjection, crossDrive, verifyProjection } from './build-next.mjs';
import { localCheckEnvironment } from './verify-local.mjs';

const git = (repo, args) => execFileSync('git', ['--no-replace-objects', '-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
const below = (root, child) => { const path = relative(root, child); return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path); };
const ROOT_RECIPES = {
  'mobile:bundle': 'npm run check:mobile-preview && npm run bundle:check --workspace apps/mobile --',
  'check:mobile-preview': 'node scripts/build-affiliate-page-preview.cjs --check',
};
const APP_RECIPES = {
  'bundle:check': 'npm run bundle:android && npm run bundle:ios',
  'bundle:android': 'expo export --platform android --output-dir dist/android',
  'bundle:ios': 'expo export --platform ios --output-dir dist/ios',
};
const MAX_IDENTITY_FILE_BYTES = 512 * 1024 * 1024;
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_ASSETS = 2048;
// Review these anchors with intentional app changes. Router fallback alone must
// never satisfy a successful export; each anchor also has to exist in this source.
export const MOBILE_BUNDLE_MARKERS = Object.freeze([
  { label: 'photo route', source: 'apps/mobile/app/(app)/submit/photos.tsx', text: 'Show us the shop' },
  { label: 'creator preview', source: 'apps/mobile/generated/creatorPagePreview.ts', text: 'Creator page preview' },
  { label: 'app fonts', source: 'apps/mobile/app/_layout.tsx', text: 'GoogleSansFlex' },
]);

export function guardMobileRecipes(rootManifest, appManifest) {
  for (const [label, manifest, recipes] of [['root', rootManifest, ROOT_RECIPES], ['mobile', appManifest, APP_RECIPES]]) {
    for (const [name, command] of Object.entries(recipes)) {
      if (manifest.scripts?.[name] !== command) throw Error('Review local mobile verification: ' + label + ' ' + name + ' recipe changed.');
      for (const prefix of ['pre', 'post']) {
        if (Object.hasOwn(manifest.scripts, prefix + name)) throw Error('Review local mobile verification: unexpected lifecycle ' + label + ' ' + prefix + name + '.');
      }
    }
  }
}

export function mobileModuleDirectories(repo) {
  const result = [];
  for (let directory = resolve(repo, 'apps/mobile'); below(repo, directory); directory = dirname(directory)) {
    const installed = join(directory, 'node_modules');
    if (existsSync(installed)) result.push({ path: realpathSync(installed), relative: relative(repo, directory) });
    if (directory === repo) break;
  }
  if (!result.some(item => item.relative === join('apps', 'mobile')) || !result.some(item => item.relative === '')) {
    throw Error('Install the frozen root and mobile workspace dependencies before bundling.');
  }
  return result;
}

export function bindMobileBins(projection, modules) {
  for (const item of modules) {
    const source = join(item.path, '.bin');
    if (!existsSync(source)) continue;
    const target = resolve(projection.root, item.relative, 'node_modules/.bin');
    if (!below(projection.root, target) || existsSync(target)) throw Error('Unexpected mobile executable view in projection.');
    symlinkSync(realpathSync(source), target, 'junction');
    projection.links.push(target);
  }
}

function boundedLimit(value, maximum, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw Error('Invalid mobile identity ' + label + ' bound.');
  return value;
}

function regularFile(root, name, label) {
  if (typeof name !== 'string' || !name || isAbsolute(name) || win32.isAbsolute(name)) throw Error(label + ' must stay within its platform export.');
  const filename = resolve(root, name);
  if (!below(root, filename) || !lstatSync(filename).isFile() || !below(root, realpathSync(filename))) {
    throw Error(label + ' must be a regular file inside its platform export.');
  }
  return filename;
}

function scanIdentityFile(filename, markers, maxBytes) {
  const info = lstatSync(filename);
  if (!info.isFile() || info.size < 1 || info.size > maxBytes) throw Error('Mobile identity file exceeds its reviewed regular-file byte bound: ' + basename(filename));
  const needles = markers.flatMap(marker => ['utf8', 'utf16le'].map(encoding => ({ label: marker.label, encoding, bytes: Buffer.from(marker.text, encoding) })));
  const overlap = Math.max(0, ...needles.map(needle => needle.bytes.length - 1));
  const found = new Map(markers.map(marker => [marker.label, new Set()]));
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(65536);
  const descriptor = openSync(filename, 'r');
  let tail = Buffer.alloc(0), total = 0;
  try {
    let length;
    while ((length = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      total += length;
      if (total > maxBytes) throw Error('Mobile identity file grew beyond its reviewed byte bound.');
      const chunk = buffer.subarray(0, length);
      hash.update(chunk);
      const joined = tail.length ? Buffer.concat([tail, chunk]) : chunk;
      for (const needle of needles) if (joined.includes(needle.bytes)) found.get(needle.label).add(needle.encoding);
      // Copy the short tail: the next read overwrites the reusable input buffer.
      tail = Buffer.from(joined.subarray(Math.max(0, joined.length - overlap)));
    }
  } finally { closeSync(descriptor); }
  if (total !== info.size) throw Error('Mobile identity file size changed while it was being verified.');
  return { bytes: total, sha256: hash.digest('hex'),
    markers: markers.map(marker => ({ label: marker.label, encodings: [...found.get(marker.label)].sort() })) };
}

export function verifyMobileArtifacts(repository, limits = {}) {
  const maxBytes = boundedLimit(limits.maxFileBytes ?? MAX_IDENTITY_FILE_BYTES, MAX_IDENTITY_FILE_BYTES, 'file');
  const maxMetadata = boundedLimit(limits.maxMetadataBytes ?? MAX_METADATA_BYTES, MAX_METADATA_BYTES, 'metadata');
  const repo = realpathSync(repository);
  const sources = MOBILE_BUNDLE_MARKERS.map(marker => {
    const filename = regularFile(repo, marker.source, 'Reviewed mobile identity source');
    const scan = scanIdentityFile(filename, [marker], maxBytes);
    if (!scan.markers[0].encodings.length) throw Error('Review mobile bundle identity: ' + marker.label + ' is no longer present in ' + marker.source + '.');
    return { label: marker.label, source: marker.source, sha256: scan.sha256 };
  });
  const platforms = [];
  for (const platform of ['android', 'ios']) {
    // The contributor checkout may use an existing ignored dist forwarding
    // junction. Containment is relative to the resolved platform output root.
    const output = realpathSync(resolve(repo, 'apps/mobile/dist', platform));
    const metadataFile = regularFile(output, 'metadata.json', 'Mobile ' + platform + ' metadata');
    if (lstatSync(metadataFile).size > maxMetadata) throw Error('Mobile export metadata exceeds its reviewed byte bound.');
    const metadataBytes = readFileSync(metadataFile);
    if (metadataBytes.length > maxMetadata) throw Error('Mobile export metadata grew beyond its reviewed byte bound.');
    const metadata = JSON.parse(metadataBytes.toString('utf8'));
    if (metadata.version !== 0 || metadata.bundler !== 'metro' || !metadata.fileMetadata
      || JSON.stringify(Object.keys(metadata.fileMetadata).sort()) !== JSON.stringify([platform])) {
      throw Error('Mobile ' + platform + ' export metadata does not describe the requested Metro platform.');
    }
    const entry = metadata.fileMetadata[platform];
    if (!entry || !Array.isArray(entry.assets) || entry.assets.length > MAX_ASSETS
      || !['.hbc', '.js'].includes(extname(entry.bundle ?? '').toLowerCase())) throw Error('Invalid mobile ' + platform + ' bundle metadata.');
    const bundle = regularFile(output, entry.bundle, 'Mobile ' + platform + ' bundle');
    const scan = scanIdentityFile(bundle, MOBILE_BUNDLE_MARKERS, maxBytes);
    const missing = scan.markers.filter(marker => !marker.encodings.length).map(marker => marker.label);
    if (missing.length) throw Error('Mobile ' + platform + ' bundle is missing reviewed app content: ' + missing.join(', ') + '. An empty router export is not valid verification.');
    let fontAssets = 0;
    for (const asset of entry.assets) {
      if (!asset || typeof asset.ext !== 'string') throw Error('Invalid mobile ' + platform + ' asset metadata.');
      const assetFile = regularFile(output, asset.path, 'Mobile ' + platform + ' asset');
      const size = lstatSync(assetFile).size;
      if (size < 1 || size > maxBytes) throw Error('Mobile asset exceeds its reviewed regular-file byte bound.');
      if (['ttf', 'otf'].includes(asset.ext.toLowerCase())) fontAssets++;
    }
    if (!fontAssets) throw Error('Mobile ' + platform + ' export is missing its application font assets.');
    platforms.push({ platform, bundle: relative(output, bundle).split(sep).join('/'),
      metadataSha256: createHash('sha256').update(metadataBytes).digest('hex'),
      ...scan, assetCount: entry.assets.length, fontAssetCount: fontAssets });
  }
  return { verified: true, sourceMarkers: sources, platforms };
}

function cleanHead(repo, sha) {
  if (git(repo, ['rev-parse', 'HEAD']).trim() !== sha || git(repo, ['status', '--porcelain', '--untracked-files=normal']).trim()) {
    throw Error('Mobile verification requires an unchanged clean committed checkout.');
  }
}

export function buildMobile(environment = process.env) {
  const repo = realpathSync(git(process.cwd(), ['rev-parse', '--show-toplevel']).trim());
  const sha = git(repo, ['rev-parse', 'HEAD']).trim();
  cleanHead(repo, sha);
  const app = join(repo, 'apps/mobile');
  guardMobileRecipes(JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')),
    JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')));
  const require = createRequire(join(app, 'package.json'));
  const expo = realpathSync(require.resolve('expo/package.json'));
  const modules = mobileModuleDirectories(repo);
  const env = { ...localCheckEnvironment(repo, environment), CI: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1',
    EXPO_PUBLIC_CONVEX_URL: 'https://placeholder.convex.cloud',
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_bG9jYWwtY2kuaW52YWxpZCQ' };
  let projection, result, bundleIdentity, identityFailure;
  try {
    let cwd = repo;
    if (crossDrive(app, expo)) {
      projection = createProjection(repo, sha, modules);
      bindMobileBins(projection, modules);
      cwd = projection.root;
      console.log('[local mobile build] Exact tracked ' + sha + ' projected onto the installed dependency drive.');
    }
    // Fixed npm command preserves the reviewed preview check, then Android && iOS.
    result = spawnSync('npm', ['run', 'mobile:bundle'], { cwd, env, stdio: 'inherit', windowsHide: true,
      shell: process.platform === 'win32' });
    if (result.error) throw result.error;
    if (result.status === 0 && !result.signal) {
      try { bundleIdentity = verifyMobileArtifacts(cwd); }
      catch (error) { identityFailure = error; }
    }
    if (projection) {
      verifyProjection(projection);
      const receipt = join(projection.cache, basename(projection.root) + '.mobile.proof.json');
      writeFileSync(receipt, JSON.stringify({ sha, sourceFiles: projection.files, materialization: projection.materialization,
        sourceUnchanged: true, exportExitCode: result.status, exitCode: identityFailure || result.signal ? 1 : result.status,
        signal: result.signal, bundleIdentity: bundleIdentity ?? { verified: false, error: identityFailure?.message ?? 'Exports did not complete.' } }, null, 2), { flag: 'wx' });
      console.log('[local mobile build] Source proof: ' + receipt);
    }
    cleanHead(repo, sha);
    if (identityFailure) throw identityFailure;
    if (bundleIdentity) console.log('[local mobile build] Verified actual app content in both bundles: ' +
      bundleIdentity.platforms.map(item => item.platform + ' ' + item.bytes + ' bytes').join(', ') + '.');
  } finally {
    try { cleanHead(repo, sha); } finally { if (projection) cleanupProjection(projection); }
  }
  return result.signal ? 1 : result.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw Error('Usage: node .ci/build-mobile.mjs');
    process.exitCode = buildMobile();
  } catch (error) { console.error('Local mobile bundle could not complete: ' + error.message); process.exitCode = 1; }
}
