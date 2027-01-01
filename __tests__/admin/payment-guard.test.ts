import { convexTest } from 'convex-test';
import type { Doc } from '../../convex/_generated/dataModel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import { freeSitePayout, validatePaymentPricing } from '../../convex/lib/paymentPricing';
import schema from '../../convex/schema';

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './creators.ts': () => import('../../convex/creators'),
    './submissions.ts': () => import('../../convex/submissions'),
    './paymentTokens.ts': () => import('../../convex/paymentTokens'),
    './payments.ts': () => import('../../convex/payments'),
    './ownerPayments.ts': () => import('../../convex/ownerPayments'), // Wise deposits settle through applyTokenPayment
    './auditLogs.ts': () => import('../../convex/auditLogs'),
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function setup(fields: Partial<Doc<'submissions'>> = {}, role = 'creator') {
    const t = convexTest(schema, modules);
    const creatorId = await t.run((ctx) => ctx.db.insert('creators', {
        clerkId: 'seller', email: 'seller@example.com', role, status: 'active', balance: 0, totalEarnings: 0,
    }));
    const submissionId = await t.run((ctx) => ctx.db.insert('submissions', {
        creatorId, businessName: 'Shop', businessType: 'Salon', ownerName: 'Owner', ownerPhone: '09170000000',
        address: 'Main Street', city: 'Manila', status: 'draft', amount: 999, creatorPayout: 500,
        submissionType: 'standard', ...fields,
    }));
    return { t, creatorId, submissionId, creator: t.withIdentity({ subject: 'seller' }) };
}

const invalidPricing: Array<[string, Partial<Doc<'submissions'>>]> = [
    ['tiny stored price', { amount: 1, creatorPayout: 1000000 }],
    ['valid minimum price with forged commission', { amount: 999, creatorPayout: 1000000 }],
    ['price below minimum', { amount: 998, creatorPayout: 0 }],
    ['price above ceiling', { amount: 5000, creatorPayout: 0 }],
    ['nonfinite price', { amount: Infinity, creatorPayout: 0 }],
    ['NaN price', { amount: NaN, creatorPayout: 0 }],
    ['negative commission', { creatorPayout: -1 }],
    ['nonfinite commission', { creatorPayout: Infinity }],
    ['NaN commission', { creatorPayout: NaN }],
    ['commission includes domain add-on', { amount: 1499, creatorPayout: 750, submissionType: 'with_custom_domain' }],
    ['custom-domain website below minimum', { amount: 1498, creatorPayout: 0, submissionType: 'with_custom_domain' }],
];

