import { createElement, type ReactNode } from 'react';
import SubmissionSuccessPage from '@/app/submit/success/page';

let mockSubmission: Record<string, unknown>;
jest.mock('react', () => jest.requireActual('../apps/mobile/node_modules/react'));
jest.mock('react/jsx-runtime', () => jest.requireActual('../apps/mobile/node_modules/react/jsx-runtime'));
jest.mock('react/jsx-dev-runtime', () => jest.requireActual('../apps/mobile/node_modules/react/jsx-dev-runtime'));
jest.mock('@/convex/_generated/api', () => ({ api: { creators: { getByClerkId: 'creator' }, submissions: { getById: 'submission' } } }));
jest.mock('convex/react', () => ({ useQuery: (name: string) => name === 'submission' ? mockSubmission : {} }));
jest.mock('@clerk/nextjs', () => { const user = { id: 'agent' }; return { useUser: () => ({ user, isLoaded: true, isSignedIn: true }) }; });
jest.mock('next/navigation', () => { const router = { push: jest.fn() }; return { useRouter: () => router }; });
jest.mock('@/app/submit/_components/useDraftId', () => ({ useDraftId: () => 'submission-1' }));
jest.mock('@/app/submit/_components/flow', () => ({ DRAFT_ID_KEY: 'draft', errorText: (error: Error) => error.message, firstNameOf: () => '' }));
jest.mock('@/components/r1', () => ({
    ButtonLink: () => null, Icon: () => null, Loading: () => null, PageHeader: () => null, Skeleton: () => null,
    Status: ({ word }: { word?: string }) => word ?? null, formatMoney: String, submissionStatus: () => ({}),
}));

interface Renderer { update(element: ReactNode): void; unmount(): void; toJSON(): unknown }
const { create, act } = jest.requireActual('../apps/mobile/node_modules/react-test-renderer') as {
    create(element: ReactNode): Renderer;
    act(callback: () => void | Promise<void>): Promise<void>;
};
const base = { businessName: 'Corner Barber', status: 'submitted', audioUrl: 'https://r2.example.test/a.mp3' };
const send = jest.fn();
let renderer: Renderer | undefined;
/** Show the page with this saved row, as a new Convex result would. */
const show = (fields: Record<string, unknown>) => act(async () => {
    mockSubmission = { ...base, ...fields };
    if (renderer) renderer.update(createElement(SubmissionSuccessPage));
    else renderer = create(createElement(SubmissionSuccessPage));
});
const text = () => JSON.stringify(renderer!.toJSON());

beforeEach(() => {
    send.mockReset().mockResolvedValue({ ok: false, json: async () => ({ error: 'Too big' }) });
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, fetch: send, sessionStorage: { removeItem: () => undefined } });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
    await act(() => renderer?.unmount());
    renderer = undefined;
    jest.restoreAllMocks();
});

it('leaves a finished or running transcription to the server and shows its progress', async () => {
    await show({ transcriptionStatus: 'processing' });
    expect(text()).toContain('Transcribing the interview');
    await show({ transcriptionStatus: 'complete', transcript: 'The interview.' });
    expect(text()).toContain('Interview transcribed');
    expect(send).not.toHaveBeenCalled();
});

it('retries after the server fails, but not forever', async () => {
    await show({ transcriptionStatus: 'processing' });
    for (let change = 0; change < 5; change++) await show({ transcriptionStatus: 'failed', change });
    expect(send).toHaveBeenCalledTimes(2);
    expect(text()).toContain('Transcription failed');
    expect(text()).toContain('Too big');
});
