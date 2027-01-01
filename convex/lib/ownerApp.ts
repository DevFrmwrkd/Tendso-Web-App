/**
 * Owner app v2 — pure constants and rules shared by convex/ownerApp.ts,
 * convex/buildProgress.ts, convex/ownerPayments.ts and the tests.
 * No DB access here. Contract: docs/v2-api-owners.md.
 */
import type { Doc } from '../_generated/dataModel';

/** The `contentSource` of a submission the owner made in the app. */
export const OWNER_APP_SOURCE = 'owner_app';

/**
 * The guided interview: ten simple questions, then "Anything else?".
 * Index 0-9 = the questions, index 10 = the extra. Same wording as the
 * design mock (docs/landing-mock/js/data.js TD.interview).
 */
export const OWNER_APP_QUESTIONS: ReadonlyArray<{ en: string; tl: string }> = [
    { en: "What's your shop called?", tl: 'Ano ang pangalan ng tindahan mo?' },
    { en: 'Where are you?', tl: 'Saan ka matatagpuan?' },
    { en: 'What do you sell?', tl: 'Ano ang binebenta mo?' },
    { en: 'What do people love most?', tl: 'Ano ang pinakagusto ng mga tao?' },
    { en: 'How did you start?', tl: 'Paano ka nagsimula?' },
    { en: 'What makes you special?', tl: 'Ano ang espesyal sa inyo?' },
    { en: 'What are your prices?', tl: 'Magkano ang mga presyo mo?' },
    { en: 'When are you open?', tl: 'Anong oras kayo bukas?' },
    { en: 'How can people reach you?', tl: 'Paano ka makokontak?' },
    { en: 'What should people know?', tl: 'Ano ang dapat malaman ng tao?' },
    { en: 'Anything else?', tl: 'May iba pa?' },
];
export const EXTRA_QUESTION_INDEX = 10;

/** Ten guided shots, then extras. */
export const GUIDED_SHOT_COUNT = 10;
export const MAX_EXTRA_SHOTS = 10;
/** Same floor as the agent app and /start. */
export const MIN_REAL_PHOTOS = 3;

/** The four build steps the owner watches, in order. */
export const BUILD_STEPS = ['reading_interview', 'writing_pages', 'polishing_photos', 'building_site'] as const;
export type BuildStepKey = (typeof BUILD_STEPS)[number];
export const BUILD_STEP_LABELS: Record<BuildStepKey, string> = {
    reading_interview: 'Reading your interview',
    writing_pages: 'Writing your pages',
    polishing_photos: 'Polishing your photos',
    building_site: 'Building your site',
};
export const BUILD_STEP_STATUSES = ['pending', 'running', 'done', 'failed'] as const;
export type BuildStepStatus = (typeof BUILD_STEP_STATUSES)[number];
/** "About 20 minutes" — the only build-time promise we make. */
export const BUILD_ESTIMATE_MINUTES = 20;

export function isOwnerApp(s: Pick<Doc<'submissions'>, 'contentSource'> | null | undefined): boolean {
    return s?.contentSource === OWNER_APP_SOURCE;
}

/** A recorded answer with no text yet, typed or machine-read. */
export function isUnreadAnswer(answer: NonNullable<Doc<'submissions'>['ownerInterview']>[number]): boolean {
    return !!answer.mediaUrl?.trim() && !answer.answerText?.trim() && !answer.transcript?.trim();
}

/**
 * Publish rule per source.
 *  - 'publish_first'    field-agent sales (and every legacy source): the site is
 *                       published by the admin before payment, stays live once
 *                       paid, and is taken down by the existing unpaid cron.
 *  - 'pay_then_publish' owner self-serve in the app: private preview, owner
 *                       says "Looks good", pays in full, then
 *                       the site is published automatically.
 */
export type PublishPolicy = 'publish_first' | 'pay_then_publish';
export function publishPolicyFor(s: Pick<Doc<'submissions'>, 'contentSource' | 'publishPolicy' | 'giveawayApplication' | 'pricingMode'>): PublishPolicy {
    // A later free grant remains free even if the order began as an ordinary
    // paid capture. It must never acquire a payment or owner-approval gate.
    if (s.giveawayApplication || s.pricingMode === 'comped') return 'publish_first';
    return s.publishPolicy ?? (isOwnerApp(s) ? 'pay_then_publish' : 'publish_first');
}

/**
 * A creator's paid capture, from the creator app or /submit. Whoever builds its
 * site, an admin or Studio, it stays hidden until an admin sends the private preview.
 */
export function opensWhenSent(s: Pick<Doc<'submissions'>, 'contentSource' | 'publishPolicy' | 'giveawayApplication' | 'pricingMode'>): boolean {
    return !isOwnerApp(s) && s.contentSource !== 'owner_intake' && publishPolicyFor(s) === 'pay_then_publish';
}

