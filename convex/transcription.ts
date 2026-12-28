"use node";

/**
 * Interview transcription: the recording on R2, through Groq Whisper, onto the
 * submission. Scheduled by submissions.update when an interview is attached,
 * from the web and from the mobile app alike.
 *
 * NODE RUNTIME ON PURPOSE. This ran in Convex's default runtime, where a
 * function may use 64 MB. An interview video is bigger than that, so the action
 * ran out of memory ("JavaScript execution ran out of memory") and was killed
 * before it could record the failure: the transcript stayed "processing" for
 * good. A Node action may use 512 MB.
 *
 * Memory, roughly: the file once (read into a buffer of its own size) and its
 * chunks, which copy it once more. A file over MAX_MEDIA_BYTES fails with that
 * reason instead of running out; /api/transcribe, which the success screen
 * calls and which has far more memory, still takes it.
 *
 * Calls Groq directly. DO NOT replace with a round-trip to the Next.js app: see
 * docs/changes/MOBILE-PARTY-FIX-TRANSCRIBE.md for the incident (2026-04-23)
 * where that pattern 404'd in production, because Clerk middleware blocked the
 * server-to-server call and Convex in the cloud cannot reach localhost in dev.
 * Chunking is lib/services/media-chunker.ts.
 *
 * Env vars required on the Convex deployment: GROQ_API_KEY, R2_PUBLIC_URL.
 */

import { v } from 'convex/values';
import { internalAction } from './_generated/server';
import { internal } from './_generated/api';
import { chunkMediaFile, getFileExtension } from './lib/mediaChunker';
import { interviewRecordingFingerprint, interviewRecordingSources } from './lib/interviewRecording';
import { isUnreadAnswer } from './lib/ownerApp';

/** The file and its chunks, twice this, have to fit in a Node action's 512 MB. */
const MAX_MEDIA_BYTES = 200 * 1024 * 1024;

/** Longer than an action may run (10 minutes): a transcription still "processing" by then was killed. */
const STALL_AFTER_MS = 15 * 60 * 1000;

const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

/**
 * POST one media chunk to Groq Whisper and return the transcript text.
 * Retries once on transient connection errors. Throws on unrecoverable failures.
 */
async function callGroqWhisper(chunk: ArrayBuffer, filename: string, groqKey: string): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([chunk]), filename);
    form.append('model', 'whisper-large-v3');
    form.append('response_format', 'json');

    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
                method: 'POST',
                headers: { Authorization: `Bearer ${groqKey}` },
                body: form,
            });
            if (!res.ok) {
                const text = await res.text().catch(() => '');
                throw new Error(`Groq API ${res.status}: ${text.slice(0, 300)}`);
            }
            const json = (await res.json()) as { text?: unknown };
            return typeof json?.text === 'string' ? json.text : '';
        } catch (err) {
            const e = err as { code?: string; cause?: { code?: string }; message?: string };
            const isTransient =
                e?.code === 'ECONNRESET' ||
                e?.cause?.code === 'ECONNRESET' ||
                /Connection error|fetch failed|network/i.test(e?.message || '');
            if (isTransient && attempt < 2) {
                await new Promise((r) => setTimeout(r, 3000));
                continue;
            }
            throw err;
        }
    }
    throw new Error('Groq transcription failed after retries');
}

/**
 * The response body in one buffer of its own size. `arrayBuffer()` keeps every
 * piece as it arrives and then copies them all into one buffer: twice the file
 * at the peak.
 */
async function readBody(res: Response): Promise<ArrayBuffer> {
    const length = Number(res.headers.get('content-length'));
    // A compressed body arrives longer than the length it declares.
    if (!res.body || res.headers.get('content-encoding') || !Number.isSafeInteger(length) || length <= 0) {
        return await res.arrayBuffer();
    }
    const out = new Uint8Array(length);
    let at = 0;
    for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
        if (at + piece.length > length) throw new Error(`The download ran past its ${length} bytes`);
        out.set(piece, at);
        at += piece.length;
    }
    if (at !== length) throw new Error(`The download stopped at ${at} of ${length} bytes`);
    return out.buffer;
}

