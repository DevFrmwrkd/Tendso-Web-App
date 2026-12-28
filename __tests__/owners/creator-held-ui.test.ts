import { getFunctionName, type FunctionReference } from 'convex/server';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** What each Convex query answers. While a draft is held the website query is null for the creator. */
const state = vi.hoisted(() => ({ answers: {} as Record<string, unknown> }));
const answer = (reference: FunctionReference<'query'>, args?: unknown) => args === 'skip' ? undefined : state.answers[getFunctionName(reference)];
vi.mock('convex/react', () => ({
    useQuery: (reference: FunctionReference<'query'>, args?: unknown) => answer(reference, args),
    useQueries: (queries: Record<string, { query: FunctionReference<'query'> }>) =>
        Object.fromEntries(Object.entries(queries).map(([key, { query }]) => [key, answer(query)])),
    useAction: () => async () => ({}),
}));
vi.mock('@clerk/nextjs', () => ({ useUser: () => ({ user: { id: 'agent' }, isLoaded: true }) }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'submission' }), useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }));
// The real drawer opens through a portal, which server rendering skips.
vi.mock('@/components/r1', async importOriginal => ({
    ...await importOriginal<object>(),
    Drawer: ({ title, children, footer }: Record<string, ReactNode>) => createElement(Fragment, null, title, children, footer),
}));
// The frame is sized in the browser, so server rendering leaves it empty.
vi.mock('@/components/WebsitePreview', () => ({
    PREVIEW_DEVICE_OPTIONS: [], default: ({ html, label }: Record<string, ReactNode>) => createElement('p', null, label, ' ', html),
}));

import WebsitePreviewPage from '../../app/preview/[id]/page';
import { SubmissionDrawer } from '../../app/submissions/_components/SubmissionDrawer';
import type { Submission } from '../../app/submissions/_lib/derive';

const NOW = Date.UTC(2026, 11, 28, 9);
const submission = {
    _id: 'submission', _creationTime: NOW, creatorId: 'creator', businessName: 'Corner Barber', businessType: 'Barber/Salon', ownerName: 'Sam',
    ownerPhone: '09171234567', address: '1 Main Street', city: 'Marikina', status: 'submitted', amount: 4999, photos: [],
    previewHeldAt: NOW, studioDraft: { status: 'ready', attempt: 1 },
} as unknown as Submission;
const drawer = (status: string) => renderToStaticMarkup(createElement(SubmissionDrawer, {
    open: true, submission: { ...submission, status } as Submission, onClose: () => {}, now: NOW,
}));

beforeEach(() => {
    state.answers = {
        'generatedWebsites:getBySubmissionId': null, 'paymentTokens:getBySubmissionId': null,
        'submissions:getById': submission, 'creators:getByClerkId': { _id: 'creator', role: 'creator' },
    };
});

describe('creator screens while the draft is held', () => {
    it.each(['submitted', 'in_review', 'approved', 'website_generated', 'rejected'])('shows a %s capture in the drawer without the site or a loading state', status => {
        const html = drawer(status);
        expect(html).toContain('Corner Barber');
        expect(html).toContain('Progress');
        expect(html).not.toMatch(/Loading the site|Live site|<iframe/);
    });

    it('still links a published site from the drawer', () => {
        state.answers['generatedWebsites:getBySubmissionId'] = { status: 'published', publishedUrl: 'https://corner.example', publishedAt: NOW };
        expect(drawer('pending_payment')).toContain('https://corner.example');
    });

    it('says the preview is not ready instead of loading forever', () => {
        const html = renderToStaticMarkup(createElement(WebsitePreviewPage));
        expect(html).toContain('This website is not ready to view yet');
        expect(html).toContain('once Tendso has built and checked it');
        expect(html).not.toMatch(/Loading the website preview|not live yet/);
    });

    it('shows the preview once it is released', () => {
        state.answers['generatedWebsites:getBySubmissionId'] = { status: 'draft', htmlContent: '<html>Released</html>', htmlUrl: null };
        const html = renderToStaticMarkup(createElement(WebsitePreviewPage));
        expect(html).toMatch(/Preview · not live yet.*Released/);
        expect(html).not.toContain('not ready to view yet');
    });
});
