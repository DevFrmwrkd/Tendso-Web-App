import { v, type ObjectType } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { internalAction, internalMutation, type MutationCtx } from './_generated/server';
import { upsertGeneratedWebsiteRow } from './generatedWebsites';
import { publishPolicyFor } from './lib/ownerApp';
import { upsertWebsiteContentRow, websiteContentFieldValidators } from './websiteContent';
import { studioDraftContent, studioDraftFingerprint } from '../lib/studioDraftContent';

const attemptArgs = { submissionId: v.id('submissions'), attempt: v.number() };
const BUILD_TIMEOUT_MS = 290_000;
const RETRY_DELAY_MS = 30_000;
// Each build input gets one automatic retry. New photos restart that allowance,
// so this caps the total across restarts: no retry starts past this attempt.
const MAX_RETRY_ATTEMPT = 6;

async function firstDraftWebsite(ctx: MutationCtx, sub: Doc<'submissions'>) {
    if (sub.contentSource !== 'owner_intake' || publishPolicyFor(sub) !== 'pay_then_publish'
        || sub.status === 'draft' || sub.status === 'rejected' || sub.previewReadyAt
        || sub.websiteUrl || sub.websiteCode) return null;

    const website = await ctx.db.query('generatedWebsites')
        .withIndex('by_submissionId', q => q.eq('submissionId', sub._id)).first();
    if (!website || website.htmlStorageId || website.htmlContent || website.status === 'published'
        || website.publishedUrl || website.extractedContent || website.customizations
        || !studioDraftContent(website, sub)) return null;

    const edited = await ctx.db.query('websiteContent')
        .withIndex('by_websiteId', q => q.eq('websiteId', website._id)).first();
    if (edited) return null;

    const latestRun = await ctx.db.query('aiPipelineRuns')
        .withIndex('by_submission', q => q.eq('submissionId', sub._id)).order('desc').first();
    return latestRun?.status === 'running' ? null : website;
}

export const begin = internalMutation({
    args: attemptArgs,
    handler: async (ctx, args): Promise<boolean> => {
        const sub = await ctx.db.get(args.submissionId);
        if (sub?.studioDraft?.status !== 'queued' || sub.studioDraft.attempt !== args.attempt) return false;
        const website = await firstDraftWebsite(ctx, sub);
        if (!website) {
            await ctx.db.patch(sub._id, { studioDraft: { status: 'skipped', attempt: args.attempt } });
            return false;
        }
        const inputFingerprint = await studioDraftFingerprint(sub, website);
        await ctx.db.patch(sub._id, { studioDraft: { ...sub.studioDraft, status: 'building', inputFingerprint } });
        // A scheduled action can be interrupted without reaching its catch block.
        await ctx.scheduler.runAfter(BUILD_TIMEOUT_MS + RETRY_DELAY_MS, internal.studioDraft.fail, { ...args, retry: true });
        return true;
    },
});

export const finish = internalMutation({
    args: {
        ...attemptArgs,
        htmlStorageId: v.id('_storage'),
        templateName: v.string(),
        extractedContent: v.any(),
        customizations: v.optional(v.any()),
        websiteContent: v.object(websiteContentFieldValidators),
    },
    handler: async (ctx, args): Promise<boolean> => {
        const sub = await ctx.db.get(args.submissionId);
        const current = await ctx.db.query('generatedWebsites')
            .withIndex('by_submissionId', q => q.eq('submissionId', args.submissionId)).first();
        if (current?.htmlStorageId === args.htmlStorageId) return true;

        if (sub?.studioDraft?.status === 'building' && sub.studioDraft.attempt === args.attempt) {
            const website = await firstDraftWebsite(ctx, sub);
            if (website && await studioDraftFingerprint(sub, website) === sub.studioDraft.inputFingerprint) {
                const websiteId = await upsertGeneratedWebsiteRow(ctx, {
                    submissionId: args.submissionId,
                    htmlStorageId: args.htmlStorageId,
                    templateName: args.templateName,
                    extractedContent: args.extractedContent,
                    customizations: args.customizations,
                    status: 'draft',
                });
                await upsertWebsiteContentRow(ctx, { websiteId, ...args.websiteContent });
                await ctx.db.patch(sub._id, { studioDraft: { status: 'ready', attempt: args.attempt } });
                return true;
            }
            await ctx.db.patch(sub._id, { studioDraft: { status: 'skipped', attempt: args.attempt } });
        }

        await ctx.scheduler.runAfter(0, internal.generatedWebsites.deleteBlob, { storageId: args.htmlStorageId });
        return false;
    },
});

