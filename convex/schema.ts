import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';
import { affiliateSocialLinksValidator } from './lib/affiliateSocialLinks';
import { knowledgeAccessArgs } from './lib/knowledgeAccess';

// ==================== KNOWLEDGE BASE ====================
// Article body is a sequence of typed blocks (mirrors the Claude Design
// handoff content model in app/knowledge). Keep this in sync with the
// <Block> renderer in app/knowledge/_components/views.tsx.
const kbBlock = v.union(
    v.object({ t: v.literal('p'), text: v.string() }),
    v.object({ t: v.literal('h2'), text: v.string() }),
    v.object({ t: v.literal('ul'), items: v.array(v.string()) }),
    v.object({ t: v.literal('ol'), items: v.array(v.string()) }),
    v.object({ t: v.literal('callout'), kind: v.string(), text: v.string() }), // kind: "note" | "warn"
    v.object({ t: v.literal('code'), lang: v.string(), text: v.string() }),
    v.object({ t: v.literal('quote'), text: v.string(), who: v.string() }),
    v.object({ t: v.literal('image'), caption: v.string(), url: v.optional(v.string()), alt: v.optional(v.string()) }),
);

// ==================== OUTREACH TRACKER ====================
// Shared by the standalone outreach app (separate repo: tendso-outreach-tracker,
// same Convex deployment). Kept as its own namespaced module — nothing here is
// read or written by the web app.
export const outreachStatus = v.union(
    v.literal('new'),            // in the guild, nobody has touched them
    v.literal('claimed'),        // "I'm reaching out to this one" — the double-message guard
    v.literal('messaged'),       // DM/comment actually sent
    v.literal('replied'),        // they answered
    v.literal('not_interested'), // asked to be left alone / hard no
    v.literal('converted'),      // signed up
);

export const outreachChannel = v.union(
    v.literal('discord_dm'),
    v.literal('discord_channel'),
    v.literal('call'),
    v.literal('other'),
);

