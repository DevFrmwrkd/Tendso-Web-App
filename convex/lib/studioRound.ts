/**
 * Automatic Studio first drafts for the creator app and the owner app.
 *
 * Each send of a capture is a numbered round (`submissions.studioRound`). The
 * number travels to Studio and back, so a late result from a rejected capture
 * can never fill the corrected one. A round waits for the interview text before
 * the paid Studio job starts. /start orders have no round and are not affected.
 */
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { aiPipelineEnabled } from '../../lib/aiPipeline/config';
import { interviewRecordingSources } from './interviewRecording';
import { BUILD_STEPS, isOwnerApp, isUnreadAnswer, normalizeOwnerEmail, publishPolicyFor, type BuildStepKey, type BuildStepStatus } from './ownerApp';

const CHECK_MS = 15_000;
export const INTERVIEW_WAIT_MS = 20 * 60_000;
/** The web success page retries files that are too large for Convex. */
export const TRANSCRIPT_RETRY_MS = 3 * 60_000;
export const STUDIO_WAIT_MS = 3 * 60 * 60_000;

type Submission = Doc<'submissions'>;
type Website = Doc<'generatedWebsites'>;
type OwnerAnswer = NonNullable<Submission['ownerInterview']>[number];

/** APP_STUDIO_DRAFTS: unset = off, 'all' = on, otherwise a comma-separated list of owner emails. */
export function appDraftsEnabled(env: Record<string, string | undefined>, ownerEmail: string | undefined): boolean {
    const allowed = (env.APP_STUDIO_DRAFTS ?? '').split(',').map(normalizeOwnerEmail).filter(Boolean);
    return allowed.includes('all') || allowed.includes(normalizeOwnerEmail(ownerEmail));
}

/** The first round keeps the plain ID, so /start and every existing job are unchanged. */
export function studioRequestId(submissionId: string, round: number): string {
    return round > 1 ? `${submissionId}_r${round}` : submissionId;
}

export function parseStudioRequestId(raw: string): { submissionId: string; round: number } {
    const match = /^(.+)_r(\d+)$/.exec(raw);
    return match ? { submissionId: match[1], round: Number(match[2]) } : { submissionId: raw, round: 1 };
}

/** A result from an earlier send of this capture. */
export function isStaleStudioRound(sub: Pick<Submission, 'studioRound'>, round: number | undefined): boolean {
    return !!sub.studioRound && (round ?? 1) !== sub.studioRound.number;
}

/** What Studio reads: the owner's own words, or the text of a recording when nothing was typed. */
export function ownerInterviewText(interview: OwnerAnswer[]): Pick<Submission, 'interviewQa' | 'transcript'> {
    const qa = interview.flatMap(answer => {
        const text = answer.answerText || answer.transcript;
        return text ? [{ q: answer.questionEn, a: text }] : [];
    });
    return {
        interviewQa: qa.length > 0 ? qa : undefined,
        transcript: qa.length > 0 ? qa.map(pair => `Q: ${pair.q}\nA: ${pair.a}`).join('\n\n') : undefined,
    };
}

/** Whether Studio can start: 'ready', 'waiting', or 'missing' when no interview text is coming. */
export function interviewState(sub: Submission, now: number): 'ready' | 'waiting' | 'missing' {
    const round = sub.studioRound;
    if (!round) return 'ready';
    const timedOut = now - round.startedAt >= INTERVIEW_WAIT_MS;
    const hasText = !!sub.transcript?.trim();
    if (isOwnerApp(sub)) {
        if (!round.answersDoneAt && !timedOut) return 'waiting';
        return hasText ? 'ready' : 'missing';
    }
    if (hasText || interviewRecordingSources(sub).length === 0) return 'ready';
    if (sub.transcriptionStatus === 'failed' || sub.transcriptionStatus === 'skipped') {
        // A failure from before the send still leaves the success page time to retry.
        const since = Math.max(sub.transcriptionUpdatedAt ?? 0, round.startedAt);
        if (now - since >= TRANSCRIPT_RETRY_MS) return 'missing';
    }
    return timedOut ? 'missing' : 'waiting';
}

