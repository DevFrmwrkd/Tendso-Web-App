import { readFile, writeFile } from 'node:fs/promises';
import { load } from 'cheerio';
import { convexTest } from 'convex-test';
import { fetchQuery } from 'convex/nextjs';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as buildDraft } from '../../app/api/internal/ai-pipeline-build/route';
import { api, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import { studioDraftProblem } from '../../app/admin/submissions/[id]/_components/review';
import { INTAKE_QUESTIONS } from '../../lib/narrativeFromQa';

vi.mock('convex/nextjs', () => ({ fetchQuery: vi.fn() }));

vi.mock('@/lib/astro-builder', async importOriginal => {
    // The normal suite can run without installing the separate Astro project.
    if (process.env.TENDSO_REAL_ASTRO_SMOKE === '1') return importOriginal();
    return { buildAstroSite: async (content: { hero: { headline: string } }) => `<html><h1>${content.hero.headline}</h1></html>` };
});

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './analytics.ts': () => import('../../convex/analytics'),
    './files.ts': () => import('../../convex/files'),
    './generatedWebsites.ts': () => import('../../convex/generatedWebsites'),
    './http.ts': () => import('../../convex/http'),
    './hyperagent.ts': () => import('../../convex/hyperagent'),
    './ownerApp.ts': () => import('../../convex/ownerApp'),
    './ownerEmails.ts': () => import('../../convex/ownerEmails'),
    './ownerInbox.ts': () => import('../../convex/ownerInbox'),
    './ownerIntake.ts': () => import('../../convex/ownerIntake'),
    './studioDraft.ts': () => import('../../convex/studioDraft'),
    './submissions.ts': () => import('../../convex/submissions'),
    './websiteContent.ts': () => import('../../convex/websiteContent'),
};

