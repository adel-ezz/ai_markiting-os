import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('CRM journey: add lead, import CSV, mock sync, lead quality funnel, erase contact', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'crm');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Pipeline Co');

  // Synced ad data gives the mock CRM campaigns to attribute leads to.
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
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill('ada@engines.example.com');
  await page.getByRole('button', { name: 'Add lead' }).click();
  await expect(page.getByText('Lead added.')).toBeVisible();
  const ada = page.getByRole('row', { name: /Ada Lovelace/ });
  await expect(ada.getByText('Business email +20')).toBeVisible();

  await page.getByLabel(/Excel file/).setInputFiles({
    name: 'leads.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'external_id,name,email,status\nx1,Grace,grace@navy.example.com,won\nx2,Bad,not-an-email,new\n',
    ),
  });
  await expect(page.getByText('Import finished: 1 created, 0 updated, 1 rejected.')).toBeVisible();
  await page.getByText('1 rows were rejected').click();
  await expect(page.getByText('Line 3:')).toBeVisible();

  await page.getByRole('button', { name: 'Sync mock CRM' }).click();
  await expect(page.getByText(/CRM sync finished: \d+ new/)).toBeVisible();

  await ada
    .getByLabel('Status for Ada Lovelace · ada@engines.example.com')
    .selectOption('qualified');
  await expect(page.getByText('Lead updated.')).toBeVisible();

  page.once('dialog', (d) => {
    void d.accept();
  });
  await ada.getByRole('button', { name: 'Erase contact' }).click();
  await expect(page.getByText('Ada Lovelace')).toHaveCount(0);

  await nav.getByRole('link', { name: 'Lead quality' }).click();
  await expect(page.getByTestId('crm-synthetic-note')).toBeVisible();
  await expect(page.getByTestId('crm-kpis')).toContainText('Lead quality rate');
  await expect(page.getByRole('list', { name: 'Funnel' })).toBeVisible();
});

test('CRM connections: appointment flags, signed webhook setup and connector form', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'crmconn');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Clinic Co');

  await nav.getByRole('link', { name: 'Leads', exact: true }).click();
  await page.getByLabel('Name').fill('Nadia Clinic');
  await page.getByLabel('Email').fill('nadia@clinic.example.com');
  await page.getByRole('button', { name: 'Add lead' }).click();
  await expect(page.getByText('Lead added.')).toBeVisible();
  const row = page.getByRole('row', { name: /Nadia Clinic/ });
  await row.getByLabel('Booked: Nadia Clinic · nadia@clinic.example.com').click();
  await expect(row.getByLabel('Booked: Nadia Clinic · nadia@clinic.example.com')).toBeChecked();
  await row.getByLabel('Attended: Nadia Clinic · nadia@clinic.example.com').click();
  await expect(row.getByLabel('Attended: Nadia Clinic · nadia@clinic.example.com')).toBeChecked();

  await nav.getByRole('link', { name: 'Lead quality' }).click();
  await expect(page.getByTestId('crm-kpis')).toContainText('Show-up rate');
  await expect(page.getByTestId('crm-kpis')).toContainText('100%');

  await nav.getByRole('link', { name: 'CRM connections' }).click();
  await expect(page.getByText('No CRM connected yet.')).toBeVisible();
  await expect(page.getByText(/tested against simulated APIs only/)).toBeVisible();
  // Provider-specific credential fields; nothing is submitted to a real CRM here.
  await page.getByLabel('CRM', { exact: true }).selectOption('zoho');
  await expect(page.getByLabel('Refresh token')).toBeVisible();
  await expect(page.getByLabel('Data center')).toBeVisible();
  await page.getByLabel('CRM', { exact: true }).selectOption('salesforce');
  await expect(page.getByLabel('My Domain URL')).toBeVisible();

  const hooks = page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Create webhook' }) });
  await hooks.getByLabel('Name').fill('Booking form');
  await hooks.getByRole('button', { name: 'Create webhook' }).click();
  await expect(page.getByText('Webhook created. Copy the secret now')).toBeVisible();
  await expect(page.getByText(/\/api\/v1\/hooks\/leads\//)).toBeVisible();
  await expect(
    page.getByText(/Booking form · Generic · Active · 0 received, 0 rejected/),
  ).toBeVisible();
});
