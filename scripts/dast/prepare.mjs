#!/usr/bin/env node
/**
 * DAST preparation (PP-12). Against a locally started API with synthetic data only:
 *  1. registers a scan user and creates a company,
 *  2. downloads the OpenAPI document and pins {companyId} to that company so ZAP exercises real
 *     tenant routes, dropping operations that would end the scan session or delete its tenant,
 *  3. prints GITHUB_ENV lines with the session cookie and CSRF token for ZAP's header replacer.
 * Usage: node scripts/dast/prepare.mjs <apiBase> <outFile>
 */
import { writeFileSync } from 'node:fs';

const [base = 'http://127.0.0.1:3000', out = 'openapi-dast.json'] = process.argv.slice(2);
const email = `dast-${Date.now().toString(36)}@example.test`;
const password = `Dast-${Math.random().toString(36).slice(2)}-Pass1!`;

const reg = await fetch(`${base}/api/v1/auth/register`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password, displayName: 'DAST scanner' }),
});
if (reg.status !== 201) throw new Error(`register failed: ${reg.status}`);
const cookie = (reg.headers.getSetCookie?.() ?? [])
  .map((c) => c.split(';')[0])
  .find((c) => c.startsWith('amos_session='));
const { csrfToken } = await reg.json();
if (!cookie || !csrfToken) throw new Error('no session');

const co = await fetch(`${base}/api/v1/companies`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrfToken },
  body: JSON.stringify({ name: 'DAST Synthetic Co', slug: `dast-${Date.now().toString(36)}` }),
});
if (co.status !== 201) throw new Error(`company failed: ${co.status}`);
const { id: companyId } = await co.json();

const doc = await (await fetch(`${base}/api/docs-json`)).json();
const DROP = [
  /^\/api\/v1\/auth\/(?!login$|register$|password-reset\/request$|session$)/, // session-ending
  /^\/api\/v1\/oauth\/grants/, // not session-ending but user-level; covered by e2e
];
const paths = {};
for (const [path, ops] of Object.entries(doc.paths ?? {})) {
  if (DROP.some((re) => re.test(path))) continue;
  const pinned = path.replaceAll('{companyId}', companyId);
  const kept = { ...ops };
  if (path === '/api/v1/companies/{companyId}') delete kept.delete; // keep the tenant alive
  for (const op of Object.values(kept)) {
    if (op && typeof op === 'object' && Array.isArray(op.parameters))
      op.parameters = op.parameters.filter((p) => p.name !== 'companyId');
  }
  paths[pinned] = kept;
}
doc.paths = paths;
doc.servers = [{ url: base }];
writeFileSync(out, JSON.stringify(doc));
process.stdout.write(`ZAP_COOKIE=${cookie}\nZAP_CSRF=${csrfToken}\nDAST_COMPANY_ID=${companyId}\n`);
process.stderr.write(`Prepared ${Object.keys(paths).length} paths for company ${companyId}\n`);
