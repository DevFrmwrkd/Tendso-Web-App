import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../convex/_generated/api';
import schema from '../../convex/schema';

const r2 = vi.hoisted(() => ({ deleted: [] as unknown[] }));
vi.mock('@aws-sdk/client-s3', () => ({
    S3Client: class { async send(command: { input: unknown }) { r2.deleted.push(command.input); return {}; } },
    DeleteObjectCommand: class { constructor(public input: unknown) {} },
    PutObjectCommand: class {},
    GetObjectCommand: class {},
}));

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './creators.ts': () => import('../../convex/creators'),
    './files.ts': () => import('../../convex/files'),
    './payoutMethods.ts': () => import('../../convex/payoutMethods'),
    './r2.ts': () => import('../../convex/r2'),
    './storage.ts': () => import('../../convex/storage'),
};

beforeEach(() => {
    r2.deleted.length = 0;
    for (const key of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME']) vi.stubEnv(key, 'test');
});
afterEach(() => vi.unstubAllEnvs());

async function setup() {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
        const account = (clerkId: string, fields: { role: string; status?: string; isDeleted?: boolean }) =>
            ctx.db.insert('creators', { clerkId, email: `${clerkId}@example.com`, ...fields });
        await account('admin', { role: 'admin' });
        await account('staff', { role: 'staff' });
        await account('other', { role: 'creator' });
        await account('suspended-admin', { role: 'admin', status: 'suspended' });
        await account('deleted-admin', { role: 'admin', isDeleted: true });
        const creatorId = await account('me', { role: 'creator' });
        const method = { creatorId, type: 'gcash' as const, accountName: 'Me' };
        return {
            creatorId,
            first: await ctx.db.insert('payoutMethods', { ...method, accountNumber: '0917', isDefault: true }),
            second: await ctx.db.insert('payoutMethods', { ...method, accountNumber: '0918', isDefault: false }),
            fileId: await ctx.storage.store(new Blob(['saved'])),
        };
    });
    return {
        t,
        ...ids,
        as: (subject: string | null) => (subject ? t.withIdentity({ subject }) : t),
        methods: () => t.run((ctx) => ctx.db.query('payoutMethods').collect()),
        fileExists: () => t.run(async (ctx) => (await ctx.storage.getUrl(ids.fileId)) !== null),
    };
}
type World = Awaited<ReturnType<typeof setup>>;

const REFUSED: [caller: string, subject: string | null, error: string][] = [
    ['signed-out', null, 'Not authenticated'],
    ['signed-in without a profile', 'nobody', 'Forbidden'],
    ['staff', 'staff', 'Forbidden'],
    ['another creator', 'other', 'Forbidden'],
    ['suspended admin', 'suspended-admin', 'Forbidden'],
    ['deleted admin', 'deleted-admin', 'Forbidden'],
];

describe('deleting files', () => {
    const KEY = 'images/1721293-a2b3c4d5.jpg';

    // A creator is refused too, also for files they uploaded: nothing in the apps deletes files this way.
    it.each([...REFUSED, ['a creator', 'me', 'Forbidden'] as const])('is refused for %s', async (_caller, subject, error) => {
        const w = await setup();
        const caller = w.as(subject);
        await expect(caller.action(api.r2.deleteFile, { key: KEY })).rejects.toThrow(error);
        await expect(caller.action(api.r2.deleteFile, { fileKey: KEY })).rejects.toThrow(error);
        for (const storageId of [w.fileId, `convex:${w.fileId}`]) {
            await expect(caller.mutation(api.files.deleteFile, { storageId })).rejects.toThrow(error);
            await expect(caller.mutation(api.storage.deleteFile, { storageId })).rejects.toThrow(error);
        }
        expect(r2.deleted).toEqual([]);
        expect(await w.fileExists()).toBe(true);
    });

    it('works for an admin with either R2 argument name', async () => {
        const admin = (await setup()).as('admin');
        expect(await admin.action(api.r2.deleteFile, { key: KEY })).toEqual({ success: true });
        expect(await admin.action(api.r2.deleteFile, { fileKey: KEY })).toEqual({ success: true });
        expect(r2.deleted).toEqual([{ Bucket: 'test', Key: KEY }, { Bucket: 'test', Key: KEY }]);
    });

    it.each(['files', 'storage'] as const)('works for an admin through %s.deleteFile', async (name) => {
        const w = await setup();
        await w.as('admin').mutation(api[name].deleteFile, { storageId: w.fileId });
        expect(await w.fileExists()).toBe(false);
    });
});

describe('saved payout methods', () => {
    const calls: [name: string, call: (w: World, subject: string | null) => Promise<unknown>][] = [
        ['save', (w, s) => w.as(s).mutation(api.payoutMethods.save, { creatorId: w.creatorId, type: 'maya', accountName: 'New', accountNumber: '0999', isDefault: true })],
        ['update', (w, s) => w.as(s).mutation(api.payoutMethods.update, { id: w.first, accountNumber: '0999' })],
        ['setDefault', (w, s) => w.as(s).mutation(api.payoutMethods.setDefault, { id: w.second })],
        ['remove', (w, s) => w.as(s).mutation(api.payoutMethods.remove, { id: w.first })],
        ['getByCreator', (w, s) => w.as(s).query(api.payoutMethods.getByCreator, { creatorId: w.creatorId })],
        ['getDefault', (w, s) => w.as(s).query(api.payoutMethods.getDefault, { creatorId: w.creatorId })],
    ];

    describe.each(REFUSED)('for %s', (_caller, subject, error) => {
        it.each(calls)('%s is refused', async (_name, call) => {
            const w = await setup();
            const before = await w.methods();
            await expect(call(w, subject)).rejects.toThrow(error);
            expect(await w.methods()).toEqual(before);
        });
    });

    it.each(['me', 'admin'])('still work in full for %s', async (subject) => {
        const w = await setup();
        const run = Object.fromEntries(calls.map(([name, call]) => [name, () => call(w, subject)]));
        const defaults = async () => (await w.methods()).filter((method) => method.isDefault).map((method) => method.accountNumber);

        expect(await run.getByCreator()).toHaveLength(2);
        expect(await run.getDefault()).toMatchObject({ _id: w.first });
        await run.setDefault();
        expect(await defaults()).toEqual(['0918']);
        await run.save();
        expect(await defaults()).toEqual(['0999']);
        await run.update();
        expect((await w.methods()).find((method) => method._id === w.first)).toMatchObject({ accountNumber: '0999', accountName: 'Me' });
        await run.remove();
        expect((await w.methods()).map((method) => method._id)).not.toContain(w.first);
    });

    it('moves the default when it is removed, and says when a method is gone', async () => {
        const w = await setup();
        const me = w.as('me');
        await me.mutation(api.payoutMethods.remove, { id: w.first });
        expect(await me.query(api.payoutMethods.getDefault, { creatorId: w.creatorId })).toMatchObject({ _id: w.second });
        for (const call of [api.payoutMethods.update, api.payoutMethods.setDefault, api.payoutMethods.remove]) {
            await expect(me.mutation(call, { id: w.first })).rejects.toThrow('Payout method not found');
        }
    });
});
