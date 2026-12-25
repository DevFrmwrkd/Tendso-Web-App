import { v } from 'convex/values';
import { mutation, query } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { requireAdmin } from './lib/auth';
import { publishPolicyFor } from './lib/ownerApp';
import { resetOwnerApproval } from './lib/ownerAuth';
import { internal } from './_generated/api';

/**
 * "Ask for a change" requests from the owner app (ownerApp.requestChange),
 * surfaced on the admin home page (listOpen) and the submission page.
 * status: 'open' | 'done' | 'dismissed'.
 */

/** The admin home page shows a full list of this length as "200+". */
const OPEN_LIST_LIMIT = 200;

/** Open requests across every submission, oldest first. */
export const listOpen = query({
    args: {},
    handler: async (ctx) => {
        await requireAdmin(ctx);
        // null = the submission was deleted; its requests stay behind and are
        // skipped here so they cannot use up the limit.
        const names = new Map<Id<'submissions'>, string | null>();
        const open: Array<Pick<Doc<'changeRequests'>, '_id' | 'submissionId' | 'text' | 'createdAt'> & { businessName: string }> = [];
        const rows = ctx.db.query('changeRequests').withIndex('by_status', (q) => q.eq('status', 'open')).order('asc');
        for await (const row of rows) {
            let businessName = names.get(row.submissionId);
            if (businessName === undefined) {
                businessName = (await ctx.db.get(row.submissionId))?.businessName ?? null;
                names.set(row.submissionId, businessName);
            }
            if (businessName === null) continue;
            open.push({ _id: row._id, submissionId: row.submissionId, businessName, text: row.text, createdAt: row.createdAt });
            if (open.length === OPEN_LIST_LIMIT) break;
        }
        return open;
    },
});

export const listForSubmission = query({
    args: { submissionId: v.id('submissions') },
    handler: async (ctx, args) => {
        await requireAdmin(ctx);
        const rows = await ctx.db.query('changeRequests')
            .withIndex('by_submission', (q) => q.eq('submissionId', args.submissionId)).collect();
        return rows.sort((a, b) => b.createdAt - a.createdAt);
    },
});

export const setStatus = mutation({
    args: {
        id: v.id('changeRequests'),
        status: v.union(v.literal('open'), v.literal('done'), v.literal('dismissed')),
        adminNote: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        const { identity } = await requireAdmin(ctx);
        const row = await ctx.db.get(args.id);
        if (!row) throw new Error('Change request not found');
        if (args.status === 'open' && row.status !== 'open') {
            const submission = await ctx.db.get(row.submissionId);
            if (submission && publishPolicyFor(submission) === 'pay_then_publish') await resetOwnerApproval(ctx, row.submissionId);
        }
        await ctx.db.patch(args.id, {
            status: args.status,
            resolvedAt: args.status === 'open' ? undefined : Date.now(),
            resolvedBy: args.status === 'open' ? undefined : identity.subject,
            ...(args.adminNote !== undefined ? { adminNote: args.adminNote.trim().slice(0, 1000) || undefined } : {}),
        });
        await ctx.scheduler.runAfter(0, internal.ownerInbox.captureSiteUpdates, { submissionId: row.submissionId });
    },
});
