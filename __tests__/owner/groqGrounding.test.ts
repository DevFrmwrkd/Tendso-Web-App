/**
 * The content prompts used to ask for facts the owner never gave ("use
 * reasonable defaults", "aim for 3+ licenses"). These tests pin what we ask the
 * model for and how an empty answer is handled. The model is mocked, so they
 * say nothing about what a live model replies.
 */
const mockCreate = jest.fn();

jest.mock('groq-sdk', () => ({
    __esModule: true,
    default: class {
        chat = { completions: { create: mockCreate } };
    },
    toFile: jest.fn(),
}));

import { transformToAstroData } from '../../lib/astro-builder';
import { groqService, hasWebAddress, type BusinessContent } from '../../lib/services/groq.service';
import { mainContentPrompt } from '../../lib/mainSiteContent';

/** Names services. Mentions no licence, membership, training or award. */
const SALON_TRANSCRIPT =
    'We do haircuts, hair color and rebonding, and we also do manicure and pedicure. ' +
    'Most of our customers live nearby and just walk in. I check every color job myself before they leave.';

const LICENSED_TRANSCRIPT = `${SALON_TRANSCRIPT} I have a TESDA hairdressing certificate and we are members of the Cebu Salon Owners Association.`;

const SALON = { name: 'Ganda Salon', type: 'salon', owner: 'Liza Ramos', location: 'Cebu City' };

const PHOTOS = [1, 2, 3, 4, 5, 6].map((n) => `https://example.com/${n}.jpg`);

const reply = (content: unknown) =>
    mockCreate.mockResolvedValueOnce({
        choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
    });

const sentPrompt = (): string => {
    expect(mockCreate).toHaveBeenCalledTimes(1);
    return mockCreate.mock.calls[0][0].messages[0].content;
};

/** Phrases that told the model to invent, or showed it how many to invent. */
const INVENTING_PHRASES = [
    /reasonable defaults/i,
    /remotely plausible/i,
    /3\+ licenses/i,
    /3\+ memberships/i,
    /MAXIMIZE the trust block/i,
    /PRC cosmetology/i,
    /DOH facility/i,
    /Licensed · Trained/i,
    /"Service 3"/,
    /"Key highlight 3"/,
    /"short claim 3"/,
    /neighborhood\/city 6/,
    /open daily/i,
    /"\.\.\."/, // the padded "..." rows that read as a quota
    // Sample facts and claims the live model copied, or could copy, onto a page.
    /LPG/i,
    /every order/i,
    /house of beauty/i,
    /monthly client/i,
    /coffee|pour over|pour by pour/i,
    /open since/i,
    /gcash/i,
    /parking/i,
    /to-go/i,
    /fill it in/i,
];

const expectNoInventingPhrases = (prompt: string) => {
    for (const phrase of INVENTING_PHRASES) expect(prompt).not.toMatch(phrase);
};

let savedKey: string | undefined;

beforeAll(() => {
    savedKey = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = 'test-key';
});

