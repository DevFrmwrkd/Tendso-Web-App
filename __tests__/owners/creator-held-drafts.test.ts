import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convexTest } from 'convex-test';
import { fetchAction, fetchMutation, fetchQuery } from 'convex/nextjs';
import { NextRequest } from 'next/server';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generateWebsite } from '../../app/api/generate-website/route';
import { GET as previewRoute } from '../../app/api/preview/[id]/route';
import { POST as saveContent } from '../../app/api/save-content/route';
import { api, internal } from '../../convex/_generated/api';
import type { Doc, Id } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';

const session = vi.hoisted(() => ({ userId: 'agent' }));
vi.mock('convex/nextjs', () => ({ fetchQuery: vi.fn(), fetchMutation: vi.fn(), fetchAction: vi.fn() }));
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: session.userId, getToken: async () => 'test-session' }) }));

type Registered = { isQuery?: boolean; isPublic?: boolean; exportArgs?: () => string };
const convexDir = join(__dirname, '../../convex');
/** Every top-level module with a public query, so a new one is scanned without editing this file. */
const queryModules = readdirSync(convexDir)
    .filter(file => file.endsWith('.ts') && /= query\(/.test(readFileSync(join(convexDir, file), 'utf8')))
    .map(file => file.slice(0, -3));
const loaded: Record<string, Record<string, Registered>> = {};
const modules: Record<string, () => Promise<unknown>> = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './hyperagent.ts': () => import('../../convex/hyperagent'),
    './studioDraft.ts': () => import('../../convex/studioDraft'),
    './ownerEmails.ts': () => import('../../convex/ownerEmails'),
};
beforeAll(async () => {
    for (const name of queryModules) {
        loaded[name] = await import(`../../convex/${name}.ts`);
        modules[`./${name}.ts`] = async () => loaded[name];
    }
}, 90_000);

const NOW = Date.UTC(2026, 11, 28, 9);
const SECRET = 'SECRET HEADLINE', PAGE = '<html>SECRET PAGE</html>';
const copy = { heroHeadline: SECRET, aboutDescription: 'SECRET ABOUT', services: [{ name: 'Haircut', description: 'SECRET CUT' }] };

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.stubEnv('INTERNAL_API_SECRET', 'server-only');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(PAGE)));
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
    session.userId = 'agent';
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

