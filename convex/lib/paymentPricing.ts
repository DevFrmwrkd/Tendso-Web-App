import type { Doc } from '../_generated/dataModel';
import { BASE_PRICE, PRICE_CEILING, commissionFor, domainAddOnFor } from '../../lib/pricing';

type StoredPricing = Pick<Doc<'submissions'>,
    'amount' | 'creatorPayout' | 'submissionType' | 'domainCostPHP' | 'domainChargedPHP'>;

/** How an order's price splits: half the website price to the creator, without the domain and inside the price band. The rest is the fee. */
export function splitOrder(order: Omit<StoredPricing, 'creatorPayout'>) {
    const domainCharge = domainAddOnFor(order.submissionType ?? 'standard', order.domainCostPHP, order.domainChargedPHP);
    const asked = (order.amount ?? BASE_PRICE) - domainCharge;
    // Not rounded first: validatePaymentPricing halves the exact price too, and refuses a commission above that.
    const websitePrice = Number.isFinite(asked) ? Math.min(Math.max(asked, BASE_PRICE), PRICE_CEILING) : BASE_PRICE;
    const creatorPayout = commissionFor(websitePrice);
    return { creatorPayout, platformFee: websitePrice - creatorPayout };
}

/** What giving a website away credits: the stored commission, never more than its price allows. */
export function freeSitePayout(submission: StoredPricing & Pick<Doc<'submissions'>, 'giveawayApplication'>): number {
    const stored = submission.creatorPayout ?? 0;
    return !submission.giveawayApplication && stored > 0 ? Math.min(stored, splitOrder(submission).creatorPayout) : 0;
}

/** Validate stored ordinary-sale money without changing the invoice or legacy commission. */
export function validatePaymentPricing(submission: StoredPricing) {
    const amount = submission.amount ?? 0;
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('A positive order amount is required.');
    const domainCharge = domainAddOnFor(
        submission.submissionType ?? 'standard', submission.domainCostPHP, submission.domainChargedPHP,
    );
    const websitePrice = amount - domainCharge;
    if (!Number.isFinite(websitePrice) || websitePrice < BASE_PRICE || websitePrice > PRICE_CEILING) {
        throw new Error(`Website price must be between ${BASE_PRICE} and ${PRICE_CEILING}.`);
    }
    const creatorPayout = submission.creatorPayout ?? 0;
    if (!Number.isFinite(creatorPayout) || creatorPayout < 0 || creatorPayout > commissionFor(websitePrice)) {
        throw new Error('Creator payout exceeds the allowed website commission or is invalid.');
    }
    return { amount, websitePrice, creatorPayout };
}
