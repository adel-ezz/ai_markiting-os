import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

// Synthetic, labelled history: cheap leads that never sell vs a costlier, profitable funnel.
const HISTORY = [
  'platform,campaign,objective,from,to,currency,spend,impressions,clicks,leads,qualified,booked,attended,won,won_value',
  'meta,Cheap Leads,lead_generation,2026-09-01,2026-09-30,USD,3000,300000,6000,300,15,10,6,1,400',
  'meta,Qualified Funnel,lead_generation,2026-09-01,2026-09-30,USD,3000,120000,2400,60,40,30,24,12,18000',
].join('\n');
const EXPERTISE = [
  'kind,title,body,platforms,objectives,industries,categories',
  'principle,Judge clinics by attended visits,Cheap leads that never book are waste; compare cost per attended visit.,meta,lead_generation,Healthcare,budget',
].join('\n');

test('Founder knowledge: file import as drafts, historical replay, feedback and accuracy', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'kb');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'KB Clinic');
  await nav.getByRole('link', { name: 'Intelligence' }).click();

  // Historical replay of an uploaded CSV.
  await page.getByLabel('Label').fill('September history');
  await page
    .getByLabel('File')
    .last()
    .setInputFiles({
      name: 'history.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(HISTORY),
    });
  await page.getByRole('button', { name: 'Replay through the engine' }).click();
  await expect(page.getByTestId('historical-notice')).toContainText('September history');
  const shift = page.getByTestId('intel-rec').filter({ hasText: 'Qualified Funnel' }).first();
  await expect(shift).toBeVisible();
  await expect(shift.getByTestId('explanation')).toContainText('Expected impact');

  // Feedback: two versions, the latest shown.
  await shift.getByRole('button', { name: 'Give feedback' }).click();
  await shift.getByLabel('Your verdict').selectOption('partly');
  await shift.getByLabel('What should have been recommended').fill('Shift 30% first');
  await shift.getByLabel(/Why/).fill('Right direction, too large a move for one week.');
  await shift.getByRole('button', { name: 'Save' }).click();
  await expect(shift.getByTestId('feedback')).toContainText('version 1');
  await shift.getByRole('button', { name: 'Revise feedback' }).click();
  await shift.getByLabel('Your verdict').selectOption('agree');
  await shift.getByLabel(/Why/).fill('Attended visits justify the full shift.');
  await shift.getByRole('button', { name: 'Save' }).click();
  await expect(shift.getByTestId('feedback')).toContainText('version 2');
  await expect(shift.getByTestId('feedback')).toContainText('Agree');

  await page.getByRole('button', { name: 'Accuracy' }).click();
  await expect(page.getByTestId('accuracy')).toContainText('1 agree · 1 partly · 0 disagree');

  // Expertise from a CSV file arrives disabled.
  await page.getByRole('button', { name: 'Expertise base' }).click();
  await page.getByLabel('File', { exact: true }).setInputFiles({
    name: 'notes.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(EXPERTISE),
  });
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText('1 draft entries imported', { exact: false })).toBeVisible();
  await expect(
    page.getByTestId('intel-expertise').getByRole('listitem').filter({
      hasText: 'Judge clinics by attended visits',
    }),
  ).toContainText('Disabled');
});
