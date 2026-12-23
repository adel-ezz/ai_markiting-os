import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('ad platform journey: mock OAuth connect, synthetic sync, change via approval', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'ads');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Ads Co');

  await nav.getByRole('link', { name: 'Ad platforms' }).click();
  await expect(page.getByText(/simulated adapters with synthetic data/)).toBeVisible();
  await expect(page.getByText('No accounts connected yet.')).toBeVisible();

  // Mock OAuth (authorization code + PKCE) round trip through the real API.
  await page.getByRole('button', { name: 'Connect Meta (Facebook & Instagram)' }).click();
  await expect(page.getByText('Account connected.')).toBeVisible();
  const row = page.getByRole('row', { name: /Meta \(Facebook & Instagram\)/ }).first();
  await expect(row.getByText('Active')).toBeVisible();
  await expect(row.getByText('Mock', { exact: true })).toBeVisible();

  // Sync synthetic insights; results are labelled as not real.
  await row.getByRole('button', { name: 'Sync', exact: false }).first().click();
  await expect(page.getByText('Performance data synced.')).toBeVisible();
  await expect(
    page.getByText('Synthetic data from a mock adapter — not real results.'),
  ).toBeVisible();

  // A platform change is only queued for approval.
  await page.getByLabel('Change', { exact: true }).selectOption('pause');
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('Request sent to the approvals queue.')).toBeVisible();

  // Ad manager: campaign → ad set → ad tree, per-level pause request, lead import.
  await row.getByRole('button', { name: /Manage ads for/ }).click();
  const tree = page.getByTestId('ad-structure');
  await expect(tree.getByRole('row', { name: /audience 1/ }).first()).toBeVisible();
  await tree
    .getByRole('button', { name: /Request pause of .* — audience 1/ })
    .first()
    .click();
  await expect(page.getByText('Request sent to the approvals queue.').first()).toBeVisible();
  await page.getByRole('button', { name: 'Import leads now' }).click();
  await expect(page.getByText(/Leads imported: \d+ new/)).toBeVisible();
  await page.getByLabel('Facebook Page ID').fill('1234567890');
  await page
    .getByRole('form', { name: 'Connection settings' })
    .getByRole('button', { name: 'Save' })
    .click();
  await expect(page.getByText('Connection settings saved.')).toBeVisible();

  await nav.getByRole('link', { name: 'Approvals' }).click();
  // Two requests (campaign and ad set): approve both; each runs exactly once.
  const cards = page.locator('li.card', { hasText: 'Change campaign status on an ad platform' });
  await expect(cards).toHaveCount(2);
  await cards.first().getByRole('button', { name: 'Approve' }).click();
  await expect(cards).toHaveCount(1);
  await cards.first().getByRole('button', { name: 'Approve' }).click();
  await expect(cards).toHaveCount(0); // left the pending queue
  await page.getByLabel('Status', { exact: true }).selectOption('executed');
  await expect(cards.filter({ hasText: 'Executed' })).toHaveCount(2);
});
