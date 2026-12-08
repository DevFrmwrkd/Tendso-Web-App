import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { cleanupProjection, createProjection, verifyProjection } from './build-next.mjs';

function fixture(t, layout = {}) {
  const parent = realpathSync(tmpdir());
  const base = mkdtempSync(join(parent, 'brand-bounded-projection-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(base)), parent);
    assert.ok(base.includes('brand-bounded-projection-'));
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  const repo = join(base, layout.repo ?? 'repo');
  const modules = join(base, layout.modules ?? 'deps/node_modules');
  mkdirSync(join(repo, 'public'), { recursive: true });
  mkdirSync(modules, { recursive: true });
  writeFileSync(join(repo, 'package.json'), '{"private":true,"scripts":{"build":"next build"}}\n');
  const committed = new Map();
  for (let index = 0; index < 5; index++) {
    const bytes = Buffer.alloc(120, index + 1);
    committed.set(`public/small-${index}.bin`, bytes);
  }
  committed.set('public/large.bin', Buffer.from(Array.from({ length: 4096 }, (_, index) => index % 256)));
  for (const [path, bytes] of committed) writeFileSync(join(repo, path), bytes);
  const git = args => execFileSync('git', ['--no-replace-objects', '-C', repo, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  git(['init', '-q']); git(['config', 'user.name', 'Bounded build fixture']);
  git(['config', 'user.email', 'bounded-build@example.invalid']); git(['config', 'core.autocrlf', 'false']);
  git(['add', 'package.json', 'public']); git(['commit', '-qm', 'committed binary assets']);
  return { base, git, repo: realpathSync(repo), modules: realpathSync(modules), committed, sha: git(['rev-parse', 'HEAD']) };
}

test('small forced batches and a streamed large blob preserve exact committed binary bytes', t => {
  const { repo, modules, committed, sha } = fixture(t);
  writeFileSync(join(repo, 'public/large.bin'), 'uncommitted bytes must not be copied');
  const projection = createProjection(repo, sha, [{ path: modules, relative: '' }], { batchBytes: 512, maxBlobBytes: 8192 });
  try {
    assert.ok(projection.materialization.batches > 1);
    assert.equal(projection.materialization.streamedBlobs, 1);
    assert.ok(projection.materialization.maxBufferedBytes <= 512);
    for (const [path, bytes] of committed) assert.deepEqual(readFileSync(join(projection.root, path)), bytes);
    verifyProjection(projection);
  } finally { cleanupProjection(projection); }
  assert.equal(existsSync(projection.root), false);
});

test('a blob beyond the explicit reviewed limit fails and cleans its fresh projection', t => {
  const { repo, modules, sha } = fixture(t);
  const valid = createProjection(repo, sha, [{ path: modules, relative: '' }]);
  const cache = valid.cache;
  cleanupProjection(valid);
  const before = readdirSync(cache).sort();
  assert.throws(() => createProjection(repo, sha, [{ path: modules, relative: '' }], { batchBytes: 512, maxBlobBytes: 1024 }), /large\.bin.*above the reviewed 1024-byte/);
  assert.deepEqual(readdirSync(cache).sort(), before);
  assert.equal(readFileSync(join(repo, 'public/large.bin')).length, 4096);
});

test('same-drive source stays clean outside nested package and outer lock boundaries', t => {
  const fixtureData = fixture(t, {
    repo: 'outer/plain/repo',
    modules: 'outer/plain/repo/vendor/plain/installed/node_modules',
  });
  const { base, repo, modules, git } = fixtureData;
  const outer = join(base, 'outer');
  writeFileSync(join(outer, 'package-lock.json'), '{"lockfileVersion":3}\n');
  writeFileSync(join(dirname(modules), 'package.json'), '{"private":true}\n');
  writeFileSync(join(repo, '.gitignore'), 'vendor/\n.env\n');
  writeFileSync(join(repo, '.env'), 'FIXTURE_ONLY_IGNORED_MARKER=not-a-credential\n');
  writeFileSync(join(repo, 'package.json'), '{"private":true,"workspaces":["packages/*"]}\n');
  const workspace = join(repo, 'packages/current');
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, 'package.json'), '{"name":"@example/current","version":"1.0.0"}\n');
  const installed = join(modules, 'external');
  mkdirSync(installed);
  writeFileSync(join(installed, 'package.json'), '{"name":"external","version":"1.0.0"}\n');
  writeFileSync(join(installed, 'index.js'), 'module.exports = 42;\n');
  mkdirSync(join(modules, '@example'));
  symlinkSync(workspace, join(modules, '@example/current'), 'junction');
  git(['add', '.gitignore', 'package.json', 'packages']);
  git(['commit', '-qm', 'tracked workspace with ignored installed dependencies']);
  const sha = git(['rev-parse', 'HEAD']);
  assert.equal(git(['status', '--porcelain']), '');
  const projection = createProjection(repo, sha, [{ path: modules, relative: '' }]);
  try {
    const fromOuter = relative(outer, projection.cache);
    assert.ok(fromOuter === '..' || fromOuter.startsWith('..' + sep) || isAbsolute(fromOuter), 'Cache is outside the outermost lock even across plain folders');
    assert.equal(git(['status', '--porcelain']), '', 'Projection cache never dirties the original Git checkout');
    assert.equal(existsSync(join(projection.root, '.env')), false);
    assert.equal(realpathSync(join(projection.root, 'node_modules/external')), realpathSync(installed));
    assert.equal(realpathSync(join(projection.root, 'node_modules/@example/current')), join(projection.root, 'packages/current'));
    verifyProjection(projection);
    writeFileSync(join(projection.root, 'package.json'), '{}\n');
    assert.throws(() => verifyProjection(projection), /changed tracked source package.json/);
  } finally { cleanupProjection(projection); }
  assert.equal(existsSync(projection.root), false);
  assert.equal(readFileSync(join(installed, 'index.js'), 'utf8'), 'module.exports = 42;\n');
  assert.equal(git(['status', '--porcelain']), '');
});

const { findRootDirAndLockFiles } = createRequire(import.meta.url)('next/dist/lib/find-root');
function commonFixture(t) {
  const item = fixture(t);
  const { repo, modules, git } = item;
  writeFileSync(join(repo, 'package.json'), '{"name":"fixture","private":true,"workspaces":["packages/*"]}\n');
  writeFileSync(join(repo, 'package-lock.json'), '{"name":"fixture","lockfileVersion":3}\n');
  writeFileSync(join(repo, '.gitignore'), '.env\n');
  writeFileSync(join(repo, '.env'), 'IGNORED_FIXTURE=not-copied\n');
  mkdirSync(join(repo, 'packages/current'), { recursive: true });
  writeFileSync(join(repo, 'packages/current/package.json'), '{"name":"@example/current"}\n');
  writeFileSync(join(repo, 'packages/current/source.js'), 'export const exact = true;\n');
  git(['add', 'package.json', 'package-lock.json', '.gitignore', 'packages']); git(['commit', '-qm', 'reviewed common-root fixture']);
  for (const name of ['package.json', 'package-lock.json']) writeFileSync(join(dirname(modules), name), readFileSync(join(repo, name)));
  mkdirSync(join(modules, 'next')); writeFileSync(join(modules, 'next/package.json'), '{"name":"next","version":"16.1.1"}');
  const stale = join(item.base, 'stale-workspace'); mkdirSync(stale); writeFileSync(join(stale, 'source.js'), 'stale');
  mkdirSync(join(modules, '@example')); symlinkSync(stale, join(modules, '@example/current'), 'junction');
  return { ...item, sha: git(['rev-parse', 'HEAD']) };
}
test('Next-only common scope resolves linked Next while project and workspace aliases keep exact tracked source', t => {
  const { repo, modules, sha, git } = commonFixture(t);
  for (const name of ['package.json', 'package-lock.json']) writeFileSync(join(dirname(modules), name), readFileSync(join(dirname(modules), name), 'utf8').replaceAll('\n', '\r\n'));
  const projection = createProjection(repo, sha, [{ path: modules, relative: '' }], {}, 'next-common-root');
  try {
    const inferred = findRootDirAndLockFiles(projection.root);
    assert.equal(inferred.rootDir, dirname(modules), 'Actual locked Next root inference encloses only this installation');
    assert.notEqual(inferred.rootDir, projection.root, 'Filesystem root and application project remain distinct');
    assert.ok(relative(inferred.rootDir, projection.root).startsWith('.local-ci-build-cache'));
    assert.equal(realpathSync(join(projection.root, 'node_modules/next')), join(modules, 'next'));
    assert.equal(realpathSync(join(projection.root, 'node_modules/@example/current')), join(projection.root, 'packages/current'));
    assert.equal(readFileSync(join(projection.root, 'packages/current/source.js'), 'utf8'), 'export const exact = true;\n');
    assert.equal(existsSync(join(projection.root, '.env')), false);
    assert.ok(projection.commonWorkspace.markers.every(marker => marker.sha256 !== marker.committedLineHash), 'Physical CRLF is accepted without JSON canonicalization');
    assert.equal(git(['status', '--porcelain']), ''); verifyProjection(projection);
  } finally { cleanupProjection(projection); }
  assert.equal(existsSync(projection.root), false); assert.equal(existsSync(join(modules, 'next/package.json')), true);
});
test('Next common-root rejects mismatched metadata, wider ancestry and escaping dependencies', t => {
  for (const mode of ['manifest', 'lock', 'formatting', 'bare-cr', 'git-file', 'git-directory', 'ancestor', 'dependency']) {
    const { base, repo, modules, sha } = commonFixture(t);
    if (mode === 'manifest') writeFileSync(join(dirname(modules), 'package.json'), '{}');
    if (mode === 'lock') writeFileSync(join(dirname(modules), 'package-lock.json'), '{}');
    if (mode === 'formatting') writeFileSync(join(dirname(modules), 'package.json'), JSON.stringify(JSON.parse(readFileSync(join(repo, 'package.json'))), null, 2) + '\n');
    if (mode === 'bare-cr') writeFileSync(join(dirname(modules), 'package-lock.json'), readFileSync(join(repo, 'package-lock.json'), 'utf8').replaceAll('\n', '\r'));
    if (mode === 'git-file') writeFileSync(join(dirname(modules), '.git'), 'gitdir: task-fixture-only');
    if (mode === 'git-directory') mkdirSync(join(dirname(modules), '.git'));
    if (mode === 'ancestor') writeFileSync(join(base, 'package-lock.json'), '{}');
    if (mode === 'dependency') { const outside = join(base, 'outside'); mkdirSync(outside); symlinkSync(outside, join(modules, 'escape'), 'junction'); }
    assert.throws(() => createProjection(repo, sha, [{ path: modules, relative: '' }], {}, 'next-common-root'), /differs from committed|separate Git checkout|unrelated ancestor workspace|dependency escapes/);
    const cache = join(dirname(modules), '.local-ci-build-cache');
    if (existsSync(cache)) assert.deepEqual(readdirSync(cache), []);
    assert.equal(existsSync(join(modules, 'next/package.json')), true);
  }
});
test('Next root metadata drift fails source proof while the default mobile projection stays isolated', t => {
  const { repo, modules, sha } = commonFixture(t);
  const modulesList = [{ path: modules, relative: '' }];
  const isolated = createProjection(repo, sha, modulesList);
  try { assert.equal(isolated.commonWorkspace, undefined); assert.notEqual(dirname(isolated.cache), dirname(modules)); }
  finally { cleanupProjection(isolated); }
  const projection = createProjection(repo, sha, modulesList, {}, 'next-common-root');
  try {
    writeFileSync(join(dirname(modules), 'package-lock.json'), '{}');
    assert.throws(() => verifyProjection(projection), /metadata changed/);
  } finally { cleanupProjection(projection); }
});
