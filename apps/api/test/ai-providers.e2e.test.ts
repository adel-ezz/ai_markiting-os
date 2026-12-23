import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiProviderInfo, AiRunResponse, AiSettings } from '@amos/shared';
import type { FetchLike } from '../src/ai/providers/egress.js';
import { OpenAiProvider } from '../src/ai/providers/openai.provider.js';
import { ProviderRegistry } from '../src/ai/providers/provider-registry.js';
import {
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

// Enable the real OpenAI adapter with an operator price list. Its HTTP transport is replaced with
// a fixture-backed fake below: no network call is made and no real key exists.
process.env.AI_PROVIDERS = 'openai';
process.env.AI_MODELS_OPENAI = 'fixture-model:150:600:128000';

const COMPLETION = {
  id: 'chatcmpl-e2e',
  object: 'chat.completion',
  created: 1765000000,
  model: 'fixture-model',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: 'Fixture answer.', refusal: null },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 700, completion_tokens: 9, total_tokens: 709 },
};

describe('Real AI provider wiring: customer-owned credentials, budgets and isolation', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, ownerB: TestUser;
  let A: { id: string }, B: { id: string };
  const seen: { auth: string | null; url: string }[] = [];

  const send = (u: TestUser, method: 'post' | 'put' | 'delete', path: string, body?: object) =>
    u.agent[method](path).set('x-csrf-token', u.csrf).send(body);
  const base = (c: { id: string }) => `/api/v1/companies/${c.id}`;
  const secret = async (u: TestUser, c: { id: string }, provider: string, value: string) =>
    (
      (
        await send(u, 'post', `${base(c)}/secrets`, { provider, label: provider, value }).expect(
          201,
        )
      ).body as { id: string }
    ).id;

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    const fake: FetchLike = (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      seen.push({ auth: req.headers.get('authorization'), url: req.url });
      return Promise.resolve(
        new Response(JSON.stringify(COMPLETION), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    };
    const registry = app.get(ProviderRegistry);
    const models = registry.get('openai')?.models() ?? [];
    registry.register(new OpenAiProvider({ timeoutMs: 5_000, fetch: fake, models }));
    owner = await registerUser(server, 'owner');
    ownerB = await registerUser(server, 'ownerb');
    A = await createCompany(owner, 'Alpha');
    B = await createCompany(ownerB, 'Beta');
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('lists the mock and the configured real provider with operator prices', async () => {
    const res = await owner.agent.get(`${base(A)}/ai/providers`).expect(200);
    const data = (res.body as { data: AiProviderInfo[] }).data;
    expect(data.find((p) => p.id === 'mock')).toMatchObject({
      mock: true,
      requiresCredential: false,
    });
    expect(data.find((p) => p.id === 'openai')).toMatchObject({
      mock: false,
      requiresCredential: true,
      models: [{ id: 'fixture-model', inputMicrosPer1k: 150, outputMicrosPer1k: 600 }],
    });
  });

  it('requires a matching credential owned by the same company', async () => {
    const settings = (id: string | null) => ({
      provider: 'openai',
      model: 'fixture-model',
      credentialSecretId: id,
    });
    expect(errorCode(await send(owner, 'put', `${base(A)}/ai/settings`, settings(null)))).toBe(
      'VALIDATION_FAILED',
    );
    const wrongProvider = await secret(owner, A, 'anthropic', 'sk-ant-wrong');
    expect(
      errorCode(await send(owner, 'put', `${base(A)}/ai/settings`, settings(wrongProvider))),
    ).toBe('VALIDATION_FAILED');
    const otherTenant = await secret(ownerB, B, 'openai', 'sk-tenant-b');
    expect(
      errorCode(await send(owner, 'put', `${base(A)}/ai/settings`, settings(otherTenant))),
    ).toBe('VALIDATION_FAILED');
  });

  it('calls the provider with the vault key, meters provider-reported usage and audits key use', async () => {
    const keyId = await secret(owner, A, 'openai', 'sk-tenant-a-own-key');
    const saved = (
      await send(owner, 'put', `${base(A)}/ai/settings`, {
        provider: 'openai',
        model: 'fixture-model',
        credentialSecretId: keyId,
      }).expect(200)
    ).body as AiSettings;
    expect(saved.credentialSecretId).toBe(keyId);

    const res = (await send(owner, 'post', `${base(A)}/ai/run`, { message: 'Status?' }).expect(201))
      .body as AiRunResponse;
    expect(res).toMatchObject({ reply: 'Fixture answer.', provider: 'openai', mock: false });
    expect(seen.at(-1)).toEqual({
      auth: 'Bearer sk-tenant-a-own-key',
      url: 'https://api.openai.com/v1/chat/completions',
    });

    const usage = (await owner.agent.get(`${base(A)}/ai/usage`).expect(200)).body as {
      month: { tokens: number; costMicros: number };
    };
    expect(usage.month.tokens).toBe(709);
    expect(usage.month.costMicros).toBe(Math.ceil((700 * 150 + 9 * 600) / 1000));
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*) n FROM audit_events WHERE company_id=$1 AND action='secret.use' AND target_id=$2`,
      [A.id, keyId],
    );
    expect(Number(rows[0]?.n)).toBe(1);
    // The key never appears in audit metadata or stored messages.
    const leak = await pool.query(
      `SELECT 1 FROM audit_events WHERE metadata::text LIKE '%sk-tenant-a-own-key%'
       UNION ALL SELECT 1 FROM ai_messages WHERE content LIKE '%sk-tenant-a-own-key%'`,
    );
    expect(leak.rowCount).toBe(0);
  });

  it('fails closed when the stored credential is deleted', async () => {
    const before = seen.length;
    const settings = (await owner.agent.get(`${base(A)}/ai/settings`).expect(200))
      .body as AiSettings;
    await send(owner, 'delete', `${base(A)}/secrets/${settings.credentialSecretId ?? ''}`).expect(
      204,
    );
    const after = (await owner.agent.get(`${base(A)}/ai/settings`).expect(200)).body as AiSettings;
    expect(after.credentialSecretId).toBeNull();
    expect(errorCode(await send(owner, 'post', `${base(A)}/ai/run`, { message: 'Again?' }))).toBe(
      'AI_PROVIDER_UNAVAILABLE',
    );
    expect(seen.length).toBe(before);
  });
});