describe('stored invoice and commission bounds', () => {
    it.each(invalidPricing)('rejects %s at public mint and internal settlement without changes', async (_label, fields) => {
        const { t, creatorId, submissionId } = await setup(fields);
        const original = await t.run((ctx) => ctx.db.get(submissionId));
        await expect(t.action(api.paymentTokens.createPaymentToken, {
            submissionId, referenceCode: 'ND-7K3M-X9P2', amount: 4999,
        })).rejects.toThrow(/order amount|Website price|Creator payout/);
        await expect(t.mutation(internal.payments.creditCreatorForPayment, {
            submissionId, triggeredBy: 'system:auto-payment',
        })).rejects.toThrow(/order amount|Website price|Creator payout/);
        expect(await t.run((ctx) => ctx.db.get(submissionId))).toEqual(original);
        expect(await t.run((ctx) => ctx.db.get(creatorId))).toMatchObject({ balance: 0, totalEarnings: 0 });
        expect(await t.run((ctx) => ctx.db.query('paymentTokens').collect())).toEqual([]);
        expect(await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).toEqual([]);
    });

    it('blocks the regular creator write → public mint path without changing its accepted input shape', async () => {
        const { t, creator, creatorId } = await setup();
        const submissionId = await creator.mutation(api.submissions.create, {
            creatorId, businessName: 'Forged draft', businessType: 'Salon', ownerName: 'Owner', ownerPhone: '09170000001',
            address: 'Main Street', city: 'Manila', status: 'draft', amount: 1, creatorPayout: 1000000,
        });
        expect(await t.run(ctx => ctx.db.get(submissionId))).toMatchObject({ publishPolicy: 'pay_then_publish', status: 'draft' });
        await expect(t.action(api.paymentTokens.createPaymentToken, {
            submissionId, referenceCode: 'ND-7K3M-X9P2', amount: 1,
        })).rejects.toThrow('Looks good');
        await creator.mutation(api.submissions.update, { id: submissionId, amount: 999 });
        await expect(t.action(api.paymentTokens.createPaymentToken, {
            submissionId, referenceCode: 'ND-7K3M-X9P2', amount: 999,
        })).rejects.toThrow('Looks good');
        expect(await t.run((ctx) => ctx.db.query('paymentTokens').collect())).toEqual([]);
    });

    it.each([
        ['minimum', { amount: 999, creatorPayout: 500 }],
        ['ceiling', { amount: 4999, creatorPayout: 2500 }],
        ['legacy smaller commission', { amount: 3999, creatorPayout: 500 }],
        ['house zero commission', { amount: 4999, creatorPayout: 0 }],
        ['legacy absent commission', { amount: 1999, creatorPayout: undefined }],
        ['legacy registrar pass-through', { amount: 1719, creatorPayout: 500, submissionType: 'with_custom_domain', domainCostPHP: 720 }],
        ['frozen add-on after actual registrar bill changes', { amount: 1499, creatorPayout: 500, submissionType: 'with_custom_domain', domainChargedPHP: 500, domainCostPHP: 720 }],
        ['frozen free domain upgrade', { amount: 999, creatorPayout: 500, submissionType: 'with_custom_domain', domainChargedPHP: 0, domainCostPHP: 720 }],
    ] satisfies Array<[string, Partial<Doc<'submissions'>>]>)('preserves %s invoices and stored commissions', async (_label, fields) => {
        const { t, creatorId, submissionId } = await setup(fields);
        const token = await t.action(api.paymentTokens.createPaymentToken, {
            submissionId, referenceCode: 'ND-7K3M-X9P2', amount: 1,
        });
        expect(token.amount).toBe(fields.amount);
        await t.action(internal.payments.processDeposit, {
            referenceText: 'Payment ND-7K3M-X9P2', amount: fields.amount!, currency: 'PHP', transactionId: 'real-deposit',
        });
        expect(await t.run((ctx) => ctx.db.get(creatorId))).toMatchObject({
            balance: fields.creatorPayout ?? 0, totalEarnings: fields.creatorPayout ?? 0,
        });
        const settled = await t.run((ctx) => ctx.db.get(submissionId));
        expect(settled).toMatchObject({ status: 'completed', amount: fields.amount });
        expect(settled?.creatorPayout).toBe(fields.creatorPayout);
        expect(await t.query(api.paymentTokens.getByToken, { token: token.token })).toMatchObject({ status: 'paid' });
    });

    it.each([
        ['tiny price', { amount: 1 }],
        ['different otherwise-valid invoice', { amount: 4999, creatorPayout: 2500 }],
    ] satisfies Array<[string, Partial<Doc<'submissions'>>]>)('does not consume an invoice or pay after a post-mint %s change', async (_label, fields) => {
        const { t, creator, creatorId, submissionId } = await setup();
        const token = await t.action(api.paymentTokens.createPaymentToken, {
            submissionId, referenceCode: 'ND-7K3M-X9P2', amount: 999,
        });
        await creator.mutation(api.submissions.update, { id: submissionId, ...fields });
        await expect(t.action(internal.payments.processDeposit, {
            referenceText: 'Payment ND-7K3M-X9P2', amount: 999, currency: 'PHP', transactionId: 'real-deposit',
        })).rejects.toThrow(/Website price|Creator payout|no longer matches/);
        await expect(t.mutation(internal.payments.creditCreatorForPayment, {
            submissionId, triggeredBy: 'system:auto-payment', expectedOwnerCharge: 999,
        })).rejects.toThrow(/Website price|Creator payout|no longer matches/);
        expect(await t.query(api.paymentTokens.getByToken, { token: token.token })).toMatchObject({ status: 'pending' });
        expect(await t.run((ctx) => ctx.db.get(submissionId))).toMatchObject({ status: 'draft', ...fields });
        expect((await t.run((ctx) => ctx.db.get(submissionId)))?.creatorPaidAt).toBeUndefined();
        expect(await t.run((ctx) => ctx.db.get(creatorId))).toMatchObject({ balance: 0, totalEarnings: 0 });
        expect(await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).toEqual([]);
    });

    it('settles on the price when a creator sends another commission after the invoice', async () => {
        const { t, creator, creatorId, submissionId } = await setup();
        await t.action(api.paymentTokens.createPaymentToken, { submissionId, referenceCode: 'ND-7K3M-X9P2', amount: 999 });
        await creator.mutation(api.submissions.update, { id: submissionId, creatorPayout: 1000000 });
        await t.action(internal.payments.processDeposit, {
            referenceText: 'Payment ND-7K3M-X9P2', amount: 999, currency: 'PHP', transactionId: 'real-deposit',
        });
        expect(await t.run((ctx) => ctx.db.get(creatorId))).toMatchObject({ balance: 500, totalEarnings: 500 });
    });

    it('preserves the frozen affiliate commission despite a later page price change and suspension', async () => {
        const { t, creatorId, submissionId } = await setup({ amount: 2200, creatorPayout: 1100, contentSource: 'owner_intake' }, 'affiliate');
        await t.run((ctx) => ctx.db.patch(creatorId, { affiliatePrice: 999, status: 'suspended' }));
        const token = await t.action(api.paymentTokens.createPaymentToken, {
            submissionId, referenceCode: 'ND-7K3M-X9P2', amount: 1,
        });
        await t.action(internal.payments.processDeposit, {
            referenceText: 'Payment ND-7K3M-X9P2', amount: 2200, currency: 'PHP', transactionId: 'frozen-affiliate-deposit',
        });
        expect(await t.query(api.paymentTokens.getByToken, { token: token.token })).toMatchObject({ status: 'paid', amount: 2200 });
        expect(await t.run((ctx) => ctx.db.get(creatorId))).toMatchObject({ balance: 1100 });
    });

    it('keeps comped and giveaway billing blocked while preserving their internal funding paths', async () => {
        for (const fields of [
            { pricingMode: 'comped', amount: 4999, creatorPayout: 500 },
            { pricingMode: 'comped', giveawayApplication: true, amount: 0, creatorPayout: 0 },
        ]) {
            const { t, creatorId, submissionId } = await setup(fields);
            await expect(t.action(api.paymentTokens.createPaymentToken, {
                submissionId, referenceCode: 'ND-7K3M-X9P2', amount: 4999,
            })).rejects.toThrow(/cannot be billed/);
            await t.mutation(internal.payments.creditCreatorForPayment, {
                submissionId, triggeredBy: 'admin:real-admin', comped: true,
            });
            expect(await t.run((ctx) => ctx.db.get(submissionId))).toMatchObject({ status: 'completed', amount: fields.amount });
            expect(await t.run((ctx) => ctx.db.get(creatorId))).toMatchObject({ balance: fields.creatorPayout });
        }
    });
});

