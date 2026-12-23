import { describe, expect, it } from 'vitest';
import { AdApiError, AdHttp, defaultKind, TokenBucket, type FetchLike } from './ad-http.js';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function client(responses: (() => Response | Promise<Response>)[], sleeps: number[] = []) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchImpl: FetchLike = (input, init) => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init });
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    return Promise.resolve(next());
  };
  const http = new AdHttp({
    platform: 'test',
    hosts: ['api.example.test'],
    classify: (status, body) =>
      (body as { error?: string } | null)?.error === 'throttled'
        ? { kind: 'rate_limit', code: 'T' }
        : status >= 400
          ? { kind: defaultKind(status) }
          : null,
    fetch: fetchImpl,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0,
    ratePerSec: 1000,
  });
  return { http, calls };
}

describe('AdHttp', () => {
  it('refuses hosts outside the allow-list, plain http, ports and credentials', async () => {
    const { http, calls } = client([]);
    for (const url of [
      'https://evil.example.test/x',
      'http://api.example.test/x',
      'https://api.example.test:8443/x',
      'https://user:pw@api.example.test/x',
    ])
      await expect(http.get(url)).rejects.toMatchObject({ kind: 'egress' });
    expect(calls).toHaveLength(0);
  });

  it('never follows redirects and adds a timeout signal', async () => {
    const { http, calls } = client([() => json(200, { ok: true })]);
    await http.get('https://api.example.test/x', { query: { a: 1, b: undefined } });
    expect(calls[0]?.url).toBe('https://api.example.test/x?a=1');
    expect(calls[0]?.init?.redirect).toBe('error');
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('retries GET on 429 honouring Retry-After, then succeeds', async () => {
    const sleeps: number[] = [];
    const { http, calls } = client(
      [() => json(429, {}, { 'retry-after': '2' }), () => json(503, {}), () => json(200, { v: 1 })],
      sleeps,
    );
    await expect(http.get('https://api.example.test/x')).resolves.toEqual({ v: 1 });
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([2000, 1000]); // Retry-After, then 500·2^1 backoff
  });

  it('classifies errors carried in 200 bodies and caps Retry-After at 60s', async () => {
    const sleeps: number[] = [];
    const { http } = client(
      Array.from(
        { length: 4 },
        () => () => json(200, { error: 'throttled' }, { 'retry-after': '600' }),
      ),
      sleeps,
    );
    const err = await http.get('https://api.example.test/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdApiError);
    expect(err).toMatchObject({ kind: 'rate_limit', platformCode: 'T' });
    expect(sleeps).toEqual([60_000, 60_000, 60_000]);
  });

  it('does not retry non-idempotent POSTs unless marked safe', async () => {
    const a = client([() => json(503, {}), () => json(200, {})]);
    await expect(a.http.post('https://api.example.test/x', { json: {} })).rejects.toMatchObject({
      kind: 'transient',
    });
    expect(a.calls).toHaveLength(1);
    const b = client([() => json(503, {}), () => json(200, { ok: 1 })]);
    await expect(
      b.http.post('https://api.example.test/x', { json: {}, retrySafe: true }),
    ).resolves.toEqual({ ok: 1 });
  });

  it('does not retry auth or validation failures and never exposes the body', async () => {
    const { http, calls } = client([() => json(401, { secret: 'tok_123' })]);
    const err = (await http.get('https://api.example.test/x').catch((e: unknown) => e)) as Error;
    expect(err).toMatchObject({ kind: 'auth', status: 401 });
    expect(err.message).not.toContain('tok_123');
    expect(calls).toHaveLength(1);
  });

  it('treats network failures as transient and retries GET', async () => {
    const { http } = client([
      () => {
        throw new TypeError('fetch failed');
      },
      () => json(200, { ok: true }),
    ]);
    await expect(http.get('https://api.example.test/x')).resolves.toEqual({ ok: true });
  });

  it('sends JSON and form bodies with the right content type', async () => {
    const { http, calls } = client([() => json(200, {}), () => json(200, {})]);
    await http.post('https://api.example.test/j', { json: { a: 1 } });
    await http.post('https://api.example.test/f', { form: { a: 'b c' } });
    expect((calls[0]?.init?.headers as Record<string, string>)['content-type']).toBe(
      'application/json',
    );
    expect(calls[0]?.init?.body).toBe('{"a":1}');
    expect(calls[1]?.init?.body).toBe('a=b+c');
  });
});

describe('TokenBucket', () => {
  it('limits bursts per key and refills over time', async () => {
    let now = 0;
    const waits: number[] = [];
    const bucket = new TokenBucket(
      2,
      (ms) => {
        waits.push(ms);
        now += ms;
        return Promise.resolve();
      },
      () => now,
    );
    await bucket.take('a');
    await bucket.take('a');
    await bucket.take('b'); // separate key: no wait
    expect(waits).toEqual([]);
    await bucket.take('a');
    expect(waits).toEqual([500]);
  });
});
