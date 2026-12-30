/**
 * What saving the link pop-up stores.
 *
 * The pop-up opens on what the PAGE shows, and part of that may not be in the
 * draft: a design prints a standard label, and builds "Get directions" from the
 * shop's address. So only what the admin changed is stored, with one addition.
 * Many designs stop using their standard address once a button has words of its
 * own, so the half nobody touched is stored beside the changed one when the
 * draft lacks it. Otherwise renaming a button would also send it somewhere else.
 */

import type { LinkPopoverData } from './LinkPopover';

/**
 * Map, call, email and chat links are built from the shop's address, phone and
 * email each time the site is built. Stored, one would keep leading to the old
 * place after those details change.
 */
const FROM_SHOP_DETAILS = /^(?:tel:|mailto:|https?:\/\/(?:maps\.google\.|(?:www\.)?google\.[a-z.]+\/maps\b|wa\.me\/|m\.me\/))/i;

export function saveLinkEdit(
    before: LinkPopoverData,
    after: LinkPopoverData,
    read: (path: string) => unknown,
    write: (path: string, value: string) => void,
): void {
    const words = after.text !== before.text;
    const address = after.href !== before.href;
    if (!words && !address) return;
    const { field, hrefField } = after;
    // Asked before anything is written: storing the words of a menu link stores the
    // standard menu around it, whose row can hold another address than the page showed.
    const wordsMissing = !read(field), addressMissing = !read(hrefField);
    // A list row is stored whole, or it would lose its link.
    const followsShop = FROM_SHOP_DETAILS.test(after.href) && !/\.\d+\./.test(hrefField);
    // A phone link is `contact.phone` and `contact.phone.href`: the number is all there is
    // to store, and an address written under it would replace the number with an object.
    const isOwnAddress = !!field && hrefField.startsWith(`${field}.`);
    if (field && (words || wordsMissing)) write(field, after.text);
    if (hrefField && !isOwnAddress && (address || (addressMissing && !followsShop))) write(hrefField, after.href);
}
