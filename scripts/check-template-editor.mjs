#!/usr/bin/env node
/**
 * Builds every design in the editor's catalog with a marker in every field and
 * fails when an admin could not fix the page from the editor:
 *
 *   fixed        words the design prints that no field holds
 *   fallback     stand-in words that appear once a field is empty
 *   no-input     text marked editable that the editor offers no input for
 *   dead-input   an input the editor offers that changes nothing
 *   still-shows  a section left on the page when it is empty or switched off
 *   overflow     content running off the side at 360, 768 or 1440 px
 *
 * Existing problems are listed in scripts/template-editor-baseline.json. That
 * list only gets shorter: a new design gets no entries, and an entry that no
 * longer applies has to be removed.
 *
 *   node scripts/check-template-editor.mjs
 *   node scripts/check-template-editor.mjs --only "business:C[AB]"    a quick look at part of the catalog
 *   node scripts/check-template-editor.mjs --prune                    drop fixed entries
 *   node scripts/check-template-editor.mjs --astro-node-modules <dir> packages installed elsewhere
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { designFindings } from './template-editor-check/analyze.mjs';
import { BASELINE_FILE, compareBaseline, formatBaseline, mainBaseline, parseBaseline, pruneBaseline } from './template-editor-check/baseline.mjs';
import { CheckError, buildPages, checkAstroPackages, pageFolder, removeScratch } from './template-editor-check/build.mjs';
import { PROBES, buildVersions } from './template-editor-check/content.mjs';
import { loadEditor, offeredPaths } from './template-editor-check/editor.mjs';
import { findBrowser, measureWidths } from './template-editor-check/widths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HINTS = {
  fixed: 'Bind these words to a field, or remove them.',
  fallback: 'Leave the spot out when its field is empty.',
  'no-input': 'Use a path the editor offers. Run node scripts/gen-template-fields.mjs after changing hooks.',
  'dead-input': 'Show this field on the page, or stop naming its path in the design.',
  'still-shows': 'Leave the section out when it is empty or switched off.',
  overflow: 'Let the content wrap or shrink at this width.',
};

/** Builds and inspects the designs `only` matches. Returns code -> sorted findings. */
export async function inspectTemplates({ root = ROOT, only, modules = path.join(root, 'astro-site-template/node_modules'), log = console.log } = {}) {
  const browser = findBrowser();
  await checkAstroPackages(modules, path.join(root, 'astro-site-template/package-lock.json'));
  const editor = await loadEditor(root), catalog = editor.ALL_TEMPLATES.map(template => template.code);
  const codes = catalog.filter(code => !only || only.test(code));
  if (!codes.length) throw new CheckError('No design in the catalog matches --only.');
  const { versions, markers } = buildVersions(editor.GENERIC_CONTENT_SCHEMA);
  const offered = new Map(codes.map(code => [code, offeredPaths(editor, code)]));
  const pages = codes.flatMap(code => Object.keys(versions).filter(version => !PROBES[version] || offered.get(code).has(PROBES[version].path)).map(version => [code, version]));

  await fs.mkdir(path.join(root, 'output'), { recursive: true });
  const scratch = await fs.mkdtemp(path.join(root, 'output/template-editor-check-'));
  try {
    let started = Date.now();
    const lap = () => { const seconds = ((Date.now() - started) / 1000).toFixed(1); started = Date.now(); return `${seconds}s`; };
    log(`Building ${designCount(codes.length)} in ${pages.length} page versions...`);
    const dist = await buildPages({ root, modules, scratch, codes, pages, versions });
    log(`Built in ${lap()}. Checking fields and widths...`);
    const analyze = async () => {
      const found = new Map();
      for (const code of codes) {
        const names = pages.filter(([design]) => design === code).map(([, version]) => version).filter(version => version !== 'long');
        const html = await Promise.all(names.map(version => fs.readFile(path.join(dist, pageFolder(code), version, 'index.html'), 'utf8')));
        found.set(code, designFindings({ pages: new Map(names.map((version, index) => [version, html[index]])), offered: offered.get(code), markers, isSchemaPath: editor.isSchemaEditablePath, groupBlock: editor.GROUP_BLOCK }));
        await nextTurn(); // Let the page server answer the browser between designs.
      }
      return found;
    };
    const [fields, widths] = await Promise.all([analyze(), measureWidths({ dist, codes, version: 'long', browser, profile: path.join(scratch, 'browser') })]);
    log(`Checked in ${lap()} (${widths.views} screen views).`);
    return { found: Object.fromEntries(codes.map(code => [code, [...fields.get(code), ...widths.found.get(code)].sort()])), notes: widths.notes };
  } finally {
    await removeScratch(scratch);
  }
}

const count = list => `${list.length} ${list.length === 1 ? 'entry' : 'entries'}`;
const designCount = number => `${number} ${number === 1 ? 'design' : 'designs'}`;

function printFindings(title, list, notes = []) {
  console.error(`\n${title}`);
  for (const code of new Set(list.map(entry => entry.code))) {
    console.error(`  ${code}`);
    for (const { item } of list.filter(entry => entry.code === code)) {
      const detail = notes.find(note => note.code === code && note.item === item)?.detail;
      console.error(`    ${item}${detail ? `  (${detail})` : ''}`);
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: { only: { type: 'string' }, prune: { type: 'boolean' }, 'astro-node-modules': { type: 'string' } } });
  if (values.only && values.prune) throw new CheckError('--prune needs the whole catalog. Run it without --only.');
  const file = path.join(ROOT, BASELINE_FILE), allowed = parseBaseline(await fs.readFile(file, 'utf8')), mainCopy = mainBaseline(ROOT);
  const { found, notes } = await inspectTemplates({ only: values.only ? new RegExp(values.only) : undefined, modules: values['astro-node-modules'] && path.resolve(values['astro-node-modules']) });
  if (!mainCopy) console.log('Main has no baseline yet, so added entries could not be compared with it.');

  let current = allowed;
  if (values.prune) {
    current = pruneBaseline(allowed, found);
    await fs.writeFile(file, formatBaseline(current));
    console.log(`Removed ${count(compareBaseline({ found, allowed }).stale)} from ${BASELINE_FILE}.`);
  }
  const { fresh, stale, added } = compareBaseline({ found, allowed: current, main: mainCopy, partial: !!values.only });
  if (fresh.length) {
    printFindings(`New problems (${fresh.length}):`, fresh, notes);
    console.error('\nHow to fix them:');
    for (const rule of new Set(fresh.map(({ item }) => item.split('|')[0]))) console.error(`  ${rule}: ${HINTS[rule]}`);
  }
  if (stale.length) printFindings(`Fixed problems still listed in ${BASELINE_FILE} (${stale.length}). Run node scripts/check-template-editor.mjs --prune:`, stale);
  if (added.length) printFindings(`Entries that are not on main (${added.length}). The list only gets shorter; fix the design instead:`, added);
  if (fresh.length || stale.length || added.length) { process.exitCode = 1; return; }
  const designs = Object.keys(found).length, known = Object.values(found).flat().length;
  console.log(values.only
    ? `Partial check passed: ${designCount(designs)} matching ${values.only}, without the CSS of the others. The full check still has to run.`
    : `Template editor check passed: ${designCount(designs)}, ${count(Object.values(current).flat())} of known debt in ${designCount(Object.values(found).filter(list => list.length).length)}.`);
  if (values.only && known) console.log(`Known debt left here: ${count(Object.values(found).flat())}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof CheckError ? `\n${error.message}` : error); process.exitCode = 1; });
}
