import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('Operations: daily plan from synthetic signals, thresholds and change log', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'ops');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Ops Co');

  await nav.getByRole('link', { name: 'Ad platforms' }).click();
  await page.getByRole('button', { name: 'Connect Meta (Facebook & Instagram)' }).click();
  await expect(page.getByText('Account connected.')).toBeVisible();
  await page
    .getByRole('row', { name: /Meta \(Facebook & Instagram\)/ })
    .first()
    .getByRole('button', { name: 'Sync', exact: false })
    .first()
    .click();
  await expect(page.getByText('Performance data synced.')).toBeVisible();

  await nav.getByRole('link', { name: 'Operations', exact: true }).click();
  await expect(page.getByText('No plan yet.', { exact: false })).toBeVisible();
  await expect(page.getByText('No platform changes yet.')).toBeVisible();
  await page.getByRole('button', { name: "Build today's plan" }).click();
  await expect(page.getByText('Plan built.', { exact: false })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Plan' })).toBeVisible();
  await expect(page.getByRole('note').first()).toContainText('synthetic data');
  // The mock "ad 1" creative loses click-through over the window (synthetic fatigue).
  await expect(page.getByTestId('ops-plan')).toContainText('Rotate in a new creative for');
  await expect(page.getByTestId('ops-plan')).toContainText('Needs an approval to act');
  const fatigue = page.getByTestId('ops-signals').getByRole('row', { name: /Creative fatigue/ });
  await expect(fatigue.first()).toContainText('ad 1');

  await nav.getByRole('link', { name: 'Monitoring thresholds' }).click();
  await expect(page.getByLabel('Creative fatigue: % CTR drop per ad')).toHaveValue('30');
});
