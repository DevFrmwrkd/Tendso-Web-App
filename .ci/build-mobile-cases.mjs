import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { bindMobileBins, guardMobileRecipes, mobileModuleDirectories } from './build-mobile.mjs';
import { cleanupProjection, createProjection, verifyProjection } from './build-next.mjs';

const helper = fileURLToPath(new URL('./build-mobile.mjs', import.meta.url));
const rootScripts = { 'mobile:bundle': 'npm run check:mobile-preview && npm run bundle:check --workspace apps/mobile --',
  'check:mobile-preview': 'node scripts/build-affiliate-page-preview.cjs --check' };
const appScripts = { 'bundle:check': 'npm run bundle:android && npm run bundle:ios',
  'bundle:android': 'expo export --platform android --output-dir dist/android',
  'bundle:ios': 'expo export --platform ios --output-dir dist/ios' };
function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const repo = fs.mkdtempSync(path.join(parent, 'tendso-mobile-wrapper-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(repo)), parent);
    assert.ok(path.basename(repo).startsWith('tendso-mobile-wrapper-'));
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 3 });
  });
  const app = path.join(repo, 'apps/mobile');
  const shared = path.join(repo, 'packages/shared');
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.mkdirSync(shared, { recursive: true });
  fs.mkdirSync(path.join(app, 'node_modules/expo/bin'), { recursive: true });
  fs.mkdirSync(path.join(app, 'node_modules/.bin'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'node_modules/.bin'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'node_modules/@tendso'), { recursive: true });
  const write = (file, data) => fs.writeFileSync(path.join(repo, file), data);
  write('package.json', JSON.stringify({ name: 'mobile-wrapper-root', private: true, workspaces: ['apps/mobile', 'packages/*'], scripts: rootScripts }));
  write('apps/mobile/package.json', JSON.stringify({ name: 'mobile-wrapper-app', private: true, scripts: appScripts }));
  write('packages/shared/package.json', JSON.stringify({ name: '@tendso/shared', main: 'index.js' }));
  write('packages/shared/index.js', 'module.exports="current committed shared source";');
  fs.symlinkSync(shared, path.join(repo, 'node_modules/@tendso/shared'), 'junction');
  for (const [folder, version] of [['node_modules/react', '19.2.3'], ['apps/mobile/node_modules/react', '19.1.0']]) {
    fs.mkdirSync(path.join(repo, folder));
    write(folder + '/package.json', JSON.stringify({ name: 'react', version }));
  }
  write('apps/mobile/node_modules/expo/package.json', JSON.stringify({ name: 'expo', bin: { expo: 'bin/cli.js' } }));
  const cli = path.join(app, 'node_modules/expo/bin/cli.js');
  write('apps/mobile/node_modules/expo/bin/cli.js', `const fs=require('node:fs'),path=require('node:path');
const args=process.argv.slice(2),platform=args[args.indexOf('--platform')+1],root=path.resolve(process.cwd(),'../..');
fs.appendFileSync(path.join(root,'events.log'),JSON.stringify({platform,args,cwd:process.cwd(),dotenv:process.env.EXPO_NO_DOTENV,telemetry:process.env.EXPO_NO_TELEMETRY,url:process.env.EXPO_PUBLIC_CONVEX_URL})+'\\n');
if(process.env.MOBILE_FIXTURE_CHANGE_SOURCE==='1')fs.writeFileSync(path.join(root,'source.txt'),'changed');
if(platform==='android'&&process.env.MOBILE_FIXTURE_FAIL_ANDROID==='1')process.exit(17);
fs.mkdirSync(path.join('dist',platform),{recursive:true});fs.writeFileSync(path.join('dist',platform,'fixture'),'local');`);
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(app, 'node_modules/.bin/expo.cmd'), `@echo off\r\n"${process.execPath}" "${cli}" %*\r\n`);
  } else {
    fs.writeFileSync(path.join(app, 'node_modules/.bin/expo'), `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`, { mode: 0o755 });
  }
  write('scripts/build-affiliate-page-preview.cjs', `require('node:fs').appendFileSync('events.log',JSON.stringify({phase:'preview',args:process.argv.slice(2)})+'\\n');`);
  write('source.txt', 'committed');
  write('.gitignore', 'node_modules/\n**/node_modules/\n**/dist/\nevents.log\nshould-not-run\n.env.local\n');
  const git = args => execFileSync('git', ['--no-replace-objects', '-C', repo, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  git(['init', '-q']); git(['config', 'user.name', 'Mobile bundle fixture']); git(['config', 'user.email', 'mobile-fixture@example.invalid']);
  git(['config', 'core.autocrlf', 'false']); git(['add', '.']); git(['commit', '-qm', 'reviewed mobile commands']);
  return { repo: fs.realpathSync(repo), app: fs.realpathSync(app), git, sha: git(['rev-parse', 'HEAD']) };
}
const run = (current, environment = {}) => spawnSync(process.execPath, [helper], { cwd: current.repo, encoding: 'utf8',
  windowsHide: true, env: { ...process.env, ...environment } });
const events = current => fs.readFileSync(path.join(current.repo, 'events.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));

test('every root/app mobile recipe and implicit lifecycle addition requires review', () => {
  guardMobileRecipes({ scripts: rootScripts }, { scripts: appScripts });
  for (const [side, scripts] of [['root', rootScripts], ['app', appScripts]]) {
    for (const name of Object.keys(scripts)) {
      const manifests = [{ scripts: { ...rootScripts } }, { scripts: { ...appScripts } }];
      manifests[side === 'root' ? 0 : 1].scripts[name] = 'node deployment-not-allowed';
      assert.throws(() => guardMobileRecipes(...manifests), /recipe changed/);
      for (const prefix of ['pre', 'post']) {
        const withHook = [{ scripts: { ...rootScripts } }, { scripts: { ...appScripts } }];
        withHook[side === 'root' ? 0 : 1].scripts[prefix + name] = 'node deployment-not-allowed';
        assert.throws(() => guardMobileRecipes(...withHook), /unexpected lifecycle/);
      }
    }
  }
});

test('normal npm scripts keep preview first, then full Android and iOS export arguments', t => {
  const current = fixture(t), result = run(current);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const calls = events(current);
  assert.equal(calls[0].phase, 'preview'); assert.deepEqual(calls[0].args, ['--check']);
  assert.deepEqual(calls.slice(1).map(call => call.args), [
    ['export', '--platform', 'android', '--output-dir', 'dist/android'],
    ['export', '--platform', 'ios', '--output-dir', 'dist/ios'],
  ]);
  for (const call of calls.slice(1)) {
    assert.equal(call.cwd, current.app); assert.equal(call.dotenv, '1'); assert.equal(call.telemetry, '1');
    assert.equal(call.url, 'https://placeholder.convex.cloud');
  }
  assert.equal(current.git(['status', '--porcelain']), '');
});

test('failed Android export stops before iOS and retains the failure', t => {
  const current = fixture(t), result = run(current, { MOBILE_FIXTURE_FAIL_ANDROID: '1' });
  assert.notEqual(result.status, 0);
  assert.deepEqual(events(current).map(call => call.phase ?? call.platform), ['preview', 'android']);
});

test('lifecycle additions stop before npm can execute them', t => {
  const current = fixture(t);
  const file = path.join(current.repo, 'package.json'), manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.scripts['premobile:bundle'] = 'node scripts/should-not-run.cjs';
  fs.writeFileSync(file, JSON.stringify(manifest));
  fs.writeFileSync(path.join(current.repo, 'scripts/should-not-run.cjs'), 'require("node:fs").writeFileSync("should-not-run","called");');
  current.git(['add', '.']); current.git(['commit', '-qm', 'reviewed lifecycle rejection fixture']);
  const result = run(current);
  assert.equal(result.status, 1); assert.match(result.stderr, /unexpected lifecycle/);
  assert.equal(fs.existsSync(path.join(current.repo, 'should-not-run')), false);
  assert.equal(fs.existsSync(path.join(current.repo, 'events.log')), false);
});

test('a successful exporter cannot silently change tracked source', t => {
  const current = fixture(t), result = run(current, { MOBILE_FIXTURE_CHANGE_SOURCE: '1' });
  assert.equal(result.status, 1); assert.match(result.stderr, /unchanged clean committed checkout/);
});

test('projection retains app React, current workspace aliases and npm bin views with bounded cleanup', t => {
  const current = fixture(t), modules = mobileModuleDirectories(current.repo);
  assert.equal(modules[0].relative, path.join('apps', 'mobile')); assert.equal(modules.at(-1).relative, '');
  const projection = createProjection(current.repo, current.sha, modules);
  try {
    bindMobileBins(projection, modules);
    assert.equal(JSON.parse(fs.readFileSync(path.join(projection.root, 'apps/mobile/node_modules/react/package.json'), 'utf8')).version, '19.1.0');
    assert.equal(JSON.parse(fs.readFileSync(path.join(projection.root, 'node_modules/react/package.json'), 'utf8')).version, '19.2.3');
    assert.equal(fs.realpathSync(path.join(projection.root, 'node_modules/@tendso/shared')), path.join(projection.root, 'packages/shared'));
    assert.equal(fs.realpathSync(path.join(projection.root, 'apps/mobile/node_modules/.bin')), fs.realpathSync(path.join(current.app, 'node_modules/.bin')));
    const built = spawnSync('npm', ['run', 'mobile:bundle'], { cwd: projection.root, encoding: 'utf8', windowsHide: true,
      shell: process.platform === 'win32', env: { ...process.env, CI: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1',
        EXPO_PUBLIC_CONVEX_URL: 'https://placeholder.convex.cloud' } });
    assert.equal(built.status, 0, built.stderr + built.stdout);
    assert.deepEqual(events({ repo: projection.root }).map(call => call.phase ?? call.platform), ['preview', 'android', 'ios']);
    verifyProjection(projection);
  } finally { cleanupProjection(projection); }
  assert.equal(fs.existsSync(projection.root), false);
  assert.equal(fs.existsSync(path.join(current.app, 'node_modules/.bin')), true);
  assert.equal(current.git(['status', '--porcelain']), '');
});

