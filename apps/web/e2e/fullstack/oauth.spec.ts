import { createHash, randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createCompanyAndOpen, currentCompanyId, signUpAndSignIn } from './helpers';

/**
 * PP-13 journey: an external MCP client registers, the member approves it on the consent screen,
 * the client calls the MCP endpoint with its bearer token, and the member revokes it.
 */
test('MCP OAuth: consent, bearer access and revocation from Connected apps', async ({ page }) => {
  test.setTimeout(90_000);
  await signUpAndSignIn(page, 'oauth-owner');
  await createCompanyAndOpen(page, 'OAuth Co');
  const companyId = currentCompanyId(page);
  const redirect = 'http://127.0.0.1:33419/cb';

  const reg = await page.request.post('/api/v1/oauth/register', {
    data: { client_name: 'E2E Desktop Client', redirect_uris: [redirect] },
  });
  expect(reg.status()).toBe(201);
  const clientId = ((await reg.json()) as { client_id: string }).client_id;
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const resource = `http://127.0.0.1:4173/api/v1/companies/${companyId}/mcp`;

  // The client's loopback listener: capture the redirect instead of a real local server.
  await page.route(`${redirect}**`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<p>client received code</p>' }),
  );
  const qs = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'mcp:tools:read',
    state: 's1',
    resource,
  });
  await page.goto(`/api/v1/oauth/authorize?${qs.toString()}`);
  const consent = page.getByTestId('oauth-consent');
  await expect(consent).toContainText('E2E Desktop Client wants to use AI tools for OAuth Co');
  await expect(consent).toContainText('mcp:tools:read');
  await page.getByRole('button', { name: 'Allow' }).click();
  await page.waitForURL(`${redirect}?**`);
  const back = new URL(page.url());
  expect(back.searchParams.get('state')).toBe('s1');

  const tokenRes = await page.request.post('/api/v1/oauth/token', {
    form: {
      grant_type: 'authorization_code',
      client_id: clientId,
      code: back.searchParams.get('code') ?? '',
      code_verifier: verifier,
      redirect_uri: redirect,
    },
  });
  expect(tokenRes.status()).toBe(200);
  const { access_token: access } = (await tokenRes.json()) as { access_token: string };
  const call = () =>
    page.request.post(`/api/v1/companies/${companyId}/mcp`, {
      headers: {
        authorization: `Bearer ${access}`,
        accept: 'application/json, text/event-stream',
      },
      data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
  expect((await call()).status()).toBe(200);

  await page.goto('/#/account');
  const row = page.getByRole('row', { name: /E2E Desktop Client/ });
  await expect(row).toContainText('OAuth Co');
  page.once('dialog', (d) => void d.accept());
  await row.getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('No connected apps.')).toBeVisible();
  expect((await call()).status()).toBe(401);
});
