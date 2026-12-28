import { receiveUpload } from './ownerSiteEdits';
import { httpRouter } from 'convex/server';
import { httpAction, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { importStudioResult, normalizeImageKey } from './hyperagent';
import { parseStudioRequestId } from './lib/studioRound';
import { verifyWiseWebhook, WISE_SIGNATURE_HEADER } from './lib/wiseWebhookVerify';
import { clientIpFromHeaders, hashIp } from './lib/attribution';
import nacl from 'tweetnacl';

const http = httpRouter();

http.route({ path: '/owner-site-upload', method: 'POST', handler: receiveUpload });
http.route({
    path: '/owner-site-upload', method: 'OPTIONS',
    handler: httpAction(async () => new Response(null, { status: 204, headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Content-Type',
    } })),
});

// ---- Discord Ed25519 request-signature verification ----
function hexToBytes(hex: string): Uint8Array {
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
}

function verifyDiscordSignature(rawBody: string, signature: string, timestamp: string, publicKey: string): boolean {
    try {
        const message = new TextEncoder().encode(timestamp + rawBody);
        return nacl.sign.detached.verify(message, hexToBytes(signature), hexToBytes(publicKey));
    } catch {
        return false;
    }
}

const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// POST /discord/interactions
// Discord slash-command webhook. Verifies the signature, answers PING, and for
// the /ask command defers (type 5) and hands off to internal.discord.answerInteraction.
http.route({
    path: '/discord/interactions',
    method: 'POST',
    handler: httpAction(async (ctx, request) => {
        const signature = request.headers.get('X-Signature-Ed25519');
        const timestamp = request.headers.get('X-Signature-Timestamp');
        const publicKey = process.env.DISCORD_PUBLIC_KEY;

        // Must read the RAW body — signature is computed over (timestamp + raw bytes).
        const raw = await request.text();

        if (!signature || !timestamp || !publicKey || !verifyDiscordSignature(raw, signature, timestamp, publicKey)) {
            return new Response('invalid request signature', { status: 401 });
        }

        const body = JSON.parse(raw);

        // PING → PONG (endpoint verification + Discord health checks)
        if (body.type === 1) {
            return jsonResponse({ type: 1 });
        }

        // APPLICATION_COMMAND
        if (body.type === 2 && body.data?.name === 'ask') {
            const options: { name: string; value?: unknown }[] = body.data.options ?? [];
            const question = options.find((o) => o.name === 'question')?.value ?? '';
            const discordUserId = body.member?.user?.id ?? body.user?.id;
            await ctx.scheduler.runAfter(0, internal.discord.answerInteraction, {
                interactionToken: body.token,
                query: String(question),
                discordUserId,
            });
            // DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE — we edit this reply once RAG completes.
            return jsonResponse({ type: 5 });
        }

        return jsonResponse({ type: 4, data: { content: 'Unsupported interaction.' } });
    }),
});

// POST /airtable-webhook
// Supplements the polling mechanism — Airtable calls this when AI generation completes
http.route({
    path: '/airtable-webhook',
    method: 'POST',
    handler: httpAction(async (ctx, request) => {
        const body = await request.json();
        const { convexRecordId, status, enhanced_image_url } = body;

        if (!convexRecordId) {
            return new Response('Missing convexRecordId', { status: 400 });
        }

        // Handle enhanced image URL (string or Airtable attachment array)
        let imageUrl = enhanced_image_url;
        if (Array.isArray(enhanced_image_url) && enhanced_image_url.length > 0) {
            imageUrl = enhanced_image_url[0].url;
        }

        if (status === 'done' || status === 'complete') {
            if (imageUrl) {
                await ctx.scheduler.runAfter(0, internal.airtable.downloadAndStoreEnhancedImage, {
                    submissionId: convexRecordId,
                    sourceImageUrl: imageUrl,
                });
            }
        }

        return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    }),
});

