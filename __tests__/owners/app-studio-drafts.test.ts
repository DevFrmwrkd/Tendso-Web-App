import { convexTest } from 'convex-test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientEmailsFor, studioDraftProblem, studioDraftSendNotice, unreadRecordingsNotice, type SubmissionDoc } from '../../app/admin/submissions/[id]/_components/review';
import { api, internal } from '../../convex/_generated/api';
import type { Doc, Id } from '../../convex/_generated/dataModel';
import { appDraftsEnabled, parseStudioRequestId, studioRequestId } from '../../convex/lib/studioRound';
import schema from '../../convex/schema';
import { studioDraftFingerprint } from '../../lib/studioDraftContent';

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './admin.ts': () => import('../../convex/admin'),
    './airtable.ts': () => import('../../convex/airtable'),
    './aiPipeline/orchestrator.ts': () => import('../../convex/aiPipeline/orchestrator'),
    './analytics.ts': () => import('../../convex/analytics'),
    './buildProgress.ts': () => import('../../convex/buildProgress'),
    './files.ts': () => import('../../convex/files'),
    './generatedWebsites.ts': () => import('../../convex/generatedWebsites'),
    './http.ts': () => import('../../convex/http'),
    './hyperagent.ts': () => import('../../convex/hyperagent'),
    './ownerApp.ts': () => import('../../convex/ownerApp'),
    './ownerEmails.ts': () => import('../../convex/ownerEmails'),
    './ownerInbox.ts': () => import('../../convex/ownerInbox'),
    './owners.ts': () => import('../../convex/owners'),
    './studioDraft.ts': () => import('../../convex/studioDraft'),
    './submissions.ts': () => import('../../convex/submissions'),
    './transcription.ts': () => import('../../convex/transcription'),
    './websiteContent.ts': () => import('../../convex/websiteContent'),
};
const NOW = Date.UTC(2026, 11, 28, 9);
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
const R2 = 'https://r2.example.test', APP = 'https://app.example.test', STUDIO = 'https://studio.example.test/run';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
const copy = {
    heroHeadline: 'Fresh cuts, friendly service', aboutDescription: 'A neighborhood barbershop.',
    services: [{ name: 'Haircut', description: 'A clean, classic cut.' }],
};
const built = {
    templateName: 'barbershop:BP', extractedContent: { hero: { headline: copy.heroHeadline } },
    websiteContent: { businessName: 'Corner Barber', tagline: copy.heroHeadline, aboutText: copy.aboutDescription },
};

// Loading a module takes real time, which the fake clock would not wait for.
beforeAll(async () => { await Promise.all(Object.values(modules).map(load => load())); }, 60_000);
beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
    for (const [key, value] of Object.entries({
        APP_STUDIO_DRAFTS: 'all', AI_PIPELINE_ENABLED: '', RESEND_API_KEY: '', GROQ_API_KEY: 'groq', R2_PUBLIC_URL: R2,
        NEXT_PUBLIC_APP_URL: APP, HYPERAGENT_WEBHOOK_URL: STUDIO, HYPERAGENT_WEBHOOK_TOKEN: 'token',
        TENDSO_CALLBACK_SECRET: 'callback', INTERNAL_API_SECRET: 'internal',
    })) vi.stubEnv(key, value);
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

type StudioJob = { submissionId: string; transcript: string; qa: { q: string; a: string }[] };