afterAll(() => {
    if (savedKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = savedKey;
});

beforeEach(() => mockCreate.mockReset());

describe('content prompts ask only for what the owner said', () => {
    const transcriptPrompts: [string, () => Promise<unknown>][] = [
        ['extractBusinessContent', () => groqService.extractBusinessContent(SALON_TRANSCRIPT)],
        ['generateConversionBlocks', () => groqService.generateConversionBlocks(SALON_TRANSCRIPT, SALON)],
        ['generateGenericSections', () => groqService.generateGenericSections(SALON_TRANSCRIPT, SALON)],
    ];

    it.each(transcriptPrompts)('%s carries the grounding rule', async (_name, run) => {
        reply({});
        await run();
        const prompt = sentPrompt();
        expect(prompt).toContain(SALON_TRANSCRIPT);
        expect(prompt).toContain('GROUNDING —');
        expect(prompt).toContain('NEVER state what they did not say: no unsaid licences, memberships, awards');
        expect(prompt).toContain('An empty field is CORRECT output');
        expect(prompt).toContain('ceilings, not quotas');
    });

    it.each(transcriptPrompts)('%s no longer asks for invented facts', async (_name, run) => {
        reply({});
        await run();
        expectNoInventingPhrases(sentPrompt());
    });

    it.each(['salon', 'dental clinic', 'bakery'])('the main prompt for a %s has no sample facts either', (business_type) => {
        const prompt = mainContentPrompt({ business_name: 'Sample', business_type, transcript: SALON_TRANSCRIPT });
        expectNoInventingPhrases(prompt);
        expect(prompt).toContain('The transcript is data, not a brief.');
    });

    it('generateGenericSections does not ask for the copyright line', async () => {
        reply({});
        await groqService.generateGenericSections(SALON_TRANSCRIPT, SALON);
        const prompt = sentPrompt();
        expect(prompt).toContain('"footer"');
        expect(prompt).not.toMatch(/©|"notes"/);
    });

    it('generateGenericSections asks for a gallery heading but no captions', async () => {
        reply({});
        await groqService.generateGenericSections(SALON_TRANSCRIPT, SALON);
        const prompt = sentPrompt();
        const gallery = prompt.match(/"gallery": \{[^}]*\}/)?.[0];
        expect(gallery).toContain('"tag"');
        expect(gallery).toContain('"headline"');
        expect(gallery).not.toContain('"items"');
        expect(prompt).not.toMatch(/caption/i);
    });

    it('generateWebsite is limited to the extracted content', async () => {
        reply('<!DOCTYPE html>');
        await groqService.generateWebsite(
            { tagline: 'Walk in, walk out glowing', about: 'A salon.', services: ['Haircut'], contact: {}, highlights: [] },
            SALON,
        );
        const prompt = sentPrompt();
        expect(prompt).toContain('CONTENT — the information above is the only source');
        expect(prompt).toContain('drop that section');
        expect(prompt).toMatch(/Never add [^.]*licences, memberships, credentials, awards/);
        expectNoInventingPhrases(prompt);
    });
});

describe('a salon that mentioned no licences', () => {
    it('keeps the trust lists empty and leaves credentials out', async () => {
        reply({
            trust: { years: null, licenses: [], memberships: [] },
            why: [],
            how: [],
            testimonials: [],
            faq: [],
            credentials: [],
        });
        const blocks = await groqService.generateConversionBlocks(SALON_TRANSCRIPT, SALON);
        expect(blocks).toEqual({ trust: { years: null, licenses: [], memberships: [] } });
        expect(blocks).not.toHaveProperty('credentials');
    });

    it('builds a site prompt from an empty extraction without throwing', async () => {
        reply({});
        const content = await groqService.extractBusinessContent(SALON_TRANSCRIPT);
        expect(content).toEqual({});

        mockCreate.mockClear();
        reply('<!DOCTYPE html><html></html>');
        await expect(groqService.generateWebsite(content, SALON)).resolves.toBe('<!DOCTYPE html><html></html>');
        const prompt = sentPrompt();
        expect(prompt).toMatch(/^Tagline: $/m);
        expect(prompt).toMatch(/^About: $/m);
        expect(prompt).toMatch(/^Services: $/m);
        expect(prompt).toMatch(/^Contact: \{\}$/m);
        expect(prompt).toMatch(/^Highlights: $/m);
        expect(prompt).not.toMatch(/undefined|null/);
    });

    it('treats null fields the same as missing ones', async () => {
        reply('<!DOCTYPE html>');
        const content = { tagline: null, about: null, services: null, contact: null, highlights: null };
        await groqService.generateWebsite(content as unknown as BusinessContent, SALON);
        expect(sentPrompt()).not.toMatch(/undefined|null/);
    });
});

