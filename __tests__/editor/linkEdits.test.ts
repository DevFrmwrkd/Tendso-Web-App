/**
 * Saving the link pop-up. It opens on what the page shows, so storing all of it
 * froze a map link that is built from the shop's address, and storing only the
 * changed half let a design swap the other half for its own standard one.
 */
import type { LinkPopoverData } from '@/components/editor/LinkPopover';
import { saveLinkEdit } from '@/components/editor/linkEdits';
import { listSafeSetValue } from '@/components/editor/listRowWrites';

type Draft = { [key: string]: unknown };
const get = (from: unknown, path: string) => path.split('.').reduce<unknown>((node, key) => (node as Draft | undefined)?.[key], from);

/** Saves one pop-up edit into a copy of `draft` through the editor's own list-safe writer. */
function save(draft: Draft, link: Partial<LinkPopoverData>, change: Partial<LinkPopoverData>, derived: Draft = {}) {
    const next: Draft = structuredClone(draft);
    const written: string[] = [];
    const before = { field: '', hrefField: '', text: '', href: '', ...link };
    const write = listSafeSetValue((path) => get(next, path) || get(derived, path), (path, value) => {
        written.push(path);
        const keys = path.split('.'), last = keys.pop()!;
        let node = next;
        keys.forEach((key, index) => { node = (node[key] ??= /^\d+$/.test(keys[index + 1] ?? last) ? [] : {}) as Draft; });
        node[last] = value;
    });
    saveLinkEdit(before, { ...before, ...change }, (path) => get(next, path), write);
    return { draft: next, written };
}

const MAP = 'https://www.google.com/maps/search/?api=1&query=Nena%20Laundry%2C%2018%20Rizal%20Street';
const directions = { field: 'location.directions.text', hrefField: 'location.directions.href', text: 'Get directions', href: MAP };
const button = { field: 'hero.cta1.text', hrefField: 'hero.cta1.href', text: 'Visit us', href: '#location' };

describe('an address built from the shop details', () => {
    it('stays out of the draft when only the words change', () => {
        expect(save({ location: { address: '18 Rizal Street' } }, directions, { text: 'Find the shop' }).draft)
            .toEqual({ location: { address: '18 Rizal Street', directions: { text: 'Find the shop' } } });
    });

    it.each([
        'https://maps.google.com/?q=14.65,121.1', 'https://www.google.com/maps/?q=14.65,121.1', 'https://google.com.ph/maps/search/Nena',
        'tel:+639171234567', 'mailto:nena@example.test', 'https://wa.me/639171234567', 'https://m.me/nenalaundry',
    ])('covers %s', (href) => {
        expect(save({}, { ...button, href }, { text: 'Reach us' }).draft).toEqual({ hero: { cta1: { text: 'Reach us' } } });
    });

    it('is stored once the admin types another one, and can be cleared again', () => {
        const typed = save({}, directions, { href: 'https://maps.app.goo.gl/shop' });
        expect(typed.draft).toEqual({ location: { directions: { text: 'Get directions', href: 'https://maps.app.goo.gl/shop' } } });
        expect(save(typed.draft, { ...directions, href: 'https://maps.app.goo.gl/shop' }, { href: '' }).draft).toEqual({ location: { directions: { text: 'Get directions', href: '' } } });
    });

    it.each([
        ['the number', { text: '09181234567' }, '09181234567'],
        ['the number and the address', { text: '09181234567', href: 'tel:09181234567' }, '09181234567'],
        ['the address', { href: 'tel:09181234567' }, '09171234567'],
    ])('keeps a phone number a number when %s of its link changes', (_what, change, phone) => {
        const link = { field: 'contact.phone', hrefField: 'contact.phone.href', text: '09171234567', href: 'tel:09171234567' };
        expect(save({ contact: { phone: '09171234567' } }, link, change).draft).toEqual({ contact: { phone } });
    });
});

describe('the half of a link nobody touched', () => {
    it('keeps a renamed button on the section it led to', () => {
        // Several designs lead a button with words of its own to another standard section.
        expect(save({}, button, { text: 'Drop by' }).draft).toEqual({ hero: { cta1: { text: 'Drop by', href: '#location' } } });
    });

    it('is left alone when the draft already has it', () => {
        const stored = { hero: { cta1: { text: 'Visit us', href: '#contact' } } };
        expect(save(stored, { ...button, href: '#visit' }, { text: 'Drop by' })).toEqual({ draft: { hero: { cta1: { text: 'Drop by', href: '#contact' } } }, written: ['hero.cta1.text'] });
        expect(save(stored, { ...button, href: '#visit' }, { href: '#services' })).toEqual({ draft: { hero: { cta1: { text: 'Visit us', href: '#services' } } }, written: ['hero.cta1.href'] });
    });

    it('stays with its row in a menu or a list of social links', () => {
        const menu = { navbar_links: [{ label: 'About', href: '#about' }, { label: 'Services', href: '#services' }] };
        expect(save({}, { field: 'navbar_links.1.label', hrefField: 'navbar_links.1.href', text: 'Services', href: '#services' }, { text: 'Prices' }, menu).draft)
            .toEqual({ navbar_links: [{ label: 'About', href: '#about' }, { label: 'Prices', href: '#services' }] });
        // This design shows its own menu, not the standard one the draft falls back to.
        expect(save({}, { field: 'navbar_links.1.label', hrefField: 'navbar_links.1.href', text: 'Gallery', href: '#gallery' }, { text: 'Photos' }, menu).draft)
            .toEqual({ navbar_links: [{ label: 'About', href: '#about' }, { label: 'Photos', href: '#gallery' }] });
        expect(save({}, { field: 'footer.social.0.platform', hrefField: 'footer.social.0.url', platformField: 'footer.social.0.platform', text: 'Messenger', href: 'https://m.me/nena' }, { text: 'Facebook' }).draft)
            .toEqual({ footer: { social: [{ platform: 'Facebook', url: 'https://m.me/nena' }] } });
    });
});

it('stores nothing when nothing changed', () => {
    for (const link of [directions, button]) expect(save({}, link, {})).toEqual({ draft: {}, written: [] });
});
