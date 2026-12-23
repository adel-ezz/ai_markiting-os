import { createHash, randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OAuthGrantView } from '@amos/shared';
import { Db } from '../src/database/db.service.js';
import { oauthCodes, oauthTokens } from '../src/database/schema/index.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

/** PP-13: OAuth 2.1 for external MCP clients — discovery, PKCE, audience, scopes, rotation, revocation. */
describe('MCP OAuth 2.1 authorization', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, viewer: TestUser, ownerB: TestUser;
  let A: { id: string }, B: { id: string };
  let clientId: string;
  const ORIGIN = 'http://localhost:5173';
  const REDIRECT = 'http://127.0.0.1:33418/callback';
  const resource = (c: { id: string }) => `${ORIGIN}/api/v1/companies/${c.id}/mcp`;

  const pkce = () => {
    const verifier = randomBytes(32).toString('base64url');
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
  };
  const authorizeParams = (c: { id: string }, challenge: string, scope = 'mcp:tools:read') => ({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope,
    state: 'xyz',
    resource: resource(c),
  });
  const consent = (u: TestUser, params: object, decision: 'approve' | 'deny' = 'approve') =>
    u.agent.post('/api/v1/oauth/consent').set('x-csrf-token', u.csrf).send({ params, decision });
  const codeFor = async (u: TestUser, c: { id: string }, scope?: string) => {
    const p = pkce();
    const res = await consent(u, authorizeParams(c, p.challenge, scope)).expect(200);
    const to = new URL((res.body as { redirectTo: string }).redirectTo);
    return { code: to.searchParams.get('code') ?? '', verifier: p.verifier, to };
  };
  const exchange = (code: string, verifier: string) =>
    request(server).post('/api/v1/oauth/token').type('form').send({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    });
  const tokensFor = async (u: TestUser, c: { id: string }, scope?: string) => {
    const { code, verifier } = await codeFor(u, c, scope);
    const r = await exchange(code, verifier);
    return r.body as {
      access_token: string;
      refresh_token: string;
      scope: string;
    };
  };
  const refresh = (token: string) =>
    request(server)
      .post('/api/v1/oauth/token')
      .type('form')
      .send({ grant_type: 'refresh_token', client_id: clientId, refresh_token: token });
  const mcp = (c: { id: string }, token?: string) => {
    const r = request(server)
      .post(`/api/v1/companies/${c.id}/mcp`)
      .set('accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    return token ? r.set('authorization', `Bearer ${token}`) : r;
  };
  const toolNames = (res: request.Response) =>
    (res.body as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name).sort();

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'oa-owner');
    viewer = await registerUser(server, 'oa-viewer');
    ownerB = await registerUser(server, 'oa-ownerb');
    A = await createCompany(owner, 'OAuth Alpha');
    B = await createCompany(ownerB, 'OAuth Beta');
    await addMember(owner, A.id, viewer.email, 'viewer');
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('publishes discovery metadata and challenges unauthenticated MCP calls', async () => {
    const as = (await request(server).get('/.well-known/oauth-authorization-server').expect(200))
      .body as Record<string, unknown>;
    expect(as).toMatchObject({
      issuer: `${ORIGIN}/api/v1/oauth`,
      token_endpoint: `${ORIGIN}/api/v1/oauth/token`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
    await request(server).get('/.well-known/oauth-authorization-server/api/v1/oauth').expect(200);
    const res = await mcp(A).expect(401);
    const header = res.headers['www-authenticate'] as string;
    expect(header).toContain(
      `resource_metadata="${ORIGIN}/api/v1/oauth/protected-resource/companies/${A.id}"`,
    );
    const prm = (
      await request(server).get(`/api/v1/oauth/protected-resource/companies/${A.id}`).expect(200)
    ).body as Record<string, unknown>;
    expect(prm).toMatchObject({
      resource: resource(A),
      authorization_servers: [`${ORIGIN}/api/v1/oauth`],
    });
    await request(server)
      .get(`/.well-known/oauth-protected-resource/api/v1/companies/${A.id}/mcp`)
      .expect(200);
  });

  it('registers public clients and validates redirect URIs', async () => {
    const bad = await request(server)
      .post('/api/v1/oauth/register')
      .send({ client_name: 'Evil', redirect_uris: ['http://evil.example/cb'] })
      .expect(400);
    expect(bad.body).toMatchObject({ error: 'invalid_redirect_uri' });
    const res = await request(server)
      .post('/api/v1/oauth/register')
      .send({ client_name: 'Desktop MCP client', redirect_uris: [REDIRECT] })
      .expect(201);
    clientId = (res.body as { client_id: string }).client_id;
    expect(res.body).toMatchObject({ token_endpoint_auth_method: 'none' });
  });

  it('never redirects to unregistered URIs and requires PKCE S256', async () => {
    const unknown = await request(server)
      .get('/api/v1/oauth/authorize')
      .query({ client_id: 'nope', redirect_uri: REDIRECT })
      .expect(401);
    expect(unknown.body).toMatchObject({ error: 'invalid_client' });
    await request(server)
      .get('/api/v1/oauth/authorize')
      .query({ client_id: clientId, redirect_uri: 'http://127.0.0.1:1/other' })
      .expect(400);
    const noPkce = await request(server)
      .get('/api/v1/oauth/authorize')
      .query({ ...authorizeParams(A, 'x'.repeat(43)), code_challenge_method: 'plain' })
      .expect(302);
    expect(noPkce.headers.location).toMatch(
      /^http:\/\/127\.0\.0\.1:33418\/callback\?.*error=invalid_request/,
    );
    const ok = await request(server)
      .get('/api/v1/oauth/authorize')
      .query(authorizeParams(A, pkce().challenge))
      .expect(302);
    expect(ok.headers.location).toMatch(new RegExp(`^${ORIGIN}/#/oauth/consent\\?`));
  });

  it('requires a signed-in member with ai:use to consent', async () => {
    const p = authorizeParams(A, pkce().challenge);
    const preview = await owner.agent
      .post('/api/v1/oauth/consent/preview')
      .set('x-csrf-token', owner.csrf)
      .send({ params: p })
      .expect(200);
    expect(preview.body).toMatchObject({
      clientName: 'Desktop MCP client',
      companyId: A.id,
      companyName: 'OAuth Alpha',
      scopes: ['mcp:tools:read'],
      redirectHost: '127.0.0.1:33418',
    });
    expect(errorCode(await consent(viewer, p))).toBe('FORBIDDEN');
    expect(errorCode(await consent(ownerB, p))).toBe('TENANT_ACCESS_DENIED');
    expect(errorCode(await consent(owner, { ...p, scope: 'admin' }))).toBe('VALIDATION_FAILED');
    expect(
      errorCode(
        await consent(owner, { ...p, resource: 'https://evil.example/api/v1/companies/x/mcp' }),
      ),
    ).toBe('VALIDATION_FAILED');
    const denied = await consent(owner, p, 'deny').expect(200);
    expect((denied.body as { redirectTo: string }).redirectTo).toContain('error=access_denied');
  });

  it('issues audience-bound tokens whose scopes narrow the visible tools', async () => {
    const { code, to } = await codeFor(owner, A);
    expect(to.searchParams.get('state')).toBe('xyz');
    expect(to.searchParams.get('iss')).toBe(`${ORIGIN}/api/v1/oauth`);
    // Wrong verifier burns the code (single use) and fails.
    expect((await exchange(code, pkce().verifier).expect(400)).body).toMatchObject({
      error: 'invalid_grant',
    });
    const read = await tokensFor(owner, A);
    expect(read.scope).toBe('mcp:tools:read');
    const readTools = toolNames(await mcp(A, read.access_token).expect(200));
    expect(readTools).toContain('knowledge_search');
    expect(readTools).not.toContain('knowledge_add_note');
    expect(readTools).not.toContain('ads_set_daily_budget');

    const write = await tokensFor(owner, A, 'mcp:tools:read mcp:tools:write');
    const writeTools = toolNames(await mcp(A, write.access_token).expect(200));
    expect(writeTools).toContain('knowledge_add_note');
    expect(writeTools).toContain('ads_set_daily_budget');

    // Audience: a token for company A is rejected on company B's endpoint.
    expect(errorCode(await mcp(B, read.access_token))).toBe('TENANT_ACCESS_DENIED');
    // Bearer tokens only work on the MCP endpoint, never on the rest of the API.
    await request(server)
      .get(`/api/v1/companies/${A.id}/campaigns`)
      .set('authorization', `Bearer ${read.access_token}`)
      .expect(401);
    const invalid = await mcp(A, 'x'.repeat(43)).expect(401);
    expect(invalid.headers['www-authenticate']).toContain('error="invalid_token"');
  });

  it('rotates refresh tokens and revokes the grant on reuse or code replay', async () => {
    const t1 = await tokensFor(owner, A);
    const t2 = (await refresh(t1.refresh_token).expect(200)).body as {
      access_token: string;
      refresh_token: string;
    };
    await mcp(A, t2.access_token).expect(200);
    await mcp(A, t1.access_token).expect(200); // old access token lives until expiry…
    expect((await refresh(t1.refresh_token).expect(400)).body).toMatchObject({
      error: 'invalid_grant',
    });
    // …until reuse of a rotated refresh token revokes the whole family.
    await mcp(A, t1.access_token).expect(401);
    await mcp(A, t2.access_token).expect(401);
    await refresh(t2.refresh_token).expect(400);

    const { code, verifier } = await codeFor(owner, A);
    const ok = (await exchange(code, verifier).expect(200)).body as { access_token: string };
    await exchange(code, verifier).expect(400); // replay
    await mcp(A, ok.access_token).expect(401);

    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*) n FROM audit_events WHERE company_id=$1 AND action='oauth.refresh_reuse'`,
      [A.id],
    );
    expect(Number(rows[0]?.n)).toBeGreaterThan(0);
  });

  it('refuses scope escalation on refresh and supports revocation and connected-app management', async () => {
    const t = await tokensFor(owner, A);
    expect(
      (await refresh(t.refresh_token).send({ scope: 'mcp:tools:write' }).expect(400)).body,
    ).toMatchObject({ error: 'invalid_scope' });

    const r = await tokensFor(owner, A);
    await request(server)
      .post('/api/v1/oauth/revoke')
      .type('form')
      .send({ token: r.access_token, client_id: clientId })
      .expect(200);
    await mcp(A, r.access_token).expect(401);
    await request(server)
      .post('/api/v1/oauth/revoke')
      .type('form')
      .send({ token: 'unknown' })
      .expect(200);

    const g = await tokensFor(owner, A);
    const grants = (await owner.agent.get('/api/v1/oauth/grants').expect(200)).body as {
      data: OAuthGrantView[];
    };
    const mine = grants.data.find((x) => x.companyId === A.id);
    expect(mine).toMatchObject({ clientName: 'Desktop MCP client', companyName: 'OAuth Alpha' });
    // Another user cannot revoke it.
    await ownerB.agent
      .delete(`/api/v1/oauth/grants/${mine?.familyId ?? ''}`)
      .set('x-csrf-token', ownerB.csrf)
      .expect(404);
    for (const grant of grants.data)
      await owner.agent
        .delete(`/api/v1/oauth/grants/${grant.familyId}`)
        .set('x-csrf-token', owner.csrf)
        .expect(204);
    await mcp(A, g.access_token).expect(401);
  });

  it('keeps tokens and codes unreadable to the app role without a presented secret (RLS)', async () => {
    await tokensFor(owner, A);
    const db = app.get(Db);
    const [tokens, codes] = await db.tx({}, async (tx) => [
      await tx.select().from(oauthTokens),
      await tx.select().from(oauthCodes),
    ]);
    expect(tokens).toHaveLength(0);
    expect(codes).toHaveLength(0);
    // Another user's context sees none of the owner's grants.
    const other = await db.tx({ userId: ownerB.id }, (tx) => tx.select().from(oauthTokens));
    expect(other.every((t) => t.userId === ownerB.id)).toBe(true);
  });

  it('stops issuing tokens once the user loses access to the company', async () => {
    const member = await registerUser(server, 'oa-member');
    await addMember(owner, A.id, member.email, 'marketer');
    const t = await tokensFor(member, A);
    await mcp(A, t.access_token).expect(200);
    const { rows } = await pool.query<{ id: string }>(
      'SELECT m.id FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email=$1',
      [member.email],
    );
    await owner.agent
      .delete(`/api/v1/companies/${A.id}/members/${rows[0]?.id ?? ''}`)
      .set('x-csrf-token', owner.csrf);
    await pool.query('DELETE FROM memberships WHERE id=$1', [rows[0]?.id]);
    expect(errorCode(await mcp(A, t.access_token))).toBe('TENANT_ACCESS_DENIED');
    expect((await refresh(t.refresh_token).expect(400)).body).toMatchObject({
      error: 'invalid_grant',
    });
  });
});
