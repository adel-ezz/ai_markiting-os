import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('campaign journey: limits, approval-gated launch, emergency stop', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  await signUpAndSignIn(page, 'campaign');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Launch Co');

  // Mock ad account
  await nav.getByRole('link', { name: 'Ad platforms' }).click();
  await page.getByRole('button', { name: 'Connect Meta (Facebook & Instagram)' }).click();
  await expect(page.getByText('Account connected.')).toBeVisible();

  // An approved creative (copy → creative → QC → approve)
  await nav.getByRole('link', { name: 'Copywriting' }).click();
  await page.getByLabel('Name').fill('Launch captions');
  await page.getByLabel('Channel').selectOption('instagram');
  await page.getByLabel('Format').selectOption('caption');
  await page.getByLabel('Variants (1–5)').fill('1');
  await page.getByLabel('Brief').fill('Cold brew for students');
  await page.getByRole('button', { name: 'Generate copy' }).click();
  await page
    .getByRole('row', { name: /Launch captions/ })
    .getByRole('button', { name: 'View', exact: true })
    .click();
  await page
    .getByTestId('copy-variants')
    .getByRole('button', { name: 'Create creative from this variant' })
    .click();
  await nav.getByRole('link', { name: 'Creatives' }).click();
  const creative = page.getByRole('row', { name: /variant 1/ });
  await creative.getByRole('button', { name: 'Submit for review' }).click();
  await creative.getByRole('button', { name: 'View', exact: true }).click();
  const qc = page.getByTestId('qc-panel');
  for (const box of await qc.getByRole('checkbox').all()) await box.check();
  await qc.getByRole('button', { name: 'Run QC review' }).click();
  await expect(qc.getByText('Passed')).toBeVisible();
  await creative.getByRole('button', { name: 'Approve' }).click();
  await expect(creative.getByText('Approved')).toBeVisible();

  // No spend until limits exist
  await nav.getByRole('link', { name: 'Campaigns' }).click();
  await expect(page.getByText(/Spend limits are not set/)).toBeVisible();
  await nav.getByRole('link', { name: 'Spend controls' }).click();
  await page.getByLabel('Committed budget limit').fill('1000');
  await page.getByLabel('Max daily budget per campaign').fill('100');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  // Draft → approval → active
  await nav.getByRole('link', { name: 'Campaigns' }).click();
  await page.getByLabel('Name').fill('Spring leads');
  await page.getByLabel('Objective').selectOption('lead_generation');
  await page.getByLabel('Daily budget').fill('40');
  await page.getByLabel('Total budget').fill('400');
  await page.getByLabel(/variant 1/).check();
  await page.getByRole('button', { name: 'Create draft' }).click();
  const row = page.getByRole('row', { name: /Spring leads/ });
  await expect(row.getByText('Draft')).toBeVisible();
  await row.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(row.getByText('Awaiting approval')).toBeVisible();

  await nav.getByRole('link', { name: 'Approvals' }).click();
  const card = page.locator('li.card', { hasText: 'Launch or resume a campaign (starts spend)' });
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(card).toHaveCount(0);

  await nav.getByRole('link', { name: 'Campaigns' }).click();
  await expect(row.getByText('Active', { exact: true })).toBeVisible();
  await expect(row.getByText('Mock', { exact: true })).toBeVisible();

  // Emergency stop pauses everything and blocks new spend
  await page.getByLabel('Reason for the emergency stop').fill('Unexpected spend spike');
  await page.getByRole('button', { name: 'Emergency stop' }).click();
  await expect(page.getByText('Emergency stop active.')).toBeVisible();
  await expect(row.getByText('Paused')).toBeVisible();
  await row.getByRole('button', { name: 'Request resume' }).click();
  await expect(page.getByText('The emergency stop is active. Spending is blocked.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear emergency stop' }).click();
  await expect(page.getByText('Emergency stop active.')).toHaveCount(0);
  await expect(row.getByText('Paused')).toBeVisible();
});
