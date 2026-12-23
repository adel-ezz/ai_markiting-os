import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, currentCompanyId, PASSWORD, signUpAndSignIn } from './helpers';

/**
 * Phase 12 primary journey in Arabic (RTL): dashboard, notifications raised by a colleague's
 * action, and the assistant's conversation history.
 */
test('Arabic journey: dashboard, notifications from a colleague and chat history', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await signUpAndSignIn(page, 'ux-owner');
  await createCompanyAndOpen(page, 'UX Arabic');
  const companyId = currentCompanyId(page);
  await page.getByLabel('Language').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByTestId('dashboard')).toContainText('إشعارات غير مقروءة');

  // A marketer (separate browser session) presses the emergency stop.
  const other = await browser.newContext({
    baseURL: test.info().project.use.baseURL ?? 'http://127.0.0.1:4173',
  });
  const email = `ux-mkt-${Date.now().toString(36)}@example.test`;
  expect(
    (
      await other.request.post('/api/v1/auth/register', {
        data: { email, password: PASSWORD, displayName: 'E2E marketer' },
      })
    ).status(),
  ).toBe(201);
  const ownerCsrf = (
    (await (await page.request.get('/api/v1/auth/session')).json()) as {
      csrfToken: string;
    }
  ).csrfToken;
  expect(
    (
      await page.request.post(`/api/v1/companies/${companyId}/members`, {
        headers: { 'x-csrf-token': ownerCsrf },
        data: { email, role: 'marketer' },
      })
    ).status(),
  ).toBe(201);
  await other.request.post('/api/v1/auth/login', { data: { email, password: PASSWORD } });
  const otherCsrf = (
    (await (await other.request.get('/api/v1/auth/session')).json()) as {
      csrfToken: string;
    }
  ).csrfToken;
  expect(
    (
      await other.request.post(`/api/v1/companies/${companyId}/spend-controls/emergency-stop`, {
        headers: { 'x-csrf-token': otherCsrf },
        data: { reason: 'E2E drill' },
      })
    ).ok(),
  ).toBe(true);
  await other.close();

  // The bell picks it up on focus/poll; reload makes the check deterministic.
  await page.reload();
  const bell = page.getByTestId('bell');
  await expect(bell).toContainText('1');
  await bell.click();
  const list = page.getByTestId('notifications');
  await expect(list).toContainText('تم تفعيل الإيقاف الطارئ');
  await page.getByRole('button', { name: 'تعليم الكل كمقروء' }).click();
  await expect(page.locator('.bell-count')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'تعليم كمقروء' })).toHaveCount(0);

  // Assistant: a conversation appears in the history and can be reopened.
  await page.getByRole('link', { name: 'المساعد الذكي' }).click();
  await page.getByLabel('الرسالة').fill('ما هي نقاط قوة علامتنا التجارية؟');
  await page.getByRole('button', { name: 'إرسال', exact: true }).click();
  await expect(page.getByTestId('chat').locator('.bubble.assistant')).toHaveCount(1);
  await page.getByRole('button', { name: 'محادثة جديدة' }).click();
  await expect(page.getByTestId('chat').locator('.bubble')).toHaveCount(0);
  const history = page.getByRole('navigation', { name: 'المحادثات' });
  await history.getByRole('button').first().click();
  await expect(page.getByTestId('chat').locator('.bubble')).toHaveCount(2);
  await expect(page.getByTestId('chat')).toContainText('ما هي نقاط قوة علامتنا التجارية؟');
});
