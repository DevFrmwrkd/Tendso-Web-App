import { ConvexError, compareValues, v } from 'convex/values';
import { internal } from './_generated/api';
import { internalMutation } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import {
    BASE_PRICE, CREATOR_CODE_PRICE, CUSTOM_DOMAIN_ADDON, MIN_DOWN_PAYMENT, PRICE_CEILING, WEBSITE_PRICE, formatPHP,
} from '../packages/shared/pricing';

/**
 * One-time correction of stale price and timing facts on the public /help page.
 *
 *    npx convex run knowledgeHelpFacts:correct                      (dry run)
 *    npx convex run knowledgeHelpFacts:correct '{"apply": true}'
 *    npx convex run knowledgeHelpFacts:correct '{"apply": true, "revert": true}'
 *
 * It touches only the rows named here, and only while they still hold the text
 * that was published on 2026-12-23. Any later edit blocks the whole run.
 * Shipping it to production: docs/knowledge-content-updates.md.
 */

type Block = Doc<'knowledgeArticles'>['body'][number];
type ArticleText = Pick<Doc<'knowledgeArticles'>, 'title' | 'summary' | 'keywords' | 'body'>;

const h = (text: string): Block => ({ t: 'h2', text });
const p = (text: string): Block => ({ t: 'p', text });
const ul = (...items: string[]): Block => ({ t: 'ul', items });
const ol = (...items: string[]): Block => ({ t: 'ol', items });
const callout = (kind: string, text: string): Block => ({ t: 'callout', kind, text });
const quote = (text: string, who: string): Block => ({ t: 'quote', text, who });

const FULL = formatPHP(WEBSITE_PRICE);
const DOWN = formatPHP(MIN_DOWN_PAYMENT);
const CODE = formatPHP(CREATOR_CODE_PRICE);
const AGENT_RANGE = `${formatPHP(BASE_PRICE)} to ${formatPHP(PRICE_CEILING)}`;
// "From", not flat: field-agent orders are charged the registrar's real price
// (domainAddOnFor); the constant is the /start price and the fallback.
const DOMAIN = `from ${formatPHP(CUSTOM_DOMAIN_ADDON)}`;

