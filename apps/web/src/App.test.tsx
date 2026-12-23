import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { initI18n } from './i18n';

const healthy = {
  status: 'ok',
  service: 'amos-api',
  version: '0.25.0',
  uptimeSeconds: 1,
  timestamp: new Date().toISOString(),
  checks: { database: 'up' },
};
const session = {
  user: {
    id: 'u1',
    email: 'a@example.test',
    displayName: 'Alice',
    locale: 'en',
    isPlatformAdmin: false,
  },
  csrfToken: 'csrf-123',
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string) =>
  json({ error: { code, message: code, requestId: 'r' } }, status);

type Route = (init: RequestInit | undefined) => Response;
function mockApi(routes: Record<string, Route>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const key = `${init?.method ?? 'GET'} ${url}`;
    const route = routes[key];
    return Promise.resolve(route ? route(init) : apiError(404, 'NOT_FOUND'));
  });
}

describe('App', () => {
  beforeAll(async () => {
    await initI18n();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    await act(async () => {
      document.documentElement.dir = 'ltr';
      await (await import('i18next')).default.changeLanguage('en');
    });
  });

  it('shows the sign-in form when there is no session, and API health', async () => {
    mockApi({
      'GET /api/v1/health': () => json(healthy),
      'GET /api/v1/auth/session': () => apiError(401, 'UNAUTHENTICATED'),
    });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(await screen.findByText('API is healthy')).toBeInTheDocument();
  });

  it('shows a localized error for invalid credentials', async () => {
    mockApi({
      'GET /api/v1/health': () => json(healthy),
      'GET /api/v1/auth/session': () => apiError(401, 'UNAUTHENTICATED'),
      'POST /api/v1/auth/login': () => apiError(401, 'AUTH_INVALID_CREDENTIALS'),
    });
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'a@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
  });

  it('signs in, lists companies and sends the CSRF token when creating one', async () => {
    const fetchMock = mockApi({
      'GET /api/v1/health': () => json(healthy),
      'GET /api/v1/auth/session': () => apiError(401, 'UNAUTHENTICATED'),
      'POST /api/v1/auth/login': () => json(session),
      'GET /api/v1/companies': () =>
        json({ data: [{ id: 'c1', name: 'Acme', slug: 'acme', myRole: 'company_owner' }] }),
      'POST /api/v1/companies': () =>
        json({ id: 'c2', name: 'Beta', slug: 'beta', myRole: 'company_owner' }, 201),
    });
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'a@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'Correct-Horse-Battery-9' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Acme')).toBeInTheDocument();
    expect(screen.getByTestId('current-user')).toHaveTextContent('Alice');

    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Beta' } });
    fireEvent.change(screen.getByLabelText('Identifier (slug)'), { target: { value: 'beta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create company' }));
    expect(await screen.findByText('Beta')).toBeInTheDocument();
    const createCall = fetchMock.mock.calls.find(
      ([u, i]) => u === '/api/v1/companies' && i?.method === 'POST',
    );
    expect((createCall?.[1]?.headers as Record<string, string>)['x-csrf-token']).toBe('csrf-123');
  });

  it('switches to Arabic with RTL direction', async () => {
    mockApi({
      'GET /api/v1/health': () => json(healthy),
      'GET /api/v1/auth/session': () => apiError(401, 'UNAUTHENTICATED'),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'Sign in' });
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ar' } });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(document.documentElement.dir).toBe('rtl');
    });
    expect(document.documentElement.lang).toBe('ar');
    expect(await screen.findByRole('heading', { name: 'تسجيل الدخول' })).toBeInTheDocument();
  });
});
