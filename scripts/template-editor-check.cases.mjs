/** Small pages for each rule of scripts/check-template-editor.mjs. Run: node --test scripts/template-editor-check.cases.mjs */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { APPROVED_TEXT, designFindings, designWords } from './template-editor-check/analyze.mjs';
import { BASELINE_FILE, compareBaseline, formatBaseline, mainBaseline, parseBaseline, pruneBaseline } from './template-editor-check/baseline.mjs';
import { checkAstroPackages, pageFolder, removeScratch, routeSource, routerImports, sharedStylesWorker } from './template-editor-check/build.mjs';
import { VISIBILITY_KEYS, buildVersions, markersSeen } from './template-editor-check/content.mjs';
import { loadEditor, offeredPaths } from './template-editor-check/editor.mjs';
import { WIDTHS, checkControl, closeBrowser, findBrowser, widthFindings } from './template-editor-check/widths.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const editor = await loadEditor(root);
const { versions, markers } = buildVersions(editor.GENERIC_CONTENT_SCHEMA);
const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), 'template-editor-cases-'));

/** The marker the `full` version holds at a path, so the samples read like built pages. */
const at = dotted => dotted.split('.').reduce((node, key) => node[key], versions.full.content);
const TITLE = `<h2 data-field="services.headline">${at('services.headline')}</h2>`;
const GOOD = `<header><a data-field="business_name">${at('business_name')}</a></header><main><section id="services">${TITLE}</section></main>`;
const EMPTY = `<header><a data-field="business_name">${at('business_name')}</a></header>`;
/** Findings of one made-up design; `change` replaces the HTML of single versions. */
const inspect = (change = {}, offered = ['business_name', 'services.headline']) => [...designFindings({
  pages: new Map(Object.entries({ full: GOOD, 'backup-a': GOOD, 'backup-b': GOOD, bare: GOOD, empty: EMPTY, hidden: EMPTY, ...change })),
  offered: new Set(offered), markers, isSchemaPath: editor.isSchemaEditablePath, groupBlock: editor.GROUP_BLOCK,
})].sort();

test('a design that only shows its fields has no findings', () => {
  assert.deepEqual(inspect(), []);
});

test('fixed: words the design prints itself, in text and in spoken labels', () => {
  assert.deepEqual(inspect({ full: `${GOOD}<p>Since 1998, with care</p>` }), ['fixed|Since #, with care']);
  assert.deepEqual(inspect({ full: `${GOOD}<p>Ask ${at('business_name')} about it</p>` }), ['fixed|Ask about it']);
  assert.deepEqual(inspect({ full: `${GOOD}<img alt="Our lovely shop"><input placeholder="Your name"><a title="More" aria-label="Read on">${at('tagline')}</a>` }),
    ['fixed|alt: Our lovely shop', 'fixed|aria-label: Read on', 'fixed|placeholder: Your name', 'fixed|title: More']);
});

test('fixed: decoration, single letters, styles and whole field values are not words', () => {
  const values = [at('contact.phone'), at('contact.email').toUpperCase(), at('hero.cta1.href'), at('location.lat')].join(' · ');
  assert.deepEqual(inspect({ full: `${GOOD}<style>p{color:red}</style><script>let a</script><p>01 / ↗ A ${values}</p>` }), []);
});

test('fixed: approved words need an exact match', () => {
  for (const words of APPROVED_TEXT.keys()) assert.equal(designWords(`${words} →`), '');
  assert.equal(designWords('Contact us'), 'Contact us');
  assert.equal(designWords('contact'), 'contact');
  for (const reason of APPROVED_TEXT.values()) assert.ok(reason.length > 10);
});

test('fixed: system data needs an editable hook around it', () => {
  const city = versions.full.content.business_city;
  assert.deepEqual(inspect({ full: `${GOOD}<p>${city}</p>` }), ['fixed|{city}']);
  assert.deepEqual(inspect({ full: `${GOOD}<p data-field="business_name">${city}</p>` }), []);
  assert.deepEqual(inspect({ full: `${GOOD}<img data-field="business_name" alt="${city}">` }), ['fixed|alt: {city}']);
});

