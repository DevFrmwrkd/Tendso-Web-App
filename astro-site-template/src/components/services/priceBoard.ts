/**
 * services / Price Board (PageCY): what goes on the page.
 *
 * Decides which sections have something to show, where every link leads and
 * which photo goes where. The section files only draw the result, so a menu link
 * and the section it opens can never disagree. Nothing is made up here: a spot
 * without owner data comes back empty and is left out.
 *
 * Rows keep their ORIGINAL list position in `i`, because the editor hooks use it.
 */
import { businessText as text } from '../capture-redesign/business';

type Data = Record<string, unknown>;
const object = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const rowsOf = (value: unknown): Data[] => list(value).map(object);
/** Headlines may hold an owner's emphasis, so they keep their markup. */
const headline = (value: unknown): string => text(value) ? String(value).trim() : '';

/** The id each section carries on the page. */
export const SECTION_IDS = {
  services: 'services', why: 'why', gallery: 'work', about: 'about', credentials: 'credentials',
  how: 'how', testimonials: 'reviews', area: 'areas', location: 'visit', faq: 'faq',
} as const;
export type LinkedSection = keyof typeof SECTION_IDS;

/** Other names a stored link may use for the same section. */
const ANCHORS: Record<string, LinkedSection> = {
  ...Object.fromEntries(Object.entries(SECTION_IDS).map(([section, id]) => [id, section as LinkedSection])),
  gallery: 'gallery', contact: 'location', location: 'location', book: 'location', area: 'area', questions: 'faq',
};
const PAGE_TOP = new Set(['main', 'top']);

/** A link that may leave the page: phone, email, web or same-site. Anything else is dropped. */
export function safeLink(value: unknown): string {
  const href = typeof value === 'string' ? value.trim() : '';
  if (/^tel:\+?[\d\s().-]+$/i.test(href)) return href.replace(/[\s().-]/g, '');
  if (/^mailto:[^\s@<>"]+@[^\s@<>"]+$/i.test(href)) return href;
  return webAddress(href);
}

function webAddress(value: unknown): string {
  const url = typeof value === 'string' ? value.trim() : '';
  if (/[\u0000-\u0020\\]/.test(url)) return '';
  if (/^\/(?!\/)/.test(url)) return url;
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password ? url : '';
  } catch { return ''; }
}

/** Photo addresses may hold spaces; links may not. */
const photo = (value: unknown): string => webAddress(typeof value === 'string' ? value.trim().replace(/ /g, '%20') : '');

/** Links to other sites open beside the shop's page. */
export const newTab = (href: string) => /^https?:/i.test(href) ? { target: '_blank', rel: 'noopener' } : {};

/** Columns for a ruled box: as few empty cells in the last row as possible. */
export function columnsFor(count: number, most: 3 | 4): number {
  if (count <= most) return Math.max(count, 1);
  const gaps = (columns: number) => (columns - count % columns) % columns;
  return gaps(most - 1) < gaps(most) ? most - 1 : most;
}

/** Which tile grows so the three-column gallery has no hole. On phones an odd count gets one wide tile. */
export function galleryLayout(count: number): string {
  const wide = count === 2 ? 'pair' : count % 3 === 1 ? 'first-wide' : count % 3 === 2 ? 'first-tall' : 'even';
  return `${wide} ${count % 2 ? 'phone-first-wide' : 'phone-even'}`;
}

