import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { healthResponseSchema, type ApiErrorBody } from '@amos/shared';
import { createApp } from '../src/bootstrap.js';

describe('API foundation (HTTP)', () => {
  let app: INestApplication;
  let server: App;

  beforeAll(async () => {
    process.env['NODE_ENV'] = 'test';
    app = await createApp();
    await app.init();
    server = app.getHttpServer() as App;
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/v1/health returns a valid health payload', async () => {
    const res = await request(server).get('/api/v1/health').expect(200);
    expect(healthResponseSchema.parse(res.body).status).toBe('ok');
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('GET /api/v1/health/ready reports database status', async () => {
    const res = await request(server).get('/api/v1/health/ready');
    const body = healthResponseSchema.parse(res.body);
    expect(['up', 'down', 'not_configured']).toContain(body.checks['database']);
    expect(res.status).toBe(body.status === 'ok' ? 200 : 503);
  });

  it('sets security headers and hides the framework', async () => {
    const res = await request(server).get('/api/v1/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeTruthy();
    expect(res.headers['cache-control']).toBe('no-store');
    // PP-10: HSTS for a year incl. subdomains (only honoured by browsers over HTTPS).
    expect(res.headers['strict-transport-security']).toMatch(/max-age=(\d{8,}).*includeSubDomains/);
    expect(
      Number(/max-age=(\d+)/.exec(res.headers['strict-transport-security'] as string)?.[1]),
    ).toBeGreaterThanOrEqual(31_536_000);
  });

  it('returns the standard error envelope for unknown routes', async () => {
    const res = await request(server).get('/api/v1/does-not-exist').expect(404);
    expect((res.body as ApiErrorBody).error.code).toBe('NOT_FOUND');
    expect((res.body as ApiErrorBody).error.requestId).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toMatch(/stack|at .*\.js/);
  });

  it('answers paths outside /api with the JSON envelope, not an HTML page', async () => {
    for (const path of ['/', '/WEB-INF/web.xml', '/index.php']) {
      const res = await request(server).get(path).expect(404);
      expect(res.headers['content-type']).toContain('application/json');
      expect((res.body as ApiErrorBody).error.code).toBe('NOT_FOUND');
    }
  });

  it('rejects oversized JSON bodies with PAYLOAD_TOO_LARGE', async () => {
    const big = JSON.stringify({ data: 'x'.repeat(1_100_000) });
    const res = await request(server)
      .post('/api/v1/health')
      .set('content-type', 'application/json')
      .send(big);
    expect(res.status).toBe(413);
    expect((res.body as ApiErrorBody).error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('rejects malformed JSON without leaking parser internals', async () => {
    const res = await request(server)
      .post('/api/v1/health')
      .set('content-type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect((res.body as ApiErrorBody).error.code).toBe('VALIDATION_FAILED');
  });

  it('ignores unsafe inbound request ids', async () => {
    const res = await request(server).get('/api/v1/health').set('x-request-id', '<script>');
    expect(res.headers['x-request-id']).not.toBe('<script>');
  });

  it('serves the OpenAPI document when swagger is enabled', async () => {
    const res = await request(server).get('/api/docs-json').expect(200);
    expect((res.body as { paths: Record<string, unknown> }).paths['/api/v1/health']).toBeDefined();
  });
});
