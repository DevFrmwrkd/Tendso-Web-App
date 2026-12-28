/**
 * /api/generate-website used to ask the model for exactly 4 or 6 services, call
 * it again on Save when the list was short (replacing the admin's edits), and
 * print stock contacts, services and projects for owners who gave none.
 *
 * The real route, prompts, guards and content transform run here. The model,
 * Clerk, Convex and the Astro compile are faked, so this says nothing about
 * what a live model replies.
 */
const mockCreate = jest.fn();

jest.mock('groq-sdk', () => ({
    __esModule: true,
    default: class {
        chat = { completions: { create: mockCreate } };
    },
    toFile: jest.fn(),
}));
jest.mock('@clerk/nextjs/server', () => ({ auth: jest.fn(async () => ({ userId: 'admin', getToken: async () => 'token' })) }));
jest.mock('convex/nextjs', () => ({ fetchQuery: jest.fn(), fetchMutation: jest.fn(), fetchAction: jest.fn() }));
jest.mock('@/lib/security', () => ({
    checkRateLimit: jest.fn(() => ({ allowed: true })),
    RATE_LIMITS: { expensive: { maxRequests: 5, windowMs: 60000 } },
}));
// The transform looks the address up over the network.
jest.mock('@/lib/geocode', () => ({ geocodeAddress: jest.fn(async () => null) }));
jest.mock('@/lib/astro-builder', () => ({
    ...jest.requireActual('@/lib/astro-builder'),
    buildAstroSite: jest.fn(async () => '<html><head></head><body></body></html>'),
}));
jest.mock('@/convex/_generated/api', () => ({ api: {
    creators: { getByClerkId: 'actor' },
    submissions: { getById: 'submission', updateStatus: 'status' },
    generatedWebsites: { getBySubmissionId: 'website', upsert: 'upsert', storeHtml: 'storeHtml' },
    websiteContent: { getBySubmissionId: 'content', getDirectBySubmissionId: 'directContent', upsert: 'upsertContent' },
    files: { getMultipleUrls: 'fileUrls' },
} }));

import { NextRequest } from 'next/server';
import { fetchAction, fetchMutation, fetchQuery } from 'convex/nextjs';
import { POST } from '../../app/api/generate-website/route';
import { transformToAstroData } from '../../lib/astro-builder';

type Json = Record<string, unknown>;

const TRANSCRIPT = 'We do haircuts and rebonding. Customers just walk in. I check every color job myself.';
const SALON: Json = {
    _id: 'sub-1', businessName: 'Sample Salon', businessType: 'Salon', ownerName: 'Test Owner',
    ownerPhone: '09171234567', ownerEmail: 'owner@salon.test', address: '1 Mango Ave', city: 'Cebu City',
    photos: ['https://img.test/1.jpg', 'https://img.test/2.jpg', 'https://img.test/3.jpg'],
    status: 'submitted', contentSource: 'creator', transcript: TRANSCRIPT,
};
const EDITED: Json = {
    business_name: 'Sample Salon', tagline: 'Edited tagline', about: 'Edited about',
    services: [{ name: 'Haircuts', description: 'Edited haircut' }, { name: 'Rebonding', description: 'Edited rebonding' }],
};
/** What a model that ignores the prompt would send back. */
const PADDED: Json = {
    business_name: 'Wrong Name', tagline: 'AI tagline', about: 'AI about',
    services: ['Haircuts', 'Rebonding', 'Bridal', 'Nails', 'Facials', 'Color'].map((name) => ({ name, description: 'AI' })),
    unique_selling_points: ['AI point'], contact: { email: 'ai@invented.test', phone: '123' },
    trust: { licenses: ['Invented licence'] },
};

const isMain = (prompt: string) => prompt.includes('professional website content writer');
const mainPrompts = () => mockCreate.mock.calls.map(([call]) => call.messages[0].content as string).filter(isMain);

/** Runs the route and returns the content it built, or saved when not a preview. */
async function run({ submission = {}, stored, main = {}, sections = {}, preview = false, content }: {
    submission?: Json; stored?: Json; main?: unknown; sections?: Json; preview?: boolean; content?: Json;
}): Promise<Json> {
    const { buildAstroSite } = jest.requireMock('@/lib/astro-builder');
    mockCreate.mockImplementation(async ({ messages }: { messages: { content: string }[] }) => ({
        choices: [{ message: { content: isMain(messages[0].content) ? (typeof main === 'string' ? main : JSON.stringify(main)) : JSON.stringify(sections) } }],
    }));
    (fetchQuery as jest.Mock).mockImplementation(async (query: string) => {
        if (query === 'actor') return { role: 'admin', status: 'active' };
        if (query === 'submission') return { ...SALON, ...submission };
        if (query === 'website') return stored ? { status: 'draft', extractedContent: stored } : null;
        return null;
    });
    const response = await POST(new NextRequest('https://tendso.test/api/generate-website', {
        method: 'POST',
        body: JSON.stringify({ submissionId: 'sub-1', preview, content, customizations: { heroStyle: 'generic:A' } }),
    }));
    expect(response.status).toBe(200);
    const built = buildAstroSite.mock.calls[0][0];
    if (!preview) {
        const saved = (fetchMutation as jest.Mock).mock.calls.find(([name]) => name === 'upsert')?.[1];
        expect(saved.extractedContent).toEqual(built);
    }
    return built;
}

