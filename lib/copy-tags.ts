/**
 * The markup site copy may carry, shared by the build (lib/sanitize-site-copy.ts)
 * and the live editor frame (components/editor/editorBridge.ts). Kept apart from
 * the sanitizer so the browser bundle does not pull in an HTML parser.
 */
export const COPY_TAGS = [
    'b', 'br', 'em', 'i', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'u', 'wbr',
] as const

/** Elements whose contents are not copy, so they go along with the tag. */
export const DROPPED_TAGS = [
    'iframe', 'math', 'noembed', 'noframes', 'noscript', 'object', 'script', 'style', 'svg', 'template', 'textarea', 'title', 'xmp',
] as const

export const LINK_SCHEMES = ['http', 'https', 'mailto', 'tel'] as const