async function world() {
    const t = convexTest(schema, modules);
    const creatorId = await t.run(async ctx => {
        await ctx.db.insert('creators', { clerkId: 'admin', email: 'admin@example.test', role: 'admin', status: 'active' });
        return ctx.db.insert('creators', { clerkId: 'agent', email: 'agent@example.test', role: 'creator', status: 'active', certifiedAt: NOW - 1 });
    });
    vi.stubEnv('SELF_SERVE_CREATOR_ID', creatorId);
    const agent = t.withIdentity({ subject: 'agent', email: 'agent@example.test' });
    const admin = t.withIdentity({ subject: 'admin', email: 'admin@example.test' });
    const owner = t.withIdentity({ subject: 'owner', email: 'owner@example.test', emailVerified: true, name: 'Sam' });
    await owner.mutation(api.owners.ensure, { name: 'Sam', phone: '09171234567' });

    const studio: StudioJob[] = [];
    let builds = 0;
    /** What the services do; a test changes these to break one. */
    const services = { unreadable: new Set<string>(), buildStatus: 200 };
    let lastClip = '';
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url === STUDIO) {
            studio.push(JSON.parse(String(init?.body)));
            return Response.json({ ok: true });
        }
        if (url === `${APP}/api/internal/ai-pipeline-build`) {
            builds++;
            return services.buildStatus === 200 ? Response.json({ ...built, html: `<html>Draft ${builds}</html>` }) : new Response(null, { status: services.buildStatus });
        }
        if (url.startsWith('https://api.groq.com/')) return Response.json({ text: `Heard ${lastClip}` });
        if (url.startsWith(`${R2}/`)) {
            lastClip = url.slice(R2.length + 1);
            return services.unreadable.has(lastClip) ? new Response(null, { status: 404 })
                : new Response(new Uint8Array(64), { headers: { 'Content-Type': 'audio/mpeg' } });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    }));

    /** Run everything due now, then everything due within `ms`. */
    const run = async (ms = 0) => {
        for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(1); await t.finishInProgressScheduledFunctions(); }
        for (let left = ms; left > 0; left -= 15 * SECOND) {
            await vi.advanceTimersByTimeAsync(Math.min(left, 15 * SECOND));
            await t.finishInProgressScheduledFunctions();
        }
    };
    const row = async (id: Id<'submissions'>) => (await t.run(ctx => ctx.db.get(id))) as Doc<'submissions'>;
    const website = (id: Id<'submissions'>) => t.run(ctx => ctx.db.query('generatedWebsites').withIndex('by_submissionId', q => q.eq('submissionId', id)).first());
    const contents = () => t.run(ctx => ctx.db.query('websiteContent').collect());
    const jobs = (name: string) => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.name === name));
    const patch = (id: Id<'submissions'>, fields: Partial<Doc<'submissions'>>) => t.run(ctx => ctx.db.patch(id, fields));
    const storeHtml = (html: string) => t.run(ctx => ctx.storage.store(new Blob([html], { type: 'text/html' })));

    const creatorDraft = async (recording = true) => {
        const id = await agent.mutation(api.submissions.create, {
            creatorId, businessName: 'Corner Barber', businessType: 'Barber/Salon', ownerName: 'Sam', ownerPhone: '09171234567',
            ownerEmail: 'owner@example.test', address: '1 Main Street', city: 'Marikina',
            photos: ['images/1.jpg', 'images/2.jpg', 'images/3.jpg'],
        });
        if (recording) await agent.mutation(api.submissions.update, { id, audioStorageId: 'audio/interview.mp3' });
        return id;
    };
    const creatorSend = async (recording = true) => {
        const id = await creatorDraft(recording);
        await agent.mutation(api.submissions.submit, { id });
        return id;
    };
    /** `recorded` lists the answers that are only a clip; the rest are typed. */
    const ownerSend = async (recorded: number[] = []) => {
        const submissionId = await owner.mutation(api.ownerApp.createDraft, {
            businessType: 'Barber/Salon', businessName: 'Corner Barber', address: '1 Main Street', city: 'Marikina',
        });
        for (let index = 0; index < 10; index++) await owner.mutation(api.ownerApp.saveAnswer, {
            submissionId, index, lang: 'en',
            ...(recorded.includes(index) ? { mediaUrl: `${R2}/audio/a${index}.mp3`, mediaType: 'audio' as const } : { answerText: `Typed ${index}` }),
        });
        for (let index = 0; index < 3; index++) await owner.mutation(api.ownerApp.saveShot, { submissionId, index, url: `${R2}/images/${index}.jpg` });
        await owner.mutation(api.ownerApp.submit, { submissionId });
        return submissionId;
    };
    const callback = async (requestId: string, multipart = false, name = 'hero') => {
        const headers: Record<string, string> = { 'X-Tendso-Secret': 'callback' };
        let body: BodyInit;
        if (multipart) {
            const form = new FormData();
            form.set('result', JSON.stringify({ submissionId: requestId, content: copy }));
            form.set('enhanced_hero', new Blob([JPEG, name], { type: 'image/jpeg' }), 'hero.jpg');
            body = form;
        } else {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify({ submissionId: requestId, content: copy, images: {}, confirmImageImport: true });
        }
        const response = await t.fetch('/hyperagent-callback', { method: 'POST', headers, body });
        expect(response.status).toBe(200);
        return await response.json() as { status: string };
    };
    /** Studio answers the last job, and the draft builds. */
    const answer = async () => {
        await callback(studio[studio.length - 1].submissionId);
        await run();
    };
    const reject = (submissionId: Id<'submissions'>) => admin.mutation(api.admin.rejectSubmission, { submissionId, adminId: 'admin', reason: 'Retake the photos.' });
    const resend = async (id: Id<'submissions'>) => { await agent.mutation(api.submissions.submit, { id }); await run(); };
    const manualBuild = async (submissionId: Id<'submissions'>, htmlStorageId?: Id<'_storage'>) => admin.mutation(api.generatedWebsites.upsert, {
        submissionId, templateName: 'barbershop:BP', extractedContent: { hero: { headline: 'By hand' } }, status: 'draft',
        htmlStorageId: htmlStorageId ?? await storeHtml('<html>By hand</html>'),
    });
    const previewEmails = async () => (await jobs('ownerEmails:send')).filter(job => (job.args[0] as { kind: string }).kind === 'preview_ready');

    /** files.getUrl opens any storage ID, so no value the owner can read may be the held page's. */
    const expectNoPageLink = async (submissionId: Id<'submissions'>) => {
        const mine = await owner.query(api.submissions.getById, { id: submissionId });
        expect(mine?._id).toBe(submissionId);
        const shown = await owner.query(api.ownerApp.getSubmission, { submissionId });
        const storageIds: string[] = [];
        JSON.stringify([mine, shown], (_key, value) => { if (typeof value === 'string') storageIds.push(value); return value; });
        const page = (await website(submissionId))?.htmlStorageId;
        if (!page) return;
        const link = await t.run(ctx => ctx.storage.getUrl(page));
        expect(link).toEqual(expect.any(String));
        expect(await owner.query(api.files.getMultipleUrls, { storageIds })).not.toContain(link);
        expect(storageIds.filter(value => value.includes(page))).toEqual([]);
    };

    const expectHidden = async (submissionId: Id<'submissions'>) => {
        expect(await previewEmails()).toEqual([]);
        expect((await row(submissionId)).previewReadyAt).toBeUndefined();
        const build = await owner.query(api.ownerApp.getBuild, { submissionId });
        expect(build.phase).toBe('building');
        expect(build.steps.find(step => step.key === 'building_site')?.status).not.toBe('done');
        expect(await owner.query(api.ownerApp.getPreview, { submissionId })).toMatchObject({ ready: false, htmlUrl: null, inlineHtml: null });
        expect(await owner.query(api.generatedWebsites.getBySubmissionId, { submissionId })).toBeNull();
        expect(await owner.query(api.websiteContent.getBySubmissionId, { submissionId })).toBeNull();
        await expect(owner.mutation(api.ownerApp.approvePreview, { submissionId })).rejects.toThrow('still being built');
        await expectNoPageLink(submissionId);
        await t.mutation(internal.ownerInbox.captureSiteUpdates, { submissionId });
        expect((await t.run(ctx => ctx.db.query('ownerSiteEvents').collect())).filter(event => event.type === 'preview_ready')).toEqual([]);
    };
    const expectSends = async (submissionId: Id<'submissions'>) => {
        expect(await admin.mutation(api.studioDraft.claimPreviewSend, { submissionId })).toMatchObject({ send: true, claimedAt: expect.any(Number) });
        expect(await admin.mutation(api.studioDraft.claimPreviewSend, { submissionId })).toMatchObject({ send: false });
        expect(await owner.query(api.ownerApp.getBuild, { submissionId })).toMatchObject({ phase: 'ready_to_check', doneCount: 4 });
        expect(await owner.query(api.ownerApp.getPreview, { submissionId })).toMatchObject({ ready: true });
    };
    const steps = async (submissionId: Id<'submissions'>) => (await owner.query(api.ownerApp.getBuild, { submissionId })).steps.map(step => step.status);
    return { t, agent, admin, owner, studio, services, run, row, website, contents, jobs, patch, storeHtml, creatorDraft, creatorSend, ownerSend,
        callback, answer, reject, resend, manualBuild, previewEmails, expectHidden, expectSends, steps, buildCount: () => builds };
}
type World = Awaited<ReturnType<typeof world>>;