/** A creator-app capture that Studio has answered. `build` also finishes the automatic draft. */
async function capture({ build = true, creatorOwnsShop = false } = {}) {
    const t = convexTest(schema, modules);
    const agent = t.withIdentity({ subject: 'agent', email: 'agent@example.test', emailVerified: true });
    const admin = t.withIdentity({ subject: 'admin', email: 'admin@example.test' });
    const { creatorId, submissionId, photo, html } = await t.run(async ctx => {
        await ctx.db.insert('creators', { clerkId: 'admin', email: 'admin@example.test', role: 'admin', status: 'active' });
        const creatorId = await ctx.db.insert('creators', { clerkId: 'agent', email: 'agent@example.test', role: 'creator', status: 'active', certifiedAt: 1 });
        const ownerEmail = creatorOwnsShop ? 'agent@example.test' : 'owner@example.test';
        const businessOwnerId = await ctx.db.insert('businessOwners', { clerkId: creatorOwnsShop ? 'agent' : 'owner', email: ownerEmail, createdAt: NOW });
        const submissionId = await ctx.db.insert('submissions', {
            creatorId, businessName: 'Corner Barber', businessType: 'Barber/Salon', ownerName: 'Sam', ownerEmail, ownerPhone: '09171234567',
            address: '1 Main Street', city: 'Marikina', status: 'submitted', amount: 4999, publishPolicy: 'pay_then_publish',
            photos: ['images/1.jpg', 'images/2.jpg', 'images/3.jpg'], audioStorageId: 'audio/interview.mp3', transcript: 'We cut hair.',
            studioDraft: { status: 'waiting', attempt: 0 }, studioRound: { number: 1, baseAttempt: 0, startedAt: NOW, sentAt: NOW },
        });
        await ctx.db.insert('websiteOwnerships', { businessOwnerId, submissionId, role: 'owner', claimedAt: NOW });
        return {
            creatorId, submissionId,
            photo: await ctx.storage.store(new Blob(['photo'], { type: 'image/jpeg' })),
            html: await ctx.storage.store(new Blob([PAGE], { type: 'text/html' })),
        };
    });
    await t.mutation(internal.hyperagent.saveStudioContent, { submissionId, content: copy,
        enhancedImages: { enhanced_hero: { storageId: photo, url: 'https://storage.test/SECRET.jpg', sourceUrl: 'https://studio.test/SECRET.jpg' } } });
    expect(await t.mutation(internal.studioDraft.begin, { submissionId, attempt: 1 })).toBe(true);
    if (build) {
        expect(await t.mutation(internal.studioDraft.finish, {
            submissionId, attempt: 1, htmlStorageId: html, templateName: 'barbershop:BP', extractedContent: { hero: { headline: SECRET } },
            websiteContent: { businessName: 'Corner Barber', tagline: SECRET, aboutText: 'SECRET ABOUT' },
        })).toBe(true);
        // Older rows carry this too; getDirectBySubmissionId finds them by it.
        await t.run(async ctx => ctx.db.patch((await ctx.db.query('websiteContent').first())!._id, { submissionId }));
    } else {
        await t.mutation(internal.studioDraft.fail, { submissionId, attempt: 1, retry: false });
    }

    const website = async () => (await t.run(ctx => ctx.db.query('generatedWebsites').first())) as Doc<'generatedWebsites'>;
    const websiteId = (await website())._id;
    const patch = (fields: Partial<Doc<'submissions'>>) => t.run(ctx => ctx.db.patch(submissionId, fields));
    type Caller = Pick<typeof t, 'query'>;
    /** The five website reads, by name. */
    const reads = async (caller: Caller, internalSecret?: string) => ({
        site: await caller.query(api.generatedWebsites.getBySubmissionId, { submissionId, internalSecret }),
        content: await caller.query(api.websiteContent.getBySubmissionId, { submissionId, internalSecret }),
        contentByWebsite: await caller.query(api.websiteContent.getByWebsiteId, { websiteId, internalSecret }),
        contentDirect: await caller.query(api.websiteContent.getDirectBySubmissionId, { submissionId, internalSecret }),
        ...(internalSecret ? {} : { enhanced: await caller.query(api.airtable.getEnhancedContent, { submissionId }) }),
    });
    /** Which public queries hand this caller the draft's page, photos or copy, or an ID that opens them. */
    const leaks = async (caller: Caller) => {
        const links = await t.run(async ctx => [await ctx.storage.getUrl(html), await ctx.storage.getUrl(photo)]);
        const known: Record<string, unknown> = { submissionId, id: submissionId, targetId: submissionId, websiteId, creatorId, status: 'submitted', limit: 20 };
        const strings = new Map<string, string>();
        const answered: string[] = [], found = new Set<string>();
        for (const name of queryModules.filter(name => name !== 'files')) for (const [fn, def] of Object.entries(loaded[name])) {
            if (!def?.isQuery || !def.isPublic || !def.exportArgs) continue;
            const wanted = Object.keys((JSON.parse(def.exportArgs()) as { value?: object }).value ?? {});
            const args = Object.fromEntries(wanted.filter(key => key in known).map(key => [key, known[key]]));
            const reference = (api as unknown as Record<string, Record<string, typeof api.submissions.getById>>)[name][fn];
            let result: unknown;
            try { result = await caller.query(reference, args as { id: Id<'submissions'> }); } catch { continue; }
            if (result) answered.push(`${name}.${fn}`);
            JSON.stringify(result ?? null, (_key, value) => {
                if (typeof value === 'string') {
                    strings.set(value, `${name}.${fn}`);
                    if (/SECRET/.test(value) || value.includes(html) || value.includes(photo) || links.includes(value)) found.add(`${name}.${fn}`);
                }
                return value;
            });
        }
        const urls = await caller.query(api.files.getMultipleUrls, { storageIds: [...strings.keys()] });
        [...strings.values()].forEach((source, index) => { if (links.includes(urls[index])) found.add(source); });
        return { answered, found: [...found].sort() };
    };

    // The real web routes, talking to this store as whoever is signed in.
    const signedIn = () => t.withIdentity({ subject: session.userId, email: `${session.userId}@example.test` });
    vi.mocked(fetchQuery).mockImplementation((...[query, args]: Parameters<typeof fetchQuery>) => signedIn().query(query, args ?? {}));
    vi.mocked(fetchMutation).mockImplementation((...[mutation, args]: Parameters<typeof fetchMutation>) => signedIn().mutation(mutation, args ?? {}));
    vi.mocked(fetchAction).mockImplementation((...[action, args]: Parameters<typeof fetchAction>) => signedIn().action(action, args ?? {}));
    const openPreview = async (userId: string) => {
        session.userId = userId;
        return previewRoute(new NextRequest(`https://tendso.example/api/preview/${submissionId}`), { params: Promise.resolve({ id: submissionId }) });
    };

    const expectHiddenFromCreator = async () => {
        for (const [name, value] of Object.entries(await reads(agent))) expect(value, name).toBeNull();
        const { answered, found } = await leaks(agent);
        expect(found).toEqual([]);
        // The scan did reach the creator's own rows.
        expect(answered).toEqual(expect.arrayContaining(['submissions.getById', 'submissions.getByCreatorId']));
    };
    const expectOpenToCreator = async () => {
        for (const [name, value] of Object.entries(await reads(agent))) expect(value, name).not.toBeNull();
        expect((await leaks(agent)).found).toEqual(expect.arrayContaining(['airtable.getEnhancedContent', 'generatedWebsites.getBySubmissionId']));
    };
    return { t, agent, admin, creatorId, submissionId, html, website, patch, reads, openPreview, expectHiddenFromCreator, expectOpenToCreator };
}
type Capture = Awaited<ReturnType<typeof capture>>;

