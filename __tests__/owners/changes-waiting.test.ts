import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './changeRequests.ts': () => import('../../convex/changeRequests'),
    './discord.ts': () => import('../../convex/discord'),
    './ownerApp.ts': () => import('../../convex/ownerApp'),
    './ownerInbox.ts': () => import('../../convex/ownerInbox'),
    './owners.ts': () => import('../../convex/owners'),
};

const fetchMock = vi.fn();

beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset().mockResolvedValue(new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('DISCORD_BOT_TOKEN', 'test-bot-token');
    vi.stubEnv('DISCORD_CHANGE_REQUESTS_CHANNEL_ID', 'changes-channel');
    vi.stubEnv('DISCORD_PENDING_APPROVALS_CHANNEL_ID', 'approvals-channel');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.test/');
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

type T = ReturnType<typeof convexTest>;

async function setup() {
    const t = convexTest(schema, modules);
    const creatorId = await t.run(async (ctx) => {
        await ctx.db.insert('creators', { clerkId: 'admin', email: 'admin@example.com', role: 'admin', status: 'active' });
        await ctx.db.insert('creators', { clerkId: 'staff', email: 'staff@example.com', role: 'staff', status: 'active' });
        return ctx.db.insert('creators', { clerkId: 'creator', email: 'creator@example.com', role: 'creator', status: 'active' });
    });
    return { t, creatorId, admin: t.withIdentity({ subject: 'admin' }) };
}

async function site(t: T, creatorId: Id<'creators'>, businessName: string) {
    return t.run((ctx) => ctx.db.insert('submissions', {
        creatorId, businessName, businessType: 'Barber/Salon', ownerName: 'Ben Reyes', ownerPhone: '09171234567',
        ownerEmail: 'ben@example.com', address: 'J.P. Rizal St', city: 'Marikina', status: 'pending_payment',
        amount: 4999, creatorPayout: 2500, submissionType: 'standard',
    }));
}

async function request(t: T, submissionId: Id<'submissions'>, text: string, createdAt = Date.now()) {
    return t.run((ctx) => ctx.db.insert('changeRequests', { submissionId, text, status: 'open', requestedBy: 'owner:test', createdAt }));
}

/** A signed-in owner linked to one submission. */
async function ownedSite(t: T, creatorId: Id<'creators'>, businessName: string) {
    const submissionId = await site(t, creatorId, businessName);
    const owner = t.withIdentity({ subject: 'owner-1', email: 'ben@example.com', emailVerified: true, name: 'Ben Reyes' });
    const { ownerId } = await owner.mutation(api.owners.ensure, {});
    await t.run((ctx) => ctx.db.insert('websiteOwnerships', { businessOwnerId: ownerId, submissionId, role: 'owner', claimedAt: Date.now() }));
    return { owner, submissionId };
}

async function alerts(t: T) {
    return t.run(async (ctx) => (await ctx.db.system.query('_scheduled_functions').collect())
        .filter((job) => job.name === 'discord:notifyChangeRequest').map((job) => job.args[0]));
}

describe('changeRequests.listOpen', () => {
    it('refuses signed-out, owner, staff and creator callers, and allows an admin', async () => {
        const { t, creatorId, admin } = await setup();
        const { submissionId } = await ownedSite(t, creatorId, 'Forge Barbers');
        await request(t, submissionId, 'Private words');
        await expect(t.query(api.changeRequests.listOpen, {})).rejects.toThrow('Not authenticated');
        for (const subject of ['owner-1', 'staff', 'creator']) {
            await expect(t.withIdentity({ subject }).query(api.changeRequests.listOpen, {})).rejects.toThrow('admin access required');
        }
        expect(await admin.query(api.changeRequests.listOpen, {})).toHaveLength(1);
    });

    it('returns an empty list when nothing is open', async () => {
        const { admin } = await setup();
        expect(await admin.query(api.changeRequests.listOpen, {})).toEqual([]);
    });

    it('lists requests across submissions, oldest first, with only the fields the page needs', async () => {
        const { t, creatorId, admin } = await setup();
        const forge = await site(t, creatorId, 'Forge Barbers');
        const kusina = await site(t, creatorId, 'Kusina');
        const first = await request(t, forge, 'Blue photo', 1000);
        vi.advanceTimersByTime(10);
        const second = await request(t, kusina, 'New hours', 2000);
        vi.advanceTimersByTime(10);
        const third = await request(t, forge, 'New phone', 3000);
        expect(await admin.query(api.changeRequests.listOpen, {})).toEqual([
            { _id: first, submissionId: forge, businessName: 'Forge Barbers', text: 'Blue photo', createdAt: 1000 },
            { _id: second, submissionId: kusina, businessName: 'Kusina', text: 'New hours', createdAt: 2000 },
            { _id: third, submissionId: forge, businessName: 'Forge Barbers', text: 'New phone', createdAt: 3000 },
        ]);
    });

    it('stops at 200 and does not let requests of deleted submissions use up the limit', async () => {
        const { t, creatorId, admin } = await setup();
        const deleted = await site(t, creatorId, 'Gone');
        const kept = await site(t, creatorId, 'Kept');
        await t.run(async (ctx) => {
            const row = { status: 'open', requestedBy: 'owner:test', createdAt: 1 };
            for (let n = 0; n < 5; n++) await ctx.db.insert('changeRequests', { ...row, submissionId: deleted, text: 'orphan' });
            for (let n = 0; n < 201; n++) await ctx.db.insert('changeRequests', { ...row, submissionId: kept, text: `change ${n}` });
            await ctx.db.delete(deleted);
        });
        const rows = await admin.query(api.changeRequests.listOpen, {});
        expect(rows).toHaveLength(200);
        expect(rows.every((row) => row.submissionId === kept)).toBe(true);
        expect(rows[0].text).toBe('change 0');
    });

    it('drops done and dismissed requests, returns reopened ones, and sends no alert for any of it', async () => {
        const { t, creatorId, admin } = await setup();
        const forge = await site(t, creatorId, 'Forge Barbers');
        const a = await request(t, forge, 'A');
        const b = await request(t, forge, 'B');
        const open = async () => (await admin.query(api.changeRequests.listOpen, {})).map((row) => row._id);
        await admin.mutation(api.changeRequests.setStatus, { id: a, status: 'done' });
        expect(await open()).toEqual([b]);
        await admin.mutation(api.changeRequests.setStatus, { id: b, status: 'dismissed' });
        expect(await open()).toEqual([]);
        await admin.mutation(api.changeRequests.setStatus, { id: a, status: 'open' });
        expect(await open()).toEqual([a]);
        expect(await alerts(t)).toEqual([]);
    });
});

describe('team alert for a new change request', () => {
    it('schedules exactly one alert per saved request, without the text or contact details', async () => {
        const { t, creatorId, admin } = await setup();
        const { owner, submissionId } = await ownedSite(t, creatorId, 'Forge Barbers');
        const id = await owner.mutation(api.ownerApp.requestChange, { submissionId, text: 'My number is 0999' });
        expect(await alerts(t)).toEqual([{ submissionId, businessName: 'Forge Barbers' }]);
        expect((await admin.query(api.changeRequests.listOpen, {})).map((row) => row._id)).toEqual([id]);
        await owner.mutation(api.ownerApp.requestChange, { submissionId, text: 'Another one' });
        expect(await alerts(t)).toHaveLength(2);
    });

    it('sends nothing when the request is refused', async () => {
        const { t, creatorId } = await setup();
        const { owner, submissionId } = await ownedSite(t, creatorId, 'Forge Barbers');
        await expect(owner.mutation(api.ownerApp.requestChange, { submissionId, text: '   ' })).rejects.toThrow();
        await expect(owner.mutation(api.ownerApp.requestChange, { submissionId, text: 'x'.repeat(1001) })).rejects.toThrow();
        const stranger = t.withIdentity({ subject: 'owner-2', email: 'other@example.com', emailVerified: true });
        await stranger.mutation(api.owners.ensure, {});
        await expect(stranger.mutation(api.ownerApp.requestChange, { submissionId, text: 'Mine now' })).rejects.toThrow();
        for (let n = 0; n < 10; n++) await request(t, submissionId, `open ${n}`);
        await expect(owner.mutation(api.ownerApp.requestChange, { submissionId, text: 'One too many' })).rejects.toThrow('last changes');
        expect(await alerts(t)).toEqual([]);
    });

    it('posts the escaped business name and the admin link with mentions off', async () => {
        const { t, creatorId } = await setup();
        const submissionId = await site(t, creatorId, 'unused');
        await t.action(internal.discord.notifyChangeRequest, { submissionId, businessName: '**Big**\n[sale](https://x.test) @everyone' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://discord.com/api/v10/channels/changes-channel/messages');
        expect(init.headers.Authorization).toBe('Bot test-bot-token');
        expect(JSON.parse(init.body)).toEqual({
            content: `**\\*\\*Big\\*\\* \\[sale\\]\\(https\\:\\/\\/x\\.test\\) \\@everyone** asked for a website change.\nhttps://app.example.test/admin/submissions/${submissionId}`,
            allowed_mentions: { parse: [] },
        });
    });

    it('shortens a long business name', async () => {
        const { t, creatorId } = await setup();
        const submissionId = await site(t, creatorId, 'unused');
        await t.action(internal.discord.notifyChangeRequest, { submissionId, businessName: 'n'.repeat(5000) });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).content).toContain(`**${'n'.repeat(99)}…** asked`);
    });

    it('falls back to the approvals channel', async () => {
        vi.stubEnv('DISCORD_CHANGE_REQUESTS_CHANNEL_ID', '');
        const { t, creatorId } = await setup();
        const submissionId = await site(t, creatorId, 'unused');
        await t.action(internal.discord.notifyChangeRequest, { submissionId, businessName: 'Forge' });
        expect(fetchMock.mock.calls[0][0]).toBe('https://discord.com/api/v10/channels/approvals-channel/messages');
    });

    it.each([
        ['the bot token', ['DISCORD_BOT_TOKEN']],
        ['both channels', ['DISCORD_CHANGE_REQUESTS_CHANNEL_ID', 'DISCORD_PENDING_APPROVALS_CHANNEL_ID']],
    ])('logs and posts nothing without %s', async (_label, keys) => {
        for (const key of keys) vi.stubEnv(key, '');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { t, creatorId } = await setup();
        const submissionId = await site(t, creatorId, 'unused');
        await t.action(internal.discord.notifyChangeRequest, { submissionId, businessName: 'Forge' });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['an error reply', () => Promise.resolve(new Response('Missing Access', { status: 403 }))],
        ['a network failure', () => Promise.reject(new Error('offline'))],
    ])('keeps the saved request and logs when Discord gives %s', async (_label, reply) => {
        fetchMock.mockImplementation(reply);
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { t, creatorId, admin } = await setup();
        const { owner, submissionId } = await ownedSite(t, creatorId, 'Forge Barbers');
        const id = await owner.mutation(api.ownerApp.requestChange, { submissionId, text: 'Blue photo' });
        const [args] = await alerts(t);
        await expect(t.action(internal.discord.notifyChangeRequest, args as { submissionId: Id<'submissions'>; businessName: string })).resolves.toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledTimes(1);
        expect((await admin.query(api.changeRequests.listOpen, {})).map((row) => row._id)).toEqual([id]);
    });
});
