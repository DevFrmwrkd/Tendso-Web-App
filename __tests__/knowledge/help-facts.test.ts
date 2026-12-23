import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import type { Doc } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';
import { domainAddOnFor } from '../../packages/shared/pricing';
// The public /help rows exactly as production served them on 2026-12-23.
import published from './fixtures/prod-help-2026-12-23.json';

const modules = {
    './_generated/server.js': () => import('../../convex/_generated/server'),
    './knowledge.ts': () => import('../../convex/knowledge'),
    './knowledgeHelpFacts.ts': () => import('../../convex/knowledgeHelpFacts'),
};
const ARTICLES = [
    'how-much-does-a-website-cost', 'how-payment-works', 'how-fast-can-it-go-live', 'what-if-i-dont-like-it', 'custom-domain',
    'what-happens-in-the-interview', 'qa-how-much-business-owner-pays-u8np',
    'qa-what-is-the-inclusion-of-the-package-that-we-are-going-to-sell-qo8f',
];
const FAQS = ARTICLES.slice(0, 5);
const correct = internal.knowledgeHelpFacts.correct;
const NOW = Date.UTC(2026, 11, 23, 12);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

async function setup() {
    const t = convexTest(schema, modules);
    await t.run(async ctx => {
        const ids = new Map<string, Doc<'knowledgeCategories'>['_id']>();
        for (const row of published.categories) ids.set(row.slug, await ctx.db.insert('knowledgeCategories', row as never));
        for (const { categorySlug, ...row } of published.articles) {
            await ctx.db.insert('knowledgeArticles', { ...row, categoryId: ids.get(categorySlug), embedding: [0.1, 0.2], embeddingUpdatedAt: 5 } as never);
        }
        for (const row of published.faqs) await ctx.db.insert('knowledgeFaqs', row as never);
        // Same link and slug names in the wiki must stay out of reach.
        await ctx.db.insert('knowledgeFaqs', { workspace: 'wiki', question: 'Wiki cost?', answer: 'Wiki answer', linkArticleSlug: 'custom-domain' });
    });
    return t;
}
type T = Awaited<ReturnType<typeof setup>>;

const snapshot = (t: T) => t.run(async ctx => ({
    categories: await ctx.db.query('knowledgeCategories').collect(),
    articles: await ctx.db.query('knowledgeArticles').collect(),
    faqs: await ctx.db.query('knowledgeFaqs').collect(),
    jobs: await ctx.db.system.query('_scheduled_functions').collect(),
}));

const changed = <R extends { _id: string }>(before: R[], after: R[]) =>
    after.filter((row, i) => JSON.stringify(row) !== JSON.stringify(before[i]));

