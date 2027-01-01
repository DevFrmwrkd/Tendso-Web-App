/**
 * The page versions every design is built with.
 *
 * Each editor field holds its own marker, so any text on the page that is not a
 * marker was written by the design. Phone, email, link and coordinate markers
 * are valid values, because templates drop ones that are not.
 */
import { normalizePath } from './editor.mjs';

const MARKER = 'Qz\\d+q';
/** Whole marker values as a visitor could read them, longest first. */
export const MARKER_VALUES = new RegExp(
  `https?://example\\.test/${MARKER}|${MARKER}@example\\.test|\\+?63900000\\d{4}|${MARKER}|\\b(?:14|120|4)\\.\\d{4}\\b`, 'gi');
const MARKER_KEYS = /qz\d+q|900000\d{4}|\b(?:14|120|4)\.\d{4}\b/gi;
export const SYSTEM_MARKER = /qzsystem([a-z]+)zq/gi;

/** The one or two row fields that make a list row worth drawing. */
const MAIN_ROW_FIELDS = new Set(['title', 'q', 'a', 'quote', 'label', 'place', 'image', 'day', 'platform', 'text', '']);

/** The switches lib/astro-builder.ts sends to a page. The cases compare this list with that file. */
export const VISIBILITY_KEYS = [
  'heroSection', 'heroHeadline', 'heroTagline', 'heroDescription', 'heroTestimonial', 'heroButton', 'heroImage',
  'aboutSection', 'aboutBadge', 'aboutHeadline', 'aboutDescription', 'aboutImages', 'aboutTagline', 'aboutTags',
  'servicesSection', 'servicesBadge', 'servicesHeadline', 'servicesSubheadline', 'servicesImage', 'servicesList',
  'galleryHeadline', 'gallerySubheadline', 'galleryItems', 'galleryImages', 'galleryCta',
  'contactSection', 'contactBadge', 'contactHeadline', 'contactDescription', 'contactInfo', 'contactSocial',
  'locationBlock', 'serviceAreaBlock', 'clickToMessage', 'scrollTopButton', 'trustBlock', 'whyUsBlock',
  'howItWorksBlock', 'testimonialsBlock', 'faqBlock', 'credentialsBlock', 'gallerySection', 'ctaBandBlock', 'marqueeBlock',
];

/** Switches lib/astro-builder.ts turns off by itself when the list behind them is empty. */
const NEEDS_ROWS = { trustBlock: 'trust.cells', testimonialsBlock: 'testimonials.items', credentialsBlock: 'credentials.items', gallerySection: 'gallery.items' };

/** Versions whose text and hooks are read. `hidden` is read only for what should be gone. */
export const TEXT_VERSIONS = ['full', 'backup-a', 'backup-b', 'bare', 'empty'];
/** Versions with something in every field, or with the fields that outrank another one left out. */
export const FILLED_VERSIONS = ['full', 'backup-a', 'backup-b'];
/** Fields a design may prefer over another one, so the second only shows without the first. */
const LEFT_OUT = {
  'backup-a': ['location.phone', 'location.address', 'location.email', 'hero.sub', 'hero.headline', 'hero.cta1', 'footer.brand', 'footer.blurb', 'footer.hours', 'about.signatureName', 'area.rows'],
  'backup-b': ['contact', 'navCtaText', 'navCtaHref', 'tagline', 'hero.headlineLines', 'footer.visit', 'footer.notes', 'services.items.N.tag', 'services.items.N.meta'],
};
/** One value changed from `full`; the page has to change with it. */
export const PROBES = {
  'probe-scrim': { path: 'hero.scrim', value: 'strong' },
  'probe-rating': { path: 'testimonials.items.N.rating', value: '2' },
};

export function setPath(target, dotted, value) {
  const keys = dotted.split('.');
  let node = target;
  keys.forEach((key, index) => {
    if (index === keys.length - 1) node[key] = value;
    else node = node[key] ??= /^\d+$/.test(keys[index + 1]) ? [] : {};
  });
}