describe('commission on a website given away free', () => {
    it.each<[string, Partial<Doc<'submissions'>>, number]>([
        ['the stored commission', { amount: 4999, creatorPayout: 2500 }, 2500],
        ['a smaller legacy commission', { amount: 3999, creatorPayout: 500 }, 500],
        ['nothing when none was stored', { amount: 4999, creatorPayout: undefined }, 0],
        ['half the price at most', { amount: 999, creatorPayout: 250000 }, 500],
        ['half the top price at most, whatever the stored price', { amount: 500000, creatorPayout: 250000 }, 2500],
        ['half the lowest price at most with no stored price', { amount: undefined, creatorPayout: 250000 }, 500],
        ['no share of a domain', { amount: 1719, creatorPayout: 860, submissionType: 'with_custom_domain', domainCostPHP: 720 }, 500],
        ['nothing for a negative commission', { creatorPayout: -500 }, 0],
        ['nothing for a commission that is not a number', { creatorPayout: NaN }, 0],
        ['nothing for a giveaway application', { giveawayApplication: true, amount: 4999, creatorPayout: 2500 }, 0],
    ])('credits %s, and records the same amount everywhere', async (_label, fields, expected) => {
        const { t, creatorId, submissionId } = await setup({ pricingMode: 'comped', ...fields });
        // What the Give free dialog shows the admin before they confirm.
        expect(freeSitePayout((await t.run((ctx) => ctx.db.get(submissionId)))!)).toBe(expected);
        await t.mutation(internal.payments.creditCreatorForPayment, { submissionId, triggeredBy: 'admin:real-admin', comped: true });
        expect(await t.run((ctx) => ctx.db.get(creatorId))).toMatchObject({ balance: expected, totalEarnings: expected });
        expect(await t.run((ctx) => ctx.db.get(submissionId))).toMatchObject({ status: 'completed', creatorPayout: expected });
        const jobs = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
        expect(jobs.find((job) => job.name === 'earnings:create')?.args[0]).toMatchObject({ amount: expected });
    });
});