/**
 * A website no admin has sent yet. Studio's copy and photos are saved before the
 * build that sets `previewHeldAt`, and stay if that build fails or is skipped, so
 * they are held until a site exists. Held means hidden from both the owner and the
 * capturing creator (lib/submissionAccess.ts). Saving a site an admin built by hand
 * sets `previewHeldAt` too, for every creator capture and for an owner-app order
 * whose automatic draft stopped. A published site is public, so nothing is left to hold.
 */
export function previewHeld(
    s: Pick<Doc<'submissions'>, 'previewHeldAt' | 'previewReadyAt' | 'studioDraft' | 'contentSource' | 'publishPolicy' | 'giveawayApplication' | 'pricingMode'>,
    website: Pick<Doc<'generatedWebsites'>, 'status' | 'htmlContent' | 'htmlStorageId'> | null | undefined,
): boolean {
    if (website?.status === 'published') return false;
    const built = !!(website?.htmlStorageId || website?.htmlContent?.trim());
    return !!s.previewHeldAt || ((!!s.studioDraft || opensWhenSent(s)) && !s.previewReadyAt && !built);
}

/** Agent builds may arrive through Studio without the owner-interview progress callback. */
export function previewReadyFor(
    s: Pick<Doc<'submissions'>, 'contentSource' | 'publishPolicy' | 'previewReadyAt' | 'previewHeldAt' | 'studioDraft' | 'buildSteps'>,
    website: Pick<Doc<'generatedWebsites'>, 'status' | 'htmlContent' | 'htmlStorageId'> | null | undefined,
): boolean {
    if (previewHeld(s, website)) return false;
    const building = s.buildSteps?.building_site?.status;
    return !!s.previewReadyAt || (!isOwnerApp(s) && publishPolicyFor(s) === 'pay_then_publish'
        && (!building || building === 'done')
        && !!(website?.htmlStorageId || website?.htmlContent?.trim()));
}

/** A down payment is in, the balance is not. Fields are the truth, not `status`. */
export function hasOutstandingBalance(s: Pick<Doc<'submissions'>, 'depositPaidAt' | 'paidInFullAt'>): boolean {
    return !!s.depositPaidAt && !s.paidInFullAt;
}

/** Paid in full: the whole owner total is in. Legacy rows only carry the status. */
export function isPaidInFull(s: Pick<Doc<'submissions'>, 'paidInFullAt' | 'status' | 'depositPaidAt' | 'publishPolicy' | 'pricingMode'>): boolean {
    if (s.paidInFullAt) return true;
    if (hasOutstandingBalance(s)) return false;
    // New orders carry an explicit policy. An admin/client status label is
    // not a receipt; legacy rows keep their historical status-only fallback.
    if (s.publishPolicy === 'pay_then_publish' && s.pricingMode !== 'comped') return false;
    return s.status === 'paid' || s.status === 'completed';
}

/** Trim + lowercase. The owner identity anchor is the verified email. */
export function normalizeOwnerEmail(email: string | null | undefined): string {
    return (email ?? '').trim().toLowerCase();
}

/**
 * Where an owner's site is, in one word, for the app's home and build screens.
 *   draft · building · ready_to_check · changes_requested · awaiting_payment ·
 *   publishing · live · offline · in_review (an agent's site not yet published) · rejected
 */
export type OwnerPhase =
    | 'draft' | 'building' | 'ready_to_check' | 'changes_requested' | 'awaiting_payment'
    | 'publishing' | 'live' | 'offline' | 'in_review' | 'rejected';

export function computeOwnerPhase(
    s: Pick<Doc<'submissions'>, 'status' | 'contentSource' | 'publishPolicy' | 'previewReadyAt' | 'previewHeldAt' | 'studioDraft' | 'ownerApprovedAt' | 'depositPaidAt' | 'paidInFullAt' | 'buildSteps'>,
    website: Pick<Doc<'generatedWebsites'>, 'status' | 'offlineAt' | 'htmlContent' | 'htmlStorageId'> | null | undefined,
    openChangeRequests: number,
): OwnerPhase {
    if (s.status === 'draft') return 'draft';
    if (s.status === 'rejected') return 'rejected';
    const published = website?.status === 'published';
    if (published && !website?.offlineAt) return 'live';
    if ((published && website?.offlineAt) || s.status === 'unpublished') return 'offline';
    if (publishPolicyFor(s) !== 'pay_then_publish') return 'in_review';
    if (openChangeRequests > 0) return 'changes_requested';
    if (!previewReadyFor(s, website)) return 'building';
    if (s.ownerApprovedAt && isPaidInFull(s)) return 'publishing';
    if (!s.ownerApprovedAt) return 'ready_to_check';
    return 'awaiting_payment';
}
