import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  InvitationPreview,
  MfaChallengeResponse,
  MfaEnabledResponse,
  MfaSetupResponse,
  SessionResponse,
} from '@amos/shared';
import { EmailAdapter, MockEmailAdapter } from '../src/email/email-adapter.js';
import { base32Decode, hotp, totpStep } from '../src/security/totp.js';
import {
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  PASSWORD,
  registerUser,
  type TestUser,
} from './helpers.js';

// This file runs with the production account policy (own worker, own env).
process.env['AUTH_REQUIRE_EMAIL_VERIFICATION'] = 'true';
process.env['AUTH_ENFORCE_MFA_PRIVILEGED'] = 'true';

const NEW_PASSWORD = 'Another-Strong-Passphrase-7';
const tokenFrom = (text: string) => /token=([^\s&]+)/.exec(text)?.[1] ?? '';

describe('Phase 13: account security (PP-01…PP-05, PP-08)', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let mail: MockEmailAdapter;
  const post = (u: TestUser, path: string, body: object = {}) =>
    u.agent.post(path).set('x-csrf-token', u.csrf).send(body);
  const lastLink = (to: string) => tokenFrom(mail.lastTo(to)?.text ?? '');
  const verify = async (u: TestUser) =>
    request(server)
      .post('/api/v1/auth/email/verify')
      .send({ token: lastLink(u.email) })
      .expect(204);
  /** Enables MFA and returns the secret plus recovery codes. */
  const enableMfa = async (u: TestUser) => {
    const setup = (await post(u, '/api/v1/auth/mfa/setup').expect(201)).body as MfaSetupResponse;
    const code = hotp(base32Decode(setup.secret), totpStep());
    const { recoveryCodes } = (await post(u, '/api/v1/auth/mfa/enable', { code }).expect(201))
      .body as MfaEnabledResponse;
    return { secret: setup.secret, recoveryCodes };
  };
  const mfaLogin = async (email: string, secret: string, stepOffset = 1) => {
    const agent = request.agent(server);
    const challenge = (
      await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD }).expect(200)
    ).body as MfaChallengeResponse;
    expect(challenge.mfaRequired).toBe(true);
    const res = await agent.post('/api/v1/auth/mfa/verify').send({
      mfaToken: challenge.mfaToken,
      code: hotp(base32Decode(secret), totpStep() + stepOffset),
    });
    return { agent, res, challenge };
  };

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    mail = app.get<EmailAdapter, MockEmailAdapter>(EmailAdapter);
    expect(mail.mock).toBe(true);
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('PP-03: blocks company data until the email is verified; links are single-use', async () => {
    const u = await registerUser(server, 'acct-verify');
    expect(mail.lastTo(u.email)?.kind).toBe('email_verify');
    const s = (await u.agent.get('/api/v1/auth/session').expect(200)).body as SessionResponse;
    expect(s.user.emailVerified).toBe(false);
    const res = await post(u, '/api/v1/companies', {
      name: 'Unverified Co',
      slug: `x-${Date.now().toString(36)}`,
    });
    expect(errorCode(res)).toBe('EMAIL_NOT_VERIFIED');
    const token = lastLink(u.email);
    await request(server).post('/api/v1/auth/email/verify').send({ token }).expect(204);
    expect(errorCode(await request(server).post('/api/v1/auth/email/verify').send({ token }))).toBe(
      'TOKEN_INVALID',
    );
    await createCompany(u, 'Verified Co');
  });

  it('PP-01: owners need MFA; TOTP login is replay-protected; recovery codes work once', async () => {
    const owner = await registerUser(server, 'acct-mfa');
    await verify(owner);
    const co = await createCompany(owner, 'MFA Co');
    expect(errorCode(await owner.agent.get(`/api/v1/companies/${co.id}`))).toBe('MFA_REQUIRED');
    const { secret, recoveryCodes } = await enableMfa(owner);
    expect(recoveryCodes).toHaveLength(10);
    const stored = await pool.query<{ code_hash: string }>(
      'SELECT code_hash FROM mfa_recovery_codes WHERE user_id = $1',
      [owner.id],
    );
    expect(stored.rows.map((r) => r.code_hash)).not.toContain(recoveryCodes[0]);
    const secretCol = await pool.query<{ c: Buffer }>(
      'SELECT mfa_ciphertext AS c FROM users WHERE id = $1',
      [owner.id],
    );
    expect(secretCol.rows[0]?.c.toString('utf8')).not.toContain(secret);

    // Password alone no longer yields a session.
    const ok = await mfaLogin(owner.email, secret);
    expect(ok.res.status).toBe(200);
    await ok.agent.get(`/api/v1/companies/${co.id}`).expect(200);
    // Same code again (replay) is rejected.
    const replay = await mfaLogin(owner.email, secret);
    expect(errorCode(replay.res)).toBe('MFA_INVALID');
    // Recovery code: works once, then never again.
    const agent = request.agent(server);
    const ch = (
      await agent.post('/api/v1/auth/login').send({ email: owner.email, password: PASSWORD })
    ).body as MfaChallengeResponse;
    await agent
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: ch.mfaToken, recoveryCode: recoveryCodes[0]?.toLowerCase() })
      .expect(200);
    const ch2 = (
      await request(server)
        .post('/api/v1/auth/login')
        .send({ email: owner.email, password: PASSWORD })
    ).body as MfaChallengeResponse;
    expect(
      errorCode(
        await request(server)
          .post('/api/v1/auth/mfa/verify')
          .send({ mfaToken: ch2.mfaToken, recoveryCode: recoveryCodes[0] }),
      ),
    ).toBe('MFA_INVALID');
    // A used challenge token cannot be reused.
    expect(
      errorCode(
        await request(server)
          .post('/api/v1/auth/mfa/verify')
          .send({ mfaToken: ch.mfaToken, recoveryCode: recoveryCodes[1] }),
      ),
    ).toBe('MFA_INVALID');
  });

  it('PP-01: a company can require MFA for every member', async () => {
    const owner = await registerUser(server, 'acct-req-owner');
    await verify(owner);
    const co = await createCompany(owner, 'Strict Co');
    const viewer = await registerUser(server, 'acct-req-viewer');
    await verify(viewer);
    // Owner cannot require MFA before using it.
    const { secret } = await enableMfa(owner);
    const o = await mfaLogin(owner.email, secret);
    const ownerCsrf = (o.res.body as SessionResponse).csrfToken;
    await o.agent
      .post(`/api/v1/companies/${co.id}/members`)
      .set('x-csrf-token', ownerCsrf)
      .send({ email: viewer.email, role: 'viewer' })
      .expect(201);
    await viewer.agent.get(`/api/v1/companies/${co.id}`).expect(200);
    await o.agent
      .put(`/api/v1/companies/${co.id}/security`)
      .set('x-csrf-token', ownerCsrf)
      .send({ requireMfa: true })
      .expect(200);
    expect(errorCode(await viewer.agent.get(`/api/v1/companies/${co.id}`))).toBe('MFA_REQUIRED');
    // A member without MFA cannot set the policy either.
    const other = await registerUser(server, 'acct-req-nomfa');
    await verify(other);
    const co2 = await createCompany(other, 'Lax Co');
    expect(
      errorCode(
        await other.agent
          .put(`/api/v1/companies/${co2.id}/security`)
          .set('x-csrf-token', other.csrf)
          .send({ requireMfa: true }),
      ),
    ).toBe('MFA_REQUIRED');
  });

  it('PP-02: password reset is enumeration-safe, single-use, expiring and revokes sessions', async () => {
    const u = await registerUser(server, 'acct-reset');
    const before = mail.sent.length;
    await request(server)
      .post('/api/v1/auth/password-reset/request')
      .send({ email: 'nobody-here@example.test' })
      .expect(204);
    await request(server)
      .post('/api/v1/auth/password-reset/request')
      .send({ email: u.email })
      .expect(204);
    await new Promise((r) => setTimeout(r, 50));
    expect(mail.sent.length).toBe(before + 1);
    const token = lastLink(u.email);
    expect(mail.lastTo(u.email)?.kind).toBe('password_reset');
    // Weak password rejected without consuming the token.
    expect(
      errorCode(
        await request(server)
          .post('/api/v1/auth/password-reset')
          .send({ token, password: 'short' }),
      ),
    ).toBe('VALIDATION_FAILED');
    await request(server)
      .post('/api/v1/auth/password-reset')
      .send({ token, password: NEW_PASSWORD })
      .expect(204);
    await u.agent.get('/api/v1/auth/session').expect(401); // sessions revoked
    expect(
      errorCode(
        await request(server)
          .post('/api/v1/auth/password-reset')
          .send({ token, password: NEW_PASSWORD }),
      ),
    ).toBe('TOKEN_INVALID');
    await request(server)
      .post('/api/v1/auth/login')
      .send({ email: u.email, password: PASSWORD })
      .expect(401);
    await request(server)
      .post('/api/v1/auth/login')
      .send({ email: u.email, password: NEW_PASSWORD })
      .expect(200);
    // Expired tokens are refused.
    await request(server).post('/api/v1/auth/password-reset/request').send({ email: u.email });
    await new Promise((r) => setTimeout(r, 50));
    const t2 = lastLink(u.email);
    await pool.query(
      "UPDATE user_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1 AND used_at IS NULL",
      [u.id],
    );
    expect(
      errorCode(
        await request(server)
          .post('/api/v1/auth/password-reset')
          .send({ token: t2, password: PASSWORD }),
      ),
    ).toBe('TOKEN_INVALID');
    const tokens = await pool.query<{ token_hash: string }>(
      'SELECT token_hash FROM user_tokens WHERE user_id = $1',
      [u.id],
    );
    expect(tokens.rows.some((r) => r.token_hash === t2)).toBe(false); // stored hashed
  });

  it('PP-08: lockout is progressive and a password reset clears it', async () => {
    const u = await registerUser(server, 'acct-lock');
    const fail = () =>
      request(server)
        .post('/api/v1/auth/login')
        .send({ email: u.email, password: 'Wrong-Password-1' });
    for (let i = 0; i < 3; i++) await fail();
    const first = await pool.query<{ s: number }>(
      'SELECT extract(epoch FROM locked_until - now()) AS s FROM users WHERE id = $1',
      [u.id],
    );
    expect(Number(first.rows[0]?.s)).toBeLessThanOrEqual(61);
    await pool.query("UPDATE users SET locked_until = now() - interval '1 second' WHERE id = $1", [
      u.id,
    ]);
    await fail();
    const second = await pool.query<{ s: number }>(
      'SELECT extract(epoch FROM locked_until - now()) AS s FROM users WHERE id = $1',
      [u.id],
    );
    expect(Number(second.rows[0]?.s)).toBeGreaterThan(61);
    expect(Number(second.rows[0]?.s)).toBeLessThanOrEqual(121);
    await request(server).post('/api/v1/auth/password-reset/request').send({ email: u.email });
    await new Promise((r) => setTimeout(r, 50));
    await request(server)
      .post('/api/v1/auth/password-reset')
      .send({ token: lastLink(u.email), password: NEW_PASSWORD })
      .expect(204);
    await request(server)
      .post('/api/v1/auth/login')
      .send({ email: u.email, password: NEW_PASSWORD })
      .expect(200);
  });

  it('PP-05: invitations are single-use, expiring, role-capped and bound to the invited email', async () => {
    const owner = await registerUser(server, 'acct-inv-owner');
    await verify(owner);
    const co = await createCompany(owner, 'Invite Co');
    const { secret } = await enableMfa(owner);
    const o = await mfaLogin(owner.email, secret);
    const oc = (o.res.body as SessionResponse).csrfToken;
    const invite = (email: string, role: string) =>
      o.agent
        .post(`/api/v1/companies/${co.id}/invitations`)
        .set('x-csrf-token', oc)
        .send({ email, role });

    const invitee = await registerUser(server, 'acct-invitee');
    await verify(invitee);
    await invite(invitee.email, 'marketer').expect(201);
    const token = lastLink(invitee.email);
    expect(mail.lastTo(invitee.email)?.text).toContain('Invite Co');
    const preview = (
      await request(server).post('/api/v1/invitations/preview').send({ token }).expect(200)
    ).body as InvitationPreview;
    expect(preview).toMatchObject({ companyName: 'Invite Co', role: 'marketer' });

    // Someone else holding the link cannot use it.
    const stranger = await registerUser(server, 'acct-stranger');
    await verify(stranger);
    expect(errorCode(await post(stranger, '/api/v1/invitations/accept', { token }))).toBe(
      'FORBIDDEN',
    );
    const accepted = (await post(invitee, '/api/v1/invitations/accept', { token }).expect(200))
      .body as { companyId: string };
    expect(accepted.companyId).toBe(co.id);
    await invitee.agent.get(`/api/v1/companies/${co.id}`).expect(200);
    expect(errorCode(await post(invitee, '/api/v1/invitations/accept', { token }))).toBe(
      'TOKEN_INVALID',
    );

    // Role cap: the marketer cannot invite anyone (no members:manage) — and nobody above own rank.
    expect(
      errorCode(
        await post(invitee, `/api/v1/companies/${co.id}/invitations`, {
          email: 'x@example.test',
          role: 'viewer',
        }),
      ),
    ).toBe('FORBIDDEN');

    // Expiry and revocation.
    const late = await registerUser(server, 'acct-late');
    await verify(late);
    await invite(late.email, 'viewer').expect(201);
    const lateToken = lastLink(late.email);
    await pool.query(
      "UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE company_id = $1 AND email = $2",
      [co.id, late.email],
    );
    expect(errorCode(await post(late, '/api/v1/invitations/accept', { token: lateToken }))).toBe(
      'TOKEN_INVALID',
    );
    const list = (await o.agent.get(`/api/v1/companies/${co.id}/invitations`).expect(200)).body as {
      data: { email: string; status: string }[];
    };
    expect(list.data.find((i) => i.email === late.email)?.status).toBe('expired');
    expect(list.data.find((i) => i.email === invitee.email)?.status).toBe('accepted');
    // Other tenants cannot see the invitations.
    expect(errorCode(await stranger.agent.get(`/api/v1/companies/${co.id}/invitations`))).toBe(
      'TENANT_ACCESS_DENIED',
    );
    // Invitation tokens are stored only as hashes.
    const rows = await pool.query<{ token_hash: string }>(
      'SELECT token_hash FROM invitations WHERE company_id = $1',
      [co.id],
    );
    expect(rows.rows.some((r) => r.token_hash === token)).toBe(false);
  });

  it('PP-03: changing the sign-in email requires the password and a link sent to the new address', async () => {
    const u = await registerUser(server, 'acct-change');
    await verify(u);
    const newEmail = `changed-${Date.now().toString(36)}@example.test`;
    expect(
      errorCode(
        await post(u, '/api/v1/auth/email/change', { newEmail, password: 'Wrong-Password-1' }),
      ),
    ).toBe('AUTH_INVALID_CREDENTIALS');
    await post(u, '/api/v1/auth/email/change', { newEmail, password: PASSWORD }).expect(204);
    expect(mail.lastTo(newEmail)?.kind).toBe('email_change');
    await request(server)
      .post('/api/v1/auth/email/verify')
      .send({ token: lastLink(newEmail) })
      .expect(204);
    await u.agent.get('/api/v1/auth/session').expect(401);
    await request(server)
      .post('/api/v1/auth/login')
      .send({ email: newEmail, password: PASSWORD })
      .expect(200);
  });
});
