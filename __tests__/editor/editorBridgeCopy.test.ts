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
    set innerHTML(value: string) { this.children = [value]; }
    get protocol() { return new URL(this.attributes.href ?? '', 'https://tendso.com').protocol; }
    get html(): string { return this.children.map((c) => (typeof c === 'string' ? c : `<${c.tag}>${c.html}</${c.tag}>`)).join(''); }
    appendChild<T extends Node | string>(child: T): T { this.children.push(child); return child; }
    getAttribute(name: string) { return this.attributes[name] ?? null; }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    removeAttribute(name: string) { delete this.attributes[name]; }
}

function send(target: Node, data: Record<string, unknown>) {
    let receive: (event: { data: unknown }) => void = () => {};
    const window = {
        addEventListener: (type: string, listener: typeof receive) => { if (type === 'message') receive = listener; },
        parent: { postMessage: () => {} },
    };
    const document = {
        createElement: (tag: string) => new Node(tag), createTextNode: (text: string) => text,
        head: new Node('head'), addEventListener: () => {}, querySelectorAll: () => [target],
    };
    class DOMParser {
        parseFromString(html: string) { return { body: load(html)('body')[0] }; }
    }
    const script = EDITOR_BRIDGE_SCRIPT.replace(/<\/?script>/g, '');
    new Function('window', 'document', 'DOMParser', script)(window, document, DOMParser);
    receive({ data });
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