// ---- What /help says now (production, 2026-12-23). This is the guard. ----
const PUBLISHED_ARTICLES: Record<string, ArticleText> = {
    'how-much-does-a-website-cost': {
        title: 'How much does a Tendso website cost?',
        summary: 'A complete website is ₱999, one time. A custom domain is an optional ₱500 add-on. No subscriptions, no hidden fees.',
        keywords: ['price', 'cost', 'how much', 'fee', 'pricing', '999', 'payment', 'subscription'],
        body: [
            p('A Tendso website is a one-time payment of ₱999. That includes the interview, the photography, the writing, and a fully built, live website hosted for you.'),
            h('What\'s included'),
            ul(
                'A creator visit and 30-minute interview.',
                'Professional photos of your business.',
                'A written, designed, mobile-ready website.',
                'A free Tendso web address and hosting.',
                'Free edits for the first year — you ask, we make the change.',
            ),
            h('Optional add-ons'),
            p('If you want your own domain name (for example yourshop.com instead of a free Tendso address), that is a flat ₱500 add-on, bringing the total to ₱1,499.'),
            callout('note', 'There is no monthly subscription. You pay once, and the website is yours.'),
            h('When do I pay?'),
            p('Only after you have seen the finished website and approved it. If you do not approve, you do not pay.'),
        ],
    },
    'how-payment-works': {
        title: 'How payment works — you approve before you pay',
        summary: 'You review the finished website first. Payment is requested only after you approve, through a secure link.',
        keywords: ['payment', 'pay', 'approve', 'secure', 'link', 'invoice', 'gcash', 'bank'],
        body: [
            p('Tendso never asks for payment up front. The order is always: build first, approve, then pay.'),
            h('The steps'),
            ol(
                'The creator finishes your website and sends you the draft to review.',
                'Once you approve it, you receive a secure payment link with a unique reference code.',
                'You pay the amount shown. When the payment is confirmed, your website goes live on its public address.',
            ),
            callout('warn', 'Keep your reference code with your payment — it is how we match your payment to your website automatically.'),
            p('If you have any trouble with a payment link, contact support and we will sort it out before anything goes live.'),
        ],
    },
    'how-fast-can-it-go-live': {
        title: 'How fast can my website go live?',
        summary: 'Most websites are ready to review within 48 hours of the interview, and go live the moment you approve and pay.',
        keywords: ['fast', 'how long', 'time', '48 hours', 'speed', 'live', 'turnaround'],
        body: [
            p('Speed is the point. Because the website is built from one focused visit, there is no long back-and-forth.'),
            h('The timeline'),
            ol(
                'Day 0 — the creator visits and runs the interview.',
                'Within 48 hours — your draft website is ready to review.',
                'On approval — your website goes live as soon as payment is confirmed.',
            ),
            callout('note', 'Need it sooner for an event or a launch? Mention it during the interview and the creator will flag it.'),
        ],
    },
    'what-if-i-dont-like-it': {
        title: 'What if you don\'t like the result?',
        summary: 'You only pay after you approve. If the first draft is not right, we revise it once for free.',
        keywords: ['revision', 'changes', 'reject', 'not happy', 'redo', 'edit', 'approve', 'guarantee'],
        body: [
            p('There is no risk in trying Tendso. You see the finished website before any money changes hands.'),
            h('If the draft is not right'),
            ul(
                'Tell the creator what you would like changed.',
                'They revise the website once at no extra cost.',
                'If it still is not for you, you simply do not approve it — and you pay nothing.',
            ),
            quote('You don\'t pay until you approve. Then it\'s yours, or it\'s nothing.', 'The Tendso promise'),
        ],
    },
    'custom-domain': {
        title: 'Use your own custom domain',
        summary: 'For a flat ₱500 add-on, your website can live on your own .com instead of a free Tendso address.',
        keywords: ['domain', 'custom', 'dot com', 'url', 'address', 'dns', '500'],
        body: [
            p('Every Tendso website comes with a free web address. If you would like a more memorable, branded address — like yourshop.com — you can add a custom domain.'),
            h('What it costs'),
            p('A custom domain is a flat ₱500 add-on (covering registration for the first year and setup). That brings your total to ₱1,499 for the website plus domain.'),
            h('How it works'),
            ol(
                'Tell your creator the domain you want during or after the interview.',
                'We check it is available and register it for you.',
                'We connect it to your website and set up secure HTTPS automatically.',
            ),
            callout('note', 'Already own a domain elsewhere? Let support know — we can point an existing domain to your Tendso site.'),
        ],
    },
    'what-happens-in-the-interview': {
        title: 'What happens in the 30-minute interview?',
        summary: 'A creator visits your shop, asks a few questions, and photographs your work. You keep working — the website forms around what they capture.',
        keywords: ['interview', 'visit', 'how it works', 'getting started', 'creator', 'photos', 'shop'],
        body: [
            p('Tendso websites are built from a single short visit. A certified creator comes to your business with a phone and a checklist. You do not need to prepare anything or stop working — the interview is designed to fit around a normal day.'),
            h('What the creator does'),
            ol(
                'Asks a handful of plain questions about what you do, who you serve, and what makes your place worth visiting.',
                'Records the conversation so nothing is lost — the words become your website copy.',
                'Photographs your space, your products, and you or your team at work.',
            ),
            callout('note', 'You never have to write anything. The thinking ends at the interview — the creator and our system handle the rest.'),
            h('What happens next'),
            p('Within 48 hours your draft website is ready to review. You look it over, ask for any changes, and only pay once you are happy with it.'),
        ],
    },
    'qa-how-much-business-owner-pays-u8np': {
        title: 'How much business owner pays?',
        summary: '999 first creator selling and original price is 4999 which creator can change pricing upon submitting 5 submissions',
        keywords: [],
        body: [
            p('999 first creator selling and original price is 4999 which creator can change pricing upon submitting 5 submissions'),
        ],
    },
    'qa-what-is-the-inclusion-of-the-package-that-we-are-going-to-sell-qo8f': {
        title: 'What is the inclusion of the package that we are going to sell?',
        summary: 'For a one-time fee from ₱999 (or +₱500 for their own custom domain), the business gets a real, mobile-first website built from your photos and interview — SSL hosting, free edits for a year — and they only pay once it\'s live.',
        keywords: [],
        body: [
            p('When you sign up a business, they get a complete, professional website built from the photos and interview you collect. It\'s a one-time payment with no monthly fees, and they only pay once the site is live and they\'ve approved it. There are two options.'),
            h('Standard — from ₱999'),
            ul(
                'A real coded website, not a fill-in template',
                'Their own live web address',
                'Built from their photos and their words',
                'Mobile-first, so customers find them on their phones',
                'Hosted with SSL and kept online',
                'Free edits for the first year',
            ),
            h('With a custom domain — add ₱500'),
            ul(
                'Everything in Standard',
                'Their own custom domain (.com, .net, .shop, and more)',
                'Year 1 of the domain included',
                'They own the domain, and it\'s never auto-renewed',
                'A reminder before it renews',
                'Same build, same review-before-you-pay',
            ),
            callout('info', 'One-time payment: no monthly fees, no contracts, no card on file, no charges later. The business only pays once the website is live and approved, and most sites go live within 48 to 72 hours.'),
        ],
    },
};

