import { describe, expect, it } from 'vitest';
import { encodePng } from '../../common/media/png.js';
import type { FetchLike } from '../../ai/providers/egress.js';
import { parseMediaCatalog } from '../../ai/providers/media-catalog.js';
import { GeminiVideoProvider } from '../../video/providers/gemini-video.provider.js';
import { GeminiImageProvider } from './gemini-image.provider.js';
import { OpenAiImageProvider } from './openai-image.provider.js';

/** Contract tests against recorded request/response shapes; no network, no real keys. */
interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}
function stub(responder: (call: Call) => Response): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (input, init) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const call = {
      url: req.url,
      method: req.method,
      headers: new Headers(init?.headers ?? req.headers),
      body: typeof init?.body === 'string' ? init.body : await req.clone().text(),
    };
    calls.push(call);
    return responder(call);
  };
  return { fetch, calls };
}
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const png = encodePng(2, 2, () => [10, 20, 30]);
const imageReq = {
  model: 'gpt-image-1',
  prompt: 'A product photo',
  size: '1080x1350' as const,
  count: 2,
  palette: [],
};

describe('media catalog', () => {
  it('parses id:micros pairs and rejects bad input', () => {
    expect(parseMediaCatalog('gpt-image-1:40000,imagen-4:30000')).toEqual([
      { id: 'gpt-image-1', micros: 40000 },
      { id: 'imagen-4', micros: 30000 },
    ]);
    expect(() => parseMediaCatalog('bad id:1')).toThrow();
    expect(() => parseMediaCatalog('m:-5')).toThrow();
  });
});

describe('OpenAI image adapter', () => {
  const models = [{ id: 'gpt-image-1', microsPerImage: 40_000 }];
  it('sends the documented request and decodes b64 images', async () => {
    const s = stub(() =>
      json({ data: [{ b64_json: png.toString('base64') }, { b64_json: png.toString('base64') }] }),
    );
    const p = new OpenAiImageProvider({ timeoutMs: 5000, models, fetch: s.fetch });
    const out = await p.generate(imageReq, { apiKey: 'sk-test' });
    expect(out).toHaveLength(2);
    expect(out[0]?.bytes.subarray(1, 4).toString()).toBe('PNG');
    const call = s.calls[0];
    expect(call?.url).toBe('https://api.openai.com/v1/images/generations');
    expect(call?.headers.get('authorization')).toBe('Bearer sk-test');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      model: 'gpt-image-1',
      n: 2,
      size: '1024x1536',
      output_format: 'png',
    });
  });
  it('refuses to call without a company key and maps provider errors', async () => {
    const s = stub(() => json({ error: { message: 'bad key' } }, 401));
    const p = new OpenAiImageProvider({ timeoutMs: 5000, models, fetch: s.fetch });
    await expect(p.generate(imageReq)).rejects.toMatchObject({ code: 'AI_PROVIDER_UNAVAILABLE' });
    expect(s.calls).toHaveLength(0);
    await expect(p.generate(imageReq, { apiKey: 'sk-bad' })).rejects.toMatchObject({
      code: 'AI_PROVIDER_UNAVAILABLE',
    });
    expect(JSON.stringify(s.calls)).not.toContain('sk-bad"'); // key only in the header
  });
});

