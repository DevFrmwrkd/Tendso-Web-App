import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { dependencyWatchRoots, sourceRootCacheVersion } = require('../apps/mobile/scripts/dependency-watch-roots.cjs');
const mobileRequire = createRequire(new URL('../apps/mobile/package.json', import.meta.url));
const { default: getTransformCacheKey } = mobileRequire('metro/private/DeltaBundler/getTransformCacheKey');
const metroSource = fs.readFileSync(new URL('../apps/mobile/metro.config.js', import.meta.url), 'utf8');

function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const base = fs.mkdtempSync(path.join(parent, 'tendso-dependency-watch-'));
  const repo = path.join(base, 'repo');
  const app = path.join(repo, 'apps/mobile');
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), '{"private":true,"workspaces":["apps/*"]}');
  fs.writeFileSync(path.join(app, 'package.json'), '{"private":true}');
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(base)), parent);
    assert.ok(path.basename(base).startsWith('tendso-dependency-watch-'));
    const unlink = directory => {
      for (const name of fs.readdirSync(directory)) {
        const target = path.join(directory, name), info = fs.lstatSync(target);
        if (info.isSymbolicLink()) fs.unlinkSync(target);
        else if (info.isDirectory()) unlink(target);
      }
    };
    unlink(base);
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  const react = (modules, version, linkedManifest) => {
    fs.mkdirSync(modules, { recursive: true });
    const directory = path.join(modules, 'react');
    if (linkedManifest) fs.symlinkSync(path.dirname(linkedManifest), directory, 'junction');
    else {
      fs.mkdirSync(directory);
      fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: 'react', version }));
    }
    return path.join(directory, 'package.json');
  };
  return { base, repo, app, react };
}

test('ordinary workspace dependency roots already covered by source stay unchanged', t => {
  const { repo, app, react } = fixture(t);
  react(path.join(repo, 'node_modules'), '19.2.3');
  react(path.join(app, 'node_modules'), '19.1.0');
  const watchFolders = [path.join(repo, 'node_modules')];
  assert.equal(dependencyWatchRoots(app, { projectRoot: app, watchFolders }), watchFolders);
  assert.equal(JSON.parse(fs.readFileSync(createRequire(path.join(repo, 'package.json')).resolve('react/package.json'))).version, '19.2.3');
  assert.equal(JSON.parse(fs.readFileSync(createRequire(path.join(app, 'package.json')).resolve('react/package.json'))).version, '19.1.0');
});

test('separate physical root and native stores are appended without merging React contexts', t => {
  const { base, repo, app, react } = fixture(t);
  const rootModules = path.join(base, 'root-store/node_modules');
  const appModules = path.join(base, 'native-store/node_modules');
  react(rootModules, '19.2.3'); react(appModules, '19.1.0');
  fs.symlinkSync(rootModules, path.join(repo, 'node_modules'), 'junction');
  fs.symlinkSync(appModules, path.join(app, 'node_modules'), 'junction');
  const watchFolders = [repo];
  assert.deepEqual(dependencyWatchRoots(app, { projectRoot: app, watchFolders }), [repo, rootModules, appModules]);
  assert.deepEqual(watchFolders, [repo]);
  assert.equal(createRequire(path.join(repo, 'package.json')).resolve('react/package.json'), path.join(rootModules, 'react/package.json'));
  assert.equal(createRequire(path.join(app, 'package.json')).resolve('react/package.json'), path.join(appModules, 'react/package.json'));
});

test('pnpm nested installs expose the outer physical store once and respect existing coverage', t => {
  const { base, repo, app, react } = fixture(t);
  const store = path.join(base, 'store/node_modules');
  const rootManifest = react(path.join(store, '.pnpm/react@19.2.3/node_modules'), '19.2.3');
  const appManifest = react(path.join(store, '.pnpm/react@19.1.0/node_modules'), '19.1.0');
  react(path.join(repo, 'node_modules'), null, rootManifest);
  react(path.join(app, 'node_modules'), null, appManifest);
  assert.deepEqual(dependencyWatchRoots(app, { projectRoot: app }), [store]);
  const watchFolders = [path.dirname(store)];
  assert.equal(dependencyWatchRoots(app, { projectRoot: app, watchFolders }), watchFolders);
});

