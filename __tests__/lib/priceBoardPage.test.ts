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
const build = async (content: object) => load(await buildAstroSite(content as never, { heroStyle: 'services:CY' }, photos.slice(0, (content as { photos?: string[] }).photos?.length ?? 0)));

(installed ? describe : describe.skip)('a built services:CY page', () => {
    it('shows typed prices, each photo once and only safe links', async () => {
        const $ = await build({
            business_name: NAME, business_type: 'Laundry', business_city: 'Imus', photos,
            contact: { phone: '+63 900 000 0000', email: 'hello@example.test', address: 'Imus, Cavite' },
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
    }, 240_000);

    it('leaves out everything a shop has not filled in', async () => {
        const $ = await build({ business_name: 'Aling Nena Repair', business_type: 'Repair', business_city: 'Lipa', contact: { phone: '+63 900 000 0000' } });
        expect($('main img').length).toBe(0);
        expect($('.pb-banner').hasClass('no-photo')).toBe(true);
        for (const id of ['services', 'work', 'reviews', 'areas', 'credentials']) expect($(`#${id}`).length).toBe(0);
        expect($('.pb-price').length).toBe(0);
        expect($('main h1, main h2, main h3, main p, main ul, main section').toArray().filter((el) => !$(el).text().trim())).toEqual([]);
        for (const a of $('a[href^="#"]').toArray()) expect($($(a).attr('href')!).length).toBe(1);
        expect($('body').text()).not.toMatch(/undefined|null|\[object/);
    }, 240_000);
});