describe('help facts correction', () => {
    it('dry-runs by default: reports all 14 rows with before and after, writes nothing', async () => {
        const t = await setup();
        const before = await snapshot(t);
        const report = await t.mutation(correct, {});
        expect(report).toMatchObject({ applied: false, toUpdate: 14, blocked: 0 });
        expect(report.changes.map(row => row.key)).toEqual([...ARTICLES, ...FAQS, 'pricing-payment']);
        const cost = published.faqs.find(row => row.linkArticleSlug === 'how-much-does-a-website-cost')!;
        const faq = report.changes.find(row => row.kind === 'faq' && row.key === 'how-much-does-a-website-cost')!;
        expect(faq.before).toBe(cost.answer);
        expect(faq.after).toContain('₱4,999');
        expect(await snapshot(t)).toEqual(before);
    });

    it('changes only the listed rows, and only their text', async () => {
        const t = await setup();
        const before = await snapshot(t);
        expect(await t.mutation(correct, { apply: true })).toMatchObject({ applied: true, toUpdate: 14 });
        const after = await snapshot(t);

        const articles = changed(before.articles, after.articles);
        expect(articles.map(row => row.slug).sort()).toEqual([...ARTICLES].sort());
        expect(changed(before.faqs, after.faqs).map(row => row.linkArticleSlug).sort()).toEqual([...FAQS].sort());
        expect(changed(before.faqs, after.faqs).every(row => row.workspace === 'help')).toBe(true);
        expect(changed(before.categories, after.categories).map(row => row.slug)).toEqual(['pricing-payment']);

        for (const row of articles) {
            const old = before.articles.find(item => item._id === row._id)!;
            const { title, summary, keywords, body } = row;
            const expected: Partial<typeof old> = { ...old, title, summary, keywords, body, updatedAt: NOW };
            delete expected.embedding;
            delete expected.embeddingUpdatedAt;
            expect(row).toStrictEqual(expected);
        }
        expect(after.jobs.map(job => job.name)).toEqual(ARTICLES.map(() => expect.stringContaining('generateEmbeddingForArticle')));
        expect(after.jobs.map(job => (job.args[0] as { articleId: string }).articleId).sort()).toEqual(articles.map(row => row._id).sort());
    });

    it('leaves no stale claim in what the public page serves', async () => {
        const t = await setup();
        await t.mutation(correct, { apply: true });
        const articles = (await t.query(api.knowledge.listArticles, { workspace: 'help' })).filter(row => ARTICLES.includes(row.slug));
        const faqs = (await t.query(api.knowledge.listFaqs, { workspace: 'help' })).filter(row => FAQS.includes(row.linkArticleSlug ?? ''));
        const categories = await t.query(api.knowledge.listCategories, { workspace: 'help' });
        expect([articles.length, faqs.length]).toEqual([8, 5]);

        const lines = [
            ...articles.flatMap(row => [row.title, row.summary, ...row.keywords, ...row.body.flatMap(block =>
                'items' in block ? block.items : 'text' in block ? [block.text] : [])]),
            ...faqs.map(row => row.answer),
            categories.find(row => row.slug === 'pricing-payment')!.description,
        ];
        for (const line of lines) {
            expect(line).not.toMatch(/\b48\b|\b72\b|1,499|flat ₱|revise|5 submissions|only after you approve/i);
            // ₱999 only ever appears as the bottom of a field agent's range.
            expect(line.replaceAll('₱999 to ₱4,999', '')).not.toContain('₱999');
            if (line.includes('₱999')) expect(line).toMatch(/field agent/i);
        }
        const cost = faqs.find(row => row.linkArticleSlug === 'how-much-does-a-website-cost')!.answer;
        for (const amount of ['₱4,999', 'down payment from ₱500', '₱3,499', '₱999 to ₱4,999']) expect(cost).toContain(amount);
        // Every mention of the domain price says "from", matching how orders are charged.
        expect(domainAddOnFor('with_custom_domain', 720)).toBe(720);
        expect(lines.filter(line => /domain|add-on/i.test(line) && line.includes('₱500')).every(line => line.includes('from ₱500'))).toBe(true);
    });

    it.each(['article', 'faq', 'category'] as const)('refuses everything when one %s was edited since', async kind => {
        const t = await setup();
        await t.run(async ctx => {
            if (kind === 'article') {
                const row = await ctx.db.query('knowledgeArticles').withIndex('by_slug', q => q.eq('slug', 'custom-domain')).unique();
                await ctx.db.patch(row!._id, { body: [...row!.body, { t: 'p', text: 'A newer note.' }] });
            } else if (kind === 'faq') {
                const row = (await ctx.db.query('knowledgeFaqs').collect()).find(item => item.linkArticleSlug === 'custom-domain')!;
                await ctx.db.patch(row._id, { answer: 'A newer answer.' });
            } else {
                const row = await ctx.db.query('knowledgeCategories').withIndex('by_slug', q => q.eq('slug', 'pricing-payment')).unique();
                await ctx.db.patch(row!._id, { description: 'A newer description.' });
            }
        });
        const before = await snapshot(t);
        expect(await t.mutation(correct, {})).toMatchObject({ applied: false, blocked: 1, toUpdate: 13 });
        await expect(t.mutation(correct, { apply: true })).rejects.toThrow(/Nothing was changed.*edited after/);
        expect(await snapshot(t)).toEqual(before);
    });

    it('refuses a missing or duplicated row', async () => {
        const t = await setup();
        await t.run(async ctx => {
            const [first, second] = (await ctx.db.query('knowledgeFaqs').collect()).filter(row => row.workspace === 'help');
            await ctx.db.delete(first._id);
            await ctx.db.insert('knowledgeFaqs', { workspace: 'help', question: 'Copy', answer: second.answer, linkArticleSlug: second.linkArticleSlug });
        });
        await expect(t.mutation(correct, { apply: true })).rejects.toThrow(/found 0.*found 2/);
    });

    it('is a no-op on rerun', async () => {
        const t = await setup();
        await t.mutation(correct, { apply: true });
        const once = await snapshot(t);
        vi.setSystemTime(NOW + 60_000);
        const again = await t.mutation(correct, { apply: true });
        expect(again).toMatchObject({ applied: false, toUpdate: 0, blocked: 0 });
        expect(await snapshot(t)).toEqual(once);
    });

    it('preserves access settings', async () => {
        const t = await setup();
        await t.run(async ctx => {
            const article = await ctx.db.query('knowledgeArticles').withIndex('by_slug', q => q.eq('slug', 'qa-how-much-business-owner-pays-u8np')).unique();
            await ctx.db.patch(article!._id, { audiences: ['field_agent'], visibility: 'authenticated', status: 'draft' });
            const faq = (await ctx.db.query('knowledgeFaqs').collect()).find(row => row.linkArticleSlug === 'custom-domain')!;
            await ctx.db.patch(faq._id, { audiences: ['owner'], visibility: 'authenticated' });
        });
        await t.mutation(correct, { apply: true });
        const after = await snapshot(t);
        expect(after.articles.find(row => row.slug === 'qa-how-much-business-owner-pays-u8np'))
            .toMatchObject({ audiences: ['field_agent'], visibility: 'authenticated', status: 'draft' });
        expect(after.faqs.find(row => row.workspace === 'help' && row.linkArticleSlug === 'custom-domain'))
            .toMatchObject({ audiences: ['owner'], visibility: 'authenticated' });
    });

    it('reverts to the exact published text', async () => {
        const t = await setup();
        const text = async () => {
            const rows = await snapshot(t);
            return [rows.categories, rows.faqs, rows.articles.map(({ title, summary, keywords, body }) => ({ title, summary, keywords, body }))];
        };
        const original = await text();
        await t.mutation(correct, { apply: true });
        expect(await text()).not.toEqual(original);
        expect(await t.mutation(correct, { apply: true, revert: true })).toMatchObject({ applied: true, toUpdate: 14 });
        expect(await text()).toEqual(original);
    });
});