const PUBLISHED_FAQS: Record<string, string> = {
    'how-much-does-a-website-cost': 'A complete website is a one-time ₱999. A custom domain is an optional ₱500 add-on. No subscriptions.',
    'how-payment-works': 'Only after you have reviewed and approved the finished website. If you do not approve, you do not pay.',
    'how-fast-can-it-go-live': 'Your draft is usually ready within 48 hours of the interview, and goes live the moment you approve and pay.',
    'what-if-i-dont-like-it': 'Tell us what to change — the first draft is revised once for free. After launch, edits are free for the first year.',
    'custom-domain': 'Yes — a custom domain is a flat ₱500 add-on, and we register and connect it for you.',
};

const PUBLISHED_CATEGORY = 'What a website costs and how you pay — only after you approve.';
// ---- What it should say. ----
const CORRECTED_ARTICLES: Record<string, ArticleText> = {
    'how-much-does-a-website-cost': {
        title: 'How much does a Tendso website cost?',
        summary: `A complete website is ${FULL}, paid once, or start with a down payment from ${DOWN}. A creator code makes it ${CODE}. A field agent can quote ${AGENT_RANGE}. A custom domain is an optional add-on, ${DOMAIN}.`,
        keywords: ['price', 'cost', 'how much', 'fee', 'pricing', '4999', '4,999', '3499', '999', 'discount', 'creator code', 'down payment', 'payment', 'subscription'],
        body: [
            p(`A Tendso website is ${FULL}, paid once. You can also start with a down payment from ${DOWN} and pay the rest later. The price includes the interview, the photography, the writing, and a fully built website hosted for you.`),
            h('Ways to pay less'),
            ul(
                `A Tendso creator's code makes the website ${CODE}.`,
                `If a field agent visits your shop, they can quote you ${AGENT_RANGE}.`,
            ),
            h("What's included"),
            ul(
                'A field agent visit and 30-minute interview.',
                'Professional photos of your business.',
                'A written, designed, mobile-ready website.',
                'A free Tendso web address and hosting.',
                'Free edits for the first year — you ask, we make the change.',
            ),
            h('Optional add-ons'),
            p(`If you want your own domain name (for example yourshop.com instead of a free Tendso address), that is an add-on ${DOMAIN}, on top of the website price. It covers the first year and setup. The exact price is on your order.`),
            callout('note', 'There is no monthly subscription for the website.'),
            h('When do I pay?'),
            p('See it first. Pay once to publish. If you do not want the website, you do not pay.'),
        ],
    },
    'how-payment-works': {
        title: 'How payment works — see it first, pay once to publish',
        summary: `You see the finished website first. Then you pay once to publish it, through a secure link, or start with a down payment from ${DOWN}.`,
        keywords: ['payment', 'pay', 'approve', 'publish', 'secure', 'link', 'invoice', 'gcash', 'bank', 'down payment'],
        body: [
            p('Tendso never asks you to pay before you have seen your website. See it first. Pay once to publish.'),
            h('The steps'),
            ol(
                'We build your website and you see it first. Ask for changes, or approve it.',
                `You receive a secure payment link with a unique reference code. Pay in full, or start with a down payment from ${DOWN} and pay the rest later.`,
                'Once the full price is paid and confirmed, your website goes live on its public address.',
            ),
            callout('warn', 'Keep your reference code with your payment — it is how we match your payment to your website automatically.'),
            p('If you have any trouble with a payment link, contact support and we will sort it out before anything goes live.'),
        ],
    },
    'how-fast-can-it-go-live': {
        title: 'How fast can my website go live?',
        summary: 'Your website is built the same day, about 20 minutes after the interview and photos. It goes live once you approve it and the full price is paid.',
        keywords: ['fast', 'how long', 'time', '20 minutes', 'same day', 'speed', 'live', 'turnaround'],
        body: [
            p('Speed is the point. Because the website is built from one focused visit, there is no long back-and-forth.'),
            h('The timeline'),
            ol(
                'The field agent visits, runs the interview and takes the photos.',
                'About 20 minutes later, the same day — your website is built and ready for you to see.',
                'You approve it and pay — your website goes live once the full payment is confirmed.',
            ),
            callout('note', 'Have an event or a launch coming up? Mention it during the interview and the field agent will flag it.'),
        ],
    },
    'what-if-i-dont-like-it': {
        title: "What if you don't like the result?",
        summary: 'You see your website first and pay once to publish it when you are happy. If something is not right, ask for changes before you pay.',
        keywords: ['revision', 'changes', 'reject', 'not happy', 'redo', 'edit', 'approve', 'guarantee'],
        body: [
            p('There is no risk in trying Tendso. You see the finished website before any money changes hands.'),
            h('If something is not right'),
            ul(
                'Tell your field agent, or message Tendso, what you would like changed.',
                'We update the website and you look at it again before you pay.',
                'If it still is not for you, you simply do not approve it — and you pay nothing.',
            ),
            p('After your website goes live, edits are free for the first year.'),
            quote('See it first. Pay once to publish.', 'The Tendso promise'),
        ],
    },
    'custom-domain': {
        title: 'Use your own custom domain',
        summary: `With an optional add-on, ${DOMAIN}, your website can live on your own .com instead of a free Tendso address.`,
        keywords: ['domain', 'custom', 'dot com', 'url', 'address', 'dns', '500'],
        body: [
            p('Every Tendso website comes with a free web address. If you would like a more memorable, branded address — like yourshop.com — you can add a custom domain.'),
            h('What it costs'),
            p(`A custom domain is an add-on ${DOMAIN}, on top of the website price. It covers registration for the first year and setup. Prices vary by domain, so the exact amount is on your order.`),
            h('How it works'),
            ol(
                'Tell your field agent the domain you want during or after the interview.',
                'We check it is available and register it for you.',
                'We connect it to your website and set up secure HTTPS automatically.',
            ),
            callout('note', 'Already own a domain elsewhere? Let support know — we can point an existing domain to your Tendso site.'),
        ],
    },
    'what-happens-in-the-interview': {
        title: 'What happens in the 30-minute interview?',
        summary: 'A field agent visits your shop, asks a few questions, and photographs your work. You keep working — the website forms around what they capture.',
        keywords: ['interview', 'visit', 'how it works', 'getting started', 'field agent', 'photos', 'shop'],
        body: [
            p('Tendso websites are built from a single short visit. A certified field agent comes to your business with a phone and a checklist. You do not need to prepare anything or stop working — the interview is designed to fit around a normal day.'),
            h('What the field agent does'),
            ol(
                'Asks a handful of plain questions about what you do, who you serve, and what makes your place worth visiting.',
                'Records the conversation so nothing is lost — the words become your website copy.',
                'Photographs your space, your products, and you or your team at work.',
            ),
            callout('note', 'You never have to write anything. The thinking ends at the interview — the field agent and our system handle the rest.'),
            h('What happens next'),
            p('Your website is built the same day, about 20 minutes after the interview and photos. You see it first, ask for any changes, and pay once to publish it when you are happy.'),
        ],
    },
    'qa-how-much-business-owner-pays-u8np': {
        title: 'How much business owner pays?',
        summary: `The website is ${FULL}, paid once, or a down payment from ${DOWN}. A creator code makes it ${CODE}. A field agent can quote ${AGENT_RANGE}.`,
        keywords: [],
        body: [
            p(`The website is ${FULL}, paid once. The owner can also start with a down payment from ${DOWN} and pay the rest later.`),
            p(`A creator code makes it ${CODE}. A field agent can quote ${AGENT_RANGE}, starting with their first submission.`),
            p('The owner sees the website first, then pays once to publish it.'),
        ],
    },
    'qa-what-is-the-inclusion-of-the-package-that-we-are-going-to-sell-qo8f': {
        title: 'What is the inclusion of the package that we are going to sell?',
        summary: `The business gets a real, mobile-first website built from your photos and interview, with SSL hosting and free edits for the first year. It is ${FULL}, paid once, and a field agent can quote ${AGENT_RANGE}. They see it first, then pay once to publish.`,
        keywords: [],
        body: [
            p("When you sign up a business, they get a complete, professional website built from the photos and interview you collect. It's a one-time price with no monthly fees, and they see the website before they pay. There are two options."),
            h(`Standard — ${FULL}`),
            p(`As a field agent you can quote ${AGENT_RANGE}. A creator code makes it ${CODE}. The owner can start with a down payment from ${DOWN}.`),
            ul(
                'A real coded website, not a fill-in template',
                'Their own live web address',
                'Built from their photos and their words',
                'Mobile-first, so customers find them on their phones',
                'Hosted with SSL and kept online',
                'Free edits for the first year',
            ),
            h(`With a custom domain — add-on ${DOMAIN}`),
            ul(
                'Everything in Standard',
                'Their own custom domain (.com, .net, .shop, and more)',
                'Year 1 of the domain included',
                'Tendso registers and connects it, and it is not renewed automatically',
                'A reminder before it expires',
                'Same build, and they still see it first',
            ),
            callout('info', 'No monthly fees and no card on file. The website is built the same day, about 20 minutes after the interview and photos. The owner can ask for changes before paying, and it is published once the full price is paid.'),
        ],
    },
};