/** `N` stands for every row of a list. */
function deletePath(node, dotted) {
  const [key, ...rest] = dotted.split('.');
  if (node == null) return;
  if (key === 'N') node.forEach(row => deletePath(row, rest.join('.')));
  else if (rest.length) deletePath(node[key], rest.join('.'));
  else delete node[key];
}

/** The schema as concrete paths: three rows per list, link targets included. */
export function schemaFields(schema) {
  const fields = new Map();
  const add = (path, kind, isMain) => { if (!fields.has(path)) fields.set(path, { path, kind, isMain }); };
  const addField = (field, base) => {
    const at = key => [base, key].filter(Boolean).join('.');
    add(at(field.path), field.kind, base !== '' && MAIN_ROW_FIELDS.has(field.path));
    if (field.hrefPath) add(at(field.hrefPath), 'href', false);
  };
  for (const group of schema) for (const field of group.fields) {
    if (field.kind !== 'list') { addField(field, ''); continue; }
    for (let row = 0; row < Math.min(field.maxItems ?? 3, 3); row++) for (const item of field.itemFields) addField(item, `${field.path}.${row}`);
  }
  return [...fields.values()];
}

function markerValue({ path, kind }, id) {
  const marker = `Qz${id}q`;
  if (/\.lat$/.test(path)) return [`14.${id}`, `14.${id}`];
  if (/\.lng$/.test(path)) return [`120.${id}`, `120.${id}`];
  if (path === 'hero.scrim') return ['soft', null];
  if (/^testimonials\..*\.rating$/.test(path)) return ['4', null];
  if (/\.rating$/.test(path)) return [`4.${id}`, `4.${id}`];
  if (kind === 'image') return [`/qz/${marker}.svg`, marker];
  if (kind === 'href' || /\.(?:href|url)$/.test(path)) return [`https://example.test/${marker}`, marker];
  if (/phone$/.test(path)) return [`+63900000${id}`, `900000${id}`];
  if (/email$/.test(path)) return [`${marker}@example.test`, marker];
  return [marker, marker];
}

const system = name => `Qzsystem${name}zq`;
/** Real page data that no editor input writes. */
const systemContent = () => ({ business_city: system('city'), business_type: system('type'), photos: ['/qz/photo-1.svg', '/qz/photo-2.svg', '/qz/photo-3.svg'] });

/** Aliases lib/astro-builder.ts adds before a page is built; without them a working input looks dead. */
function withBuilderAliases(content) {
  if (content.ctaBand?.cta) { content.ctaBand.cta1 = content.ctaBand.cta; content.ctaBand.primary = content.ctaBand.cta; }
  for (const row of content.credentials?.items ?? []) if (row.body) row.desc = row.body;
  if (content.about?.lead) content.description = content.about.lead;
  return content;
}

const LONG_TEXT = [
  [/^(?:business_name|footer\.brand)$/, 'Dela Cruz & Sons Laundry, Dry Cleaning and General Services'],
  [/(?:^|\.)email$/, 'customer.service@delacruzgeneralservices.example'],
  [/(?:^|\.)phone$/, '+63 (046) 555 0142'],
  [/address$/, 'Unit 4B, 2nd Floor, Sampaguita Commercial Building, 1187 General Emilio Aguinaldo Highway, Barangay Palico IV, Imus City, Cavite 4103'],
  [/^location\.hours$/, 'Monday to Saturday 7:30 AM–9:00 PM, Sunday and holidays by appointment only'],
  [/\.price$/, '₱12,500–₱18,750'],
  [/\.(?:unit|duration)$/, '/ 24-hour full-service visit'],
  [/\.num$/, '12,500+'],
  [/\.stampYear$/, '1998'],
  [/^footer\.locality$/, 'San Fernando, Pampanga'],
  [/(?:^|\.)(?:day)$/, 'Mondays, Wednesdays & Fridays'],
  [/(?:^|\.)(?:time)$/, '7:30 AM–9:00 PM'],
  [/\.platform$/, 'Facebook Marketplace'],
  [/^navbar_links\.\d+\.label$/, 'Laundry services'],
  [/(?:cta\d?\.text|^navCtaText|ctaLabel|directions\.text)$/, 'Arrange a pick-up and delivery'],
  [/\.features$/, 'Same-day pick-up, Hypoallergenic detergent, Hand-finished ironing'],
  [/(?:\.tag|kicker|\.meta\d?|\.note|trustLine|stampTag|thin|\.title|\.label|\.value|places\.\d+|\.place|\.who|\.source|signature\w*|\.role|\.caption|links\.\d+\.text|lines\.\d+|notes\.\d+)$/i, 'Wash, dry & fold for the whole household'],
  [/(?:headline|headlineLines\.\d+|bigQuote|\.q)$/i, 'Freshly laundered clothes, carefully pressed and ready when you are'],
];
const LONG_COPY = 'Bring in your everyday clothes, uniforms, curtains or comforters and tell us how you want them cared for. We will sort, wash and press each load, then send a message as soon as everything is ready to collect.';

