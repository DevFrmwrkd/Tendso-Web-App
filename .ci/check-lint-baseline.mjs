#!/usr/bin/env node
// Runs the unchanged ESLint rules. Only explicitly reviewed existing errors are
// tolerated; new/changed errors and stale allowances stop the push.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const hash = value => createHash('sha256').update(value).digest('hex');
const fingerprint = finding => JSON.stringify([
  finding.file, finding.rule, finding.message, finding.column, finding.endColumn,
  finding.sourceLineSha256, finding.fatal ? finding.sourceFileSha256 : null,
]);

// React's compiler diagnostics include the physical checkout path above their
// code frame. Canonicalize only that location line; message/code content stays
// exact, including any unrelated or inline paths.
export function normalizeLintMessage(message, filename, file) {
  const escape = value => value.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
  const absolute = filename.split(/[\\/]/).map(escape).join('[\\\\/]');
  const location = new RegExp(`(^|\\n)([ \\t]*)${absolute}(?=:\\d+(?::\\d+)?[ \\t]*(?:\\n|$))`, /^[a-z]:[\\/]/i.test(filename) ? 'gi' : 'g');
  return message.replace(/\r\n/g, '\n').replace(location, (_, start, indent) => `${start}${indent}<repo>/${file}`);
}

export function lintFindings(root, results) {
  if (!Array.isArray(results)) throw Error('ESLint did not return a result list.');
  const grouped = new Map();
  for (const result of results) {
    const filename = resolve(result.filePath);
    const file = relative(root, filename).split(sep).join('/');
    if (!file || file === '..' || file.startsWith('../') || isAbsolute(file)) throw Error('ESLint returned a file outside the checkout.');
    const errors = result.messages.filter(message => message.severity === 2);
    if (!errors.length) continue;
    const source = result.source ?? readFileSync(filename, 'utf8');
    const lines = source.split(/\r?\n/);
    for (const message of errors) {
      const fatal = message.fatal === true || message.ruleId == null;
      const finding = {
        file, rule: message.ruleId ?? '<parser>', message: normalizeLintMessage(message.message, filename, file),
        column: message.column ?? 0, endColumn: message.endColumn ?? 0,
        sourceLineSha256: hash(lines[(message.line ?? 1) - 1] ?? ''),
        fatal, ...(fatal ? { sourceFileSha256: hash(source.replace(/\r\n/g, '\n')) } : {}),
        reviewedLine: message.line ?? 0, count: 1,
      };
      finding.id = hash(fingerprint(finding));
      const previous = grouped.get(finding.id);
      if (previous) previous.count += 1;
      else grouped.set(finding.id, finding);
    }
  }
  return [...grouped.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function compareLintBaseline(findings, baseline) {
  if (baseline?.schemaVersion !== 1 || !/^[a-f0-9]{40}$/.test(baseline.reviewedCommit ?? '')
      || !Array.isArray(baseline.allowed)) throw Error('Invalid reviewed ESLint baseline.');
  const allowed = new Map();
  for (const entry of baseline.allowed) {
    if (typeof entry.file !== 'string' || entry.file.startsWith('/') || entry.file.includes('\\')
        || entry.file.split('/').includes('..') || typeof entry.rule !== 'string'
        || typeof entry.message !== 'string' || !Number.isInteger(entry.count) || entry.count < 1
        || typeof entry.reason !== 'string' || !entry.reason.trim()
        || entry.id !== hash(fingerprint(entry)) || allowed.has(entry.id)) {
      throw Error('Malformed or duplicate ESLint allowance.');
    }
    allowed.set(entry.id, entry);
  }
  const actual = new Map(findings.map(entry => [entry.id, entry]));
  const added = findings.flatMap(entry => {
    const extra = entry.count - (allowed.get(entry.id)?.count ?? 0);
    return extra > 0 ? [{ ...entry, count: extra }] : [];
  });
  const stale = baseline.allowed.flatMap(entry => {
    const resolved = entry.count - (actual.get(entry.id)?.count ?? 0);
    return resolved > 0 ? [{ ...entry, count: resolved }] : [];
  });
  return { added, stale, known: findings.reduce((sum, entry) => sum + Math.min(entry.count, allowed.get(entry.id)?.count ?? 0), 0) };
}

export async function main(args = process.argv.slice(2)) {
  if (args.length) throw Error('Usage: node .ci/check-lint-baseline.mjs. This checker cannot refresh its baseline.');
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const { ESLint } = await import('eslint');
  const results = await new ESLint({ cwd: root, cache: false }).lintFiles(['.']);
  if (!results.length) throw Error('ESLint inspected no files.');
  const baseline = JSON.parse(readFileSync(resolve(root, '.ci/lint-baseline.json'), 'utf8'));
  const findings = lintFindings(root, results);
  const comparison = compareLintBaseline(findings, baseline);
  for (const entry of comparison.added) console.error(`NEW ERROR ${entry.file}:${entry.reviewedLine} ${entry.rule}: ${entry.message} (${entry.count})`);
  for (const entry of comparison.stale) console.error(`RESOLVED ERROR ${entry.file} ${entry.rule}: remove ${entry.count} reviewed allowance(s).`);
  const warnings = results.reduce((sum, result) => sum + result.warningCount, 0);
  console.log(`ESLint inspected ${results.length} files: ${comparison.known} reviewed existing errors, ${warnings} warnings, ${comparison.added.reduce((sum, item) => sum + item.count, 0)} new errors, ${comparison.stale.reduce((sum, item) => sum + item.count, 0)} stale allowances.`);
  console.log('The original npm run lint remains strict and still reports the existing debt. No lint rules were disabled.');
  return comparison.added.length || comparison.stale.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