const CORRECTED_FAQS: Record<string, string> = {
    'how-much-does-a-website-cost': `${FULL}, paid once, or start with a down payment from ${DOWN}. A creator code makes it ${CODE}, and a field agent can quote ${AGENT_RANGE}. A custom domain is an optional add-on, ${DOMAIN}.`,
    'how-payment-works': `After you have seen your website. See it first, then pay once to publish, or start with a down payment from ${DOWN}. It goes live once the full price is paid. If you do not want it, you do not pay.`,
    'how-fast-can-it-go-live': 'Your website is built the same day, about 20 minutes after the interview and photos. It goes live once you approve it and the full price is paid.',
    'what-if-i-dont-like-it': 'Ask for changes before you pay. We update the website and you look at it again. After launch, edits are free for the first year.',
    'custom-domain': `Yes — a custom domain is an optional add-on, ${DOMAIN} for the first year, and we register and connect it for you. The exact price is on your order.`,
};

const CORRECTED_CATEGORY = 'What a website costs and how you pay: see it first, pay once to publish.';

type Change = {
    kind: 'article' | 'faq' | 'category';
    key: string;
    action: 'update' | 'unchanged' | 'blocked';
    reason?: string;
    before?: unknown;
    after?: unknown;
};

/** Pure decision for one row: exactly one match, holding either the expected or the finished text. */
function decide<T>(kind: Change['kind'], key: string, current: T[], from: T, to: T): Change {
    if (current.length !== 1) return { kind, key, action: 'blocked', reason: `Expected one row, found ${current.length}.` };
    const [before] = current;
    const same = (other: T) => compareValues(before as never, other as never) === 0;
    if (same(to)) return { kind, key, action: 'unchanged' };
    if (!same(from)) return { kind, key, action: 'blocked', reason: 'The text was edited after 2026-12-23.', before };
    return { kind, key, action: 'update', before, after: to };
}