function longValue(field) {
  const [marker] = markerValue(field, 1000);
  if (field.kind === 'image' || field.kind === 'href' || /\.(?:lat|lng|rating|scrim|href|url)$/.test(field.path)) return marker;
  return LONG_TEXT.find(([pattern]) => pattern.test(field.path))?.[1] ?? LONG_COPY;
}

function pageData(content, visible) {
  const rows = path => path.split('.').reduce((node, key) => node?.[key], content)?.length;
  return {
    layout: {
      businessName: content.business_name, tagline: content.tagline, navLinks: content.navbar_links, socialLinks: [],
      colorScheme: 'auto', navbarStyle: 'A', contact: content.contact ?? {},
    },
    visibility: Object.fromEntries(VISIBILITY_KEYS.map(key => [key, visible && (!NEEDS_ROWS[key] || !!rows(NEEDS_ROWS[key]))])),
    content, hero: {}, customizations: {},
  };
}

/** Returns the page data per version, and which editor path each marker stands for. */
export function buildVersions(schema) {
  const fields = schemaFields(schema), markers = new Map();
  const full = systemContent(), bare = systemContent(), long = {};
  // Four digits, because the marker patterns above rely on it.
  if (fields.length > 8999) throw new Error('Too many editor fields for four-digit markers.');
  fields.forEach((field, index) => {
    const [value, key] = markerValue(field, 1000 + index);
    if (key) markers.set(key.toLowerCase(), normalizePath(field.path));
    setPath(full, field.path, value);
    setPath(long, field.path, longValue(field));
    // Enough contact detail for the contact section, and rows with only their main text.
    if (field.isMain || ['business_name', 'contact.phone', 'location.address'].includes(field.path)) setPath(bare, field.path, value);
  });
  const without = paths => { const copy = structuredClone(full); for (const path of paths) deletePath(copy, path); return withBuilderAliases(copy); };
  const probe = ({ path, value }) => {
    const copy = structuredClone(full);
    for (const field of fields) if (normalizePath(field.path) === path) setPath(copy, field.path, value);
    return withBuilderAliases(copy);
  };
  return {
    markers,
    versions: {
      full: pageData(without([]), true),
      ...Object.fromEntries(Object.entries(LEFT_OUT).map(([name, paths]) => [name, pageData(without(paths), true)])),
      bare: pageData(withBuilderAliases(bare), true),
      empty: pageData({ business_name: full.business_name }, true),
      hidden: pageData(without([]), false),
      long: pageData(withBuilderAliases(long), true),
      ...Object.fromEntries(Object.entries(PROBES).map(([name, change]) => [name, pageData(probe(change), true)])),
    },
  };
}

/** The editor paths whose marker is anywhere in this page, styles aside. */
export function markersSeen(html, markers) {
  const seen = new Set();
  for (const [match] of html.replace(/<style[\s\S]*?<\/style>/g, '').matchAll(MARKER_KEYS)) {
    const path = markers.get(match.toLowerCase());
    if (path) seen.add(path);
  }
  return seen;
}
