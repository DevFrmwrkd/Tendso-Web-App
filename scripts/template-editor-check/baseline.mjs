/** The list of existing problems. It can only get shorter. */
import { execFileSync } from 'node:child_process';
import { CheckError } from './build.mjs';

export const BASELINE_FILE = 'scripts/template-editor-baseline.json';

export function parseBaseline(text, name = BASELINE_FILE) {
  const value = JSON.parse(text);
  const valid = value?.schemaVersion === 1 && value.designs && typeof value.designs === 'object' && !Array.isArray(value.designs)
    && Object.values(value.designs).every(list => Array.isArray(list) && list.length && new Set(list).size === list.length && list.every(item => typeof item === 'string' && item.includes('|')));
  if (!valid) throw new CheckError(`${name} is not a valid baseline. Restore it from main.`);
  return value.designs;
}

/** Sorted, one entry per line, so a review shows exactly which entries went away. */
export function formatBaseline(designs) {
  const sorted = Object.keys(designs).filter(code => designs[code].length).sort().map(code => [code, [...designs[code]].sort()]);
  return JSON.stringify({ schemaVersion: 1, designs: Object.fromEntries(sorted) }, null, 2) + '\n';
}

const subtract = (from, take) => Object.entries(from).flatMap(([code, items]) => items.filter(item => !take[code]?.includes(item)).map(item => ({ code, item })));

/** A partial run cannot tell a fixed entry from one it did not look at, so it reports no stale entries. */
export function compareBaseline({ found, allowed, main = null, partial = false }) {
  return {
    fresh: subtract(found, allowed),
    stale: partial ? [] : subtract(allowed, found),
    added: main ? subtract(allowed, main) : [],
  };
}

export function pruneBaseline(allowed, found) {
  return Object.fromEntries(Object.entries(allowed).map(([code, items]) => [code, items.filter(item => found[code]?.includes(item))]));
}

/** Main's copy, or null when main does not have the file yet. */
export function mainBaseline(root) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  try { git(['rev-parse', '--verify', 'origin/main^{commit}']); }
  catch { throw new CheckError('Cannot compare the baseline with main: this checkout has no origin/main. Run `git fetch origin main`.'); }
  if (!git(['ls-tree', '--name-only', 'origin/main', '--', BASELINE_FILE]).trim()) return null;
  return parseBaseline(git(['show', `origin/main:${BASELINE_FILE}`]), `origin/main:${BASELINE_FILE}`);
}
