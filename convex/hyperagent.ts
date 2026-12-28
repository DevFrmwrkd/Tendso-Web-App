/**
 * Hyperagent "Tendso Studio" glue.
 *
 * Replaces the Airtable AI step. Flow:
 *   submissions.submit()  →  triggerStudioRender (POST to the agent webhook)
 *   agent renders + writes copy  →  POST /hyperagent-callback (see http.additions.ts)
 *     →  ingestStudioResult (receive files or download images → Convex storage)
 *     →  saveStudioContent (write generatedWebsites and queue eligible first drafts)
 *
 * Self-contained: does not depend on convex/airtable.ts, so Airtable can be removed.
 *
 * Required Convex env vars:
 *   HYPERAGENT_WEBHOOK_URL    the agent's Webhook trigger URL
 *   HYPERAGENT_WEBHOOK_TOKEN  the agent's Webhook auth token
 *   TENDSO_CALLBACK_SECRET    shared secret; must match the skill credential
 *   R2_PUBLIC_URL             (already set) used to resolve photo paths
 */
import { ConvexError, v } from 'convex/values';
import { internalAction, internalMutation, internalQuery, mutation, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { mergeEnhancedImages } from './lib/enhancedImages';
import { requireAdmin } from './lib/auth';
import { giveawayCanRender } from './lib/giveaway';
import { aiPipelineEnabled } from '../lib/aiPipeline/config';
import { imageInfo, MAX_BYTES } from '../lib/aiPipeline/qc';
import { validCaptureDesignCode } from '../lib/captureDesign';
import { publishPolicyFor } from './lib/ownerApp';
import { hasBuiltSite, interviewState, isStaleStudioRound, roundSteps, sendRound, studioRequestId } from './lib/studioRound';
import { studioDraftContent } from '../lib/studioDraftContent';

// Tendso's fixed photo order → roles. Products only when hasProducts.
const PHOTO_ROLES = ['headshot', 'interior_1', 'interior_2', 'exterior', 'product_1', 'product_2'];

// Content keys we allow into generatedWebsites (whitelist; everything else ignored).
const COPY_KEYS = [
    'heroHeadline', 'heroSubHeadline', 'aboutDescription', 'servicesDescription', 'contactCta',
    'heroBadgeText', 'heroCtaLabel', 'aboutHeadline', 'aboutTagline', 'aboutTags',
    'servicesHeadline', 'servicesSubheadline', 'featuredHeadline', 'tagline', 'tone', 'services',
    // SEO layer
    'seoTitle', 'metaDescription', 'seoKeywords', 'structuredData', 'gbpDescription', 'imageAlt',
];

export const getSubmissionForStudio = internalQuery({
    args: { submissionId: v.id('submissions') },
    handler: async (ctx, args) => ctx.db.get(args.submissionId),
});

export const setSyncStatus = internalMutation({
    args: { submissionId: v.id('submissions'), status: v.string() },
    handler: async (ctx, args) => {
        const submission = await ctx.db.get(args.submissionId);
        // A fast callback can finish before the webhook request returns.
        if (submission?.studioDraft && submission.airtableSyncStatus === 'synced') return;
        await ctx.db.patch(args.submissionId, { airtableSyncStatus: args.status });
    },
});

/**
 * Public trigger for the admin "Enhance Images" button. Schedules the Studio
 * render (Hyperagent) — the replacement for the old airtable.triggerAirtablePush.
 * Mirrors that mutation's contract so the admin UI can swap to it directly.
 */
export const triggerStudioRenderPublic = mutation({
    args: { submissionId: v.id('submissions') },
    handler: async (ctx, args) => {
        await requireAdmin(ctx);
        const submission = await ctx.db.get(args.submissionId);
        if (!submission) throw new Error('Submission not found');
        if (!giveawayCanRender(submission)) throw new Error('Approve the giveaway poster before enhancing its photos.');
        if (submission.status === 'draft' || submission.status === 'rejected') throw new Error('Submit the corrected capture before enhancing its photos.');
        const { studioRound: round, studioDraft: draft } = submission;
        if (round && draft && ['waiting', 'failed', 'skipped'].includes(draft.status) && publishPolicyFor(submission) === 'pay_then_publish') {
            const website = await ctx.db.query('generatedWebsites')
                .withIndex('by_submissionId', q => q.eq('submissionId', submission._id)).first();
            // Never write a site without the interview: when none is coming, this only prepares the photos.
            const interview = await hasBuiltSite(ctx, website) ? null : interviewState(submission, Date.now());
            if (interview === 'waiting') {
                // ConvexError, because production hides the text of a plain Error.
                throw new ConvexError('We are still reading the interview. If Studio has not started in 20 minutes, try again.');
            }
            if (interview === 'ready') {
                await sendRound(ctx, submission, { status: 'waiting', attempt: draft.attempt }, { ...round, baseAttempt: draft.attempt });
                return { success: true };
            }
        }
        await ctx.db.patch(args.submissionId, { airtableSyncStatus: 'pending_push' });
        await ctx.scheduler.runAfter(0, internal.hyperagent.triggerStudioRender, {
            submissionId: args.submissionId,
            viaStudio: true, // the admin asked for Studio by name
        });
        return { success: true };
    },
});

/**
 * Trigger the Hyperagent agent. Resolves photo URLs, builds a self-contained
 * payload, and POSTs it to the agent's webhook so a fresh thread runs the skill.
 */
export const triggerStudioRender = internalAction({
    // viaStudio: always use Studio, even when the AI pipeline is on (the admin's
    // Enhance Images button, and the pipeline's own fallback).
    args: { submissionId: v.id('submissions'), viaStudio: v.optional(v.boolean()), resubmitted: v.optional(v.boolean()) },
    handler: async (ctx, args) => {
        const submission = await ctx.runQuery(internal.hyperagent.getSubmissionForStudio, {
            submissionId: args.submissionId,
        });
        if (!submission) throw new Error('Submission not found');

        // Ignore an old job if eligibility has not been approved or the owner
        // was rejected before the job started. No webhook or paid work is sent.
        if (submission.status === 'draft' || submission.status === 'rejected' || !giveawayCanRender(submission)) return;

        // AI pipeline (v2, docs/v2-ai-pipeline.md). Every automatic trigger —
        // submissions.submit, ownerIntake.submitOwnerIntake, giveaway approval —
        // lands here, so this one switch moves them all. Off unless
        // AI_PIPELINE_ENABLED is set; Studio stays the fallback when it fails.
        if (!args.viaStudio && aiPipelineEnabled(process.env)) {
            await ctx.runMutation(internal.aiPipeline.orchestrator.start, {
                submissionId: args.submissionId,
                reason: args.resubmitted ? 'resubmitted' : 'submitted',
                ...(args.resubmitted ? { force: true } : {}),
            });
            return;
        }

        const webhookUrl = process.env.HYPERAGENT_WEBHOOK_URL;
        const token = process.env.HYPERAGENT_WEBHOOK_TOKEN;
        if (!webhookUrl || !token) {
            await ctx.runMutation(internal.hyperagent.setSyncStatus, { submissionId: args.submissionId, status: 'error' });
            throw new Error('Missing HYPERAGENT_WEBHOOK_URL / HYPERAGENT_WEBHOOK_TOKEN');
        }

        // Resolve photos (R2 URL, R2 path, or Convex storage id) → public URLs, tagged by role.
        const r2PublicUrl = (process.env.R2_PUBLIC_URL || '').replace(/\/$/, '');
        const hasProducts = !!submission.hasProducts;
        const photosRaw = submission.photos || [];
        const photos: { role: string; url: string }[] = [];
        for (let i = 0; i < photosRaw.length && i < PHOTO_ROLES.length; i++) {
            const role = PHOTO_ROLES[i];
            if ((role === 'product_1' || role === 'product_2') && !hasProducts) continue;
            const photo = photosRaw[i];
            let url: string | null = null;
            if (photo.startsWith('http://') || photo.startsWith('https://')) {
                url = photo;
            } else if (/^(images|videos|audio)\//.test(photo) && r2PublicUrl) {
                url = `${r2PublicUrl}/${photo}`;
            } else {
                try {
                    const storageId = photo.startsWith('convex:') ? photo.replace('convex:', '') : photo;
                    url = await ctx.storage.getUrl(storageId as any);
                } catch {
                    url = null;
                }
            }
            if (url) photos.push({ role, url });
        }

        const templateId = validCaptureDesignCode(submission.templateId);
        const payload = {
            // Studio echoes this back, so a result can be matched to the send it came from.
            submissionId: studioRequestId(args.submissionId, submission.studioRound?.number ?? 1),
            ...(templateId ? { templateId } : {}),
            business: {
                name: submission.businessName,
                type: submission.businessType,
                owner: submission.ownerName,
                city: submission.city,
                address: submission.address,
                phone: submission.ownerPhone,
                email: submission.ownerEmail,
                hasProducts,
            },
            photos,
            transcript: submission.transcript || '',
            qa: (submission as any).interviewQa || [],
        };

        // The Hyperagent webhook receives the ENTIRE JSON body as the agent's user
        // message ("POST any JSON payload to the URL — the agent receives it as the
        // user message"). The standing instruction ("use the tendso-studio skill…")
        // lives in the endpoint's own Prompt field, so we POST the raw submission
        // payload object directly — no { message: ... } wrapper.
        try {
            const res = await fetch(webhookUrl, {
                method: 'POST',
                // Hyperagent's webhook expects the trigger token in this header
                // (not Authorization: Bearer).
                headers: { 'Content-Type': 'application/json', 'X-Hyperagent-Webhook-Secret': token },
                body: JSON.stringify(payload),
            });
            if (!res.ok) throw new Error(`webhook ${res.status}: ${await res.text()}`);
            await ctx.runMutation(internal.hyperagent.setSyncStatus, {
                submissionId: args.submissionId,
                status: 'pushed',
            });
        } catch (e) {
            console.error('[STUDIO] trigger failed:', e);
            await ctx.runMutation(internal.hyperagent.setSyncStatus, {
                submissionId: args.submissionId,
                status: 'error',
            });
            throw e;
        }
    },
});

/**
 * Ingest the agent's result: download each generated image into Convex storage,
 * then persist copy + images. Called from the /hyperagent-callback route.
 */
// Base keys the website builder (app/api/generate-website) maps to page sections.
// Two families: legacy role keys, and Tendso Studio v0.2 placement keys
// (hero / portrait / gallery_<N>). An image whose base key is NOT here saves to
// storage but never renders on the site, so we normalize + warn on anything off-contract.
const BUILDER_IMAGE_BASES = [
    // legacy role keys
    'headshot', 'interior_1', 'interior_2', 'exterior', 'product_1', 'product_2',
    // v0.2 placement keys
    'hero', 'portrait',
];

type StoredImage = { url: string | null; storageId: Id<'_storage'>; sourceUrl: string };
type StudioImageImport = { requested: number; imported: number };
type StudioResult = {
    submissionId: Id<'submissions'>;
    content: unknown;
    images: Record<string, unknown>;
    unavailableImageCount?: number;
    round?: number;
};
type StudioImportReceipt = {
    status: 'imported' | 'image_import_partial' | 'image_import_failed' | 'ignored';
    success: boolean;
    imageImport: StudioImageImport;
};

const imageImportValidator = v.object({ requested: v.number(), imported: v.number() });

function storedImages(images: unknown): Partial<StoredImage>[] {
    if (!images || typeof images !== 'object') return [];
    return Object.values(images).filter((image): image is Partial<StoredImage> => !!image && typeof image === 'object');
}

// Normalize an agent-supplied image key to the builder's expected shape:
// enforce the `enhanced_` prefix and tolerate `_vN` variants (the builder strips
// `enhanced_` and `_vN`). Returns null for keys the builder can't map.
export function normalizeImageKey(rawKey: string): string | null {
    let k = rawKey.trim();
    if (!k.startsWith('enhanced_')) k = `enhanced_${k}`;
    const base = k.replace(/^enhanced_/, '').replace(/_v\d+$/, '');
    // gallery_<N> is an open-ended set the builder maps by prefix.
    if (/^gallery_\d+$/.test(base)) return k;
    return BUILDER_IMAGE_BASES.includes(base) ? k : null;
}

export const getStudioFileImportTarget = internalQuery({
    args: { submissionId: v.string(), round: v.optional(v.number()) },
    handler: async (ctx, { submissionId, round }): Promise<Id<'submissions'> | null> => {
        const id = ctx.db.normalizeId('submissions', submissionId);
        const submission = id ? await ctx.db.get(id) : null;
        if (!submission || submission.status === 'draft' || submission.status === 'rejected' || !giveawayCanRender(submission)
            || isStaleStudioRound(submission, round)) return null;
        return submission._id;
    },
});

async function uploadFingerprint(blob: Blob): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
    return `urn:sha256:${Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Shared by the URL callback and the callback that carries generated files. */
export async function importStudioResult(ctx: ActionCtx, args: StudioResult, files?: Record<string, Blob>): Promise<StudioImportReceipt> {
    const enhancedImages = new Map<string, StoredImage>();
    const images = Object.entries(files ?? args.images);
    const requested = images.length + (args.unavailableImageCount ?? 0);
    let imported = 0;
    // A signed export can expire even after the producer has verified it.
    // Check in Convex without provider credentials, before storing any file.
    for (const [rawKey, source] of images) {
        const key = normalizeImageKey(rawKey);
        const storeKey = key ?? rawKey;
        if (enhancedImages.has(storeKey)) {
            console.warn('[STUDIO] Duplicate image slot');
            continue;
        }
        let storageId: Id<'_storage'> | undefined;
        try {
            let blob: Blob;
            let sourceUrl: string | undefined;
            if (files && source instanceof Blob) {
                blob = source;
            } else {
                if (typeof source !== 'string') {
                    console.warn('[STUDIO] Invalid photo download URL');
                    continue;
                }
                const url = new URL(source);
                if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
                    console.warn('[STUDIO] Invalid photo download URL');
                    continue;
                }
                const response = await fetch(source, { signal: AbortSignal.timeout(8_000) });
                if (!response.ok) {
                    console.warn(`[STUDIO] Photo download returned HTTP ${response.status}`);
                    continue;
                }
                if (Number(response.headers.get('content-length')) > MAX_BYTES) {
                    console.warn('[STUDIO] Photo download returned an unsupported size');
                    continue;
                }
                sourceUrl = source;
                blob = await response.blob();
            }
            const type = blob.type.split(';')[0].trim().toLowerCase();
            const { mime } = imageInfo(new Uint8Array(await blob.slice(0, 32).arrayBuffer()));
            if (blob.size > MAX_BYTES || mime === 'unknown'
                || (type && !type.startsWith('image/') && type !== 'application/octet-stream')) {
                console.warn('[STUDIO] Photo delivery did not contain a supported image');
                continue;
            }
            sourceUrl ??= await uploadFingerprint(blob);
            storageId = await ctx.storage.store(blob.slice(0, blob.size, mime));
            const storedUrl = await ctx.storage.getUrl(storageId);
            if (!storedUrl) throw new Error('Photo storage URL unavailable');
            enhancedImages.set(storeKey, { url: storedUrl, storageId, sourceUrl });
            if (key) imported++;
            else console.warn('[STUDIO] Photo saved, but its slot cannot be used by the builder');
        } catch {
            if (storageId) await ctx.storage.delete(storageId);
            console.warn('[STUDIO] Photo download or storage failed');
        }
    }

    const imageImport = { requested, imported };
    let accepted: boolean;
    try {
        accepted = await ctx.runMutation(internal.hyperagent.saveStudioContent, {
            submissionId: args.submissionId,
            enhancedImages: Object.fromEntries(enhancedImages),
            content: args.content,
            imageImport,
            ...(args.round !== undefined ? { round: args.round } : {}),
            ...(files ? { fileUpload: true } : {}),
        });
    } catch (error) {
        await Promise.all(Array.from(enhancedImages.values(), image => ctx.storage.delete(image.storageId)));
        throw error;
    }

    const status = !accepted ? 'ignored' : imported === requested ? 'imported'
        : imported > 0 ? 'image_import_partial' : 'image_import_failed';
    console.info(`[STUDIO] Photo import ${status}: ${accepted ? imported : 0}/${requested}`);
    return { status, success: status === 'imported', imageImport: accepted ? imageImport : { requested, imported: 0 } };
}

export const ingestStudioResult = internalAction({
    args: { submissionId: v.id('submissions'), content: v.any(), images: v.any(), unavailableImageCount: v.optional(v.number()), round: v.optional(v.number()) },
    handler: importStudioResult,
});

/**
 * Write copy + enhanced images into generatedWebsites (patch or insert).
 * Whitelists copy keys so only schema fields are written.
 */
// Map alternate copy key spellings the agent sometimes emits (Airtable-style
// snake_case, or a single nested blob) → the flat camelCase keys the schema +
// templates expect. Without this, e.g. heroHeadline arrives as a JSON object
// {hero_headline, about_content, ...} and the template can't read it.
const COPY_ALIASES: Record<string, string> = {
    hero_headline: 'heroHeadline',
    hero_subheadline: 'heroSubHeadline',
    about_content: 'aboutDescription',
    about_description: 'aboutDescription',
    services_description: 'servicesDescription',
    contact_cta: 'contactCta',
};

function normalizeCopy(raw: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...raw };
    // If heroHeadline came in as a nested object (the snake_case blob), lift its
    // fields up to the top level via the alias map.
    const hh = raw['heroHeadline'];
    if (hh && typeof hh === 'object' && !Array.isArray(hh)) {
        for (const [k, dest] of Object.entries(COPY_ALIASES)) {
            const val = (hh as Record<string, unknown>)[k];
            if (val !== undefined && out[dest] === undefined) out[dest] = val;
        }
        delete out['heroHeadline'];
        // re-apply the lifted heroHeadline if present
        if ((hh as Record<string, unknown>)['hero_headline']) {
            out['heroHeadline'] = (hh as Record<string, unknown>)['hero_headline'];
        }
    }
    // Also lift any top-level snake_case aliases.
    for (const [k, dest] of Object.entries(COPY_ALIASES)) {
        if (raw[k] !== undefined && out[dest] === undefined) out[dest] = raw[k];
    }
    return out;
}

export const saveStudioContent = internalMutation({
    args: { submissionId: v.id('submissions'), enhancedImages: v.any(), content: v.any(), imageImport: v.optional(imageImportValidator), fileUpload: v.optional(v.boolean()), round: v.optional(v.number()) },
    handler: async (ctx, args): Promise<boolean> => {
        const submission = await ctx.db.get(args.submissionId);
        if (!submission || submission.status === 'rejected' || submission.status === 'draft' || (args.fileUpload && !giveawayCanRender(submission))
            || isStaleStudioRound(submission, args.round)) {
            for (const image of storedImages(args.enhancedImages)) {
                if (image.storageId) await ctx.scheduler.runAfter(0, internal.generatedWebsites.deleteBlob, { storageId: image.storageId });
            }
            return false;
        }
        const content = normalizeCopy((args.content || {}) as Record<string, unknown>);
        const copy: Record<string, unknown> = {};
        for (const key of COPY_KEYS) {
            const val = content[key];
            const flexible = ['aboutTags', 'services', 'seoKeywords', 'structuredData', 'imageAlt'].includes(key);
            if (flexible ? val != null && val !== '' : typeof val === 'string' && val.trim()) {
                copy[key] = val;
            }
        }

        const existing = await ctx.db
            .query('generatedWebsites')
            .withIndex('by_submissionId', (q) => q.eq('submissionId', args.submissionId))
            .first();

        // A replay of a partially delivered set reuses earlier imports at their
        // requested slots. Fully duplicate callbacks leave the draft untouched.
        const incoming = { ...args.enhancedImages } as Record<string, StoredImage>;
        let changedImages = Object.keys(incoming).length;
        if (submission.studioDraft || args.fileUpload) {
            const previousSlots = existing?.enhancedImages as Record<string, Partial<StoredImage>> | undefined;
            const previous = storedImages(existing?.enhancedImages);
            const previousBySource = new Map(previous.filter(image => image.sourceUrl && image.storageId)
                .map(image => [image.sourceUrl, image]));
            const previousStorage = new Set(previous.map(image => image.storageId));
            for (const [key, image] of Object.entries(incoming)) {
                const current = previousSlots?.[key];
                const samePlacement = current?.storageId && current.sourceUrl && current.sourceUrl === image?.sourceUrl;
                const saved = samePlacement ? current : previousBySource.get(image?.sourceUrl);
                if (!saved?.storageId) continue;
                if (samePlacement) changedImages--;
                incoming[key] = { ...image, storageId: saved.storageId, url: saved.url ?? null };
                if (image.storageId && !previousStorage.has(image.storageId)) {
                    await ctx.scheduler.runAfter(0, internal.generatedWebsites.deleteBlob, { storageId: image.storageId });
                }
            }
        }

        const syncFields = {
            airtableSyncStatus: 'synced',
            ...(args.imageImport?.requested ? { studioImageImport: args.imageImport } : {}),
        };
        const draft = submission.studioDraft;
        const canBuildDraft = !existing?.extractedContent && !existing?.customizations
            && !existing?.htmlContent && !existing?.htmlStorageId && existing?.status !== 'published';
        const canSeedDraft = draft?.status === 'waiting' && canBuildDraft;
        const firstDraftCopy = !draft || canSeedDraft ? copy : {};
        if (existing && (draft || (args.fileUpload && args.imageImport?.imported)) && !canSeedDraft && changedImages === 0) {
            if (submission.airtableSyncStatus !== 'synced' || syncFields.studioImageImport) {
                await ctx.db.patch(args.submissionId, syncFields);
            }
            return true;
        }

        // A render ADDS images; it never takes one away. This used to replace the
        // whole map, and every render reuses the same keys, so a second render made
        // the first render's images vanish from the editor's picker (their files
        // stayed in storage, orphaned). Now the new render takes the canonical keys
        // and earlier images move to enhanced_archive_<N>. An empty push (the agent
        // skipped the image step, or a copy-only re-push) changes nothing, as before.
        const enhancedImages = mergeEnhancedImages(
            (existing as { enhancedImages?: unknown })?.enhancedImages,
            incoming,
        );

        const fields = {
            ...firstDraftCopy,
            enhancedImages,
            airtableSyncedAt: Date.now(),
            updatedAt: Date.now(),
        };

        if (existing) {
            await ctx.db.patch(existing._id, fields);
        } else {
            await ctx.db.insert('generatedWebsites', { submissionId: args.submissionId, ...fields });
        }

        // Copy sync and photo delivery have independent outcomes. A failed
        // delivery still leaves the copy available for an original-photo draft.
        const firstAttempt = canSeedDraft && studioDraftContent({ ...existing, ...firstDraftCopy }, submission);
        const updatedDuringBuild = draft?.status === 'building' && canBuildDraft && changedImages > 0;
        const attempt = firstAttempt ? draft.attempt + 1 : updatedDuringBuild ? draft.attempt + 1 : null;
        if (attempt === null) {
            // A retry already waiting to run will read these photos, so it needs its own retry.
            const updatedBeforeRetry = draft?.status === 'queued' && draft.retryUsed && canBuildDraft && changedImages > 0;
            await ctx.db.patch(args.submissionId, {
                ...syncFields,
                ...(updatedBeforeRetry ? { studioDraft: { status: 'queued' as const, attempt: draft.attempt } } : {}),
            });
        } else {
            await ctx.db.patch(args.submissionId, { ...syncFields, studioDraft: { status: 'queued', attempt }, ...roundSteps(submission, 'building') });
            await ctx.scheduler.runAfter(0, internal.studioDraft.build, { submissionId: args.submissionId, attempt });
        }
        return true;
    },
});
