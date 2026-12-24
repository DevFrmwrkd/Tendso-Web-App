import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './airtable.ts': () => import('../../convex/airtable'),
    './generatedWebsites.ts': () => import('../../convex/generatedWebsites'),
    './hyperagent.ts': () => import('../../convex/hyperagent'),
    './ownerInbox.ts': () => import('../../convex/ownerInbox'),
    './studioDraft.ts': () => import('../../convex/studioDraft'),
    './submissions.ts': () => import('../../convex/submissions'),
};
const copy = { heroHeadline: 'SECRET HEADLINE', aboutDescription: 'SECRET ABOUT', services: [{ name: 'Haircut', description: 'Cut' }] };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function held() {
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
    await t.mutation(internal.hyperagent.saveStudioContent, { submissionId, content: copy,
        enhancedImages: { enhanced_hero: { storageId: photo, url: 'https://storage.test/hero.jpg', sourceUrl: 'https://studio.test/hero.jpg' } } });
    expect(await t.mutation(internal.studioDraft.begin, { submissionId, attempt: 1 })).toBe(true);
    const html = await t.run(ctx => ctx.storage.store(new Blob(['<html>x</html>'], { type: 'text/html' })));
    expect(await t.mutation(internal.studioDraft.finish, { submissionId, attempt: 1, htmlStorageId: html, templateName: 'barbershop:BP',
        extractedContent: { hero: { headline: copy.heroHeadline } },
        websiteContent: { businessName: 'Corner Barbershop', tagline: copy.heroHeadline, aboutText: copy.aboutDescription } })).toBe(true);
    const owner = t.withIdentity({ subject: 'owner', email: 'owner@example.test', emailVerified: true });
    // Control: the guarded query hides the same draft.
    expect(await owner.query(api.generatedWebsites.getBySubmissionId, { submissionId })).toBeNull();
    return { t, owner, submissionId };
}

it('a held draft is not readable by the owner through airtable.getEnhancedContent', async () => {
    const { owner, submissionId } = await held();
    expect(await owner.query(api.airtable.getEnhancedContent, { submissionId })).toBeNull();
});

it('a held draft is not readable by a signed-out caller through airtable.getEnhancedContent', async () => {
    const { t, submissionId } = await held();
    expect(await t.query(api.airtable.getEnhancedContent, { submissionId })).toBeNull();
});

it('submissions.getById gives the owner status only, no draft copy', async () => {
    const { t, owner, submissionId } = await held();
    const row = await owner.query(api.submissions.getById, { id: submissionId });
    expect(row?.previewHeldAt).toEqual(expect.any(Number));
    expect(row?.studioDraft).toEqual({ status: 'ready', attempt: 1 });
    expect(JSON.stringify(row)).not.toContain('SECRET');
    expect(await t.query(api.submissions.getById, { id: submissionId })).toBeNull();
});

it('an admin still reads it', async () => {
    const { t, submissionId } = await held();
    const admin = t.withIdentity({ subject: 'admin', email: 'admin@example.test', emailVerified: true });
    expect((await admin.query(api.airtable.getEnhancedContent, { submissionId }))?.heroHeadline).toBe('SECRET HEADLINE');
});
it('the owner reads it once an admin sends the preview; signed-out still cannot', async () => {
    const { t, owner, submissionId } = await held();
    const admin = t.withIdentity({ subject: 'admin', email: 'admin@example.test', emailVerified: true });
    expect((await admin.mutation(api.studioDraft.claimPreviewSend, { submissionId })).send).toBe(true);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await owner.query(api.airtable.getEnhancedContent, { submissionId }))?.heroHeadline).toBe('SECRET HEADLINE');
    expect(await t.query(api.airtable.getEnhancedContent, { submissionId })).toBeNull();
});