test('fallback: words that only appear once a field is empty', () => {
  assert.deepEqual(inspect({ bare: `${GOOD}<p>Come and see us</p>` }), ['fallback|Come and see us']);
  assert.deepEqual(inspect({ empty: `${EMPTY}<p>Come and see us</p>` }), ['fallback|Come and see us']);
  assert.deepEqual(inspect({ bare: `${GOOD}<p>Come and see us</p>`, 'backup-b': `${GOOD}<p>Come and see us</p>` }), ['fixed|Come and see us']);
});

test('no-input: hooks the editor has no field for', () => {
  assert.deepEqual(inspect({ full: `${GOOD}<p data-field="services.items.3.body"></p><a data-href-field="footer.legal"></a>` }), ['no-input|footer.legal', 'no-input|services.items.N.body']);
  assert.deepEqual(inspect({ full: `${GOOD}<a data-field="nav.0.label"></a><img data-image-field="gallery.items.0.image"><img data-image-field="services.list.2.image">` }), []);
  assert.deepEqual(inspect({ full: `${GOOD}<img data-image-field="services.banner">` }), ['no-input|services.banner']);
});

test('dead-input: a field counts as working if any filled version shows it', () => {
  const offered = ['business_name', 'services.headline', 'services.sub'];
  assert.deepEqual(inspect({}, offered), ['dead-input|services.sub']);
  assert.deepEqual(inspect({ 'backup-b': `${GOOD}<p data-field="services.sub">${at('services.sub')}</p>` }, offered), []);
});

test('dead-input: a setting without words has to change the page', () => {
  const offered = ['business_name', 'services.headline', 'hero.scrim'];
  assert.deepEqual(inspect({ 'probe-scrim': GOOD }, offered), ['dead-input|hero.scrim']);
  assert.deepEqual(inspect({ 'probe-scrim': `${GOOD}<i data-scrim="strong"></i>` }, offered), []);
});

test('still-shows: empty and blank sections, but not the hero or the footer', () => {
  assert.deepEqual(inspect({ empty: GOOD }), ['still-shows|empty SERVICES']);
  assert.deepEqual(inspect({ empty: `${EMPTY}<section id="team"><div></div></section><section class="band wide"></section>` }), ['still-shows|blank section #team', 'still-shows|blank section .band']);
  assert.deepEqual(inspect({ empty: `${EMPTY}<section id="top"><h1 data-field="business_name">${at('business_name')}</h1><a data-field="hero.sub"></a></section><footer><p data-field="footer.brand">${at('business_name')}</p></footer>` },
    ['business_name', 'services.headline', 'hero.sub', 'footer.brand']).filter(item => item.startsWith('still-shows')), []);
  assert.ok(inspect({ empty: `${EMPTY}<section id="promise"><p>We care</p></section>` }).includes('still-shows|unmarked section #promise'));
});

test('still-shows: content left after every section is switched off', () => {
  assert.deepEqual(inspect({ hidden: GOOD }), ['still-shows|hidden SERVICES']);
  assert.deepEqual(inspect({ hidden: `<nav><a data-field="services.headline">${at('services.headline')}</a></nav>` }), []);
});

test('overflow: reported per width, and per open menu only when the closed page fits', () => {
  const fits = { over: 0, cut: [] }, scrolls = { over: 12, cut: [] }, cut = { over: 0, cut: ['div.card +40px'] };
  assert.deepEqual(widthFindings({ width: 360, closed: fits, open: null }), []);
  assert.deepEqual(widthFindings({ width: 360, closed: scrolls, open: scrolls }), ['overflow|360']);
  assert.deepEqual(widthFindings({ width: 768, closed: cut, open: null }), ['overflow|768']);
  assert.deepEqual(widthFindings({ width: 360, closed: fits, open: scrolls }), ['overflow|360 menu open']);
});

test('overflow: results are refused when the broken control page passes', () => {
  const control = over => WIDTHS.map(width => ({ page: '/__control', width, closed: { over, cut: [] }, open: null }));
  assert.doesNotThrow(() => checkControl(control(100)));
  assert.throws(() => checkControl(control(0)), /control page/);
  assert.throws(() => checkControl(control(100).slice(1)), /360px/);
});

