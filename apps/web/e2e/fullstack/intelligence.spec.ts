import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('Intelligence: expertise base with history, explainable report, decision journal', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'intel');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Intel Co');

  // Mock ad data and mock CRM leads give the analysis something to compare (synthetic).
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
  await nav.getByRole('link', { name: 'Leads', exact: true }).click();
  await page.getByRole('button', { name: 'Sync mock CRM' }).click();
  await expect(page.getByText(/CRM sync finished/)).toBeVisible();

  await nav.getByRole('link', { name: 'Intelligence' }).click();
  await expect(page.getByText('No report yet.', { exact: false })).toBeVisible();
  await page.getByLabel('Gross margin (%)').fill('40');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Run analysis' }).click();
  await expect(page.getByRole('combobox', { name: 'Report' })).toBeVisible();
  await expect(page.getByRole('note').first()).toContainText('synthetic data');
  const first = page.getByTestId('intel-rec').first();
  await expect(first.getByText(/Compared on:/)).toBeVisible();
  await first.getByText('Why this recommendation').click();
  await expect(first.getByRole('columnheader', { name: 'Source' })).toBeVisible();
  await expect(page.getByTestId('intel-economics')).toContainText('ROAS (CRM revenue)');
  const recTitle = (await first.getByRole('heading', { level: 4 }).innerText()).replace(
    /\s*Mock$/,
    '',
  );
  await first.getByRole('button', { name: 'Record decision' }).click();
  await expect(
    page.getByText('Pre-filled from the recommendation.', { exact: false }),
  ).toBeVisible();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(recTitle);
  await page.getByLabel('Rationale').fill('Follow the recommendation; review in a week.');
  await page.getByRole('button', { name: 'Record decision' }).click();
  await expect(page.getByText('Decision recorded.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Recommendations' }).click();

  // Expertise base: starter entries, add, edit (new version), history.
  await page.getByRole('button', { name: 'Expertise base' }).click();
  const list = page.getByTestId('intel-expertise');
  await expect(list.getByRole('listitem').filter({ hasText: 'Starter' })).toHaveCount(4);
  await page.getByRole('button', { name: 'Add expertise' }).click();
  await page.getByLabel('Type').selectOption('benchmark');
  await page.getByLabel('Title', { exact: true }).fill('Clinic cost per lead');
  await page.getByLabel('Text').fill('Clinic leads under 10 are good; above 30 they are poor.');
  await page.getByLabel('Good at').fill('10');
  await page.getByLabel('Poor at').fill('30');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Expertise saved.')).toBeVisible();
  const entry = list.getByRole('listitem').filter({ hasText: 'Clinic cost per lead' }).first();
  await expect(entry).toContainText('CPL: good at 10, poor at 30');
  await entry.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Clinic cost per lead (2026)');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Expertise saved.')).toBeVisible();
  const edited = list
    .getByRole('listitem')
    .filter({ hasText: 'Clinic cost per lead (2026)' })
    .first();
  await expect(edited).toContainText('Version 2');
  await edited.getByRole('button', { name: 'Show history' }).click();
  await expect(
    edited.getByRole('list', { name: 'Revision history' }).getByRole('listitem'),
  ).toHaveCount(2);

  // Decision journal: record, then set the outcome by hand.
  await page.getByRole('button', { name: 'Decision journal' }).click();
  await expect(page.getByTestId('intel-decisions').getByRole('row')).toHaveCount(2);
  await page.getByLabel('Title', { exact: true }).fill('Pause the weakest ad set');
  await page.getByLabel('Category').selectOption('audience');
  await page.getByLabel('Action', { exact: true }).fill('pause_ad_set');
  await page.getByLabel('Rationale').fill('Its leads never qualified in the CRM.');
  await page.getByRole('button', { name: 'Record decision' }).click();
  await expect(page.getByText('Decision recorded.', { exact: false })).toBeVisible();
  const row = page.getByTestId('intel-decisions').getByRole('row', { name: /Pause the weakest/ });
  await expect(row).toContainText('Pending');
  await row.getByText('Set outcome').click();
  await row.getByLabel('Outcome').selectOption('success');
  await row.getByLabel('Note').fill('Qualified-lead cost fell by a third.');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Outcome saved.')).toBeVisible();
  await expect(row).toContainText('Set by a person');
});