describe('who sets the commission', () => {
    const capture = { businessName: 'Shop', businessType: 'Salon', ownerName: 'Owner', ownerPhone: '09170000001', address: 'Main Street', city: 'Manila' };
    const withAdmin = async (fields: Partial<Doc<'submissions'>> = {}) => {
        const w = await setup(fields);
        await w.t.run((ctx) => ctx.db.insert('creators', { clerkId: 'admin', email: 'admin@example.com', role: 'admin', status: 'active' }));
        return { ...w, admin: w.t.withIdentity({ subject: 'admin' }), row: (id = w.submissionId) => w.t.run((ctx) => ctx.db.get(id)) };
    };

    it.each<[string, { amount?: number; creatorPayout?: number }, number, number]>([
        ['what the apps send today', { amount: 999, creatorPayout: 500 }, 999, 500],
        ['the web app’s full list price', { amount: 4999, creatorPayout: 2500 }, 4999, 2500],
        ['a commission above the price’s share', { amount: 999, creatorPayout: 250000 }, 999, 500],
        ['a price above the band', { amount: 500000, creatorPayout: 250000 }, 500000, 2500],
        ['a price and no commission', { amount: 3999 }, 3999, 2000],
        ['neither', {}, 999, 500],
    ])('works it out from the price when a creator starts a capture with %s', async (_label, money, amount, creatorPayout) => {
        const { creator, creatorId, row } = await withAdmin();
        const id = await creator.mutation(api.submissions.create, { creatorId, ...capture, ...money });
        expect(await row(id)).toMatchObject({ amount, creatorPayout });
    });

    it('ignores a creator’s figures on an edit and still saves the rest', async () => {
        const { creator, submissionId, row } = await withAdmin();
        await creator.mutation(api.submissions.update, { id: submissionId, city: 'Pasig', creatorPayout: 250000, platformFee: 1 });
        const saved = await row();
        expect(saved).toMatchObject({ city: 'Pasig', amount: 999, creatorPayout: 500 });
        expect(saved).not.toHaveProperty('platformFee');
    });

    it.each<[string, Partial<Doc<'submissions'>>, { platformFee?: number }, number, number, number | undefined]>([
        ['a standard site', {}, {}, 3999, 2000, undefined],
        ['a site with a domain', { submissionType: 'with_custom_domain', domainCostPHP: 720 }, {}, 3719, 1500, undefined],
        ['a site that already has a fee', { platformFee: 499 }, {}, 3999, 2000, 1999],
        ['a site, with a fee of their own', {}, { platformFee: 1 }, 3999, 2000, 1999],
    ])('follows a creator’s new price on %s', async (_label, fields, sent, amount, creatorPayout, platformFee) => {
        const { creator, submissionId, row } = await withAdmin(fields);
        await creator.mutation(api.submissions.update, { id: submissionId, amount, creatorPayout: 250000, ...sent });
        const saved = await row();
        expect(saved).toMatchObject({ amount, creatorPayout });
        expect(saved!.platformFee).toBe(platformFee);
    });

    it.each<[number, number, Partial<Doc<'submissions'>>]>([
        [1000.5, 500, {}],
        [1998.75, 999, {}],
        [4998.5, 2499, {}],
        [3720.5, 1500, { submissionType: 'with_custom_domain', domainCostPHP: 720 }],
    ])('saves a commission the payment check accepts for a price of %s', async (amount, creatorPayout, fields) => {
        const { creator, creatorId, submissionId, row } = await withAdmin(fields);
        await creator.mutation(api.submissions.update, { id: submissionId, amount });
        const edited = (await row())!;
        expect(edited).toMatchObject({ amount, creatorPayout });
        expect(validatePaymentPricing(edited)).toMatchObject({ amount, creatorPayout });
        if (fields.submissionType) return; // a new capture has no domain yet
        const created = (await row(await creator.mutation(api.submissions.create, { creatorId, ...capture, amount })))!;
        expect(validatePaymentPricing(created)).toMatchObject({ amount, creatorPayout });
    });

    it('keeps an admin’s own figures', async () => {
        const { admin, creatorId, submissionId, row } = await withAdmin();
        await admin.mutation(api.submissions.update, { id: submissionId, amount: 3999, creatorPayout: 750, platformFee: 3249 });
        expect(await row()).toMatchObject({ amount: 3999, creatorPayout: 750, platformFee: 3249 });
        const id = await admin.mutation(api.submissions.create, { creatorId, ...capture, amount: 3999, creatorPayout: 750 });
        expect(await row(id)).toMatchObject({ amount: 3999, creatorPayout: 750 });
    });
});
