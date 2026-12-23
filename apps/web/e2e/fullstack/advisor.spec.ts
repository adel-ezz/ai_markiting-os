import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('founder expertise feeds the AI advisor; readiness is reported honestly', async ({ page }) => {
  await signUpAndSignIn(page, 'advisor');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Advisor Co');

  // Record one piece of media-buying expertise.
  await nav.getByRole('link', { name: 'Expertise notes' }).click();
  await page.getByRole('button', { name: 'Add expertise note' }).click();
  await page.getByLabel('Name').fill('Fatigue on prospecting');
  await page.getByLabel('Situation').fill('CTR drops while frequency rises above 3.');
  await page.getByLabel('What you do').fill('Rotate two new hooks before cutting budget.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /Fatigue on prospecting/ })).toBeVisible();

  // Ask the advisor: the answer is labelled mock and lists what it was grounded on.
  await nav.getByRole('link', { name: 'AI advisor' }).click();
  await page.getByLabel('Type of advice').selectOption('ads');
  await page.getByLabel('Your question').fill('Our prospecting ads are fatiguing. What now?');
  await page.getByRole('button', { name: 'Ask' }).click();
  await expect(page.getByTestId('advisor-answer')).toBeVisible();
  await expect(page.getByText(/Produced by the mock AI provider/)).toBeVisible();
  await expect(page.getByTestId('advisor-grounding')).toContainText('Fatigue on prospecting');
  await expect(page.getByText(/nothing is changed or spent/)).toBeVisible();

  // AI readiness: mock text provider is not ready; local knowledge search is.
  await nav.getByRole('link', { name: 'AI settings' }).click();
  const table = page.getByTestId('ai-readiness');
  await expect(table.getByRole('row', { name: /Text/ })).toContainText('Not ready');
  await expect(table.getByRole('row', { name: /Text/ })).toContainText('mock provider selected');
  await expect(table.getByRole('row', { name: /Knowledge search/ })).toContainText(
    'Ready for real calls',
  );
});
