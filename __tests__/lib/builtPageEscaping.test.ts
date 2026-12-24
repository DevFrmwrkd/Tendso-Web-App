/**
 * Stored XSS: a business name with no tags in it could still end an HTML
 * attribute, because Astro 5 does not escape URL-like values. Only the printed
 * page shows that, so this runs the real mapper, builder and build worker.
 *
 * Needs the template's own dependencies: `npm ci --omit=dev` in
 * astro-site-template. Without them it is reported as skipped.
 */
import { existsSync } from 'fs';
import path from 'path';
import { load } from 'cheerio';
import { buildAstroSite } from '@/lib/astro-builder';
import { studioDraftContent } from '@/lib/studioDraftContent';

const installed = existsSync(path.join(process.cwd(), 'astro-site-template', 'node_modules', 'astro'));
const NAME = 'https://a.co/?&" style="animation:print 1s" onanimationstart="alert(1)//';

(installed ? describe : describe.skip)('a built services:AS page', () => {
    it('keeps a URL-like business name inside its attributes', async () => {
        const content = studioDraftContent(
            { heroHeadline: 'Clear advice', aboutDescription: 'A real office.' },
            { businessName: NAME, businessType: 'Law Office', city: 'Makati', address: '1 Main St', coordinates: { lat: 14.55, lng: 121.02 } },
        );
        const $ = load(await buildAstroSite(content as never, { heroStyle: 'services:AS' }, []));
        const handlers = $('*').toArray().flatMap((el) =>
            Object.keys((el as unknown as { attribs?: Record<string, string> }).attribs ?? {}).filter((name) => name.startsWith('on')));
        expect(handlers).toEqual([]);
        expect($('[aria-label]').toArray().map((el) => $(el).attr('aria-label'))).toContain(`${NAME} home`);
    }, 240_000);
});
