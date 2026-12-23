import pg from 'pg';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { ApiErrorBody, SessionResponse } from '@amos/shared';
import { createApp } from '../src/bootstrap.js';

export const PASSWORD = 'Correct-Horse-Battery-9';

export async function createTestApp(): Promise<{ app: INestApplication; server: App }> {
  const app = await createApp();
  await app.init();
  return { app, server: app.getHttpServer() as App };
}

export interface TestUser {
  id: string;
  email: string;
  agent: ReturnType<typeof request.agent>;
  csrf: string;
}

export function uniqueEmail(prefix = 'user'): string {
  return `${prefix}-${randomUUID()}@example.test`;
}

export async function registerUser(server: App, prefix = 'user'): Promise<TestUser> {
  const agent = request.agent(server);
  const email = uniqueEmail(prefix);
  const res = await agent
    .post('/api/v1/auth/register')
    .send({ email, password: PASSWORD, displayName: prefix });
  if (res.status !== 201)
    throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  const body = res.body as SessionResponse;
  return { id: body.user.id, email, agent, csrf: body.csrfToken };
}

export async function loginUser(
  server: App,
  email: string,
  password = PASSWORD,
): Promise<TestUser> {
  const agent = request.agent(server);
  const res = await agent.post('/api/v1/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
  const body = res.body as SessionResponse;
  return { id: body.user.id, email, agent, csrf: body.csrfToken };
}

export async function createCompany(
  user: TestUser,
  name = 'Acme',
): Promise<{ id: string; slug: string }> {
  const slug = `co-${randomUUID().slice(0, 8)}`;
  const res = await user.agent
    .post('/api/v1/companies')
    .set('x-csrf-token', user.csrf)
    .send({ name, slug });
  if (res.status !== 201)
    throw new Error(`company create failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { id: (res.body as { id: string }).id, slug };
}

export async function addMember(
  owner: TestUser,
  companyId: string,
  email: string,
  role: string,
): Promise<void> {
  const res = await owner.agent
    .post(`/api/v1/companies/${companyId}/members`)
    .set('x-csrf-token', owner.csrf)
    .send({ email, role });
  if (res.status !== 201)
    throw new Error(`add member failed: ${res.status} ${JSON.stringify(res.body)}`);
}

export function errorCode(res: { body: unknown }): string {
  return (res.body as ApiErrorBody).error.code;
}

/**
 * Privileged connection for test VERIFICATION queries only (bypasses RLS to inspect raw rows).
 * Uses TEST_DATABASE_ADMIN_URL, falling back to DATABASE_URL (a superuser in CI/docker-compose).
 * Application code never uses such a connection: Db.tx always runs as `amos_app`.
 */
export function adminPool(): import('pg').Pool {
  return new pg.Pool({
    connectionString: process.env['TEST_DATABASE_ADMIN_URL'] ?? process.env['DATABASE_URL'],
  });
}
