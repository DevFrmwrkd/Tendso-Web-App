import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { bindMobileBins, guardMobileRecipes, mobileModuleDirectories, MOBILE_BUNDLE_MARKERS, verifyMobileArtifacts } from './build-mobile.mjs';
import { cleanupProjection, createProjection, verifyProjection } from './build-next.mjs';

const helper = fileURLToPath(new URL('./build-mobile.mjs', import.meta.url));
const rootScripts = { 'mobile:bundle': 'npm run check:mobile-preview && npm run bundle:check --workspace apps/mobile --',
  'check:mobile-preview': 'node scripts/build-affiliate-page-preview.cjs --check' };
const appScripts = { 'bundle:check': 'npm run bundle:android && npm run bundle:ios',
  'bundle:android': 'expo export --platform android --output-dir dist/android',
  'bundle:ios': 'expo export --platform ios --output-dir dist/ios' };
const markerText = MOBILE_BUNDLE_MARKERS.map(marker => marker.text).join('|');

function writeArtifacts(repo, platform, body = Buffer.from(markerText)) {
  const output = path.join(repo, 'apps/mobile/dist', platform);
  const bundle = '_expo/static/js/' + platform + '/entry-fixture.hbc';
  fs.mkdirSync(path.dirname(path.join(output, bundle)), { recursive: true });
  fs.mkdirSync(path.join(output, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(output, bundle), body);
  fs.writeFileSync(path.join(output, 'assets/font'), 'font-fixture-data');
  fs.writeFileSync(path.join(output, 'metadata.json'), JSON.stringify({
    version: 0, bundler: 'metro', fileMetadata: { [platform]: { bundle, assets: [{ path: 'assets/font', ext: 'ttf' }] } },
  }));
  return output;
}

function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const repo = fs.mkdtempSync(path.join(parent, 'tendso-mobile-wrapper-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(repo)), parent);
    assert.ok(path.basename(repo).startsWith('tendso-mobile-wrapper-'));
    const unlink = directory => {
      for (const name of fs.readdirSync(directory)) {
        const target = path.join(directory, name), info = fs.lstatSync(target);
        if (info.isSymbolicLink()) fs.unlinkSync(target);
        else if (info.isDirectory()) unlink(target);
      }
    };
    unlink(repo);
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
  for (const marker of MOBILE_BUNDLE_MARKERS) {
    fs.mkdirSync(path.dirname(path.join(repo, marker.source)), { recursive: true });
    write(marker.source, '// Reviewed fixture source: ' + marker.text + '\n');
  }
  write('apps/mobile/node_modules/expo/package.json', JSON.stringify({ name: 'expo', bin: { expo: 'bin/cli.js' } }));
  const cli = path.join(app, 'node_modules/expo/bin/cli.js');
  const cliSource = [
    'const fs=require("node:fs"),path=require("node:path");',
    'const args=process.argv.slice(2),platform=args[args.indexOf("--platform")+1],root=path.resolve(process.cwd(),"../..");',
    'fs.appendFileSync(path.join(root,"events.log"),JSON.stringify({platform,args,cwd:process.cwd(),dotenv:process.env.EXPO_NO_DOTENV,telemetry:process.env.EXPO_NO_TELEMETRY,url:process.env.EXPO_PUBLIC_CONVEX_URL})+"\\n");',
    'if(process.env.MOBILE_FIXTURE_CHANGE_SOURCE==="1")fs.writeFileSync(path.join(root,"source.txt"),"changed");',
    'if(platform==="android"&&process.env.MOBILE_FIXTURE_FAIL_ANDROID==="1")process.exit(17);',
    'const empty=process.env.MOBILE_FIXTURE_EMPTY_ROUTER===platform;',
    'const text=empty?"expo-router UnmatchedRoute":' + JSON.stringify(markerText) + ';',
    'const body=process.env.MOBILE_FIXTURE_BUNDLE_UTF16==="1"?Buffer.concat([Buffer.alloc(65529),Buffer.from(text,"utf16le")]):Buffer.from(text);',
    'const output=path.join("dist",platform),bundle="_expo/static/js/"+platform+"/entry-fixture.hbc";',
    'fs.mkdirSync(path.dirname(path.join(output,bundle)),{recursive:true});fs.mkdirSync(path.join(output,"assets"),{recursive:true});',
    'fs.writeFileSync(path.join(output,bundle),body);fs.writeFileSync(path.join(output,"assets/font"),"font-fixture-data");',
    'fs.writeFileSync(path.join(output,"metadata.json"),JSON.stringify({version:0,bundler:"metro",fileMetadata:{[platform]:{bundle,assets:[{path:"assets/font",ext:"ttf"}]}}}));',
  ].join('\n');
  write('apps/mobile/node_modules/expo/bin/cli.js', cliSource);
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(app, 'node_modules/.bin/expo.cmd'), '@echo off\r\n"' + process.execPath + '" "' + cli + '" %*\r\n');
  } else {
    fs.writeFileSync(path.join(app, 'node_modules/.bin/expo'), '#!/bin/sh\nexec "' + process.execPath + '" "' + cli + '" "$@"\n', { mode: 0o755 });
  }
  write('scripts/build-affiliate-page-preview.cjs', 'require("node:fs").appendFileSync("events.log",JSON.stringify({phase:"preview",args:process.argv.slice(2)})+"\\n");');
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

test('normal npm scripts keep preview first, then full Android and iOS export arguments and real-content proof', t => {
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
  const proof = verifyMobileArtifacts(current.repo);
  assert.equal(proof.verified, true); assert.deepEqual(proof.platforms.map(item => item.platform), ['android', 'ios']);
  assert.ok(proof.platforms.every(item => /^[a-f0-9]{64}$/.test(item.sha256) && item.fontAssetCount === 1));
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

test('projection retains app React, current workspace aliases, npm bin views and verified app artifacts', t => {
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
    assert.equal(verifyMobileArtifacts(projection.root).verified, true);
    verifyProjection(projection);
  } finally { cleanupProjection(projection); }
  assert.equal(fs.existsSync(projection.root), false);
  assert.equal(fs.existsSync(path.join(current.app, 'node_modules/.bin')), true);
  assert.equal(current.git(['status', '--porcelain']), '');
});

test('an empty Android or iOS router bundle fails even when both npm exports exit successfully', t => {
  for (const platform of ['android', 'ios']) {
    const current = fixture(t), result = run(current, { MOBILE_FIXTURE_EMPTY_ROUTER: platform });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp('Mobile ' + platform + ' bundle is missing reviewed app content'));
    assert.deepEqual(events(current).map(call => call.phase ?? call.platform), ['preview', 'android', 'ios']);
  }
});

test('Hermes UTF-16LE markers crossing a stream chunk boundary retain real-content proof', t => {
  const current = fixture(t), result = run(current, { MOBILE_FIXTURE_BUNDLE_UTF16: '1' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const proof = verifyMobileArtifacts(current.repo);
  assert.ok(proof.platforms.every(item => item.markers.every(marker => marker.encodings.includes('utf16le'))));
});

test('a forwarding dist parent accepts contained physical exports and preserves its target', t => {
  const current = fixture(t);
  const parent = fs.realpathSync(os.tmpdir());
  const forwarded = fs.mkdtempSync(path.join(parent, 'tendso-forwarded-artifacts-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(forwarded)), parent);
    assert.ok(path.basename(forwarded).startsWith('tendso-forwarded-artifacts-'));
    fs.rmSync(forwarded, { recursive: true, force: true, maxRetries: 3 });
  });
  const dist = path.join(current.app, 'dist');
  fs.symlinkSync(forwarded, dist, 'junction');
  const result = run(current);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const before = ['android', 'ios'].map(platform => {
    const filename = path.join(forwarded, platform, '_expo/static/js', platform, 'entry-fixture.hbc');
    return { filename, contents: fs.readFileSync(filename) };
  });
  assert.equal(verifyMobileArtifacts(current.repo).verified, true);
  assert.equal(fs.lstatSync(dist).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(dist), forwarded);
  for (const item of before) assert.deepEqual(fs.readFileSync(item.filename), item.contents);
  assert.equal(current.git(['status', '--porcelain']), '');
});

test('wrong platform metadata and lexical or physical artifact escapes are rejected', t => {
  for (const mode of ['platform', 'bundle-path', 'asset-path', 'linked-parent']) {
    const current = fixture(t);
    const output = writeArtifacts(current.repo, 'android'); writeArtifacts(current.repo, 'ios');
    const filename = path.join(output, 'metadata.json'), metadata = JSON.parse(fs.readFileSync(filename));
    if (mode === 'platform') metadata.fileMetadata = { ios: metadata.fileMetadata.android };
    if (mode === 'bundle-path') metadata.fileMetadata.android.bundle = '../../outside.hbc';
    if (mode === 'asset-path') metadata.fileMetadata.android.assets[0].path = '../../outside.ttf';
    if (mode === 'linked-parent') {
      const outside = path.join(current.repo, 'outside-artifacts');
      fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'entry.hbc'), markerText);
      fs.symlinkSync(outside, path.join(output, 'linked'), 'junction');
      metadata.fileMetadata.android.bundle = 'linked/entry.hbc';
    }
    fs.writeFileSync(filename, JSON.stringify(metadata));
    assert.throws(() => verifyMobileArtifacts(current.repo), /requested Metro platform|platform export/);
  }
});

test('metadata/file bounds and absent application font assets fail verification', t => {
  const current = fixture(t);
  const output = writeArtifacts(current.repo, 'android', Buffer.concat([Buffer.alloc(2048), Buffer.from(markerText)]));
  writeArtifacts(current.repo, 'ios');
  assert.throws(() => verifyMobileArtifacts(current.repo, { maxFileBytes: 1024 }), /byte bound.*entry-fixture.hbc/);
  assert.throws(() => verifyMobileArtifacts(current.repo, { maxMetadataBytes: 4 }), /metadata exceeds/);
  const filename = path.join(output, 'metadata.json'), metadata = JSON.parse(fs.readFileSync(filename));
  metadata.fileMetadata.android.assets = []; fs.writeFileSync(filename, JSON.stringify(metadata));
  assert.throws(() => verifyMobileArtifacts(current.repo), /application font assets/);
});

test('removing a reviewed source anchor requires identity-contract review', t => {
  const current = fixture(t);
  writeArtifacts(current.repo, 'android'); writeArtifacts(current.repo, 'ios');
  fs.writeFileSync(path.join(current.repo, MOBILE_BUNDLE_MARKERS[0].source), '// Intentional fixture source edit.');
  assert.throws(() => verifyMobileArtifacts(current.repo), /Review mobile bundle identity/);
});
