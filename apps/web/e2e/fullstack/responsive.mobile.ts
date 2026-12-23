import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, signUpAndSignIn } from './helpers';

test('workspace is usable on a phone (navigation wraps, no horizontal overflow)', async ({
  page,
}) => {
  await signUpAndSignIn(page, 'mobile');
  await createCompanyAndOpen(page, 'Mobile Co');
  await page
    .getByRole('navigation', { name: 'Workspace navigation' })
    .getByRole('link', { name: 'Brand kit', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Brand kit' })).toBeVisible();
  const overflow = Number(
    await page.evaluate('document.documentElement.scrollWidth - window.innerWidth'),
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
