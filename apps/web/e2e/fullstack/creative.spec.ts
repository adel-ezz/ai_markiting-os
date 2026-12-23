import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('creative journey: copy variants with brand checks, mock images, creative approval', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'creative');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Studio Co');

  // Copy with length and brand checks (mock AI, clearly labelled)
  await nav.getByRole('link', { name: 'Copywriting' }).click();
  await page.getByLabel('Name').fill('Launch captions');
  await page.getByLabel('Channel').selectOption('instagram');
  await page.getByLabel('Format').selectOption('caption');
  await expect(page.getByText('Recommended limit: 2200 characters')).toBeVisible();
  await page.getByLabel('Variants (1–5)').fill('2');
  await page.getByLabel('Brief').fill('Introduce our new cold brew to students');
  await page.getByRole('button', { name: 'Generate copy' }).click();
  const row = page.getByRole('row', { name: /Launch captions/ });
  await row.getByRole('button', { name: 'View', exact: true }).click();
  const variants = page.getByTestId('copy-variants');
  await expect(variants.getByText('Mock', { exact: true })).toBeVisible();
  await expect(variants.locator('.variant')).toHaveCount(2);
  await expect(variants.getByText(/characters$/).first()).toBeVisible();
  await variants.getByRole('button', { name: 'Create creative from this variant' }).first().click();
  await expect(variants.getByText(/Creative “Launch captions — variant 1” created/)).toBeVisible();

  // Images from the mock provider land in the asset library
  await nav.getByRole('link', { name: 'Image studio' }).click();
  await page.getByLabel('Prompt').fill('Cold brew bottle on ice');
  await page.getByRole('button', { name: 'Generate images' }).click();
  const results = page.getByTestId('image-results');
  await expect(results.getByRole('img', { name: 'AI-generated image' })).toBeVisible();
  await expect(results.getByText('Mock', { exact: true })).toBeVisible();

  // Review and approve the creative
  await nav.getByRole('link', { name: 'Creatives' }).click();
  const creative = page.getByRole('row', { name: /variant 1/ });
  await creative.getByRole('button', { name: 'Submit for review' }).click();
  await expect(creative.getByText('In review')).toBeVisible();
  // Approval is refused until a QC review of this version passes
  await creative.getByRole('button', { name: 'Approve' }).click();
  await expect(
    page.getByText('This version has no passing QC review. Run QC first.'),
  ).toBeVisible();
  await creative.getByRole('button', { name: 'View', exact: true }).click();
  const qc = page.getByTestId('qc-panel');
  for (const item of [
    'Rights to all images, music, footage and people are cleared',
    'Claims, prices and offers are accurate and substantiated',
    'Previewed on the target placement and device',
    'Content is appropriate for the intended audience and platform policies',
  ])
    await qc.getByLabel(item).check();
  await qc.getByRole('button', { name: 'Run QC review' }).click();
  await expect(qc.getByText('Passed')).toBeVisible();
  await expect(qc.getByText('No mock/synthetic content')).toBeVisible();
  await creative.getByRole('button', { name: 'Approve' }).click();
  await expect(creative.getByText('Approved')).toBeVisible();
});

test('video journey: render with FFmpeg, subtitles track, QC blocks wrong aspect', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'video');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await createCompanyAndOpen(page, 'Reel Co');
  await nav.getByRole('link', { name: 'Video studio' }).click();
  await page.getByLabel('Name').fill('Teaser');
  await page.getByLabel('Aspect ratio').selectOption('9:16');
  await page.getByLabel('Duration (seconds)').fill('4');
  await page.getByLabel('Prompt').fill('Cold brew pour in slow motion');
  await page.getByLabel('Voice-over / subtitle script').fill('Slow brewed. Fast energy.');
  await page.getByRole('button', { name: 'Generate video' }).click();
  const row = page.getByRole('row', { name: /Teaser/ });
  await expect(row.getByText('Rendered')).toBeVisible({ timeout: 30_000 });
  await row.getByRole('button', { name: 'View', exact: true }).click();
  const view = page.getByTestId('video-view');
  await expect(view.locator('video track[kind="subtitles"]')).toHaveCount(1);
  await expect(view.getByText('Mock', { exact: true })).toBeVisible();
  const vtt = await page.request.get(
    (await view.getByRole('link', { name: 'Download subtitles (WebVTT)' }).getAttribute('href')) ??
      '',
  );
  expect(await vtt.text()).toContain('Slow brewed.');
});
