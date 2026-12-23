/**
 * Phase 24: X-Forwarded-For is ignored unless TRUST_PROXY says how many proxies sit in front
 * (deploy/cloud runs exactly one: Caddy). A spoofed header must never change the recorded client
 * address, rate-limit key or lockout key when clients reach the API directly.
 */
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, describe, expect, it } from 'vitest';
import { PASSWORD, adminPool, createTestApp, uniqueEmail } from './helpers.js';

async function sessionIp(server: App, pool: pg.Pool): Promise<string | null> {
  const email = uniqueEmail('proxy');
  await request(server)
    .post('/api/v1/auth/register')
    .set('X-Forwarded-For', '203.0.113.7')
    .send({ email, password: PASSWORD, displayName: 'proxy' })
    .expect(201);
  const { rows } = await pool.query<{ ip: string | null }>(
    `SELECT s.ip_address AS ip FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = $1`,
    [email],
  );
  return rows[0]?.ip ?? null;
}

describe('Phase 24: reverse-proxy trust', () => {
  const pool = adminPool();
  const apps: INestApplication[] = [];
  afterAll(async () => {
    delete process.env.TRUST_PROXY;
    await Promise.all(apps.map((a) => a.close()));
    await pool.end();
  });

  it('ignores X-Forwarded-For by default', async () => {
    delete process.env.TRUST_PROXY;
    const { app, server } = await createTestApp();
    apps.push(app);
    expect(await sessionIp(server, pool)).not.toBe('203.0.113.7');
  });

  it('uses the forwarded client address behind one trusted proxy', async () => {
    process.env.TRUST_PROXY = '1';
    const { app, server } = await createTestApp();
    apps.push(app);
    expect(await sessionIp(server, pool)).toBe('203.0.113.7');
  });
});