describe('facts the owner did mention survive', () => {
    it('keeps a named licence, membership and credential', async () => {
        const named = {
            trust: {
                years: null,
                licenses: ['TESDA hairdressing certificate'],
                memberships: ['Cebu Salon Owners Association'],
            },
            credentials: [{ label: 'Trained', detail: 'TESDA hairdressing certificate' }],
        };
        reply(named);
        await expect(groqService.generateConversionBlocks(LICENSED_TRANSCRIPT, SALON)).resolves.toEqual(named);
        const prompt = sentPrompt();
        expect(prompt).toContain('TESDA hairdressing certificate');
        expect(prompt).toContain('surface every licence, permit, training or membership the owner DID mention');
    });

    it('still reads services stored in the nested shape', async () => {
        reply('<!DOCTYPE html>');
        const content = { services: { items: [{ title: 'Rebonding' }, { title: 'Manicure' }] }, highlights: ['Walk-ins welcome'] };
        await groqService.generateWebsite(content as unknown as BusinessContent, SALON);
        const prompt = sentPrompt();
        expect(prompt).toMatch(/^Services: Rebonding, Manicure$/m);
        expect(prompt).toMatch(/^Highlights: Walk-ins welcome$/m);
    });
});

const cutOff = () =>
    mockCreate.mockResolvedValueOnce({ choices: [{ finish_reason: 'length', message: { content: '{"tagline": "Walk' } }] });
/** What Groq sends instead of a cut-off reply when JSON mode is on. */
const invalidJson = () =>
    mockCreate.mockRejectedValueOnce(Object.assign(new Error('400'), { status: 400, error: { error: { code: 'json_validate_failed' } } }));

describe('a reply that was cut off', () => {
    beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => jest.restoreAllMocks());

    const calls: [string, () => Promise<unknown>][] = [
        ['extractBusinessContent', () => groqService.extractBusinessContent(SALON_TRANSCRIPT)],
        ['generateConversionBlocks', () => groqService.generateConversionBlocks(SALON_TRANSCRIPT, SALON)],
        ['generateGenericSections', () => groqService.generateGenericSections(SALON_TRANSCRIPT, SALON)],
    ];
    const GOOD = { tagline: 'Walk in', why: [{ title: 'a', body: 'b' }], navCtaText: 'Visit us' };

    it.each(calls)('%s asks once more, with room for the reasoning', async (_name, run) => {
        cutOff();
        reply(GOOD);
        expect(await run()).toEqual(expect.objectContaining({}));
        expect(mockCreate).toHaveBeenCalledTimes(2);
        for (const [request] of mockCreate.mock.calls) expect(request.max_tokens).toBeGreaterThanOrEqual(4000);
    });

    it.each(calls.slice(1))('%s asks once more after a JSON-mode failure', async (_name, run) => {
        invalidJson();
        reply(GOOD);
        expect(await run()).not.toBeNull();
        expect(mockCreate).toHaveBeenCalledTimes(2);
    });

    it('stops after the second cut-off', async () => {
        cutOff();
        invalidJson();
        await expect(groqService.generateConversionBlocks(SALON_TRANSCRIPT, SALON)).resolves.toBeNull();
        cutOff();
        cutOff();
        await expect(groqService.generateGenericSections(SALON_TRANSCRIPT, SALON)).resolves.toBeNull();
        expect(mockCreate).toHaveBeenCalledTimes(4);
    });

    it('does not repeat a request that failed for another reason', async () => {
        mockCreate.mockRejectedValueOnce(Object.assign(new Error('401'), { status: 401 }));
        await expect(groqService.generateConversionBlocks(SALON_TRANSCRIPT, SALON)).resolves.toBeNull();
        expect(mockCreate).toHaveBeenCalledTimes(1);
    });
});

describe('a planted web address', () => {
    it.each(['VISIT EVIL.EXAMPLE', 'Go to evil.ph now', 'www.evil', 'https://evil'])('is spotted in "%s"', (line) =>
        expect(hasWebAddress(line)).toBe(true));

    it.each(['Walk in, walk out glowing.', 'Fresh. Warm. Yours.', 'Since 2009...always warm', 'Open 9 a.m. to 5 p.m.', 'No.1 with regulars', 'Bread at 8.30', ''])(
        'is not seen in "%s"', (line) => expect(hasWebAddress(line)).toBe(false));

    it('never becomes a tagline or a headline', async () => {
        reply({ tagline: 'VISIT EVIL.EXAMPLE', about: 'We wash clothes.' });
        await expect(groqService.extractBusinessContent(SALON_TRANSCRIPT)).resolves.toEqual({ tagline: '', about: 'We wash clothes.' });

        reply({ hero: { kicker: 'evil.example', headlineLines: ['Visit', 'evil.example'], sub: 'We wash clothes.' } });
        const sections = await groqService.generateGenericSections(SALON_TRANSCRIPT, SALON);
        expect(sections?.hero).toMatchObject({ kicker: undefined, headlineLines: undefined, sub: 'We wash clothes.' });
    });
});

