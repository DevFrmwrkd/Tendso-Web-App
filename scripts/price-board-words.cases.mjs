/**
 * Price Board prints the shop name beside the menu twice, in the header and the
 * footer. An ordinary menu once took the whole row there and broke the name and
 * address into single letters, which no overflow check can see. This builds the
 * page and looks in a real browser for words split over two lines.
 * Run: node --test scripts/price-board-words.cases.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPages, checkAstroPackages, pageFolder, removeScratch } from './template-editor-check/build.mjs';
import { buildVersions } from './template-editor-check/content.mjs';
import { loadEditor } from './template-editor-check/editor.mjs';
import { findBrowser } from './template-editor-check/widths.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CODE = 'services:CY';
const WIDTHS = [768, 820, 900, 960, 1024, 1280, 1440];
const MENU = [
  ['Our services', '#services'], ['Why us', '#why'], ['Our work', '#work'], ['About us', '#about'],
  ['How it works', '#how'], ['Customer reviews', '#reviews'], ['Areas we serve', '#areas'], ['Visit us', '#visit'],
];
const NAMES = ['Dela Cruz Laundry & Dry Cleaning', 'Santos Refrigeration & Airconditioning Services'];
/** The design's own narrow headings, and a wide font like the ones an admin can pick. */
const HEADINGS = ['', '"Arial Black", Verdana, sans-serif'];

/** Runs inside the browser. One frame per width; the menu is shortened the way a shorter list would print it. */
async function measure({ page, widths, names, headings, menus }) {
  const splitWords = (view, box) => {
    const found = [], texts = view.document.createTreeWalker(box, view.NodeFilter.SHOW_TEXT);
    for (let node; (node = texts.nextNode());) {
      if (!node.parentElement.checkVisibility() || node.parentElement.closest('script,style')) continue;
      for (const word of node.nodeValue.matchAll(/[^\s-]+/g)) {
        const range = view.document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (new Set([...range.getClientRects()].filter(rect => rect.width > .5).map(rect => Math.round(rect.top))).size > 1) found.push(word[0]);
      }
    }
    return found;
  };
  const result = { control: splitWords(window, document.getElementById('control')), views: 0, split: [] };
  await Promise.all(widths.map(async width => {
    const frame = document.createElement('iframe');
    frame.style.cssText = `border:0;height:900px;width:${width}px`;
    frame.src = page;
    await new Promise(resolve => { frame.onload = resolve; document.body.append(frame); });
    const view = frame.contentWindow, body = view.document;
    const lists = [[...body.querySelectorAll('.pb-top .pb-link')], [...body.querySelectorAll('.pb-main .pb-links > li')]];
    if (lists.some(list => list.length !== Math.max(...menus))) throw new Error(`expected ${Math.max(...menus)} links, got ${lists.map(list => list.length)}`);
    for (const heading of headings) for (const name of names) for (const links of menus) {
      if (heading) body.documentElement.style.setProperty('--disp', heading); else body.documentElement.style.removeProperty('--disp');
      for (const shop of body.querySelectorAll('.pb-shop')) shop.textContent = name;
      for (const list of lists) list.forEach((link, index) => { link.style.display = index < links ? '' : 'none'; });
      for (const [where, selector] of [['header', '.pb-top'], ['footer', '.pb-main']]) {
        result.views++;
        const words = splitWords(view, body.querySelector(selector));
        if (words.length) result.split.push(`${where} ${width}px, ${links} links${heading ? ', wide font' : ''}: ${words.join(' ')}`);
      }
    }
  }));
  return result;
}

/** Opens the built page in Chrome or Edge without outside network and returns what `measure` found. */
async function look(dist, profile, options) {
  const host = `<!doctype html><body><p id="control" style="width:1ch;overflow-wrap:anywhere">Control</p><script>(${measure})(${JSON.stringify(options)})
    .catch(error => ({ error: String(error) })).then(result => fetch('/result', { method: 'POST', body: JSON.stringify(result) }))</script>`;
  let server, browser, timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The browser did not answer within 90 seconds.')), 90_000);
      server = http.createServer(async (request, response) => {
        if (request.url === '/result') {
          let body = '';
          for await (const chunk of request) body += chunk;
          response.end();
          resolve(JSON.parse(body));
          return;
        }
        const file = path.join(dist, decodeURIComponent(request.url.split('?')[0]));
        const data = request.url === '/' ? host : file.startsWith(dist + path.sep) ? await fs.readFile(file).catch(() => null) : null;
        response.writeHead(data === null ? 404 : 200, { 'content-type': file.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8' });
        response.end(data ?? '');
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        browser = spawn(findBrowser(), ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-sync',
          `--user-data-dir=${profile}`, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore', windowsHide: true });
        browser.once('error', reject);
        browser.once('exit', status => reject(new Error(`The browser closed (exit ${status}) before it answered.`)));
      });
    });
  } finally {
    clearTimeout(timer);
    if (browser?.pid && browser.exitCode === null) await new Promise(resolve => { browser.once('exit', resolve); browser.kill(); });
    server?.closeAllConnections();
    server?.close();
  }
}

test('no word of the name, menu or address is split with 5 to 8 two-word links at 768 to 1440 px', async () => {
  const modules = path.join(root, 'astro-site-template/node_modules');
  await checkAstroPackages(modules, path.join(root, 'astro-site-template/package-lock.json'));
  const page = structuredClone(buildVersions((await loadEditor(root)).GENERIC_CONTENT_SCHEMA).versions.long);
  page.content.navbar_links = page.layout.navLinks = MENU.map(([label, href]) => ({ label, href }));
  page.content.footer.explore = { links: [] }; // The footer then repeats the menu, as it does for most shops.
  page.content.gallery.items = ['a', 'b'].map(name => ({ image: `/${name}.webp` })); // The shared test data repeats one photo, which this design shows once.
  page.content.contact.address = '12 Sampaguita Street, Dasmariñas, Cavite';

  await fs.mkdir(path.join(root, 'output'), { recursive: true });
  const scratch = await fs.mkdtemp(path.join(root, 'output/price-board-words-'));
  try {
    const dist = await buildPages({ root, modules, scratch, codes: [CODE], pages: [[CODE, 'menu']], versions: { menu: page } });
    const menus = [5, 6, 7, 8];
    const result = await look(dist, path.join(scratch, 'browser'), { page: `/${pageFolder(CODE)}/menu/index.html`, widths: WIDTHS, names: NAMES, headings: HEADINGS, menus });
    assert.equal(result.error, undefined);
    assert.deepEqual(result.control, ['Control'], 'The check did not notice its own split word, so it cannot be trusted.');
    assert.equal(result.views, WIDTHS.length * NAMES.length * HEADINGS.length * menus.length * 2);
    assert.deepEqual(result.split, []);
  } finally {
    await removeScratch(scratch);
  }
});