test('page versions hold one value per field and match the builder', () => {
  const page = html => markersSeen(html, markers);
  assert.deepEqual([...page(JSON.stringify(versions.full.content))].sort(), [...new Set(markers.values())].sort());
  assert.equal(page(JSON.stringify(versions.empty.content)).size, 1);
  assert.equal(versions['backup-a'].content.about.signatureName, undefined);
  assert.equal(versions['backup-b'].content.services.items[1].meta, undefined);
  assert.ok(versions.full.content.services.items[1].meta);
  const builder = fs.readFileSync(path.join(root, 'lib/astro-builder.ts'), 'utf8');
  const block = builder.slice(builder.indexOf('visibility: {'), builder.indexOf('hero: {', builder.indexOf('visibility: {')));
  assert.deepEqual([...VISIBILITY_KEYS].sort(), [...block.matchAll(/^ {12}(\w+): vis\./gm)].map(match => match[1]).sort());
  // The builder drops these four by itself when they have no rows.
  for (const key of ['trustBlock', 'testimonialsBlock', 'credentialsBlock', 'gallerySection']) {
    assert.equal(versions.empty.visibility[key], false);
    assert.equal(versions.full.visibility[key], true);
  }
  assert.ok(Object.values(versions.hidden.visibility).every(value => value === false));
});

test('the editor is asked with its own catalog and field filter', () => {
  const offered = offeredPaths(editor, 'business:CA');
  assert.ok(offered.has('services.items.N.title') && offered.has('hero.cta1.href'));
  assert.ok(!offered.has('hero.scrim') || editor.isSchemaEditablePath('hero.scrim'));
});

test('the build uses the production page imports and only changes where CSS goes', () => {
  const router = fs.readFileSync(path.join(root, 'astro-site-template/src/pages/index.astro'), 'utf8');
  const imports = routerImports(router, editor.ALL_TEMPLATES.map(template => template.code));
  assert.equal(new Set(imports.map(item => item.file)).size, editor.ALL_TEMPLATES.length);
  assert.throws(() => routerImports(router, ['business:ZZ']), /does not import/);
  assert.match(routeSource(routerImports(router, ['generic:A']), [['generic:A', 'full']]), /import PageA from/);
  assert.equal(pageFolder('business:CA'), 'business-CA');
  const worker = fs.readFileSync(path.join(root, 'astro-site-template/build-worker.mjs'), 'utf8');
  assert.equal(sharedStylesWorker(worker).replace("'never'", "'always'"), worker);
  assert.throws(() => sharedStylesWorker('inlineStylesheets: "auto"'), /exactly one/);
  assert.throws(() => sharedStylesWorker(worker + worker), /exactly one/);
});

