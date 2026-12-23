import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('optimisation journey: playbook rule, explainable recommendation, feedback, experiment', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'optimize');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Optimise Co');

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

  // The founder adds a rule with their reasoning.
  await nav.getByRole('link', { name: 'Playbook' }).click();
  await expect(page.getByText('Spend without leads')).toBeVisible(); // starter rules seeded
  await page.getByRole('button', { name: 'Add rule' }).click();
  await page.getByLabel('Name').fill('Review every active campaign');
  await page.getByLabel('KPI').selectOption('impressions');
  await page.getByLabel('Threshold').fill('0');
  await page.getByLabel('Minimum spend').fill('0');
  await page
    .getByLabel('Reasoning')
    .fill('Weekly hygiene: every campaign with delivery gets a human look.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Rule saved.')).toBeVisible();

  await nav.getByRole('link', { name: 'Recommendations' }).click();
  await expect(page.getByTestId('autonomy-explainer')).toContainText(
    'Nothing is applied automatically',
  );
  await page.getByRole('button', { name: 'Run analysis now' }).click();
  await expect(page.getByText(/Analysis finished: \d+ new/)).toBeVisible();
  const card = page.locator('li.card', { hasText: 'Review every active campaign' }).first();
  await expect(card.getByTestId('evidence')).toContainText('Impressions was');
  await expect(card.getByText('Weekly hygiene')).toBeVisible();
  await card.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText('Recommendation accepted.')).toBeVisible();

  await page.getByLabel('Show').selectOption('accepted');
  const accepted = page.locator('li.card', { hasText: 'Review every active campaign' }).first();
  await accepted.getByRole('button', { name: 'Yes' }).click();
  await expect(page.getByText('Thanks — your feedback tunes the playbook.')).toBeVisible();
  await expect(
    page
      .getByRole('row', { name: /Review every active campaign/ })
      .getByRole('cell')
      .nth(4), // after fired/accepted/applied/dismissed
  ).toHaveText('1 / 0');

  await nav.getByRole('link', { name: 'Experiments' }).click();
  await page.getByLabel('Name').fill('Awareness vs traffic CTR');
  await page
    .getByLabel('Hypothesis')
    .fill('The traffic campaign earns a higher CTR than awareness.');
  const options = page.getByRole('group', { name: /Variants/ }).getByRole('checkbox');
  await options.nth(0).check();
  await options.nth(1).check();
  await page.getByRole('button', { name: 'Create experiment' }).click();
  await expect(page.getByText('Experiment created.')).toBeVisible();
  await expect(page.getByTestId('experiment-results')).toContainText('Control');
});
