import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, currentCompanyId, signUpAndSignIn } from './helpers';

/**
 * Phase 13 (PP-14): provider / model / credential selection. The full-stack environment enables
 * no real provider, so only the clearly labelled mock is offered and no credential is requested.
 */
test('AI settings offer only the labelled mock provider when no real provider is enabled', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'ai-settings');
  await createCompanyAndOpen(page, 'AI Settings Co');
  await page.goto(`/#/c/${currentCompanyId(page)}/ai-settings`);
  const provider = page.getByLabel('AI provider');
  await expect(provider).toHaveValue('mock');
  await expect(provider.locator('option')).toHaveText(['mock (mock, synthetic output)']);
  await expect(page.getByLabel('Model')).toHaveValue('mock-small');
  await expect(page.getByLabel('API credential')).toHaveCount(0);
  await page.getByLabel('Max output tokens per request').fill('900');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved')).toBeVisible();
});
