import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
