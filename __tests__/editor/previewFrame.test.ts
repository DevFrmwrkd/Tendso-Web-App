/**
 * The preview frame while an admin edits: clicks must never leave the page, and
 * only typing may store words. The real bridge and typing code run in jsdom, which
 * the root does not install, so it is resolved from the mobile workspace.
 */
import { injectEditorBridge } from '@/components/editor/editorBridge';
import { setupInlineEditing } from '@/components/editor/inlineEditing';

type Page = { window: Window & typeof globalThis };
const { JSDOM } = jest.requireActual(require.resolve('jsdom', { paths: [`${process.cwd()}/apps/mobile`] })) as {
    JSDOM: new (html: string, options: Record<string, unknown>) => Page;
};

const EDITOR = 'https://tendso.com/admin/submissions/1';

/** jsdom has no layout: every section sits 900px below the top of the window, under an 80px header. */
function openPage(body: string) {
    const { window } = new JSDOM(injectEditorBridge(`<!doctype html><html><head></head><body>${body}</body></html>`), { url: EDITOR, runScripts: 'dangerously' });
    const scrolledTo = jest.fn(), posted: { type: string }[] = [];
    const styles = window.getComputedStyle.bind(window);
    Object.assign(window, {
        scrollTo: scrolledTo,
        getComputedStyle: (el: Element) => Object.assign(styles(el), { scrollMarginTop: el.tagName === 'SECTION' ? '80px' : '0px', scrollPaddingTop: el.tagName === 'HTML' ? '20px' : 'auto' }),
    });
    Object.defineProperty(window, 'pageYOffset', { value: 100 });
    window.Element.prototype.getBoundingClientRect = () => ({ top: 900 }) as DOMRect;
    const movedEditor = jest.fn();
    window.Element.prototype.scrollIntoView = movedEditor;
    window.addEventListener('message', (e) => { posted.push(e.data); });
    const { document } = window;
    return {
        window, document, scrolledTo, movedEditor, posted,
        find: (selector: string) => document.querySelector<HTMLElement>(selector)!,
        /** True when the browser would still follow the link. */
        click: (selector: string) => document.querySelector(selector)!.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })),
        settle: () => new Promise((done) => setTimeout(done, 20)),
    };
}

describe('a link without an editor hook', () => {
    const page = '<header><nav><a id="menu" href="#services"><i>Services</i></a></nav></header><section id="services">S</section>';

    it.each([['edit'], ['color']])('scrolls to its section and keeps the page, in %s mode', async (mode) => {
        const { window, click, settle, scrolledTo, movedEditor } = openPage(page);
        window.dispatchEvent(new window.MessageEvent('message', { data: { type: 'ed:set-mode', mode } }));
        expect(click('#menu i')).toBe(false);
        await settle();
        expect(window.location.href).toBe(EDITOR);
        expect(scrolledTo.mock.calls).toEqual([[{ top: 900 + 100 - 80 - 20 }]]);
        expect(movedEditor).not.toHaveBeenCalled();
    });

    it('lets the page close its own menu before it measures where to scroll', async () => {
        const { window, find, click, settle, scrolledTo } = openPage(page);
        find('#menu').addEventListener('click', () => { window.Element.prototype.getBoundingClientRect = () => ({ top: 600 }) as DOMRect; });
        click('#menu');
        await settle();
        expect(scrolledTo).toHaveBeenCalledWith({ top: 600 });
    });

    it.each(['tel:09171234567', 'mailto:nena@example.test', 'https://facebook.com/nena', '/services', '#no-such-section'])('goes nowhere for %s', async (href) => {
        const { window, click, settle, scrolledTo } = openPage(`<a id="link" href="${href}">Go</a><section id="services">S</section>`);
        expect(click('#link')).toBe(false);
        await settle();
        expect(window.location.href).toBe(EDITOR);
        expect(scrolledTo).not.toHaveBeenCalled();
    });

    it.each(['#', '#top'])('goes back to the top for %s', async (href) => {
        const { click, settle, scrolledTo } = openPage(`<a id="link" href="${href}">Home</a>`);
        expect(click('#link')).toBe(false);
        await settle();
        expect(scrolledTo).toHaveBeenCalledWith({ top: 0 });
    });

    it('leaves buttons and hooked words alone', async () => {
        const { click, settle, scrolledTo, posted } = openPage('<button id="burger">Menu</button><a href="#services"><b data-field="services.tag">Services</b></a><section id="services">S</section>');
        expect(click('#burger')).toBe(true);
        expect(click('b')).toBe(false);
        await settle();
        expect(scrolledTo).not.toHaveBeenCalled();
        expect(posted).toContainEqual({ type: 'ed:click', field: 'services.tag' });
    });
});

/** Switches a block off and on again, and returns what is hidden after each. */
function hidden(body: string, block = 'footer_section') {
    const { window, document } = openPage(body);
    const show = (visible: boolean) => {
        window.dispatchEvent(new window.MessageEvent('message', { data: { type: 'ed:section-visibility', block, visible } }));
        return [...document.querySelectorAll<HTMLElement>('body [id]')].filter((el) => el.style.display === 'none').map((el) => el.id);
    };
    return [show(false), show(true)];
}

