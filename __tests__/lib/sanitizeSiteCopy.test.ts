/**
 * Stored XSS: /start takes a business name from anyone, and the built page runs
 * scripts in the admin editor. These go through the real Studio mapper and the
 * real builder, so a new field cannot skip the sanitizer.
 */
import { transformToAstroData } from '@/lib/astro-builder';
import { sanitizeCopy, safeLink } from '@/lib/sanitize-site-copy';
import { studioDraftContent } from '@/lib/studioDraftContent';

const PAYLOAD = '<img src=x onerror=alert(1)>';

type Link = { href: string; url: string };
type SiteData = {
    layout: { businessName: string; navLinks: Link[]; socialLinks: Link[] };
    content: {
        about: { headline: string; lead: string };
        hero: { headline: string; cta1: Link; cta2: Link };
        services: { items: { title: string; desc: string }[] };
    };
};

const build = async (content: unknown, customizations = {}) =>
    await transformToAstroData(content as never, customizations as never, []) as unknown as SiteData;

const studioData = (businessName: string, copy: Record<string, unknown> = {}) => build(
    studioDraftContent(
        { heroHeadline: 'Sharp cuts', aboutDescription: 'A neighborhood barbershop.', ...copy },
        // Coordinates are supplied so the geocoder never reaches the network.
        { businessName, businessType: 'Barbershop', city: 'Makati', address: '1 Main St', coordinates: { lat: 14.55, lng: 121.02 } },
    ),
    { heroStyle: 'barbershop:F' },
);

describe('the built page data', () => {
    it('drops markup from an anonymous business name', async () => {
        const data = await studioData(`Kuya${PAYLOAD}`);
        expect(data.content.about.headline).toBe('Kuya');
        expect(data.layout.businessName).toBe('Kuya');
        expect(JSON.stringify(data)).not.toMatch(/<img|onerror/i);
    });

    it('drops markup from Studio copy, in lists too', async () => {
        const data = await studioData('Kuya', {
            heroHeadline: `Sharp <em onmouseover=alert(1)>cuts</em>${PAYLOAD}`,
            aboutDescription: `Our story.<svg onload=alert(1)></svg>`,
            services: [{ name: `Fade${PAYLOAD}`, description: 'Clean</script ><script>alert(1)</script>' }],
        });
        expect(data.content.hero.headline).toBe('Sharp <em>cuts</em>');
        expect(data.content.about.lead).toBe('Our story.');
        expect(data.content.services.items[0]).toMatchObject({ title: 'Fade', desc: 'Clean' });
        // headlineLines splits on spaces, so words of the payload may remain as
        // text. No tag may, other than a bare allowed one.
        expect(JSON.stringify(data).replace(/<\/?em>/g, '')).not.toContain('<');
    });

    it('leaves a plain business name exactly as typed', async () => {
        const data = await studioData("Tom & Jerry's");
        expect(data.layout.businessName).toBe("Tom & Jerry's");
        expect(data.content.about.headline).toBe("Tom & Jerry's");
    });

    it('drops script links at any depth and keeps real ones', async () => {
        const data = await build({
            business_name: 'Kuya',
            location: { lat: 14.55, lng: 121.02, directions: { href: 'java\nscript:alert(1)' } },
            navbar_links: [{ label: 'Bad', href: 'javascript:alert(1)' }, { label: 'About', href: '#about' }],
            hero: { cta1: { text: 'Call', href: 'tel:+639171234567' }, cta2: { text: 'Bad', href: ' JavaScript:alert(1)' } },
            footer: { social_links: [{ platform: 'Facebook', url: 'https://facebook.com/kuya' }, { platform: 'Bad', url: 'data:text/html,x' }] },
        });
        expect(data.layout.navLinks.map((link) => link.href)).toEqual(['', '#about']);
        expect(data.content.hero.cta1.href).toBe('tel:+639171234567');
        expect(data.content.hero.cta2.href).toBe('');
        expect(data.layout.socialLinks.map((link) => link.url)).toEqual(['https://facebook.com/kuya', '']);
        expect(JSON.stringify(data)).not.toMatch(/script:|data:text/i);
    });
});

describe('links that only become script once tags are dropped', () => {
    it.each(['<x/>javascript:alert(1)', '<a></a>javascript&#58;alert(1)', 'java<x></x>script:alert(1)', 'java<wbr>script:alert(1)'])(
        'drops %j', async (href) => {
            const data = await build({
                business_name: 'Kuya',
                location: { lat: 14.55, lng: 121.02 },
                navbar_links: [{ label: 'Bad', href }],
                hero: { cta1: { text: 'Bad', href } },
                footer: { social_links: [{ platform: 'Bad', url: href }] },
            });
            expect([data.layout.navLinks[0].href, data.content.hero.cta1.href, data.layout.socialLinks[0].url]).toEqual(['', '', '']);
        });
});

describe('sanitizeCopy', () => {
    it.each([
        'Tom & Jerry', 'R&amp;D', 'We open at 9 < 10 minutes away', 'I <3 this', '5 < 6 > 4', '&lt;img onerror=x&gt;',
        '<em>fresh</em> & hot', 'one<br>two', '<strong>a <em>b</em></strong>',
    ])('returns %j unchanged', (copy) => expect(sanitizeCopy(copy)).toBe(copy));

    it.each([
        ['<em class="x" style="color:red">hi</em>', '<em>hi</em>'],
        ['<p>one <b>two</b></p>', 'one <b>two</b>'],
        ['<a href="javascript:alert(1)">tap</a>', 'tap'],
        ['a<!-- <img src=x onerror=alert(1)> -->b', 'ab'],
        ['<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>x', '"&gt;x'],
        ['<<b>img src=x onerror=alert(1)>', '&lt;<b>img src=x onerror=alert(1)></b>'],
        ['<b>&lt;img src=x onerror=alert(1)&gt;</b>', '<b>&lt;img src=x onerror=alert(1)></b>'],
        // A template may print another field right after this one.
        ['ends with <', 'ends with &lt;'],
    ])('rebuilds %j', (copy, expected) => {
        const out = sanitizeCopy(copy);
        if (!copy.startsWith('<noscript>')) expect(out).toBe(expected);
        expect(out.replace(/<\/?(?:b|br|em|strong)>/g, '')).not.toMatch(/<[a-z/!?]/i);
    });
});

describe('safeLink', () => {
    it.each(['#visit', 'https://x.com/a', 'HTTP://x.com', 'tel:+63917', 'mailto:a@b.com', '/menu', 'facebook.com/kuya?a=b:c', ''])(
        'keeps %j', (link) => expect(safeLink(link)).toBe(link));
    it.each(['javascript:alert(1)', '\u0001javascript:alert(1)', 'java\tscript:alert(1)', 'vbscript:x', 'data:text/html,x', 'blob:https://x'])(
        'drops %j', (link) => expect(safeLink(link)).toBe(''));
});