export default defineSchema({
    // Immutable landing receipts: never patched/deleted when admin leads change.
    landingVisitRequests: defineTable({
        phone: v.string(), caller: v.string(), createdAt: v.number(),
    }).index('by_phone_time', ['phone', 'createdAt'])
        .index('by_caller_time', ['caller', 'createdAt'])
        .index('by_time', ['createdAt']),

    // Accounts share a creators id for submissions, referrals and payouts.
    creators: defineTable({
        clerkId: v.string(),
        email: v.string(), // Required (mobile requires it)
        firstName: v.optional(v.string()), // Optional (mobile has optional)
        middleName: v.optional(v.string()),
        lastName: v.optional(v.string()),  // Optional (mobile has optional)
        phone: v.optional(v.string()),
        balance: v.optional(v.number()),   // Optional (mobile has optional)
        totalEarnings: v.optional(v.number()),
        totalWithdrawn: v.optional(v.number()),
        submissionCount: v.optional(v.number()),
        // Retired 2026-10-06: a per-creator price band that unlocked to
        // PRICE_CEILING after 5 approved submissions. Every creator now prices
        // from BASE_PRICE to PRICE_CEILING (lib/pricing.ts) and nothing reads
        // these. Kept because existing rows carry them.
        priceCeiling: v.optional(v.number()),
        priceUnlockedAt: v.optional(v.number()),
        tierChangedBy: v.optional(v.string()),
        createdAt: v.optional(v.number()),
        updatedAt: v.optional(v.number()),
        lastActiveAt: v.optional(v.number()),
        referralCode: v.optional(v.string()), // Optional (mobile has optional)
        creatorCodeChosenAt: v.optional(v.number()), // Affiliate's one-time code choice; generated fallback has no stamp.
        referredByCode: v.optional(v.string()),
        role: v.optional(v.string()),    // v.string() for cross-deploy safety (mobile uses string)
        status: v.optional(v.string()),  // v.string() for cross-deploy safety
        profileImage: v.optional(v.string()),
        wiseEmail: v.optional(v.string()),
        certifiedAt: v.optional(v.number()),     // Timestamp when admin APPROVED the creator
        quizPassedAt: v.optional(v.number()),    // Timestamp when creator passed onboarding quiz (awaiting admin approval)
        // Latest corrected profile submitted for review. The original quiz pass
        // stays intact; legacy first reviews use quizPassedAt as their episode.
        reviewSubmittedAt: v.optional(v.number()),
        rejectedAt: v.optional(v.number()),      // Timestamp when admin REJECTED the creator (mutex with certifiedAt)
        rejectionReason: v.optional(v.string()), // Optional reason shown to creator on /verification-rejected (max 500 chars enforced in mutation)
        rejectedBy: v.optional(v.string()),      // Clerk ID of admin who rejected
        isDeleted: v.optional(v.boolean()),
        deletedAt: v.optional(v.number()),
        // Admin-only extras (kept as optional, mobile doesn't have these)
        referredBy: v.optional(v.id('creators')),
        referredByName: v.optional(v.string()),
        // Mobile field-agent onboarding. Optional for existing rows and clients.
        workCity: v.optional(v.string()),
        workLatitude: v.optional(v.number()),
        workLongitude: v.optional(v.number()),
        workLocationSource: v.optional(v.union(v.literal('city'), v.literal('device'))),
        discoverySource: v.optional(v.union(
            v.literal('friend'), v.literal('facebook'), v.literal('tiktok'),
            v.literal('shop_website'), v.literal('job_post'),
        )),
        fieldAgentOnboardingRequired: v.optional(v.boolean()),
        fieldAgentOnboardingCompletedAt: v.optional(v.number()),
        payoutMethod: v.optional(v.string()),
        payoutDetails: v.optional(v.string()),
        // Affiliate-only page settings. Optional because the mobile app shares
        // this schema and existing creator rows do not carry affiliate fields.
        affiliateHandle: v.optional(v.string()),
        affiliatePhoto: v.optional(v.string()),
        affiliateDisplayName: v.optional(v.string()),
        affiliateMessage: v.optional(v.string()),
        affiliateSocialLink: v.optional(v.string()),
        affiliateSocialLinks: v.optional(affiliateSocialLinksValidator),
        affiliatePrice: v.optional(v.number()),
        // Creator program (2026-10-21, docs/v2-api-creators.md). A field agent
        // who joined through a creator's link or code: the creator, when, and
        // how it was confirmed. Drives the 5% override for 12 months.
        recruitedByCreatorId: v.optional(v.id('creators')),
        recruitedAt: v.optional(v.number()),
        recruitedVia: v.optional(v.string()), // 'code' | 'install_referrer' | 'confirmed'
        // Creator application extras (role 'affiliate'), shown to the admin
        // who approves the account. Optional: existing rows never carry them.
        creatorSocials: v.optional(v.array(v.object({ platform: v.string(), handle: v.string() }))),
        creatorAudienceSize: v.optional(v.number()),
        creatorAppliedAt: v.optional(v.number()),
    })
        // Use mobile's index names (by_clerk_id, not by_clerkId)
        .index('by_clerk_id', ['clerkId'])
        .index('by_email', ['email'])
        .index('by_referral_code', ['referralCode'])
        .index('by_affiliate_handle', ['affiliateHandle'])
        .index('by_status', ['status'])
        .index('by_recruited_by', ['recruitedByCreatorId']),

    // Permanent code ownership. Old printed/shared codes keep resolving to the
    // same creator after a rename, and stay reserved after account deletion.
    creatorCodeAliases: defineTable({
        creatorId: v.id('creators'),
        code: v.string(),
        createdAt: v.number(),
    }).index('by_code', ['code'])
        .index('by_creator', ['creatorId']),

    // Business submissions
    submissions: defineTable({
        creatorId: v.id('creators'),

        // Business info
        businessName: v.string(),
        businessType: v.string(),
        ownerName: v.string(),
        ownerPhone: v.string(),
        ownerEmail: v.optional(v.string()),
        address: v.string(),
        city: v.string(),

        // Files — mobile uses v.optional + v.string(), admin used v.union(v.id, v.string())
        // Use the looser types for cross-deploy safety
        photos: v.optional(v.array(v.string())),
        videoStorageId: v.optional(v.string()),
        audioStorageId: v.optional(v.string()),
        // R2 URLs (preferred over storage IDs for new uploads)
        videoUrl: v.optional(v.string()),
        audioUrl: v.optional(v.string()),
        transcript: v.optional(v.string()),
        transcriptionStatus: v.optional(v.string()), // Status of audio transcription
        transcriptionError: v.optional(v.string()), // Error message if Groq Whisper transcription failed
        transcriptionUpdatedAt: v.optional(v.number()), // Timestamp of last transcription generation/update

        // Extended address fields
        province: v.optional(v.string()),
        barangay: v.optional(v.string()),
        postalCode: v.optional(v.string()),
        coordinates: v.optional(v.object({ lat: v.number(), lng: v.number() })),
        businessDescription: v.optional(v.string()), // AI-generated description from transcript
        hasProducts: v.optional(v.boolean()), // Affects expected photo count (4 vs 6) and Airtable field mapping

        // Generated content
        websiteUrl: v.optional(v.string()),
        websiteCode: v.optional(v.string()),
        aiGeneratedContent: v.optional(v.any()), // AI-extracted content from transcript

        // Admin review tracking
        reviewedBy: v.optional(v.string()), // Reviewing admin or invited OTR Clerk ID
        reviewedAt: v.optional(v.number()), // Review timestamp
        // Server-stamped campaign reviewer provenance; optional for existing/mobile rows.
        giveawayReviewSource: v.optional(v.union(v.literal('otr'), v.literal('admin'))),
        rejectionReason: v.optional(v.string()),
        intakeReceivedEmailSentAt: v.optional(v.number()),
        giveawayRejectedEmailSentAt: v.optional(v.number()),
        giveawayApprovedEmailSentAt: v.optional(v.number()),
        platformFee: v.optional(v.number()), // Platform fee charged

        // Status — v.string() for cross-deploy safety (mobile uses v.string(), admin used v.union())
        // Valid values: draft, pending, submitted, in_review, approved, rejected, deployed,
        // pending_payment, paid, completed, website_generated, unpublished,
        // deposit_paid (v2: down payment received, balance due — NOT paid in
        // full; see docs/v2-api-owners.md)
        status: v.string(),

        // Payment
        amount: v.optional(v.number()),
        // Which campaign priced this sale, and which placement sent the person.
        // Both are stamped once at intake and never recomputed: `amount` above is
        // already the discounted figure, and a campaign that ends must not change
        // what somebody was quoted. See convex/ownerIntake.ts.
        campaign: v.optional(v.string()),
        source: v.optional(v.string()),
        // Resolved by the server at intake. Optional for existing orders/mobile.
        affiliateHandle: v.optional(v.string()),
        // The website's list price when the creator set their price, frozen by
        // submissions.setDomainTier. The owner's bill strikes it through beside
        // the creator's price (lib/pricing creatorDiscount). Absent on self-serve
        // orders and on sales priced before 2026-10-06, which show no strike.
        websiteListPrice: v.optional(v.number()),
        paymentReference: v.optional(v.string()),
        paidAt: v.optional(v.number()), // Timestamp
        sentEmailAt: v.optional(v.number()), // Timestamp when payment email was sent to client
        followUpEmailSentAt: v.optional(v.number()), // Timestamp of last payment follow-up email (auto or manual)
        // When the creator had Tendso email the owner a payment reminder, one
        // entry per email. lib/creatorReminders.ts limits them to one a day,
        // three in all; convex/creatorReminders.ts writes them.
        creatorRemindersAt: v.optional(v.array(v.number())),
        unpublishedAt: v.optional(v.number()), // Timestamp when website was auto-unpublished

        // Creator payout
        creatorPayout: v.optional(v.number()),
        payoutRequestedAt: v.optional(v.number()), // Timestamp
        creatorPaidAt: v.optional(v.number()), // Timestamp

        // ==================== PROMO / COMPED SITES ====================
        // A comped submission is one the business owner never paid for: the
        // creator gave the website away under the promo and still earns their
        // commission. The ONLY thing that distinguishes it from a real sale is
        // this field — `amount` still holds the list price (what the site was
        // worth) and `creatorPayout` still holds the ₱500, because the creator
        // genuinely earned it and every payout query must keep paying it.
        // Owner-intake giveaway applications are the exception: amount and
        // creatorPayout are both 0 from submission, with no field creator owed.
        //
        // v.string() rather than a union, matching `status` above: the mobile
        // app shares this schema and a union here would break its deploy the
        // moment either side adds a mode. Valid values: 'paid' | 'comped'.
        // ABSENT MEANS PAID — every row written before the promo existed, and
        // every ordinary sale after it, leaves this unset. Readers must treat
        // `undefined` as 'paid' and never as "unknown".
        pricingMode: v.optional(v.string()),
        compedBy: v.optional(v.string()),      // Admin Clerk ID who gave it away
        compedAt: v.optional(v.number()),      // Timestamp
        compedReason: v.optional(v.string()),  // Free-text note, admin-supplied

        // Airtable sync
        airtableRecordId: v.optional(v.string()),
        airtableSyncStatus: v.optional(v.string()),
        studioImageImport: v.optional(v.object({ requested: v.number(), imported: v.number() })),

        // ==================== CUSTOM DOMAIN ====================
        // Pricing tier chosen at submission time
        submissionType: v.optional(v.union(
            v.literal('standard'),              // ₱1,000 — free subdomain
            v.literal('with_custom_domain')     // ₱1,500 — includes custom domain (year 1 + setup)
        )),
        // The domain the creator picked on the review page
        requestedDomain: v.optional(v.string()),
        // Domain lifecycle (independent of submission status)
        domainStatus: v.optional(v.union(
            v.literal('not_requested'),      // Standard tier — no domain needed
            v.literal('pending_payment'),    // Awaiting business owner payment
            v.literal('registering'),        // Porkbun registration in progress
            v.literal('configuring_dns'),    // Cloudflare zone + Pages attachment
            v.literal('provisioning_ssl'),   // Waiting for SSL certificate
            v.literal('live'),               // Domain is live, serving the website
            v.literal('failed')              // Setup failed — admin review required
        )),
        domainFailureReason: v.optional(v.string()),
        // Registrar metadata
        registrarOrderId: v.optional(v.string()),
        domainExpiresAt: v.optional(v.number()),
        // Actual cost the platform paid Hostinger for this registration (PHP).
        // Used by the admin dashboard to deduct from gross earnings → net earnings.
        domainCostPHP: v.optional(v.number()),
        // Frozen owner charge for the domain add-on (0 when none). Separate
        // from domainCostPHP, which later records the registrar's actual bill.
        // Optional because existing rows and the mobile app share this schema.
        domainChargedPHP: v.optional(v.number()),
        // Cloudflare zone for this custom domain
        cloudflareZoneId: v.optional(v.string()),

        // ==================== GOOGLE DRIVE SYNC ====================
        // Folder structure (transcript, photos, video, audio) is auto-created
        // in the shared "Tendso" Drive when the admin approves the
        // submission. Status tracks the async job's lifecycle so the admin UI
        // can show progress + retry on failure.
        driveFolderId: v.optional(v.string()),
        driveFolderUrl: v.optional(v.string()),
        driveFolderCreatedAt: v.optional(v.number()),
        driveSyncStatus: v.optional(v.union(
            v.literal('pending'),
            v.literal('creating'),
            v.literal('synced'),
            v.literal('failed'),
        )),
        driveSyncError: v.optional(v.string()),

        // ==================== OWNER INTAKE (self-serve /start) ====================
        // The owner's typed interview, exactly as answered. Written only by
        // ownerIntake.submitOwnerIntake; the creator funnel records audio and
        // leaves this unset.
        //
        // This field brings an already-written but permanently dead read to life:
        // hyperagent.triggerStudioRender has always sent `qa:
        // (submission as any).interviewQa || []` to the Studio agent
        // (convex/hyperagent.ts:119) and, with nothing in the repo writing the
        // field, has always sent []. Owner rows now put the real pairs on that
        // payload — the agent already accepts them.
        //
        // Kept alongside `transcript` rather than replacing it: the three Groq
        // copy gates in app/api/generate-website/route.ts read prose, not pairs.
        interviewQa: v.optional(v.array(v.object({ q: v.string(), a: v.string() }))),
        // Where the intake came from. Absent on every creator-recorded row —
        // 'owner_intake' is the only value, and it must never change, because
        // queries and the /admin "Owner-submitted" badge filter on the literal.
        contentSource: v.optional(v.string()),
        // The browser draft's random request ID, and a hash of the details first sent with it.
        ownerIntakeRequestKey: v.optional(v.string()),
        ownerIntakeRequestFingerprint: v.optional(v.string()),
        studioDraft: v.optional(v.object({
            status: v.union(v.literal('waiting'), v.literal('queued'), v.literal('building'),
                v.literal('ready'), v.literal('failed'), v.literal('skipped')),
            attempt: v.number(),
            inputFingerprint: v.optional(v.string()),
            // The current photos have used their one automatic retry.
            retryUsed: v.optional(v.boolean()),
        })),
        // One send of a creator-app or owner-app capture that gets an automatic
        // first draft (convex/lib/studioRound.ts). Never set on /start orders.
        studioRound: v.optional(v.object({
            number: v.number(), // 1 = first send; the callback must carry the same number
            baseAttempt: v.number(), // studioDraft.attempt when the round began
            startedAt: v.number(),
            sentAt: v.optional(v.number()), // the Studio job was scheduled
            answersDoneAt: v.optional(v.number()), // the owner's recorded answers were all tried
            problem: v.optional(v.union(v.literal('interview'), v.literal('studio_timeout'))),
        })),
        // Snapshotted on new field-agent captures; absence keeps legacy publication behavior.
        publishPolicy: v.optional(v.union(v.literal('publish_first'), v.literal('pay_then_publish'))),
        // Giveaway evidence is separate from photos: each photos index is a
        // generated-site role. Optional for compatibility with the mobile app.
        giveawayApplication: v.optional(v.boolean()),
        giveawayPosterPhoto: v.optional(v.string()),
        // Frozen at intake: shared contact edits cannot erase a reservation's
        // original applicant identity and allow a second application.
        giveawayPhoneKey: v.optional(v.string()),
        giveawayEmailKey: v.optional(v.string()),

        // ==================== PROSPECT POOL (2026-06-01 — P0 schema only) ====================
        // Links a captured interview back to the source prospect row in the
        // new global prospects pool. Optional + additive — existing
        // submissions stay valid. Mutations that set this land in P2+.
        prospectId: v.optional(v.id('prospects')),
        // Links this interview back to a LEGACY Outscraper prospect — a `leads`
        // row with source === 'outscraper'. Distinct from `prospectId` above,
        // which points at the new global `prospects` pool and cannot hold a
        // leads id. Written by submissions.create/update from the
        // ?prospectLeadId= query param; consumed by submissions.submit, which
        // sets the reverse pointer leads.submissionId and marks the prospect
        // converted. Dies with the prospects-pool consolidation.
        prospectLeadId: v.optional(v.id('leads')),

        // ==================== OWNER APP v2 (2026-10-21, additive) ====================
        // A retry-safe setup reference, scoped through the signed-in owner's links.
        ownerClientDraftKey: v.optional(v.string()),
        // Shared owner setup: compare-and-set writes protect work resumed on
        // another device. Legacy drafts start at revision 0 until first write.
        ownerDraftRevision: v.optional(v.number()),
        ownerDraftRevisionRequired: v.optional(v.boolean()),
        ownerDraftUpdatedAt: v.optional(v.number()),
        ownerDraftProgress: v.optional(v.object({
            step: v.union(v.literal('details'), v.literal('setup'), v.literal('interview'), v.literal('photos'), v.literal('design'), v.literal('review')),
            questionIndex: v.optional(v.number()),
            photoIndex: v.optional(v.number()),
            how: v.optional(v.union(v.literal('self'), v.literal('friend'))),
            audioOnly: v.optional(v.boolean()),
            lang: v.optional(v.union(v.literal('en'), v.literal('tl'))),
        })),
        // Written only by convex/ownerApp.ts (contentSource 'owner_app'), the
        // build-progress contract (convex/buildProgress.ts) and the payment
        // path (convex/ownerPayments.ts + payments.creditCreatorForPayment).
        // Contract for app + pipeline: docs/v2-api-owners.md.
        //
        // Interview answers, one per question index (0-9 = the ten questions,
        // 10 = "Anything else?"). Text and/or a recording (R2 public URL).
        ownerInterview: v.optional(v.array(v.object({
            index: v.number(),
            questionEn: v.string(),
            questionTl: v.string(),
            lang: v.string(), // 'en' | 'tl'
            answerText: v.optional(v.string()),
            transcript: v.optional(v.string()), // machine text of the recording, never the owner's typing
            mediaUrl: v.optional(v.string()),
            mediaType: v.optional(v.string()), // 'video' | 'audio'
            durationSec: v.optional(v.number()),
            updatedAt: v.number(),
        }))),
        // Guided photos (index 0-9, in shot-list order) plus extras (extra: true).
        ownerShots: v.optional(v.array(v.object({
            index: v.number(),
            url: v.string(),
            label: v.optional(v.string()),
            extra: v.boolean(),
            updatedAt: v.number(),
        }))),
        // Which shot list the app used (e.g. 'barber', 'repair', 'salon').
        shotListKey: v.optional(v.string()),
        // Design choices. templateId = the design the owner picked (a template
        // code such as 'barbershop:BP'); templateIds = all picks (1-3) when the
        // picker allows several. Font and colour come later.
        templateId: v.optional(v.string()),
        templateIds: v.optional(v.array(v.string())),
        fontChoice: v.optional(v.string()),
        colorChoice: v.optional(v.string()),
        styleUpdatedAt: v.optional(v.number()),
        // Four build steps the owner watches. Set ONLY through
        // internal.buildProgress.setStep.
        buildSteps: v.optional(v.object({
            reading_interview: v.optional(v.object({
                status: v.string(), // 'pending' | 'running' | 'done' | 'failed'
                startedAt: v.optional(v.number()),
                finishedAt: v.optional(v.number()),
                updatedAt: v.number(),
                error: v.optional(v.string()),
            })),
            writing_pages: v.optional(v.object({
                status: v.string(), // 'pending' | 'running' | 'done' | 'failed'
                startedAt: v.optional(v.number()),
                finishedAt: v.optional(v.number()),
                updatedAt: v.number(),
                error: v.optional(v.string()),
            })),
            polishing_photos: v.optional(v.object({
                status: v.string(), // 'pending' | 'running' | 'done' | 'failed'
                startedAt: v.optional(v.number()),
                finishedAt: v.optional(v.number()),
                updatedAt: v.number(),
                error: v.optional(v.string()),
            })),
            building_site: v.optional(v.object({
                status: v.string(), // 'pending' | 'running' | 'done' | 'failed'
                startedAt: v.optional(v.number()),
                finishedAt: v.optional(v.number()),
                updatedAt: v.number(),
                error: v.optional(v.string()),
            })),
        })),
        buildStartedAt: v.optional(v.number()),
        previewReadyAt: v.optional(v.number()),
        // The site is waiting for an admin check, so neither the owner nor the
        // capturing creator can see it. Only studioDraft.claimPreviewSend clears this.
        previewHeldAt: v.optional(v.number()),
        // When an admin's preview email for a held site was started. Cleared if it
        // fails, which previewEmailFailedAt then records until the next send.
        previewEmailSentAt: v.optional(v.number()),
        previewEmailFailedAt: v.optional(v.number()),
        // Owner said "Looks good" on the private preview.
        ownerApprovedAt: v.optional(v.number()),
        // Money received so far, for down payments. `status` 'deposit_paid'
        // mirrors depositPaidAt-without-paidInFullAt, but these fields are the
        // source of truth (some app/api routes rewrite `status`).
        amountPaid: v.optional(v.number()),
        balanceDue: v.optional(v.number()),
        depositAmount: v.optional(v.number()),
        depositPaidAt: v.optional(v.number()),
        paidInFullAt: v.optional(v.number()),
        // Owner app invite ("Sign in with this email to see your website").
        ownerInviteSentAt: v.optional(v.number()),
        // "Your site is live" email for owner-app sites.
        ownerLiveEmailSentAt: v.optional(v.number()),
    })
        // Use mobile's index name (by_creator_id, not by_creatorId)
        .index('by_creator_id', ['creatorId'])
        .index('by_status', ['status'])
        .index('by_payoutRequested', ['payoutRequestedAt'])
        .index('by_airtable_sync', ['airtableSyncStatus'])
        .index('by_creator_status', ['creatorId', 'status'])
        .index('by_city', ['city'])
        .index('by_giveaway', ['giveawayApplication'])
        .index('by_owner_intake_request_key', ['ownerIntakeRequestKey'])
        .index('by_domainStatus', ['domainStatus']),

    // Generated websites - technical/deployment data + content (mobile branch merged websiteContent fields here)
    generatedWebsites: defineTable({
        submissionId: v.id('submissions'),
        templateName: v.optional(v.string()),
        // DEPRECATED: extractedContent and customizations are being moved to websiteContent table
        // Kept for backward compatibility during migration
        extractedContent: v.optional(v.any()),
        customizations: v.optional(v.any()),
        // Technical/build data
        htmlContent: v.optional(v.string()),
        cssContent: v.optional(v.string()),
        htmlStorageId: v.optional(v.id('_storage')),
        // The automatic app draft (convex/lib/studioRound.ts); cleared by any later save.
        // Kept here, not on the submission: the owner and creator can read that row while
        // the draft is held, and files.getUrl turns any storage ID into a link.
        studioDraftHtmlId: v.optional(v.id('_storage')),
        studioDraftReadyAt: v.optional(v.number()),
        // Publishing/deployment
        status: v.optional(v.union(v.literal('draft'), v.literal('published'))),
        publishedUrl: v.optional(v.string()),
        netlifySiteId: v.optional(v.string()), // DEPRECATED - kept for existing data
        cfPagesProjectName: v.optional(v.string()), // Cloudflare Pages project name
        publishedAt: v.optional(v.number()),
        // Set while the Worker is serving the holding page instead of the site
        // (lib/holding-page.ts). Deliberately a separate field rather than a
        // third `status` literal: `status` is a union the mobile app shares, and
        // adding a value to it would fail validation on any deploy still
        // carrying the old schema. ABSENT MEANS LIVE.
        //
        // `publishedUrl` and `cfPagesProjectName` stay set while offline — they
        // are what lets a restore land on the same Worker, same URL, same
        // attached custom domain. Do not clear them here.
        offlineAt: v.optional(v.number()),
        // Domain customization
        // NOTE: `subdomain` is DEAD — declared here but never written by any
        // code path. Left in place rather than removed so an old row keeps
        // validating; `slug` below is the field that is actually used.
        subdomain: v.optional(v.string()),
        customDomain: v.optional(v.string()),
        // The label this site is served at: <slug>.sites.tendso.com.
        // Assigned at publish and never changed afterwards — the address goes
        // in an email to the owner and onto their tarpaulin, so re-slugging a
        // live site would break a link somebody printed. Unique across the
        // table; lib/siteSlug.ts resolves collisions with a -2 suffix.
        slug: v.optional(v.string()),
        // ==================== CONTENT FIELDS (from mobile branch merge) ====================
        // Hero section
        heroTitle: v.optional(v.string()),
        heroSubtitle: v.optional(v.string()),
        heroHeadline: v.optional(v.string()),
        heroSubHeadline: v.optional(v.string()),
        heroBadgeText: v.optional(v.string()),
        heroCtaLabel: v.optional(v.string()),
        heroCtaLink: v.optional(v.string()),
        heroTestimonial: v.optional(v.string()),
        // About section
        aboutText: v.optional(v.string()),
        aboutDescription: v.optional(v.string()),
        aboutHeadline: v.optional(v.string()),
        aboutTagline: v.optional(v.string()),
        aboutTags: v.optional(v.any()),
        aboutContent: v.optional(v.string()),
        // Featured section
        featuredHeadline: v.optional(v.string()),
        featuredSubHeadline: v.optional(v.string()),
        featuredSubheadline: v.optional(v.string()),
        featuredImages: v.optional(v.any()),
        featuredProducts: v.optional(v.any()),
        // Footer/Navbar
        footerDescription: v.optional(v.string()),
        navbarHeadline: v.optional(v.string()),
        navbarCtaLabel: v.optional(v.string()),
        navbarCtaLink: v.optional(v.string()),
        navbarCtaText: v.optional(v.string()),
        navbarLinks: v.optional(v.any()),
        // Services
        servicesHeadline: v.optional(v.string()),
        servicesSubheadline: v.optional(v.string()),
        servicesDescription: v.optional(v.string()),
        // Contact
        contactCta: v.optional(v.string()),
        // Business info
        businessName: v.optional(v.string()),
        tagline: v.optional(v.string()),
        tone: v.optional(v.string()),
        // Content data
        services: v.optional(v.any()),
        images: v.optional(v.any()),
        contact: v.optional(v.any()),
        contactInfo: v.optional(v.any()),
        uniqueSellingPoints: v.optional(v.any()),
        visibility: v.optional(v.any()),
        socialLinks: v.optional(v.any()),
        // Enhanced images
        enhancedImages: v.optional(v.any()),
        // --- SEO layer (added for Tendso Studio / Hyperagent) ---
        seoTitle: v.optional(v.string()),          // title tag, ≤60 chars: "[service] in [city] | [name]"
        metaDescription: v.optional(v.string()),   // meta description, ≤155 chars
        seoKeywords: v.optional(v.any()),          // string[]
        structuredData: v.optional(v.any()),       // LocalBusiness JSON-LD object
        gbpDescription: v.optional(v.string()),    // Google Business Profile description (250–750 chars)
        imageAlt: v.optional(v.any()),             // { [enhancedImageKey]: altText }
        // Tracking
        updatedAt: v.optional(v.number()),
        airtableSyncedAt: v.optional(v.number()),
    })
        .index('by_submissionId', ['submissionId'])
        .index('by_status', ['status'])
        // Every request to a hosted site is a lookup on this index, so it is
        // the hot path for customer traffic, not an admin convenience.
        .index('by_slug', ['slug']),

    // ==================== AUDIT LOGS ====================
    auditLogs: defineTable({
        adminId: v.string(),
        action: v.string(),     // v.string() for cross-deploy safety — both apps may add new action types
        targetType: v.string(), // v.string() for cross-deploy safety
        targetId: v.string(),
        metadata: v.optional(v.any()),
        timestamp: v.number(),
    })
        .index('by_admin', ['adminId'])
        .index('by_target', ['targetType', 'targetId'])
        .index('by_action', ['action'])
        .index('by_timestamp', ['timestamp']),

    // ==================== EARNINGS ====================
    earnings: defineTable({
        creatorId: v.id('creators'),
        submissionId: v.id('submissions'),
        amount: v.number(),
        type: v.string(),   // "submission_approved" | "referral_bonus" | "lead_bonus" | "creator_override"
        status: v.string(), // "pending" | "available" | "withdrawn"
        createdAt: v.number(),
    })
        .index('by_creator', ['creatorId'])
        .index('by_submission', ['submissionId']),

    // ==================== WITHDRAWALS ====================
    withdrawals: defineTable({
        creatorId: v.id('creators'),
        amount: v.number(),
        // v.string() for cross-deploy safety — mobile has only wise_email + bank_transfer,
        // admin also has gcash + maya. String avoids union conflicts.
        payoutMethod: v.string(),
        accountDetails: v.string(),
        accountHolderName: v.optional(v.string()),
        accountNumber: v.optional(v.string()),
        bankCode: v.optional(v.string()),
        bankName: v.optional(v.string()),
        failureReason: v.optional(v.string()),
        wiseEmail: v.optional(v.string()), // Wise payout email
        wiseRecipientId: v.optional(v.string()),
        wiseTransferId: v.optional(v.string()),
        wiseTransactionId: v.optional(v.string()), // Wise API transaction ID
        wiseStatus: v.optional(v.string()), // Status from Wise API (PROCESSING, COMPLETED, etc)
        reference: v.optional(v.string()), // Unique reference for tracking
        errorMessage: v.optional(v.string()), // Error details if transfer failed
        adminNotes: v.optional(v.string()), // Admin notes for manual interventions
        status: v.union(
            v.literal('pending'),
            v.literal('processing'),
            v.literal('completed'),
            v.literal('failed')
        ),
        processedAt: v.optional(v.number()),
        transactionRef: v.optional(v.string()),
        createdAt: v.number(),
        // Status follow-up tracking (cron job polls Wise API for stalled transfers)
        lastStatusCheckAt: v.optional(v.number()),       // Last time we polled Wise API
        lastStatusEmailAt: v.optional(v.number()),       // Last time we sent a status email to creator
        wiseDetailedState: v.optional(v.string()),       // The latest detailed Wise state (e.g. "verifying", "outgoing_payment_sent")
        // Set once, the first time the cron notices this transfer has been
        // waiting on OUR funding for over a day. Its only job is to stop the
        // alert repeating — the creator-facing nag this replaced is exactly the
        // failure it exists to prevent.
        unfundedAlertAt: v.optional(v.number()),
    })
        .index('by_creator', ['creatorId'])
        .index('by_status', ['status'])
        .index('by_transactionRef', ['transactionRef']), // Mobile index

    // ==================== FIELD AGENT CALL BOOKINGS ====================
    // The 10-minute call booked on /field-agent/book. Ported from
    // vonas-hr-pipeline, which keeps the same table against the same tendso.hr
    // Google Calendar — the calendar is the shared source of truth, this table
    // only holds the claim that stops two people taking one slot here.
    //
    // The HR copy carries `leadId` and `accessToken` for its invite-link
    // prefill. Both are dropped: the lead table they point at does not exist
    // in this deployment.
    native_bookings: defineTable({
        startMs: v.number(),
        endMs: v.number(),
        name: v.string(),
        email: v.string(),
        calendarEventId: v.optional(v.string()),
        meetUrl: v.optional(v.string()),
        // 'held' is a short-lived claim (3 min, see nativeBookings.ts) taken
        // BEFORE the calendar write, so a crashed attempt reopens the slot
        // instead of burning it.
        status: v.union(
            v.literal('held'),
            v.literal('confirmed'),
            v.literal('failed'),
            v.literal('cancelled'),
        ),
        createdAt: v.number(),
        confirmedAt: v.optional(v.number()),
        // Bearer token for the Reschedule / Cancel links in the confirmation
        // email. Whoever holds it can move or cancel THIS booking and read its
        // details — which is the point: the person who booked has no account,
        // and the token arrives at the address they gave us. Optional because
        // rows created before this existed do not have one.
        manageToken: v.optional(v.string()),
        // Kept when a booking moves, so the history survives a reschedule.
        rescheduledFromMs: v.optional(v.number()),
        cancelledAt: v.optional(v.number()),
        // How long a conference actually ran in this booking's Meet room, from
        // the Meet REST API. Undefined means we have not looked; 0 means we
        // looked and nobody ever opened the room.
        //
        // WHY SECONDS AND NOT A NAME. Google records that a conference happened
        // but not who was in it — attendance reports are a Workspace feature and
        // tendso.hr is a consumer account, so `participants` comes back empty
        // even for a twelve-minute call. Duration is the whole signal we get:
        // nine seconds is somebody opening the room and leaving, ten minutes is
        // the call. It cannot tell a real conversation from an interviewer
        // sitting alone, which is why the human toggle stays the authority.
        //
        // Conference records expire after 30 days, so this has to be copied in
        // before then or the fact is gone.
        //
        // ONLY EVER GOES UP. See setConferenceSeconds: the sync re-asks about a
        // 30-day window while Google deletes the records at 30 days, so a
        // booking near that edge gets a truthful "no conference" for a call we
        // already measured. Lowering the number would throw the fact away.
        conferenceSeconds: v.optional(v.number()),
        // When we last LEARNED something about the room, not when we last
        // asked — a check that finds nothing new writes nothing at all, because
        // re-stamping every row in the window every hour is churn for a field
        // no screen reads.
        conferenceCheckedAt: v.optional(v.number()),
        // What the person who sat the call says happened. This is the AUTHORITY;
        // conferenceSeconds only proposes an answer, because a long conference
        // could be an interviewer waiting alone and a short one could be a call
        // that moved to a phone.
        attendance: v.optional(v.union(v.literal('attended'), v.literal('no_show'))),
        attendanceBy: v.optional(v.string()),
        attendanceAt: v.optional(v.number()),
        // Which system sold this call. Absent on rows written before this field
        // existed, and those are all our own page.
        //
        // WHY IT MATTERS. Three systems write 10-minute Tendso calls to the one
        // tendso.hr calendar, and only 'page' ones start life in this table: the
        // old TidyCal link and the sibling HR pipeline leave nothing behind here
        // at all. A row for one of those is ADOPTED after the call has ended, so
        // somebody can say whether anyone turned up — see adoptCalendarCall. The
        // origin is kept because the three are not interchangeable: a TidyCal
        // booking can be at an hour nobody works, and an hr_pipeline call may
        // already be accounted for in that app.
        origin: v.optional(
            v.union(
                v.literal('page'),
                v.literal('tidycal'),
                v.literal('hr_pipeline'),
                v.literal('calendar'),
            ),
        ),
    })
        .index('by_startMs', ['startMs'])
        .index('by_email', ['email'])
        .index('by_status', ['status'])
        .index('by_manageToken', ['manageToken'])
        // Adoption is keyed on the event, never the email: a quarter of the
        // people who book come back and book again.
        .index('by_calendarEventId', ['calendarEventId']),

    // Call reminders sent, one row per reminder. Keyed on the calendar event
    // rather than a booking row, because most calls on the tendso.hr calendar
    // were booked through TidyCal or the HR pipeline and have no row here until
    // after they end. The start time is part of the key so a rescheduled call
    // is reminded again for its new time. See convex/callReminders.ts.
    call_reminders: defineTable({
        calendarEventId: v.string(),
        kind: v.union(v.literal('early'), v.literal('soon')),
        startMs: v.number(),
        email: v.string(),
        sentAt: v.number(),
    }).index('by_event', ['calendarEventId']),

    // ==================== PAYOUT METHODS ====================
    payoutMethods: defineTable({
        creatorId: v.id('creators'),
        type: v.string(), // "gcash" | "maya" | "bank_transfer" | "wise_email"
        accountName: v.string(),
        accountNumber: v.string(),
        bankName: v.optional(v.string()),
        bankCode: v.optional(v.string()),
        isDefault: v.boolean(),
    })
        .index('by_creator', ['creatorId']),

    // ==================== LEADS ====================
    leads: defineTable({
        submissionId: v.optional(v.id('submissions')), // Optional — standalone leads don't need a submission
        creatorId: v.optional(v.id('creators')),        // Optional — auto-filled from submission if linked
        businessOwnerId: v.optional(v.string()),
        source: v.string(), // "website" | "qr_code" | "direct" | "outscraper" | "community"
        // Server-stamped on leads created by an agent capture. Customer
        // inquiries keep their separate, manually managed CRM pipeline.
        isCaptureShop: v.optional(v.boolean()),
        // name + phone are optional — Outscraper-scraped prospect businesses
        // use businessName + (optional) businessPhone instead. Existing
        // customer leads continue to populate these as before.
        name: v.optional(v.string()),
        phone: v.optional(v.string()),
        email: v.optional(v.string()),
        message: v.optional(v.string()),
        status: v.string(), // "new" | "contacted" | "qualified" | "converted" | "lost"
        createdAt: v.number(),
        // Admin-curated social content (mobile renders FB-style card when present)
        adminDescription: v.optional(v.string()),         // marketing copy (max 500 chars enforced in mutation)
        previewImageUrl: v.optional(v.string()),          // R2 public URL of uploaded image
        previewImageStorageKey: v.optional(v.string()),   // R2 storage key (for replace / delete)
        externalPreviewUrl: v.optional(v.string()),       // external link admin wants featured
        adminUpdatedAt: v.optional(v.number()),
        adminUpdatedBy: v.optional(v.string()),           // Clerk ID of admin who edited
        // ── Outscraper-scraped fields (populated when source === 'outscraper') ──
        businessName: v.optional(v.string()),
        businessAddress: v.optional(v.string()),
        businessCity: v.optional(v.string()),
        businessCategory: v.optional(v.string()),
        businessWebsite: v.optional(v.string()),
        businessLatitude: v.optional(v.number()),
        businessLongitude: v.optional(v.number()),
        businessRating: v.optional(v.number()),
        businessReviewCount: v.optional(v.number()),
        businessGooglePlaceId: v.optional(v.string()),    // Dedupe key — see by_place_id index
        scrapedAt: v.optional(v.number()),
        scrapedBy: v.optional(v.string()),                 // Clerk ID of admin who triggered the scrape
        // Creator-side prospect claim (informational, not exclusive).
        // Auto-cleared by the releaseStaleClaimsInternal cron after 24h.
        claimedByCreatorId: v.optional(v.id('creators')),
        claimedAt: v.optional(v.number()),
        // Community finds keep the original spotter even when an interview
        // later attributes creatorId to the field agent who captured it.
        spottedByCreatorId: v.optional(v.id('creators')),
        spottedAt: v.optional(v.number()),
        communityPhotoUrl: v.optional(v.string()),
        communityKind: v.optional(v.union(
            v.literal('food'), v.literal('sari_sari'), v.literal('beauty'),
            v.literal('repair'), v.literal('other'),
        )),
        needsWebsite: v.optional(v.boolean()),
        requestId: v.optional(v.string()),
        // Community visits are exclusive for 24h. Legacy Outscraper claims
        // retain their existing informational behavior.
        claimExpiresAt: v.optional(v.number()),

        // ==================== PROSPECT POOL MIGRATION (2026-06-01 — P0 schema only) ====================
        // Set by migration.backfillProspects when an Outscraper-source lead
        // row has been ported to the new prospects table. Idempotency key:
        // the backfill skips any lead with this set. Outscraper-source rows
        // stay in `leads` until Phase M.4 cleanup.
        migratedToProspectId: v.optional(v.id('prospects')),
    })
        .index('by_submission', ['submissionId'])
        .index('by_creator', ['creatorId'])
        .index('by_status', ['status'])
        // Outscraper dedup index — scrapeNearby checks this before inserting
        // so re-scraping the same area doesn't create duplicate leads.
        .index('by_place_id', ['businessGooglePlaceId'])
        .index('by_claimed_creator', ['claimedByCreatorId'])
        .index('by_spotter_request', ['spottedByCreatorId', 'requestId']),

    // ==================== PROSPECT POOL (2026-06-01 — P0 schema only) ====================
    // New global inventory of businesses, scraped ONCE and shared across
    // creators. Replaces creator-triggered Outscraper scraping with a
    // background-replenished pool. Schema only in P0; functions land P1+.
    // See docs/changes/WEB-PROPECT-POOL.md for the full architecture.
    prospects: defineTable({
        // Identity (dedupe layer 2 — place_id is the primary key)
        googlePlaceId: v.string(),

        // Business metadata
        businessName: v.string(),
        normalizedName: v.string(),                  // lowercase, stripped, for dedup layer 4
        category: v.string(),                        // raw Outscraper category
        categoryBucket: v.string(),                  // normalized bucket (barbershop, restaurant, ...)
        address: v.optional(v.string()),
        phone: v.optional(v.string()),
        normalizedPhone: v.optional(v.string()),     // E.164 form, for dedup layer 3
        website: v.optional(v.string()),
        latitude: v.number(),
        longitude: v.number(),
        city: v.optional(v.string()),
        country: v.string(),                         // ISO 3166-1 alpha-2 ("PH", "ID", "VN")

        // H3 spatial index (dedup layer 1 + query path)
        h3CellRes7: v.string(),                      // ~5km hex, primary search key
        h3CellRes8: v.string(),                      // ~1km hex, finer-grained subdivision
        h3CellRes9: v.string(),                      // ~400m hex, block-level

        // Outscraper-supplied metadata
        rating: v.optional(v.number()),
        reviewCount: v.optional(v.number()),

        // State machine
        state: v.union(
            v.literal('available'),
            v.literal('reserved'),
            v.literal('contacted'),
            v.literal('qualified'),
            v.literal('converted'),
            v.literal('lost'),
        ),
        stateUpdatedAt: v.number(),

        // Reservation tracking
        reservedByCreatorId: v.optional(v.id('creators')),
        reservedAt: v.optional(v.number()),
        reservationExpiresAt: v.optional(v.number()),

        // Quality scoring (0-100)
        qualityScore: v.number(),

        // Provenance
        scrapedAt: v.number(),
        lastRefreshedAt: v.number(),
        scrapeJobId: v.optional(v.string()),

        // Conversion linkage
        submissionId: v.optional(v.id('submissions')),
    })
        .index('by_place_id', ['googlePlaceId'])
        .index('by_h3_res7', ['h3CellRes7'])
        .index('by_h3_res7_and_category', ['h3CellRes7', 'categoryBucket'])
        .index('by_h3_res7_and_state', ['h3CellRes7', 'state'])
        .index('by_normalized_phone', ['normalizedPhone'])
        .index('by_state_and_reservation_expires', ['state', 'reservationExpiresAt'])
        .index('by_reserved_creator', ['reservedByCreatorId'])
        .index('by_country_and_category', ['country', 'categoryBucket']),

    // ==================== PROSPECT INVENTORY ====================
    // Per-cell+category counters used by the replenishment cron to decide
    // which cells need scraping. Atomically maintained by `adjustInventory`
    // (P2). One row per (h3CellRes7, categoryBucket).
    prospect_inventory: defineTable({
        h3CellRes7: v.string(),
        categoryBucket: v.string(),
        country: v.string(),

        availableCount: v.number(),
        reservedCount: v.number(),
        contactedCount: v.number(),
        qualifiedCount: v.number(),
        convertedCount: v.number(),
        lostCount: v.number(),

        lastScrapedAt: v.optional(v.number()),
        scrapesAttempted: v.number(),
        lastScrapeJobId: v.optional(v.string()),

        minAvailableThreshold: v.number(),

        updatedAt: v.number(),
    })
        .index('by_h3_and_category', ['h3CellRes7', 'categoryBucket'])
        .index('by_country_and_category_and_available', ['country', 'categoryBucket', 'availableCount']),

    // ==================== SCRAPE HISTORY ====================
    // Audit log for every Outscraper job — used for cost tracking, debugging,
    // and the cap-detection logic that triggers cell subdivision (P5).
    scrape_history: defineTable({
        jobId: v.string(),
        h3CellRes7: v.string(),
        h3CellRes8: v.optional(v.string()),
        categoryBucket: v.string(),
        country: v.string(),

        outscraperQuery: v.string(),
        outscraperCoordinates: v.string(),
        outscraperZoom: v.number(),
        outscraperLimit: v.number(),

        outscraperJobId: v.optional(v.string()),
        status: v.union(
            v.literal('pending'),
            v.literal('running'),
            v.literal('completed'),
            v.literal('failed'),
        ),

        rawResultCount: v.optional(v.number()),
        insertedCount: v.optional(v.number()),
        dedupedCount: v.optional(v.number()),
        hitLimitCap: v.optional(v.boolean()),

        estimatedCost: v.optional(v.number()),
        errorMessage: v.optional(v.string()),

        startedAt: v.number(),
        completedAt: v.optional(v.number()),
    })
        .index('by_job_id', ['jobId'])
        .index('by_outscraper_job_id', ['outscraperJobId'])
        .index('by_h3_and_category', ['h3CellRes7', 'categoryBucket'])
        .index('by_status_and_started', ['status', 'startedAt']),

    // ==================== CATEGORY LOCALES ====================
    // Per-country, per-category config: Outscraper search synonyms, the
    // "low" threshold that triggers replenishment, and the quality-score
    // weights used by computeQualityScore. Seeded manually after deploy.
    category_locales: defineTable({
        country: v.string(),
        categoryBucket: v.string(),
        displayName: v.string(),
        outscraperQueries: v.array(v.string()),
        minAvailableThreshold: v.number(),
        scoringWeights: v.object({
            hasWebsite: v.number(),
            hasPhone: v.number(),
            reviewCountMultiplier: v.number(),
            minRating: v.number(),
        }),
        enabled: v.boolean(),
    })
        .index('by_country_and_bucket', ['country', 'categoryBucket'])
        .index('by_country_and_enabled', ['country', 'enabled']),

    // ==================== LEAD NOTES ====================
    leadNotes: defineTable({
        leadId: v.id('leads'),
        creatorId: v.id('creators'),
        content: v.string(),
        createdAt: v.number(),
    })
        .index('by_lead', ['leadId']),

    // ==================== NOTIFICATIONS ====================
    notifications: defineTable({
        creatorId: v.id('creators'),
        type: v.string(), // Cross-deploy safe — mobile may add new notification types
        title: v.string(),
        body: v.string(),
        data: v.optional(v.any()),
        read: v.boolean(),
        sentAt: v.number(),
    })
        .index('by_creator', ['creatorId'])
        .index('by_creator_unread', ['creatorId', 'read']),

    // ==================== ANNOUNCEMENTS ====================
    // One row per broadcast an admin sends. Exists for the audit trail — a
    // broadcast cannot be recalled, so "what went out, to whom, and who sent
    // it" has to survive the request that sent it.
    announcements: defineTable({
        title: v.string(),
        body: v.string(),
        audience: v.string(),            // AudienceKey from lib/announcements/audience.ts
        recipientCount: v.number(),      // resolved at send time, not re-derived later
        status: v.string(),              // 'sending' | 'sent' | 'failed'
        sentBy: v.string(),              // admin clerkId
        createdAt: v.number(),
        completedAt: v.optional(v.number()),
        emailsSent: v.optional(v.number()),
        emailsFailed: v.optional(v.number()),
    })
        .index('by_createdAt', ['createdAt']),

    // Owner visits are private dispatch requests, separate from community finds.
    ownerVisitRequests: defineTable({
        ownerId: v.id('businessOwners'), submissionId: v.optional(v.id('submissions')),
        requestKey: v.string(), shopName: v.string(), ownerName: v.string(), phone: v.string(), email: v.optional(v.string()),
        address: v.string(), city: v.string(), coordinates: v.object({ lat: v.number(), lng: v.number() }), preferredWhen: v.string(),
        status: v.union(v.literal('requested'), v.literal('assigned'), v.literal('confirmed'), v.literal('completed'), v.literal('cancelled')),
        assignedAgentId: v.optional(v.id('creators')), scheduledAt: v.optional(v.number()), adminNote: v.optional(v.string()),
        agentNote: v.optional(v.string()), declineReason: v.optional(v.string()), cancellationReason: v.optional(v.string()),
        assignedAt: v.optional(v.number()), acceptedAt: v.optional(v.number()), completedAt: v.optional(v.number()), cancelledAt: v.optional(v.number()),
        createdAt: v.number(), updatedAt: v.number(), revision: v.number(),
    }).index('by_owner', ['ownerId']).index('by_owner_request', ['ownerId', 'requestKey'])
        .index('by_status', ['status']).index('by_agent', ['assignedAgentId']),
    ownerVisitEvents: defineTable({
        ownerId: v.id('businessOwners'), visitRequestId: v.id('ownerVisitRequests'), type: v.string(), title: v.string(), body: v.string(),
        createdAt: v.number(), dedupeKey: v.string(),
    }).index('by_owner', ['ownerId']).index('by_visit', ['visitRequestId']).index('by_dedupe', ['dedupeKey']),
    ownerNotificationReads: defineTable({ ownerId: v.id('businessOwners'), eventKey: v.string(), readAt: v.number() })
        .index('by_owner', ['ownerId']).index('by_owner_event', ['ownerId', 'eventKey']),
    ownerSiteEvents: defineTable({ ownerId: v.id('businessOwners'), submissionId: v.id('submissions'), eventKey: v.string(),
        type: v.string(), title: v.string(), body: v.string(), createdAt: v.number() })
        .index('by_owner', ['ownerId']).index('by_owner_event', ['ownerId', 'eventKey']),
    ownerPushTokens: defineTable({ ownerId: v.id('businessOwners'), token: v.string(), platform: v.string(), active: v.boolean() })
        .index('by_owner', ['ownerId']).index('by_token', ['token']),

    // ==================== PUSH TOKENS ====================
    pushTokens: defineTable({
        creatorId: v.id('creators'),
        token: v.string(),
        platform: v.string(), // "ios" | "android" | "web"
        active: v.boolean(),
    })
        .index('by_creator', ['creatorId'])
        .index('by_token', ['token']),

    // ==================== CREATOR ATTRIBUTION ====================
    // One row per visit to a creator's link (/a/<handle> = 'shop',
    // /a/<handle>/earn = 'earn'). ipHash is a salted SHA-256 of the visitor's
    // IP (ATTRIBUTION_IP_SALT); the raw IP is never stored. Used only to ASK
    // "Did <name> send you?" — never to attribute on its own.
    attributionClicks: defineTable({
        creatorId: v.id('creators'),
        handle: v.string(),
        kind: v.union(v.literal('shop'), v.literal('earn')),
        cookieId: v.optional(v.string()),
        ipHash: v.optional(v.string()),
        userAgent: v.optional(v.string()),
        channel: v.optional(v.string()), // 'web' | 'http'
        createdAt: v.number(),
    })
        .index('by_creator_kind', ['creatorId', 'kind'])
        .index('by_cookie', ['cookieId', 'createdAt'])
        .index('by_ip_hash', ['ipHash', 'createdAt']),

    // A signed-in person's confirmed answer to "who sent you?". First claim
    // wins. For a field agent it also sets creators.recruitedByCreatorId (see
    // convex/lib/creatorRecruits.ts); for an owner it pre-fills the code.
    creatorAttributions: defineTable({
        clerkId: v.string(),
        creatorId: v.id('creators'),
        handle: v.string(),
        kind: v.union(v.literal('agent'), v.literal('owner')),
        source: v.union(v.literal('install_referrer'), v.literal('confirmed'), v.literal('code')),
        // 'pending' until a field agent's account exists; 'applied' once linked;
        // 'not_applied' when the link was refused (reason says why).
        status: v.string(),
        reason: v.optional(v.string()),
        createdAt: v.number(),
        appliedAt: v.optional(v.number()),
    })
        .index('by_clerk_id', ['clerkId'])
        .index('by_creator_kind', ['creatorId', 'kind']),

    // ==================== REFERRALS ====================
    referrals: defineTable({
        referrerId: v.id('creators'),
        referredId: v.id('creators'),
        referralCode: v.string(),
        status: v.string(), // "pending" | "qualified" | "paid"
        bonusAmount: v.optional(v.number()),
        qualifiedAt: v.optional(v.number()),
        paidAt: v.optional(v.number()),
        createdAt: v.number(),
    })
        .index('by_referrer', ['referrerId'])
        .index('by_referred', ['referredId'])
        .index('by_status', ['status']),

    // ==================== ANALYTICS ====================
    analytics: defineTable({
        creatorId: v.id('creators'),
        period: v.string(), // "2026-02" for monthly, "2026-02-17" for daily
        periodType: v.union(v.literal('daily'), v.literal('monthly')),
        submissionsCount: v.number(),
        approvedCount: v.number(),
        rejectedCount: v.number(),
        leadsGenerated: v.number(),
        earningsTotal: v.number(),
        websitesLive: v.number(),
        referralsCount: v.number(),
        updatedAt: v.number(),
    })
        .index('by_creator_period', ['creatorId', 'periodType', 'period'])
        .index('by_period', ['periodType', 'period']),

    // ==================== WEBSITE ANALYTICS ====================
    websiteAnalytics: defineTable({
        submissionId: v.id('submissions'),
        date: v.string(), // "2026-02-17"
        pageViews: v.number(),
        uniqueVisitors: v.number(),
        contactClicks: v.number(),
        whatsappClicks: v.number(),
        phoneClicks: v.number(),
        formSubmissions: v.number(),
        updatedAt: v.number(),
    })
        .index('by_submission_date', ['submissionId', 'date'])
        .index('by_date', ['date']),

    // ==================== SETTINGS ====================
    settings: defineTable({
        key: v.string(),
        value: v.any(),
        description: v.optional(v.string()),
        updatedAt: v.number(),
        updatedBy: v.optional(v.string()),
    })
        .index('by_key', ['key']),

    // Website content - all editable content with proper typing
    websiteContent: defineTable({
        websiteId: v.optional(v.id('generatedWebsites')),
        submissionId: v.optional(v.id('submissions')), // Legacy field

        // ==================== BUSINESS INFO ====================
        businessName: v.string(),
        tagline: v.optional(v.string()),
        aboutText: v.optional(v.string()),
        tone: v.optional(v.string()),

        // ==================== HERO SECTION ====================
        heroHeadline: v.optional(v.string()),
        heroSubheadline: v.optional(v.string()),
        heroBadgeText: v.optional(v.string()),
        heroTestimonial: v.optional(v.string()),
        heroCtaLabel: v.optional(v.string()),
        heroCtaLink: v.optional(v.string()),

        // ==================== ABOUT SECTION ====================
        aboutHeadline: v.optional(v.string()),
        aboutDescription: v.optional(v.string()),
        aboutTagline: v.optional(v.string()), // Section title for style 3
        aboutTags: v.optional(v.array(v.string())), // Iterable tags for style 3
        uniqueSellingPoints: v.optional(v.array(v.string())),

        // ==================== SERVICES SECTION ====================
        servicesHeadline: v.optional(v.string()),
        servicesSubheadline: v.optional(v.string()),
        services: v.optional(v.array(v.object({
            name: v.string(),
            description: v.string(),
            icon: v.optional(v.string()),
        }))),

        // ==================== FEATURED SECTION ====================
        featuredHeadline: v.optional(v.string()),
        featuredSubheadline: v.optional(v.string()),
        featuredProducts: v.optional(v.array(v.object({
            title: v.string(),
            description: v.string(),
            image: v.optional(v.string()),
            tags: v.optional(v.array(v.string())),
            testimonial: v.optional(v.object({
                quote: v.string(),
                author: v.string(),
                avatar: v.optional(v.string()),
            })),
        }))),
        featuredImages: v.optional(v.array(v.string())), // For style 3 gallery
        featuredCtaText: v.optional(v.string()), // CTA button text for style 4
        featuredCtaLink: v.optional(v.string()), // CTA button link for style 4

        // ==================== CONTACT INFO ====================
        contact: v.optional(v.object({
            email: v.string(),
            phone: v.string(),
            address: v.optional(v.string()),
            whatsapp: v.optional(v.string()),
            messenger: v.optional(v.string()),
        })),

        // ==================== FOOTER ====================
        footerDescription: v.optional(v.string()),
        socialLinks: v.optional(v.array(v.object({
            platform: v.string(),
            url: v.string(),
        }))),

        // ==================== NAVIGATION ====================
        navbarLinks: v.optional(v.array(v.object({
            label: v.string(),
            href: v.string(),
        }))),
        navbarCtaText: v.optional(v.string()),
        navbarCtaLink: v.optional(v.string()),
        navbarHeadline: v.optional(v.string()), // For style 4

        // ==================== IMAGES ====================
        images: v.optional(v.object({
            hero: v.optional(v.array(v.string())),
            about: v.optional(v.array(v.string())),
            services: v.optional(v.array(v.string())),
            featured: v.optional(v.array(v.string())),
            gallery: v.optional(v.array(v.string())),
        })),

        // ==================== VISIBILITY SETTINGS ====================
        visibility: v.optional(v.object({
            navbar: v.optional(v.boolean()),
            navbarHeadline: v.optional(v.boolean()), // For style 4
            heroSection: v.optional(v.boolean()),
            heroHeadline: v.optional(v.boolean()),
            heroTagline: v.optional(v.boolean()),
            heroDescription: v.optional(v.boolean()),
            heroTestimonial: v.optional(v.boolean()),
            heroButton: v.optional(v.boolean()),
            heroImage: v.optional(v.boolean()),
            aboutSection: v.optional(v.boolean()),
            aboutBadge: v.optional(v.boolean()),
            aboutHeadline: v.optional(v.boolean()),
            aboutDescription: v.optional(v.boolean()),
            aboutImages: v.optional(v.boolean()),
            aboutTagline: v.optional(v.boolean()),
            aboutTags: v.optional(v.boolean()),
            servicesSection: v.optional(v.boolean()),
            servicesBadge: v.optional(v.boolean()),
            servicesHeadline: v.optional(v.boolean()),
            servicesSubheadline: v.optional(v.boolean()),
            servicesImage: v.optional(v.boolean()),
            servicesList: v.optional(v.boolean()),
            featuredSection: v.optional(v.boolean()),
            featuredHeadline: v.optional(v.boolean()),
            featuredSubheadline: v.optional(v.boolean()),
            featuredProducts: v.optional(v.boolean()),
            featuredImages: v.optional(v.boolean()), // For style 3 gallery
            footerSection: v.optional(v.boolean()),
            footerBadge: v.optional(v.boolean()),
            footerHeadline: v.optional(v.boolean()),
            footerDescription: v.optional(v.boolean()),
            footerContact: v.optional(v.boolean()),
            footerSocial: v.optional(v.boolean()),
            // ── New generic-template block keys (PageA…PageE read these) ──
            gallerySection: v.optional(v.boolean()),
            contactSection: v.optional(v.boolean()),
            trustBlock: v.optional(v.boolean()),
            whyUsBlock: v.optional(v.boolean()),
            howItWorksBlock: v.optional(v.boolean()),
            testimonialsBlock: v.optional(v.boolean()),
            faqBlock: v.optional(v.boolean()),
            serviceAreaBlock: v.optional(v.boolean()),
            credentialsBlock: v.optional(v.boolean()),
            locationBlock: v.optional(v.boolean()),
            ctaBandBlock: v.optional(v.boolean()),
            clickToMessage: v.optional(v.boolean()),
            scrollTopButton: v.optional(v.boolean()),
        })),

        // ==================== CUSTOMIZATIONS (STYLES) ====================
        customizations: v.optional(v.object({
            heroStyle: v.optional(v.string()),
            aboutStyle: v.optional(v.string()),
            servicesStyle: v.optional(v.string()),
            galleryStyle: v.optional(v.string()),
            contactStyle: v.optional(v.string()),
            // Legacy fields for backward compat
            navbarStyle: v.optional(v.string()),
            featuredStyle: v.optional(v.string()),
            footerStyle: v.optional(v.string()),
            colorScheme: v.optional(v.string()),
            fontPairing: v.optional(v.string()),
        })),

        // ==================== LEGACY FIELDS ====================
        enhancedImages: v.optional(v.any()),
        contactCta: v.optional(v.string()),
        servicesDescription: v.optional(v.string()),
        heroSubHeadline: v.optional(v.string()),
        airtableSyncedAt: v.optional(v.number()),

        // ==================== METADATA ====================
        updatedAt: v.number(),
    })
        .index('by_websiteId', ['websiteId'])
        .index('by_submissionId', ['submissionId']),

    // ==================== PAYMENT TOKENS ====================
    // Cryptographic tokens for secure payment links (one-time use, expiring)
    // ==================== BUSINESS OWNER PORTAL (Phase 1 — additive) ====================
    // Owners are a SEPARATE audience from creators (different table, passwordless
    // Clerk magic-link). See docs/changes/OWNER-PORTAL-PRICING-PLAN.md §1.1.
    businessOwners: defineTable({
        clerkId: v.string(),                 // Clerk user id (passwordless / magic-link)
        email: v.string(),                   // verified email — the identity anchor
        name: v.optional(v.string()),
        phone: v.optional(v.string()),
        createdAt: v.number(),
    })
        .index('by_clerk_id', ['clerkId'])
        .index('by_email', ['email']),

    // Links an owner to the website(s) they've claimed. One owner → many sites.
    websiteOwnerships: defineTable({
        businessOwnerId: v.id('businessOwners'),
        submissionId: v.id('submissions'),
        role: v.string(),                    // "owner" (room for "manager" later)
        claimedAt: v.number(),
    })
        .index('by_owner', ['businessOwnerId'])
        .index('by_submission', ['submissionId']),

    // Single-use claim tokens carried by the "Edit my website" email button.
    // Mirrors the paymentTokens pattern (64-char hex, expiry, status).
    ownerClaimTokens: defineTable({
        submissionId: v.id('submissions'),
        token: v.string(),                   // 64-char hex (lib/ownerClaim.generateClaimToken)
        email: v.string(),                   // the on-file ownerEmail this token was issued to
        status: v.union(
            v.literal('pending'),
            v.literal('consumed'),
            v.literal('expired'),
            v.literal('cancelled'),
        ),
        createdAt: v.number(),
        expiresAt: v.number(),               // createdAt + 7 days
        consumedAt: v.optional(v.number()),
    })
        .index('by_token', ['token'])
        .index('by_submission', ['submissionId']),

    // Development-only payment practice. Never read by real money or payout flows.
    paymentSimulatorSessions: defineTable({
        ownerId: v.id('businessOwners'),
        submissionId: v.id('submissions'),
        total: v.number(),
        amountPaid: v.number(),
        revision: v.number(),
        attempt: v.number(),
        referenceCode: v.string(),
        requestStatus: v.union(v.literal('open'), v.literal('expired'), v.literal('paid')),
        reviewStatus: v.union(v.literal('none'), v.literal('needs_review'), v.literal('approved')),
        pendingReview: v.union(v.null(), v.object({
            receiptId: v.string(), amount: v.number(), kind: v.union(v.literal('full'), v.literal('deposit'), v.literal('balance')),
        })),
        lastReceipt: v.union(v.null(), v.object({
            receiptId: v.string(), amount: v.number(), kind: v.union(v.literal('full'), v.literal('deposit'), v.literal('balance')),
        })),
        events: v.array(v.object({
            id: v.string(),
            action: v.string(),
            outcome: v.union(v.literal('applied'), v.literal('needs_review'), v.literal('duplicate'), v.literal('expired'), v.literal('renewed'), v.literal('reset')),
            amount: v.union(v.number(), v.null()),
            createdAt: v.number(),
            message: v.string(),
        })),
        requests: v.array(v.object({ requestId: v.string(), fingerprint: v.string() })),
        createdAt: v.number(),
        updatedAt: v.number(),
    }).index('by_owner_submission', ['ownerId', 'submissionId']),

    paymentTokens: defineTable({
        submissionId: v.id('submissions'),
        token: v.string(),                              // 64-char hex token (32 random bytes)
        referenceCode: v.string(),                      // ND-XXXX-YYYY format
        amount: v.number(),                             // PHP amount expected
        
        status: v.union(
            v.literal('pending'),                       // Created, not used
            v.literal('paid'),                          // Payment received
            v.literal('expired'),                       // Expired without payment
            v.literal('cancelled')                      // Admin cancelled
        ),
        
        createdAt: v.number(),
        expiresAt: v.number(),                          // 30 days from creation
        usedAt: v.optional(v.number()),                 // When token was consumed
        
        emailSentAt: v.optional(v.number()),            // When payment link email was sent
        paymentReceivedAt: v.optional(v.number()),      // When payment confirmed
        
        wiseTransactionId: v.optional(v.string()),      // Wise transaction ID when paid
        adminNotes: v.optional(v.string()),

        // ---- v2 (additive). Absent kind = a legacy whole-order token ('full').
        kind: v.optional(v.string()),                   // 'full' | 'deposit' | 'balance'
        provider: v.optional(v.string()),               // who settled it: 'wise' | 'xendit' | 'manual'
        paidAmount: v.optional(v.number()),             // amount the provider reported
        externalPaymentId: v.optional(v.string()),      // provider's payment/invoice id
        xenditInvoiceId: v.optional(v.string()),
        xenditInvoiceUrl: v.optional(v.string()),
        xenditExpiresAt: v.optional(v.number()),
        xenditCheckoutAttempt: v.optional(v.string()),
        xenditCheckoutStartedAt: v.optional(v.number()),
        xenditCheckoutState: v.optional(v.union(v.literal('creating'), v.literal('uncertain'))),
        createdBy: v.optional(v.string()),              // 'owner:<id>' | 'admin:<clerk>' | 'creator:<id>'
    })
        .index('by_token', ['token'])
        .index('by_reference', ['referenceCode'])
        .index('by_submissionId', ['submissionId'])
        .index('by_status', ['status'])
        .index('by_expiresAt', ['expiresAt']),

    // ==================== OWNER APP v2: CHANGE REQUESTS ====================
    // "Ask for a change" on the private preview (owner app) — shown on the
    // admin submission page. status: 'open' | 'done' | 'dismissed'.
    changeRequests: defineTable({
        submissionId: v.id('submissions'),
        text: v.string(),
        status: v.string(),
        requestedBy: v.string(),           // 'owner:<businessOwnerId>'
        createdAt: v.number(),
        resolvedAt: v.optional(v.number()),
        resolvedBy: v.optional(v.string()),
        adminNote: v.optional(v.string()),
    })
        .index('by_submission', ['submissionId'])
        .index('by_status', ['status']),

    // ==================== OWNER APP v2: INVITES ====================
    // A field agent's sale with an owner email: the owner is invited to sign
    // in with that email; owners.ensure links the site on first sign-in.
    ownerInvites: defineTable({
        email: v.string(),                 // normalized (trim + lowercase)
        submissionId: v.id('submissions'),
        createdAt: v.number(),
        emailSentAt: v.optional(v.number()),
        linkedAt: v.optional(v.number()),
        businessOwnerId: v.optional(v.id('businessOwners')),
    })
        .index('by_email', ['email'])
        .index('by_submission', ['submissionId']),

    // ==================== RATE LIMITS (from mobile) ====================
    rateLimits: defineTable({
        key: v.string(),
        count: v.number(),
        windowStart: v.number(),
    })
        .index('by_key', ['key']),

    // ==================== OWNER INTAKE THROTTLE (self-serve /start) ====================
    // Fixed-window counters for ownerIntake.submitOwnerIntake — the one mutation
    // on this deployment a stranger can call, and the one whose every success
    // spends money (a paid Hyperagent render, plus a row that
    // submissions.getAllWithCreator re-reads on every /admin load). Read,
    // checked and incremented inside that mutation's own transaction, so two
    // concurrent calls can never both see the same count.
    //
    // Deliberately NOT the shared `rateLimits` table above: knowledgeTraining's
    // two reset mutations read that table with an unbounded `.collect()`, and a
    // row per submitter would walk them toward exactly the document-read limit
    // this throttle exists to keep /admin away from.
    ownerIntakeThrottle: defineTable({
        // 'global' (the platform-wide ceiling / kill switch) or a per-submitter
        // scope — 'email:<normalized>' / 'phone:<last 10 digits>'. See the
        // scope-key builders in convex/ownerIntake.ts for the normalization.
        key: v.string(),
        count: v.number(),      // successes inside the current window
        windowStart: v.number(), // first success of the window; the window rolls from here
    })
        .index('by_key', ['key']),

    // ==================== KNOWLEDGE BASE — CATEGORIES ====================
    // Browse-by-topic groupings. `workspace` splits the public customer Help
    // Center ("help") from the gated internal field-agent Wiki ("wiki").
    // `icon` is an icon-name string resolved by app/knowledge Icon component;
    // `hue` is one of clay|sage|indigo|slate|amber|plum (chip color).
    knowledgeCategories: defineTable({
        ...knowledgeAccessArgs,
        slug: v.string(),
        title: v.string(),
        description: v.string(),
        icon: v.string(),
        hue: v.string(),
        workspace: v.union(v.literal('help'), v.literal('wiki')),
        order: v.optional(v.number()),
    })
        .index('by_slug', ['slug'])
        .index('by_workspace', ['workspace']),

    // ==================== KNOWLEDGE BASE — ARTICLES ====================
    knowledgeArticles: defineTable({
        ...knowledgeAccessArgs,
        slug: v.string(),
        title: v.string(),
        summary: v.string(),
        categoryId: v.id('knowledgeCategories'),
        workspace: v.union(v.literal('help'), v.literal('wiki')),
        body: v.array(kbBlock),
        keywords: v.array(v.string()),
        author: v.string(),
        readMin: v.number(),
        popular: v.optional(v.boolean()),
        status: v.union(v.literal('draft'), v.literal('published')),
        // Origin of the article. "article" = full hand-written/seeded doc;
        // "qa" = an admin-trained Q&A (paste-a-question → AI-drafted answer),
        // see docs/changes/ADMIN-KB-TRAINING-PLAN.md. Both are embedded + retrieved
        // identically by the RAG; this flag is only for admin display / filtering.
        source: v.optional(v.string()),
        createdAt: v.number(),
        updatedAt: v.number(),
        // Article-helpfulness counters (incremented by recordFeedback)
        helpfulYes: v.optional(v.number()),
        helpfulNo: v.optional(v.number()),
        // RAG: Gemini text-embedding-004 → 768-dim vector. Optional so articles
        // are insertable before the embedding backfill runs.
        embedding: v.optional(v.array(v.float64())),
        embeddingUpdatedAt: v.optional(v.number()),
    })
        .index('by_slug', ['slug'])
        .index('by_workspace_status', ['workspace', 'status'])
        .index('by_category', ['categoryId'])
        // Vector search filters on `workspace` only (Convex allows equality on a
        // single filter field). `status` is intentionally NOT a filter field —
        // drafts can surface in raw hits and are dropped by the load-bearing
        // `status === 'published'` post-filter in convex/knowledgeAI.ts.
        .vectorIndex('by_embedding', {
            vectorField: 'embedding',
            dimensions: 768,
            filterFields: ['workspace'],
        }),

    // ==================== KNOWLEDGE BASE — FAQS ====================
    knowledgeFaqs: defineTable({
        ...knowledgeAccessArgs,
        workspace: v.union(v.literal('help'), v.literal('wiki')),
        question: v.string(),
        answer: v.string(),
        linkArticleSlug: v.optional(v.string()),
        order: v.optional(v.number()),
    })
        .index('by_workspace', ['workspace']),

    // ==================== AI KEY POOL (BYOK) ====================
    // Creators contribute their OWN free Google Gemini API keys (~500 req/day
    // each). The RAG action rotates across the active pool so the platform pays
    // nothing and scales with the creator base. Keys are server-only — never
    // returned to the client (queries mask them). `cooldownUntil` backs off a
    // key that hit its daily quota; `active=false` retires an invalid key.
    aiKeys: defineTable({
        provider: v.string(),                 // "gemini"
        key: v.string(),                       // raw API key (server-only)
        creatorId: v.optional(v.id('creators')),
        label: v.optional(v.string()),         // masked tail for display, e.g. "…aF3k"
        active: v.boolean(),
        lastUsedAt: v.optional(v.number()),
        failureCount: v.optional(v.number()),
        cooldownUntil: v.optional(v.number()), // quota backoff (skip until this time)
        createdAt: v.number(),
    })
        .index('by_provider_active', ['provider', 'active'])
        .index('by_creator', ['creatorId']),

    // ==================== KNOWLEDGE BASE — AI QUERY LOG ====================
    // Every grounded AI answer (web search box, landing ChatBot, Discord /ask)
    // is logged here for analytics + content-gap discovery.
    knowledgeQueries: defineTable({
        ...knowledgeAccessArgs,
        source: v.union(v.literal('web'), v.literal('discord'), v.literal('chatbot')),
        workspace: v.union(v.literal('help'), v.literal('wiki')),
        query: v.string(),
        answer: v.string(),
        sourceArticleIds: v.array(v.id('knowledgeArticles')),
        userId: v.optional(v.string()),        // Clerk subject, when signed in
        discordUserId: v.optional(v.string()),
        // Whether the AI could ground an answer. false = a content gap the admin
        // can fill from the "train AI" page (turn the unanswered question into a Q&A).
        grounded: v.optional(v.boolean()),
        createdAt: v.number(),
    })
        .index('by_source', ['source'])
        .index('by_createdAt', ['createdAt']),

    // ==================== KNOWLEDGE TRAINING JOBS ====================
    // One row per pasted question. The admin "Train AI" page enqueues these
    // (fast mutation) and the scheduler processes them one at a time server-side,
    // so a large batch can't time out the client action ("Connection lost").
    knowledgeTrainingJobs: defineTable({
        ...knowledgeAccessArgs,
        question: v.string(),
        workspace: v.union(v.literal('help'), v.literal('wiki')),
        categorySlug: v.optional(v.string()),
        status: v.string(),                 // 'queued' | 'processing' | 'done' | 'error'
        grounded: v.optional(v.boolean()),  // set when processed
        answer: v.optional(v.string()),     // the drafted answer (for the UI)
        error: v.optional(v.string()),
        batchId: v.string(),                // groups a paste; lets the UI show batch progress
        createdAt: v.number(),
        updatedAt: v.number(),
    })
        .index('by_status', ['status'])
        .index('by_batch', ['batchId'])
        .index('by_createdAt', ['createdAt']),

    // ==================== ESCALATIONS (Discord human-in-the-loop) ====================
    // When the KB agent can't answer a web/chat question (retrieval found no genuine
    // match), it is escalated to a role-scoped Discord channel: the bot posts the
    // question and opens a thread; a team member replies in that thread; a cron polls
    // the thread, turns the reply into a KB Q&A (knowledgeTraining.saveTrainedQA), and
    // notifies the original asker if they were signed in. Discord is ONLY the team's
    // answer surface — the asker is a web/mobile user, delivered back via notifications.
    escalations: defineTable({
        ...knowledgeAccessArgs,
        question: v.string(),
        normalizedQuestion: v.string(), // lowercased/trimmed dedup key
        workspace: v.union(v.literal('help'), v.literal('wiki')),
        askerUserId: v.optional(v.string()), // Clerk subject for deliver-back; absent = anonymous
        status: v.union(
            v.literal('pending'), // posted to Discord, awaiting a human reply
            v.literal('answered'), // a team member replied; captured
            v.literal('learned'), // turned into a KB Q&A article
            v.literal('delivered'), // asker notified (or n/a for anonymous)
            v.literal('expired'), // no answer within the window — stop polling
            v.literal('error'),
        ),
        // Discord references (set once posted).
        discordChannelId: v.optional(v.string()),
        discordMessageId: v.optional(v.string()),
        discordThreadId: v.optional(v.string()),
        // The captured human answer.
        answer: v.optional(v.string()),
        answeredBy: v.optional(v.string()), // Discord user id/name of the replier
        answeredAt: v.optional(v.number()),
        learnedArticleId: v.optional(v.id('knowledgeArticles')),
        error: v.optional(v.string()),
        lastPolledAt: v.optional(v.number()),
        lastPingedAt: v.optional(v.number()), // last reminder ping to the team role
        // Opaque ref from owner-engine's Field Coach ('coach' origin only). Carried
        // through untouched; when set and the thread gets answered, we POST it back
        // to the Field Coach (/kb/answered) so it can relay the answer to the Discord
        // user who originally asked. Absent for web/direct-Hub asks.
        fieldCoachRef: v.optional(v.string()),
        fieldCoachNotifiedAt: v.optional(v.number()), // when the /kb/answered callback was acknowledged
        createdAt: v.number(),
        updatedAt: v.number(),
    })
        .index('by_status', ['status'])
        .index('by_thread', ['discordThreadId'])
        .index('by_asker', ['askerUserId'])
        .index('by_normalized', ['normalizedQuestion', 'status'])
        .index('by_createdAt', ['createdAt']),

    // New creator sign-ups awaiting admin approval, mirrored into Discord's
    // #pending-approvals channel where a ✅/❌ reaction certifies or rejects them.
    // One row per posted creator; the poll cron (convex/crons.ts → approvals.pollPending)
    // reads reactions and drives creators.approveCreatorInternal / rejectCreatorInternal.
    approvalRequests: defineTable({
        creatorId: v.id('creators'),
        // The actual quiz pass is preserved when a profile is corrected.
        quizPassedAt: v.number(),
        // Optional for existing posts: reviewSubmittedAt ?? quizPassedAt is the
        // episode key, so each corrected profile gets its own review request.
        reviewSubmittedAt: v.optional(v.number()),
        status: v.union(
            v.literal('pending'), // posted to Discord, awaiting a reaction
            v.literal('approved'), // ✅ → creator certified
            v.literal('denied'), // ❌ → creator rejected
            v.literal('conflict'), // both ✅ and ❌ present — needs a human
            v.literal('expired'), // no decision within the window — stop polling
            v.literal('error'),
        ),
        discordChannelId: v.optional(v.string()),
        discordMessageId: v.optional(v.string()),
        resolvedBy: v.optional(v.string()), // Discord user id who reacted decisively
        resolvedAt: v.optional(v.number()),
        error: v.optional(v.string()),
        lastPolledAt: v.optional(v.number()),
        createdAt: v.number(),
        updatedAt: v.number(),
    })
        .index('by_creator', ['creatorId'])
        .index('by_status', ['status'])
        .index('by_message', ['discordMessageId']),

    // ==================== OUTREACH TRACKER — DISCORD MEMBERS ====================
    // Mirror of the Discord guild member list, refreshed by convex/discordMembers.ts.
    // Bryan and Joan search this, claim a member before they DM them, and log the
    // outcome — so the same person never gets messaged twice.
    discordMembers: defineTable({
        discordId: v.string(),
        username: v.string(), // @handle
        displayName: v.string(), // guild nick > global_name > username
        nickname: v.optional(v.string()),
        searchText: v.string(), // lowercased "username displayName nickname" — feeds the search index
        avatarUrl: v.optional(v.string()),
        joinedAt: v.optional(v.number()),
        roles: v.array(v.string()), // Discord role ids
        // false once they leave the guild. Rows are never deleted — that would throw
        // away the outreach history for someone who rejoins later.
        active: v.boolean(),
        lastSyncedAt: v.number(),
        // Denormalized copy of the newest outreachLogs row for this member, so the
        // search list renders in one read instead of N+1.
        status: outreachStatus,
        lastActorName: v.optional(v.string()),
        lastActivityAt: v.optional(v.number()),
        lastNote: v.optional(v.string()),
        contactCount: v.number(),
        // Set once this Discord account is linked to a Tendso creator. Unlocks the
        // earnings/jobs member card — see the tracker README, "Linking Discord to Tendso".
        creatorId: v.optional(v.id('creators')),
    })
        .index('by_discord_id', ['discordId'])
        .index('by_creator', ['creatorId'])
        .index('by_active_status', ['active', 'status'])
        .index('by_active_activity', ['active', 'lastActivityAt'])
        .index('by_active_synced', ['active', 'lastSyncedAt'])
        .searchIndex('search_members', {
            searchField: 'searchText',
            filterFields: ['active', 'status'],
        }),

    // Append-only history of every outreach touch. The newest row per member is
    // mirrored onto discordMembers above.
    outreachLogs: defineTable({
        memberId: v.id('discordMembers'),
        discordId: v.string(),
        memberName: v.string(), // denormalized so the activity feed is a single read
        actorName: v.string(), // 'Bryan' | 'Joan' — validated against OUTREACH_TEAM
        status: outreachStatus,
        channel: v.optional(outreachChannel),
        note: v.optional(v.string()),
        createdAt: v.number(),
    })
        .index('by_member', ['memberId', 'createdAt'])
        .index('by_created', ['createdAt'])
        .index('by_actor', ['actorName', 'createdAt']),

    // Singleton row (key: 'singleton') holding the member count + last sync result,
    // so the tracker header never scans the whole member table.
    outreachMeta: defineTable({
        key: v.string(),
        activeMembers: v.number(),
        lastSyncAt: v.optional(v.number()),
        lastSyncFetched: v.optional(v.number()),
        lastSyncAdded: v.optional(v.number()),
        lastSyncDeactivated: v.optional(v.number()),
        lastSyncError: v.optional(v.string()),
    }).index('by_key', ['key']),

    // ==================== AI SITE PIPELINE (v2, additive) ====================
    // One row per automatic build of a submission's site (brief §4C,
    // docs/v2-ai-pipeline.md). Holds each step's output so a retried step skips
    // finished work, plus the reports an admin needs when it fails. Only the
    // pipeline (convex/aiPipeline/*) writes it. New table; nothing else reads it.
    aiPipelineRuns: defineTable({
        submissionId: v.id('submissions'),
        status: v.union(v.literal('running'), v.literal('done'), v.literal('failed'), v.literal('canceled')),
        step: v.string(), // current StepKey
        attempt: v.number(), // attempt of the current step, 1-based
        reason: v.optional(v.string()), // what started it: submitted | owner_app | admin | rebuild
        force: v.optional(v.boolean()),
        startedAt: v.number(),
        deadlineAt: v.number(),
        updatedAt: v.number(),
        finishedAt: v.optional(v.number()),
        steps: v.optional(v.any()), // { [step]: { status, startedAt?, finishedAt?, attempts, error? } }
        input: v.optional(v.any()), // PipelineInput after transcription
        facts: v.optional(v.any()),
        copy: v.optional(v.any()),
        content: v.optional(v.any()),
        templateCode: v.optional(v.string()),
        clipTranscripts: v.optional(v.any()),
        photos: v.optional(v.any()), // { [shotIndex]: PhotoResult }
        enhancedImages: v.optional(v.any()),
        reports: v.optional(v.any()), // { [step]: report }
        usage: v.optional(v.any()), // UsageTotals
        error: v.optional(v.string()),
        fallback: v.optional(v.string()), // 'studio' when handed to Tendso Studio
    })
        .index('by_submission', ['submissionId', 'startedAt'])
        .index('by_status', ['status']),

    // ── v2 owner editing (convex/ownerSiteEdits.ts) ─────────────────────────
    // An owner's PRIVATE working copy of their site: the content + design they
    // are editing in /v2/my-site. It never touches the live site until the owner
    // presses "Publish changes" (the build then runs on this copy and the result
    // is committed to generatedWebsites). One row per submission. Additive table;
    // nothing else reads it.
    // Upload capabilities are consumed before storing; only the server records IDs.
    ownerSiteUploads: defineTable({
        submissionId: v.id('submissions'),
        businessOwnerId: v.id('businessOwners'),
        token: v.optional(v.string()),
        expiresAt: v.optional(v.number()),
        storageId: v.optional(v.id('_storage')),
    })
        .index('by_token', ['token'])
        .index('by_storage', ['storageId']),

    ownerSiteDrafts: defineTable({
        submissionId: v.id('submissions'),
        businessOwnerId: v.id('businessOwners'),
        // Full extractedContent copy (sanitised) and customizations (template,
        // colour scheme, font pairing, section order) — same shapes the admin
        // editor saves, so the build path is unchanged.
        content: v.any(),
        customizations: v.any(),
        // generatedWebsites row this draft was started from (detects a stale base).
        websiteId: v.id('generatedWebsites'),
        updatedAt: v.number(),
        // Set when a build of this draft was committed to the site.
        lastPublishedAt: v.optional(v.number()),
        // Set while the live site could not be refreshed (custom-domain Worker):
        // the new HTML is stored, an admin Republish puts it live.
        pendingWorkerRepublish: v.optional(v.boolean()),
    })
        .index('by_submission', ['submissionId'])
        .index('by_owner', ['businessOwnerId']),
});
