import { expect, test, type Page } from '@playwright/test';

// The API is mocked at the network layer so these tests verify the web app in isolation.
const health = {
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
  csrfToken: 'csrf-e2e',
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
};
const unauth = {
  status: 401,
  json: { error: { code: 'UNAUTHENTICATED', message: 'x', requestId: 'r' } },
};

async function mockAnonymous(page: Page) {
  await page.route('**/api/v1/health', (r) => r.fulfill({ json: health }));
  await page.route('**/api/v1/auth/session', (r) => r.fulfill(unauth));
}

test('renders the shell, sign-in form and API status', async ({ page }) => {
  await mockAnonymous(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('AI Marketing OS');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByTestId('api-status')).toHaveAttribute('data-state', 'ok');
});

test('signs in and shows companies; state-changing calls carry the CSRF token', async ({
  page,
}) => {
  await mockAnonymous(page);
  await page.route('**/api/v1/auth/login', (r) => r.fulfill({ json: session }));
  await page.route('**/api/v1/companies', async (r) => {
    if (r.request().method() === 'POST') {
      expect(r.request().headers()['x-csrf-token']).toBe('csrf-e2e');
      return r.fulfill({
        status: 201,
        json: { id: 'c2', name: 'Beta', slug: 'beta', myRole: 'company_owner' },
      });
    }
    return r.fulfill({
      json: { data: [{ id: 'c1', name: 'Acme', slug: 'acme', myRole: 'company_owner' }] },
    });
  });
  await page.goto('/');
  await page.getByLabel('Email').fill('a@example.test');
  await page.getByLabel('Password').fill('Correct-Horse-Battery-9');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('company-list')).toContainText('Acme');
  await page.getByLabel('Company name').fill('Beta');
  await page.getByLabel('Identifier (slug)').fill('beta');
  await page.getByRole('button', { name: 'Create company' }).click();
  // The new company opens straight into guided onboarding.
  await expect(page).toHaveURL(/#\/c\/c2\/onboarding$/);
});

test('supports Arabic RTL layout', async ({ page }) => {
  await mockAnonymous(page);
  await page.goto('/');
  await page.getByRole('combobox').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('نظام التسويق الذكي');
  await expect(page.getByRole('heading', { name: 'تسجيل الدخول' })).toBeVisible();
});

async function mockSignedIn(page: Page, admin = false) {
  await page.route('**/api/v1/health', (r) => r.fulfill({ json: health }));
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill({
      json: { ...session, user: { ...session.user, emailVerified: true, isPlatformAdmin: admin } },
    }),
  );
  await page.route('**/api/v1/companies', (r) => r.fulfill({ json: { data: [] } }));
}

test('warns every user when the license is expired and the system is read-only', async ({
  page,
}) => {
  await mockSignedIn(page);
  await page.route('**/api/v1/license/status', (r) =>
    r.fulfill({
      json: {
        state: 'expired',
        expiresAt: '2026-01-01T00:00:00.000Z',
        graceEndsAt: '2026-01-15T00:00:00.000Z',
      },
    }),
  );
  await page.goto('/');
  const banner = page.getByTestId('license-banner');
  await expect(banner).toHaveAttribute('role', 'alert');
  await expect(banner).toContainText('read-only');
  await page.getByRole('combobox').first().selectOption('ar');
  await expect(banner).toContainText('للقراءة فقط');
});

test('hides the banner for a valid license and shows limits to platform admins', async ({
  page,
}) => {
  await mockSignedIn(page, true);
  await page.route('**/api/v1/license/status', (r) =>
    r.fulfill({ json: { state: 'valid', expiresAt: null, graceEndsAt: null } }),
  );
  await page.route('**/api/v1/license', (r) =>
    r.fulfill({
      json: {
        state: 'valid',
        reason: null,
        licensee: 'Example Agency',
        edition: 'professional',
        licenseId: '00000000-0000-4000-8000-000000000001',
        expiresAt: '2027-12-31T00:00:00.000Z',
        graceEndsAt: '2028-01-14T00:00:00.000Z',
        features: ['real_ai_providers'],
        limits: { maxCompanies: 10, maxUsers: 50 },
        usage: { companies: 3, users: 12 },
      },
    }),
  );
  await page.route('**/api/v1/admin/**', (r) => r.fulfill({ json: { data: [] } }));
  await page.goto('/#/admin');
  const card = page.getByTestId('license-card');
  await expect(card).toContainText('Example Agency');
  await expect(card).toContainText('3 / 10');
  await expect(card).toContainText('12 / 50');
  await expect(card).toContainText('Real AI providers');
  await expect(page.getByTestId('license-banner')).toHaveCount(0);
});