test('missing or different Astro packages stop the check with the command that fixes them', async () => {
  const folder = temporary();
  try {
    const lock = path.join(folder, 'package-lock.json'), modules = path.join(folder, 'node_modules');
    fs.writeFileSync(lock, JSON.stringify({ packages: { '': {}, 'node_modules/astro': { version: '5.0.0' }, 'node_modules/only-mac': { version: '1.0.0', optional: true } } }));
    await assert.rejects(checkAstroPackages(modules, lock), /astro \(locked 5\.0\.0, not installed\).*npm ci --omit=dev/s);
    fs.mkdirSync(path.join(modules, 'astro'), { recursive: true });
    fs.writeFileSync(path.join(modules, 'astro/package.json'), '{"version":"4.0.0"}');
    await assert.rejects(checkAstroPackages(modules, lock), /installed 4\.0\.0/);
    fs.writeFileSync(path.join(modules, 'astro/package.json'), '{"version":"5.0.0"}');
    await checkAstroPackages(modules, lock);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('cleaning up removes the link to the packages and never what it points at', async () => {
  const folder = temporary();
  try {
    const packages = path.join(folder, 'packages'), scratch = path.join(folder, 'scratch');
    fs.mkdirSync(packages); fs.writeFileSync(path.join(packages, 'keep.txt'), 'keep');
    fs.mkdirSync(path.join(scratch, 'site'), { recursive: true });
    fs.symlinkSync(packages, path.join(scratch, 'site/node_modules'), 'junction');
    await removeScratch(scratch);
    assert.equal(fs.existsSync(scratch), false);
    assert.equal(fs.readFileSync(path.join(packages, 'keep.txt'), 'utf8'), 'keep');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('a browser is found in its usual place or through TENDSO_CHECK_BROWSER, and is required', () => {
  const edge = path.join('C:/Programs', 'Microsoft/Edge/Application/msedge.exe');
  assert.equal(findBrowser({ env: { ProgramFiles: 'C:/Programs' }, platform: 'win32', exists: file => file === edge }), edge);
  assert.equal(findBrowser({ env: { TENDSO_CHECK_BROWSER: '/opt/chrome' }, platform: 'linux', exists: file => file === '/opt/chrome' }), '/opt/chrome');
  assert.throws(() => findBrowser({ env: { TENDSO_CHECK_BROWSER: '/gone' }, platform: 'linux', exists: () => false }), /does not exist/);
  assert.throws(() => findBrowser({ env: {}, platform: 'linux', exists: () => false }), /needs Chrome or Edge/);
});

test('closing the browser waits for it to end, and not again once a signal ended it', { timeout: 20_000 }, async t => {
  const start = () => { const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true }); t.after(() => child.kill()); return child; };
  const running = start();
  await once(running, 'spawn');
  await closeBrowser(running);
  assert.ok(running.signalCode, 'the browser was still running');

  const ended = start();
  await once(ended, 'spawn');
  ended.kill();
  await once(ended, 'exit');
  assert.equal(ended.exitCode, null);
  const waited = await Promise.race([closeBrowser(ended).then(() => 'done'), new Promise(resolve => { setTimeout(resolve, 2000, 'still waiting').unref(); })]);
  assert.equal(waited, 'done');
  await closeBrowser(undefined); // The browser never started.
});

test('the baseline only gets shorter', () => {
  const allowed = { 'generic:A': ['fixed|Explore', 'overflow|360'] };
  assert.deepEqual(compareBaseline({ found: allowed, allowed }), { fresh: [], stale: [], added: [] });
  assert.deepEqual(compareBaseline({ found: { 'generic:A': [...allowed['generic:A'], 'fixed|New'] }, allowed }).fresh, [{ code: 'generic:A', item: 'fixed|New' }]);
  assert.deepEqual(compareBaseline({ found: { 'generic:B': ['fixed|Explore'] }, allowed }).fresh, [{ code: 'generic:B', item: 'fixed|Explore' }]);
  const fixed = { 'generic:A': ['overflow|360'] };
  assert.deepEqual(compareBaseline({ found: fixed, allowed }).stale, [{ code: 'generic:A', item: 'fixed|Explore' }]);
  assert.deepEqual(compareBaseline({ found: fixed, allowed, partial: true }).stale, []);
  // Adding an entry by hand passes the first comparison, so it is also compared with main.
  assert.deepEqual(compareBaseline({ found: allowed, allowed, main: fixed }).added, [{ code: 'generic:A', item: 'fixed|Explore' }]);
  assert.deepEqual(pruneBaseline(allowed, { 'generic:A': ['overflow|360', 'fixed|New'] }), fixed);
});

test('the baseline file is sorted, one entry per line, and refused when damaged', () => {
  const text = formatBaseline({ 'generic:B': ['overflow|360', 'fixed|Explore'], 'generic:A': [], 'business:CA': ['fixed|Visit'] });
  assert.deepEqual(Object.entries(parseBaseline(text)), [['business:CA', ['fixed|Visit']], ['generic:B', ['fixed|Explore', 'overflow|360']]]);
  assert.equal(text.split('\n').filter(line => line.includes('|')).length, 3);
  for (const damaged of ['{}', '{"schemaVersion":2,"designs":{}}', '{"schemaVersion":1,"designs":{"a":["x|y","x|y"]}}', '{"schemaVersion":1,"designs":{"a":["words"]}}']) assert.throws(() => parseBaseline(damaged), /not a valid baseline/);
  const file = fs.readFileSync(path.join(root, BASELINE_FILE), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(formatBaseline(parseBaseline(file)), file);
});

test('the copy on main is read from Git, and a checkout without it is told what to run', () => {
  const folder = temporary(), env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Cases', '-c', 'user.email=cases@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', ...args], { cwd: folder, env, stdio: 'pipe' });
  try {
    git('init', '-q');
    assert.throws(() => mainBaseline(folder), /git fetch origin main/);
    git('commit', '-q', '--allow-empty', '-m', 'start');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    assert.equal(mainBaseline(folder), null);
    fs.mkdirSync(path.join(folder, 'scripts'));
    fs.writeFileSync(path.join(folder, BASELINE_FILE), formatBaseline({ 'generic:A': ['fixed|Explore'] }));
    git('add', '.'); git('commit', '-q', '-m', 'baseline'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    assert.deepEqual({ ...mainBaseline(folder) }, { 'generic:A': ['fixed|Explore'] });
  } finally { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }); }
});
