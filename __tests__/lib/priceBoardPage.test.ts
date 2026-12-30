/**
 * The Price Board page as a customer gets it: real mapper, builder and build
 * worker. priceBoard.test.ts covers the rules; this covers that the page obeys
 * them, for a shop that typed its prices and for one that typed almost nothing.
 *
 * Needs the template's own dependencies: `npm ci --omit=dev` in
 * astro-site-template. Without them it is reported as skipped.
 */
import { existsSync } from 'fs';
import path from 'path';
import { load } from 'cheerio';
import { buildAstroSite } from '@/lib/astro-builder';
import { applySectionOrder, movableBlocks } from '@/lib/sectionOrder';

const installed = existsSync(path.join(process.cwd(), 'astro-site-template', 'node_modules', 'astro'));
const NAME = 'https://a.co/?&" style="animation:print 1s" onanimationstart="alert(1)//';
const photos = Array.from({ length: 5 }, (_, i) => `https://img.example.test/${i + 1}.webp`);
const build = (content: object) => buildAstroSite(content as never, { heroStyle: 'services:CY' }, photos.slice(0, (content as { photos?: string[] }).photos?.length ?? 0));

/** A shop that filled in nearly everything. Built once, for every test that reads it. */
let full: Promise<string> | undefined;
const fullPage = () => full ??= build({
    business_name: NAME, business_type: 'Laundry', business_city: 'Imus', photos,
    contact: { phone: '+63 900 000 0000', email: 'hello@example.test', address: 'Imus, Cavite' },
    location: { lat: 14.4297, lng: 120.9367 },
    hero: { headline: 'Clean by <em>tomorrow</em>', sub: 'Drop it off today.', image: photos[0], cta1: { text: 'See prices', href: '#services' } },
    services: { headline: 'Prices', items: [
        { title: 'Wash <script>alert(1)</script>', desc: 'Per load', price: '₱45', duration: '/ kilo' },
        { title: 'Repairs', desc: 'Ask at the counter', duration: '/ piece' },
    ] },
    about: { headline: 'About us', lead: 'We wash.', paragraphs: ['Every day.'] },
    gallery: { headline: 'Our work', items: photos.map((image) => ({ image })) },
    faq: { headline: 'Questions', items: [{ q: 'Not answered?', a: '' }, { q: 'Open Sundays?', a: 'Yes.' }] },
    navbar_links: [{ label: 'Prices', href: '#services' }, { label: 'Reviews', href: '#reviews' }, { label: 'Bad', href: 'javascript:alert(1)' }],
});

/** Stands in for the map library and writes down where it drew the map. */
const LIBRARY = `window.L = {
    map: function (panel) { return { setView: function (at) { panel.setAttribute('data-drawn', at.join()); return {}; } }; },
    tileLayer: function () { return { addTo: function () {} }; },
    divIcon: function () { return {}; },
    marker: function () { return { addTo: function () { return { bindPopup: function () {} }; } }; },
};`;
type Browser = {
    JSDOM: new (html: string, options: Record<string, unknown>) => { window: Window & typeof globalThis };
    ResourceLoader: new () => object;
};
/** Opens the page the way a browser does, scripts in page order, and returns where the map was drawn. The root does not install jsdom. */
async function mapDrawnAt(html: string, slow: boolean): Promise<string | null> {
    const { JSDOM, ResourceLoader } = jest.requireActual(require.resolve('jsdom', { paths: [`${process.cwd()}/apps/mobile`] })) as Browser;
    class OnlyTheLibrary extends ResourceLoader {
        fetch(url: string) {
            return url.endsWith('/leaflet.js') ? new Promise((done) => setTimeout(() => done(Buffer.from(LIBRARY)), slow ? 300 : 0)) : null;
        }
    }
    // Without the styles, nearly 2 MB that no script reads and jsdom takes seconds over.
    const { window } = new JSDOM(html.replace(/<style[\s\S]*?<\/style>/g, ''), {
        url: 'https://nena.example.test/', runScripts: 'dangerously', resources: new OnlyTheLibrary(),
        beforeParse(page: Window & typeof globalThis) {
            Object.assign(page, { fetch: async () => ({ ok: true, json: async () => [{ lat: '14.65', lon: '121.1' }] }) });
            // Waiting costs no time here, so a script that waits a limited time has given up before a slow library arrives.
            if (slow) Object.assign(page, { setTimeout: (run: () => void) => setImmediate(run) });
        },
    });
    await new Promise((done) => window.addEventListener('load', done));
    await new Promise((done) => setTimeout(done, slow ? 0 : 200)); // The lookup answers, and a script that checks every so often looks again.
    const drawn = window.document.getElementById('map')!.getAttribute('data-drawn');
    window.close();
    return drawn;
}

