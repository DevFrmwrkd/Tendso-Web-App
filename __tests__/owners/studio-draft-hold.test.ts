import { convexTest } from 'convex-test';
import { fetchMutation, fetchQuery } from 'convex/nextjs';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientEmailsFor, studioDraftProblem, studioDraftSendNotice, type SubmissionDoc } from '../../app/admin/submissions/[id]/_components/review';
import { POST as sendPreview } from '../../app/api/send-website-email/route';
import { api, internal } from '../../convex/_generated/api';
import type { Doc } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';

const mocks = vi.hoisted(() => ({ previewEmail: vi.fn(), paymentEmail: vi.fn() }));
vi.mock('convex/nextjs', () => ({ fetchQuery: vi.fn(), fetchMutation: vi.fn(), fetchAction: vi.fn() }));
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'admin', getToken: async () => 'test-session' }) }));
vi.mock('@/lib/email/service', () => ({ sendOwnerPreviewEmail: mocks.previewEmail, sendPaymentLinkEmail: mocks.paymentEmail }));

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './admin.ts': () => import('../../convex/admin'),
    './aiPipeline/persist.ts': () => import('../../convex/aiPipeline/persist'),
    './buildProgress.ts': () => import('../../convex/buildProgress'),
    './businessOwners.ts': () => import('../../convex/businessOwners'),
    './creators.ts': () => import('../../convex/creators'),
    './generatedWebsites.ts': () => import('../../convex/generatedWebsites'),
    './hyperagent.ts': () => import('../../convex/hyperagent'),
    './ownerApp.ts': () => import('../../convex/ownerApp'),
    './ownerInbox.ts': () => import('../../convex/ownerInbox'),
    './ownerSiteEdits.ts': () => import('../../convex/ownerSiteEdits'),
    './studioDraft.ts': () => import('../../convex/studioDraft'),
    './submissions.ts': () => import('../../convex/submissions'),
    './websiteContent.ts': () => import('../../convex/websiteContent'),
};
const NOW = Date.UTC(2026, 11, 24, 9);
const copy = {
    heroHeadline: 'Fresh cuts, friendly service',
    aboutDescription: 'A neighborhood barbershop on Main Street.',
    services: [{ name: 'Haircut', description: 'A clean, classic cut.' }],
};
const built = {
    templateName: 'barbershop:BP',
    extractedContent: { hero: { headline: copy.heroHeadline } },
    websiteContent: { businessName: 'Corner Barbershop', tagline: copy.heroHeadline, aboutText: copy.aboutDescription },
};

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    mocks.previewEmail.mockResolvedValue({ success: true });
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

