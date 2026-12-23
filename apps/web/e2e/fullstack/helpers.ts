import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'Correct-Horse-Battery-9';

/** Registers a fresh synthetic user through the real API and signs in through the UI. */
export async function signUpAndSignIn(page: Page, prefix: string): Promise<string> {
  const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
  const res = await page.request.post('/api/v1/auth/register', {
    data: { email, password: PASSWORD, displayName: `E2E ${prefix}` },
  });
  expect(res.status()).toBe(201);
  await page.context().clearCookies();
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('current-user')).toBeVisible();
  return email;
}

export async function createCompanyAndOpen(page: Page, name: string): Promise<void> {
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
  await page.getByLabel('Company name').fill(name);
  await page.getByLabel('Identifier (slug)').fill(slug);
  await page.getByRole('button', { name: 'Create company' }).click();
  // A new company opens straight into guided onboarding (Phase 18).
  await expect(page.getByRole('heading', { name: 'Workspace setup' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await nav.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

/** Company id of the open workspace (from the hash route `#/c/<id>/…`). */
export function currentCompanyId(page: Page): string {
  const m = /#\/c\/([0-9a-f-]{36})/.exec(page.url());
  if (!m?.[1]) throw new Error(`No company in URL ${page.url()}`);
  return m[1];
}

/**
 * Seeds a workspace with synthetic (mock-labelled) data through the real API: mock ad account,
 * insights, mock CRM leads, optimisation run and a report. Used to test populated pages.
 */
export async function seedWorkspace(page: Page, companyId: string): Promise<void> {
  const session = await page.request.get('/api/v1/auth/session');
  const { csrfToken } = (await session.json()) as { csrfToken: string };
  const headers = { 'x-csrf-token': csrfToken };
  const base = `/api/v1/companies/${companyId}`;
  const post = async (path: string, data: object = {}) => {
    const r = await page.request.post(`${base}${path}`, { headers, data });
    expect(r.ok(), `${path}: ${String(r.status())} ${await r.text()}`).toBe(true);
    return r.json() as Promise<Record<string, unknown>>;
  };
  const { authorizeUrl } = (await post('/integrations/meta/connect')) as { authorizeUrl: string };
  const u = new URL(authorizeUrl);
  await page.request.get(`${u.pathname}${u.search}`); // mock consent → callback (redirects)
  const conns = (await (await page.request.get(`${base}/integrations/connections`)).json()) as {
    data: { id: string }[];
  };
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  await post(`/integrations/connections/${conns.data[0]?.id ?? ''}/sync`, {
    from: day(30),
    to: day(1),
  });
  await post('/crm/sync');
  await post('/optimization/run');
  await post('/reports', { title: 'Seeded report', from: day(7), to: day(1), aiSummary: false });
}
