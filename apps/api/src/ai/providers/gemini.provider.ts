import { randomUUID } from 'node:crypto';
import { AppException } from '../../common/errors/app.exception.js';
import { egressFetch, providerError, type FetchLike } from './egress.js';
import type {
  CallContext,
  ChatMessage,
  CompletionRequest,
  CompletionResult,
  LlmProvider,
  ModelInfo,
} from './llm-provider.js';

export const GEMINI_HOSTS = ['generativelanguage.googleapis.com'] as const;
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: { id?: string; name: string; args?: unknown };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
}
interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}
export interface GeminiResponse {
  candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

/**
 * Google Gemini API adapter over the documented REST endpoint (generateContent). The official
 * SDK is not used because it pulls in google-auth-library, protobufjs and ws for features this
 * adapter does not need (ADR-0023). Key sent in the x-goog-api-key header, never in the URL.
 * Prices come from AI_MODELS_GEMINI. Contract-tested with fixtures, NOT sandbox-verified.
 */
export class GeminiProvider implements LlmProvider {
  readonly id = 'gemini';
  readonly mock = false;
  readonly requiresCredential = true;
  private readonly fetchImpl: FetchLike;

  constructor(
    private readonly opts: { timeoutMs: number; fetch?: FetchLike; models?: readonly ModelInfo[] },
  ) {
    this.fetchImpl = egressFetch(GEMINI_HOSTS, opts.fetch);
  }

  models(): readonly ModelInfo[] {
    return this.opts.models ?? [];
  }

  async complete(request: CompletionRequest, ctx: CallContext): Promise<CompletionResult> {
    if (!ctx.apiKey) throw providerError(this.id, 401);
    if (!/^[a-z0-9.-]+$/i.test(request.model)) throw providerError(this.id, 400);
    const system = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const body = {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: toGeminiContents(request.messages),
      ...(request.tools.length
        ? {
            tools: [
              {
                functionDeclarations: request.tools.map((t) => ({
                  name: t.name,
                  description: t.description,
                  parameters: toGeminiSchema(t.inputSchema),
                })),
              },
            ],
          }
        : {}),
      generationConfig: { maxOutputTokens: request.maxOutputTokens },
    };
    const signal = ctx.signal
      ? AbortSignal.any([ctx.signal, AbortSignal.timeout(this.opts.timeoutMs)])
      : AbortSignal.timeout(this.opts.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(`${BASE}/${request.model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': ctx.apiKey },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (err instanceof AppException) throw err;
      throw providerError(this.id, undefined);
    }
    if (!res.ok) throw providerError(this.id, res.status);
    return fromGeminiResponse((await res.json()) as GeminiResponse);
  }
}

function toGeminiContents(messages: ChatMessage[]): GeminiContent[] {
  const out: GeminiContent[] = [];
  const push = (role: GeminiContent['role'], parts: GeminiPart[]) => {
    const last = out.at(-1);
    if (last?.role === role) last.parts.push(...parts);
    else out.push({ role, parts });
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      push('user', [
        {
          functionResponse: {
            ...(m.toolCallId ? { id: m.toolCallId } : {}),
            name: m.name ?? 'tool',
            response: { result: m.content },
          },
        },
      ]);
    } else if (m.role === 'assistant') {
      if (Array.isArray(m.raw)) push('model', m.raw as GeminiPart[]);
      else {
        const parts: GeminiPart[] = m.content ? [{ text: m.content }] : [];
        for (const c of m.toolCalls ?? [])
          parts.push({ functionCall: { id: c.id, name: c.name, args: c.arguments ?? {} } });
        push('model', parts);
      }
    } else push('user', [{ text: m.content }]);
  }
  return out;
}

/** Gemini accepts an OpenAPI subset: drop JSON-Schema keywords it rejects. */
export function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === '$schema' || k === 'additionalProperties' || k === '$id') continue;
    out[k] = toGeminiSchema(v);
  }
  return out;
}

export function fromGeminiResponse(res: GeminiResponse): CompletionResult {
  const candidate = res.candidates?.[0];
  const parts = candidate?.content?.parts ?? [];
  const text: string[] = [];
  const toolCalls: CompletionResult['toolCalls'] = [];
  for (const p of parts) {
    if (p.functionCall)
      toolCalls.push({
        id: p.functionCall.id ?? randomUUID(),
        name: p.functionCall.name,
        arguments: p.functionCall.args ?? {},
      });
    else if (p.text && !p.thought) text.push(p.text);
  }
  const blocked =
    !!res.promptFeedback?.blockReason ||
    candidate?.finishReason === 'SAFETY' ||
    candidate?.finishReason === 'PROHIBITED_CONTENT';
  const u = res.usageMetadata;
  return {
    content: blocked ? 'The AI provider declined this request.' : text.join(''),
    toolCalls: blocked ? [] : toolCalls,
    usage: {
      inputTokens: u?.promptTokenCount ?? 0,
      outputTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
    },
    finishReason:
      candidate?.finishReason === 'MAX_TOKENS'
        ? 'length'
        : toolCalls.length && !blocked
          ? 'tool_calls'
          : 'stop',
    raw: parts,
  };
}
