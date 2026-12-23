/**
 * Phase 18: the setup checklist is computed from live state, never reports a mock as done, is
 * only for owners and admins, and is isolated per company.
 */
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SetupStatus, SpendControlsView } from '@amos/shared';
import {
  addMember,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

const path = (url: string) => {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
};

describe('Phase 18: setup checklist', () => {
  let app: INestApplication;
  let server: App;
  let owner: TestUser, analyst: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  const base = (c = A) => `/api/v1/companies/${c.id}`;
  const send = (u: TestUser, m: 'post' | 'put', p: string, body: object = {}) =>
    u.agent[m](p).set('x-csrf-token', u.csrf).send(body);
  const setup = async (c = A) =>
    (await owner.agent.get(`${base(c)}/setup`).expect(200)).body as SetupStatus;
  const step = (s: SetupStatus, id: string) => {
    const found = s.steps.find((x) => x.id === id);
    if (!found) throw new Error(`no step ${id}`);
    return found;
  };

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    owner = await registerUser(server, 'p18-owner');
    analyst = await registerUser(server, 'p18-analyst');
    outsider = await registerUser(server, 'p18-outsider');
    A = await createCompany(owner, 'P18 Co');
    B = await createCompany(outsider, 'P18 Other');
  });
  afterAll(async () => {
    await app.close();
  });

  it('starts with every step to do and is not ready for live', async () => {
    const s = await setup();
    expect(s.readyForLive).toBe(false);
    expect(s.progress.done).toBe(0);
    for (const id of ['profile', 'brand', 'product', 'audience', 'team', 'ads', 'spend'])
      expect(step(s, id).state).toBe('todo');
    // Default AI provider is the mock: flagged, never "done".
    expect(step(s, 'ai').state).toBe('mock');
    expect(step(s, 'ai').detail).toBe('mock_provider_selected');
    // Tests run without a licence file: development mode, not a valid licence.
    expect(step(s, 'license').state).toBe('mock');
    expect(step(s, 'profile').required).toBe(true);
    expect(step(s, 'product').required).toBe(false);
    expect(step(s, 'ads').section).toBe('integrations');
  });

  it('tracks progress as the company is set up, and keeps mocks out of readiness', async () => {
    await send(owner, 'put', `${base()}/resources/company_profile/singleton`, {
      data: {},
      status: 'complete',
    }).expect(200);
    await send(owner, 'put', `${base()}/resources/brand_kit/singleton`, { data: {} }).expect(200);
    await send(owner, 'post', `${base()}/resources/product`, {
      name: 'Widget',
      data: {},
    }).expect(201);
    await send(owner, 'post', `${base()}/resources/audience`, {
      name: 'Founders',
      data: {},
    }).expect(201);
    await addMember(owner, A.id, analyst.email, 'analyst');
    const controls = (await owner.agent.get(`${base()}/spend-controls`).expect(200))
      .body as SpendControlsView;
    await send(owner, 'put', `${base()}/spend-controls`, {
      currency: 'USD',
      committedBudgetLimit: 1000,
      maxDailyBudget: 100,
      requireSeparateApprover: false,
      version: controls.version,
    }).expect(200);
    await send(owner, 'put', `${base()}/resources/media_buying_targets/singleton`, {
      data: { targetCpl: 5 },
    }).expect(200);
    const start = await send(owner, 'post', `${base()}/integrations/meta/connect`).expect(200);
    const consent = await owner.agent
      .get(path((start.body as { authorizeUrl: string }).authorizeUrl))
      .expect(302);
    await owner.agent.get(path(consent.headers.location as string)).expect(302);

    const s = await setup();
    for (const id of ['profile', 'brand', 'product', 'audience', 'team', 'spend', 'targets'])
      expect(step(s, id).state, id).toBe('done');
    // A mock ad connection is reported as such, not as a configured live platform.
    expect(step(s, 'ads')).toMatchObject({ state: 'mock', detail: 'mock_connection_only' });
    expect(s.progress).toEqual({ done: 3, total: 6 });
    expect(s.readyForLive).toBe(false);

    // The other company is untouched.
    const other = (await outsider.agent.get(`${base(B)}/setup`).expect(200)).body as SetupStatus;
    expect(other.progress.done).toBe(0);
  });

  it('flags an active emergency stop for attention', async () => {
    await send(owner, 'post', `${base()}/spend-controls/emergency-stop`, {
      reason: 'test',
    }).expect(200);
    expect(step(await setup(), 'spend')).toMatchObject({
      state: 'attention',
      detail: 'emergency_stop_active',
    });
  });

  it('is limited to owners and admins of the company', async () => {
    const r = await analyst.agent.get(`${base()}/setup`).expect(403);
    expect(errorCode(r)).toBe('FORBIDDEN');
    await outsider.agent.get(`${base()}/setup`).expect(403);
  });
});
