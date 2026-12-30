import { convexTest } from 'convex-test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import type { Doc } from '../../convex/_generated/dataModel';
import { PRICE_CEILING } from '../../lib/pricing';
import schema from '../../convex/schema';

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './submissions.ts': () => import('../../convex/submissions'),
    './domains.ts': () => import('../../convex/domains'),
    './generatedWebsites.ts': () => import('../../convex/generatedWebsites'),
    './notifications.ts': () => import('../../convex/notifications'),
    './auditLogs.ts': () => import('../../convex/auditLogs'),
};
const DOMAIN = 'corner-barber.com';
let registrarPrice = 580;
let bought: string[] = [];

beforeAll(async () => { await Promise.all(Object.values(modules).map((load) => load())); }, 60_000);

beforeEach(() => {
    vi.useFakeTimers();
    bought = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
    // One peso to the dollar, so the registrar's answer is the peso price.
    for (const [name, value] of Object.entries({
        HOSTINGER_API_KEY: 'test', HOSTINGER_PAYMENT_METHOD_ID: '1', HOSTINGER_WHOIS_PROFILE_ID: '1',
        FX_USD_PHP_OVERRIDE: '1', DOMAIN_MAX_COST_PHP: '',
    })) vi.stubEnv(name, value);
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/domains/v1/availability')) {
            return Response.json([{ domain: DOMAIN, tld: 'com', is_available: true, item_id: 'item', price: { amount: String(registrarPrice) } }]);
        }
        if (url.endsWith('/domains/v1/portfolio') && init?.method === 'POST') {
            bought.push(JSON.parse(String(init.body)).domain);
            throw new Error('Stopped after the purchase request');
        }
        throw new Error(`Unexpected request: ${url}`);
    }));
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

async function setup(fields: Partial<Doc<'submissions'>> = {}) {
    const t = convexTest(schema, modules);
    const { id, adminId, creatorId } = await t.run(async (ctx) => {
        const creatorId = await ctx.db.insert('creators', {
            clerkId: 'agent', email: 'agent@example.test', role: 'creator', status: 'active', certifiedAt: 1,
        });
        const adminId = await ctx.db.insert('creators', { clerkId: 'admin', email: 'admin@example.test', role: 'admin', status: 'active' });
        const id = await ctx.db.insert('submissions', {
            creatorId, businessName: 'Corner Barber', businessType: 'Barber/Salon', ownerName: 'Sam', ownerPhone: '09171234567',
            address: '1 Main Street', city: 'Marikina', photos: [], status: 'draft', amount: 999, creatorPayout: 500, ...fields,
        });
        await ctx.db.insert('generatedWebsites', { submissionId: id, status: 'published', templateName: 'test', extractedContent: {}, htmlContent: '<p>Test</p>', cfPagesProjectName: 'corner-barber' });
        return { id, adminId, creatorId };
    });
    const agent = t.withIdentity({ subject: 'agent' });
    const row = async () => (await t.run((ctx) => ctx.db.get(id)))!;
    return {
        t, id, row, adminId, creatorId,
        choose: (domainPricePHP?: number, sellPrice = 1999) => agent.mutation(api.submissions.setDomainTier, {
            id, submissionType: 'with_custom_domain', requestedDomain: DOMAIN, sellPrice, domainPricePHP,
        }),
        chooseStandard: (domainPricePHP?: number) => agent.mutation(api.submissions.setDomainTier, {
            id, submissionType: 'standard', sellPrice: 1999, domainPricePHP,
        }),
        /** The purchase job itself. Without `priceConfirmedByAdmin` it is the automatic one a payment schedules. */
        purchase: async (priceConfirmedByAdmin?: boolean) => {
            await t.action(internal.domains.setupForSubmission, { submissionId: id, priceConfirmedByAdmin }).catch(() => {});
            return bought.length > 0;
        },
        notified: async () => (await t.run((ctx) => ctx.db.query('notifications').collect()))
            .filter((n) => n.data?.kind === 'domain_purchase_refused').map((n) => n.creatorId),
        audit: () => t.run((ctx) => ctx.db.query('auditLogs').collect()),
    };
}

