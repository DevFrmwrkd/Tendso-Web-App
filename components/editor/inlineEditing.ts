/**
 * Typing straight into the preview: which words on the page accept it, and what
 * is stored afterwards.
 */

import { isSchemaEditablePath, isSchemaListRowPath } from "./genericContentSchema";

/**
 * Allow-list, not deny-list. A node is inline-editable only if the sidebar
 * schema declares that exact path, so a template that ships a new data-field
 * cannot silently acquire a destructive editor (see isSchemaEditablePath). The
 * structural exclusions stay on top: hero.headline is a whole <h1> assembled
 * from lines, and nav.* is layout-backed, so editing either as raw text corrupts
 * the structure.
 *
 * Array rows stay OUT, even though the schema owns them. An earlier adversarial
 * pass on the inline editor found that committing one row inline dropped its
 * siblings: each is a single-leaf commit into a list the draft may not hold yet
 * (the sparse-array/null bug). The allow-list must only ever NARROW what is
 * editable, never re-open something that was closed for a data-loss reason. Rows
 * are edited in the sidebar, which writes the whole array at once.
 *
 * ASK THE SCHEMA WHAT A ROW IS. This once keyed on list NAMES and covered only 10
 * of the 20 lists the schema declares. isSchemaListRowPath reads the shape off
 * the ListSpecs, so a list declared tomorrow is excluded for free.
 */
export function isInlineEditablePath(field: string): boolean {
    return isSchemaEditablePath(field)
        && field !== "hero.headline"
        && !/^(nav\.brand|nav\.status|nav\.links|navbar_links)(\.|$)/.test(field)
        && !isSchemaListRowPath(field);
}

/**
 * The words as typed. innerText returns what the page SHOWS, so a label the
 * design draws in capitals would be stored in capitals.
 */
function readWords(node: HTMLElement): string {
    const own = node.style.getPropertyValue("text-transform");
    const priority = node.style.getPropertyPriority("text-transform");
    node.style.setProperty("text-transform", "none", "important");
    const words = node.innerText ?? node.textContent ?? "";
    node.style.setProperty("text-transform", own, priority);
    return words.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function acceptTyping(target: HTMLElement, field: string, commit: (field: string, words: string) => void) {
    // Only typing is stored. The sidebar and the link pop-up change these words
    // too, and a click in and out must not store them a second time.
    let before = readWords(target);
    let typed = false;
    target.setAttribute("contenteditable", "true");
    target.setAttribute("spellcheck", "false");
    target.addEventListener("focus", () => { before = readWords(target); });
    target.addEventListener("input", () => { typed = true; });
    target.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); target.blur(); }
    });
    target.addEventListener("blur", () => {
        if (!typed) return;
        typed = false;
        const words = readWords(target);
        if (words !== before) commit(field, words);
    });
}

/** Lets the admin type into the page's plain words. Safe to run again on the same page. */
export function setupInlineEditing(doc: Document, commit: (field: string, words: string) => void): void {
    doc.querySelectorAll<HTMLElement>("[data-field]").forEach((el) => {
        const field = el.getAttribute("data-field") || "";
        const wiredEl = el as HTMLElement & { __v3wired?: boolean };
        if (!field || wiredEl.__v3wired) return;
        // A link's words belong to the "Edit link" pop-up, whether the hook sits on
        // the link or on the words inside it. Two editors on one text overwrite each other.
        if (el.closest("[data-href-field]") || el.hasAttribute("data-image-field")) return;
        if (el.tagName.toLowerCase() === "a" && /^(tel:|mailto:)/i.test(el.getAttribute("href") || "")) return;
        if (!isInlineEditablePath(field)) return;
        const childEls = Array.from(el.children);
        const looseText = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && !!n.nodeValue && !!n.nodeValue.trim());
        wiredEl.__v3wired = true;
        if (childEls.length === 0) {
            acceptTyping(el, field, commit);
        } else if (looseText.length === 1 && childEls.every((c) => !(c.textContent || "").trim())) {
            const s = doc.createElement("span");
            el.replaceChild(s, looseText[0]);
            s.appendChild(looseText[0]);
            acceptTyping(s, field, commit);
        }
    });
}