const send = async ({ admin, submissionId }: Capture) =>
    expect(await admin.mutation(api.studioDraft.claimPreviewSend, { submissionId })).toMatchObject({ send: true });

describe('a held draft is hidden from the creator who captured the shop', { timeout: 30_000 }, () => {
    it.each<[string, Parameters<typeof capture>[0], (c: Capture) => Promise<unknown>]>([
        ['the draft is ready', {}, async () => {}],
        ['the build failed and only Studio copy and photos exist', { build: false }, async () => {}],
        ['an admin edited it', {}, async c => c.admin.mutation(api.generatedWebsites.upsert, {
            submissionId: c.submissionId, templateName: 'barbershop:BP', extractedContent: { hero: { headline: SECRET } }, htmlStorageId: c.html, status: 'draft',
        })],
        ['the capture was rejected', {}, async c => c.admin.mutation(api.admin.rejectSubmission, { submissionId: c.submissionId, adminId: 'admin', reason: 'Retake.' })],
        ['the creator is also the linked owner', { creatorOwnsShop: true }, async () => {}],
    ])('while %s', async (_state, options, act) => {
        const c = await capture(options);
        await act(c);
        await c.expectHiddenFromCreator();
        expect((await c.openPreview('agent')).status).toBe(404);
    });

    it('still opens for an admin and for server calls with the secret, and not for a wrong secret', async () => {
        const c = await capture();
        for (const [name, value] of Object.entries(await c.reads(c.admin))) expect(value, name).not.toBeNull();
        for (const [name, value] of Object.entries(await c.reads(c.t, 'server-only'))) expect(value, name).not.toBeNull();
        for (const [name, value] of Object.entries(await c.reads(c.agent, 'wrong'))) expect(value, name).toBeNull();
        const page = await c.openPreview('admin');
        expect(page.status).toBe(200);
        expect(await page.text()).toBe(PAGE);
    });

    it.each<[string, Parameters<typeof capture>[0], (c: Capture) => Promise<unknown>]>([
        ['the admin sends the preview', {}, send],
        ['the admin sends it to a creator who is also the owner', { creatorOwnsShop: true }, send],
        ['the site is published', {}, async c => {
            const { _id } = await c.website();
            await c.t.run(ctx => ctx.db.patch(_id, { status: 'published', publishedUrl: 'https://corner.example' }));
        }],
    ])('opens again once %s', async (_event, options, act) => {
        const c = await capture(options);
        await c.expectHiddenFromCreator();
        await act(c);
        await c.expectOpenToCreator();
        expect((await c.openPreview('agent')).status).toBe(200);
    });

    it('leaves a capture without a hold open to its creator', async () => {
        const c = await capture();
        await c.patch({ previewHeldAt: undefined, studioDraft: undefined, studioRound: undefined });
        await c.expectOpenToCreator();
    });

    it('keeps the creator’s own capture readable, and editable after a rejection', async () => {
        const c = await capture();
        const mine = { businessName: 'Corner Barber', transcript: 'We cut hair.', audioStorageId: 'audio/interview.mp3', photos: ['images/1.jpg', 'images/2.jpg', 'images/3.jpg'] };
        expect(await c.agent.query(api.submissions.getById, { id: c.submissionId })).toMatchObject({ ...mine, status: 'submitted' });
        expect(await c.agent.query(api.submissions.getByCreatorId, { creatorId: c.creatorId })).toMatchObject([mine]);
        await c.admin.mutation(api.admin.rejectSubmission, { submissionId: c.submissionId, adminId: 'admin', reason: 'Fix the address.' });
        await c.agent.mutation(api.submissions.update, { id: c.submissionId, address: '2 Main Street' });
        await c.agent.mutation(api.submissions.submit, { id: c.submissionId });
        expect(await c.agent.query(api.submissions.getById, { id: c.submissionId })).toMatchObject({ ...mine, address: '2 Main Street', status: 'submitted' });
        await c.t.run(async ctx => { expect(await ctx.db.query('generatedWebsites').first()).not.toHaveProperty('htmlStorageId'); });
    });

    it.each([['save-content', saveContent], ['generate-website', generateWebsite]])('refuses the creator on /api/%s and changes nothing', async (path, route) => {
        const c = await capture();
        const before = await c.website();
        const response = await route(new NextRequest(`https://tendso.example/api/${path}`, {
            method: 'POST', body: JSON.stringify({ submissionId: c.submissionId, content: { hero: {} }, preview: true }),
        }));
        expect(response.status).toBe(403);
        expect(JSON.stringify(await response.json())).not.toContain('SECRET');
        expect(await c.website()).toEqual(before);
    });
});
