import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessionResponse } from '@amos/shared';
import { createApp } from '../src/bootstrap.js';
import { addMember, createCompany, PASSWORD, registerUser, type TestUser } from './helpers.js';

describe('MCP endpoint (official SDK client over Streamable HTTP)', () => {
  let app: INestApplication;
  let base: string;
  let http: Server;
  let owner: TestUser;
  let creative: { cookie: string; csrf: string };
  let company: { id: string };

  async function session(email: string) {
    const res = await request(base).post('/api/v1/auth/login').send({ email, password: PASSWORD });
    return {
      cookie: String(res.headers['set-cookie']).split(';')[0] ?? '',
      csrf: (res.body as SessionResponse).csrfToken,
    };
  }

  async function connect(companyId: string, s: { cookie: string; csrf: string }) {
    const transport = new StreamableHTTPClientTransport(
      new URL(`${base}/api/v1/companies/${companyId}/mcp`),
      {
        requestInit: { headers: { cookie: s.cookie, 'x-csrf-token': s.csrf } },
      },
    );
    const client = new Client({ name: 'amos-test', version: '1.0.0' });
    await client.connect(transport);
    return client;
  }

  beforeAll(async () => {
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    http = app.getHttpServer() as Server;
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    owner = await registerUser(http, 'mcp-owner');
    company = await createCompany(owner);
    const c = await registerUser(http, 'mcp-creative');
    await addMember(owner, company.id, c.email, 'creative');
    creative = await session(c.email);
    await owner.agent
      .post(`/api/v1/companies/${company.id}/knowledge/documents`)
      .set('x-csrf-token', owner.csrf)
      .send({ title: 'Brand voice', content: 'Our brand voice is warm and concise.' });
  });
  afterAll(async () => {
    await app.close();
  });

  it('lists only the tools the caller is permitted to use', async () => {
    const ownerClient = await connect(company.id, await session(owner.email));
    const ownerTools = (await ownerClient.listTools()).tools.map((t) => t.name).sort();
    expect(ownerTools).toEqual([
      'ads_create_ad',
      'ads_create_ad_set',
      'ads_set_campaign_status',
      'ads_set_daily_budget',
      'brand_check_text',
      'campaign_launch',
      'company_get_profile',
      'knowledge_add_note',
      'knowledge_delete_document',
      'knowledge_search',
      'research_list_competitors',
      'strategy_kpis_for_objective',
    ]);
    const creativeClient = await connect(company.id, creative);
    expect((await creativeClient.listTools()).tools.map((t) => t.name).sort()).toEqual([
      'brand_check_text',
      'company_get_profile',
      'knowledge_search',
      'research_list_competitors',
      'strategy_kpis_for_objective',
    ]);
    await ownerClient.close();
    await creativeClient.close();
  });

  it('executes permitted tools through the policy layer', async () => {
    const client = await connect(company.id, await session(owner.email));
    const search = await client.callTool({
      name: 'knowledge_search',
      arguments: { query: 'brand voice' },
    });
    expect(JSON.stringify(search.content)).toContain('warm and concise');
    const note = await client.callTool({
      name: 'knowledge_add_note',
      arguments: { title: 'n', content: 'c' },
    });
    expect(JSON.stringify(note.content)).toContain('approval_required');
    await client.close();
  });

  it('rejects unauthenticated, CSRF-less and cross-tenant MCP access', async () => {
    const url = `/api/v1/companies/${company.id}/mcp`;
    const init = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'x', version: '1' },
      },
    };
    expect((await request(base).post(url).send(init)).status).toBe(401);
    const s = await session(owner.email);
    expect((await request(base).post(url).set('cookie', s.cookie).send(init)).status).toBe(403);
    const outsider = await registerUser(http, 'mcp-outsider');
    expect(
      (await outsider.agent.post(url).set('x-csrf-token', outsider.csrf).send(init)).status,
    ).toBe(403);
  });
});
