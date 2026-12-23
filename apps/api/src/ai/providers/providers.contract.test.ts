import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AnthropicProvider } from './anthropic.provider.js';
import { egressFetch, parseModelCatalog, type FetchLike } from './egress.js';
import { GeminiProvider, toGeminiSchema } from './gemini.provider.js';
import type { CompletionRequest } from './llm-provider.js';
import { OpenAiProvider } from './openai.provider.js';

/**
 * Contract tests for the real AI provider adapters. Fixtures follow each vendor's documented
 * response format; they were NOT recorded from live traffic, so these tests prove request/response
 * mapping, credential handling and egress control — not live compatibility (sandbox-verification
 * is an owner action, see docs/INTEGRATIONS.md).
 */
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');

interface Captured {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function fakeFetch(responses: { status?: number; body: string }[]) {
  const calls: Captured[] = [];
  const impl: FetchLike = (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const next = responses.shift() ?? { body: '{}' };
    return req.text().then((text) => {
      calls.push({
        url: req.url,
        headers: req.headers,
        body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
      });
      return new Response(next.body, {
        status: next.status ?? 200,
        headers: { 'content-type': 'application/json', 'request-id': 'req_fixture' },
      });
    });
  };
  return { calls, impl };
}

const KEY = 'sk-test-customer-owned-key';
const request: CompletionRequest = {
  model: 'fixture-model',
  maxOutputTokens: 512,
  tools: [
    {
      name: 'campaigns_list',
      description: 'List campaigns',
      inputSchema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: { status: { type: 'string' } },
        additionalProperties: false,
      },
    },
  ],
  messages: [
    { role: 'system', content: 'You are the marketing assistant.' },
    { role: 'user', content: 'Which campaigns are active?' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'call_prev', name: 'campaigns_list', arguments: { status: 'active' } }],
    },
    { role: 'tool', name: 'campaigns_list', toolCallId: 'call_prev', content: '{"total":2}' },
    { role: 'user', content: 'Summarise.' },
  ],
};

describe('AnthropicProvider (contract)', () => {
  it('sends the customer key as a bearer credential to api.anthropic.com and pairs tool results with tool_use ids', async () => {
    const f = fakeFetch([{ body: fixture('anthropic-tool-use') }]);
    const p = new AnthropicProvider({ timeoutMs: 5_000, fetch: f.impl });
    const result = await p.complete({ ...request, model: 'claude-opus-5-5' }, { apiKey: KEY });
    const call = f.calls[0];
    expect(call?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(call?.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(call?.url).not.toContain(KEY);
    expect(call?.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 512,
      system: 'You are the marketing assistant.',
    });
    const messages = call?.body.messages as { role: string; content: unknown[] }[];
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[1]?.content).toEqual([
      { type: 'tool_use', id: 'call_prev', name: 'campaigns_list', input: { status: 'active' } },
    ]);
    expect(messages[2]?.content[0]).toEqual({
      type: 'tool_result',
      tool_use_id: 'call_prev',
      content: '{"total":2}',
    });
    expect(result).toMatchObject({
      content: 'Let me look up the campaigns.',
      toolCalls: [
        { id: 'toolu_fixture_01', name: 'campaigns_list', arguments: { status: 'active' } },
      ],
      usage: { inputTokens: 912, outputTokens: 64 },
      finishReason: 'tool_calls',
    });
    // Provider-native blocks (incl. thinking) are kept for replay within the tool loop.
    expect(Array.isArray(result.raw)).toBe(true);
  });

  it('replays raw assistant blocks unchanged and maps refusals to a safe message', async () => {
    const first = fakeFetch([{ body: fixture('anthropic-tool-use') }]);
    const p1 = new AnthropicProvider({ timeoutMs: 5_000, fetch: first.impl });
    const step = await p1.complete({ ...request, model: 'claude-opus-5-5' }, { apiKey: KEY });
    const f = fakeFetch([{ body: fixture('anthropic-refusal') }]);
    const p = new AnthropicProvider({ timeoutMs: 5_000, fetch: f.impl });
    const result = await p.complete(
      {
        ...request,
        model: 'claude-opus-5-5',
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: step.content, toolCalls: step.toolCalls, raw: step.raw },
        ],
      },
      { apiKey: KEY },
    );
    const messages = f.calls[0]?.body.messages as { content: { type: string }[] }[];
    expect(messages[1]?.content.map((b) => b.type)).toEqual(['thinking', 'text', 'tool_use']);
    expect(result).toMatchObject({
      content: 'The AI provider declined this request.',
      toolCalls: [],
      finishReason: 'stop',
    });
  });

  it('maps a 401 to a stable error without leaking the response body', async () => {
    const f = fakeFetch([
      {
        status: 401,
        body: '{"type":"error","error":{"type":"authentication_error","message":"secret detail"}}',
      },
    ]);
    const p = new AnthropicProvider({ timeoutMs: 5_000, fetch: f.impl });
    await expect(p.complete(request, { apiKey: KEY })).rejects.toMatchObject({
      code: 'AI_PROVIDER_UNAVAILABLE',
      message: 'The anthropic API rejected the configured credential.',
    });
  });

  it('refuses to call without a customer key', async () => {
    const f = fakeFetch([]);
    const p = new AnthropicProvider({ timeoutMs: 5_000, fetch: f.impl });
    await expect(p.complete(request, {})).rejects.toMatchObject({
      code: 'AI_PROVIDER_UNAVAILABLE',
    });
    expect(f.calls).toHaveLength(0);
  });
});

