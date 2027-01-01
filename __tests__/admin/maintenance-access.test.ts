import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './airtable.ts': () => import('../../convex/airtable'),
    './migrations/migrateContent.ts': () => import('../../convex/migrations/migrateContent'),
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function setup() {
    const t = convexTest(schema, modules);
    const submissionId = await t.run(async (ctx) => {
        for (const [clerkId, role, status] of [
            ['admin', 'admin', 'active'], ['removed-admin', 'admin', 'deleted'], ['seller', 'creator', 'active'], ['affiliate', 'affiliate', 'active'],
        ] as const) await ctx.db.insert('creators', { clerkId, email: `${clerkId}@example.com`, role, status });
        const seller = (await ctx.db.query('creators').withIndex('by_clerk_id', (q) => q.eq('clerkId', 'seller')).first())!;
        const id = await ctx.db.insert('submissions', {
            creatorId: seller._id, businessName: 'Shop', businessType: 'Salon', ownerName: 'Owner', ownerPhone: '09170000000',
            address: 'Main Street', city: 'Manila', status: 'submitted', amount: 999, creatorPayout: 500, airtableSyncStatus: 'synced',
        });
        await ctx.db.insert('generatedWebsites', {
            submissionId: id, templateName: 'barbershop:BP', status: 'draft', extractedContent: { business_name: 'Shop', tagline: 'Fresh cuts' },
        });
        return id;
    });
    const saved = () => t.run(async (ctx) => ({
        submissions: await ctx.db.query('submissions').collect(),
        contents: await ctx.db.query('websiteContent').collect(),
        jobs: (await ctx.db.system.query('_scheduled_functions').collect()).map((job) => job.name),
    }));
    return { t, submissionId, saved };
}
type Caller = Pick<Awaited<ReturnType<typeof setup>>['t'], 'query' | 'mutation'>;

const tools: [string, (caller: Caller, submissionId: Id<'submissions'>) => Promise<unknown>][] = [
    ['the Airtable push', (caller, submissionId) => caller.mutation(api.airtable.triggerAirtablePush, { submissionId })],
    ['the content migration', (caller) => caller.mutation(api.migrations.migrateContent.migrateWebsiteContent, {})],
    ['the migration status', (caller) => caller.query(api.migrations.migrateContent.getMigrationStatus, {})],
    ['the migration check', (caller) => caller.query(api.migrations.migrateContent.verifyMigration, {})],
];

describe('older maintenance tools', () => {
    it.each(tools)('refuse everyone but an admin: %s', async (_name, call) => {
        const { t, submissionId, saved } = await setup();
        const before = await saved();
        await expect(call(t, submissionId)).rejects.toThrow('Not authenticated');
        for (const subject of ['seller', 'affiliate', 'removed-admin', 'no-account']) {
            await expect(call(t.withIdentity({ subject }), submissionId), subject).rejects.toThrow('Forbidden');
        }
        expect(await saved()).toEqual(before);
    });

    it('still work for an admin', async () => {
        const { t, submissionId, saved } = await setup();
        const admin = t.withIdentity({ subject: 'admin' });
        const [push, migrate, status, check] = tools.map(([, call]) => () => call(admin, submissionId));
        expect(await status()).toMatchObject({ totalWebsites: 1, needsMigrationCount: 1, isComplete: false });
        expect(await check()).toMatchObject({ isValid: false, issueCount: 1 });
        expect(await migrate()).toMatchObject({ total: 1, migrated: 1, errors: 0 });
        expect(await check()).toMatchObject({ isValid: true });
        expect(await push()).toEqual({ success: true });
        const after = await saved();
        expect(after.contents).toMatchObject([{ businessName: 'Shop', tagline: 'Fresh cuts' }]);
        expect(after.submissions[0].airtableSyncStatus).toBe('pending_push');
        expect(after.jobs).toEqual(['airtable:pushToAirtableInternal']);
    });
});