/** An owner's /start order whose automatic Studio draft has just finished. */
async function heldDraft() {
    const t = convexTest(schema, modules);
    const ids = await t.run(async ctx => {
        const creatorId = await ctx.db.insert('creators', { clerkId: 'admin', email: 'admin@example.test', role: 'admin', status: 'active' });
        await ctx.db.insert('creators', { clerkId: 'agent', email: 'agent@example.test', role: 'creator', status: 'active' });
        const businessOwnerId = await ctx.db.insert('businessOwners', { clerkId: 'owner', email: 'owner@example.test', name: 'Sam', createdAt: NOW });
        const submissionId = await ctx.db.insert('submissions', {
            creatorId, businessName: 'Corner Barbershop', businessType: 'Barber/Salon', ownerName: 'Sam',
            ownerEmail: 'owner@example.test', ownerPhone: '09171234567', address: '1 Main Street', city: 'Marikina',
            status: 'submitted', amount: 4999, contentSource: 'owner_intake', publishPolicy: 'pay_then_publish',
            airtableSyncStatus: 'pushed', studioDraft: { status: 'waiting', attempt: 0 },
        });
        await ctx.db.insert('websiteOwnerships', { businessOwnerId, submissionId, role: 'owner', claimedAt: NOW });
        return { submissionId };
    });
    const { submissionId } = ids;
    const owner = t.withIdentity({ subject: 'owner', email: 'owner@example.test', emailVerified: true });
    const admin = t.withIdentity({ subject: 'admin', email: 'admin@example.test' });
    const agent = t.withIdentity({ subject: 'agent', email: 'agent@example.test' });
    const storeHtml = (html: string) => t.run(ctx => ctx.storage.store(new Blob([html], { type: 'text/html' })));
    const callback = (enhancedImages: Record<string, unknown> = {}) => t.mutation(internal.hyperagent.saveStudioContent, { submissionId, content: copy, enhancedImages });
    const row = async () => (await t.run(ctx => ctx.db.get(submissionId))) as Doc<'submissions'>;
    const website = async () => (await t.run(ctx => ctx.db.query('generatedWebsites').first())) as Doc<'generatedWebsites'>;
    const jobs = (name: string) => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.name === name));

    await callback();
    expect(await t.mutation(internal.studioDraft.begin, { submissionId, attempt: 1 })).toBe(true);
    expect(await t.mutation(internal.studioDraft.finish, {
        submissionId, attempt: 1, ...built, htmlStorageId: await storeHtml('<html>Studio draft</html>'),
    })).toBe(true);

    // The real route, talking to this store as the signed-in admin.
    vi.mocked(fetchQuery).mockImplementation((...[query, args]: Parameters<typeof fetchQuery>) => admin.query(query, args ?? {}));
    vi.mocked(fetchMutation).mockImplementation((...[mutation, args]: Parameters<typeof fetchMutation>) => admin.mutation(mutation, args ?? {}));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Studio draft</html>')));
    const send = async () => {
        const response = await sendPreview(new NextRequest('https://tendso.example/api/send-website-email', {
            method: 'POST', body: JSON.stringify({ submissionId }),
        }));
        return { status: response.status, body: await response.json() as { error?: string } };
    };
    /** Run the queued inbox job the way the scheduler would, then read the owner's inbox. */
    const inbox = async () => {
        await t.mutation(internal.ownerInbox.captureSiteUpdates, { submissionId });
        return (await t.run(ctx => ctx.db.query('ownerSiteEvents').collect())).filter(event => event.type === 'preview_ready');
    };

    const expectHidden = async () => {
        expect(await jobs('ownerEmails:send')).toEqual([]);
        expect(await jobs('ownerApp:publishIfReady')).toEqual([]);
        expect(await inbox()).toEqual([]);
        expect((await row()).previewReadyAt).toBeUndefined();
        expect((await owner.query(api.ownerApp.getSubmission, { submissionId })).phase).toBe('building');
        const build = await owner.query(api.ownerApp.getBuild, { submissionId });
        expect(build).toMatchObject({ phase: 'building', previewReadyAt: null });
        expect(build.steps.find(step => step.key === 'building_site')?.status).not.toBe('done');
        expect(await owner.query(api.ownerApp.getPreview, { submissionId })).toMatchObject({ ready: false, htmlUrl: null, inlineHtml: null });
        await expect(owner.mutation(api.ownerApp.approvePreview, { submissionId })).rejects.toThrow('still being built');
        // The older owner reads and edits, and the query behind /api/preview.
        const site = await website();
        expect(await owner.query(api.generatedWebsites.getBySubmissionId, { submissionId })).toBeNull();
        expect(await owner.query(api.websiteContent.getBySubmissionId, { submissionId })).toBeNull();
        expect(await owner.query(api.websiteContent.getByWebsiteId, { websiteId: site._id })).toBeNull();
        expect(await owner.query(api.websiteContent.getDirectBySubmissionId, { submissionId })).toBeNull();
        expect(await owner.query(api.businessOwners.getMyWebsiteContent, { submissionId })).toBeNull();
        await expect(owner.mutation(api.businessOwners.updateMyWebsiteContent, { submissionId, patch: { tagline: 'Mine' } })).rejects.toThrow('not found');
        await expect(owner.query(api.ownerSiteEdits.getEditorState, { submissionId })).rejects.toThrow('not built yet');
        // The admin still sees all of it.
        expect((await admin.query(api.generatedWebsites.getBySubmissionId, { submissionId }))?.htmlUrl).toEqual(expect.any(String));
        expect(await admin.query(api.websiteContent.getBySubmissionId, { submissionId })).not.toBeNull();
    };
    return { t, submissionId, owner, admin, agent, storeHtml, callback, row, website, jobs, send, inbox, expectHidden };
}
type Held = Awaited<ReturnType<typeof heldDraft>>;

