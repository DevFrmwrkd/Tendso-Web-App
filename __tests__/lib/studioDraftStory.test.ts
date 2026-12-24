/**
 * A Studio first draft carries the owner's story in about.lead with no
 * paragraphs. restaurant:AE printed only paragraphs, so the story vanished.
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
const STORY = 'Family bakers since 2014, up at five every morning.';

(installed ? describe : describe.skip)('a Studio first draft on restaurant:AE', () => {
    it('prints the story once', async () => {
        const content = studioDraftContent(
            { heroHeadline: 'Fresh bread', aboutDescription: STORY },
            { businessName: 'Corner Bakery', businessType: 'Restaurant', city: 'Marikina', address: '1 Main St' },
        );
        const $ = load(await buildAstroSite(content as never, { heroStyle: 'restaurant:AE' }, []));
        expect($('.about-sect .about-p').toArray().map((el) => $(el).text())).toEqual([STORY]);
    }, 240_000);
});
