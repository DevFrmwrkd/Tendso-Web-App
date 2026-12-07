#!/usr/bin/env node
// Run the existing preview + Android + iOS scripts without cross-drive Metro inputs.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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
  let projection, result;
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
    if (projection) {
      verifyProjection(projection);
      const receipt = join(projection.cache, basename(projection.root) + '.mobile.proof.json');
      writeFileSync(receipt, JSON.stringify({ sha, sourceFiles: projection.files, materialization: projection.materialization,
        sourceUnchanged: true, exitCode: result.status, signal: result.signal }, null, 2), { flag: 'wx' });
      console.log('[local mobile build] Source proof: ' + receipt);
    }
    cleanHead(repo, sha);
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

