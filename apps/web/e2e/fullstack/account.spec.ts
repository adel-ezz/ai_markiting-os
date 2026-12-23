import { createHmac } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, PASSWORD, signUpAndSignIn } from './helpers';

/** RFC 6238 code for a base32 secret (test-side copy; the API implementation is unit-tested). */
function totp(secretB32: string, offsetSteps = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of secretB32) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offsetSteps));
  const mac = createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
  const o = (mac[mac.length - 1] ?? 0) & 15;
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

test('account security: MFA enrolment and sign-in, forgot password, invitations', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const email = await signUpAndSignIn(page, 'acct');
  await createCompanyAndOpen(page, 'Account Co');

  // Invitations from the members page.
  await page.getByRole('link', { name: 'Members' }).click();
  await page.locator('#inv-email').fill('new.person@example.test');
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByTestId('invitations')).toContainText('new.person@example.test');
  await expect(page.getByTestId('invitations')).toContainText('Pending');

  // MFA enrolment.
  await page.getByTestId('current-user').click();
  await expect(page.getByRole('heading', { name: 'Account security' })).toBeVisible();
  await page.getByRole('button', { name: 'Set up two-factor authentication' }).click();
  const secret = (await page.getByTestId('mfa-secret').textContent())?.trim() ?? '';
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  await page.getByLabel('Authentication code').fill(totp(secret));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
  await expect(page.getByText('On', { exact: true })).toBeVisible();

  // Sign out, then sign in with password + code.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-factor authentication' })).toBeVisible();
  await page.getByLabel('Authentication code').fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('alert')).toContainText('not valid');
  await page.getByLabel('Authentication code').fill(totp(secret, 1));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByTestId('current-user')).toBeVisible();

  // Forgot password: same answer whether or not the account exists.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Forgot your password?' }).click();
  await page.getByLabel('Email').fill('nobody@example.test');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText('If an account exists')).toBeVisible();
});
