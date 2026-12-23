import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('strategy journey: research domains, competitors, objective-aware plan, approval', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'plan');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Plan Co');

  // Allow-list a research domain
  await nav.getByRole('link', { name: 'Research domains' }).click();
  const domains = page.getByLabel('Allowed domains');
  await domains.fill('example.com');
  await domains.press('Enter');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  // Fetching a non-allow-listed host is refused by the server (no network call is made)
  await nav.getByRole('link', { name: 'Research', exact: true }).click();
  await page.getByLabel('Page URL (https)').fill('https://intranet.invalid/secret');
  await page.getByRole('button', { name: 'Fetch' }).click();
  await expect(
    page.getByText('This address is not allowed. Check the research domains.'),
  ).toBeVisible();

  // Competitor
  await nav.getByRole('link', { name: 'Competitors' }).click();
  await page.getByRole('button', { name: 'Add competitor' }).click();
  await page.getByLabel('Name').fill('Rival Roasters');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'Rival Roasters' })).toBeVisible();

  // Objective-aware plan: awareness is never judged by CPL
  await nav.getByRole('link', { name: 'Campaign plans' }).click();
  await page.getByLabel('Name').fill('Spring awareness');
  await page.getByLabel('Objective').selectOption('awareness');
  const profile = page.getByTestId('objective-kpis');
  await expect(profile.getByText('Not used for this objective')).toBeVisible();
  await expect(profile.locator('.badge-warn', { hasText: 'CPL' })).toBeVisible();
  await page.getByLabel('Total budget').fill('2500');
  await page.getByRole('button', { name: 'Generate plan' }).click();
  const row = page.getByRole('row', { name: /Spring awareness/ });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'View', exact: true }).click();
  const view = page.getByTestId('plan-view');
  await expect(view.getByRole('cell', { name: 'Reach' }).first()).toBeVisible();
  await expect(view.getByRole('cell', { name: 'CPL' })).toHaveCount(0);
  await expect(view.getByText('Mock AI response')).toBeVisible();

  // Review and approve (owner holds spend approval)
  await row.getByRole('button', { name: 'Submit for review' }).click();
  await expect(row.getByText('In review')).toBeVisible();
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row.getByText('Approved')).toBeVisible();
});