export const correct = internalMutation({
    args: { apply: v.optional(v.boolean()), revert: v.optional(v.boolean()) },
    handler: async (ctx, { apply = false, revert = false }) => {
        const pick = <T>(published: T, corrected: T): [T, T] => revert ? [corrected, published] : [published, corrected];
        const changes: Change[] = [];
        const writes: (() => Promise<unknown>)[] = [];
        const now = Date.now();

        for (const slug of Object.keys(CORRECTED_ARTICLES)) {
            const [from, to] = pick(PUBLISHED_ARTICLES[slug], CORRECTED_ARTICLES[slug]);
            const rows = (await ctx.db.query('knowledgeArticles').withIndex('by_slug', q => q.eq('slug', slug)).collect())
                .filter(row => row.workspace === 'help');
            const change = decide('article', slug, rows.map(({ title, summary, keywords, body }) => ({ title, summary, keywords, body })), from, to);
            changes.push(change);
            if (change.action === 'update') writes.push(async () => {
                await ctx.db.patch(rows[0]._id, { ...to, updatedAt: now, embedding: undefined, embeddingUpdatedAt: undefined });
                await ctx.scheduler.runAfter(0, internal.knowledgeAI.generateEmbeddingForArticle, { articleId: rows[0]._id });
            });
        }

        const faqs = await ctx.db.query('knowledgeFaqs').withIndex('by_workspace', q => q.eq('workspace', 'help')).collect();
        for (const slug of Object.keys(CORRECTED_FAQS)) {
            const [from, to] = pick(PUBLISHED_FAQS[slug], CORRECTED_FAQS[slug]);
            const rows = faqs.filter(row => row.linkArticleSlug === slug);
            const change = decide('faq', slug, rows.map(row => row.answer), from, to);
            changes.push(change);
            if (change.action === 'update') writes.push(() => ctx.db.patch(rows[0]._id, { answer: to }));
        }

        const [from, to] = pick(PUBLISHED_CATEGORY, CORRECTED_CATEGORY);
        const categories = (await ctx.db.query('knowledgeCategories').withIndex('by_slug', q => q.eq('slug', 'pricing-payment')).collect())
            .filter(row => row.workspace === 'help');
        const change = decide('category', 'pricing-payment', categories.map(row => row.description), from, to);
        changes.push(change);
        if (change.action === 'update') writes.push(() => ctx.db.patch(categories[0]._id, { description: to }));

        const blocked = changes.filter(row => row.action === 'blocked');
        if (apply) {
            if (blocked.length) {
                throw new ConvexError(`Nothing was changed. Review these rows first: ${blocked.map(row => `${row.kind} ${row.key} (${row.reason})`).join('; ')}`);
            }
            for (const write of writes) await write();
        }
        return { applied: apply && writes.length > 0, toUpdate: writes.length, blocked: blocked.length, changes };
    },
});
