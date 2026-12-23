import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getResourceKind } from '@amos/shared';
import { initI18n } from '../../i18n';
import { setCsrfToken } from '../../lib/api-client';
import { ResourceForm } from '../resources/ResourceForm';
import { Workspace } from './Workspace';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function mockFetch(routes: Record<string, (init?: RequestInit) => Response>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const route = routes[`${init?.method ?? 'GET'} ${url}`];
    return Promise.resolve(
      route
        ? route(init)
        : json({ error: { code: 'NOT_FOUND', message: 'x', requestId: 'r' } }, 404),
    );
  });
}

const overviewRoutes = {
  'GET /api/v1/companies/c1/resources/company_profile/singleton': () => json({ data: null }),
  'GET /api/v1/companies/c1/resources/brand_kit/singleton': () => json({ data: null }),
  'GET /api/v1/companies/c1/resources/product': () => json({ data: [] }),
  'GET /api/v1/companies/c1/resources/audience': () => json({ data: [] }),
};

const dashboardRoutes = {
  ...overviewRoutes,
  'GET /api/v1/companies/c1/notifications?unread=true': () => json({ data: [], unread: 3 }),
  'GET /api/v1/companies/c1/approvals?status=pending': () => json({ data: [{}, {}] }),
  'GET /api/v1/companies/c1/optimization/recommendations?status=open': () => json({ data: [{}] }),
};

describe('Workspace', () => {
  beforeAll(async () => {
    await initI18n();
  });
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows navigation according to the role (viewer cannot see admin or AI sections)', async () => {
    mockFetch(overviewRoutes);
    render(
      <Workspace
        company={{ id: 'c1', name: 'Acme', slug: 'acme', myRole: 'viewer' }}
        path={['overview']}
      />,
    );
    const nav = screen.getByRole('navigation');
    expect(within(nav).getByRole('link', { name: 'Brand kit' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'AI assistant' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Members' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'AI settings' })).toBeNull();
    expect(await screen.findByText('Overview', { selector: 'h2' })).toBeInTheDocument();
    expect(screen.queryByText('Start setup')).toBeNull();
  });

  it('offers setup to members who can manage the workspace', async () => {
    mockFetch(overviewRoutes);
    render(
      <Workspace
        company={{ id: 'c1', name: 'Acme', slug: 'acme', myRole: 'company_owner' }}
        path={[]}
      />,
    );
    expect(await screen.findByRole('link', { name: 'Start setup' })).toHaveAttribute(
      'href',
      '#/c/c1/onboarding',
    );
    expect(screen.getByRole('link', { name: 'Members' })).toBeInTheDocument();
  });

  it('checks brand compliance and lists localized issues', async () => {
    setCsrfToken('t');
    const fetchMock = mockFetch({
      'GET /api/v1/companies/c1/resources/brand_kit/singleton': () => json({ data: null }),
      'POST /api/v1/companies/c1/brand/check': () =>
        json({
          compliant: false,
          score: 75,
          issues: [{ code: 'banned_term', severity: 'error', term: 'cheap' }],
        }),
    });
    render(
      <Workspace
        company={{ id: 'c1', name: 'Acme', slug: 'acme', myRole: 'marketer' }}
        path={['brand']}
      />,
    );
    fireEvent.change(await screen.findByLabelText('Brand compliance check'), {
      target: { value: 'So cheap' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check text' }));
    const result = await screen.findByTestId('brand-result');
    expect(result).toHaveTextContent('Off brand');
    expect(result).toHaveTextContent('Uses banned term “cheap”');
    const call = fetchMock.mock.calls.find(([u]) => u === '/api/v1/companies/c1/brand/check');
    expect((call?.[1]?.headers as Record<string, string>)['x-csrf-token']).toBe('t');
  });
});

describe('ResourceForm', () => {
  beforeAll(async () => {
    await initI18n();
  });

  it('renders fields from the shared kind definition and submits typed data', async () => {
    const def = getResourceKind('product');
    if (!def) throw new Error('missing kind');
    const onSubmit = vi.fn(() => Promise.resolve());
    render(
      <ResourceForm
        def={def}
        initial={{ name: '', status: 'active', data: def.data.parse({}) }}
        submitLabel="Save"
        onSubmit={onSubmit}
      />,
    );
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Falcon' } });
    fireEvent.change(screen.getByLabelText('Price'), { target: { value: '499' } });
    const features = screen.getByLabelText('Features');
    fireEvent.change(features, { target: { value: '15 bar' } });
    fireEvent.keyDown(features, { key: 'Enter' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
    });
    const draft = (
      onSubmit.mock.calls[0] as unknown as [{ name: string; data: Record<string, unknown> }]
    )[0];
    expect(draft.name).toBe('Falcon');
    expect(draft.data).toMatchObject({ price: 499, features: ['15 bar'] });
    await waitFor(() => {});
  });

  it('shows the dashboard and the unread bell, hiding widgets that fail', async () => {
    mockFetch(dashboardRoutes);
    render(
      <Workspace
        company={{ id: 'c1', name: 'Acme', slug: 'acme', myRole: 'company_owner' }}
        path={['overview']}
      />,
    );
    const board = await screen.findByTestId('dashboard');
    expect(within(board).getByRole('link', { name: /Pending approvals\s*2/ })).toBeInTheDocument();
    expect(
      within(board).getByRole('link', { name: /Open recommendations\s*1/ }),
    ).toBeInTheDocument();
    expect(await screen.findByTestId('bell')).toHaveTextContent('3');
    // Analytics was not mocked (404): its widget is hidden, the page still renders.
    expect(screen.queryByText('Last 7 days')).toBeNull();
  });
});