const studioCopy = {
    heroHeadline: 'Fresh cuts in Marikina',
    heroSubHeadline: 'Walk in for a haircut and beard trim.',
    aboutDescription: 'A neighborhood barbershop on Main Street.',
    servicesDescription: 'Haircuts and beard trims for walk-in customers.',
    contactCta: 'Drop by our barbershop',
    services: [{ name: 'Haircut', description: 'A clean, classic cut.' }],
};
const builtWebsite = {
    templateName: 'barbershop:BP',
    extractedContent: { hero: { headline: studioCopy.heroHeadline }, about: { lead: studioCopy.aboutDescription } },
    websiteContent: { businessName: 'Corner Barbershop', tagline: studioCopy.heroHeadline, aboutText: studioCopy.aboutDescription },
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

async function setup() {
    const t = convexTest(schema, modules);
    const submissionId = await t.run(async ctx => {
        const creatorId = await ctx.db.insert('creators', {
            clerkId: 'admin', email: 'admin@example.test', role: 'admin', status: 'active',
        });
        const businessOwnerId = await ctx.db.insert('businessOwners', {
            clerkId: 'owner', email: 'owner@example.test', name: 'Sam', createdAt: Date.now(),
        });
        const id = await ctx.db.insert('submissions', {
            creatorId,
            businessName: 'Corner Barbershop',
            businessType: 'Barber/Salon',
            ownerName: 'Sam',
            ownerEmail: 'owner@example.test',
            ownerPhone: '09171234567',
            address: '1 Main Street',
            city: 'Marikina',
            status: 'submitted',
            contentSource: 'owner_intake',
            publishPolicy: 'pay_then_publish',
            airtableSyncStatus: 'pushed',
            studioDraft: { status: 'waiting', attempt: 0 },
        });
        await ctx.db.insert('websiteOwnerships', { businessOwnerId, submissionId: id, role: 'owner', claimedAt: Date.now() });
        return id;
    });
    const owner = t.withIdentity({ subject: 'owner', email: 'owner@example.test', emailVerified: true });
    const admin = t.withIdentity({ subject: 'admin', email: 'admin@example.test' });
    const buildAttempt = { submissionId, attempt: 1 };
    const callback = (enhancedImages: Record<string, unknown> = {}) => t.mutation(internal.hyperagent.saveStudioContent, {
        submissionId, content: studioCopy, enhancedImages,
    });
    const begin = () => t.mutation(internal.studioDraft.begin, buildAttempt);
    const storeHtml = (html: string) => t.run(ctx => ctx.storage.store(new Blob([html], { type: 'text/html' })));
    const readWebsite = () => t.run(ctx => ctx.db.query('generatedWebsites')
        .withIndex('by_submissionId', q => q.eq('submissionId', submissionId)).unique());
    const readSubmission = () => t.run(ctx => ctx.db.get(submissionId));
    const scheduled = () => t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
    return { t, owner, admin, submissionId, buildAttempt, callback, begin, storeHtml, readWebsite, readSubmission, scheduled };
}

describe('the first Studio draft from owner web intake', { timeout: 15_000 }, () => {
    it.each([200, 401])('runs intake through the private draft when Studio photo download returns HTTP %s', { timeout: 180_000 }, async (photoStatus) => {
        const t = convexTest(schema, modules);
        const creatorId = await t.run(async ctx => {
            await ctx.db.insert('businessOwners', {
                clerkId: 'kanto-owner', email: 'kanto-owner@example.test', name: 'Sam', createdAt: Date.now(),
            });
            return ctx.db.insert('creators', {
                clerkId: 'house', email: 'house@example.test', role: 'admin', status: 'active',
            });
        });
        const owner = t.withIdentity({ subject: 'kanto-owner', email: 'kanto-owner@example.test', emailVerified: true });
        const appOrigin = 'https://tendso.test';
        const uploadsOrigin = 'https://synthetic-uploads.test';
        const studioWebhook = 'https://studio.test/run';
        const photoUrl = 'https://studio.test/photo.webp';
        const webhookToken = 'local-studio-webhook-token';
        const callbackSecret = 'local-studio-callback-secret';
        const builderSecret = 'local-astro-builder-secret';
        const photo = new Uint8Array(await readFile('public/capture-previews/photos/barber-sample-v1.webp'));
        vi.stubEnv('AI_PIPELINE_ENABLED', '0');
        vi.stubEnv('RESEND_API_KEY', '');
        vi.stubEnv('SELF_SERVE_CREATOR_ID', creatorId);
        vi.stubEnv('OWNER_INTAKE_DAILY_LIMIT', '20');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', appOrigin);
        vi.stubEnv('R2_PUBLIC_URL', uploadsOrigin);
        vi.stubEnv('HYPERAGENT_WEBHOOK_URL', studioWebhook);
        vi.stubEnv('HYPERAGENT_WEBHOOK_TOKEN', webhookToken);
        vi.stubEnv('TENDSO_CALLBACK_SECRET', callbackSecret);
        vi.stubEnv('INTERNAL_API_SECRET', builderSecret);

        // Bridge Next's Convex queries to the same isolated store as the intake and callback.
        vi.mocked(fetchQuery).mockImplementation((...[query, args]: Parameters<typeof fetchQuery>) => t.query(query, args ?? {}));
        const buildStatuses: number[] = [];
        const send = vi.fn<typeof fetch>(async (input, init) => {
            const url = input instanceof Request ? input.url : String(input);
            switch (url) {
                case studioWebhook:
                case `${appOrigin}/api/internal/send-intake-received-email`:
                    return Response.json({ ok: true });
                case photoUrl:
                    return photoStatus === 200
                        ? new Response(photo, { headers: { 'Content-Type': 'image/webp' } })
                        : new Response(null, { status: photoStatus });
                case `${appOrigin}/api/internal/ai-pipeline-build`: {
                    const response = await buildDraft(new NextRequest(new Request(url, init)));
                    buildStatuses.push(response.status);
                    return response;
                }
                default:
                    throw new Error(`Unexpected fetch in the synthetic draft test: ${url}`);
            }
        });
        vi.stubGlobal('fetch', send);

        const runImmediateJobs = async () => {
            // The Studio build watchdog stays in the future while Astro is running.
            await vi.advanceTimersByTimeAsync(1);
            await t.finishInProgressScheduledFunctions();
        };

        const submissionId = await t.mutation(api.ownerIntake.submitOwnerIntake, {
            requestId: 'a35001de-aef6-4acb-83ff-ab036581b867',
            businessName: 'Kanto Cuts',
            businessType: 'Barber/Salon',
            ownerName: 'Sam',
            ownerEmail: 'kanto-owner@example.test',
            ownerPhone: '09171234567',
            address: '1 Main Street',
            city: 'Marikina',
            coordinates: { lat: 14.6507, lng: 121.1029 },
            hasProducts: false,
            qa: INTAKE_QUESTIONS.map(({ q }) => ({ q, a: 'We serve our neighbors in Marikina with walk-in haircuts and beard trims. Our regulars appreciate clear prices and friendly service.' })),
            photos: ['', `${uploadsOrigin}/one.webp`, `${uploadsOrigin}/two.webp`, `${uploadsOrigin}/three.webp`],
        });
        expect(await owner.query(api.ownerApp.getBuild, { submissionId })).toMatchObject({ phase: 'building', previewReadyAt: null });
        await runImmediateJobs();

        const studioCalls = send.mock.calls.filter(([input]) => input === studioWebhook);
        expect(studioCalls).toHaveLength(1);
        const studioRequest = studioCalls[0][1];
        expect(new Headers(studioRequest?.headers).get('X-Hyperagent-Webhook-Secret')).toBe(webhookToken);
        expect(JSON.parse(String(studioRequest?.body))).toMatchObject({ submissionId, business: { name: 'Kanto Cuts' } });

        const callback = await t.fetch('/hyperagent-callback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Tendso-Secret': callbackSecret },
            body: JSON.stringify({ submissionId, content: studioCopy, images: { enhanced_hero: photoUrl } }),
        });
        expect(callback.status).toBe(200);
        expect(await callback.json()).toEqual({ success: true, status: 'queued' });
        await runImmediateJobs();
        await runImmediateJobs();

        const builds = send.mock.calls.filter(([input]) => input === `${appOrigin}/api/internal/ai-pipeline-build`);
        expect(builds).toHaveLength(1);
        expect(buildStatuses).toEqual([200]);
        expect(new Headers(builds[0][1]?.headers).get('X-Internal-Secret')).toBe(builderSecret);
        expect(await owner.query(api.ownerApp.getBuild, { submissionId })).toMatchObject({ phase: 'building', previewReadyAt: null });
        expect(await owner.query(api.ownerApp.getPreview, { submissionId })).toMatchObject({ ready: false, htmlUrl: null });
        const house = t.withIdentity({ subject: 'house', email: 'house@example.test' });
        expect(await house.mutation(api.studioDraft.claimPreviewSend, { submissionId })).toMatchObject({ send: true });
        expect(await owner.query(api.ownerApp.getBuild, { submissionId })).toMatchObject({ phase: 'ready_to_check', doneCount: 4 });
        const preview = await owner.query(api.ownerApp.getPreview, { submissionId });
        expect(preview).toMatchObject({ ready: true, isLive: false, htmlUrl: expect.any(String) });
        await expect(t.withIdentity({ subject: 'unrelated-owner' }).query(api.ownerApp.getPreview, { submissionId })).rejects.toThrow();
        expect(await t.query(api.generatedWebsites.getPublishedBySubmissionId, { submissionId })).toBeNull();

        const website = await t.query(internal.generatedWebsites.getBySubmissionInternal, { submissionId });
        expect(website).toMatchObject({ status: 'draft' });
        expect(website?.enhancedImages).toEqual(photoStatus === 200
            ? { enhanced_hero: expect.objectContaining({ sourceUrl: photoUrl }) }
            : {});
        expect(await t.run(ctx => ctx.db.get(submissionId))).toMatchObject({
            studioImageImport: { requested: 1, imported: photoStatus === 200 ? 1 : 0 },
        });
        expect(preview.htmlUrl).toBe(website?.htmlUrl);
        if (!website?.htmlStorageId) throw new Error('The private draft has no stored HTML');
        const htmlStorageId = website.htmlStorageId;
        const html = await t.run(async ctx => (await ctx.storage.get(htmlStorageId))?.text());
        if (!html) throw new Error('The private draft HTML blob is empty');
        const page = load(html);
        const heading = page('h1').first();
        const lines = heading.find('[data-field^="hero.headlineLines."]');
        const headline = lines.length ? lines.map((_, line) => page(line).text()).get().join(' ') : heading.text().trim();
        expect(headline).toBe(studioCopy.heroHeadline);
        if (process.env.TENDSO_REAL_ASTRO_SMOKE === '1') {
            expect(page('title').text()).toContain('Kanto Cuts');
            const draftPhoto = photoStatus === 200 ? website.enhancedImages.enhanced_hero.url : `${uploadsOrigin}/one.webp`;
            expect(html).toContain(draftPhoto);
            const output = process.env.TENDSO_REAL_ASTRO_SMOKE_OUTPUT;
            if (output && photoStatus === 200) await writeFile(output, html, 'utf8');
        }
    });

    it('confirms partial delivery, rejects login pages, and preserves the draft after re-export', async () => {
        const { t, submissionId, buildAttempt, begin, storeHtml, readSubmission, readWebsite, scheduled } = await setup();
        const photo = new Uint8Array(await readFile('public/capture-previews/photos/barber-sample-v1.webp'));
        const callbackSecret = 'local-studio-callback-secret';
        const hero = 'https://studio.test/photo.webp';
        const login = 'https://studio.test/session-required';
        const gallery = 'https://studio.test/re-export.webp';
        const portrait = 'https://studio.test/portrait.webp';
        vi.stubEnv('TENDSO_CALLBACK_SECRET', callbackSecret);
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => String(input) === login
            ? new Response('<html>Sign in to continue</html>', { headers: { 'Content-Type': 'text/html' } })
            : new Response(photo, { headers: { 'Content-Type': 'application/octet-stream' } })));

        const send = async (images: Record<string, string>, unavailableImageCount = 0) => {
            const response = await t.fetch('/hyperagent-callback', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Tendso-Secret': callbackSecret },
                body: JSON.stringify({ submissionId, content: studioCopy, images, confirmImageImport: true, unavailableImageCount }),
            });
            expect(response.status).toBe(200);
            return response.json();
        };

        expect(await send({ enhanced_hero: hero, enhanced_gallery_1: login }, 1)).toEqual({
            success: false, status: 'image_import_partial', imageImport: { requested: 3, imported: 1 },
        });
        expect((await readSubmission())?.studioImageImport).toEqual({ requested: 3, imported: 1 });
        expect(Object.keys((await readWebsite())?.enhancedImages)).toEqual(['enhanced_hero']);
        expect(await begin()).toBe(true);
        const htmlStorageId = await storeHtml('<html>Private draft</html>');
        expect(await t.mutation(internal.studioDraft.finish, { ...buildAttempt, ...builtWebsite, htmlStorageId })).toBe(true);

        expect(await send({})).toMatchObject({ success: true, imageImport: { requested: 0, imported: 0 } });
        expect((await readSubmission())?.studioImageImport).toEqual({ requested: 3, imported: 1 });
        expect(await send({ enhanced_hero: hero, enhanced_gallery_1: gallery, enhanced_portrait: portrait })).toEqual({
            success: true, status: 'imported', imageImport: { requested: 3, imported: 3 },
        });
        expect((await readSubmission())?.studioImageImport).toEqual({ requested: 3, imported: 3 });
        expect(await readWebsite()).toMatchObject({ status: 'draft', htmlStorageId, enhancedImages: {
            enhanced_hero: { sourceUrl: hero },
            enhanced_gallery_1: { sourceUrl: gallery },
            enhanced_portrait: { sourceUrl: portrait },
        } });
        expect((await scheduled()).filter(job => job.name === 'studioDraft:build')).toHaveLength(1);
    });

    it('restarts an in-progress first draft when the corrected photo import arrives', async () => {
        const { t, submissionId, buildAttempt, callback, begin, storeHtml, readSubmission } = await setup();
        await callback();
        expect(await begin()).toBe(true);
        const storageId = await t.run(ctx => ctx.storage.store(new Blob(['Studio photo'], { type: 'image/jpeg' })));
        await callback({ enhanced_hero: { storageId, url: 'https://storage.test/hero.jpg', sourceUrl: 'https://studio.test/hero.jpg' } });
        expect((await readSubmission())?.studioDraft).toMatchObject({ status: 'queued', attempt: 2 });
        const htmlStorageId = await storeHtml('<html>Older fallback draft</html>');
        expect(await t.mutation(internal.studioDraft.finish, { ...buildAttempt, ...builtWebsite, htmlStorageId })).toBe(false);
        expect(await t.mutation(internal.studioDraft.begin, { submissionId, attempt: 2 })).toBe(true);
    });

    it('gives each corrected photo set one retry, ignores stale builds, and caps retries overall', async () => {
        const { t, submissionId, callback, storeHtml, readSubmission } = await setup();
        const draft = async () => (await readSubmission())?.studioDraft;
        const begin = (attempt: number) => t.mutation(internal.studioDraft.begin, { submissionId, attempt });
        const fail = (attempt: number) => t.mutation(internal.studioDraft.fail, { submissionId, attempt, retry: true });
        const sendPhoto = async (name: string) => {
            const storageId = await t.run(ctx => ctx.storage.store(new Blob([name], { type: 'image/jpeg' })));
            await callback({ enhanced_hero: { storageId, url: `https://storage.test/${name}.jpg`, sourceUrl: `https://studio.test/${name}.jpg` } });
        };

        await callback();
        expect(await begin(1)).toBe(true);
        await sendPhoto('corrected');
        expect(await draft()).toMatchObject({ status: 'queued', attempt: 2 });
        expect(await begin(2)).toBe(true);
        await fail(1);
        expect(await draft()).toMatchObject({ status: 'building', attempt: 2 });
        await fail(2);
        expect(await draft()).toMatchObject({ status: 'queued', attempt: 3, retryUsed: true });
        expect(await begin(3)).toBe(true);
        const stale = await storeHtml('<html>Stale draft</html>');
        expect(await t.mutation(internal.studioDraft.finish, { submissionId, attempt: 2, ...builtWebsite, htmlStorageId: stale })).toBe(false);
        await sendPhoto('second');
        for (const attempt of [4, 5]) {
            expect(await begin(attempt)).toBe(true);
            if (attempt === 4) await fail(4);
        }
        await sendPhoto('third');
        expect(await begin(6)).toBe(true);
        await fail(6);
        expect(await draft()).toEqual({ status: 'failed', attempt: 6 });
    });

    it('fails after one retry of the same photos, and renews it when photos arrive before that retry starts', async () => {
        for (const photoArrives of [false, true]) {
            const { t, submissionId, callback, begin, readSubmission } = await setup();
            await callback();
            await begin();
            await t.mutation(internal.studioDraft.fail, { submissionId, attempt: 1, retry: true });
            if (photoArrives) {
                const storageId = await t.run(ctx => ctx.storage.store(new Blob(['Late photo'], { type: 'image/jpeg' })));
                await callback({ enhanced_hero: { storageId, url: 'https://storage.test/late.jpg', sourceUrl: 'https://studio.test/late.jpg' } });
            }
            expect(await t.mutation(internal.studioDraft.begin, { submissionId, attempt: 2 })).toBe(true);
            await t.mutation(internal.studioDraft.fail, { submissionId, attempt: 2, retry: true });
            expect((await readSubmission())?.studioDraft).toMatchObject(photoArrives
                ? { status: 'queued', attempt: 3 } : { status: 'failed', attempt: 2 });
        }
    });

    it('rebuilds a failed draft once on request and keeps it held from the owner', async () => {
        const { t, submissionId, callback, begin, storeHtml, readSubmission, readWebsite, scheduled } = await setup();
        const retry = () => t.mutation(internal.studioDraft.retryFailed, { submissionId });
        const fail = (attempt: number) => t.mutation(internal.studioDraft.fail, { submissionId, attempt, retry: true });
        const draft = async () => (await readSubmission())?.studioDraft;

        await callback();
        await expect(retry()).rejects.toThrow('no failed first draft');
        await begin();
        await fail(1);
        expect(await t.mutation(internal.studioDraft.begin, { submissionId, attempt: 2 })).toBe(true);
        await fail(2);
        expect(await draft()).toEqual({ status: 'failed', attempt: 2 });

        expect(await retry()).toEqual({ attempt: 3 });
        await expect(retry()).rejects.toThrow('no failed first draft');
        expect((await scheduled()).filter(job => job.name.includes('studioDraft') && job.name.includes('build')
            && (job.args[0] as { attempt: number }).attempt === 3)).toHaveLength(1);
        expect(await t.mutation(internal.studioDraft.begin, { submissionId, attempt: 3 })).toBe(true);
        await fail(3);
        expect(await draft()).toEqual({ status: 'failed', attempt: 3 });

        await retry();
        expect(await t.mutation(internal.studioDraft.begin, { submissionId, attempt: 4 })).toBe(true);
        const htmlStorageId = await storeHtml('<html>Recovered draft</html>');
        expect(await t.mutation(internal.studioDraft.finish, { submissionId, attempt: 4, ...builtWebsite, htmlStorageId })).toBe(true);
        const row = await readSubmission();
        expect(row).toMatchObject({ studioDraft: { status: 'ready', attempt: 4 }, previewHeldAt: expect.any(Number) });
        expect(row?.previewReadyAt).toBeUndefined();
        expect((await readWebsite())?.htmlStorageId).toBe(htmlStorageId);
        expect((await scheduled()).filter(job => /ownerEmails|ownerInbox/.test(job.name))).toEqual([]);
    });

    it('refuses to retry a failed draft that a person has since replaced or rejected', async () => {
        for (const change of ['built', 'rejected'] as const) {
            const { t, submissionId, callback, begin, storeHtml, readSubmission, readWebsite } = await setup();
            await callback();
            await begin();
            await t.mutation(internal.studioDraft.fail, { submissionId, attempt: 1, retry: false });
            const website = await readWebsite();
            const htmlStorageId = await storeHtml('<html>Built by an admin</html>');
            await t.run(ctx => change === 'built'
                ? ctx.db.patch(website!._id, { htmlStorageId }) : ctx.db.patch(submissionId, { status: 'rejected' }));
            await expect(t.mutation(internal.studioDraft.retryFailed, { submissionId })).rejects.toThrow('can no longer use');
            expect((await readSubmission())?.studioDraft).toEqual({ status: 'failed', attempt: 1 });
        }
    });

    it('tells admins to generate manually only when the automatic draft cannot arrive', async () => {
        const { t, submissionId, callback, begin, readSubmission } = await setup();
        const problem = async (hasWebsite = false) => {
            const row = await readSubmission();
            if (!row) throw new Error('Submission missing');
            return studioDraftProblem(row, hasWebsite);
        };
        expect(await problem()).toBeNull();
        await t.mutation(internal.hyperagent.saveStudioContent, { submissionId, content: { heroHeadline: 'No story' }, enhancedImages: {} });
        expect((await readSubmission())?.studioDraft?.status).toBe('waiting');
        expect(await problem()).toMatch(/copy.*Generate the site manually/);
        expect(await problem(true)).toBeNull();

        await callback();
        expect(await problem()).toBeNull();
        await begin();
        expect(await problem()).toBeNull();
        await t.mutation(internal.studioDraft.fail, { submissionId, attempt: 1, retry: false });
        expect(await problem()).toMatch(/failed.*Generate the site manually/);
        expect(await problem(true)).toBeNull();
        await t.run(ctx => ctx.db.patch(submissionId, { studioDraft: { status: 'ready', attempt: 1 } }));
        expect(await problem()).toBeNull();
    });

    it.each([
        ['returns HTTP 500', 'https://studio.test/run', async () => new Response('down', { status: 500 }), 1],
        ['cannot be reached', 'https://studio.test/run', async () => { throw new Error('network down'); }, 1],
        ['has no webhook settings', '', async () => Response.json({ ok: true }), 0],
    ] as const)('tells admins to generate manually when Studio %s, until a later send works', async (_case, webhookUrl, reply, calls) => {
        const { t, submissionId, readSubmission } = await setup();
        const send = vi.fn<typeof fetch>(reply);
        vi.stubGlobal('fetch', send);
        vi.stubEnv('AI_PIPELINE_ENABLED', '0');
        vi.stubEnv('HYPERAGENT_WEBHOOK_URL', webhookUrl);
        vi.stubEnv('HYPERAGENT_WEBHOOK_TOKEN', 'local-studio-webhook-token');
        await t.run(ctx => ctx.db.patch(submissionId, { airtableSyncStatus: 'pending_push' }));
        const trigger = () => t.action(internal.hyperagent.triggerStudioRender, { submissionId });
        const problem = async (hasWebsite = false) => {
            const row = await readSubmission();
            if (!row) throw new Error('Submission missing');
            return studioDraftProblem(row, hasWebsite);
        };

        expect(await problem()).toBeNull();
        await expect(trigger()).rejects.toThrow();
        expect(send).toHaveBeenCalledTimes(calls);
        expect(await readSubmission()).toMatchObject({ airtableSyncStatus: 'error', studioDraft: { status: 'waiting' } });
        expect(await problem()).toMatch(/send this submission to Studio.*Generate the site manually/);
        expect(await problem(true)).toBeNull();

        vi.stubEnv('HYPERAGENT_WEBHOOK_URL', 'https://studio.test/run');
        send.mockImplementation(async () => Response.json({ ok: true }));
        await trigger();
        expect((await readSubmission())?.airtableSyncStatus).toBe('pushed');
        expect(await problem()).toBeNull();
    });

    it('tells admins to generate manually when a draft rejected while queued is reopened', async () => {
        const { t, submissionId, callback, begin, readSubmission } = await setup();
        await callback();
        await t.run(ctx => ctx.db.patch(submissionId, { status: 'rejected' }));
        expect(await begin()).toBe(false);
        const rejected = await readSubmission();
        if (!rejected) throw new Error('Submission missing');
        expect(rejected.studioDraft).toEqual({ status: 'skipped', attempt: 1 });
        expect(studioDraftProblem(rejected, false)).toBeNull();

        const reopened = { ...rejected, status: 'submitted' as const };
        expect(studioDraftProblem(reopened, false)).toMatch(/stopped.*Generate the site manually/);
        expect(studioDraftProblem(reopened, true)).toBeNull();
    });

    it.each(['websiteUrl', 'websiteCode'] as const)('stops when staff have saved a %s on the order', async field => {
        const { t, submissionId, callback, begin, readSubmission } = await setup();
        await callback();
        await t.run(ctx => ctx.db.patch(submissionId, { [field]: 'https://saved-by-staff.example.test' }));
        expect(await begin()).toBe(false);
        expect((await readSubmission())?.studioDraft).toEqual({ status: 'skipped', attempt: 1 });
    });

    it('imports authenticated Studio file bytes without a URL and deduplicates a replay', async () => {
        const { t, submissionId, readWebsite, scheduled } = await setup();
        const secret = 'local-studio-callback-secret';
        const photo = new Uint8Array(await readFile('public/capture-previews/photos/barber-sample-v1.webp'));
        vi.stubEnv('TENDSO_CALLBACK_SECRET', secret);
        const outboundFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('Unexpected server download in file callback'));
        vi.stubGlobal('fetch', outboundFetch);

        const send = (photos: Record<string, Blob>, key = secret) => {
            const body = new FormData();
            body.append('result', JSON.stringify({ submissionId, content: studioCopy }));
            for (const [slot, image] of Object.entries(photos)) body.append(slot, image, `${slot}.webp`);
            return t.fetch('/hyperagent-callback', { method: 'POST', headers: { 'X-Tendso-Secret': key }, body });
        };

        const hero = new Blob([photo], { type: 'application/octet-stream' });
        expect((await send({ enhanced_hero: hero }, 'invalid')).status).toBe(401);
        expect((await send({ hero, enhanced_hero: hero })).status).toBe(400);
        expect(await readWebsite()).toBeNull();

        const badPhoto = new Blob(['<html>Sign in</html>'], { type: 'image/webp' });
        const first = await send({ enhanced_hero: hero, enhanced_gallery_1: badPhoto });
        expect(await first.json()).toEqual({ success: false, status: 'image_import_partial', imageImport: { requested: 2, imported: 1 } });
        const initialWebsite = await readWebsite();
        const storageId = initialWebsite?.enhancedImages.enhanced_hero.storageId;
        expect(Object.keys(initialWebsite?.enhancedImages ?? {})).toEqual(['enhanced_hero']);
        const persisted = await t.run(async ctx => {
            const file = await ctx.storage.get(storageId);
            return file ? { type: file.type, bytes: await file.arrayBuffer() } : null;
        });
        expect(persisted?.type).toBe('image/webp');
        expect(persisted && new Uint8Array(persisted.bytes)).toEqual(photo);

        const replay = await send({ enhanced_hero: hero });
        expect(await replay.json()).toEqual({ success: true, status: 'imported', imageImport: { requested: 1, imported: 1 } });
        expect((await readWebsite())?.enhancedImages).toEqual(initialWebsite?.enhancedImages);

        const moved = await send({ enhanced_gallery_1: hero });
        expect(await moved.json()).toEqual({ success: true, status: 'imported', imageImport: { requested: 1, imported: 1 } });
        expect((await readWebsite())?.enhancedImages).toEqual({ enhanced_gallery_1: initialWebsite?.enhancedImages.enhanced_hero });
        expect((await scheduled()).filter(job => job.name === 'studioDraft:build')).toHaveLength(1);
        expect(outboundFetch).not.toHaveBeenCalled();
    });

    it('claims one build for duplicate callbacks and holds the finished draft until an admin sends the private preview', async () => {
        const { t, owner, admin, submissionId, buildAttempt, callback, begin, storeHtml, readWebsite, readSubmission, scheduled } = await setup();
        expect(await owner.query(api.ownerApp.getBuild, { submissionId })).toMatchObject({ phase: 'building', previewReadyAt: null });

        const photoIds = await t.run(async ctx => [
            await ctx.storage.store(new Blob(['Studio hero'], { type: 'image/jpeg' })),
            await ctx.storage.store(new Blob(['Same Studio hero'], { type: 'image/jpeg' })),
        ]);
        const hero = { storageId: photoIds[0], sourceUrl: 'https://studio.example.test/hero.jpg', url: 'https://storage.example.test/hero.jpg' };
        await callback({ enhanced_hero: hero });
        await callback({ enhanced_hero: { ...hero, storageId: photoIds[1] } });
        expect((await readWebsite())?.enhancedImages).toEqual({ enhanced_hero: hero });
        expect((await readSubmission())?.studioDraft).toMatchObject({ status: 'queued', attempt: 1 });
        expect((await scheduled()).filter(job => job.name === 'studioDraft:build')).toHaveLength(1);
        expect(await begin()).toBe(true);
        expect(await begin()).toBe(false);

        const htmlStorageId = await storeHtml('<html>Automatic Studio draft</html>');
        const finish = () => t.mutation(internal.studioDraft.finish, {
            ...buildAttempt, ...builtWebsite, htmlStorageId,
        });
        expect(await finish()).toBe(true);
        expect(await readSubmission()).toMatchObject({ status: 'submitted', studioDraft: { status: 'ready', attempt: 1 }, previewHeldAt: expect.any(Number) });
        expect(await owner.query(api.ownerApp.getPreview, { submissionId })).toMatchObject({ ready: false, htmlUrl: null });
        expect(await admin.mutation(api.studioDraft.claimPreviewSend, { submissionId })).toMatchObject({ send: true });
        expect(await owner.query(api.ownerApp.getBuild, { submissionId })).toMatchObject({ phase: 'ready_to_check', doneCount: 4 });
        expect(await owner.query(api.ownerApp.getPreview, { submissionId })).toMatchObject({ ready: true, isLive: false, htmlUrl: expect.any(String) });
        await expect(t.withIdentity({ subject: 'unrelated-owner' }).query(api.ownerApp.getPreview, { submissionId })).rejects.toThrow();
        expect(await t.query(api.generatedWebsites.getPublishedBySubmissionId, { submissionId })).toBeNull();
        expect(await admin.query(api.generatedWebsites.publicationCheck, { submissionId })).toEqual({ allowed: false, reason: 'unpaid' });
        expect(await readWebsite()).toMatchObject({ status: 'draft', htmlStorageId, extractedContent: builtWebsite.extractedContent });
        expect(await t.run(ctx => ctx.db.query('websiteContent').collect())).toEqual([
            expect.objectContaining({ businessName: 'Corner Barbershop', tagline: studioCopy.heroHeadline }),
        ]);

        await admin.mutation(api.generatedWebsites.upsert, {
            submissionId, templateName: builtWebsite.templateName, status: 'draft', htmlStorageId,
            extractedContent: { hero: { headline: 'New wording approved by the owner' } },
        });
        const websiteBeforeRetry = await readWebsite();
        vi.setSystemTime(Date.now() + 1_000);
        await finish();
        await callback({ enhanced_hero: hero });
        expect(await readWebsite()).toEqual(websiteBeforeRetry);
        expect(await t.run(async ctx => (await ctx.storage.get(htmlStorageId))?.text())).toBe('<html>Automatic Studio draft</html>');
        const jobs = await scheduled();
        expect(jobs.filter(job => job.name === 'studioDraft:build')).toHaveLength(1);
        // The admin's send button emails the owner; nothing is queued automatically.
        expect(jobs.filter(job => job.name === 'ownerEmails:send')).toEqual([]);
        expect(jobs.filter(job => job.name === 'generatedWebsites:deleteBlob')
            .map(job => (job.args[0] as { storageId: string }).storageId)).toEqual([photoIds[1]]);
    });

    it('calls the authenticated Astro route and retries a transient failure once', async () => {
        const { t, submissionId, buildAttempt, callback, readSubmission, readWebsite } = await setup();
        const builder = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(new Response(null, { status: 503 }))
            .mockResolvedValueOnce(Response.json({ html: '<html>Retry succeeded</html>', ...builtWebsite }));
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://local-tendso.example.test/');
        vi.stubEnv('INTERNAL_API_SECRET', 'local-builder-test-secret');
        vi.stubGlobal('fetch', builder);

        await callback();
        await t.action(internal.studioDraft.build, buildAttempt);
        expect((await readSubmission())?.studioDraft).toMatchObject({ status: 'queued', attempt: 2 });
        await t.action(internal.studioDraft.build, buildAttempt);
        expect(builder).toHaveBeenCalledTimes(1);

        await t.action(internal.studioDraft.build, { submissionId, attempt: 2 });
        expect(builder).toHaveBeenCalledTimes(2);
        expect(builder).toHaveBeenNthCalledWith(2, 'https://local-tendso.example.test/api/internal/ai-pipeline-build', expect.objectContaining({
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': 'local-builder-test-secret' },
            body: JSON.stringify({ submissionId, studioDraftAttempt: 2 }),
        }));
        expect((await readSubmission())?.studioDraft).toMatchObject({ status: 'ready', attempt: 2 });
        expect(await readWebsite()).toMatchObject({ status: 'draft', htmlStorageId: expect.any(String) });
    });

    it.each(['edited copy', 'built HTML'] as const)('keeps the admin’s %s when it changes during the automatic build', async changed => {
        const { t, admin, submissionId, buildAttempt, callback, begin, storeHtml, readWebsite, scheduled } = await setup();
        await callback();
        expect(await begin()).toBe(true);

        const editedHtml = changed === 'built HTML' ? await storeHtml('<html>Human draft</html>') : undefined;
        await admin.mutation(api.generatedWebsites.upsert, {
            submissionId,
            templateName: 'barbershop:BP',
            status: 'draft',
            extractedContent: { hero: { headline: 'Headline approved by the business owner' } },
            ...(editedHtml ? { htmlStorageId: editedHtml } : {}),
        });
        const editedWebsite = await readWebsite();
        const htmlStorageId = await storeHtml('<html>Outdated automatic draft</html>');
        expect(await t.mutation(internal.studioDraft.finish, {
            ...buildAttempt, ...builtWebsite, htmlStorageId,
        })).toBe(false);
        vi.setSystemTime(Date.now() + 1_000);
        await callback();
        expect(await readWebsite()).toEqual(editedWebsite);
        expect(await t.run(ctx => ctx.db.query('websiteContent').collect())).toEqual([]);

        const cleanup = (await scheduled()).filter(job => job.name === 'generatedWebsites:deleteBlob');
        expect(cleanup.map(job => (job.args[0] as { storageId: string }).storageId)).toEqual([htmlStorageId]);
        if (editedHtml) expect(await t.run(async ctx => (await ctx.storage.get(editedHtml))?.text())).toBe('<html>Human draft</html>');
    });
});
