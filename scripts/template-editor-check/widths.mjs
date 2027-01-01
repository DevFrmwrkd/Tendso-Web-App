/** Opens built pages in a real browser and reports content that runs off the side of the screen. */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { CheckError, pageFolder } from './build.mjs';

export const WIDTHS = [360, 768, 1440];
const CONTROL = '__control';
const LANES = 3;
const LIMIT_MS = 5 * 60_000;

/** Chrome or Edge from their standard folders, or the path in TENDSO_CHECK_BROWSER. */
export function findBrowser({ env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  if (env.TENDSO_CHECK_BROWSER) {
    if (exists(env.TENDSO_CHECK_BROWSER)) return env.TENDSO_CHECK_BROWSER;
    throw new CheckError(`TENDSO_CHECK_BROWSER points to a file that does not exist: ${env.TENDSO_CHECK_BROWSER}`);
  }
  const programs = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'];
  const candidates = platform === 'win32'
    ? programs.flatMap(program => [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean).map(folder => path.join(folder, program)))
    : platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  const found = candidates.find(candidate => exists(candidate));
  if (!found) throw new CheckError('The width check needs Chrome or Edge. Install one, or set TENDSO_CHECK_BROWSER to the browser program file.');
  return found;
}

/** Ends the browser and waits until it is gone. One that was ended by a signal has no exit code and sends no second exit event. */
export async function closeBrowser(browser) {
  if (!browser?.pid || browser.exitCode !== null || browser.signalCode !== null) return;
  await new Promise(resolve => { browser.once('exit', resolve); browser.kill(); });
}

/** Runs inside the browser. Each page gets a fresh iframe per width, so its scripts start at that width. */
async function measure({ pages, widths, lanes }) {
  const send = result => fetch('/result', { method: 'POST', body: JSON.stringify(result) });
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const shown = element => element.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true });
  const jobs = pages.flatMap(page => widths.map(width => ({ page, width })));
  const look = (view, width) => {
    const { document: page } = view, cut = [];
    // Inside a scrolling or clipping box a wide child is on purpose. The page body does not count as one.
    const boxed = element => { for (let box = element.parentElement; box && box !== page.body; box = box.parentElement) if (view.getComputedStyle(box).overflowX !== 'visible') return true; return false; };
    for (const element of page.body.querySelectorAll('*')) {
      const { left, right, width: size } = element.getBoundingClientRect();
      if (size && right > width + 1 && left < width && shown(element) && !boxed(element)) cut.push(`${element.tagName.toLowerCase()}.${(element.getAttribute('class') ?? '').split(' ')[0]} +${Math.round(right - width)}px`);
    }
    return { over: page.documentElement.scrollWidth - width, cut: cut.slice(0, 3) };
  };
  const openMenus = page => {
    let opened = 0;
    for (const menu of page.querySelectorAll('header details:not([open]),nav details:not([open])')) if (shown(menu)) { menu.open = true; opened++; }
    for (const button of page.querySelectorAll('header button[aria-expanded="false"],nav button[aria-expanded="false"]')) if (shown(button)) { button.click(); opened++; }
    return opened;
  };
  const run = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const { page, width } = job, frame = document.createElement('iframe');
      try {
        frame.style.cssText = `border:0;height:900px;width:${width}px`;
        frame.src = page;
        await new Promise(resolve => { frame.onload = resolve; document.body.append(frame); });
        const view = frame.contentWindow, still = view.document.createElement('style');
        still.textContent = '*,*::before,*::after{transition-duration:0s!important;transition-delay:0s!important;animation-duration:1ms!important;animation-delay:0s!important}';
        view.document.head.append(still);
        await pause(30);
        const closed = look(view, width);
        const opened = openMenus(view.document);
        if (opened) await pause(30);
        await send({ page, width, inner: view.innerWidth, closed, open: opened ? look(view, width) : null });
      } catch (error) { await send({ page, width, error: String(error) }); }
      frame.remove();
    }
  };
  await Promise.all(Array.from({ length: lanes }, run));
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const PHOTO = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"/>';