const STAGES = {
    reading: ['running', 'pending', 'pending', 'pending'],
    studio: ['done', 'running', 'running', 'pending'],
    // Also when a draft is held or fails: a person takes over, so it is never 'failed'.
    building: ['done', 'done', 'done', 'running'],
} as const satisfies Record<string, readonly BuildStepStatus[]>;

/** The four steps an owner-app owner watches. They only move forward. */
export function roundSteps(sub: Submission, stage: keyof typeof STAGES): Pick<Submission, 'buildSteps' | 'buildStartedAt'> {
    if (!sub.studioRound || !isOwnerApp(sub)) return {};
    const now = Date.now();
    const rank = ['pending', 'running', 'done'];
    const steps = {} as Record<BuildStepKey, NonNullable<Submission['buildSteps']>[BuildStepKey]>;
    BUILD_STEPS.forEach((key, index) => {
        const status = STAGES[stage][index];
        const saved = sub.buildSteps?.[key];
        steps[key] = saved && rank.indexOf(saved.status) >= rank.indexOf(status) ? saved : {
            status,
            updatedAt: now,
            ...(status === 'pending' ? {} : { startedAt: saved?.startedAt ?? now }),
            ...(status === 'done' ? { finishedAt: now } : {}),
        };
    });
    return { buildSteps: steps as Submission['buildSteps'], buildStartedAt: sub.buildStartedAt ?? now };
}

/** Anything a person made, or a finished automatic build. Studio's own copy and photos do not count. */
export async function hasBuiltSite(ctx: MutationCtx, website: Website | null): Promise<boolean> {
    if (!website) return false;
    if (website.htmlStorageId || website.htmlContent || website.extractedContent || website.customizations) return true;
    return !!await ctx.db.query('websiteContent').withIndex('by_websiteId', q => q.eq('websiteId', website._id)).first();
}

const websiteOf = (ctx: MutationCtx, submissionId: Id<'submissions'>) => ctx.db.query('generatedWebsites')
    .withIndex('by_submissionId', q => q.eq('submissionId', submissionId)).first();

/** Remove the last round's site unless a person edited or built it. Returns whether it was kept. */
async function clearUntouchedDraft(ctx: MutationCtx, sub: Submission, website: Website | null): Promise<boolean> {
    if (!website) return false;
    if (await hasBuiltSite(ctx, website)) {
        const { studioDraftHtmlId: draftHtmlId, studioDraftReadyAt: draftReadyAt } = website;
        const contents = await ctx.db.query('websiteContent').withIndex('by_websiteId', q => q.eq('websiteId', website._id)).collect();
        const untouched = !!draftHtmlId && website.htmlStorageId === draftHtmlId
            && contents.every(content => (content.updatedAt ?? 0) <= (draftReadyAt ?? 0));
        if (!untouched) return true;
        for (const content of contents) await ctx.db.delete(content._id);
        await ctx.scheduler.runAfter(0, internal.generatedWebsites.deleteBlob, { storageId: draftHtmlId });
    }
    await ctx.db.replace(website._id, {
        submissionId: sub._id, status: 'draft', ...(website.slug ? { slug: website.slug } : {}),
    });
    return false;
}

/**
 * Call from a submit mutation, after it saves the 'submitted' row. Starts a
 * round when this send gets an automatic draft. When it returns false, the
 * caller sends the capture the way it did before rounds existed.
 */
export async function startStudioRound(ctx: MutationCtx, submissionId: Id<'submissions'>, resend: boolean): Promise<boolean> {
    const sub = await ctx.db.get(submissionId);
    if (!sub) return false;
    const website = await websiteOf(ctx, submissionId);
    // The site row is the proof. `sub.websiteUrl` and `sub.websiteCode` are not: creators could once set them.
    const livePage = website?.status === 'published' || !!website?.publishedUrl || !!website?.publishedAt;
    const published = livePage || !!sub.unpublishedAt;
    const pipelineOn = aiPipelineEnabled(process.env);
    const previous = sub.studioRound;
    let kept = false;

    if (previous) {
        kept = !published && await clearUntouchedDraft(ctx, sub, website);
        const attempt = sub.studioDraft?.attempt ?? previous.baseAttempt;
        await ctx.db.patch(submissionId, {
            studioRound: { number: previous.number + 1, baseAttempt: attempt, startedAt: Date.now() },
            // A kept site stays the admin's to check. Otherwise the pipeline or a manual build takes over,
            // unless a new round starts below.
            studioDraft: pipelineOn ? undefined : kept ? { status: 'skipped', attempt }
                : published ? sub.studioDraft : undefined,
            // A site only marked offline has no public page, so the hold this send set stays.
            previewHeldAt: kept ? Date.now() : published && !livePage ? sub.previewHeldAt : undefined,
            previewEmailSentAt: undefined,
            ...(kept || published ? {} : { studioImageImport: undefined }),
        });
    }

    if (pipelineOn || kept || published || (resend && !previous) || (!previous && await hasBuiltSite(ctx, website))
        || sub.giveawayApplication || publishPolicyFor(sub) !== 'pay_then_publish'
        || !appDraftsEnabled(process.env, sub.ownerEmail)) return false;

    await beginStudioRound(ctx, submissionId);
    return true;
}