describe('the domain price saved on a creator order', () => {
    it.each([[1, 1], [580, 580], [PRICE_CEILING, PRICE_CEILING], [undefined, 500], [0, 500], [NaN, 500], [Infinity, 500]])('saves %s as ₱%s', async (sent, saved) => {
        const order = await setup();
        await order.choose(sent);
        expect(await order.row()).toMatchObject({ domainCostPHP: saved, amount: 1999 + saved, creatorPayout: 1000, requestedDomain: DOMAIN });
    });

    it.each([PRICE_CEILING + 1, 50_000])('refuses ₱%s and leaves the order as it was', async (sent) => {
        const order = await setup();
        await order.choose(580);
        const before = await order.row();
        await expect(order.choose(sent)).rejects.toThrow(`at most ₱${PRICE_CEILING}`);
        expect(await order.row()).toEqual(before);
    });

    it('refuses to carry a saved price above the limit into a corrected order', async () => {
        const order = await setup({ status: 'rejected', submissionType: 'with_custom_domain', requestedDomain: DOMAIN, domainCostPHP: 50_000, amount: 51_999 });
        await expect(order.choose()).rejects.toThrow(`at most ₱${PRICE_CEILING}`);
        await order.choose(580);
        expect(await order.row()).toMatchObject({ domainCostPHP: 580, amount: 2579 });
    });

    it('ignores a domain price on an order without a custom domain', async () => {
        const order = await setup();
        await order.chooseStandard(50_000);
        expect(await order.row()).toMatchObject({ submissionType: 'standard', amount: 1999 });
        expect(await order.row()).not.toHaveProperty('domainCostPHP');
    });
});

describe('the automatic purchase limit', () => {
    // [the case, saved price, DOMAIN_MAX_COST_PHP, the highest price still bought]
    const limits: [string, number | undefined, string, number][] = [
        ['a small saved price', 58, '', 558],
        ['the smallest saved price', 1, '', 501],
        ['the last price held to ₱500 more', 499, '', 999],
        ['an ordinary .com', 580, '', 1000],
        ['no price sent', undefined, '', 1000],
        ['a price that raises the default', 1000, '', 1100],
        ['a price capped at twice the default', 1900, '', 2000],
        ['the highest price the apps allow', PRICE_CEILING, '', 2000],
        ['a small saved price with a higher override', 58, '3000', 558],
        ['an ordinary .com with a higher override', 580, '3000', 1080],
        ['a price above a higher override', 4000, '3000', 4400],
        ['purchases switched off', 580, '0', 0],
    ];

    it.each(limits)('%s', async (_label, sent, override, highest) => {
        vi.stubEnv('DOMAIN_MAX_COST_PHP', override);
        if (highest > 0) {
            registrarPrice = highest;
            const allowed = await setup();
            await allowed.choose(sent);
            expect(await allowed.purchase()).toBe(true);
            expect(await allowed.notified()).toEqual([]);
        }

        bought = [];
        registrarPrice = highest + 1;
        const refused = await setup();
        await refused.choose(sent);
        expect(await refused.purchase()).toBe(false);
        expect(await refused.notified()).toEqual([refused.adminId, refused.creatorId]);
        const row = await refused.row();
        expect(row.domainStatus).toBe('failed');
        expect(row.domainFailureReason).toContain(`above the ₱${highest.toFixed(2)} automatic limit`);
    });

    it('keeps the default for an owner order, which saves no price', async () => {
        const owner = { submissionType: 'with_custom_domain' as const, requestedDomain: DOMAIN, contentSource: 'owner_intake' as const, domainChargedPHP: 500 };
        registrarPrice = 1000;
        expect(await (await setup(owner)).purchase()).toBe(true);
        bought = [];
        registrarPrice = 1001;
        expect(await (await setup(owner)).purchase()).toBe(false);
    });

    it('still buys above the limit when an admin confirmed the price, and records it', async () => {
        registrarPrice = 900;
        const order = await setup();
        await order.choose(58);
        expect(await order.purchase(true)).toBe(true);
        expect((await order.audit()).map((entry) => entry.metadata)).toContainEqual(expect.objectContaining({
            action: 'domain_price_ceiling_overridden_by_admin', quotedPHP: 900, ceilingPHP: 558,
        }));
    });
});