describe('OpenAiProvider (contract)', () => {
  it('sends a bearer key to api.openai.com and maps function tool calls', async () => {
    const f = fakeFetch([{ body: fixture('openai-tool-call') }]);
    const p = new OpenAiProvider({ timeoutMs: 5_000, fetch: f.impl });
    const result = await p.complete(request, { apiKey: KEY });
    const call = f.calls[0];
    expect(call?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(call?.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(call?.body).toMatchObject({ model: 'fixture-model', max_completion_tokens: 512 });
    const messages = call?.body.messages as Record<string, unknown>[];
    expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
    expect(messages[2]).toMatchObject({
      tool_calls: [
        {
          id: 'call_prev',
          type: 'function',
          function: { name: 'campaigns_list', arguments: '{"status":"active"}' },
        },
      ],
    });
    expect(messages[3]).toEqual({
      role: 'tool',
      tool_call_id: 'call_prev',
      content: '{"total":2}',
    });
    expect(result).toMatchObject({
      toolCalls: [
        { id: 'call_fixture_01', name: 'campaigns_list', arguments: { status: 'active' } },
      ],
      usage: { inputTokens: 640, outputTokens: 22 },
      finishReason: 'tool_calls',
    });
  });

  it('maps plain text completions and has no price list unless configured', async () => {
    const f = fakeFetch([{ body: fixture('openai-text') }]);
    const p = new OpenAiProvider({ timeoutMs: 5_000, fetch: f.impl });
    expect(p.models()).toEqual([]);
    expect(await p.complete({ ...request, tools: [] }, { apiKey: KEY })).toMatchObject({
      content: 'Two campaigns are active.',
      finishReason: 'stop',
      usage: { inputTokens: 700, outputTokens: 9 },
    });
    expect(f.calls[0]?.body.tools).toBeUndefined();
  });

  it('maps rate limiting to a stable error', async () => {
    const f = fakeFetch([
      { status: 429, body: '{"error":{"message":"quota"}}' },
      { status: 429, body: '{"error":{"message":"quota"}}' },
    ]);
    const p = new OpenAiProvider({ timeoutMs: 5_000, fetch: f.impl });
    await expect(p.complete(request, { apiKey: KEY })).rejects.toMatchObject({
      message: 'The openai API rate limit or quota was reached.',
    });
  });
});

describe('GeminiProvider (contract)', () => {
  it('sends the key in a header (not the URL), strips unsupported schema keywords and maps function calls', async () => {
    const f = fakeFetch([{ body: fixture('gemini-function-call') }]);
    const p = new GeminiProvider({ timeoutMs: 5_000, fetch: f.impl });
    const result = await p.complete({ ...request, model: 'gemini-fixture' }, { apiKey: KEY });
    const call = f.calls[0];
    expect(call?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-fixture:generateContent',
    );
    expect(call?.headers.get('x-goog-api-key')).toBe(KEY);
    expect(call?.url).not.toContain(KEY);
    expect(call?.body).toMatchObject({
      systemInstruction: { parts: [{ text: 'You are the marketing assistant.' }] },
      generationConfig: { maxOutputTokens: 512 },
    });
    const contents = call?.body.contents as { role: string; parts: Record<string, unknown>[] }[];
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(contents[2]?.parts[0]).toEqual({
      functionResponse: {
        id: 'call_prev',
        name: 'campaigns_list',
        response: { result: '{"total":2}' },
      },
    });
    const decl = (call?.body.tools as { functionDeclarations: { parameters: object }[] }[])[0]
      ?.functionDeclarations[0];
    expect(decl?.parameters).toEqual({
      type: 'object',
      properties: { status: { type: 'string' } },
    });
    expect(result).toMatchObject({
      content: '',
      toolCalls: [{ id: 'fc_fixture_01', name: 'campaigns_list', arguments: { status: 'active' } }],
      usage: { inputTokens: 590, outputTokens: 48 },
      finishReason: 'tool_calls',
    });
  });

  it('maps a blocked prompt to a safe message and rejects path-injecting model ids', async () => {
    const f = fakeFetch([{ body: fixture('gemini-blocked') }]);
    const p = new GeminiProvider({ timeoutMs: 5_000, fetch: f.impl });
    expect(await p.complete({ ...request, model: 'g' }, { apiKey: KEY })).toMatchObject({
      content: 'The AI provider declined this request.',
      toolCalls: [],
    });
    await expect(
      p.complete({ ...request, model: '../../other:generateContent?x=' }, { apiKey: KEY }),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_UNAVAILABLE' });
    expect(f.calls).toHaveLength(1);
  });

  it('strips JSON-schema keywords recursively', () => {
    expect(
      toGeminiSchema({
        $schema: 'x',
        type: 'object',
        properties: { a: { type: 'object', additionalProperties: false } },
      }),
    ).toEqual({ type: 'object', properties: { a: { type: 'object' } } });
  });
});

describe('egress allow-list', () => {
  it('refuses any host, scheme, port or userinfo outside the allow-list', async () => {
    const f = fakeFetch([{ body: '{}' }]);
    const fetchFn = egressFetch(['api.openai.com'], f.impl);
    for (const url of [
      'https://evil.example.com/v1',
      'http://api.openai.com/v1',
      'https://api.openai.com:8443/v1',
      'https://user:pw@api.openai.com/v1',
      'https://api.openai.com.evil.example/v1',
    ]) {
      await expect(fetchFn(url)).rejects.toMatchObject({ code: 'AI_PROVIDER_UNAVAILABLE' });
    }
    await fetchFn('https://api.openai.com/v1/models');
    expect(f.calls).toHaveLength(1);
  });

  it('parses operator model catalogs and rejects malformed entries', () => {
    expect(parseModelCatalog('m1:100:400:128000')).toEqual([
      { id: 'm1', inputMicrosPer1k: 100, outputMicrosPer1k: 400, contextTokens: 128000 },
    ]);
    expect(parseModelCatalog('')).toBeUndefined();
    expect(() => parseModelCatalog('m1:abc:1:1')).toThrow(/Invalid AI model catalog/);
  });
});
