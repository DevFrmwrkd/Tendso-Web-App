/** Reads built pages and reports what an admin could not fix from the editor. Pure: HTML in, findings out. */
import { load } from 'cheerio';
import { normalizePath } from './editor.mjs';
import { FILLED_VERSIONS, MARKER_VALUES, PROBES, SYSTEM_MARKER, TEXT_VERSIONS, markersSeen } from './content.mjs';

/** Words a design may print itself. Exact match only. */
export const APPROVED_TEXT = new Map([
  ['Skip to content', 'Keyboard link; it has no visual design.'],
  ['Main navigation', 'Names the menu for screen readers.'],
  ['Mobile navigation', 'Names the phone menu for screen readers.'],
  ['Open navigation', 'Names the phone menu button, which only shows an icon.'],
  ['Back to top', 'Says what the link does on every page.'],
  ['Get directions', 'Default for the map link; location.directions.text replaces it.'],
  ['Find us', 'Plain label for the address.'],
  ['Opening hours', 'Plain label for the hours.'],
  ['Contact', 'Plain label for the phone and email.'],
]);

const SPOKEN_ATTRIBUTES = ['alt', 'aria-label', 'title', 'placeholder'];
const TEXT_HOOK = '[data-field],[data-href-field]';
const ANY_HOOK = '[data-field],[data-image-field],[data-href-field]';
const MEDIA = 'img,picture,video,iframe,svg,canvas,object,[style*="background"]';
/** Image slots the editor stores outside the content schema (components/editor/editorImageSlots.ts). */
const IMAGE_SLOT = /^(?:hero\.image|about\.image|services\.image|services\.list\.\d+\.image|gallery\.tile\.\d+|favicon)$/;

/** What is left of a text once every marker is taken out: the words the design added. */
export function designWords(text) {
  const left = text.replace(MARKER_VALUES, ' ').replace(SYSTEM_MARKER, ' ').replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!/\p{L}{2,}/u.test(left) || APPROVED_TEXT.has(left)) return '';
  // Years and counters change without anyone touching the design.
  return left.replace(/\d+/g, '#').slice(0, 90);
}

const systemNames = text => [...text.matchAll(SYSTEM_MARKER)].map(match => `{${match[1]}}`);

export function textFindings($) {
  const found = new Set();
  const read = (text, element, label = '') => {
    const words = designWords(text);
    if (words) found.add(label + words);
    if (label || !$(element).closest(TEXT_HOOK).length) for (const name of systemNames(text)) found.add(label + name);
  };
  $('body, body *').contents().each((_index, node) => { if (node.type === 'text') read(node.data, node.parent); });
  for (const name of SPOKEN_ATTRIBUTES) $(`body [${name}]`).each((_index, element) => read($(element).attr(name), element, `${name}: `));
  return found;
}

export function hookFindings($, offered, isSchemaPath) {
  const found = new Set();
  $(ANY_HOOK).each((_index, element) => {
    for (const name of ['data-field', 'data-href-field']) {
      const hook = $(element).attr(name);
      if (hook && !hook.startsWith('nav.') && !offered.has(normalizePath(hook))) found.add(normalizePath(hook));
    }
    const image = $(element).attr('data-image-field');
    if (image && !isSchemaPath(image) && !IMAGE_SLOT.test(image)) found.add(normalizePath(image));
  });
  return found;
}

const hookRoots = ($, element) => ['data-field', 'data-image-field', 'data-href-field'].map(name => $(element).attr(name)?.split('.')[0]).filter(Boolean);

/** Sections still on the page when there is nothing to put in them. */
export function emptySections($, groupBlock) {
  const found = new Set();
  $(ANY_HOOK).each((_index, element) => {
    if ($(element).closest('header,nav,footer').length) return;
    const section = $(element).closest('section');
    if (section.length && section.find('[data-field^="hero."],[data-image-field^="hero."],[data-href-field^="hero."]').length) return;
    for (const root of hookRoots($, element)) if (groupBlock[root] && !['hero', 'footer'].includes(root)) found.add(`empty ${groupBlock[root]}`);
  });
  $('section').each((_index, element) => {
    const name = $(element).attr('id') ? `#${$(element).attr('id')}` : `.${($(element).attr('class') ?? '').split(/\s+/)[0]}`;
    if (!$(element).text().trim() && !$(element).is(MEDIA) && !$(element).find(MEDIA).length) found.add(`blank section ${name}`);
    // Sections with hooks are named above; one without any would otherwise go unnoticed.
    else if (!$(element).find(ANY_HOOK).length && !$(element).closest(`header,nav,footer,${ANY_HOOK}`).length) found.add(`unmarked section ${name}`);
  });
  return found;
}

/** Content still on the page with every section switched off. */
export function hiddenLeftovers($, groupBlock) {
  const found = new Set();
  $(ANY_HOOK).each((_index, element) => {
    if ($(element).closest('header,nav').length) return;
    for (const root of hookRoots($, element)) if (root !== 'nav') found.add(`hidden ${groupBlock[root] ?? root}`);
  });
  return found;
}

/** `pages` maps version name to HTML. Returns the design's findings as `rule|detail`. */
export function designFindings({ pages, offered, markers, isSchemaPath, groupBlock }) {
  const found = new Set(), text = new Map();
  for (const [version, html] of pages) {
    if (!TEXT_VERSIONS.includes(version) && version !== 'hidden') continue;
    const $ = load(html);
    $('style,script,noscript,template').remove();
    if (version === 'hidden') { for (const item of hiddenLeftovers($, groupBlock)) found.add(`still-shows|${item}`); continue; }
    for (const item of textFindings($)) text.set(item, [...(text.get(item) ?? []), version]);
    for (const item of hookFindings($, offered, isSchemaPath)) found.add(`no-input|${item}`);
    if (version === 'empty') for (const item of emptySections($, groupBlock)) found.add(`still-shows|${item}`);
  }
  // Words that only turn up once a field is empty are stand-ins for it.
  for (const [item, versions] of text) found.add(`${versions.some(version => FILLED_VERSIONS.includes(version)) ? 'fixed' : 'fallback'}|${item}`);

  const probed = new Map(Object.entries(PROBES).map(([version, { path }]) => [path, version]));
  const seen = new Set(FILLED_VERSIONS.flatMap(version => [...markersSeen(pages.get(version) ?? '', markers)]));
  for (const path of offered) {
    const works = probed.has(path) ? pages.get(probed.get(path)) !== pages.get('full') : seen.has(path);
    if (!works) found.add(`dead-input|${path}`);
  }
  return found;
}
