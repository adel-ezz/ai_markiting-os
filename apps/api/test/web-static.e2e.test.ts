import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers.js';

describe('Phase 14: single-origin install serves the web build', () => {
  let app: INestApplication;
  let server: App;

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amos-web-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>AMOS</title>');
    writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1);');
    writeFileSync(join(dir, '.env'), 'SECRET=1');
    const saved = process.env['WEB_DIST_DIR'];
    process.env['WEB_DIST_DIR'] = dir;
    ({ app, server } = await createTestApp());
    if (saved === undefined) delete process.env['WEB_DIST_DIR'];
    else process.env['WEB_DIST_DIR'] = saved;
  });
  afterAll(async () => {
    await app.close();
  });

  it('serves index.html with security headers and revalidation', async () => {
    const res = await request(server).get('/').expect(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  it('caches hashed bundles as immutable', async () => {
    const res = await request(server).get('/assets/app-abc123.js').expect(200);
    expect(res.headers['cache-control']).toContain('immutable');
  });

  it('never serves dotfiles or paths outside the build, and keeps the API working', async () => {
    for (const path of [
      '/.env',
      '/%2e%2e/package.json',
      '/assets/../../etc/passwd',
      '/missing.js',
    ]) {
      const res = await request(server).get(path);
      expect(res.status, path).toBe(404);
      expect(res.headers['content-type'], path).toContain('application/json');
    }
    await request(server).get('/api/v1/health').expect(200);
  });
});
