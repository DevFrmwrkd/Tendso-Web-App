/**
 * The draft keeps copy as it was typed, so a live edit must not put a hostile
 * business name back into the frame. The root has no jsdom: this runs the real
 * bridge script against the few DOM calls it makes, with cheerio as the parser.
 */
import { load } from 'cheerio';
import { EDITOR_BRIDGE_SCRIPT } from '@/components/editor/editorBridge';

class Node {
    children: (Node | string)[] = [];
    attributes: Record<string, string> = {};
    constructor(public tag: string) {}
    set textContent(value: string) { this.children = value ? [value] : []; }
    get textContent(): string { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
    set innerHTML(value: string) { this.children = [value]; }
    get protocol() { return new URL(this.attributes.href ?? '', 'https://tendso.com').protocol; }
    get html(): string { return this.children.map((c) => (typeof c === 'string' ? c : `<${c.tag}>${c.html}</${c.tag}>`)).join(''); }
    appendChild<T extends Node | string>(child: T): T { this.children.push(child); return child; }
    getAttribute(name: string) { return this.attributes[name] ?? null; }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    removeAttribute(name: string) { delete this.attributes[name]; }
    classList = { add: () => {}, remove: () => {} };
    /** The bridge only asks a link for the text hook inside it. */
    querySelector(selector: string): Node | null {
        if (selector !== '[data-field]') throw new Error(`Unexpected selector ${selector}`);
        for (const child of this.children) {
            if (typeof child === 'string') continue;
            const found = child.attributes['data-field'] ? child : child.querySelector(selector);
            if (found) return found;
        }
        return null;
    }
}

/** Runs the real script on a page holding `target`, with handles on what the editor and the admin do. */
function openPage(target: Node) {
    let receive: (event: { data: unknown }) => void = () => {};
    let click: (event: Record<string, unknown>) => void = () => {};
    const posted: Record<string, unknown>[] = [];
    const window = {
        addEventListener: (type: string, listener: typeof receive) => { if (type === 'message') receive = listener; },
        parent: { postMessage: (message: Record<string, unknown>) => { posted.push(message); } },
    };
    const document = {
        createElement: (tag: string) => new Node(tag), createTextNode: (text: string) => text,
        head: new Node('head'), querySelectorAll: () => [target],
        addEventListener: (type: string, listener: typeof click) => { if (type === 'click') click = listener; },
    };
    class DOMParser {
        parseFromString(html: string) { return { body: load(html)('body')[0] }; }
    }
    const script = EDITOR_BRIDGE_SCRIPT.replace(/<\/?script>/g, '');
    new Function('window', 'document', 'DOMParser', script)(window, document, DOMParser);
    return {
        send: (data: Record<string, unknown>) => receive({ data }),
        clickLink: () => {
            const on = { closest: (selector: string) => (selector === 'a[data-href-field]' ? target : null) };
            click({ target: on, preventDefault: () => {}, stopPropagation: () => {} });
            return posted[posted.length - 1]!;
        },
    };
}
const send = (target: Node, data: Record<string, unknown>) => openPage(target).send(data);

function element(tag: string, attributes: Record<string, string>, ...children: (Node | string)[]) {
    const node = new Node(tag);
    Object.assign(node, { attributes, children });
    return node;
}

it.each([
    ['Kuya<img src=x onerror=alert(1)>', 'Kuya'],
    ['Sharp <em onclick=alert(1)>cuts</em>', 'Sharp <em>cuts</em>'],
    ['A<svg onload=alert(1)></svg><script>alert(1)</script>B', 'AB'],
    ["Tom & Jerry's", "Tom & Jerry's"],
])('a live edit of %j shows %j', (value, expected) => {
    const node = new Node('h2');
    send(node, { type: 'ed:update', field: 'about.headline', value });
    expect(node.html).toBe(expected);
});

it.each([
    ['javascript:alert(1)', undefined],
    ['java\nscript:alert(1)', undefined],
    ['https://facebook.com/kuya', 'https://facebook.com/kuya'],
    ['#visit', '#visit'],
])('a live link of %j becomes %j', (href, expected) => {
    const link = new Node('a');
    send(link, { type: 'ed:link-update', field: 'hero.cta1', href });
    expect(link.attributes.href).toBe(expected);
});

describe('a link whose words share it with an arrow', () => {
    const arrowLink = (before: boolean) => {
        const words = element('span', { 'data-field': 'hero.cta2.text' }, 'See our work');
        const arrow = element('span', { 'aria-hidden': 'true' }, '↓');
        return element('a', { 'data-href-field': 'hero.cta2.href', href: '#gallery' }, ...(before ? [arrow, words] : [words, arrow]));
    };

    it.each([['after', false], ['before', true]])('opens the pop-up on the words alone, with the arrow %s them', (_place, before) => {
        expect(openPage(arrowLink(before)).clickLink()).toMatchObject({
            type: 'ed:link-click', field: 'hero.cta2.text', hrefField: 'hero.cta2.href', text: 'See our work', href: '#gallery',
        });
    });

    it.each([['after', false, '<span>New words</span><span>↓</span>'], ['before', true, '<span>↓</span><span>New words</span>']])(
        'shows new words and keeps the arrow %s them', (_place, before, expected) => {
            const link = arrowLink(before);
            send(link, { type: 'ed:link-update', field: 'hero.cta2.text', hrefField: 'hero.cta2.href', text: 'New words', href: '#visit' });
            expect(link.html).toBe(expected);
            expect(link.attributes.href).toBe('#visit');
        });

    it('still reads a link that is its own text hook', () => {
        const link = element('a', { 'data-href-field': 'hero.cta1.href', 'data-field': 'hero.cta1.text', href: '#visit' }, 'Visit us');
        expect(openPage(link).clickLink()).toMatchObject({ field: 'hero.cta1.text', text: 'Visit us' });
    });
});