function serve(dist, pages, onResult) {
  return http.createServer((request, response) => {
    const reply = (type, body, status = 200) => { response.writeHead(status, { 'content-type': type }); response.end(body); };
    const url = decodeURIComponent(request.url.split('?')[0]);
    if (url === '/result') {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => { reply('text/plain', ''); onResult(JSON.parse(body)); });
    } else if (url === '/') reply(TYPES['.html'], `<!doctype html><body style="margin:0"><script>(${measure})(${JSON.stringify({ pages, widths: WIDTHS, lanes: LANES })})</script>`);
    else if (url === `/${CONTROL}`) reply(TYPES['.html'], '<!doctype html><body style="margin:0;overflow-x:hidden"><div class="too-wide" style="width:1600px">x</div>');
    else if (url.startsWith('/qz/')) reply(TYPES['.svg'], PHOTO);
    else {
      const file = path.join(dist, url);
      if (!file.startsWith(dist + path.sep)) { reply('text/plain', '', 404); return; }
      fs.readFile(file, (error, data) => error ? reply('text/plain', '', 404) : reply(TYPES[path.extname(file)] ?? 'application/octet-stream', data));
    }
  });
}

/** The findings of one page at one width, e.g. `360` and `360 menu open`. */
export function widthFindings({ width, closed, open }) {
  const wide = view => view && (view.over > 0 || view.cut.length > 0);
  // Already reported with the menu closed: opening it adds nothing.
  return wide(closed) ? [`overflow|${width}`] : wide(open) ? [`overflow|${width} menu open`] : [];
}

/** The control page is broken on purpose. If it passes, the measurement itself does not work. */
export function checkControl(results) {
  for (const width of WIDTHS) {
    const control = results.find(result => result.page === `/${CONTROL}` && result.width === width);
    if (!control || !widthFindings(control).length) throw new CheckError(`The width check did not notice its own broken control page at ${width}px, so its results cannot be trusted.`);
  }
}

/** Returns code -> findings, plus which elements stuck out. */
export async function measureWidths({ dist, codes, version, browser, profile }) {
  const byPage = new Map(codes.map(code => [`/${pageFolder(code)}/${version}/index.html`, code]));
  const pages = [`/${CONTROL}`, ...byPage.keys()], expected = pages.length * WIDTHS.length, results = [];
  let server, child, timer;
  try {
    await new Promise((resolve, reject) => {
      server = serve(dist, pages, result => { results.push(result); if (results.length === expected) resolve(); });
      timer = setTimeout(() => reject(new CheckError(`The width check stopped after ${LIMIT_MS / 60_000} minutes with ${results.length} of ${expected} views measured.`)), LIMIT_MS);
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        child = spawn(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
          '--disable-background-networking', '--disable-component-update', '--disable-sync', `--user-data-dir=${profile}`,
          '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore', windowsHide: true });
        child.once('error', reject);
        child.once('exit', status => { if (results.length < expected) reject(new CheckError(`The browser closed (exit ${status}) after ${results.length} of ${expected} views.`)); });
      });
    });
  } finally {
    clearTimeout(timer);
    await closeBrowser(child);
    server?.closeAllConnections();
    server?.close();
  }
  const broken = results.find(result => result.error || result.inner !== result.width);
  if (broken) throw new CheckError(`The width check could not measure ${broken.page} at ${broken.width}px: ${broken.error ?? `the page was ${broken.inner}px wide`}`);
  checkControl(results);
  const found = new Map(codes.map(code => [code, new Set()])), notes = [];
  for (const result of results.filter(item => byPage.has(item.page))) for (const item of widthFindings(result)) {
    const code = byPage.get(result.page), view = item.endsWith('open') ? result.open : result.closed;
    found.get(code).add(item);
    notes.push({ code, item, detail: `${view.over > 0 ? `page scrolls ${view.over}px sideways` : 'content is cut off'}${view.cut.length ? `: ${view.cut.join(', ')}` : ''}` });
  }
  return { found, notes, views: results.reduce((total, result) => total + (result.open ? 2 : 1), 0) };
}