/** A creator capture whose automatic draft is finished and held. */
async function readyCapture(w: World) {
    const id = await w.creatorSend();
    await w.run(15 * SECOND);
    await w.answer();
    expect((await w.row(id)).studioDraft).toEqual({ status: 'ready', attempt: 1 });
    return id;
}

describe('the setting and the Studio reference', () => {
    it.each([
        [undefined, false], ['', false], [' , ', false], ['all', true], [' ALL ', true],
        ['test@example.test', false], ['x@y.test, Owner@Example.test ', true],
    ])('APP_STUDIO_DRAFTS=%j gives %s', (value, expected) => {
        expect(appDraftsEnabled({ APP_STUDIO_DRAFTS: value }, 'owner@example.test')).toBe(expected);
    });
    it('never matches a missing email, and round-trips the round number', () => {
        expect(appDraftsEnabled({ APP_STUDIO_DRAFTS: 'a@b.test' }, undefined)).toBe(false);
        expect(appDraftsEnabled({}, undefined)).toBe(false);
        expect(studioRequestId('abc', 1)).toBe('abc');
        for (const round of [1, 2, 14]) expect(parseStudioRequestId(studioRequestId('abc', round))).toEqual({ submissionId: 'abc', round });
    });
});

describe('automatic first drafts for the apps', { timeout: 30_000 }, () => {
    it('takes a creator capture from submit to one held draft, then one send', async () => {
        const w = await world();
        const id = await w.creatorSend();
        expect(await w.row(id)).toMatchObject({ studioDraft: { status: 'waiting', attempt: 0 }, studioRound: { number: 1, baseAttempt: 0 }, airtableSyncStatus: 'pending_push' });
        await w.run(15 * SECOND);
        expect(w.studio).toHaveLength(1);
        expect(w.studio[0]).toMatchObject({ submissionId: id, transcript: 'Heard audio/interview.mp3' });
        await w.expectHidden(id);
        await w.answer();
        expect(await w.row(id)).toMatchObject({ studioDraft: { status: 'ready', attempt: 1 }, previewHeldAt: expect.any(Number) });
        await w.expectHidden(id);
        await w.run(4 * HOUR);
        expect((await w.row(id)).studioDraft).toEqual({ status: 'ready', attempt: 1 });
        await w.expectSends(id);
        expect(w.studio).toHaveLength(1);
        expect(w.buildCount()).toBe(1);
    });

    it('takes a typed owner-app order to one held draft with honest steps', async () => {
        const w = await world();
        const id = await w.ownerSend();
        expect((await w.row(id)).studioRound?.answersDoneAt).toEqual(expect.any(Number));
        await w.run();
        expect(await w.jobs('transcription:transcribeOwnerAnswers')).toEqual([]);
        expect(await w.jobs('buildProgress:startPipeline')).toEqual([]);
        expect(await w.steps(id)).toEqual(['done', 'running', 'running', 'pending']);
        await w.expectHidden(id);
        await w.answer();
        expect(await w.steps(id)).toEqual(['done', 'done', 'done', 'running']);
        await w.expectHidden(id);
        await w.expectSends(id);
        expect(w.studio).toHaveLength(1);
    });
});

describe('waiting for a creator interview', { timeout: 30_000 }, () => {
    it('sends at once when there is no recording', async () => {
        const w = await world();
        await w.creatorSend(false);
        await w.run();
        expect(w.studio).toHaveLength(1);
    });

    it('sends at once when the text is already there, whatever the status says', async () => {
        for (const transcriptionStatus of ['processing', 'failed', 'complete']) {
            const w = await world();
            const id = await w.creatorDraft();
            await w.patch(id, { transcript: 'The interview.', transcriptionStatus });
            await w.agent.mutation(api.submissions.submit, { id });
            expect(await w.jobs('hyperagent:triggerStudioRender')).toHaveLength(1);
        }
    });

    it('waits for a late transcript and pays for Studio once', async () => {
        const w = await world();
        const id = await w.creatorDraft();
        await w.run();
        await w.patch(id, { transcript: undefined, transcriptionStatus: 'processing' });
        await w.agent.mutation(api.submissions.submit, { id });
        await w.run(10 * MINUTE);
        expect(w.studio).toEqual([]);
        await w.t.mutation(internal.submissions.updateTranscription, { submissionId: id, transcription: 'Late interview.' });
        await w.run(15 * SECOND);
        expect(w.studio).toMatchObject([{ transcript: 'Late interview.' }]);
        await w.run(MINUTE);
        expect(w.studio).toHaveLength(1);
    });

    it('gives a failure three minutes from the send, so the success page can retry it', async () => {
        const w = await world();
        w.services.unreadable.add('audio/interview.mp3');
        const id = await w.creatorDraft();
        await w.run();
        expect((await w.row(id)).transcriptionStatus).toBe('failed');
        vi.setSystemTime(NOW + HOUR);
        await w.agent.mutation(api.submissions.submit, { id });
        await w.run(2 * MINUTE);
        expect((await w.row(id)).studioDraft?.status).toBe('waiting');
        await w.t.mutation(api.submissions.recordTranscriptionFromServer, { id, internalSecret: 'internal', transcriptionStatus: 'processing' });
        await w.run(2 * MINUTE);
        expect((await w.row(id)).studioDraft?.status).toBe('waiting');
        await w.t.mutation(api.submissions.recordTranscriptionFromServer, { id, internalSecret: 'internal', transcriptionStatus: 'complete', transcript: 'Recovered.' });
        await w.run(15 * SECOND);
        expect(w.studio).toMatchObject([{ transcript: 'Recovered.' }]);
    });

    it('stops on a lasting failure, never writes without the interview, and restarts from Enhance photos', async () => {
        const w = await world();
        w.services.unreadable.add('audio/interview.mp3');
        const id = await w.creatorSend();
        const enhance = () => w.admin.mutation(api.hyperagent.triggerStudioRenderPublic, { submissionId: id });
        await w.run(MINUTE);
        // Production shows only a ConvexError's data.
        await expect(enhance()).rejects.toMatchObject({ data: expect.stringContaining('still reading the interview') });
        await w.run(4 * MINUTE);
        expect(await w.row(id)).toMatchObject({ studioDraft: { status: 'failed', attempt: 0 }, studioRound: { problem: 'interview' } });
        expect(w.studio).toEqual([]);
        expect(studioDraftProblem(await w.row(id) as SubmissionDoc, false)).toMatch(/couldn’t read the interview/);

        // With no text the button prepares photos only.
        await enhance();
        await w.run();
        await w.answer();
        expect(w.studio).toHaveLength(1);
        expect((await w.row(id)).studioDraft?.status).toBe('failed');

        await w.t.mutation(internal.submissions.updateTranscription, { submissionId: id, transcription: 'Now readable.' });
        expect(studioDraftProblem(await w.row(id) as SubmissionDoc, false)).toMatch(/Press Enhance photos/);
        await enhance();
        await w.run();
        expect((await w.row(id)).studioRound?.problem).toBeUndefined();
        await w.answer();
        expect((await w.row(id)).studioDraft).toEqual({ status: 'ready', attempt: 1 });
        await w.expectHidden(id);
    });

    it('stops a stalled transcription after 20 minutes', async () => {
        const w = await world();
        const id = await w.creatorDraft();
        await w.run();
        await w.patch(id, { transcript: undefined, // A later attempt, so the check on the first one does not fail it at 15 minutes.
            transcriptionStatus: 'processing', transcriptionUpdatedAt: NOW + MINUTE });
        await w.agent.mutation(api.submissions.submit, { id });
        await w.run(19 * MINUTE);
        expect((await w.row(id)).studioDraft?.status).toBe('waiting');
        await w.run(MINUTE + 15 * SECOND);
        expect(await w.row(id)).toMatchObject({ studioDraft: { status: 'failed' }, studioRound: { problem: 'interview' } });
        expect(w.studio).toEqual([]);
    });

    it('keeps a build whose interview is transcribed again', async () => {
        const w = await world();
        const id = await w.creatorSend();
        await w.run(15 * SECOND);
        await w.callback(id);
        expect(await w.t.mutation(internal.studioDraft.begin, { submissionId: id, attempt: 1 })).toBe(true);
        await w.t.mutation(internal.submissions.updateTranscription, { submissionId: id, transcription: 'Said slightly differently.' });
        expect(await w.t.mutation(internal.studioDraft.finish, { submissionId: id, attempt: 1, ...built, htmlStorageId: await w.storeHtml('<html>Draft</html>') })).toBe(true);
        expect((await w.row(id)).studioDraft?.status).toBe('ready');
    });
});