// POST /wise-webhook
//
// Signature-verified per Wise's spec: RSA-SHA256 over the RAW body, Base64, in
// the X-Signature-SHA256 header. See convex/lib/wiseWebhookVerify.ts.
//
// ROLLOUT: verification currently RUNS AND LOGS but does not reject, unless
// WISE_WEBHOOK_ENFORCE === 'true'. Wise publishes separate keys for sandbox and
// live, and installing the wrong one would 401 every real event — and since
// checkProcessingStatusCron never applies terminal transitions, payouts would
// silently stop settling. Observe first: watch the logs for
// [WISE-WEBHOOK] signature=valid on genuine traffic, THEN set the flag.
//
// Until enforcement is on, settlementBlockReason() in convex/lib/settlement.ts
// is what limits a forged event to settling a row once rather than being
// replayed for profit.
// Receives transfer state changes from Wise API
http.route({
    path: '/wise-webhook',
    method: 'POST',
    handler: httpAction(async (ctx, request) => {
        // RAW text, not .json(): the signature covers the exact bytes Wise sent,
        // and a re-serialised object will not match.
        const raw = await request.text();
        const outcome = await verifyWiseWebhook({
            rawBody: raw,
            signatureBase64: request.headers.get(WISE_SIGNATURE_HEADER),
            publicKey: process.env.WISE_WEBHOOK_PUBLIC_KEY,
        });
        const enforcing = process.env.WISE_WEBHOOK_ENFORCE === 'true';
        console.log(`[WISE-WEBHOOK] signature=${outcome} enforcing=${enforcing}`);
        if (enforcing && outcome !== 'valid') {
            return new Response(JSON.stringify({ error: 'signature verification failed', outcome }), {
                status: 401,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        let body: any;
        try {
            body = JSON.parse(raw);
        } catch {
            return new Response('Invalid payload', { status: 400 });
        }
        const { data } = body;

        if (!data?.resource?.id) {
            return new Response('Invalid payload', { status: 400 });
        }

        const transferId = data.resource.id.toString();
        const currentState = data.current_state;

        // Wise's terminal failure states, spelled exactly as Wise sends them.
        //
        // The comparison below is exact equality, not substring, so a near-miss
        // is a silent no-op. The old list said 'refunded' where Wise sends
        // 'funds_refunded', and omitted 'charged_back' entirely — both fell
        // through to the ignore branch. Nothing else settles the row either:
        // checkProcessingStatusCron records Wise's state but never applies a
        // terminal transition, so such a withdrawal sat at 'processing'
        // indefinitely — balance never restored, a "still processing" email
        // every 24h, and no failure surfaced anywhere. A redundant alias here
        // costs nothing; a missing one strands somebody's money.
        const WISE_FAILED_STATES = [
            'cancelled',
            'funds_refunded',
            'refunded',
            'bounced_back',
            'charged_back',
        ];

        // Map Wise states to withdrawal statuses
        let newStatus: 'processing' | 'completed' | 'failed';
        if (currentState === 'outgoing_payment_sent') {
            newStatus = 'completed';
        } else if (currentState === 'processing') {
            newStatus = 'processing';
        } else if (WISE_FAILED_STATES.includes(currentState)) {
            newStatus = 'failed';
        } else {
            return new Response(JSON.stringify({ ignored: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        await ctx.runMutation(internal.withdrawals.updateByWiseTransferId, {
            wiseTransferId: transferId,
            status: newStatus,
        });

        return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    }),
});

// GET /health
http.route({
    path: '/health',
    method: 'GET',
    handler: httpAction(async () => {
        return new Response(JSON.stringify({ status: 'ok', timestamp: Date.now() }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    }),
});

// POST /wise-deposit-webhook
// Wise fires this when money is deposited into the platform's Wise account.
// Extracts reference code from payment note, matches to submission, auto-credits creator.
// Incoming receipts always require a valid signature, independently of the
// outgoing withdrawal webhook's gradual WISE_WEBHOOK_ENFORCE rollout.
http.route({
    path: '/wise-deposit-webhook',
    method: 'POST',
    handler: httpAction(async (ctx, request) => {
        const publicKey = process.env.WISE_WEBHOOK_PUBLIC_KEY;
        if (!publicKey?.trim()) return jsonResponse({ status: 'disabled' }, 503);
        const raw = await request.text();
        const outcome = await verifyWiseWebhook({
            rawBody: raw,
            signatureBase64: request.headers.get(WISE_SIGNATURE_HEADER),
            publicKey,
        });
        if (outcome === 'no-key') return jsonResponse({ status: 'disabled' }, 503);
        if (outcome !== 'valid') return jsonResponse({ error: 'signature verification failed' }, 401);
        if (request.headers.get('X-Test-Notification')?.trim().toLowerCase() === 'true') {
            return jsonResponse({ status: 'ignored', reason: 'test notification' });
        }

        let body: unknown;
        try {
            body = JSON.parse(raw);
        } catch {
            return jsonResponse({ error: 'bad json' }, 400);
        }
        try {
            // Log the RAW payload so we can debug the exact Wise event shape
            console.log(`[WISE-DEPOSIT] Raw payload: ${raw.substring(0, 1000)}`);

            // Parse the Wise deposit event
            const { parseDepositWebhook } = await import('../lib/payments/webhookParser');
            const result = parseDepositWebhook(body);

            if (!result.success || !result.event) {
                console.log(`[WISE-DEPOSIT] Ignored: ${result.error}`);
                return new Response(JSON.stringify({ status: 'ignored', reason: result.error }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }

            const expectedProfile = (process.env.WISE_SANDBOX === 'true'
                ? process.env.WISE_SANDBOX_PROFILE_ID : process.env.WISE_PROFILE_ID)?.trim();
            if (!expectedProfile || !/^[1-9]\d*$/.test(expectedProfile) || !Number.isSafeInteger(Number(expectedProfile))) {
                return jsonResponse({ status: 'disabled' }, 503);
            }
            const envelope = body as { data?: { resource?: { profile_id?: unknown }; action?: { profile_id?: unknown } } };
            const incomingProfile = result.event.eventType === 'swift-in#credit'
                ? envelope.data?.action?.profile_id : envelope.data?.resource?.profile_id;
            if ((typeof incomingProfile !== 'number' && typeof incomingProfile !== 'string')
                || String(incomingProfile) !== expectedProfile) {
                return jsonResponse({ error: 'receiving profile mismatch' }, 403);
            }

            const { transactionId, amount, currency, reference, senderName } = result.event;

            console.log(`[WISE-DEPOSIT] Received: ₱${amount} ${currency}, ref="${reference}", sender="${senderName}", txn=${transactionId}`);

            // Schedule async processing (return 200 immediately — Wise requires fast response)
            await ctx.scheduler.runAfter(0, internal.payments.processDeposit, {
                referenceText: reference,
                amount,
                currency,
                transactionId,
                senderName: senderName || undefined,
            });

            return new Response(JSON.stringify({ status: 'ok', transactionId }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        } catch (error) {
            console.error('[WISE-DEPOSIT] Error:', error);
            return new Response(JSON.stringify({ error: 'Internal error' }), {
                status: 500, // Acknowledge only after enqueue succeeds so Wise can retry.
                headers: { 'Content-Type': 'application/json' },
            });
        }
    }),
});

// POST /xendit-webhook
// Xendit invoice callbacks (GCash, Maya, card). Every request must carry the
// account's verification token in `x-callback-token`, compared against
// XENDIT_CALLBACK_TOKEN. Feature-off (503) when that env var is missing.
// Settles the pay token through the same shared path as Wise; idempotent.
http.route({
    path: '/xendit-webhook',
    method: 'POST',
    handler: httpAction(async (ctx, request) => {
        const expected = process.env.XENDIT_CALLBACK_TOKEN;
        if (!expected || !process.env.XENDIT_SECRET_KEY) return jsonResponse({ status: 'disabled' }, 503);
        const { safeEqual, parseInvoiceCallback } = await import('../lib/payments/xendit');
        const got = request.headers.get('x-callback-token');
        if (!got || !safeEqual(got, expected)) return jsonResponse({ error: 'unauthorized' }, 401);

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return jsonResponse({ error: 'bad json' }, 400);
        }
        const callback = parseInvoiceCallback(body);
        if (!callback) {
            // Not an invoice event (or a dashboard test ping). Acknowledge it.
            return jsonResponse({ status: 'ignored' });
        }
        const result = await ctx.runMutation(internal.xendit.handleInvoiceCallback, callback);
        return jsonResponse({ status: 'ok', result: result.result });
    }),
});

const STUDIO_MAX_PHOTOS = 12;
const STUDIO_MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const STUDIO_MAX_RESULT_BYTES = 64 * 1024;

type StudioCallbackBody = {
    submissionId?: string;
    content?: unknown;
    images?: Record<string, unknown>;
    unavailableImageCount?: number;
    confirmImageImport?: boolean;
};

/** The existing callback also accepts the generated binaries alongside the result JSON. */
async function receiveStudioFiles(ctx: ActionCtx, request: Request): Promise<Response> {
    if (Number(request.headers.get('content-length')) > STUDIO_MAX_UPLOAD_BYTES + 2 * STUDIO_MAX_RESULT_BYTES) {
        return jsonResponse({ error: 'photo upload too large' }, 413);
    }
    let fields: Iterable<[string, unknown]>;
    let body: StudioCallbackBody | null;
    try {
        const form = await request.formData();
        // Expo's ambient Request type omits the server's iterable FormData API.
        if (!('entries' in form) || typeof form.entries !== 'function') {
            return jsonResponse({ error: 'invalid multipart result' }, 400);
        }
        const [result, extra] = form.getAll('result');
        if (typeof result !== 'string' || extra !== undefined || new TextEncoder().encode(result).length > STUDIO_MAX_RESULT_BYTES) {
            return jsonResponse({ error: 'expected one result JSON field' }, 400);
        }
        body = JSON.parse(result);
        fields = form.entries();
    } catch {
        return jsonResponse({ error: 'invalid multipart result' }, 400);
    }

    const { submissionId, content = {}, unavailableImageCount = 0 } = body ?? {};
    if (typeof submissionId !== 'string' || !submissionId || !Number.isSafeInteger(unavailableImageCount) || unavailableImageCount < 0) {
        return jsonResponse({ error: 'invalid photo import payload' }, 400);
    }

    const files = new Map<string, Blob>();
    let totalBytes = 0;
    for (const [field, file] of fields) {
        if (field === 'result') continue;
        const slot = field.length <= 64 ? normalizeImageKey(field) : null;
        if (!slot || files.has(slot) || !(file instanceof Blob)) {
            return jsonResponse({ error: 'invalid or duplicate photo slot' }, 400);
        }
        totalBytes += file.size;
        if (totalBytes > STUDIO_MAX_UPLOAD_BYTES) return jsonResponse({ error: 'photo upload too large' }, 413);
        files.set(slot, file);
        if (files.size + unavailableImageCount > STUDIO_MAX_PHOTOS) return jsonResponse({ error: 'too many photo slots' }, 400);
    }
    if (!files.size) return jsonResponse({ error: 'expected at least one photo file' }, 400);

    const studioRequest = parseStudioRequestId(submissionId);
    const target = await ctx.runQuery(internal.hyperagent.getStudioFileImportTarget, studioRequest);
    if (!target) return jsonResponse({ status: 'ignored', success: false, imageImport: { requested: files.size + unavailableImageCount, imported: 0 } });
    return jsonResponse(await importStudioResult(ctx, {
        submissionId: target,
        content,
        images: {},
        unavailableImageCount,
        round: studioRequest.round,
    }, Object.fromEntries(files)));
}

// POST /hyperagent-callback
// Tendso Studio (Hyperagent) posts the rendered images + copy here.
http.route({
    path: '/hyperagent-callback',
    method: 'POST',
    handler: httpAction(async (ctx, request) => {
        const secret = request.headers.get('X-Tendso-Secret');
        if (!secret || secret !== process.env.TENDSO_CALLBACK_SECRET) {
            return new Response('unauthorized', { status: 401 });
        }
        if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'multipart/form-data') {
            return receiveStudioFiles(ctx, request);
        }

        let body: StudioCallbackBody | null;
        try {
            body = await request.json();
        } catch {
            return new Response('bad json', { status: 400 });
        }

        const { submissionId, unavailableImageCount = 0, confirmImageImport } = body || {};
        const images = body?.images ?? {};
        if (typeof submissionId !== 'string' || !submissionId) {
            return new Response('missing submissionId', { status: 400 });
        }
        if (typeof images !== 'object' || Array.isArray(images)
            || !Number.isSafeInteger(unavailableImageCount) || unavailableImageCount < 0
            || Object.keys(images).length + unavailableImageCount > STUDIO_MAX_PHOTOS) {
            return jsonResponse({ error: 'invalid photo import payload' }, 400);
        }
        const studioRequest = parseStudioRequestId(submissionId);
        const result = {
            submissionId: studioRequest.submissionId as Id<'submissions'>,
            round: studioRequest.round,
            content: body?.content ?? {},
            images,
            unavailableImageCount,
        };

        if (confirmImageImport === true) return jsonResponse(await importStudioResult(ctx, result));
        await ctx.scheduler.runAfter(0, internal.hyperagent.ingestStudioResult, result);
        return jsonResponse({ success: true, status: 'queued' });
    }),
});

// POST /kb/search
// Read-only KEYWORD-FIRST search over the public knowledge base for external
// bots (a Discord coach + an HR responder in the owner-engine app). Gated by a
// shared secret in the `x-kb-secret` header vs KB_SEARCH_SECRET. Returns only
// what a grounding LLM needs (title/category/body text + score) plus a `mode`
// ('keyword' | 'vector' | 'none') telling callers how to read `score`. See
// convex/kb.ts for the search itself.
http.route({
    path: '/kb/search',
    method: 'POST',
    handler: httpAction(async (ctx, request) => {
        const secret = request.headers.get('x-kb-secret');
        const expected = process.env.KB_SEARCH_SECRET;
        if (!expected || !secret || secret !== expected) {
            return jsonResponse({ error: 'unauthorized' }, 401);
        }

        let body: { query?: unknown; topK?: unknown };
        try {
            body = await request.json();
        } catch {
            return jsonResponse({ error: 'query required' }, 400);
        }

        const query = typeof body.query === 'string' ? body.query.trim() : '';
        if (!query) {
            return jsonResponse({ error: 'query required' }, 400);
        }
        const topK = typeof body.topK === 'number' ? body.topK : 5;

        const started = Date.now();
        const result = await ctx.runAction(internal.kb.search, { query, topK });
        // Structured, PII-free logging: never the raw query text.
        console.log(
            `[KB-SEARCH] len=${query.length} topK=${topK} mode=${result.mode} hits=${result.articles.length} ` +
            `maxScore=${result.maxScore.toFixed(3)} err=${result.error ?? 'none'} ms=${Date.now() - started}`,
        );

        return jsonResponse(result, 200);
    }),
});

// POST /kb/ask
// Full Knowledge Hub answer for external bots (owner-engine's Field Coach). Runs
// the SAME RAG the web Knowledge Hub uses — retrieval + Gemini generation over the
// requested workspace — and, when the KB genuinely can't answer, fires the exact
// same Discord escalation loop the web ask() uses (post → thread → re-ping →
// learn-back). Secret-gated (x-kb-secret vs KB_SEARCH_SECRET, same as /kb/search).
//
// Body: { question: string, workspace?: 'help' | 'wiki' (default 'wiki'), discordUserId?: string }
// Reply: { answer, answered, grounded, sources, escalated }
//   answered=false  → the KB had no answer (and we escalated if enabled)
//   escalated=true  → an escalation was scheduled (respects KB_ESCALATION_ENABLED)
http.route({
    path: '/kb/ask',
    method: 'POST',
    handler: httpAction(async (ctx, request) => {
        const secret = request.headers.get('x-kb-secret');
        const expected = process.env.KB_SEARCH_SECRET;
        if (!expected || !secret || secret !== expected) {
            return jsonResponse({ error: 'unauthorized' }, 401);
        }

        let body: { question?: unknown; workspace?: unknown; discordUserId?: unknown; fieldCoachRef?: unknown };
        try {
            body = await request.json();
        } catch {
            return jsonResponse({ error: 'question required' }, 400);
        }

        const question = typeof body.question === 'string' ? body.question.trim() : '';
        if (!question) {
            return jsonResponse({ error: 'question required' }, 400);
        }
        // Field-agent questions default to the internal 'wiki'; 'help' is the public
        // Help Center. Anything else falls back to 'wiki'.
        const workspace = body.workspace === 'help' ? 'help' : 'wiki';
        const discordUserId = typeof body.discordUserId === 'string' ? body.discordUserId : undefined;
        // Opaque handle the Field Coach sends so we can call it back once the
        // escalation is answered. Carried through untouched (never parsed); present
        // only for Field-Coach asks. Bounded to keep a stray value from bloating rows.
        const fieldCoachRef =
            typeof body.fieldCoachRef === 'string' && body.fieldCoachRef.trim()
                ? body.fieldCoachRef.trim().slice(0, 200)
                : undefined;

        const started = Date.now();
        const result = await ctx.runAction(internal.knowledgeAI.answerQuery, {
            query: question,
            workspace,
            source: 'discord',
            discordUserId,
        });

        // Escalate on a genuine content gap (never on a transient generation outage —
        // runRag keeps answered=true in that case). Reuses the web Knowledge Hub's
        // loop; createAndPost then dedups + drops off-topic questions on its own.
        const escalationFlag = process.env.KB_ESCALATION_ENABLED;
        const escalationEnabled = escalationFlag === '1' || escalationFlag === 'true';
        let escalated = false;
        if (!result.answered && escalationEnabled) {
            escalated = true;
            await ctx.scheduler.runAfter(0, internal.escalations.createAndPost, {
                question: question.slice(0, 500),
                workspace,
                origin: 'coach',
                fieldCoachRef,
            });
        }

        console.log(
            `[KB-ASK] len=${question.length} ws=${workspace} answered=${result.answered} ` +
            `grounded=${result.grounded} escalated=${escalated} ms=${Date.now() - started}`,
        );

        return jsonResponse(
            {
                answer: result.answer,
                answered: result.answered,
                grounded: result.grounded,
                sources: result.sources,
                escalated,
            },
            200,
        );
    }),
});

// ---- Creator-link attribution (docs/v2-api-creators.md) ----
// Called straight from the browser and the app, so they allow any origin and
// carry no cookies. The caller's IP is read here, salted and hashed with
// ATTRIBUTION_IP_SALT, and only the hash goes further. Without the salt the
// network match is simply off; nothing raw is ever stored.
const attributionCors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
};
const attributionJson = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...attributionCors } });
const attributionPreflight = httpAction(async () => new Response(null, { status: 204, headers: attributionCors }));

async function readAttributionBody(request: Request): Promise<Record<string, unknown> | null> {
    try {
        const raw = await request.text();
        if (raw.length > 4096) return null;
        const body = raw ? JSON.parse(raw) : {};
        return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch {
        return null;
    }
}

const optionalString = (value: unknown) => (typeof value === 'string' ? value : undefined);

// POST /attribution/click  { handle, kind: "shop" | "earn", cookieId? }
http.route({ path: '/attribution/click', method: 'OPTIONS', handler: attributionPreflight });
http.route({
    path: '/attribution/click',
    method: 'POST',
    handler: httpAction(async (ctx, request) => {
        const body = await readAttributionBody(request);
        const handle = optionalString(body?.handle);
        const kind = body?.kind;
        if (!handle || (kind !== 'shop' && kind !== 'earn')) return attributionJson({ error: 'handle and kind are required' }, 400);
        const ipHash = await hashIp(clientIpFromHeaders(request.headers), process.env.ATTRIBUTION_IP_SALT);
        const result = await ctx.runMutation(internal.attribution.recordClickInternal, {
            handle,
            kind,
            cookieId: optionalString(body?.cookieId),
            ipHash: ipHash ?? undefined,
            userAgent: request.headers.get('user-agent') ?? undefined,
        });
        return attributionJson(result);
    }),
});

// POST /attribution/suggest  { cookieId? }  (optional Authorization: Bearer <Clerk JWT>)
// Read-only: returns who to ASK about, never attributes.
http.route({ path: '/attribution/suggest', method: 'OPTIONS', handler: attributionPreflight });
http.route({
    path: '/attribution/suggest',
    method: 'POST',
    handler: httpAction(async (ctx, request) => {
        const body = await readAttributionBody(request);
        if (!body) return attributionJson({ error: 'invalid body' }, 400);
        const ipHash = await hashIp(clientIpFromHeaders(request.headers), process.env.ATTRIBUTION_IP_SALT);
        let clerkId: string | undefined;
        try {
            clerkId = (await ctx.auth.getUserIdentity())?.subject;
        } catch {
            clerkId = undefined;
        }
        const suggestion = await ctx.runQuery(internal.attribution.suggestInternal, {
            cookieId: optionalString(body.cookieId),
            ipHash: ipHash ?? undefined,
            clerkId,
        });
        return attributionJson({ suggestion });
    }),
});

export default http;
