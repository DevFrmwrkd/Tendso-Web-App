import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';

// Studio's copy and photos are saved before the build that sets previewHeldAt,
// so the owner must not be able to read them in any state before that either.
const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './airtable.ts': () => import('../../convex/airtable'),
    './generatedWebsites.ts': () => import('../../convex/generatedWebsites'),
    './hyperagent.ts': () => import('../../convex/hyperagent'),
    './ownerApp.ts': () => import('../../convex/ownerApp'),
    './ownerInbox.ts': () => import('../../convex/ownerInbox'),
    './ownerSiteEdits.ts': () => import('../../convex/ownerSiteEdits'),
    './studioDraft.ts': () => import('../../convex/studioDraft'),
};
const NOT_BUILT = 'Your website is not built yet.';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A linked owner's order. Studio has delivered its copy and one photo; nothing is built yet. */
async function delivered(content: Record<string, unknown> = {
    heroHeadline: 'SECRET HEADLINE', aboutDescription: 'SECRET ABOUT', services: [{ name: 'Haircut', description: 'Cut' }],
}) {
    const t = convexTest(schema, modules);
    const submissionId = await t.run(async ctx => {
        const creatorId = await ctx.db.insert('creators', { clerkId: 'admin', email: 'admin@example.test', role: 'admin', status: 'active' });
        const businessOwnerId = await ctx.db.insert('businessOwners', { clerkId: 'owner', email: 'owner@example.test', createdAt: 1 });
        const id = await ctx.db.insert('submissions', {
            creatorId, businessName: 'Corner Barbershop', businessType: 'Barber/Salon', ownerName: 'Sam', ownerEmail: 'owner@example.test',
            ownerPhone: '09171234567', address: '1 Main Street', city: 'Marikina', status: 'submitted', amount: 4999,
            contentSource: 'owner_intake', publishPolicy: 'pay_then_publish', studioDraft: { status: 'waiting', attempt: 0 },
        });
        await ctx.db.insert('websiteOwnerships', { businessOwnerId, submissionId: id, role: 'owner', claimedAt: 1 });
        return id;
    });
    const photo = await t.run(ctx => ctx.storage.store(new Blob(['photo'], { type: 'image/jpeg' })));
    await t.mutation(internal.hyperagent.saveStudioContent, { submissionId, content,
        enhancedImages: { enhanced_hero: { storageId: photo, url: 'https://storage.test/hero.jpg', sourceUrl: 'https://studio.test/hero.jpg' } } });
    const owner = t.withIdentity({ subject: 'owner', email: 'owner@example.test', emailVerified: true });
    const admin = t.withIdentity({ subject: 'admin', email: 'admin@example.test', emailVerified: true });
    const status = async () => (await t.run(ctx => ctx.db.get(submissionId)))?.studioDraft?.status;
    const expectHidden = async () => {
        for (const caller of [owner, t]) {
            expect(await caller.query(api.airtable.getEnhancedContent, { submissionId })).toBeNull();
            expect(await caller.query(api.generatedWebsites.getBySubmissionId, { submissionId })).toBeNull();
        }
        await expect(owner.query(api.ownerSiteEdits.getEditorState, { submissionId })).rejects.toThrow(NOT_BUILT);
        expect((await owner.query(api.ownerApp.getBuild, { submissionId })).phase).toBe('building');
        // Control: the photo is there, and the admin can see it.
        const seen = await admin.query(api.airtable.getEnhancedContent, { submissionId });
        expect(JSON.stringify(seen?.enhancedImages)).toContain('hero.jpg');
        expect((await admin.query(api.generatedWebsites.getBySubmissionId, { submissionId }))?.enhancedImages).toEqual(seen?.enhancedImages);
    };
    return { t, submissionId, owner, admin, status, expectHidden };
}

it('waiting: photos that arrive without usable copy stay hidden', async () => {
    const { status, expectHidden } = await delivered({});
    expect(await status()).toBe('waiting');
    await expectHidden();
});

it.each(['queued', 'building', 'failed', 'skipped'] as const)('%s: the owner cannot read the Studio copy or photos', async wanted => {
    const { t, submissionId, admin, status, expectHidden } = await delivered();
    const args = { submissionId, attempt: 1 };
    if (wanted === 'skipped') await t.run(ctx => ctx.db.patch(submissionId, { status: 'rejected' }));
    if (wanted !== 'queued') await t.mutation(internal.studioDraft.begin, args);
    if (wanted === 'failed') await t.mutation(internal.studioDraft.fail, { ...args, retry: false });
    // A rejected order that an admin has since reopened.
    if (wanted === 'skipped') await t.run(ctx => ctx.db.patch(submissionId, { status: 'submitted' }));
    expect(await status()).toBe(wanted);
    expect((await admin.query(api.airtable.getEnhancedContent, { submissionId }))?.heroHeadline).toBe('SECRET HEADLINE');
    await expectHidden();
});

it('a site an admin builds by hand after a failed draft opens to the owner, as before', async () => {
    const { t, submissionId, owner, admin } = await delivered();
    const args = { submissionId, attempt: 1 };
    await t.mutation(internal.studioDraft.begin, args);
    await t.mutation(internal.studioDraft.fail, { ...args, retry: false });
    await admin.mutation(api.generatedWebsites.upsert, { submissionId, templateName: 'barbershop:BP', extractedContent: {}, htmlContent: '<html>Built by hand</html>' });
    expect((await owner.query(api.generatedWebsites.getBySubmissionId, { submissionId }))?.htmlContent).toContain('Built by hand');
    expect((await owner.query(api.ownerSiteEdits.getEditorState, { submissionId })).polished).toHaveLength(1);
    expect((await owner.query(api.ownerApp.getBuild, { submissionId })).phase).toBe('ready_to_check');
});

it('a built site with no ready mark (given away, then taken offline) stays readable by its owner', async () => {
    const { t, submissionId, owner } = await delivered();
    await t.run(async ctx => {
        await ctx.db.patch(submissionId, { pricingMode: 'comped', studioDraft: { status: 'skipped', attempt: 1 } });
        const website = await ctx.db.query('generatedWebsites').first();
        await ctx.db.patch(website!._id, { htmlContent: '<html>Built</html>', status: 'draft' });
    });
    expect((await owner.query(api.generatedWebsites.getBySubmissionId, { submissionId }))?.htmlContent).toContain('Built');
});