describe('switching the footer off', () => {
    // Price Board draws the opening hours, which are stored with the footer, in its location section. Each cell stands for itself.
    const hours = '<section id="visit"><b id="day" data-field="footer.hours.0.day" data-block="footer">Monday</b><b id="time" data-field="footer.hours.0.time" data-block="footer">8 to 5</b></section>';

    it('hides the footer and not an opening-hours cell, even when the footer only holds the shop name', () => {
        expect(hidden(`${hours}<footer id="foot"><p data-field="footer.brand">Nena</p></footer>`)).toEqual([['foot'], []]);
    });

    it('still follows the most hooks, and only the footer gets the tie', () => {
        expect(hidden('<section id="contact"><p data-field="footer.brand">Nena</p><p data-field="footer.blurb">Hi</p></section><footer id="foot"><p data-field="footer.notes.0">2026</p></footer>')).toEqual([['contact'], []]);
        expect(hidden('<section id="visit"><p data-field="location.address">Imus</p></section><footer id="foot"><p data-field="location.phone">0917</p></footer>', 'location_block')).toEqual([['visit'], []]);
    });
});

describe('switching the location off', () => {
    // Price Board with no heading and no address: a map, and a phone number that belongs to the contact block.
    const section = (mark: string) => `<section id="faq"><p data-field="faq.headline">FAQ</p></section><section id="visit"${mark}><div class="map"></div><p data-field="contact.phone">0917</p></section>`;

    it('finds a section that names its block when nothing in it has a hook of that block', () => {
        expect(hidden(section(' data-block="location"'), 'location_block')).toEqual([['visit'], []]);
        expect(hidden(section(''), 'location_block')).toEqual([[], []]);
    });
});

describe('typing into the page', () => {
    function editPage(body: string) {
        const page = openPage(`<style>.caps { text-transform: uppercase }</style>${body}`);
        // jsdom has no innerText. In a browser it returns the words the way the page draws them.
        Object.defineProperty(page.window.HTMLElement.prototype, 'innerText', {
            get(this: HTMLElement) {
                const capitals = this.style.textTransform ? this.style.textTransform === 'uppercase' : !!this.closest('.caps');
                return capitals ? this.textContent!.toUpperCase() : this.textContent;
            },
        });
        const stored: [string, string][] = [];
        setupInlineEditing(page.document, (field, words) => { stored.push([field, words]); });
        const visit = (selector: string, typed?: string) => {
            const el = page.find(selector);
            el.focus();
            if (typed !== undefined) { el.textContent = typed; el.dispatchEvent(new page.window.Event('input', { bubbles: true })); }
            el.blur();
        };
        return { ...page, stored, visit };
    }

    it.each([
        ['the words inside a link', '<a data-href-field="hero.cta2.href" href="#work"><span data-field="hero.cta2.text">See our work</span><i>↓</i></a>'],
        ['a link that is its own hook', '<a data-field="hero.cta1.text" data-href-field="hero.cta1.href" href="#visit">Visit us</a>'],
        ['a phone link', '<a data-field="contact.phone" href="tel:0917">0917</a>'],
        ['a list row', '<p data-field="services.items.0.title">Wash</p>'],
        ['a photo', '<p data-field="about.tag" data-image-field="about.image">About</p>'],
    ])('is off for %s', (_what, body) => {
        expect(editPage(body).document.querySelector('[contenteditable]')).toBeNull();
    });

    it('stores a label as it was typed, not in the capitals the design draws', () => {
        const { stored, visit, find } = editPage('<p class="caps"><span data-field="services.tag" style="color: red">Services</span></p>');
        visit('[data-field]', 'Our services');
        expect(stored).toEqual([['services.tag', 'Our services']]);
        expect(find('[data-field]').style.cssText).toBe('color: red;');
    });

    it('stores nothing for a click in and out after the sidebar changed the words', () => {
        const { stored, visit, find } = editPage('<p class="caps" data-field="services.tag">Services</p>');
        find('p').innerHTML = 'Our <em>best</em> work';
        visit('p');
        expect(stored).toEqual([]);
    });

    it('stores nothing again when the preview is saved after a sidebar edit', () => {
        const { stored, visit, find } = editPage('<p data-field="services.tag">Services</p>');
        visit('p', 'What we do');
        find('p').focus();
        find('p').innerHTML = 'Our <em>best</em> work';
        find('p').blur();
        expect(stored).toEqual([['services.tag', 'What we do']]);
    });

    it('stores a return to the first words, and nothing when the typing is taken back', () => {
        const { stored, visit } = editPage('<p data-field="services.tag">Services</p>');
        visit('p', 'What we do');
        visit('p', 'What we do');
        visit('p', 'Services');
        expect(stored).toEqual([['services.tag', 'What we do'], ['services.tag', 'Services']]);
    });
});
