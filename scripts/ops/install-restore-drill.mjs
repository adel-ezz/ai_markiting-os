#!/usr/bin/env node
/**
 * Clean-install + backup/restore drill (Phase 14, PP-09). Run after `pnpm build`.
 *
 *   SOURCE_SUPERUSER_URL=postgres://postgres:…@127.0.0.1:5440/postgres \
 *   TARGET_SUPERUSER_URL=postgres://postgres:…@127.0.0.1:5441/postgres \
 *   node scripts/ops/install-restore-drill.mjs
 *
 * Both URLs must point at EMPTY, disposable PostgreSQL 16 clusters. The drill:
 *  1. provisions the source exactly like the installers (deploy/sql: owner, migrate, logins);
 *  2. starts the API as the least-privileged login with the production DB role check on;
 *  3. creates data, including MFA (an encrypted secret) and a vault secret;
 *  4. runs retention and key rotation as the maintenance login;
 *  5. backs up with the read-only amos_backup login (pg_dump -Fc);
 *  6. restores into the target cluster (superuser), recreates logins, re-runs migrations;
 *  7. starts the API on the target with the same master key and signs in with a TOTP code,
 *     which proves the encrypted data survived. Exit code 0 only if every step passed.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const api = join(root, 'apps/api');
const sqlDir = join(root, 'deploy/sql');
const { hotp, base32Decode, totpStep } = await import(join(api, 'dist/security/totp.js'));

const SOURCE = process.env.SOURCE_SUPERUSER_URL;
const TARGET = process.env.TARGET_SUPERUSER_URL;
if (!SOURCE || !TARGET)
  throw new Error('SOURCE_SUPERUSER_URL and TARGET_SUPERUSER_URL are required');
const bin = (name) => (process.env.PG_BIN ? join(process.env.PG_BIN, name) : name);
const pw = () => randomBytes(18).toString('base64url');
const KEY = `1:${randomBytes(32).toString('base64')}`;
const work = mkdtempSync(join(tmpdir(), 'amos-drill-'));

const step = (msg) => process.stdout.write(`\n== ${msg}\n`);
const withUser = (url, user, password, db) => {
  const u = new URL(url);
  u.username = user;
  u.password = password;
  if (db) u.pathname = `/${db}`;
  return u.toString();
};
const psql = (url, file, vars = {}) =>
  execFileSync(
    bin('psql'),
    [
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      ...Object.entries(vars).flatMap(([k, v]) => ['-v', `${k}=${v}`]),
      '-d',
      url,
      '-f',
      join(sqlDir, file),
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
const migrate = (url) =>
  execFileSync('node', ['dist/database/migrate.js'], {
    cwd: api,
    env: { ...process.env, DATABASE_MIGRATION_URL: url },
    stdio: 'inherit',
  });
const cli = (script, url) =>
  execFileSync('node', [`dist/cli/${script}.js`], {
    cwd: api,
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: url, AMOS_ENCRYPTION_KEYS: KEY },
    encoding: 'utf8',
  });

async function startApi(url, port) {
  const child = spawn('node', ['dist/main.js'], {
    cwd: api,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      API_PORT: String(port),
      DATABASE_URL: url,
      DB_ROLE_CHECK: 'true',
      ALLOW_SELF_REGISTRATION: 'true',
      AMOS_ENCRYPTION_KEYS: KEY,
      LOG_LEVEL: 'warn',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}/api/v1`;
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error(`API exited with ${child.exitCode}`);
    try {
      if ((await fetch(`${base}/health/ready`)).ok) return { child, base };
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error('API did not become ready');
}

function client(base) {
  let cookie = '';
  let csrf = '';
  return async (method, path, body) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie();
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const json = res.status === 204 ? null : await res.json();
    if (json?.csrfToken) csrf = json.csrfToken;
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
}
const totpNow = (secret) => hotp(base32Decode(secret), totpStep());

const pass = { owner: pw(), api: pw(), maint: pw(), backup: pw() };
const email = `drill-${Date.now()}@example.test`;
const password = `Drill-${pw()}`;
const dump = join(work, 'amos.dump');
let source;
let target;
try {
  step('1. Provision source (deploy/sql/01, migrate as owner, 03)');
  psql(SOURCE, '01-database.sql', { owner_password: pass.owner, backup_password: pass.backup });
  const srcOwner = withUser(SOURCE, 'amos_owner', pass.owner, 'amos');
  migrate(srcOwner);
  psql(srcOwner, '03-logins.sql', { api_password: pass.api, maint_password: pass.maint });

  step('2. Start the API as amos_api (role check on) and create data');
  source = await startApi(withUser(SOURCE, 'amos_api', pass.api, 'amos'), 3071);
  const call = client(source.base);
  await call('POST', '/auth/register', { email, password, displayName: 'Drill' });
  const company = await call('POST', '/companies', {
    name: 'Drill Co',
    slug: `drill-${randomBytes(3).toString('hex')}`,
  });
  await call('POST', `/companies/${company.id}/secrets`, {
    provider: 'openai',
    label: 'Drill key',
    value: 'sk-drill-not-a-real-key',
  });
  const setup = await call('POST', '/auth/mfa/setup');
  await call('POST', '/auth/mfa/enable', { code: totpNow(setup.secret) });
  const enabledStep = totpStep();
  source.child.kill();

  step('3. Maintenance as amos_maint: retention and key rotation');
  const maint = withUser(SOURCE, 'amos_maint', pass.maint, 'amos');
  process.stdout.write(cli('retention', maint));
  process.stdout.write(cli('rotate-keys', maint));

  step('4. Backup with the read-only amos_backup login');
  execFileSync(
    bin('pg_dump'),
    ['-Fc', '-f', dump, '-d', withUser(SOURCE, 'amos_backup', pass.backup, 'amos')],
    {
      stdio: 'inherit',
    },
  );

  step('5. Restore into the target cluster');
  psql(TARGET, '01-database.sql', { owner_password: pass.owner, backup_password: pass.backup });
  psql(TARGET, '02-restore-roles.sql');
  execFileSync(
    bin('pg_restore'),
    [
      '--exit-on-error',
      '-d',
      withUser(
        TARGET,
        new URL(TARGET).username,
        decodeURIComponent(new URL(TARGET).password),
        'amos',
      ),
      dump,
    ],
    {
      stdio: 'inherit',
    },
  );
  const tgtOwner = withUser(TARGET, 'amos_owner', pass.owner, 'amos');
  psql(tgtOwner, '03-logins.sql', { api_password: pass.api, maint_password: pass.maint });
  migrate(tgtOwner);

  step('6. Start the API on the restored database; sign in with MFA (decrypts the TOTP secret)');
  target = await startApi(withUser(TARGET, 'amos_api', pass.api, 'amos'), 3072);
  const call2 = client(target.base);
  // A TOTP code is accepted once (replay protection): wait for the next 30-second step.
  while (totpStep() <= enabledStep) await new Promise((r) => setTimeout(r, 1000));
  const login = await call2('POST', '/auth/login', { email, password });
  if (!login.mfaRequired) throw new Error('expected an MFA challenge');
  await call2('POST', '/auth/mfa/verify', {
    mfaToken: login.mfaToken,
    code: totpNow(setup.secret),
  });
  const companies = await call2('GET', '/companies');
  const secrets = await call2('GET', `/companies/${company.id}/secrets`);
  if (!companies.data.some((c) => c.id === company.id))
    throw new Error('company missing after restore');
  if ((secrets.data ?? secrets).length !== 1) throw new Error('vault secret missing after restore');
  process.stdout.write(cli('rotate-keys', withUser(TARGET, 'amos_maint', pass.maint, 'amos')));

  step('DRILL PASSED: install, least-privilege start, maintenance, backup, restore, decryption');
} finally {
  source?.child.kill();
  target?.child.kill();
  rmSync(work, { recursive: true, force: true });
}