(installed ? describe : describe.skip)('a built services:CY page', () => {
    it('shows typed prices, each photo once and only safe links', async () => {
        const $ = load(await fullPage());
        expect($('html').attr('data-page')).toBe('CY');
        expect($('.pb-row').length).toBe(2);
        expect($('.pb-row').eq(0).find('.pb-price').text().replace(/\s+/g, ' ').trim()).toBe('₱45/ kilo');
        expect($('[data-field="services.items.0.price"]').text()).toBe('₱45');
        expect($('.pb-row').eq(1).find('.pb-price').length).toBe(0);
        expect($('h1 em').text()).toBe('tomorrow');

        // Banner, About and gallery share five photos without repeating one.
        expect($('main img').toArray().map((img) => $(img).attr('src')).sort()).toEqual(photos);
        expect($('details').length).toBe(1);
        expect($('details').attr('open')).toBeDefined();
        expect($('[data-field="faq.items.0.q"]').closest('details').length).toBe(0);

        expect($('.pb-menu .pb-link').toArray().map((a) => $(a).text())).toEqual(['Prices']);
        for (const a of $('a[href^="#"]').toArray()) expect($($(a).attr('href')!).length).toBe(1);
        const attributes = $('*').toArray().flatMap((el) => Object.entries((el as unknown as { attribs?: Record<string, string> }).attribs ?? {}));
        expect(attributes.filter(([name, value]) => name.startsWith('on') || /^\s*javascript:/i.test(value))).toEqual([]);
        expect($('.pb-top .pb-shop').text()).toBe(NAME);
        expect($('main').text()).not.toContain('undefined');

        // The owner app moves sections on the built page.
        const html = $.html();
        const blocks = movableBlocks(html);
        expect(blocks).toEqual(expect.arrayContaining(['SERVICES', 'GALLERY', 'ABOUT', 'LOCATION', 'FAQ']));
        const moved = load(applySectionOrder(html, ['FAQ', ...blocks.filter((block) => block !== 'FAQ')]));
        expect(moved('main > section').toArray().map((el) => moved(el).attr('id')).filter(Boolean)[0]).toBe('faq');

        // Without a heading or an address, nothing in the location section belongs to the location block.
        $('[data-field^="location."]').removeAttr('data-field');
        expect(movableBlocks($.html())).toContain('LOCATION');
    }, 240_000);

    // Moving a section takes the section only: anything beside it, such as a script, stays where it was.
    const below = (block: string, target: string) => (blocks: string[]) => blocks.filter((b) => b !== block).flatMap((b) => b === target ? [b, block] : [b]);
    const first = (block: string) => (blocks: string[]) => [block, ...blocks.filter((b) => b !== block)];
    it.each([
        ['in the usual order', { order: null }],
        ['with Location moved below FAQ', { order: below('LOCATION', 'FAQ') }],
        ['with only FAQ moved up', { order: first('FAQ') }],
        ['when the map library is slow', { order: null, slow: true }],
        ['when the address has to be looked up', { order: null, lookUp: true }],
        ['when the address has to be looked up with Location moved below FAQ', { order: below('LOCATION', 'FAQ'), lookUp: true }],
    ] as [string, { order: ((blocks: string[]) => string[]) | null; slow?: boolean; lookUp?: boolean }][])('draws the map %s', async (_when, { order, slow, lookUp }) => {
        let html = await fullPage();
        if (lookUp) html = html.replace(/ data-lat="[^"]*" data-lng="[^"]*"/, '');
        if (order) {
            const wanted = order(movableBlocks(html));
            html = applySectionOrder(html, wanted);
            expect(movableBlocks(html)).toEqual(wanted);
        }
        expect(await mapDrawnAt(html, !!slow)).toBe(lookUp ? '14.65,121.1' : '14.4297,120.9367');
    }, 240_000);

    it('leaves out everything a shop has not filled in', async () => {
        const $ = load(await build({ business_name: 'Aling Nena Repair', business_type: 'Repair', business_city: 'Lipa', contact: { phone: '+63 900 000 0000' } }));
        expect($('main img').length).toBe(0);
        expect($('.pb-banner').hasClass('no-photo')).toBe(true);
        for (const id of ['services', 'work', 'reviews', 'areas', 'credentials']) expect($(`#${id}`).length).toBe(0);
        expect($('.pb-price').length).toBe(0);
        expect($('main h1, main h2, main h3, main p, main ul, main section').toArray().filter((el) => !$(el).text().trim())).toEqual([]);
        for (const a of $('a[href^="#"]').toArray()) expect($($(a).attr('href')!).length).toBe(1);
        expect($('body').text()).not.toMatch(/undefined|null|\[object/);
    }, 240_000);
});
