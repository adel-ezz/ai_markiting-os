import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('analytics journey: synthetic sync, objective scorecards, generated report', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'analytics');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Insight Co');

  await nav.getByRole('link', { name: 'Ad platforms' }).click();
  await page.getByRole('button', { name: 'Connect Meta (Facebook & Instagram)' }).click();
  await expect(page.getByText('Account connected.')).toBeVisible();
  const row = page.getByRole('row', { name: /Meta \(Facebook & Instagram\)/ }).first();
  await row.getByRole('button', { name: 'Sync', exact: false }).first().click();
  await expect(page.getByText('Performance data synced.')).toBeVisible();

  await nav.getByRole('link', { name: 'Analytics' }).click();
  await expect(page.getByTestId('synthetic-note')).toBeVisible();
  const cards = page.getByTestId('scorecards');
  await expect(cards).toBeVisible();
  await expect(cards.getByRole('region', { name: 'Lead generation' })).toContainText('CPL');
  await expect(cards.getByRole('region', { name: 'Awareness' })).toContainText(
    'Not used to judge this objective',
  );
  await expect(page.getByRole('link', { name: 'Export CSV' })).toHaveAttribute(
    'href',
    /\/api\/v1\/companies\/.+\/analytics\/export\.csv\?/,
  );

  await nav.getByRole('link', { name: 'Reports' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Weekly review');
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByText('Report generated.')).toBeVisible();
  // A newly generated report opens straight away; the list shows it too.
  await expect(page.getByRole('cell', { name: /Weekly review/ })).toBeVisible();
  const view = page.getByTestId('report-view');
  await expect(view.getByRole('heading', { name: 'Weekly review' })).toBeVisible();
  await expect(view.getByTestId('scorecards')).toBeVisible();
});