async function beginStudioRound(ctx: MutationCtx, submissionId: Id<'submissions'>): Promise<void> {
    const sub = (await ctx.db.get(submissionId))!;
    const now = Date.now();
    const round = sub.studioRound ?? { number: 1, baseAttempt: sub.studioDraft?.attempt ?? 0, startedAt: now };
    const unread = isOwnerApp(sub) && (sub.ownerInterview ?? []).some(isUnreadAnswer);
    const studioRound = { ...round, ...(isOwnerApp(sub) && !unread ? { answersDoneAt: now } : {}) };
    await ctx.db.patch(submissionId, {
        studioRound,
        studioDraft: { status: 'waiting', attempt: round.baseAttempt },
        airtableSyncStatus: 'pending_push',
        ...roundSteps({ ...sub, studioRound }, 'reading'),
    });
    if (unread) await ctx.scheduler.runAfter(0, internal.transcription.transcribeOwnerAnswers, { submissionId, round: round.number });
    await advanceRound(ctx, submissionId);
}

/** The Studio job for this round, and the check that notices if no result ever comes. */
export async function sendRound(ctx: MutationCtx, sub: Submission, draft: Submission['studioDraft'], round: NonNullable<Submission['studioRound']>): Promise<void> {
    const sentAt = Date.now();
    const studioRound = { ...round, sentAt, problem: undefined };
    await ctx.db.patch(sub._id, {
        studioRound, studioDraft: draft, airtableSyncStatus: 'pending_push', ...roundSteps({ ...sub, studioRound }, 'studio'),
    });
    await ctx.scheduler.runAfter(0, internal.hyperagent.triggerStudioRender, { submissionId: sub._id, viaStudio: true });
    await ctx.scheduler.runAfter(STUDIO_WAIT_MS, internal.studioDraft.expireRound, { submissionId: sub._id, round: round.number, sentAt });
}

/** Start Studio once the interview is ready, stop if it never will be, or look again shortly. */
export async function advanceRound(ctx: MutationCtx, submissionId: Id<'submissions'>): Promise<void> {
    const sub = await ctx.db.get(submissionId);
    const round = sub?.studioRound;
    const draft = sub?.studioDraft;
    if (!sub || !round || draft?.status !== 'waiting' || round.sentAt || sub.status === 'draft' || sub.status === 'rejected') return;

    // Given away while waiting: no automatic draft, and Studio prepares the photos and copy as before.
    if (sub.giveawayApplication || publishPolicyFor(sub) !== 'pay_then_publish') {
        await ctx.db.patch(submissionId, {
            studioDraft: { status: 'skipped', attempt: draft.attempt }, ...roundSteps(sub, 'building'),
        });
        await ctx.scheduler.runAfter(0, internal.hyperagent.triggerStudioRender, { submissionId, viaStudio: true });
        return;
    }

    const interview = interviewState(sub, Date.now());
    if (interview === 'ready') {
        await sendRound(ctx, sub, draft, round);
    } else if (interview === 'missing') {
        await ctx.db.patch(submissionId, {
            studioDraft: { status: 'failed', attempt: draft.attempt },
            studioRound: { ...round, problem: 'interview' },
            ...roundSteps(sub, 'building'),
        });
    } else {
        await ctx.scheduler.runAfter(CHECK_MS, internal.studioDraft.advance, { submissionId, round: round.number });
    }
}
