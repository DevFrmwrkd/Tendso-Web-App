import { ConvexError } from 'convex/values';
import { createElement, type ReactNode } from 'react';
import { emptyDraft, loadDraft, saveDraft } from '@/app/start/draft';
import { visibleSlots } from '@/app/start/photoSlots';
import { StartFlow } from '@/components/v2/pages-b/StartFlow';
import { INTAKE_QUESTIONS } from '@/lib/narrativeFromQa';

const mockSubmit = jest.fn();
const mockReplace = jest.fn();
jest.mock('react', () => jest.requireActual('../../apps/mobile/node_modules/react'));
jest.mock('react/jsx-runtime', () => jest.requireActual('../../apps/mobile/node_modules/react/jsx-runtime'));
jest.mock('react/jsx-dev-runtime', () => jest.requireActual('../../apps/mobile/node_modules/react/jsx-dev-runtime'));
jest.mock('@/convex/_generated/api', () => ({ api: { ownerIntake: {}, r2: {}, giveaway: {}, affiliates: {}, submissions: {} } }));
jest.mock('convex/react', () => {
    const convex = { query: () => Promise.resolve(null) };
    return { useMutation: () => mockSubmit, useAction: () => jest.fn(), useQuery: () => undefined, useConvex: () => convex };
});
jest.mock('next/navigation', () => {
    const router = { replace: (href: string) => mockReplace(href) };
    return { useRouter: () => router };
});
jest.mock('next/link', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/v2', () => ({ Button: () => null, PhoneFrame: () => null, PhoneStatusBar: () => null }));
jest.mock('@/components/v2/pages-b/shared', () => ({ PbBrand: () => null, usePbToast: () => ({ node: null }) }));
jest.mock('@/components/v2/pages-b/VoiceMic', () => ({ VoiceMic: () => null }));
jest.mock('@/lib/v2/useStoreLinks', () => ({ useStoreLinks: () => ({ googlePlay: '', appStore: '' }) }));

interface Instance { props: Record<string, unknown>; children: (Instance | string)[]; findByType(type: string): Instance; findByProps(props: object): Instance }
interface Renderer { root: Instance; unmount(): void }
const { create, act } = jest.requireActual('../../apps/mobile/node_modules/react-test-renderer') as {
    create(element: ReactNode): Renderer;
    act(callback: () => void | Promise<void>): Promise<void>;
};

const storage = () => {
    const values = new Map<string, string>();
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); },
        removeItem: (key: string) => { values.delete(key); } };
};
let renderer: Renderer | undefined;

beforeEach(() => {
    jest.clearAllMocks();
    const localStorage = storage();
    const sessionStorage = storage();
    Object.assign(globalThis, {
        IS_REACT_ACT_ENVIRONMENT: true, localStorage, sessionStorage, document: { cookie: '' },
        window: { location: { search: '' }, localStorage, sessionStorage, scrollTo: () => undefined },
    });
    const error = console.error;
    jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
        if (!String(args[0]).includes('react-test-renderer is deprecated')) error(...args);
    });
});
afterEach(async () => {
    if (renderer) await act(() => renderer!.unmount());
    renderer = undefined;
    jest.restoreAllMocks();
    for (const key of ['window', 'document', 'localStorage', 'sessionStorage', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, key);
});

it('shows the server’s first-request message and keeps the edited draft with its request ID', async () => {
    const message = 'We already received your first request, so these changes were not sent.';
    const requestId = '1af6a58b-f2b3-4c5f-896f-0b378d755923';
    const answer = 'A detailed saved answer about our family shop and the things we make each day for our customers.';
    saveDraft({
        ...emptyDraft(), requestId, step: 4, hasProducts: false,
        basics: { ...emptyDraft().basics, businessName: 'Edited Kitchen', businessType: 'Restaurant', ownerName: 'Alex',
            ownerPhone: '9171234567', ownerEmail: 'alex@example.test', address: '12 Main Street', city: 'Marikina' },
        answers: Object.fromEntries(INTAKE_QUESTIONS.map(question => [question.key, answer])),
        photos: Object.fromEntries(visibleSlots(false).filter(slot => !slot.optional).map(slot => [slot.index, `https://uploads.example.test/${slot.index}.jpg`])),
    });
    mockSubmit.mockRejectedValue(new ConvexError(message));

    await act(async () => { renderer = create(createElement(StartFlow)); });
    const submit = renderer!.root.findByType('form').props.onSubmit as (event: object) => void;
    await act(async () => { submit({ preventDefault: () => undefined }); });

    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({ requestId, businessName: 'Edited Kitchen' }));
    expect(renderer!.root.findByProps({ role: 'alert' }).children).toEqual([message]);
    expect(mockReplace).not.toHaveBeenCalled();
    expect(loadDraft()).toMatchObject({ requestId, basics: { businessName: 'Edited Kitchen' } });
});
