import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { cleanupProjection, createProjection, verifyProjection } from './build-next.mjs';

function fixture(t) {
  const parent = realpathSync(tmpdir());
  const base = mkdtempSync(join(parent, 'brand-bounded-projection-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(base)), parent);
    assert.ok(base.includes('brand-bounded-projection-'));
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  const repo = join(base, 'repo');
  const modules = join(base, 'deps/node_modules');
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
  return { repo: realpathSync(repo), modules: realpathSync(modules), committed, sha: git(['rev-parse', 'HEAD']) };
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
  assert.throws(() => createProjection(repo, sha, [{ path: modules, relative: '' }], { batchBytes: 512, maxBlobBytes: 1024 }), /large\.bin.*above the reviewed 1024-byte/);
  const cache = join(dirname(modules), '.local-ci-build-cache');
  assert.deepEqual(readdirSync(cache), []);
  assert.equal(readFileSync(join(repo, 'public/large.bin')).length, 4096);
});