const saveDraft = async ({ admin, submissionId, storeHtml }: Held, headline: string) => admin.mutation(api.generatedWebsites.upsert, {
    submissionId, templateName: built.templateName, status: 'draft',
    extractedContent: { hero: { headline } }, htmlStorageId: await storeHtml(`<html>${headline}</html>`),
});

describe('a Studio first draft waits for an admin before the owner sees it', { timeout: 15_000 }, () => {
    it('hides the finished draft from the owner on every API and shows it to the admin', async () => {
        const held = await heldDraft();
        expect((await held.row()).previewHeldAt).toBe(NOW);
        await held.expectHidden();
    });

    it.each<[string, (held: Held) => Promise<unknown>]>([
        ['an editor save', held => saveDraft(held, 'Edited headline')],
        ['a regeneration', async held => {
            await saveDraft(held, 'Regenerated headline');
            await held.admin.mutation(api.submissions.updateStatus, { id: held.submissionId, status: 'website_generated' });
        }],
        ['new Studio photos', async held => {
            const storageId = await held.t.run(ctx => ctx.storage.store(new Blob(['photo'], { type: 'image/jpeg' })));
            await held.callback({ enhanced_hero: { storageId, url: 'https://storage.test/hero.jpg', sourceUrl: 'https://studio.test/hero.jpg' } });
            expect((await held.website()).enhancedImages).toHaveProperty('enhanced_hero');
        }],
        ['the pipeline reporting building_site done', held => held.t.mutation(internal.buildProgress.setStep, {
            submissionId: held.submissionId, step: 'building_site', status: 'done' })],
        ['an admin reporting building_site done', held => held.admin.mutation(api.buildProgress.adminSetStep, {
            submissionId: held.submissionId, step: 'building_site', status: 'done' })],
        ['a forced AI pipeline save', async held => {
            const runId = await held.t.run(ctx => ctx.db.insert('aiPipelineRuns', {
                submissionId: held.submissionId, status: 'running', step: 'building_site', attempt: 1, reason: 'rebuild', force: true,
                startedAt: NOW, deadlineAt: NOW + 60_000, updatedAt: NOW,
            }));
            expect(await held.t.mutation(internal.aiPipeline.persist.saveBuiltSite, {
                runId, submissionId: held.submissionId, ...built, htmlStorageId: await held.storeHtml('<html>Pipeline build</html>'),
            })).toMatchObject({ saved: true });
        }],
        ['approving without publishing', async held => {
            await held.admin.mutation(api.admin.approveSubmission, { submissionId: held.submissionId, adminId: 'admin' });
            expect((await held.row()).status).toBe('approved');
        }],
    ])('stays hidden after %s', async (_action, act) => {
        const held = await heldDraft();
        await act(held);
        await held.expectHidden();
    });

    it('stays hidden when a rejected order is reopened, and refuses to send it while rejected', async () => {
        const held = await heldDraft();
        await held.t.run(ctx => ctx.db.patch(held.submissionId, { status: 'rejected' }));
        expect(await held.send()).toMatchObject({ status: 409, body: { error: expect.stringContaining('Reopen the review') } });
        expect(mocks.previewEmail).not.toHaveBeenCalled();
        await held.t.run(ctx => ctx.db.patch(held.submissionId, { status: 'in_review' }));
        await held.expectHidden();
    });

    it('opens the preview before the admin’s one email, and the owner can then approve it', async () => {
        const held = await heldDraft();
        mocks.previewEmail.mockImplementation(async () => {
            expect(await held.owner.query(api.ownerApp.getPreview, { submissionId: held.submissionId })).toMatchObject({ ready: true });
        });
        expect((await held.send()).status).toBe(200);
        expect(mocks.previewEmail).toHaveBeenCalledTimes(1);
        expect(mocks.previewEmail).toHaveBeenCalledWith(expect.objectContaining({
            ownerEmail: 'owner@example.test', previewUrl: `https://tendso.example/my-business/${held.submissionId}`,
        }));
        expect(mocks.paymentEmail).not.toHaveBeenCalled();
        expect(await held.jobs('ownerEmails:send')).toEqual([]);
        expect(await held.jobs('ownerInbox:captureSiteUpdates')).toHaveLength(1);
        expect(await held.inbox()).toHaveLength(1);
        expect(await held.owner.query(api.ownerApp.getBuild, { submissionId: held.submissionId })).toMatchObject({ phase: 'ready_to_check', doneCount: 4 });
        expect(await held.owner.query(api.generatedWebsites.getBySubmissionId, { submissionId: held.submissionId })).not.toBeNull();
        expect(await held.owner.mutation(api.ownerApp.approvePreview, { submissionId: held.submissionId })).toEqual({ next: 'pay' });

        // Later saves use the ordinary rebuild rules: no second email.
        await saveDraft(held, 'Edited after sending');
        expect(await held.jobs('ownerEmails:send')).toEqual([]);
    });

    it('refuses anyone but an admin', async () => {
        const held = await heldDraft();
        for (const caller of [held.t, held.owner, held.agent]) {
            await expect(caller.mutation(api.studioDraft.claimPreviewSend, { submissionId: held.submissionId })).rejects.toThrow();
            await expect(caller.mutation(api.studioDraft.previewSendFailed, { submissionId: held.submissionId, claimedAt: NOW })).rejects.toThrow();
        }
        await held.expectHidden();
    });

    it('sends one email for a double click, and allows a deliberate resend later', async () => {
        const held = await heldDraft();
        const results = await Promise.all([held.send(), held.send()]);
        expect(results.map(result => result.status).sort()).toEqual([200, 409]);
        expect(mocks.previewEmail).toHaveBeenCalledTimes(1);
        expect(await held.inbox()).toHaveLength(1);

        vi.setSystemTime(NOW + 61_000);
        expect((await held.send()).status).toBe(200);
        expect(mocks.previewEmail).toHaveBeenCalledTimes(2);
        expect(await held.inbox()).toHaveLength(1);
    });

    it('lets the admin retry a failed email at once without a second inbox item', async () => {
        const held = await heldDraft();
        mocks.previewEmail.mockRejectedValueOnce(new Error('Resend send failed'));
        expect(await held.send()).toMatchObject({ status: 500, body: { error: 'Resend send failed' } });
        expect(await held.inbox()).toHaveLength(1);
        const failed = await held.row() as SubmissionDoc;
        expect(studioDraftSendNotice(failed, false)).toMatch(/email didn’t send/);
        expect(clientEmailsFor(failed)).toEqual([]);

        vi.setSystemTime(NOW + 1_000);
        expect((await held.send()).status).toBe(200);
        expect(mocks.previewEmail).toHaveBeenCalledTimes(2);
        expect(await held.inbox()).toHaveLength(1);
        const sent = await held.row() as SubmissionDoc;
        expect(studioDraftSendNotice(sent, false)).toBeNull();
        expect(clientEmailsFor(sent)).toMatchObject([{ label: 'Private website preview', sentAt: NOW + 1_000 }]);
    });

    it('tells the admin the draft is waiting for a check, not to generate it manually', async () => {
        const held = await heldDraft();
        const row = await held.row() as SubmissionDoc;
        expect(studioDraftSendNotice(row, false)).toMatch(/ready for you to check.*owner hasn’t been told/);
        expect(studioDraftProblem(row, true)).toBeNull();
        expect(clientEmailsFor(row)).toEqual([]);
        expect(studioDraftSendNotice({ ...row, status: 'rejected' }, false)).toBeNull();
        expect(studioDraftSendNotice(row, true)).toBeNull();
    });

    it('stops hiding a draft an admin gave away and published', async () => {
        const held = await heldDraft();
        await held.t.run(ctx => ctx.db.patch(held.submissionId, { pricingMode: 'comped' }));
        expect(await held.owner.query(api.ownerApp.getPreview, { submissionId: held.submissionId })).toMatchObject({ ready: false, htmlUrl: null });
        await held.admin.mutation(api.generatedWebsites.publish, { submissionId: held.submissionId, publishedUrl: 'https://free.example.test' });
        expect(await held.owner.query(api.ownerApp.getPreview, { submissionId: held.submissionId })).toMatchObject({ isLive: true, htmlUrl: expect.any(String) });
        expect((await held.owner.query(api.ownerApp.getSubmission, { submissionId: held.submissionId })).phase).toBe('live');
    });
});

