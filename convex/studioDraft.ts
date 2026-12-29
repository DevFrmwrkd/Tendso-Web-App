import { v, type ObjectType } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { internalAction, internalMutation, mutation, type MutationCtx } from './_generated/server';
import { upsertGeneratedWebsiteRow } from './generatedWebsites';
import { requireAdmin } from './lib/auth';
import { isOwnerApp, isUnreadAnswer, publishPolicyFor } from './lib/ownerApp';
import { advanceRound, hasBuiltSite, ownerInterviewText, roundSteps } from './lib/studioRound';
import { ensureSubmissionOwnerLink } from './owners';
import { upsertWebsiteContentRow, websiteContentFieldValidators } from './websiteContent';
import { studioDraftContent, studioDraftFingerprint } from '../lib/studioDraftContent';

const attemptArgs = { submissionId: v.id('submissions'), attempt: v.number() };
const BUILD_TIMEOUT_MS = 290_000;
const RETRY_DELAY_MS = 30_000;
// Each build input gets one automatic retry. New photos restart that allowance,
// so this caps the total across restarts: no retry starts past this attempt.
// A resent capture starts a fresh allowance from its round's `baseAttempt`.
const MAX_RETRY_ATTEMPT = 6;
// A second send this soon is a double click or another admin, not a resend. It
// also frees the claim if the server died before it could report a failure.
const SEND_CLAIM_MS = 60_000;

async function firstDraftWebsite(ctx: MutationCtx, sub: Doc<'submissions'>) {
    if ((sub.contentSource !== 'owner_intake' && !sub.studioRound) || publishPolicyFor(sub) !== 'pay_then_publish'
        || sub.status === 'draft' || sub.status === 'rejected' || sub.previewReadyAt
        // An app capture can carry an address its creator once typed. The site row below shows what was published.
        || (!sub.studioRound && (sub.websiteUrl || sub.websiteCode))) return null;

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
                // Held before the save, which would otherwise tell the owner the preview is ready.
                await ctx.db.patch(sub._id, { previewHeldAt: Date.now(), studioDraft: { status: 'ready', attempt: args.attempt } });
                const websiteId = await upsertGeneratedWebsiteRow(ctx, {
                    submissionId: args.submissionId,
                    htmlStorageId: args.htmlStorageId,
                    templateName: args.templateName,
                    extractedContent: args.extractedContent,
                    customizations: args.customizations,
                    status: 'draft',
                });
                await upsertWebsiteContentRow(ctx, { websiteId, ...args.websiteContent });
                // Lets a resent capture tell this build from one a person has changed.
                if (sub.studioRound) await ctx.db.patch(websiteId, {
                    studioDraftHtmlId: args.htmlStorageId, studioDraftReadyAt: Date.now(),
                });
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
        if (retry && !sub.studioDraft.retryUsed && attempt - (sub.studioRound?.baseAttempt ?? 0) < MAX_RETRY_ATTEMPT) {
            const next = attempt + 1;
            await ctx.db.patch(submissionId, { studioDraft: { status: 'queued', attempt: next, retryUsed: true } });
            await ctx.scheduler.runAfter(RETRY_DELAY_MS, internal.studioDraft.build, { submissionId, attempt: next });
            return;
        }
        await ctx.db.patch(submissionId, { studioDraft: { status: 'failed', attempt } });
    },
});

/**
 * Ops only: `npx convex run studioDraft:retryFailed '{"submissionId":"..."}'`.
 * Builds a failed first draft once more after its cause is fixed. `retryUsed`
 * keeps it to one build. The result is held for an admin like any first draft.
 */