let savedKey: string | undefined;
beforeAll(() => {
    savedKey = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = 'test-key';
});
afterAll(() => {
    if (savedKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = savedKey;
});
beforeEach(() => {
    jest.clearAllMocks();
    (fetchAction as jest.Mock).mockResolvedValue('storage-1');
    (fetchMutation as jest.Mock).mockResolvedValue('website-1');
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('the main prompt', () => {
    it.each(['Salon', 'Restaurant', 'Dental clinic'])('asks a %s only for what the owner said', async (businessType) => {
        await run({ submission: { businessType } });
        const [prompt, ...others] = mainPrompts();
        expect(others).toEqual([]);
        expect(prompt).toContain(TRANSCRIPT);
        expect(prompt).toContain('GROUNDING —');
        expect(prompt).toContain('ceilings, not quotas');
        expect(prompt).toMatch(/"services": \[up to 6 of .*\] or \[\]/);
        expect(prompt).toMatch(/"featured_products": \[up to 3 of .*\] or \[\]/);
        expect(prompt).not.toMatch(/exactly \d|MUST have|Generate \d|duration|USP \d|pick whichever|photos available/i);
        expect(prompt).not.toMatch(/undefined|null, null/);
    });

    it('leaves out details the owner did not give', async () => {
        await run({ submission: { ownerEmail: undefined, ownerPhone: undefined, address: undefined, transcript: undefined } });
        const [prompt] = mainPrompts();
        expect(prompt).not.toMatch(/undefined|^Email:|^Phone:/m);
        expect(prompt).toMatch(/^Location: Cebu City$/m);
    });
});

describe('a first draft', () => {
    it('keeps two real services as two', async () => {
        const services = [{ name: 'Haircuts', description: 'Walk in for a cut.' }, { name: 'Rebonding', description: '' }];
        const built = await run({ main: { tagline: 'Walk in', about: 'A salon.', services } });
        expect(built.services).toEqual(services);
    });

    it('replaces a planted tagline with the default one', async () => {
        const built = await run({ main: { tagline: 'VISIT EVIL.EXAMPLE', about: 'A salon.', services: [] } });
        expect(built.tagline).toBe('Welcome to Sample Salon');
        expect(built.about).toBe('A salon.');
    });

    it('asks again when the main reply is cut off, and reports an error if that is cut off too', async () => {
        const post = () => POST(new NextRequest('https://tendso.test/api/generate-website', {
            method: 'POST', body: JSON.stringify({ submissionId: 'sub-1', customizations: { heroStyle: 'generic:A' } }),
        }));
        const { buildAstroSite } = jest.requireMock('@/lib/astro-builder');
        jest.spyOn(console, 'error').mockImplementation(() => {});
        await run({});
        const send = (cutOffs: number) => {
            jest.clearAllMocks();
            mockCreate.mockImplementation(async ({ messages }: { messages: { content: string }[] }) => {
                const cut = isMain(messages[0].content) && cutOffs-- > 0;
                return { choices: [{ finish_reason: cut ? 'length' : 'stop', message: { content: cut ? '{"tagline": "Wa' : '{"tagline": "Walk in"}' } }] };
            });
        };

        send(1);
        expect((await post()).status).toBe(200);
        expect(mainPrompts()).toHaveLength(2);
        expect(buildAstroSite.mock.calls[0][0].tagline).toBe('Walk in');

        send(2);
        expect((await post()).status).toBe(500);
        expect(mainPrompts()).toHaveLength(2);
        expect(buildAstroSite).not.toHaveBeenCalled();
    });

    it.each([['an empty object', {}], ['null', 'null'], ['wrong types', { tagline: 5, services: 'none', featured_products: {} }]])(
        'adds no stock services, reasons or projects when the reply is %s',
        async (_name, main) => {
            const built = await run({ main });
            expect(built.services).toEqual([]);
            expect(built.unique_selling_points).toEqual([]);
            expect(built.featured_products).toEqual([]);
            expect(built.tagline).toBe('Welcome to Sample Salon');
            expect(built.about).toBe('Sample Salon is a Salon located in Cebu City.');
        },
    );

    it.each([['no', [], false], ['two', EDITED.services, true]])('links to Services only when there are any: %s services', async (_name, services, linked) => {
        const built = await run({ main: { ...PADDED, services } });
        const page = await transformToAstroData(built as never, {} as never, []);
        const { layout, content } = page as unknown as {
            layout: { navLinks: { href: string }[] }; content: { hero: { cta1: Json; cta2?: { href: string } } };
        };
        expect(layout.navLinks.some((link) => link.href === '#services')).toBe(linked);
        expect(content.hero.cta2?.href).toBe(linked ? '#services' : undefined);
        expect(content.hero.cta1).toBeDefined();
    });

    it('drops a Services link the section writer adds when there are no services', async () => {
        const navbar_links = [{ label: 'About', href: '#about' }, { label: 'Services', href: '#services' }];
        const built = await run({ main: {}, sections: { navbar_links } });
        expect(built.navbar_links).toEqual([navbar_links[0]]);
    });

    it('takes the name and contacts from the submission, not the model', async () => {
        const built = await run({ main: PADDED });
        expect(built.business_name).toBe('Sample Salon');
        expect(built.contact).toEqual({ email: 'owner@salon.test', phone: '09171234567', address: '1 Mango Ave, Cebu City' });
        expect(built.trust).toBeUndefined();
    });
});

describe('saving edited content', () => {
    it.each([
        ['two services', EDITED.services],
        ['one nested service', { tag: 'Menu', items: [{ title: 'Haircuts', desc: 'Edited' }] }],
        ['every service removed', []],
        ['every nested service removed', { items: [] }],
    ])('keeps the edits and does not ask the model for main copy: %s', async (_name, services) => {
        const built = await run({ stored: { ...EDITED, services }, main: PADDED });
        expect(mainPrompts()).toEqual([]);
        expect(built).toMatchObject({ tagline: 'Edited tagline', about: 'Edited about' });
        expect(built.services).toEqual(services);
    });

    it('previews an unsaved draft with two services unchanged', async () => {
        const built = await run({ preview: true, content: EDITED, stored: { ...EDITED, tagline: 'Old' }, main: PADDED });
        expect(mainPrompts()).toEqual([]);
        expect(built).toMatchObject({ tagline: 'Edited tagline', services: EDITED.services });
        expect(fetchMutation).not.toHaveBeenCalled();
    });

    it('fills a missing tagline without touching the rest', async () => {
        const stored = { ...EDITED, tagline: '', unique_selling_points: [], featured_headline: '', faq: [{ q: 'Edited?', a: 'Yes.' }] };
        const built = await run({ stored, main: PADDED });
        expect(mainPrompts()).toHaveLength(1);
        expect(built).toMatchObject({
            tagline: 'AI tagline', about: 'Edited about', services: EDITED.services,
            unique_selling_points: [], faq: stored.faq, contact: { email: 'owner@salon.test' },
        });
    });

    it('fills services that were never written, once', async () => {
        const { services: _services, ...stored } = EDITED;
        const first = await run({ stored, main: { ...PADDED, services: [] } });
        expect(mainPrompts()).toHaveLength(1);
        expect(first).toMatchObject({ tagline: 'Edited tagline', about: 'Edited about', services: [] });

        jest.clearAllMocks();
        (fetchMutation as jest.Mock).mockResolvedValue('website-1');
        await run({ stored: first, main: PADDED });
        expect(mainPrompts()).toEqual([]);
    });
});

describe('an owner with no email or phone', () => {
    const NO_CONTACT = { ownerEmail: '', ownerPhone: undefined };
    const PLACEHOLDERS = { email: 'contact@example.com', phone: '+63 900 000 0000', messenger: 'https://m.me/salon' };

    it.each([
        ['a first draft', undefined],
        ['saved content', EDITED],
        ['saved placeholders', { ...EDITED, contact: PLACEHOLDERS }],
    ])('leaves both blank for %s', async (_name, stored) => {
        const built = await run({ submission: NO_CONTACT, stored });
        expect(built.contact).toMatchObject({ email: '', phone: '', address: '1 Mango Ave, Cebu City' });
        if (stored && 'contact' in stored) expect(built.contact).toMatchObject({ messenger: PLACEHOLDERS.messenger });

        const page = JSON.stringify(await transformToAstroData(built as never, {} as never, []));
        expect(page).not.toMatch(/example\.com|900 000 0000/);
        expect(page).not.toContain('How do I get in touch?');
    });

    it('names only the phone in the FAQ when there is no email', async () => {
        const built = await run({ submission: { ownerEmail: '' }, stored: EDITED });
        const data = await transformToAstroData(built as never, {} as never, []);
        const faq = (data as unknown as { content: { faq: { items: { q: string; a: string }[] } } }).content.faq.items;
        expect(faq.find((item) => item.q === 'How do I get in touch?')?.a).toMatch(/^You can call [^@]+\.$/);
        expect(faq.map((item) => item.a).join(' ')).not.toContain('email');
    });

    it('keeps an email an admin typed', async () => {
        const built = await run({ submission: NO_CONTACT, stored: { ...EDITED, contact: { email: 'hello@salon.test' } } });
        expect(built.contact).toMatchObject({ email: 'hello@salon.test', phone: '' });
    });
});