describe('sites that are not Studio first drafts', () => {
    it('sends a creator capture built by hand once, and again after a failed email', async () => {
        const held = await heldDraft();
        await held.t.run(ctx => ctx.db.patch(held.submissionId, { contentSource: undefined, studioDraft: undefined }));
        await held.expectHidden();
        mocks.previewEmail.mockRejectedValueOnce(new Error('Email service down'));
        expect((await held.send()).status).toBe(500);
        expect(await held.row()).toMatchObject({ previewReadyAt: NOW, previewEmailFailedAt: NOW });
        expect(studioDraftSendNotice(await held.row() as SubmissionDoc, false)).toMatch(/email didn’t send/);
        expect((await held.send()).status).toBe(200);
        expect(await held.row()).not.toHaveProperty('previewEmailFailedAt');
        const again = await held.send();
        expect(again).toMatchObject({ status: 409, body: { error: expect.stringContaining('just sent') } });
        expect(mocks.previewEmail).toHaveBeenCalledTimes(2);
        expect(await held.owner.query(api.ownerApp.getPreview, { submissionId: held.submissionId })).toMatchObject({ ready: true });
    });

    it.each([
        ['an owner order built by hand after the draft failed', { contentSource: 'owner_intake', studioDraft: { status: 'failed' as const, attempt: 1 } }],
        ['an owner order from before automatic drafts', { contentSource: 'owner_intake' }],
    ])('keeps the automatic preview and email for %s', async (_case, fields) => {
        const held = await heldDraft();
        const { t, admin, owner } = held;
        const id = await t.run(async ctx => {
            const { _id, _creationTime, studioDraft, contentSource, previewHeldAt, ...base } = (await ctx.db.get(held.submissionId))!;
            void [_creationTime, studioDraft, contentSource, previewHeldAt];
            const link = await ctx.db.query('websiteOwnerships').withIndex('by_submission', q => q.eq('submissionId', _id)).first();
            const id = await ctx.db.insert('submissions', { ...base, ...fields });
            await ctx.db.insert('websiteOwnerships', { businessOwnerId: link!.businessOwnerId, submissionId: id, role: 'owner', claimedAt: NOW });
            return id;
        });
        await admin.mutation(api.generatedWebsites.upsert, { submissionId: id, templateName: 'business:CA', extractedContent: {}, htmlContent: '<html>Site</html>', status: 'draft' });
        expect((await held.jobs('ownerEmails:send')).map(job => job.args[0])).toEqual([{ submissionId: id, kind: 'preview_ready' }]);
        expect(await owner.query(api.ownerApp.getPreview, { submissionId: id })).toMatchObject({ ready: true });
        expect(await admin.mutation(api.studioDraft.claimPreviewSend, { submissionId: id })).toEqual({ send: true, claimedAt: null });
    });
});