/** A storage id, R2 key or URL as a fetchable URL, or null. */
function mediaUrlOf(raw: string | null | undefined, r2Prefix: string | undefined): string | null {
    if (!raw) return null;
    if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
    if (/^(images|videos|audio)\//.test(raw) && r2Prefix) return `${r2Prefix}/${raw}`;
    return null;
}

/** Download one recording, split it if Groq needs that, and return its transcript. Also used by convex/aiPipeline/steps.ts for owner-app answer clips. */
export async function transcribeFrom(mediaUrl: string, groqKey: string): Promise<string> {
    console.log(`[transcribeMedia] Fetching ${mediaUrl}`);
    const mediaRes = await fetch(mediaUrl);
    if (!mediaRes.ok) {
        throw new Error(`Failed to download media (HTTP ${mediaRes.status}): ${mediaUrl}`);
    }
    const declaredBytes = Number(mediaRes.headers.get('content-length'));
    if (declaredBytes > MAX_MEDIA_BYTES) {
        await mediaRes.body?.cancel();
        throw new Error(`The recording is ${mb(declaredBytes)}MB; this transcribes up to ${mb(MAX_MEDIA_BYTES)}MB`);
    }
    const contentType = mediaRes.headers.get('content-type') || '';
    const buffer = await readBody(mediaRes);
    if (buffer.byteLength > MAX_MEDIA_BYTES) {
        throw new Error(`The recording is ${mb(buffer.byteLength)}MB; this transcribes up to ${mb(MAX_MEDIA_BYTES)}MB`);
    }
    console.log(`[transcribeMedia] Downloaded ${mb(buffer.byteLength)}MB, content-type="${contentType}"`);

    // Chunk if necessary — handles webm/mp3/wav/mp4. Files under the limit
    // return as a single-element array. An MP4 or MOV video comes back as its
    // audio track alone.
    const chunks = chunkMediaFile(buffer, contentType, undefined, mediaUrl);
    const extension = getFileExtension(contentType, mediaUrl);
    console.log(`[transcribeMedia] Split into ${chunks.length} chunk(s)`);

    // Transcribe each chunk. Serial rather than parallel to respect Groq's
    // rate limits and avoid memory spikes for very large files.
    const transcripts: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
        const filename = chunks.length > 1
            ? `chunk-${i + 1}-of-${chunks.length}.${extension}`
            : `audio.${extension}`;
        console.log(`[transcribeMedia] Groq request ${i + 1}/${chunks.length} (${mb(chunks[i].byteLength)}MB)`);
        transcripts.push(await callGroqWhisper(chunks[i], filename, groqKey));
    }

    const fullTranscript = transcripts.join(' ').trim();
    if (!fullTranscript) {
        throw new Error('Groq returned an empty transcript');
    }
    return fullTranscript;
}

/**
 * Read the owner-app answers that are only a recording, one at a time, before
 * their Studio draft starts. A clip that fails twice is left unread, and the
 * admin is told how many there are.
 */
export const transcribeOwnerAnswers = internalAction({
    args: { submissionId: v.id('submissions'), round: v.number() },
    handler: async (ctx, { submissionId, round }): Promise<void> => {
        const sub = await ctx.runQuery(internal.submissions.getByIdInternal, { id: submissionId });
        if (sub?.studioRound?.number !== round) return;
        const groqKey = process.env.GROQ_API_KEY;
        const r2Prefix = process.env.R2_PUBLIC_URL?.replace(/\/$/, '');
        if (!groqKey) console.error('[transcribeOwnerAnswers] GROQ_API_KEY env var not set on this Convex deployment');
        for (const answer of groqKey ? (sub.ownerInterview ?? []).filter(isUnreadAnswer) : []) {
            const url = mediaUrlOf(answer.mediaUrl, r2Prefix);
            for (let attempt = 1; url && attempt <= 2; attempt++) {
                let transcript: string;
                try {
                    transcript = await transcribeFrom(url, groqKey!);
                } catch (error) {
                    console.warn(`[transcribeOwnerAnswers] ${submissionId} answer ${answer.index}, try ${attempt}:`,
                        error instanceof Error ? error.message : error);
                    continue;
                }
                const saved = await ctx.runMutation(internal.studioDraft.saveAnswerTranscript, {
                    submissionId, round, index: answer.index, mediaUrl: answer.mediaUrl!, transcript,
                });
                if (!saved) return;
                break;
            }
        }
        await ctx.runMutation(internal.studioDraft.finishAnswers, { submissionId, round });
    },
});