describe('recorded owner answers', { timeout: 30_000 }, () => {
    it('reads mixed answers into Studio without passing them off as typed', async () => {
        const w = await world();
        const id = await w.ownerSend([2, 5]);
        expect(await w.steps(id)).toEqual(['running', 'pending', 'pending', 'pending']);
        expect(w.studio).toEqual([]);
        await w.run();
        expect(w.studio).toHaveLength(1);
        expect(w.studio[0].qa).toHaveLength(10);
        expect(w.studio[0].qa[2].a).toBe('Heard audio/a2.mp3');
        expect(w.studio[0].transcript).toContain('A: Heard audio/a5.mp3');
        const saved = (await w.row(id)).ownerInterview!;
        expect(saved[2]).toMatchObject({ transcript: 'Heard audio/a2.mp3' });
        expect(saved[2]).not.toHaveProperty('answerText');
        const shown = (await w.owner.query(api.ownerApp.getSubmission, { submissionId: id })).interview;
        expect(shown[2]).not.toHaveProperty('transcript');
        expect(unreadRecordingsNotice(await w.row(id) as SubmissionDoc)).toBeNull();
    });

    it('reads an interview that is all recordings', async () => {
        const w = await world();
        await w.ownerSend([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        await w.run();
        expect(w.studio[0].qa.map(pair => pair.a)).toEqual(Array.from({ length: 10 }, (_, i) => `Heard audio/a${i}.mp3`));
    });

    it('goes ahead without a clip it cannot read, and tells the admin', async () => {
        const w = await world();
        w.services.unreadable.add('audio/a2.mp3');
        const id = await w.ownerSend([2, 5]);
        await w.run();
        expect(w.studio[0].qa).toHaveLength(9);
        expect(unreadRecordingsNotice(await w.row(id) as SubmissionDoc)).toMatch(/couldn’t read 1 of/);
        // A clip read after the send is saved, but the draft's own inputs stay as sent.
        const sent = (await w.row(id)).transcript;
        expect(await w.t.mutation(internal.studioDraft.saveAnswerTranscript, {
            submissionId: id, round: 1, index: 2, mediaUrl: `${R2}/audio/a2.mp3`, transcript: 'Late clip',
        })).toBe(true);
        expect((await w.row(id)).ownerInterview![2].transcript).toBe('Late clip');
        expect((await w.row(id)).transcript).toBe(sent);
        for (const wrong of [{ round: 2 }, { mediaUrl: `${R2}/audio/other.mp3` }, { index: 9 }]) {
            expect(await w.t.mutation(internal.studioDraft.saveAnswerTranscript, {
                submissionId: id, round: 1, index: 2, mediaUrl: `${R2}/audio/a2.mp3`, transcript: 'Wrong', ...wrong,
            })).toBe(false);
        }
    });

    it('stops when no answer can be read, and ops can read them again', async () => {
        const w = await world();
        const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
        for (const i of all) w.services.unreadable.add(`audio/a${i}.mp3`);
        const id = await w.ownerSend(all);
        await w.run();
        expect(await w.row(id)).toMatchObject({ studioDraft: { status: 'failed' }, studioRound: { problem: 'interview' } });
        expect(await w.steps(id)).toEqual(['done', 'done', 'done', 'running']);
        expect(studioDraftProblem(await w.row(id) as SubmissionDoc, false)).toMatch(/recorded answers/);
        expect(w.studio).toEqual([]);
        w.services.unreadable.clear();
        expect(await w.t.mutation(internal.studioDraft.retryInterview, { submissionId: id })).toEqual({ round: 1 });
        await w.run();
        expect(w.studio).toHaveLength(1);
        await expect(w.t.mutation(internal.studioDraft.retryInterview, { submissionId: id })).rejects.toThrow('no owner recordings');
        await w.answer();
        await w.expectHidden(id);
        await w.expectSends(id);
    });

    it('sends what it has after 20 minutes if reading never finishes', async () => {
        const w = await world();
        const id = await w.ownerSend([2]);
        const pending = await w.jobs('transcription:transcribeOwnerAnswers');
        await w.t.run(ctx => ctx.scheduler.cancel(pending[0]._id));
        await w.run(19 * MINUTE);
        expect(w.studio).toEqual([]);
        await w.run(MINUTE + 15 * SECOND);
        expect(w.studio).toHaveLength(1);
        expect((await w.row(id)).studioDraft?.status).toBe('waiting');
    });
});

describe('Studio going quiet', { timeout: 30_000 }, () => {
    it('times out after three hours, and a later send has its own clock', async () => {
        const w = await world();
        const id = await w.creatorSend(false);
        await w.run();
        const first = (await w.row(id)).studioRound!.sentAt!;
        vi.setSystemTime(first + 2 * HOUR);
        await w.admin.mutation(api.hyperagent.triggerStudioRenderPublic, { submissionId: id });
        await w.t.mutation(internal.studioDraft.expireRound, { submissionId: id, round: 1, sentAt: first });
        expect((await w.row(id)).studioDraft?.status).toBe('waiting');
        const second = (await w.row(id)).studioRound!.sentAt!;
        await w.t.mutation(internal.studioDraft.expireRound, { submissionId: id, round: 1, sentAt: second });
        expect(await w.row(id)).toMatchObject({ studioDraft: { status: 'failed' }, studioRound: { problem: 'studio_timeout' } });
        expect(studioDraftProblem(await w.row(id) as SubmissionDoc, false)).toMatch(/didn’t send anything back/);
    });
});

describe('resending a rejected capture', { timeout: 30_000 }, () => {
    it.each([false, true])('ignores a round 1 result after the resend (multipart: %s)', async multipart => {
        const w = await world();
        const id = await w.creatorSend();
        await w.run(15 * SECOND);
        await w.reject(id);
        await w.resend(id);
        expect(await w.row(id)).toMatchObject({ studioRound: { number: 2 }, studioDraft: { status: 'waiting', attempt: 0 } });
        expect(w.studio.map(job => job.submissionId)).toEqual([id, `${id}_r2`]);
        const before = await w.row(id);
        expect((await w.callback(id, multipart)).status).toBe('ignored');
        expect(await w.website(id)).toBeNull();
        expect(await w.row(id)).toEqual(before);
        expect((await w.callback(`${id}_r2`, multipart)).status).toBe('imported');
        await w.run();
        expect((await w.row(id)).studioDraft).toEqual({ status: 'ready', attempt: 1 });
    });

    it('deletes the photos of an ignored result', async () => {
        const w = await world();
        const id = await w.creatorSend(false);
        await w.reject(id);
        await w.patch(id, { audioStorageId: 'audio/interview.mp3', transcript: 'Text' });
        await w.resend(id);
        const storageId = await w.storeHtml('photo');
        expect(await w.t.mutation(internal.hyperagent.saveStudioContent, {
            submissionId: id, content: copy, enhancedImages: { enhanced_hero: { storageId, url: 'https://x.test/1', sourceUrl: 'https://x.test/1' } },
        })).toBe(false);
        await w.run();
        expect(await w.t.run(ctx => ctx.storage.get(storageId))).toBeNull();
    });

    it.each(['waiting', 'queued', 'building', 'ready'] as const)('starts clean after a rejection while %s', async stage => {
        const w = await world();
        const id = await w.creatorSend();
        await w.run(15 * SECOND);
        if (stage !== 'waiting') await w.callback(id);
        const old = { submissionId: id, attempt: 1 };
        if (stage === 'building' || stage === 'ready') await w.t.mutation(internal.studioDraft.begin, old);
        if (stage === 'ready') await w.t.mutation(internal.studioDraft.finish, { ...old, ...built, htmlStorageId: await w.storeHtml('<html>Old</html>') });
        expect((await w.row(id)).studioDraft?.status).toBe(stage);
        const oldHtml = (await w.website(id))?.htmlStorageId;
        const oldSent = (await w.row(id)).studioRound!.sentAt!;
        await w.reject(id);
        await w.resend(id);
        const base = stage === 'waiting' ? 0 : 1;
        expect(await w.row(id)).toMatchObject({ studioDraft: { status: 'waiting', attempt: base }, studioRound: { number: 2, baseAttempt: base } });
        for (const field of ['previewHeldAt', 'previewReadyAt', 'previewEmailSentAt']) expect(await w.row(id)).not.toHaveProperty(field);
        expect(await w.contents()).toEqual([]);
        if (oldHtml) expect(await w.t.run(ctx => ctx.storage.get(oldHtml))).toBeNull();

        const before = await w.row(id);
        expect(await w.t.mutation(internal.studioDraft.begin, old)).toBe(false);
        expect(await w.t.mutation(internal.studioDraft.finish, { ...old, ...built, htmlStorageId: await w.storeHtml('<html>Stale</html>') })).toBe(false);
        await w.t.mutation(internal.studioDraft.fail, { ...old, retry: true });
        await w.t.mutation(internal.studioDraft.advance, { submissionId: id, round: 1 });
        await w.t.mutation(internal.studioDraft.expireRound, { submissionId: id, round: 1, sentAt: oldSent });
        expect(await w.row(id)).toEqual(before);

        await w.answer();
        expect((await w.row(id)).studioDraft).toEqual({ status: 'ready', attempt: base + 1 });
        await w.expectHidden(id);
        await w.expectSends(id);
    });

    it.each<[string, (w: World, id: Id<'submissions'>) => Promise<unknown>]>([
        ['an editor save that keeps the same HTML', async (w, id) => w.manualBuild(id, (await w.website(id))!.htmlStorageId)],
        ['a copy edit', async (w, id) => {
            vi.setSystemTime(Date.now() + MINUTE);
            await w.admin.mutation(api.websiteContent.update, { websiteId: (await w.website(id))!._id, tagline: 'Edited' });
        }],
        ['a site built by hand', (w, id) => w.manualBuild(id)],
        ['a site built by hand, with a website address the creator once saved', async (w, id) => {
            await w.patch(id, { websiteUrl: 'https://typed-by-creator.example.test' });
            await w.manualBuild(id);
        }],
    ])('keeps and holds %s', async (_case, edit) => {
        const w = await world();
        const id = await readyCapture(w);
        await edit(w, id);
        const site = await w.website(id);
        await w.reject(id);
        await w.resend(id);
        expect(await w.website(id)).toEqual(site);
        expect(await w.contents()).toHaveLength(1);
        expect(await w.row(id)).toMatchObject({ studioDraft: { status: 'skipped', attempt: 1 }, studioRound: { number: 2 }, previewHeldAt: expect.any(Number) });
        expect(w.studio.map(job => job.submissionId)).toEqual([id, `${id}_r2`]);
        expect(studioDraftSendNotice(await w.row(id) as SubmissionDoc, false)).toMatch(/kept the website/);
        await w.callback(`${id}_r2`, true);
        await w.run();
        expect(await w.website(id)).toMatchObject({ htmlStorageId: site!.htmlStorageId, enhancedImages: { enhanced_hero: expect.anything() } });
        await w.expectHidden(id);
        await w.expectSends(id);
    });

    it('leaves a site with a public history alone', async () => {
        const w = await world();
        const id = await readyCapture(w);
        await w.t.run(async ctx => {
            const site = await ctx.db.query('generatedWebsites').first();
            await ctx.db.patch(site!._id, { publishedUrl: 'https://corner.example.test', publishedAt: NOW });
        });
        const site = await w.website(id);
        await w.reject(id);
        await w.resend(id);
        expect(await w.website(id)).toEqual(site);
        expect(await w.row(id)).toMatchObject({ studioDraft: { status: 'ready', attempt: 1 }, studioRound: { number: 2 } });
        expect(await w.row(id)).not.toHaveProperty('previewHeldAt');
        expect(w.studio).toHaveLength(2);
        expect(w.buildCount()).toBe(1);
    });

    it('gives every round its own retries', async () => {
        const w = await world();
        const id = await readyCapture(w);
        await w.patch(id, { status: 'rejected', studioDraft: { status: 'skipped', attempt: 6 } });
        await w.resend(id);
        w.services.buildStatus = 500;
        await w.callback(`${id}_r2`);
        await w.run();
        expect((await w.row(id)).studioDraft).toMatchObject({ status: 'queued', attempt: 8, retryUsed: true });
        w.services.buildStatus = 200;
        await w.run(45 * SECOND);
        expect((await w.row(id)).studioDraft).toEqual({ status: 'ready', attempt: 8 });
    });
});

describe('orders that keep their old path', { timeout: 30_000 }, () => {
    const legacy = async (w: World, id: Id<'submissions'>) => {
        const row = await w.row(id);
        expect(row.studioRound).toBeUndefined();
        expect(row.studioDraft).toBeUndefined();
        await w.run();
        expect(w.studio).toHaveLength(1);
    };
    it.each([undefined, 'someone-else@example.test'])('does nothing new when the setting is %j', async value => {
        vi.stubEnv('APP_STUDIO_DRAFTS', value);
        const creator = await world();
        const id = await creator.creatorSend();
        await legacy(creator, id);
        const ownerApp = await world();
        const ownerId = await ownerApp.ownerSend([2]);
        expect(await ownerApp.steps(ownerId)).toEqual(['pending', 'pending', 'pending', 'pending']);
        expect(await ownerApp.jobs('buildProgress:startPipeline')).toHaveLength(1);
        await legacy(ownerApp, ownerId);
        await ownerApp.manualBuild(ownerId);
        expect((await ownerApp.row(ownerId)).previewHeldAt).toBeUndefined();
    });
    it.each<[string, Partial<Doc<'submissions'>>]>([
        ['publish_first', { publishPolicy: 'publish_first' }],
        ['comped', { pricingMode: 'comped' }],
        ['giveaway', { giveawayApplication: true, pricingMode: 'comped' }],
        ['once-published', { unpublishedAt: NOW - 1 }],
    ])('leaves a %s order alone', async (_case, fields) => {
        const w = await world();
        const id = await w.creatorDraft();
        await w.patch(id, fields);
        await w.agent.mutation(api.submissions.submit, { id });
        expect((await w.row(id)).studioRound).toBeUndefined();
        expect((await w.row(id)).studioDraft).toBeUndefined();
        expect(await w.jobs('hyperagent:triggerStudioRender')).toHaveLength(1);
    });
    it('leaves a resent capture from before rounds alone', async () => {
        const w = await world();
        const id = await w.creatorDraft();
        await w.patch(id, { status: 'rejected' });
        await w.resend(id);
        await legacy(w, id);
    });
    it('hands a capture given away mid-round to Studio with no draft', async () => {
        const w = await world();
        const id = await w.creatorDraft();
        await w.run();
        await w.patch(id, { transcript: undefined, transcriptionStatus: 'processing' });
        await w.agent.mutation(api.submissions.submit, { id });
        await w.patch(id, { pricingMode: 'comped' });
        await w.run(30 * SECOND);
        expect((await w.row(id)).studioDraft?.status).toBe('skipped');
        expect(w.studio).toHaveLength(1);
        await w.answer();
        expect(w.buildCount()).toBe(0);
    });
    it('sends a resend back to manual once the setting is off, still ignoring the old round', async () => {
        const w = await world();
        const id = await readyCapture(w);
        vi.stubEnv('APP_STUDIO_DRAFTS', '');
        await w.reject(id);
        await w.resend(id);
        expect((await w.row(id)).studioDraft).toBeUndefined();
        expect(await w.website(id)).not.toHaveProperty('htmlStorageId');
        expect((await w.callback(id)).status).toBe('ignored');
        await w.answer();
        expect(w.buildCount()).toBe(1);
        expect(await w.website(id)).toMatchObject({ heroHeadline: copy.heroHeadline });
    });
});

describe('a failed owner-app draft built by hand', { timeout: 30_000 }, () => {
    it('stays hidden until the admin sends it', async () => {
        const w = await world();
        const id = await w.ownerSend();
        await w.run();
        w.services.buildStatus = 400;
        await w.answer();
        expect((await w.row(id)).studioDraft).toEqual({ status: 'failed', attempt: 1 });
        await w.manualBuild(id);
        await w.expectHidden(id);
        await w.admin.mutation(api.buildProgress.adminSetStep, { submissionId: id, step: 'building_site', status: 'done' });
        await w.expectHidden(id);
        await w.expectSends(id);
        const { previewEmailSentAt } = await w.row(id);
        await w.admin.mutation(api.studioDraft.previewSendFailed, { submissionId: id, claimedAt: previewEmailSentAt! });
        const failed = await w.row(id) as SubmissionDoc;
        expect(studioDraftSendNotice(failed, false)).toMatch(/email didn’t send/);
        expect(clientEmailsFor(failed)).toEqual([]);
    });
});

describe('a creator capture whose site an admin builds', { timeout: 30_000 }, () => {
    /** What the capturing creator gets back for the site, its copy and its Studio photos. */
    const creatorReads = async (w: World, submissionId: Id<'submissions'>) => [
        await w.agent.query(api.generatedWebsites.getBySubmissionId, { submissionId }),
        await w.agent.query(api.websiteContent.getBySubmissionId, { submissionId }),
        await w.agent.query(api.airtable.getEnhancedContent, { submissionId }),
    ];
    const cases: [string, (w: World) => Promise<Id<'submissions'>>][] = [
        ['with automatic drafts off', async w => {
            vi.stubEnv('APP_STUDIO_DRAFTS', '');
            return w.creatorSend();
        }],
        ['after its automatic draft failed', async w => {
            w.services.buildStatus = 400;
            const id = await w.creatorSend();
            await w.run(15 * SECOND);
            await w.answer();
            expect((await w.row(id)).studioDraft).toEqual({ status: 'failed', attempt: 1 });
            return id;
        }],
        ...(['pay_then_publish', undefined] as const).map((publishPolicy): typeof cases[number] => [`before a draft saved with policy ${publishPolicy} was first sent`, async w => {
            const id = await w.creatorDraft();
            await w.manualBuild(id);
            // What the older code left behind: a built site and no hold.
            await w.patch(id, { publishPolicy, previewHeldAt: undefined });
            await w.agent.mutation(api.submissions.submit, { id });
            await w.expectHidden(id);
            expect((await creatorReads(w, id))[0]).toBeNull();
            return id;
        }]),
    ];

    it.each(cases)('stays hidden %s until the admin sends it', async (_case, prepare) => {
        const w = await world();
        const id = await prepare(w);
        await w.manualBuild(id);
        await w.t.run(async ctx => {
            const site = await ctx.db.query('generatedWebsites').first();
            await ctx.db.patch(site!._id, { enhancedImages: { enhanced_hero: { url: 'https://studio.test/hero.jpg' } } });
            if (!await ctx.db.query('websiteContent').first()) await ctx.db.insert('websiteContent', { websiteId: site!._id, ...built.websiteContent, updatedAt: NOW });
        });
        await w.expectHidden(id);
        expect(await creatorReads(w, id)).toEqual([null, null, null]);
        // The builder reporting its last step does not open it either.
        await w.admin.mutation(api.buildProgress.adminSetStep, { submissionId: id, step: 'polishing_photos', status: 'done' });
        await w.t.mutation(internal.buildProgress.setStep, { submissionId: id, step: 'building_site', status: 'done' });
        expect(await w.previewEmails()).toEqual([]);
        expect(await creatorReads(w, id)).toEqual([null, null, null]);
        expect(studioDraftSendNotice(await w.row(id) as SubmissionDoc, false)).toMatch(/^The website is ready for you to check/);
        expect(clientEmailsFor(await w.row(id) as SubmissionDoc)).toEqual([]);

        await w.expectSends(id);
        for (const read of await creatorReads(w, id)) expect(read).not.toBeNull();
        expect(await w.previewEmails()).toEqual([]);
        expect(studioDraftSendNotice(await w.row(id) as SubmissionDoc, false)).toBeNull();
        expect(clientEmailsFor(await w.row(id) as SubmissionDoc)).toMatchObject([{ type: 'approval', sentAt: expect.any(Number) }]);
    });

    it('tells the admin when the email fails, and clears that on the next send', async () => {
        vi.stubEnv('APP_STUDIO_DRAFTS', '');
        const w = await world();
        const id = await w.creatorSend();
        await w.manualBuild(id);
        await w.expectSends(id);
        await w.admin.mutation(api.studioDraft.previewSendFailed, { submissionId: id, claimedAt: (await w.row(id)).previewEmailSentAt! });
        const failed = await w.row(id) as SubmissionDoc;
        expect(studioDraftSendNotice(failed, false)).toMatch(/email didn’t send/);
        expect(clientEmailsFor(failed)).toEqual([]);
        await w.expectSends(id);
        expect(await w.row(id)).not.toHaveProperty('previewEmailFailedAt');
        expect(studioDraftSendNotice(await w.row(id) as SubmissionDoc, false)).toBeNull();
    });

    it('hides Studio’s copy and photos before anyone builds the site', async () => {
        vi.stubEnv('APP_STUDIO_DRAFTS', '');
        const w = await world();
        const id = await w.creatorSend();
        await w.run();
        await w.callback(id, true);
        await w.run();
        expect(await w.website(id)).toMatchObject({ heroHeadline: copy.heroHeadline, enhancedImages: { enhanced_hero: expect.anything() } });
        expect(await creatorReads(w, id)).toEqual([null, null, null]);
        await w.expectHidden(id);
        // There is no site to check yet, so the admin is not told there is one.
        expect(studioDraftSendNotice(await w.row(id) as SubmissionDoc, false)).toBeNull();
    });

    it('hides the site again after the capture is rejected and resent, before and after a rebuild', async () => {
        vi.stubEnv('APP_STUDIO_DRAFTS', '');
        const w = await world();
        const id = await w.creatorSend();
        await w.manualBuild(id);
        await w.expectSends(id);
        await w.reject(id);
        await w.resend(id);
        await w.expectHidden(id);
        expect((await creatorReads(w, id))[0]).toBeNull();
        await w.manualBuild(id);
        await w.expectHidden(id);
        expect((await creatorReads(w, id))[0]).toBeNull();
        await w.run(2 * MINUTE);
        await w.expectSends(id);
    });

    it.each<[string, Partial<Doc<'submissions'>>, Partial<Doc<'generatedWebsites'>>]>([
        ['with a public history', {}, { publishedUrl: 'https://corner.example.test' }],
        ['of a publish-first order', { publishPolicy: 'publish_first' }, {}],
        ['of a free order', { pricingMode: 'comped' }, {}],
    ])('does not hold a site %s when its draft is sent', async (_case, fields, site) => {
        const w = await world();
        const id = await w.creatorDraft();
        await w.manualBuild(id);
        await w.patch(id, { previewHeldAt: undefined, ...fields });
        await w.t.run(async ctx => ctx.db.patch((await ctx.db.query('generatedWebsites').first())!._id, site));
        await w.agent.mutation(api.submissions.submit, { id });
        expect(await w.row(id)).not.toHaveProperty('previewHeldAt');
    });

    it.each<[string, string]>([['built by hand', ''], ['drafted automatically', 'all']])('opens a free site %s when it is published, and an edit does not hide it again', async (_case, setting) => {
        vi.stubEnv('APP_STUDIO_DRAFTS', setting);
        const w = await world();
        const id = setting ? await readyCapture(w) : await w.creatorSend();
        if (!setting) await w.manualBuild(id);
        const reads = async () => [(await creatorReads(w, id))[0], await w.owner.query(api.generatedWebsites.getBySubmissionId, { submissionId: id })];
        const notice = async () => studioDraftSendNotice(await w.row(id) as SubmissionDoc, false);
        expect(await notice()).toMatch(/is ready for you to check/);

        await w.admin.mutation(api.admin.markComped, { submissionId: id, adminId: 'admin' });
        // Still hidden, but a free order has no Send private preview button to point the admin to.
        expect(await reads()).toEqual([null, null]);
        expect(await notice()).toBeNull();

        await w.admin.mutation(api.generatedWebsites.publish, { submissionId: id, publishedUrl: 'https://corner.example.test' });
        expect(await w.row(id)).not.toHaveProperty('previewHeldAt');
        await w.manualBuild(id);
        expect((await w.website(id))!.status).toBe('draft');
        expect(await reads()).toEqual([expect.objectContaining({ submissionId: id }), expect.objectContaining({ submissionId: id })]);
        expect(await notice()).toBeNull();
    });

    it('keeps the hold on a resend when the site was only marked offline, never published', async () => {
        const w = await world();
        const id = await readyCapture(w);
        await w.manualBuild(id);
        await w.admin.mutation(api.submissions.setUnpublished, { id });
        await w.reject(id);
        await w.resend(id);
        expect(await w.row(id)).toMatchObject({ studioRound: { number: 2 }, unpublishedAt: expect.any(Number) });
        await w.expectHidden(id);
        expect((await creatorReads(w, id))[0]).toBeNull();
        await w.expectSends(id);
    });

    it('does not take a website address the creator once saved for a published site', async () => {
        const w = await world();
        const id = await w.creatorDraft();
        await w.patch(id, { websiteUrl: 'https://typed-by-creator.example.test', websiteCode: '<html>Typed</html>' });
        await w.agent.mutation(api.submissions.submit, { id });
        await w.run(15 * SECOND);
        await w.answer();
        const first = (await w.website(id))!.htmlStorageId;
        await w.expectHidden(id);
        await w.reject(id);
        await w.resend(id);
        // The rejected capture's draft is gone, and the new one gets its own.
        expect(await w.website(id)).not.toHaveProperty('htmlStorageId');
        expect(await w.row(id)).toMatchObject({ studioRound: { number: 2 }, studioDraft: { status: 'waiting' } });
        expect(await creatorReads(w, id)).toEqual([null, null, null]);
        await w.answer();
        expect((await w.website(id))!.htmlStorageId).not.toBe(first);
        await w.expectHidden(id);
        expect(await creatorReads(w, id)).toEqual([null, null, null]);
        await w.expectSends(id);
    });

    it('ignores a website address from a creator, so the capture still gets its automatic draft', async () => {
        const w = await world();
        const id = await w.creatorDraft();
        const address = { websiteUrl: 'https://typed-by-creator.example.test', websiteCode: '<html>Typed</html>' };
        await w.agent.mutation(api.submissions.update, { id, city: 'Pasig', ...address });
        const saved = await w.row(id);
        expect(saved.city).toBe('Pasig');
        for (const field of Object.keys(address)) expect(saved).not.toHaveProperty(field);
        await w.agent.mutation(api.submissions.submit, { id });
        await w.run(15 * SECOND);
        await w.answer();
        expect(await w.row(id)).toMatchObject({ studioDraft: { status: 'ready', attempt: 1 }, previewHeldAt: expect.any(Number) });
        await w.expectHidden(id);
        await w.admin.mutation(api.submissions.update, { id, ...address });
        expect(await w.row(id)).toMatchObject(address);
    });
});

describe('/start and the AI pipeline switch', { timeout: 30_000 }, () => {
    it('keeps the /start fingerprint byte for byte, and drops only an app transcript', async () => {
        const submission = {
            businessName: 'Corner Barber', businessType: 'Barber/Salon', city: 'Marikina', address: '1 Main Street', ownerPhone: '09171234567',
            ownerEmail: 'owner@example.test', photos: ['a.jpg', 'b.jpg'], templateId: 'barbershop:BP',
            interviewQa: [{ q: 'What do you sell?', a: 'Haircuts' }], transcript: 'Q: What do you sell?\nA: Haircuts',
        };
        const website = { ...copy, enhancedImages: { enhanced_hero: { url: 'https://x.test/1' } } };
        expect(await studioDraftFingerprint({ ...submission, contentSource: 'owner_intake' }, website)).toBe('ccc1a1cc48065eedc1263870927bff4fef99e944cdc2a6db5eb8b68dca4d5fbb');
        const app = (transcript: string) => studioDraftFingerprint({ ...submission, contentSource: 'owner_app', transcript }, website);
        expect(await app('One')).toBe(await app('Two'));
    });
    it('uses the pipeline, not a round, for a new send', async () => {
        vi.stubEnv('AI_PIPELINE_ENABLED', '1');
        const w = await world();
        const id = await w.creatorSend();
        expect((await w.row(id)).studioRound).toBeUndefined();
        expect((await w.jobs('hyperagent:triggerStudioRender'))[0].args[0]).toEqual({ submissionId: id });
        const ownerId = await w.ownerSend();
        expect((await w.row(ownerId)).studioRound).toBeUndefined();
        expect(await w.jobs('buildProgress:startPipeline')).toHaveLength(1);
    });
    it('finishes a started round through Studio', async () => {
        const w = await world();
        const id = await w.creatorSend();
        vi.stubEnv('AI_PIPELINE_ENABLED', '1');
        await w.run(15 * SECOND);
        expect(w.studio).toHaveLength(1);
        await w.answer();
        expect((await w.row(id)).studioDraft?.status).toBe('ready');
    });
    it.each([false, true])('clears the draft state on a resend and hands it to the pipeline (edited: %s)', async edited => {
        const w = await world();
        const id = await readyCapture(w);
        if (edited) await w.manualBuild(id);
        await w.reject(id);
        vi.stubEnv('AI_PIPELINE_ENABLED', '1');
        await w.agent.mutation(api.submissions.submit, { id });
        const row = await w.row(id);
        expect(row.studioRound?.number).toBe(2);
        expect(row.studioDraft).toBeUndefined();
        expect(!!row.previewHeldAt).toBe(edited);
        expect(!!(await w.website(id))?.htmlStorageId).toBe(edited);
        const triggers = await w.jobs('hyperagent:triggerStudioRender');
        expect(triggers[triggers.length - 1].args[0]).toEqual({ submissionId: id, resubmitted: true });
        // The held site can still be released, though no Studio draft is recorded any more.
        if (edited) await w.expectSends(id);
    });
});