export const retryFailed = internalMutation({
    args: { submissionId: v.id('submissions') },
    handler: async (ctx, { submissionId }): Promise<{ attempt: number }> => {
        const sub = await ctx.db.get(submissionId);
        if (sub?.studioDraft?.status !== 'failed') throw new Error('This submission has no failed first draft');
        if (!await firstDraftWebsite(ctx, sub)) throw new Error('This submission can no longer use an automatic first draft');
        const attempt = sub.studioDraft.attempt + 1;
        await ctx.db.patch(submissionId, { studioDraft: { status: 'queued', attempt, retryUsed: true } });
        await ctx.scheduler.runAfter(0, internal.studioDraft.build, { submissionId, attempt });
        return { attempt };
    },
});

const roundArgs = { submissionId: v.id('submissions'), round: v.number() };

/** Look again at a round that is waiting for its interview. */
export const advance = internalMutation({
    args: roundArgs,
    handler: async (ctx, { submissionId, round }): Promise<void> => {
        const sub = await ctx.db.get(submissionId);
        if (sub?.studioRound?.number === round) await advanceRound(ctx, submissionId);
    },
});

/** Studio never answered. A later send of the same round has its own `sentAt` and its own check. */
export const expireRound = internalMutation({
    args: { ...roundArgs, sentAt: v.number() },
    handler: async (ctx, { submissionId, round, sentAt }): Promise<void> => {
        const sub = await ctx.db.get(submissionId);
        if (!sub?.studioRound || sub.studioRound.number !== round || sub.studioRound.sentAt !== sentAt
            || sub.studioDraft?.status !== 'waiting') return;
        await ctx.db.patch(submissionId, {
            studioDraft: { status: 'failed', attempt: sub.studioDraft.attempt },
            studioRound: { ...sub.studioRound, problem: 'studio_timeout' },
            ...roundSteps(sub, 'building'),
        });
    },
});

/** Save the text of one recorded owner answer. Studio's copy of the interview is fixed once it is sent. */
export const saveAnswerTranscript = internalMutation({
    args: { ...roundArgs, index: v.number(), mediaUrl: v.string(), transcript: v.string() },
    handler: async (ctx, args): Promise<boolean> => {
        const sub = await ctx.db.get(args.submissionId);
        if (sub?.studioRound?.number !== args.round) return false;
        const matches = (answer: { index: number; mediaUrl?: string }) => answer.index === args.index && answer.mediaUrl === args.mediaUrl;
        if (!sub.ownerInterview?.some(matches)) return false;
        const ownerInterview = sub.ownerInterview.map(answer => matches(answer) ? { ...answer, transcript: args.transcript } : answer);
        await ctx.db.patch(sub._id, { ownerInterview, ...(sub.studioRound.sentAt ? {} : ownerInterviewText(ownerInterview)) });
        return true;
    },
});

/** Every recorded answer has been tried, so the round need not wait any longer. */
export const finishAnswers = internalMutation({
    args: roundArgs,
    handler: async (ctx, { submissionId, round }): Promise<void> => {
        const sub = await ctx.db.get(submissionId);
        if (sub?.studioRound?.number !== round) return;
        await ctx.db.patch(submissionId, { studioRound: { ...sub.studioRound, answersDoneAt: Date.now() } });
        await advanceRound(ctx, submissionId);
    },
});

/**
 * Ops only: `npx convex run studioDraft:retryInterview '{"submissionId":"..."}'`.
 * Reads an owner-app order's unread recordings again after its draft stopped for
 * want of an interview. A creator capture uses the admin's transcript button.
 */