/** Trigger transcription for a submission's media file. */
export const transcribeMedia = internalAction({
    args: {
        submissionId: v.id('submissions'),
        storageId: v.optional(v.string()),
        mediaType: v.optional(v.union(v.literal('video'), v.literal('audio'))),
        // The audio the mobile app records beside a video interview
        // (interview-audio.m4a). Used only when the video cannot be
        // transcribed: it can stop early (seen: 0:19 of a 1:45 interview).
        audioFallback: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        const recording = await ctx.runQuery(internal.submissions.getByIdInternal, { id: args.submissionId });
        if (!recording) return;
        // A queued job may start after a rejected interview was replaced. It
        // must neither transcribe the old take nor overwrite the new spinner.
        const sources = interviewRecordingSources(recording);
        const r2Prefix = process.env.R2_PUBLIC_URL?.replace(/\/$/, '');
        const resolvedSources = await Promise.all(sources.map(async source => {
            const url = mediaUrlOf(source, r2Prefix);
            if (url) return url;
            try { return await ctx.storage.getUrl(source.replace(/^convex:/, '') as any); }
            catch { return null; }
        }));
        const belongsToRecording = (source: string) => sources.includes(source) || resolvedSources.includes(source);
        if (!sources.length || (args.storageId && !belongsToRecording(args.storageId))) return;
        const expectedRecording = interviewRecordingFingerprint(recording);
        // Mark as processing so UIs can show a spinner while Groq works.
        const startedAt = Date.now();
        const processing = await ctx.runMutation(internal.submissions.updateTranscriptionStatus, {
            submissionId: args.submissionId,
            status: 'processing',
            expectedRecording,
        });
        if (processing === false) return;
        // Nothing below runs if this action is killed (out of memory, or past
        // its time limit), so a later check fails it if it never finished.
        await ctx.scheduler.runAfter(STALL_AFTER_MS, internal.submissions.failStalledTranscription, {
            submissionId: args.submissionId,
            startedAt,
            expectedRecording,
        });

        try {
            const groqKey = process.env.GROQ_API_KEY;
            if (!groqKey) {
                throw new Error('GROQ_API_KEY env var not set on this Convex deployment');
            }

            // Resolve the storageId/URL/path to a fetchable HTTPS URL.
            let mediaUrl = mediaUrlOf(args.storageId, r2Prefix);
            // Fallback: re-read the submission fields directly.
            if (!mediaUrl) {
                const candidates = [recording.videoUrl, recording.audioUrl, recording.videoStorageId, recording.audioStorageId];
                mediaUrl = candidates.map((c) => c ? mediaUrlOf(c, r2Prefix) ?? resolvedSources[sources.indexOf(c)] : null).find(Boolean) ?? null;
            }
            if (!mediaUrl) {
                throw new Error(`Could not resolve a fetchable URL for storageId "${args.storageId}"`);
            }
            const fallbackUrl = args.audioFallback && belongsToRecording(args.audioFallback)
                ? mediaUrlOf(args.audioFallback, r2Prefix) ?? resolvedSources[sources.indexOf(args.audioFallback)] : null;

            let fullTranscript: string;
            try {
                fullTranscript = await transcribeFrom(mediaUrl, groqKey);
            } catch (videoError) {
                if (!fallbackUrl) throw videoError;
                const reason = videoError instanceof Error ? videoError.message : String(videoError);
                console.warn(`[transcribeMedia] ${reason}; transcribing the audio recorded beside the video instead`);
                fullTranscript = await transcribeFrom(fallbackUrl, groqKey);
            }

            const saved = await ctx.runMutation(internal.submissions.updateTranscription, {
                submissionId: args.submissionId,
                transcription: fullTranscript,
                expectedRecording,
            });
            if (saved === false) return;
            console.log(`[transcribeMedia] Saved transcript for ${args.submissionId} (${fullTranscript.length} chars)`);
        } catch (error) {
            const reason = error instanceof Error ? error.message : 'Unknown transcription error';
            console.error(`[transcribeMedia] submissionId=${args.submissionId}:`, reason);
            await ctx.runMutation(internal.submissions.updateTranscriptionStatus, {
                submissionId: args.submissionId,
                status: 'failed',
                error: reason,
                expectedRecording,
            });
        }
    },
});