export const fail = internalMutation({
    args: { ...attemptArgs, retry: v.boolean(), htmlStorageId: v.optional(v.id('_storage')) },
    handler: async (ctx, { submissionId, attempt, retry, htmlStorageId }) => {
        if (htmlStorageId) {
            const website = await ctx.db.query('generatedWebsites')
                .withIndex('by_submissionId', q => q.eq('submissionId', submissionId)).first();
            if (website?.htmlStorageId !== htmlStorageId) {
                await ctx.scheduler.runAfter(0, internal.generatedWebsites.deleteBlob, { storageId: htmlStorageId });
            }
        }
        const sub = await ctx.db.get(submissionId);
        if (sub?.studioDraft?.status !== 'building' || sub.studioDraft.attempt !== attempt) return;
        if (retry && !sub.studioDraft.retryUsed && attempt < MAX_RETRY_ATTEMPT) {
            const next = attempt + 1;
            await ctx.db.patch(submissionId, { studioDraft: { status: 'queued', attempt: next, retryUsed: true } });
            await ctx.scheduler.runAfter(RETRY_DELAY_MS, internal.studioDraft.build, { submissionId, attempt: next });
            return;
        }
        await ctx.db.patch(submissionId, { studioDraft: { status: 'failed', attempt } });
    },
});

export const build = internalAction({
    args: attemptArgs,
    handler: async (ctx, args): Promise<void> => {
        if (!await ctx.runMutation(internal.studioDraft.begin, args)) return;
        const secret = process.env.INTERNAL_API_SECRET;
        const failBuild = (retry: boolean) => ctx.runMutation(internal.studioDraft.fail, { ...args, retry });
        if (!secret) {
            console.error('[STUDIO] INTERNAL_API_SECRET is missing for draft builds');
            await failBuild(false);
            return;
        }

        const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || process.env.SITE_URL || 'https://tendso.vercel.app').replace(/\/$/, '');
        let htmlStorageId: Id<'_storage'> | undefined;
        try {
            const res = await fetch(`${baseUrl}/api/internal/ai-pipeline-build`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': secret },
                body: JSON.stringify({ submissionId: args.submissionId, studioDraftAttempt: args.attempt }),
                signal: AbortSignal.timeout(BUILD_TIMEOUT_MS),
            });
            if (!res.ok) {
                console.error(`[STUDIO] draft builder ${res.status} for ${args.submissionId}`);
                await failBuild(res.status === 429 || res.status >= 500);
                return;
            }
            const built = await res.json() as {
                html?: string;
                templateName?: string;
                extractedContent?: unknown;
                customizations?: unknown;
                websiteContent?: ObjectType<typeof websiteContentFieldValidators>;
            };
            if (!built.html || !built.templateName || !built.extractedContent || !built.websiteContent) {
                throw new Error('Draft builder returned an incomplete result');
            }
            htmlStorageId = await ctx.storage.store(new Blob([built.html], { type: 'text/html' }));
            await ctx.runMutation(internal.studioDraft.finish, {
                ...args,
                htmlStorageId,
                templateName: built.templateName,
                extractedContent: built.extractedContent,
                customizations: built.customizations,
                websiteContent: built.websiteContent,
            });
        } catch (error) {
            console.error(`[STUDIO] draft build failed for ${args.submissionId}`, error);
            await ctx.runMutation(internal.studioDraft.fail, { ...args, retry: true, ...(htmlStorageId ? { htmlStorageId } : {}) });
        }
    },
});
