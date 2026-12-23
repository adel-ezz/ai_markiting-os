import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('media buying: health, fatigue and audiences from synced (mock) data; targets editable', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'media-buying');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Media Co');

  await nav.getByRole('link', { name: 'Media buying' }).click();
  await expect(
    page.getByText('No campaign data yet. Connect an ad platform and sync.'),
  ).toBeVisible();

  // Targets and guard-rails.
  await nav.getByRole('link', { name: 'KPI targets' }).click();
  await page.getByLabel('Target cost per lead').fill('8');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  // Mock connection + synthetic sync.
  await nav.getByRole('link', { name: 'Ad platforms' }).click();
  await page.getByRole('button', { name: 'Connect Meta (Facebook & Instagram)' }).click();
  await expect(page.getByText('Account connected.')).toBeVisible();
  const row = page.getByRole('row', { name: /Meta \(Facebook & Instagram\)/ }).first();
  await row.getByRole('button', { name: 'Sync', exact: false }).first().click();
  await expect(page.getByText('Performance data synced.')).toBeVisible();

  await nav.getByRole('link', { name: 'Media buying' }).click();
  await expect(page.getByText(/synthetic data from mock ad adapters/)).toBeVisible();
  const campaigns = page.getByTestId('media-buying-campaigns');
  const lead = campaigns.getByRole('row', { name: /Lead generation — demo requests/ });
  await expect(lead).toContainText('CPL');
  await expect(lead).toContainText('target 8');
  // Awareness is judged by CPM, never by CPL.
  await expect(campaigns.getByRole('row', { name: /Brand awareness/ })).toContainText('CPM');
  await expect(page.getByTestId('media-buying-audiences')).toContainText('audience 2');
  await expect(page.getByText(/Budget-neutral/)).toBeVisible();
});
