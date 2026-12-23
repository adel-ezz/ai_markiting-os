import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiRunResponse, ResourceRecord } from '@amos/shared';
import { ProviderRegistry } from '../src/ai/providers/provider-registry.js';
import type { MockLlmProvider } from '../src/ai/providers/mock-llm.provider.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

describe('Phase 03: company workspace resources and brand intelligence', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, marketer: TestUser, viewer: TestUser, outsider: TestUser;
  let A: { id: string };
  const base = () => `/api/v1/companies/${A.id}`;
  const send = (u: TestUser, method: 'post' | 'put' | 'patch', path: string, body: object) =>
    u.agent[method](path).set('x-csrf-token', u.csrf).send(body);

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'ws-owner');
    marketer = await registerUser(server, 'ws-marketer');
    viewer = await registerUser(server, 'ws-viewer');
    outsider = await registerUser(server, 'ws-outsider');
    A = await createCompany(owner, 'Workspace Co');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, viewer.email, 'viewer');
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('creates, lists, updates and deletes products with validation and audit', async () => {
    const created = (
      await send(marketer, 'post', `${base()}/resources/product`, {
        name: 'Falcon Espresso',
        data: { type: 'product', price: 499, currency: 'USD', features: ['15 bar'] },
      }).expect(201)
    ).body as ResourceRecord;
    expect(created).toMatchObject({ kind: 'product', status: 'active', version: 1 });
    expect(created.data).toMatchObject({ price: 499, benefits: [] });

    expect(
      errorCode(
        await send(marketer, 'post', `${base()}/resources/product`, {
          name: 'X',
          data: { price: -1 },
        }),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(
      errorCode(
        await send(marketer, 'post', `${base()}/resources/product`, { name: 'X', status: 'bogus' }),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(
      errorCode(await send(marketer, 'post', `${base()}/resources/no_such_kind`, { name: 'X' })),
    ).toBe('NOT_FOUND');

    const list = (await viewer.agent.get(`${base()}/resources/product`).expect(200)).body as {
      data: ResourceRecord[];
    };
    expect(list.data.map((r) => r.name)).toEqual(['Falcon Espresso']);

    const updated = (
      await send(marketer, 'patch', `${base()}/resources/product/${created.id}`, {
        data: { price: 450 },
        version: 1,
      }).expect(200)
    ).body as ResourceRecord;
    expect(updated.version).toBe(2);
    expect(updated.data).toMatchObject({ price: 450, features: ['15 bar'] });

    // Optimistic concurrency: a stale version is rejected.
    expect(
      errorCode(
        await send(marketer, 'patch', `${base()}/resources/product/${created.id}`, {
          name: 'Stale',
          version: 1,
        }),
      ),
    ).toBe('VERSION_CONFLICT');

    const audit = await pool.query<{ action: string }>(
      'SELECT action FROM audit_events WHERE target_id = $1 ORDER BY id',
      [created.id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['resource.create', 'resource.update']);
    await marketer.agent
      .delete(`${base()}/resources/product/${created.id}`)
      .set('x-csrf-token', marketer.csrf)
      .expect(204);
  });

  it('enforces per-kind permissions and tenant isolation', async () => {
    expect(
      errorCode(await send(viewer, 'post', `${base()}/resources/audience`, { name: 'Young pros' })),
    ).toBe('FORBIDDEN');
    expect(errorCode(await outsider.agent.get(`${base()}/resources/product`))).toBe(
      'TENANT_ACCESS_DENIED',
    );
    const B = await createCompany(outsider, 'Other');
    const foreign = (
      await send(outsider, 'post', `/api/v1/companies/${B.id}/resources/audience`, {
        name: 'Beta audience',
      }).expect(201)
    ).body as ResourceRecord;
    expect(errorCode(await owner.agent.get(`${base()}/resources/audience/${foreign.id}`))).toBe(
      'NOT_FOUND',
    );
    expect(
      errorCode(
        await send(owner, 'patch', `${base()}/resources/audience/${foreign.id}`, {
          name: 'hijack',
          version: 1,
        }),
      ),
    ).toBe('NOT_FOUND');
  });

  it('stores a single brand kit and profile per company (singleton upsert)', async () => {
    expect(
      (
        (await viewer.agent.get(`${base()}/resources/brand_kit/singleton`).expect(200)).body as {
          data: null;
        }
      ).data,
    ).toBeNull();
    const kit = (
      await send(marketer, 'put', `${base()}/resources/brand_kit/singleton`, {
        data: {
          voice: 'Warm, expert, concise.',
          bannedTerms: ['cheap'],
          disclaimer: 'Terms apply.',
          colors: ['#112233'],
        },
      }).expect(200)
    ).body as ResourceRecord;
    expect(kit.version).toBe(1);
    const again = (
      await send(marketer, 'put', `${base()}/resources/brand_kit/singleton`, {
        data: { toneAttributes: ['friendly'] },
        version: 1,
      }).expect(200)
    ).body as ResourceRecord;
    expect(again.id).toBe(kit.id);
    expect(again.data).toMatchObject({
      voice: 'Warm, expert, concise.',
      toneAttributes: ['friendly'],
    });
    expect(
      errorCode(
        await send(marketer, 'put', `${base()}/resources/brand_kit/singleton`, {
          data: { colors: ['red'] },
        }),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(
      errorCode(await send(marketer, 'post', `${base()}/resources/brand_kit`, { name: 'second' })),
    ).toBe('CONFLICT');
    await send(owner, 'put', `${base()}/resources/company_profile/singleton`, {
      data: { industry: 'Coffee equipment', description: 'Premium espresso machines' },
    }).expect(200);
  });

  it('checks text against the brand kit and enforces it on AI output', async () => {
    const check = (
      await send(viewer, 'post', `${base()}/brand/check`, { text: 'So cheap!' }).expect(200)
    ).body as { compliant: boolean; issues: { code: string }[] };
    expect(check.compliant).toBe(false);
    expect(check.issues.map((i) => i.code).sort()).toEqual(['banned_term', 'missing_disclaimer']);

    const mock = app.get(ProviderRegistry).resolve('mock', 'mock-small')
      .provider as MockLlmProvider;
    mock.reset();
    mock.enqueue({ content: 'Our cheap machine is great.' });
    const res = (
      await send(marketer, 'post', `${base()}/ai/run`, { message: 'Write a tagline' }).expect(201)
    ).body as AiRunResponse;
    expect(res.brand.compliant).toBe(false);
    const sent = JSON.stringify(mock.requests[0]?.messages);
    expect(sent).toContain('Brand voice: Warm, expert, concise.');
    expect(sent).toContain('Industry: Coffee equipment');
    expect(sent).toContain('source=\\"company_memory\\"');
  });
});