export const retryInterview = internalMutation({
    args: { submissionId: v.id('submissions') },
    handler: async (ctx, { submissionId }): Promise<{ round: number }> => {
        const sub = await ctx.db.get(submissionId);
        const round = sub?.studioRound;
        if (!sub || !isOwnerApp(sub) || round?.problem !== 'interview' || sub.studioDraft?.status !== 'failed'
            || !sub.ownerInterview?.some(isUnreadAnswer)) {
            throw new Error('This submission has no owner recordings to read again');
        }
        if (sub.status === 'draft' || sub.status === 'rejected') throw new Error('This submission is not being built');
        const website = await ctx.db.query('generatedWebsites')
            .withIndex('by_submissionId', q => q.eq('submissionId', submissionId)).first();
        if (await hasBuiltSite(ctx, website)) throw new Error('This submission already has a website');
        await ctx.db.patch(submissionId, {
            studioDraft: { status: 'waiting', attempt: sub.studioDraft.attempt },
            studioRound: { ...round, startedAt: Date.now(), answersDoneAt: undefined, sentAt: undefined, problem: undefined },
        });
        await ctx.scheduler.runAfter(0, internal.transcription.transcribeOwnerAnswers, { submissionId, round: round.number });
        await advanceRound(ctx, submissionId);
        return { round: round.number };
    },
});

/**
 * An admin is sending the private preview. For a Studio first draft, or any
 * other site held for a check, this opens it to the owner, then claims the one
 * email that /api/send-website-email sends next. Opening first means the emailed
 * link always works. Other sites are already open and pass straight through.
 */
export const claimPreviewSend = mutation({
    args: { submissionId: v.id('submissions') },
    handler: async (ctx, args): Promise<{ send: true; claimedAt: number | null } | { send: false; reason: string }> => {
        const { identity } = await requireAdmin(ctx);
        const sub = await ctx.db.get(args.submissionId);
        if (!sub) throw new Error('Submission not found');
        // A held site can also be one a person built. Once claimed, it keeps the double-click guard, also after a failed email.
        const claimed = sub.studioDraft?.status === 'ready' || !!sub.previewHeldAt || !!sub.previewEmailSentAt || !!sub.previewEmailFailedAt;
        if (!claimed || publishPolicyFor(sub) !== 'pay_then_publish') return { send: true, claimedAt: null };
        if (sub.status === 'rejected') return { send: false, reason: 'This submission was rejected. Reopen the review before sending the preview.' };
        const website = await ctx.db.query('generatedWebsites')
            .withIndex('by_submissionId', q => q.eq('submissionId', sub._id)).first();
        if (!website || !(website.htmlStorageId || website.htmlContent?.trim())) {
            return { send: false, reason: 'Build the private preview before inviting the owner.' };
        }
        const now = Date.now();
        if (sub.previewEmailSentAt && now - sub.previewEmailSentAt < SEND_CLAIM_MS) {
            return { send: false, reason: 'This preview email was just sent. Wait a minute before sending it again.' };
        }

        // On every send: a failed email is often a wrong address the admin has since corrected.
        await ensureSubmissionOwnerLink(ctx, sub);
        await ctx.db.patch(sub._id, { previewEmailSentAt: now, previewEmailFailedAt: undefined });
        if (sub.previewHeldAt) {
            const done = { status: 'done', updatedAt: now, finishedAt: now };
            await ctx.db.patch(sub._id, { previewHeldAt: undefined, previewReadyAt: now, buildSteps: {
                reading_interview: done, writing_pages: done, polishing_photos: done, building_site: done,
            } });
            await ctx.scheduler.runAfter(0, internal.ownerInbox.captureSiteUpdates, { submissionId: sub._id });
            await ctx.db.insert('auditLogs', {
                adminId: identity.subject,
                action: 'manual_override',
                targetType: 'submission',
                targetId: sub._id,
                metadata: { businessName: sub.businessName, reason: 'Checked the website and opened the private preview to the owner.' },
                timestamp: now,
            });
        }
        return { send: true, claimedAt: now };
    },
});

/** The email failed: let the admin retry now. The preview stays open to the owner. */
export const previewSendFailed = mutation({
    args: { submissionId: v.id('submissions'), claimedAt: v.number() },
    handler: async (ctx, args): Promise<void> => {
        await requireAdmin(ctx);
        const sub = await ctx.db.get(args.submissionId);
        if (sub?.previewEmailSentAt === args.claimedAt) await ctx.db.patch(sub._id, { previewEmailSentAt: undefined, previewEmailFailedAt: Date.now() });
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