const phoneLink = (value: string): string => {
  const digits = value.replace(/\D/g, '');
  return /^\+?[\d\s().-]+$/.test(value) && digits.length >= 7 && digits.length <= 15 ? `tel:${value.startsWith('+') ? '+' : ''}${digits}` : '';
};
const coordinate = (value: unknown, limit: number): number | null => {
  // A cleared field is '' and Number('') is 0, which would pin the shop in the sea.
  if (value == null || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
};
const point = (source: Data) => {
  const lat = coordinate(source.lat, 90), lng = coordinate(source.lng, 180);
  return lat === null || lng === null ? null : { lat, lng };
};

export function priceBoard(siteData: unknown) {
  const site = object(siteData), layout = object(site.layout), content = object(site.content), visibility = object(site.visibility);
  const on = (key: string) => visibility[key] !== false;
  const block = (key: string) => object(content[key]);
  const hero = block('hero'), about = block('about'), place = block('location'), footer = block('footer'), band = block('ctaBand');
  const contact = { ...object(layout.contact), ...block('contact') };
  const businessName = text(layout.businessName) || text(content.business_name);

  // ── Lists. A row with nothing to say is dropped.
  const facts = rowsOf(block('trust').cells).map((row, i) => ({ num: text(row.num), label: text(row.label), i })).filter(row => row.num || row.label);
  const services = rowsOf(block('services').items).map((row, i) => {
    const price = text(row.price);
    return { title: text(row.title) || text(row.name), desc: text(row.desc) || text(row.description), note: text(row.note), price, duration: price && text(row.duration), i };
  }).filter(row => row.title || row.desc);
  const titled = (rows: unknown) => rowsOf(rows).map((row, i) => ({ title: text(row.title), body: text(row.body) || text(row.desc), i })).filter(row => row.title || row.body);
  const reasons = titled(block('why').items), credentials = titled(block('credentials').items), steps = titled(block('how').steps);
  const reviews = rowsOf(block('testimonials').items).map((row, i) => {
    const quote = text(row.quote);
    return { quote, who: text(row.who), quoted: /^["'“‘«]/.test(quote), i };
  }).filter(row => row.quote);
  const questions = rowsOf(block('faq').items).map((row, i) => ({ q: text(row.q), a: text(row.a), i })).filter(row => row.q);
  const plain = (rows: unknown) => list(rows).map((row, i) => ({ text: text(row), i })).filter(row => row.text);
  const places = plain(block('area').places), notes = plain(footer.notes), paragraphs = plain(about.paragraphs);
  // The builder fills the list with the shop's own city; on its own that says nothing new.
  const onlyOwnCity = places.length === 1 && places[0].text.toLowerCase() === text(content.business_city).toLowerCase();

  // ── Contact details.
  const phone = text(place.phone) || text(contact.phone), email = text(contact.email);
  const phoneHref = phoneLink(phone), emailHref = safeLink(email && `mailto:${email}`);
  const address = text(place.address) || text(contact.address);
  // The editor keeps the hours with the footer. Older sites have them on the location, where it has no input for rows.
  const hoursBlock = list(footer.hours).length ? 'footer' : undefined;
  const hours = rowsOf(hoursBlock ? footer.hours : place.hours).map((row, i) => ({ day: text(row.day), time: text(row.time), i })).filter(row => row.day || row.time);
  const hoursLine = hours.length ? '' : text(place.hours);
  const map = { point: point(place) ?? point(contact), query: address.replace(/\s*\n\s*/g, ', '), label: businessName || address };
  const hasMap = !!(map.point || map.query);
  const mapLink = map.query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([businessName, map.query].filter(Boolean).join(', '))}` : '';
  const directions = object(place.directions);

  // ── Banner words. The builder fills the headline with the bare shop name, so typed lines win over that.
  const heroHeadline = headline(hero.headline);
  const heroLines = list(hero.headlineLines).map((line, i) => ({ html: headline(line), i })).filter(line => line.html);
  const useLines = heroLines.length > 0 && (!heroHeadline || text(heroHeadline) === businessName) && heroLines.map(line => line.html).join(' ') !== heroHeadline;
  const heroText = { headline: useLines ? '' : heroHeadline, lines: useLines ? heroLines : [], sub: text(hero.sub) };
  const lead = text(about.lead);

  // ── Photos. The banner and About each take one, and the gallery shows what is left.
  const photos = list(content.photos).map(photo).filter(Boolean);
  const heroPhoto = photo(hero.image) || photos[0] || '';
  const showHero = on('heroSection') && !!(heroText.headline || heroText.lines.length || heroText.sub || heroPhoto);
  const showAbout = on('aboutSection') && !!(lead || paragraphs.length);
  const bannerPhoto = showHero ? heroPhoto : '';
  const other = (url: string) => url !== bannerPhoto;
  const aboutPhoto = showAbout ? photo(about.image) || photos.slice(1).find(other) || photos.find(other) || '' : '';
  const taken = new Set([bannerPhoto, aboutPhoto].filter(Boolean));
  const gallery = rowsOf(block('gallery').items).map((row, i) => ({ image: photo(row.image), caption: text(row.caption), i }))
    .filter(row => row.image && !taken.has(row.image) && taken.add(row.image));

  // ── What is on the page, then the links that depend on it.
  const shown: Record<LinkedSection, boolean> = {
    services: on('servicesSection') && services.length > 0,
    why: on('whyUsBlock') && reasons.length > 0,
    gallery: on('gallerySection') && gallery.length > 0,
    about: showAbout,
    credentials: on('credentialsBlock') && credentials.length > 0,
    how: on('howItWorksBlock') && steps.length > 0,
    testimonials: on('testimonialsBlock') && reviews.length > 0,
    area: on('serviceAreaBlock') && places.length > 0 && !onlyOwnCity,
    location: on('locationBlock') && !!(hasMap || hours.length || hoursLine || phone || email),
    faq: on('faqBlock') && questions.length > 0,
  };
  /** Where a stored link leads on this page, or '' when it leads nowhere. */
  const linkTo = (value: unknown): string => {
    const href = typeof value === 'string' ? value.trim() : '';
    if (!href.startsWith('#')) return safeLink(href);
    const name = href.slice(1).toLowerCase(), section = Object.hasOwn(ANCHORS, name) ? ANCHORS[name] : undefined;
    if (PAGE_TOP.has(name)) return '#main';
    return section && shown[section] ? `#${SECTION_IDS[section]}` : '';
  };
  /** A main button tries its own target, then the location section, then a contact link. */
  const mainLink = (value: unknown): string => linkTo(value) || (shown.location ? `#${SECTION_IDS.location}` : phoneHref || emailHref);
  const button = (words: unknown, target: unknown) => {
    const label = text(words), href = label && mainLink(target);
    return { text: href ? label : '', href };
  };

  const stored = rowsOf(list(content.navbar_links).length ? content.navbar_links : layout.navLinks);
  const menu = stored.map((row, i) => ({ text: text(row.label), href: linkTo(row.href), i })).filter(row => row.text && row.href);
  const footerLinks = rowsOf(object(footer.explore).links).map((row, i) => ({ text: text(row.text), href: linkTo(row.href), i })).filter(row => row.text && row.href);
  const socialRows = rowsOf(list(footer.social).length ? footer.social : footer.social_links);
  const social = socialRows.map((row, i) => ({ text: text(row.platform), href: webAddress(row.url), i })).filter(row => row.text && row.href);

  return {
    shown, ids: SECTION_IDS,
    brand: text(footer.brand) || businessName,
    // Photo descriptions for screen readers. Nobody has looked at the photo, so this only names the shop.
    photoAlt: businessName,
    menu,
    headerButton: button(content.navCtaText, content.navCtaHref),
    hero: { show: showHero, ...heroText, photo: heroPhoto, button: button(object(hero.cta1).text, object(hero.cta1).href) },
    facts,
    services: { headline: headline(block('services').headline), rows: services },
    why: { headline: headline(block('why').headline), rows: reasons },
    gallery: { headline: headline(block('gallery').headline), rows: gallery },
    about: { headline: headline(about.headline), lead, paragraphs, photo: aboutPhoto },
    credentials: { headline: headline(block('credentials').headline), rows: credentials },
    how: { headline: headline(block('how').headline), rows: steps },
    testimonials: { headline: headline(block('testimonials').headline), rows: reviews },
    area: { headline: headline(block('area').headline), rows: places },
    location: {
      headline: headline(place.headline), address, hours, hoursBlock, hoursLine,
      map: hasMap ? map : null,
      phone, phoneHref, phoneIsOwn: !!text(place.phone), email, emailHref,
      directions: { text: text(directions.text) || 'Get directions', href: safeLink(directions.href) || mapLink },
    },
    faq: { headline: headline(block('faq').headline), rows: questions },
    band: { headline: headline(band.headline), button: button(object(band.cta).text, object(band.cta).href) },
    footer: { links: footerLinks, address: text(contact.address), social, notes },
  };
}

export type PriceBoard = ReturnType<typeof priceBoard>;
