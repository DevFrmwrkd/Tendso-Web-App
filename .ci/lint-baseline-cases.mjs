import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { compareLintBaseline, lintFindings, normalizeLintMessage } from './check-lint-baseline.mjs';

const root = resolve('.');
const message = { ruleId: 'example/no-any', severity: 2, message: 'Existing issue', line: 1, column: 8, endColumn: 11 };
const result = (source = 'const a: any = 1;', messages = [message]) => [{ filePath: resolve(root, 'fixture.ts'), source, messages }];
const baseline = entries => ({ schemaVersion: 1, reviewedCommit: 'a'.repeat(40), allowed: entries.map(entry => ({ ...entry, reason: 'Reviewed fixture debt' })) });

test('only exact reviewed errors are tolerated', () => {
  const findings = lintFindings(root, result());
  assert.deepEqual(compareLintBaseline(findings, baseline(findings)), { added: [], stale: [], known: 1 });
});

test('adding an identical second error cannot borrow the first allowance', () => {
  const before = lintFindings(root, result());
  const after = lintFindings(root, result('const a: any = 1;\nconst a: any = 1;', [message, { ...message, line: 2 }]));
  assert.equal(compareLintBaseline(after, baseline(before)).added[0].count, 1);
});

test('changed source with the same rule and message fails', () => {
  const before = lintFindings(root, result());
  const after = lintFindings(root, result('const changed: any = 2;'));
  const comparison = compareLintBaseline(after, baseline(before));
  assert.equal(comparison.added.length, 1);
  assert.equal(comparison.stale.length, 1);
});

test('fixing old errors requires removing stale allowances', () => {
  const before = lintFindings(root, result());
  assert.equal(compareLintBaseline([], baseline(before)).stale.length, 1);
});

test('moving unchanged code does not create a new lint error', () => {
  const before = lintFindings(root, result());
  const after = lintFindings(root, result('\nconst a: any = 1;', [{ ...message, line: 2 }]));
  assert.equal(compareLintBaseline(after, baseline(before)).added.length, 0);
});

test('a parser failure fingerprints the whole file, including code after the failure', () => {
  const fatal = { ...message, fatal: true, ruleId: null };
  const before = lintFindings(root, result('invalid syntax\nold code', [fatal]));
  const after = lintFindings(root, result('invalid syntax\nnew code', [fatal]));
  assert.equal(compareLintBaseline(after, baseline(before)).added.length, 1);
});

test('warnings retain the existing non-blocking ESLint behavior', () => {
  assert.equal(lintFindings(root, result('anything', [{ ...message, severity: 1 }])).length, 0);
});

test('duplicate or malformed allowance lists fail closed', () => {
  const findings = lintFindings(root, result());
  const invalid = baseline([...findings, ...findings]);
  assert.throws(() => compareLintBaseline(findings, invalid), /duplicate/);
});

test('diagnostic location lines are portable across checkout roots, separators and CRLF', () => {
  const variants = [
    ['C:\\work\\one\\src\\fixture.ts', 'C:\\work\\one\\src\\fixture.ts'],
    ['D:/other/two/src/fixture.ts', 'd:\\other\\two\\src\\fixture.ts'],
    ['/tmp/another/src/fixture.ts', '/tmp/another/src/fixture.ts'],
  ];
  for (const [filename, location] of variants) {
    assert.equal(normalizeLintMessage(`Existing issue\r\n\r\n  ${location}:7:8\r\n> code`, filename, 'src/fixture.ts'),
      'Existing issue\n\n  <repo>/src/fixture.ts:7:8\n> code');
  }
});

test('only the reported file location is normalized; inline paths and code remain exact', () => {
  const filename = '/checkout/src/fixture.ts';
  const untouched = `Message mentions ${filename}:7:8\n/checkout/src/other.ts:7:8\n> ${filename}:7:8\n${filename}:not-a-location`;
  assert.equal(normalizeLintMessage(untouched, filename, 'src/fixture.ts'), untouched);
});

test('portable locations keep exact findings while changed message content is rejected', () => {
  const otherRoot = resolve(root, 'another-checkout');
  const diagnostic = filename => ({ ...message, message: `Existing issue\n${filename}:1:8\n> code` });
  const before = lintFindings(root, result(undefined, [diagnostic(resolve(root, 'fixture.ts'))]));
  const otherResult = [{ filePath: resolve(otherRoot, 'fixture.ts'), source: 'const a: any = 1;', messages: [diagnostic(resolve(otherRoot, 'fixture.ts'))] }];
  const after = lintFindings(otherRoot, otherResult);
  assert.deepEqual(compareLintBaseline(after, baseline(before)), { added: [], stale: [], known: 1 });
  otherResult[0].messages[0].message += '\nChanged meaning';
  assert.equal(compareLintBaseline(lintFindings(otherRoot, otherResult), baseline(before)).added.length, 1);
});
