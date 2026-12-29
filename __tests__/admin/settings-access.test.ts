import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from '../../convex/_generated/api';
import schema from '../../convex/schema';

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './settings.ts': () => import('../../convex/settings'),
    './nativeBookings.ts': () => import('../../convex/nativeBookings'),
};

const ADMIN = 'settings-admin';
const SAVED_AT = 1_000;

// Every stored setting is public site configuration, so none may be left open.
const SETTINGS = [
    { key: 'play_store_url', saved: 'https://play.google.com/store/apps/details?id=saved', next: 'https://play.google.com/store/apps/details?id=next' },
    { key: 'app_store_url', saved: 'https://apps.apple.com/app/id1', next: 'https://apps.apple.com/app/id2' },
    { key: 'featured_sites', saved: [{ name: 'Saved', category: 'Cafe', city: 'Cebu', url: 'https://saved.example.com' }], next: [] },
    { key: 'field_agent_slot_config', saved: { days: [1], windows: [[600, 660]] }, next: { days: [2], windows: [[720, 780]] } },
    { key: 'poster_redirect_target', saved: '/libre?src=poster', next: '/otr?src=poster' },
    { key: 'giveaway', saved: { enabled: false, cap: 5 }, next: { enabled: false, cap: 6 } },
    { key: 'some_future_setting', saved: 'saved', next: 'next' },
];

const REFUSED = [
    { caller: 'signed-out', subject: null, error: 'Not authenticated' },
    { caller: 'signed-in without a profile', subject: 'settings-no-profile', error: 'Forbidden' },
    { caller: 'creator', subject: 'settings-creator', error: 'Forbidden' },
    { caller: 'staff', subject: 'settings-staff', error: 'Forbidden' },
    { caller: 'suspended admin', subject: 'settings-suspended', error: 'Forbidden' },
    { caller: 'deleted admin', subject: 'settings-deleted', error: 'Forbidden' },
];

async function setup() {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
        await ctx.db.insert('creators', { clerkId: ADMIN, email: 'admin@example.com', role: 'admin' });
        await ctx.db.insert('creators', { clerkId: 'settings-creator', email: 'creator@example.com', role: 'creator' });
        await ctx.db.insert('creators', { clerkId: 'settings-staff', email: 'staff@example.com', role: 'staff' });
        await ctx.db.insert('creators', { clerkId: 'settings-suspended', email: 'suspended@example.com', role: 'admin', status: 'suspended' });
        await ctx.db.insert('creators', { clerkId: 'settings-deleted', email: 'deleted@example.com', role: 'admin', isDeleted: true });
        for (const { key, saved } of SETTINGS) {
            await ctx.db.insert('settings', { key, value: saved, updatedAt: SAVED_AT, updatedBy: 'original' });
        }
    });
    const rows = () => t.run((ctx) => ctx.db.query('settings').collect());
    return { t, rows };
}

describe.each(REFUSED)('settings writes by a $caller caller', ({ subject, error }) => {
    it.each(SETTINGS)('are refused for $key', async ({ key, next }) => {
        const { t, rows } = await setup();
        const caller = subject ? t.withIdentity({ subject }) : t;
        const before = await rows();
        await expect(caller.mutation(api.settings.set, { key, value: next })).rejects.toThrow(error);
        // Naming a real admin must not help.
        await expect(caller.mutation(api.settings.set, { key, value: next, adminId: ADMIN })).rejects.toThrow(error);
        await expect(caller.mutation(api.settings.remove, { key })).rejects.toThrow(error);
        expect(await rows()).toEqual(before);
    });

    it('cannot create a setting', async () => {
        const { t, rows } = await setup();
        const caller = subject ? t.withIdentity({ subject }) : t;
        const before = await rows();
        await expect(caller.mutation(api.settings.set, { key: 'brand_new', value: 1 })).rejects.toThrow(error);
        expect(await rows()).toEqual(before);
    });
});

describe('settings writes by an admin', () => {
    it.each(SETTINGS)('update and remove $key, recording the signed-in admin', async ({ key, next }) => {
        const { t, rows } = await setup();
        const admin = t.withIdentity({ subject: ADMIN });
        const row = async () => (await rows()).find((setting) => setting.key === key);

        // The admin page still sends its own adminId; it is accepted but not recorded.
        await admin.mutation(api.settings.set, { key, value: next, adminId: 'someone-else' });
        expect(await row()).toMatchObject({ value: next, updatedBy: ADMIN });

        await admin.mutation(api.settings.remove, { key });
        expect(await row()).toBeUndefined();

        await admin.mutation(api.settings.set, { key, value: next, adminId: 'someone-else' });
        expect(await row()).toMatchObject({ value: next, updatedBy: ADMIN });
    });
});

describe('what must keep working', () => {
    it('lets signed-out visitors read public settings', async () => {
        const { t } = await setup();
        expect(await t.query(api.settings.get, { key: 'play_store_url' })).toBe(SETTINGS[0].saved);
        expect(await t.query(api.settings.getAll, {})).toMatchObject({ play_store_url: SETTINGS[0].saved });
    });

    it('lets staff save booking hours through their own function', async () => {
        const { t } = await setup();
        const config = { days: [2], windows: [[600, 720]] };
        await t.withIdentity({ subject: 'settings-staff' }).mutation(api.nativeBookings.saveSlotConfig, config);
        expect(await t.query(api.nativeBookings.getSlotConfig, {})).toMatchObject(config);
    });
});