test('Metro integration retains upstream resolution, native React origin, source cache identity and NativeWind options', t => {
  const { base, repo, app, react } = fixture(t);
  const rootModules = path.join(base, 'root-store/node_modules');
  const appModules = path.join(base, 'native-store/node_modules');
  react(rootModules, '19.2.3'); react(appModules, '19.1.0');
  fs.symlinkSync(rootModules, path.join(repo, 'node_modules'), 'junction');
  fs.symlinkSync(appModules, path.join(app, 'node_modules'), 'junction');
  const calls = [], context = { originModulePath: 'original-importer', marker: 42 };
  const upstream = (input, name, platform) => { calls.push({ input, name, platform }); return 'unchanged-result'; };
  const config = { projectRoot: app, watchFolders: [repo], cacheVersion: 'upstream-version', resolver: { resolveRequest: upstream, untouched: true } };
  let nativeWind;
  const configModule = { exports: {} };
  vm.runInNewContext(metroSource, {
    module: configModule, __dirname: app,
    require: name => {
      if (name === 'expo/metro-config') return { getDefaultConfig: () => config };
      if (name === 'nativewind/metro') return { withNativeWind: (value, options) => { nativeWind = { value, options }; return value; } };
      if (name === 'path') return path;
      if (name === './scripts/dependency-watch-roots.cjs') return { dependencyWatchRoots, sourceRootCacheVersion };
      throw Error('Unexpected Metro dependency in fixture: ' + name);
    },
  });
  assert.equal(configModule.exports, config);
  assert.equal(config.resolver.untouched, true); assert.equal(config.maxWorkers, 2);
  assert.ok(config.watchFolders.includes(rootModules)); assert.ok(config.watchFolders.includes(appModules));
  for (const suffix of ['convex/_generated', 'lib', 'components/editor']) assert.ok(config.watchFolders.includes(path.resolve(repo, suffix)));
  assert.equal(config.cacheVersion, sourceRootCacheVersion(app, 'upstream-version'));
  assert.equal(config.resolver.resolveRequest(context, 'ordinary-package', 'android'), 'unchanged-result');
  assert.equal(calls[0].input, context);
  for (const name of ['react', 'react/jsx-runtime', 'react-dom/client']) {
    assert.equal(config.resolver.resolveRequest(context, name, 'ios'), 'unchanged-result');
    assert.equal(calls.at(-1).input.originModulePath, path.join(app, 'package.json'));
    assert.equal(calls.at(-1).input.marker, 42);
  }
  assert.equal(nativeWind.value, config);
  assert.equal(nativeWind.value.cacheVersion, config.cacheVersion);
  assert.equal(nativeWind.options.input, path.join(app, 'global.css'));
  assert.equal(nativeWind.options.configPath, path.join(app, 'tailwind.config.js'));
  assert.equal(nativeWind.options.disableTypeScriptGeneration, true);
});

test('actual installed Metro cache keys isolate fresh roots whose relative dependency inputs collide', t => {
  const { base, app } = fixture(t);
  const other = path.join(base, 'fresh-sibling/apps/mobile');
  fs.mkdirSync(other, { recursive: true });
  const physicalContext = path.join(base, 'dependencies/node_modules/expo-router/_ctx.android.js');
  assert.equal(path.relative(app, physicalContext), path.relative(other, physicalContext), 'Physical dependency-relative partial cache input is unchanged');
  assert.notEqual(path.relative(path.dirname(physicalContext), path.join(app, 'app')),
    path.relative(path.dirname(physicalContext), path.join(other, 'app')), 'The embedded router path contains the different projection name');
  const transformer = path.join(base, 'stable-transformer.cjs');
  fs.writeFileSync(transformer, 'module.exports={getCacheKey:()=>"same-transformer-input"};');
  const key = (projectRoot, cacheVersion) => getTransformCacheKey({
    projectRoot, cacheVersion, transformerConfig: {
      transformerPath: transformer, transformerConfig: { globalPrefix: 'same-relative-options' },
    },
  });
  assert.equal(key(app, 'upstream-version'), key(other, 'upstream-version'), 'Actual SDK key does not include its projectRoot option');
  const first = sourceRootCacheVersion(app, 'upstream-version');
  const second = sourceRootCacheVersion(other, 'upstream-version');
  assert.notEqual(key(app, first), key(other, second), 'Source-root identity prevents reuse of another router transform');
  assert.equal(key(app, first), key(app, sourceRootCacheVersion(app, 'upstream-version')), 'One source root retains ordinary caching');
});

test('source cache identity preserves the prior version and resolves source-root aliases', t => {
  const { base, app } = fixture(t);
  const alias = path.join(base, 'app-alias');
  fs.symlinkSync(app, alias, 'junction');
  const version = sourceRootCacheVersion(app, 'original-version');
  assert.match(version, /^original-version:tendso-source-root:[a-f0-9]{64}$/);
  assert.equal(sourceRootCacheVersion(alias, 'original-version'), version);
  assert.notEqual(sourceRootCacheVersion(app, 'changed-upstream-version'), version);
});
