import { load } from 'cheerio'
import { COPY_TAGS, DROPPED_TAGS, LINK_SCHEMES } from './copy-tags'

/**
 * Site copy is printed with `set:html`, inside inline scripts and in map popups,
 * and some of it is typed by people with no account (the business name on
 * /start). So markup is parsed and rebuilt from the tree: only COPY_TAGS
 * survive, and never with an attribute.
 *
 * The editor bridge applies the same list to live edits
 * (components/editor/editorBridge.ts).
 */
const ALLOWED: ReadonlySet<string> = new Set(COPY_TAGS)
const VOID: ReadonlySet<string> = new Set(['br', 'wbr'])
const DROPPED: ReadonlySet<string> = new Set(DROPPED_TAGS)

/**
 * The only places the HTML parser can leave text for markup. A `<` before
 * anything else ("9 < 10") is prose; one at the very end is not trusted,
 * because a template may print another field straight after it.
 */
const MARKUP = /<(?=[a-zA-Z/!?]|$)/
const MARKUP_ALL = new RegExp(MARKUP.source, 'g')

type CopyNode = { type: string; name?: string; data?: string; children?: CopyNode[] }

function render(nodes: CopyNode[]): string {
    return nodes.map((node) => {
        if (node.type === 'text') {
            // The parser decoded entities. Re-escape only what would read as
            // one, so "Tom & Jerry" is not turned into "Tom &amp; Jerry".
            return (node.data ?? '').replace(/&(?=[a-zA-Z#])/g, '&amp;').replace(MARKUP_ALL, '&lt;')
        }
        const name = node.name ?? ''
        if (node.type !== 'tag' || DROPPED.has(name)) return ''
        const inner = render(node.children ?? [])
        if (!ALLOWED.has(name)) return inner
        return VOID.has(name) ? `<${name}>` : `<${name}>${inner}</${name}>`
    }).join('')
}

/** Copy with no markup in it is returned unchanged. */
export function sanitizeCopy(input: string): string {
    if (!MARKUP.test(input)) return input
    return render(load(input, null, false).root().contents().toArray() as unknown as CopyNode[])
}

const LINK_KEY = /(?:href|link|url)$/i
const SAFE_SCHEMES: ReadonlySet<string> = new Set(LINK_SCHEMES)

/**
 * Empty when the link has a scheme that is not on the list, so the template's
 * own fallback applies. `#anchors` and scheme-less links cannot run script.
 */
export function safeLink(value: string): string {
    // Browsers ignore control characters and whitespace in a scheme.
    const scheme = /^([^:/?#]*):/.exec(value.replace(/[\u0000-\u0020\u007f-\u00a0]/g, ''))
    return !scheme || SAFE_SCHEMES.has(scheme[1].toLowerCase()) ? value : ''
}

/** Sanitize every string in a content tree. Never mutates the input. */
export function sanitizeCopyDeep<T>(value: T, key = ''): T {
    if (typeof value === 'string') {
        // Links are checked last: dropping a tag can join the text around it
        // into a scheme that was not there before.
        const copy = sanitizeCopy(value)
        return (LINK_KEY.test(key) ? safeLink(copy) : copy) as T
    }
    if (Array.isArray(value)) return value.map((item) => sanitizeCopyDeep(item, key)) as T
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([name, item]) => [name, sanitizeCopyDeep(item, name)]),
        ) as T
    }
    return value
}