describe('Gemini (Imagen) image adapter', () => {
  const models = [{ id: 'imagen-4.0-generate-001', microsPerImage: 40_000 }];
  it('uses the predict endpoint with the key header, not the URL', async () => {
    const s = stub(() => json({ predictions: [{ bytesBase64Encoded: png.toString('base64') }] }));
    const p = new GeminiImageProvider({ timeoutMs: 5000, models, fetch: s.fetch });
    const out = await p.generate(
      { ...imageReq, model: 'imagen-4.0-generate-001', count: 1 },
      { apiKey: 'g-key' },
    );
    expect(out).toHaveLength(1);
    const call = s.calls[0];
    expect(call?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict',
    );
    expect(call?.url).not.toContain('g-key');
    expect(call?.headers.get('x-goog-api-key')).toBe('g-key');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      instances: [{ prompt: 'A product photo' }],
      parameters: { sampleCount: 1, aspectRatio: '3:4' },
    });
  });
  it('rejects a response without images', async () => {
    const s = stub(() => json({ predictions: [] }));
    const p = new GeminiImageProvider({ timeoutMs: 5000, models, fetch: s.fetch });
    await expect(
      p.generate({ ...imageReq, model: 'imagen-4.0-generate-001' }, { apiKey: 'k' }),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_UNAVAILABLE' });
  });
});

describe('Gemini (Veo) video adapter', () => {
  const models = [{ id: 'veo-3.0-generate-001', microsPerSecond: 100_000 }];
  const req = {
    model: 'veo-3.0-generate-001',
    prompt: 'Launch teaser',
    aspect: '9:16' as const,
    durationSec: 5,
    palette: [],
  };
  const make = (responder: (c: Call) => Response) => {
    const s = stub(responder);
    const p = new GeminiVideoProvider({
      timeoutMs: 5000,
      jobTimeoutMs: 60_000,
      models,
      fetch: s.fetch,
      sleep: () => Promise.resolve(),
    });
    return { s, p };
  };
  it('starts a long-running operation, polls it and downloads the sample', async () => {
    let polls = 0;
    const { s, p } = make((c) => {
      if (c.method === 'POST') return json({ name: 'models/veo-3.0-generate-001/operations/op1' });
      if (c.url.includes(':download')) return new Response(Buffer.from('MP4DATA'), { status: 200 });
      polls++;
      return json(
        polls < 2
          ? { name: 'x', done: false }
          : {
              done: true,
              response: {
                generateVideoResponse: {
                  generatedSamples: [
                    {
                      video: {
                        uri: 'https://generativelanguage.googleapis.com/v1beta/files/f1:download?alt=media',
                      },
                    },
                  ],
                },
              },
            },
      );
    });
    expect(p.billedSeconds(5)).toBe(6);
    const out = await p.generate(req, { apiKey: 'g-v' });
    expect(out).toEqual({ kind: 'video', bytes: Buffer.from('MP4DATA') });
    expect(s.calls[0]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/veo-3.0-generate-001:predictLongRunning',
    );
    expect(JSON.parse(s.calls[0]?.body ?? '{}')).toMatchObject({
      instances: [{ prompt: 'Launch teaser' }],
      parameters: { aspectRatio: '9:16', durationSeconds: 6 },
    });
    expect(s.calls[1]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/veo-3.0-generate-001/operations/op1',
    );
    expect(s.calls.every((c) => c.headers.get('x-goog-api-key') === 'g-v')).toBe(true);
    expect(s.calls.some((c) => c.url.includes('g-v'))).toBe(false);
  });
  it('refuses a download URI outside the allowed hosts', async () => {
    const { p } = make((c) =>
      c.method === 'POST'
        ? json({ name: 'operations/op2' })
        : json({
            done: true,
            response: {
              generateVideoResponse: {
                generatedSamples: [{ video: { uri: 'https://evil.example.com/v.mp4' } }],
              },
            },
          }),
    );
    await expect(p.generate(req, { apiKey: 'k' })).rejects.toBeDefined();
  });
  it('fails cleanly on an operation error and on unsupported aspects', async () => {
    const { p } = make((c) =>
      c.method === 'POST'
        ? json({ name: 'operations/op3' })
        : json({ done: true, error: { code: 3, message: 'blocked' } }),
    );
    await expect(p.generate(req, { apiKey: 'k' })).rejects.toMatchObject({
      code: 'AI_PROVIDER_UNAVAILABLE',
    });
    await expect(p.generate({ ...req, aspect: '1:1' }, { apiKey: 'k' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
});
