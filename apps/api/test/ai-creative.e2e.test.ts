/**
 * Phase 16: hybrid knowledge retrieval, founder expertise notes, the grounded AI advisor, AI
 * readiness, credential/provider binding for media providers, and the brand-palette QC check.
 * Mock providers only: no network, no real keys.
 */
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdvisorResponse, AiReadiness, QcCheck, ResourceRecord } from '@amos/shared';
import { ProviderRegistry } from '../src/ai/providers/provider-registry.js';
import type { MockLlmProvider } from '../src/ai/providers/mock-llm.provider.js';
import { ImageProviderRegistry } from '../src/creative/providers/image-provider.registry.js';
import type { ImageProvider, MediaCallContext } from '../src/creative/providers/image-provider.js';
import { encodePng } from '../src/common/media/png.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

interface Hit {
  documentId: string;
  title: string;
  matchedBy: string[];
}

describe('Phase 16: AI and creative production', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let llm: MockLlmProvider;
  let owner: TestUser, analyst: TestUser, viewer: TestUser, creative: TestUser, other: TestUser;
  let A: { id: string }, B: { id: string };
  const base = (c = A) => `/api/v1/companies/${c.id}`;
  const post = (u: TestUser, path: string, body: object = {}) =>
    u.agent.post(path).set('x-csrf-token', u.csrf).send(body);
  const put = (u: TestUser, path: string, body: object) =>
    u.agent.put(path).set('x-csrf-token', u.csrf).send(body);
  const search = async (u: TestUser, q: string, c = A) =>
    (
      (
        await u.agent
          .get(`${base(c)}/knowledge/search`)
          .query({ q })
          .expect(200)
      ).body as {
        data: Hit[];
      }
    ).data;

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    llm = app.get(ProviderRegistry).resolve('mock', 'mock-small').provider as MockLlmProvider;
    owner = await registerUser(server, 'p16-owner');
    analyst = await registerUser(server, 'p16-analyst');
    viewer = await registerUser(server, 'p16-viewer');
    creative = await registerUser(server, 'p16-creative');
    other = await registerUser(server, 'p16-other');
    A = await createCompany(owner, 'P16 Co');
    B = await createCompany(other, 'P16 Other');
    await addMember(owner, A.id, analyst.email, 'analyst');
    await addMember(owner, A.id, viewer.email, 'viewer');
    await addMember(owner, A.id, creative.email, 'creative');
    await post(owner, `${base()}/knowledge/documents`, {
      title: 'Retargeting playbook',
      sourceType: 'manual',
      content: 'Retarget cart abandoners within 7 days with a reminder creative and free shipping.',
    }).expect(201);
    await post(owner, `${base()}/knowledge/documents`, {
      title: 'Office hours',
      sourceType: 'manual',
      content: 'The office opens at nine and parking is available behind the building.',
    }).expect(201);
    await post(other, `${base(B)}/knowledge/documents`, {
      title: 'Secret retargeting plan of B',
      sourceType: 'manual',
      content: 'Company B retargeting secrets that A must never see.',
    }).expect(201);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('finds knowledge by similarity when keywords do not match exactly', async () => {
    // "retargeted" is not a token in any document: keyword search alone finds nothing.
    const hits = await search(owner, 'retargeted abandoners');
    expect(hits[0]).toMatchObject({ title: 'Retargeting playbook' });
    expect(hits[0]?.matchedBy).toContain('vector');
    expect(hits.map((h) => h.title)).not.toContain('Secret retargeting plan of B');
    // Exact keywords still work and are reported as such.
    const exact = await search(owner, 'parking');
    expect(exact[0]).toMatchObject({ title: 'Office hours' });
    expect(exact[0]?.matchedBy).toContain('keyword');
  });

  it('re-indexes stale embeddings; only knowledge managers may', async () => {
    await pool.query(
      'UPDATE knowledge_chunks SET embedding = NULL, embedding_model = NULL WHERE company_id = $1',
      [A.id],
    );
    expect(errorCode(await post(analyst, `${base()}/knowledge/reindex`))).toBe('FORBIDDEN');
    const res = await post(owner, `${base()}/knowledge/reindex`).expect(200);
    expect(res.body).toEqual({ reindexed: 2, model: 'local-hash-v1' });
    const { rows } = await pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM knowledge_chunks WHERE company_id = $1 AND embedding IS NOT NULL',
      [A.id],
    );
    expect(Number(rows[0]?.n)).toBe(2);
    const audit = await pool.query(
      "SELECT 1 FROM audit_events WHERE company_id = $1 AND action = 'knowledge.reindex'",
      [A.id],
    );
    expect(audit.rowCount).toBe(1);
    // Other company's chunks were untouched.
    const { rows: b } = await pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM knowledge_chunks WHERE company_id = $1 AND embedding IS NOT NULL',
      [B.id],
    );
    expect(Number(b[0]?.n)).toBe(1);
  });

  let note: ResourceRecord;
  it('records founder expertise as validated notes (write needs optimization:manage)', async () => {
    const body = {
      name: 'Fatigue on Meta prospecting',
      data: {
        situation: 'Prospecting ad set CTR drops while frequency climbs above 3.',
        signals: ['frequency > 3', 'CTR down 20% week over week'],
        action: 'Rotate in two new hooks before touching budget.',
        rationale: 'Budget cuts on fatigued sets hide the creative problem.',
        objectives: ['lead_generation'],
        platforms: ['meta'],
        confidence: 'high',
      },
    };
    expect(errorCode(await post(analyst, `${base()}/resources/expertise_note`, body))).toBe(
      'FORBIDDEN',
    );
    expect(
      errorCode(
        await post(owner, `${base()}/resources/expertise_note`, {
          ...body,
          data: { ...body.data, platforms: ['myspace'] },
        }),
      ),
    ).toBe('VALIDATION_FAILED');
    note = (await post(owner, `${base()}/resources/expertise_note`, body).expect(201))
      .body as ResourceRecord;
    expect(note.status).toBe('active');
    await analyst.agent.get(`${base()}/resources/expertise_note`).expect(200);
    expect(errorCode(await other.agent.get(`${base()}/resources/expertise_note`))).toBe(
      'TENANT_ACCESS_DENIED',
    );
  });

  it('answers advisor questions grounded in expertise and knowledge, labelled as mock', async () => {
    llm.reset();
    llm.enqueue({ content: 'Rotate hooks first (see "Fatigue on Meta prospecting").' });
    const res = (
      await post(analyst, `${base()}/optimization/advisor`, {
        mode: 'ads',
        question: 'Our retargeted ads are fatiguing, what should we do?',
      }).expect(200)
    ).body as AdvisorResponse;
    expect(res).toMatchObject({ mode: 'ads', provider: 'mock', mock: true });
    expect(res.text).toContain('Rotate hooks');
    // Notes first, then the Phase 21 expertise base (starter entries here).
    expect(res.grounding.expertiseNotes[0]).toEqual({ id: note.id, name: note.name });
    expect(res.grounding.expertiseNotes.map((n) => n.name)).toContain(
      'Move budget in steps of 20% or less',
    );
    expect(res.grounding.knowledge.map((k) => k.title)).toContain('Retargeting playbook');
    const sent = JSON.stringify(llm.requests.at(-1)?.messages ?? []);
    expect(sent).toContain('Rotate in two new hooks');
    expect(sent).toContain('founder_expertise_base');
    expect(sent).toContain('requires human approval');
    expect(sent).not.toContain('Company B retargeting secrets');
    // Viewers have no ai:use; other tenants are refused; input is validated.
    expect(
      errorCode(
        await post(viewer, `${base()}/optimization/advisor`, { mode: 'ads', question: 'x?' }),
      ),
    ).toBe('FORBIDDEN');
    expect(
      errorCode(
        await post(other, `${base()}/optimization/advisor`, { mode: 'ads', question: 'Help?' }),
      ),
    ).toBe('TENANT_ACCESS_DENIED');
    expect(
      errorCode(
        await post(owner, `${base()}/optimization/advisor`, { mode: 'hack', question: 'Help?' }),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('reports AI readiness per capability without calling providers', async () => {
    const r = (await owner.agent.get(`${base()}/ai/readiness`).expect(200)).body as AiReadiness;
    const text = r.capabilities.find((c) => c.capability === 'text');
    expect(text).toMatchObject({ provider: 'mock', mock: true, ready: false });
    expect(text?.issues).toContain('mock_provider_selected');
    expect(r.capabilities.find((c) => c.capability === 'embedding')).toMatchObject({
      provider: 'local',
      ready: true,
    });
    expect(errorCode(await viewer.agent.get(`${base()}/ai/readiness`))).toBe('FORBIDDEN');
  });

  it('binds media credentials to their provider; a mismatched key is never sent', async () => {
    const seen: MediaCallContext[] = [];
    const fake: ImageProvider = {
      id: 'fakereal',
      mock: false,
      requiresCredential: true,
      models: () => [{ id: 'fr-1', microsPerImage: 1 }],
      generate: (_req, ctx) => {
        seen.push(ctx ?? {});
        return Promise.resolve([
          { bytes: encodePng(4, 4, () => [1, 2, 3]), mimeType: 'image/png' },
        ]);
      },
    };
    app.get(ImageProviderRegistry).register(fake);
    const secret = async (provider: string) =>
      (
        (
          await post(owner, `${base()}/secrets`, {
            provider,
            label: provider,
            value: `${provider}-key`,
          }).expect(201)
        ).body as { id: string }
      ).id;
    const settings = (data: object) =>
      put(owner, `${base()}/resources/creative_settings/singleton`, { data }).expect(200);
    const readiness = async () =>
      (
        (await owner.agent.get(`${base()}/ai/readiness`).expect(200)).body as AiReadiness
      ).capabilities.find((c) => c.capability === 'image');

    await settings({ imageProvider: 'fakereal', imageModel: 'fr-1', credentialSecretId: '' });
    expect((await readiness())?.issues).toContain('credential_missing');
    expect(
      errorCode(await post(creative, `${base()}/creative/images/generate`, { prompt: 'A mug' })),
    ).toBe('AI_PROVIDER_UNAVAILABLE');

    const wrong = await secret('openai');
    await settings({ imageProvider: 'fakereal', imageModel: 'fr-1', credentialSecretId: wrong });
    expect((await readiness())?.issues).toContain('credential_provider_mismatch');
    expect(
      errorCode(await post(creative, `${base()}/creative/images/generate`, { prompt: 'A mug' })),
    ).toBe('VALIDATION_FAILED');
    expect(seen).toHaveLength(0);

    const right = await secret('fakereal');
    await settings({ imageProvider: 'fakereal', imageModel: 'fr-1', credentialSecretId: right });
    const ready = await readiness();
    expect(ready).toMatchObject({ credentialReady: true, mock: false });
    await post(creative, `${base()}/creative/images/generate`, { prompt: 'A mug' }).expect(201);
    expect(seen).toEqual([{ apiKey: 'fakereal-key' }]);
    await settings({ imageProvider: 'mock', imageModel: 'mock-image', credentialSecretId: '' });
  });

  it('adds a brand-palette check to creative QC for generated images', async () => {
    await put(owner, `${base()}/resources/brand_kit/singleton`, {
      data: { colors: ['#112233', '#ddeeff'] },
    }).expect(200);
    llm.reset();
    llm.enqueue({ content: 'Fresh mornings.' });
    const set = (
      await post(creative, `${base()}/creative/copy/generate`, {
        name: 'Captions',
        channel: 'instagram',
        format: 'caption',
        brief: 'Morning coffee',
        variants: 1,
      }).expect(201)
    ).body as ResourceRecord;
    const img = (
      (
        await post(creative, `${base()}/creative/images/generate`, {
          prompt: 'Morning mug',
        }).expect(201)
      ).body as { assets: { id: string }[] }
    ).assets[0];
    const tpl = (
      await post(creative, `${base()}/resources/design_template`, {
        name: 'Story',
        data: { size: '1080x1920', layout: 'image_full' },
      }).expect(201)
    ).body as ResourceRecord;
    const c = (
      await post(creative, `${base()}/creative/creatives/compose`, {
        name: 'Palette test',
        copySetId: set.id,
        variantIndex: 0,
        imageAssetId: img?.id,
        templateId: tpl.id,
      }).expect(201)
    ).body as ResourceRecord;
    await creative.agent
      .patch(`${base()}/resources/creative/${c.id}`)
      .set('x-csrf-token', creative.csrf)
      .send({ status: 'in_review', version: c.version })
      .expect(200);
    const qc = (
      await post(owner, `${base()}/creative/creatives/${c.id}/qc`, {
        manual: {
          rightsCleared: true,
          claimsVerified: true,
          previewedOnPlacement: true,
          targetingAppropriate: true,
        },
      }).expect(201)
    ).body as { data: { automated: QcCheck[] } };
    const palette = qc.data.automated.find((k) => k.code === 'brand_palette');
    // The mock provider paints with the brand palette, so the heuristic passes.
    expect(palette).toMatchObject({ severity: 'warning', passed: true });
  });
});