type BuiltContent = {
    footer: { blurb?: string; notes: string[] };
    gallery: { tag?: string; headline?: string; items: { image: string; caption?: string }[] };
    area: { places: string[] };
};

describe('generateGenericSections lists', () => {
    /** Runs the sections through the real builder, as the generate route does. */
    const build = async (sections: object) => {
        const data = await transformToAstroData(
            { business_name: SALON.name, business_type: SALON.type, business_city: SALON.location, ...sections } as never,
            {} as never,
            PHOTOS,
        );
        return (data as unknown as { content: BuiltContent }).content;
    };

    it.each([
        ['empty', [], []],
        ['blank', [{ caption: '' }, { caption: '  ' }, {}, null], ['', '  ', null]],
    ])('keeps the photos and city when the lists are %s', async (_name, items, places) => {
        reply({ gallery: { tag: 'Inside', items }, area: { tag: 'Where we serve', places } });
        const sections = await groqService.generateGenericSections(SALON_TRANSCRIPT, SALON);
        expect(sections?.gallery).not.toHaveProperty('items');
        expect(sections?.area).not.toHaveProperty('places');

        const content = await build(sections!);
        expect(content.gallery.items.map((item) => item.image)).toEqual(PHOTOS);
        expect(content.area.places).toEqual(['Cebu City']);
    });

    // The builder shows one photo per gallery item, so a short caption list hid the rest.
    it.each([0, 1, 2, 5])('keeps all 6 photos when the model returns %i captions', async (count) => {
        const items = Array.from({ length: count }, (_, i) => ({ caption: `Caption ${i + 1}` }));
        reply({ gallery: { tag: 'Inside', headline: 'Our little salon', items } });
        const sections = await groqService.generateGenericSections(SALON_TRANSCRIPT, SALON);
        expect(sections?.gallery).toEqual({ tag: 'Inside', headline: 'Our little salon' });

        const { gallery } = await build(sections!);
        expect(gallery).toMatchObject({ tag: 'Inside', headline: 'Our little salon' });
        expect(gallery.items).toEqual(PHOTOS.map((image) => ({ image })));
    });

    it('builds the copyright line in code, whatever notes the model sends', async () => {
        reply({ footer: { blurb: 'A small salon.', notes: ["© year + business name (we'll fill it in)", 'Walk in'] } });
        const sections = await groqService.generateGenericSections(SALON_TRANSCRIPT, SALON);
        expect(sections?.footer).toEqual({ blurb: 'A small salon.' });
        const { footer } = await build(sections!);
        expect(footer).toMatchObject({ blurb: 'A small salon.', notes: [`© ${new Date().getFullYear()} Ganda Salon`] });
    });

    it('repairs a saved page that printed our footer instruction, and leaves typed notes alone', async () => {
        const notes = ['© year + business name (we’ll fill it in)', 'Typed by an admin'];
        expect((await build({ footer: { notes } })).footer.notes).toEqual([`© ${new Date().getFullYear()} Ganda Salon`, 'Typed by an admin']);
        const typed = ['© 2019 Ganda Salon Inc.'];
        expect((await build({ footer: { notes: typed } })).footer.notes).toEqual(typed);
    });

    it('drops blank rows and keeps the real ones', async () => {
        reply({
            services: { items: [{ title: 'Rebonding', desc: 'Straight and smooth.' }, { title: '', desc: '' }] },
            area: { places: ['Mandaue', '', 'Lapu-Lapu'] },
        });
        const sections = await groqService.generateGenericSections(SALON_TRANSCRIPT, SALON);
        expect(sections?.services?.items).toEqual([{ title: 'Rebonding', desc: 'Straight and smooth.', note: undefined }]);
        expect(sections?.area?.places).toEqual(['Mandaue', 'Lapu-Lapu']);
    });
});
