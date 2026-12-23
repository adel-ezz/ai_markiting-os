import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessionResponse } from '@amos/shared';
import {
  adminPool,
  createTestApp,
  errorCode,
  loginUser,
  PASSWORD,
  registerUser,
  uniqueEmail,
} from './helpers.js';

describe('Authentication & session security', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('registers, stores an Argon2id hash and sets a hardened session cookie', async () => {
    const email = uniqueEmail();
    const res = await request(server)
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD, displayName: 'A' })
      .expect(201);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/amos_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect((res.body as SessionResponse).csrfToken).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);
    const { rows } = await pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE email = $1',
      [email],
    );
    expect(rows[0]?.password_hash.startsWith('$argon2id$')).toBe(true);
  });

  it('stores only a hash of the session token', async () => {
    const res = await request(server)
      .post('/api/v1/auth/register')
      .send({ email: uniqueEmail(), password: PASSWORD, displayName: 'A' });
    const token = /amos_session=([^;]+)/.exec(String(res.headers['set-cookie']))?.[1] ?? '';
    const { rowCount } = await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1', [token]);
    expect(token.length).toBeGreaterThan(20);
    expect(rowCount).toBe(0);
  });

  it('rejects weak and malformed registrations and duplicate emails', async () => {
    const email = uniqueEmail('weakling');
    const weak = await request(server)
      .post('/api/v1/auth/register')
      .send({ email, password: 'password1234', displayName: 'A' });
    expect(errorCode(weak)).toBe('AUTH_WEAK_PASSWORD');
    const short = await request(server)
      .post('/api/v1/auth/register')
      .send({ email, password: 'short', displayName: 'A' });
    expect(errorCode(short)).toBe('VALIDATION_FAILED');
    const user = await registerUser(server);
    const dup = await request(server)
      .post('/api/v1/auth/register')
      .send({ email: user.email.toUpperCase(), password: PASSWORD, displayName: 'A' });
    expect(errorCode(dup)).toBe('CONFLICT');
  });

  it('returns the same error for unknown users and wrong passwords', async () => {
    const user = await registerUser(server);
    const wrong = await request(server)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: 'Wrong-Password-123' })
      .expect(401);
    const unknown = await request(server)
      .post('/api/v1/auth/login')
      .send({ email: uniqueEmail(), password: 'Wrong-Password-123' })
      .expect(401);
    expect(errorCode(wrong)).toBe('AUTH_INVALID_CREDENTIALS');
    expect((wrong.body as { error: { message: string } }).error.message).toBe(
      (unknown.body as { error: { message: string } }).error.message,
    );
  });

  it('locks the account after repeated failures, even for the correct password', async () => {
    const user = await registerUser(server);
    for (let i = 0; i < 3; i++) {
      await request(server)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: 'Wrong-Password-123' })
        .expect(401);
    }
    await request(server)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(401);
    const { rows } = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM audit_events WHERE actor_user_id = $1 AND action = 'auth.login' AND metadata->>'reason' = 'locked'",
      [user.id],
    );
    expect(Number(rows[0]?.n)).toBe(1);
    await pool.query("UPDATE users SET locked_until = now() - interval '1 minute' WHERE id = $1", [
      user.id,
    ]);
    await loginUser(server, user.email);
  });

  it('requires a session for protected routes', async () => {
    expect(errorCode(await request(server).get('/api/v1/auth/session').expect(401))).toBe(
      'UNAUTHENTICATED',
    );
    await request(server)
      .get('/api/v1/auth/session')
      .set('cookie', 'amos_session=forged-token-value-xxxxxxxxxxxx')
      .expect(401);
    const user = await registerUser(server);
    const res = await user.agent.get('/api/v1/auth/session').expect(200);
    expect((res.body as SessionResponse).csrfToken).toBe(user.csrf);
  });

  it('enforces CSRF tokens on state-changing requests', async () => {
    const user = await registerUser(server);
    const none = await user.agent
      .post('/api/v1/companies')
      .send({ name: 'X Co', slug: 'x-co-csrf' });
    expect(errorCode(none)).toBe('CSRF_INVALID');
    const bad = await user.agent
      .post('/api/v1/companies')
      .set('x-csrf-token', 'nope')
      .send({ name: 'X Co', slug: 'x-co-csrf' });
    expect(errorCode(bad)).toBe('CSRF_INVALID');
  });

  it('rejects untrusted origins and cross-site requests (incl. login CSRF)', async () => {
    const user = await registerUser(server);
    const evil = await request(server)
      .post('/api/v1/auth/login')
      .set('origin', 'https://evil.example')
      .send({ email: user.email, password: PASSWORD });
    expect(errorCode(evil)).toBe('CSRF_INVALID');
    const xsite = await request(server)
      .post('/api/v1/auth/login')
      .set('sec-fetch-site', 'cross-site')
      .send({ email: user.email, password: PASSWORD });
    expect(errorCode(xsite)).toBe('CSRF_INVALID');
    await request(server)
      .post('/api/v1/auth/login')
      .set('origin', 'http://localhost:5173')
      .send({ email: user.email, password: PASSWORD })
      .expect(200);
  });

  it('logout revokes the session; logout-all revokes every session', async () => {
    const user = await registerUser(server);
    await user.agent.post('/api/v1/auth/logout').set('x-csrf-token', user.csrf).expect(204);
    await user.agent.get('/api/v1/auth/session').expect(401);

    const s1 = await loginUser(server, user.email);
    const s2 = await loginUser(server, user.email);
    await s1.agent.post('/api/v1/auth/logout-all').set('x-csrf-token', s1.csrf).expect(204);
    await s2.agent.get('/api/v1/auth/session').expect(401);
  });

  it('expires sessions on idle timeout and absolute lifetime', async () => {
    const idle = await registerUser(server);
    await pool.query(
      "UPDATE sessions SET last_seen_at = now() - interval '2 hours' WHERE user_id = $1",
      [idle.id],
    );
    await idle.agent.get('/api/v1/auth/session').expect(401);
    const abs = await registerUser(server);
    await pool.query(
      "UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1",
      [abs.id],
    );
    await abs.agent.get('/api/v1/auth/session').expect(401);
  });

  it('rejects disabled accounts', async () => {
    const user = await registerUser(server);
    await pool.query("UPDATE users SET status = 'disabled' WHERE id = $1", [user.id]);
    await user.agent.get('/api/v1/auth/session').expect(401);
    await request(server)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(401);
  });
});

describe('Registration disabled (production default)', () => {
  it('rejects self-registration', async () => {
    process.env['ALLOW_SELF_REGISTRATION'] = 'false';
    const { app, server } = await createTestApp();
    try {
      const res = await request(server)
        .post('/api/v1/auth/register')
        .send({ email: uniqueEmail(), password: PASSWORD, displayName: 'A' });
      expect(errorCode(res)).toBe('AUTH_REGISTRATION_DISABLED');
    } finally {
      process.env['ALLOW_SELF_REGISTRATION'] = 'true';
      await app.close();
    }
  });
});

describe('Auth rate limiting', () => {
  it('throttles credential endpoints', async () => {
    process.env['AUTH_RATE_LIMIT_MAX'] = '3';
    const { app, server } = await createTestApp();
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        statuses.push(
          (
            await request(server)
              .post('/api/v1/auth/login')
              .send({ email: uniqueEmail(), password: 'x' })
          ).status,
        );
      }
      expect(statuses.slice(0, 3).every((s) => s === 401)).toBe(true);
      expect(statuses.at(-1)).toBe(429);
    } finally {
      process.env['AUTH_RATE_LIMIT_MAX'] = '100000';
      await app.close();
    }
  });
});
