import type { FunctionReturnType } from "convex/server";

import type { api } from "@/convex/_generated/api";
import { INTAKE_QUESTIONS, type IntakeQuestionKey } from "@/lib/narrativeFromQa";
import { isOwnerApp, isUnreadAnswer, publishPolicyFor } from '@/convex/lib/ownerApp';

/** The submission row with its creator joined (submissions.getByIdWithCreator). */
export type SubmissionDoc = NonNullable<FunctionReturnType<typeof api.submissions.getByIdWithCreator>>;
/** The generated website row (generatedWebsites.getBySubmissionId), htmlUrl resolved. */
export type WebsiteDoc = NonNullable<FunctionReturnType<typeof api.generatedWebsites.getBySubmissionId>>;

/** "Sep 28, 2026" */
export function formatDate(ts: number | null | undefined): string {
    if (!ts) return "";
    return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** "Sep 28, 2026, 2:14 PM" */
export function formatDateTime(ts: number | null | undefined): string {
    if (!ts) return "";
    return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

// ── The quality checklist ─────────────────────────────────────────────────
// The same five tests the page has always run, read straight off the row.
export function checklistFor(s: SubmissionDoc): { label: string; done: boolean }[] {
    return [
        { label: `Has photos (${s.photos?.length || 0})`, done: (s.photos?.length || 0) > 0 },
        { label: "Has audio or video", done: !!(s.audioStorageId || s.videoStorageId || s.audioUrl || s.videoUrl) },
        { label: "Has a transcript", done: !!s.transcript },
        {
            label: "Business info complete",
            done: !!(s.businessName && s.businessType && s.ownerName && s.ownerPhone && s.address && s.city),
        },
        { label: "Contact info complete", done: !!(s.ownerPhone && (s.ownerEmail || s.ownerPhone)) },
    ];
}

/** Why the automatic first draft will not arrive, or null while it still can (or is no longer needed). */
export function studioDraftProblem(s: Pick<SubmissionDoc, "studioDraft" | "airtableSyncStatus" | "status"> & Partial<Pick<SubmissionDoc, "studioRound" | "transcript" | "contentSource">>, hasWebsite: boolean): string | null {
    if (hasWebsite || s.status === "rejected") return null;
    if (s.studioDraft?.status === "failed" && s.studioRound?.problem === "interview") {
        if (s.transcript?.trim()) return "The interview arrived after we stopped waiting for it. Press Enhance photos to start the first draft.";
        return isOwnerApp(s)
            ? "We couldn’t read the owner’s recorded answers, so no first draft was started. Listen to them and generate the site manually."
            : "We couldn’t read the interview, so no first draft was started. Generate the transcript again, then press Enhance photos.";
    }
    if (s.studioDraft?.status === "failed" && s.studioRound?.problem === "studio_timeout") {
        return "Studio didn’t send anything back, so no first draft was built. Press Enhance photos to try again, or generate the site manually.";
    }
    if (s.studioDraft?.status === "failed") return "The automatic first draft failed. Generate the site manually.";
    // Skipped usually means a person's site replaced the draft. With no site, a rejection or an edit stopped it.
    if (s.studioDraft?.status === "skipped") return "The automatic first draft was stopped. Generate the site manually.";
    if (s.studioDraft?.status === "waiting" && s.airtableSyncStatus === "error") {
        return "We couldn’t send this submission to Studio, so no first draft is coming. Generate the site manually.";
    }
    // Studio's callback marks the row synced. Still waiting after that means its copy could not start a build.
    if (s.studioDraft?.status === "waiting" && s.airtableSyncStatus === "synced") {
        return "Studio sent back copy we can’t use, so no first draft was built. Generate the site manually.";
    }
    return null;
}

/** An owner-app site stays hidden until its send is claimed, even one built by hand, so opening it means an email was due. */
function previewEmailUnsent(s: Pick<SubmissionDoc, "studioDraft" | "previewReadyAt" | "previewEmailSentAt"> & Partial<Pick<SubmissionDoc, "studioRound" | "contentSource" | "previewEmailFailedAt">>): boolean {
    return !!s.previewReadyAt && !s.previewEmailSentAt
        && (!!s.previewEmailFailedAt || s.studioDraft?.status === "ready" || (!!s.studioRound && isOwnerApp(s)));
}

/** How many of the owner's recorded answers we could not turn into text, once we have stopped trying. */
export function unreadRecordingsNotice(s: Pick<SubmissionDoc, "studioRound" | "ownerInterview" | "status">): string | null {
    const round = s.studioRound;
    if (s.status === "rejected" || !round || !(round.answersDoneAt || round.sentAt || round.problem)) return null;
    const unread = (s.ownerInterview ?? []).filter(isUnreadAnswer).length;
    if (!unread) return null;
    return `We couldn’t read ${unread} of the owner’s recorded answers. Listen to ${unread === 1 ? "it" : "them"} before you send the preview.`;
}

/** What the admin still has to do before the owner hears about a held website, or null. */
export function studioDraftSendNotice(
    s: Pick<SubmissionDoc, "studioDraft" | "status" | "previewHeldAt" | "previewReadyAt" | "previewEmailSentAt" | "ownerApprovedAt" | "publishPolicy" | "pricingMode" | "giveawayApplication"> & Partial<Pick<SubmissionDoc, "studioRound" | "contentSource" | "previewEmailFailedAt">>,
    published: boolean,
): string | null {
    if (published || s.status === "rejected") return null;
    // Free and publish-first orders have no Send private preview button. The admin just publishes them.
    if (publishPolicyFor(s) !== "pay_then_publish") return null;
    if (s.previewHeldAt && s.studioDraft?.status === "skipped" && (s.studioRound?.number ?? 1) > 1) {
        return "The capture was resent, and we kept the website someone had already worked on. Check it against the new capture. The owner can’t see it until you send the private preview.";
    }
    if (s.previewHeldAt) return `The ${s.studioDraft?.status === "ready" ? "first draft" : "website"} is ready for you to check. The owner hasn’t been told and can’t see it until you send the private preview.`;
    if (previewEmailUnsent(s) && !s.ownerApprovedAt) {
        return "The owner can open the preview, but the email didn’t send. Send the private preview again.";
    }
    return null;
}

// ── The owner's typed answers ─────────────────────────────────────────────

export type QaPair = { q: string; a: string };

export type IntakeRow = {
    id: string;
    q: string;
    /** Empty string = nothing stored for this question. */
    a: string;
    /** From INTAKE_QUESTIONS. A blank optional answer is ordinary; a blank
     *  required one means something went missing between the form and the row. */
    optional: boolean;
};

/** Match a stored pair back to its canonical question, accepting either the
 *  machine key or the display text.
 *
 *  This is a deliberate local copy of the rule in lib/narrativeFromQa (which
 *  keeps its matcher private), and it is safe for the same reason
 *  submitOwnerIntake's copy is: pairs are STORED with the canonical display
 *  text, so every matcher only ever sees strings straight out of
 *  INTAKE_QUESTIONS. A reworded question orphans nothing — anything that fails
 *  to match is still rendered, see buildIntakeRows. */
function normalizeQuestion(q: string): string {
    return (q ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const QUESTION_KEY_LOOKUP: ReadonlyMap<string, IntakeQuestionKey> = new Map(
    INTAKE_QUESTIONS.flatMap((entry) => [
        [normalizeQuestion(entry.q), entry.key] as const,
        [normalizeQuestion(entry.key), entry.key] as const,
    ]),
);

/**
 * Pair every canonical question with what the owner actually typed.
 *
 * Walks INTAKE_QUESTIONS rather than the stored array on purpose: blank answers
 * are never written (convex/ownerIntake normalizeQa skips them), so a question
 * the owner skipped is simply absent from the row — and an absence that renders
 * as nothing is exactly what made a dropped answer invisible in the first place.
 * Unrecognised pairs are appended rather than discarded for the same reason.
 */
export function buildIntakeRows(qa: QaPair[]): IntakeRow[] {
    const answers = new Map<IntakeQuestionKey, string>();
    const extras: IntakeRow[] = [];

    qa.forEach((pair, index) => {
        const key = QUESTION_KEY_LOOKUP.get(normalizeQuestion(pair?.q));
        if (!key) {
            extras.push({
                id: `unmatched-${index}`,
                q: pair?.q || "Unlabelled question",
                a: pair?.a || "",
                optional: false,
            });
            return;
        }
        // First non-blank wins, matching buildNarrativeFromQa and normalizeQa.
        const answer = pair?.a ?? "";
        if (answer.trim().length > 0 && !answers.has(key)) answers.set(key, answer);
    });

    const rows = INTAKE_QUESTIONS.map<IntakeRow>((question) => ({
        id: question.key,
        q: question.q,
        a: answers.get(question.key) ?? "",
        optional: !!question.optional,
    }));

    return [...rows, ...extras];
}

// ── Emails sent to the owner ──────────────────────────────────────────────

export interface ClientEmail {
    /** The /api/preview-email `type`. */
    type: string;
    label: string;
    description: string;
    /** API endpoint to POST { submissionId } to in order to (re)send this email */
    sendEndpoint?: string;
    /** Optional `type` body field forwarded to the send endpoint */
    sendType?: string;
    /** When the row records the send; most emails leave no timestamp. */
    sentAt?: number;
}

/**
 * Which emails the owner has had, as the old "Emails sent to client" page
 * listed them: inferred from the submission's status, because Convex keeps no
 * log of sent email. Where the row does record a send (the payment email's
 * sentEmailAt, the payment's paidAt) the date comes along.
 */
export function clientEmailsFor(s: SubmissionDoc): ClientEmail[] {
    const status = s.status;
    const hasCustomDomain = Boolean(s.requestedDomain);
    const list: ClientEmail[] = [];
    if (s.giveawayApplication) {
        list.push({
            type: "giveaway_received",
            label: "Giveaway application received",
            description: "Acknowledges the held slot and Off the Record's eligibility review. No payment request.",
            sentAt: s.intakeReceivedEmailSentAt,
        });
        // Only rows approved since this email existed carry the stamp, and the
        // stamp is the one honest signal that the owner actually got it.
        if (status !== "rejected" && s.giveawayApprovedEmailSentAt) list.push({
            type: "giveaway_approved",
            label: "Approved by Off the Record",
            description: "Tells the owner Off the Record approved their poster photo and that Tendso is building the free website now.",
            sentAt: s.giveawayApprovedEmailSentAt,
        });
        if (status === "rejected") list.push({
            type: "giveaway_rejected",
            label: "Giveaway application rejected",
            description: "Includes the reviewer's reason, confirms the slot was released, and explains how to fix the issue and reapply while slots remain.",
            sentAt: s.giveawayRejectedEmailSentAt,
        });
        if (s.pricingMode === "comped") list.push({
            type: "promo_free",
            label: "Your free website is live",
            description: "Shares the published website and confirms the giveaway website is free.",
        });
        return list;
    }

    if (publishPolicyFor(s) === 'pay_then_publish' && !['paid', 'completed'].includes(status)) {
        // Opening a Studio draft and emailing it are separate steps, and the row records the email.
        if (!s.previewReadyAt || previewEmailUnsent(s)) return [];
        return [{ type: 'approval', label: 'Private website preview',
            description: 'The owner signs in to check the private preview, approve it and pay before the website becomes public.',
            sentAt: s.previewEmailSentAt,
            sendEndpoint: '/api/send-website-email' }];
    }

    if (["pending_payment", "paid", "completed"].includes(status)) {
        list.push({
            type: "approval",
            label: "Website ready, with the payment link",
            description:
                "Sent when the website was deployed and shared with the client. Contains the website preview link and payment instructions.",
            sendEndpoint: "/api/send-website-email",
            sentAt: s.sentEmailAt,
        });
    }

    if (["paid", "completed"].includes(status)) {
        list.push({
            type: "payment_confirmation",
            label: "Payment confirmed",
            description: "Sent after the admin confirmed payment was received. Contains the payment confirmation and the live website link.",
            sendEndpoint: "/api/send-completed-website-email",
            sentAt: s.paidAt,
        });
    }

    // Completed-website email — available once the submission has been paid or
    // marked completed. Branches automatically based on whether a custom domain
    // is attached.
    if (["paid", "completed"].includes(status)) {
        list.push({
            type: "completed_website",
            label: hasCustomDomain ? "Website live on the custom domain" : "Website live",
            description: hasCustomDomain
                ? "Sent when the custom domain finishes provisioning. Includes the live URL and a year-1-paid renewal disclaimer for the business owner."
                : "Sent when the website is live on its own address. Contains the published link and a thank-you message.",
            sendEndpoint: "/api/send-completed-website-email",
        });
    }

    // Custom-domain-only emails: setup in progress + 30-day renewal reminder
    if (hasCustomDomain && ["paid", "completed"].includes(status)) {
        list.push({
            type: "domain_setup_progress",
            label: "Domain setup in progress",
            description:
                "Auto-sent when SSL provisioning starts. Tells the business owner the domain is registered and DNS is pointed, and that the SSL certificate is being issued by Cloudflare (2–10 min).",
            sendEndpoint: "/api/send-completed-website-email",
            sendType: "domain_setup_progress",
        });
        list.push({
            type: "domain_renewal_reminder",
            label: "Domain renewal reminder",
            description:
                "Auto-scheduled to send 30 days before the domain expires. Reminds the business owner that year 2 onwards is their responsibility.",
            sendEndpoint: "/api/send-completed-website-email",
            sendType: "domain_renewal_reminder",
        });
    }

    return list;
}
