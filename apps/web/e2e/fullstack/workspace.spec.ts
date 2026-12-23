import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

// PNG magic bytes + synthetic payload (not a real image; the API sniffs content only).
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('e2e'),
]);

test('workspace setup journey: onboarding, brand enforcement, products, assets, assistant', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'ws');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Falcon Coffee');

  // Onboarding wizard (also opened automatically for a new company)
  await page.getByRole('link', { name: 'Start setup' }).click();
  await page.getByLabel('Industry').fill('Coffee equipment');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Brand kit' })).toBeVisible();
  await page.getByLabel('Brand voice').fill('Warm and expert');
  const banned = page.getByLabel('Banned terms');
  await banned.fill('cheap');
  await banned.press('Enter');
  await page.getByLabel('Required disclaimer').fill('Terms apply.');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Products & services' })).toBeVisible();
  await page.getByLabel('Name').fill('Falcon Espresso');
  await page.getByLabel('Price').fill('499');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Audiences' })).toBeVisible();
  await page.getByLabel('Name').fill('Home baristas');
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByRole('heading', { name: 'Setup checklist' })).toBeVisible();
  await nav.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('link', { name: 'Start setup' })).toHaveCount(0);

  // Brand enforcement against the saved kit (real API)
  await nav.getByRole('link', { name: 'Brand kit' }).click();
  await page.getByLabel('Brand compliance check').fill('So cheap!');
  await page.getByRole('button', { name: 'Check text' }).click();
  await expect(page.getByTestId('brand-result')).toContainText('Uses banned term “cheap”');
  await expect(page.getByTestId('brand-result')).toContainText('Missing the required disclaimer');

  // Products list shows the onboarding product
  await nav.getByRole('link', { name: 'Products & services' }).click();
  await expect(page.getByRole('cell', { name: 'Falcon Espresso' })).toBeVisible();

  // Secure upload: allowed by content; SVG blocked
  await nav.getByRole('link', { name: 'Assets' }).click();
  await page
    .getByLabel('Drop files here or choose files')
    .setInputFiles({ name: 'hero.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByTestId('asset-grid')).toContainText('hero.png');
  await expect(page.getByTestId('asset-grid')).toContainText('Not virus-scanned');
  await page.getByLabel('Drop files here or choose files').setInputFiles({
    name: 'x.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg onload="alert(1)"/>'),
  });
  await expect(page.getByRole('alert')).toContainText('This file type is not allowed.');

  // Assistant: mock provider clearly labelled
  await nav.getByRole('link', { name: 'AI assistant' }).click();
  await page.getByLabel('Message').fill('Write a tagline for Falcon Espresso');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByTestId('chat')).toContainText('Mock AI response');
  await expect(page.getByTestId('chat').getByText('Mock', { exact: true })).toBeVisible();

  // Arabic + RTL across the workspace
  await page.getByRole('combobox', { name: 'Language' }).selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('navigation', { name: 'تنقل مساحة العمل' })).toContainText(
    'هوية العلامة',
  );
});
