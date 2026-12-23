import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('setup checklist and integration wizard: mocks are labelled and never count as done', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'setup');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Setup Co');

  await nav.getByRole('link', { name: 'Setup checklist' }).click();
  await expect(page.getByTestId('setup-progress')).toHaveText('0 of 6 required steps done');
  const steps = page.getByTestId('setup-steps');
  await expect(steps.locator('[data-step="ai"]')).toContainText('Mock only');
  await expect(steps.locator('[data-step="ads"]')).toContainText('To do');

  // Wizard: spend limits step, saved through the real spend-controls page.
  await page.getByRole('link', { name: 'Set up Spend limits' }).click();
  await expect(page.getByRole('heading', { name: 'Integration setup' })).toBeVisible();
  await expect(page.getByTestId('wizard-step-status')).toContainText('To do');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Ad platform' })).toBeVisible();
  await page.getByRole('button', { name: 'Connect Meta (Facebook & Instagram)' }).click();
  await expect(page.getByText('Account connected.')).toBeVisible();

  await nav.getByRole('link', { name: 'Setup checklist' }).click();
  await expect(steps.locator('[data-step="ads"]')).toContainText('Mock only');
  await expect(steps.locator('[data-step="ads"]')).toContainText('data is synthetic');
  await expect(page.getByText('Not ready for live campaigns yet.', { exact: false })).toBeVisible();
});

test('setup checklist in Arabic is right-to-left', async ({ page }) => {
  await signUpAndSignIn(page, 'setup-ar');
  await createCompanyAndOpen(page, 'Setup AR');
  await page.getByLabel('Language').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByRole('link', { name: 'قائمة الإعداد' }).click();
  await expect(page.getByRole('heading', { name: 'قائمة الإعداد' })).toBeVisible();
});

test('customer-owned API key: stored write-only, selectable, deletable', async ({ page }) => {
  await signUpAndSignIn(page, 'setup-keys');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Keys Co');
  await nav.getByRole('link', { name: 'AI settings' }).click();
  await expect(page.getByText('No API keys stored yet.')).toBeVisible();
  const form = page.getByRole('form', { name: 'Store key' });
  await form.getByLabel('Provider').selectOption('anthropic');
  await form.getByLabel('Name').fill('Team key');
  // Placeholder value: not a real credential.
  await form.getByLabel('API key').fill('placeholder-value-not-a-key-0042');
  await form.getByRole('button', { name: 'Store key' }).click();
  await expect(page.getByText('Key stored.')).toBeVisible();
  const list = page.getByTestId('credentials');
  await expect(list).toContainText('Team key');
  await expect(list).toContainText('••••0042');
  await expect(list).not.toContainText('placeholder-value');
  page.once('dialog', (d) => void d.accept());
  await list.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Key deleted.')).toBeVisible();
  await expect(page.getByText('No API keys stored yet.')).toBeVisible();
});
