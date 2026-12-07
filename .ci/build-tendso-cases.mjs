import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const helper = path.join(path.dirname(fileURLToPath(import.meta.url)), 'build-next.mjs');
const recipe = 'cd astro-site-template && npm install --omit=dev && cd .. && next build';
function fixture(build) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tendso-next-guard-'));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(root, 'astro-site-template'));
  fs.mkdirSync(path.join(root, 'node_modules/next/dist/bin'), { recursive: true });
  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n.next/\ninstaller-ran\n');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ private: true, scripts: {
    build, prebuild: 'node installer-marker.cjs', postbuild: 'node installer-marker.cjs',
  } }));
  const marker = path.join(root, 'installer-marker.cjs');
  fs.writeFileSync(marker, 'require("node:fs").writeFileSync("installer-ran", "called");');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, 'npm.cmd'), `@echo off\r\n"${process.execPath}" "${marker}"\r\n`);
  } else {
    fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\nexec "${process.execPath}" "${marker}"\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(root, 'node_modules/next/package.json'), JSON.stringify({ name: 'next', type: 'commonjs' }));
  fs.writeFileSync(path.join(root, 'node_modules/next/dist/bin/next'), 'const fs=require("node:fs");fs.mkdirSync(".next",{recursive:true});fs.writeFileSync(".next/args.json",JSON.stringify(process.argv.slice(2)));');
  const git = args => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr); return result.stdout;
  };
  git(['init', '-q']); git(['config', 'user.name', 'Local build fixture']);
  git(['config', 'user.email', 'local-build@example.invalid']); git(['config', 'core.autocrlf', 'false']);
  git(['add', '.gitignore', 'package.json', 'installer-marker.cjs', 'bin']); git(['commit', '-qm', 'reviewed fixture']);
  return { root, bin };
}
function cleanup(root) {
  const resolved = fs.realpathSync(root);
  const rel = path.relative(fs.realpathSync(os.tmpdir()), resolved);
  assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
  assert.ok(path.basename(resolved).startsWith('tendso-next-guard-'));
  fs.rmSync(resolved, { recursive: true, force: true });
}
function run({ root, bin }) {
  return spawnSync(process.execPath, [helper], { cwd: root, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ''}` },
  });
}
test('the exact reviewed recipe executes only the direct frontend compiler', () => {
  const current = fixture(recipe);
  try {
    const result = run(current); assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(current.root, '.next/args.json'), 'utf8')), ['build']);
    assert.equal(fs.existsSync(path.join(current.root, 'installer-ran')), false, 'npm installer and lifecycle scripts must not run');
  } finally { cleanup(current.root); }
});
test('a future recipe change stops before the installer or compiler can execute', () => {
  const current = fixture('npm run seed && next build');
  try {
    const result = run(current); assert.equal(result.status, 1); assert.match(result.stderr, /Tendso deployment recipe changed/);
    assert.equal(fs.existsSync(path.join(current.root, 'installer-ran')), false);
    assert.equal(fs.existsSync(path.join(current.root, '.next/args.json')), false);
  } finally { cleanup(current.root); }
});
const require = createRequire(import.meta.url);
const { previewInputPath, previewSourceHash } = require('../scripts/build-affiliate-page-preview.cjs');

test('preview dependency labels are stable across Windows drives, POSIX and pnpm storage', () => {
  const expected = 'node_modules/react/cjs/react.production.js';
  assert.equal(previewInputPath('D:\\deps\\node_modules\\react\\cjs\\react.production.js', 'C:\\repo', path.win32), expected);
  assert.equal(previewInputPath('/store/node_modules/.pnpm/react@19/node_modules/react/cjs/react.production.js', '/repo', path.posix), expected);
  assert.equal(previewInputPath('C:\\repo\\src\\entry.jsx', 'C:\\repo', path.win32), 'src/entry.jsx');
  assert.equal(previewInputPath('/repo/src/entry.jsx', '/repo', path.posix), 'src/entry.jsx');
  assert.throws(() => previewInputPath('/elsewhere/source.js', '/repo', path.posix), /outside the repository/);
});

test('plain and junction-installed inputs match while real source or dependency changes remain stale', () => {
  const current = fs.mkdtempSync(path.join(os.tmpdir(), 'tendso-next-guard-preview-'));
  const plain = path.join(current, 'plain'), linked = path.join(current, 'linked');
  const installed = path.join(current, 'installed/node_modules/example');
  const content = 'export const value = 1;\n';
  for (const project of [plain, linked]) {
    fs.mkdirSync(path.join(project, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(project, 'source.js'), content);
  }
  fs.mkdirSync(path.join(plain, 'node_modules/example')); fs.mkdirSync(installed, { recursive: true });
  fs.writeFileSync(path.join(plain, 'node_modules/example/index.js'), content);
  fs.writeFileSync(path.join(installed, 'index.js'), content);
  fs.symlinkSync(installed, path.join(linked, 'node_modules/example'), process.platform === 'win32' ? 'junction' : 'dir');
  const inputs = project => [path.join(project, 'source.js'), fs.realpathSync(path.join(project, 'node_modules/example/index.js'))]
    .map(file => [file, fs.readFileSync(file)]);
  try {
    const initial = previewSourceHash(inputs(plain), plain);
    assert.equal(previewSourceHash(inputs(linked).reverse(), linked), initial);
    fs.writeFileSync(path.join(linked, 'source.js'), content + '// source changed\n');
    assert.notEqual(previewSourceHash(inputs(linked), linked), initial);
    fs.writeFileSync(path.join(linked, 'source.js'), content);
    fs.writeFileSync(path.join(installed, 'index.js'), content + '// dependency changed\n');
    assert.notEqual(previewSourceHash(inputs(linked), linked), initial);
  } finally { cleanup(current); }
});

test('preview hash rejects colliding physical package instances instead of silently deduplicating', () => {
  const current = path.resolve(os.tmpdir(), 'preview-collision');
  for (const second of ['same', 'different']) {
    assert.throws(() => previewSourceHash([
      [path.join(current, 'one/node_modules/example/index.js'), Buffer.from('same')],
      [path.join(current, 'two/node_modules/example/index.js'), Buffer.from(second)],
    ], current), /Ambiguous preview dependency identity/);
  }
});

test('preview text line endings are portable while binary asset changes remain significant', () => {
  const current = path.resolve(os.tmpdir(), 'preview-lines');
  const source = path.join(current, 'source.js'), asset = path.join(current, 'asset.png');
  assert.equal(previewSourceHash([[source, Buffer.from('one\r\ntwo\r\n')]], current),
    previewSourceHash([[source, Buffer.from('one\ntwo\n')]], current));
  assert.notEqual(previewSourceHash([[asset, Buffer.from([13, 10])]], current),
    previewSourceHash([[asset, Buffer.from([10])]], current));
});
