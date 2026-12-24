jest.mock('@clerk/nextjs/server', () => ({ auth: jest.fn(async () => ({ userId: 'admin', getToken: async () => 'token' })) }));
jest.mock('convex/nextjs', () => ({ fetchQuery: jest.fn(async () => ({ htmlContent: '<html>Shop</html>' })) }));
jest.mock('@/convex/_generated/api', () => ({ api: { generatedWebsites: { getBySubmissionId: 'website' } } }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/preview/[id]/route';

it('serves a stored page in an opaque origin, away from the admin session', async () => {
    const response = await GET(new NextRequest('https://tendso.com/api/preview/abc'), { params: Promise.resolve({ id: 'abc' }) });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Shop');
    const policy = response.headers.get('Content-Security-Policy');
    expect(policy).toBe('sandbox allow-scripts allow-popups');
    expect(policy).not.toContain('allow-same-origin');
});
