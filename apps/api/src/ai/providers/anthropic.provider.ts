import Anthropic from '@anthropic-ai/sdk';
import { egressFetch, providerError, type FetchLike } from './egress.js';
import type {
  CallContext,
  ChatMessage,
  CompletionRequest,
  CompletionResult,
  LlmProvider,
  ModelInfo,
} from './llm-provider.js';

/** List prices (USD per 1M tokens → micro-USD per 1k) as published for first-party API use. */
const DEFAULT_MODELS: readonly ModelInfo[] = [
  {
    id: 'claude-opus-5-5',
    inputMicrosPer1k: 4_000,
    outputMicrosPer1k: 20_000,
    contextTokens: 1_000_000,
  },
  {
    id: 'claude-sonnet-5-5',
    inputMicrosPer1k: 2_000,
    outputMicrosPer1k: 10_000,
    contextTokens: 1_000_000,
  },
  {
    id: 'claude-haiku-5-5',
    inputMicrosPer1k: 100,
    outputMicrosPer1k: 500,
    contextTokens: 1_000_000,
  },
];

export const ANTHROPIC_HOSTS = ['api.anthropic.com'] as const;

/**
 * Anthropic Messages API adapter (official SDK). Customer-owned key per call; egress limited to
 * api.anthropic.com; provider-reported token usage drives budgets. Contract-tested with fixtures,
 * NOT sandbox-verified against the live API (docs/INTEGRATIONS.md).
 */
export class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic';
  readonly mock = false;
  readonly requiresCredential = true;
  private readonly fetchImpl: FetchLike;

  constructor(
    private readonly opts: { timeoutMs: number; fetch?: FetchLike; models?: readonly ModelInfo[] },
  ) {
    this.fetchImpl = egressFetch(ANTHROPIC_HOSTS, opts.fetch);
  }

  models(): readonly ModelInfo[] {
    return this.opts.models ?? DEFAULT_MODELS;
  }

  async complete(request: CompletionRequest, ctx: CallContext): Promise<CompletionResult> {
    if (!ctx.apiKey) throw providerError(this.id, 401);
    const client = new Anthropic({
      apiKey: ctx.apiKey,
      fetch: this.fetchImpl,
      timeout: this.opts.timeoutMs,
      maxRetries: 1,
    });
    const system = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    let message: Anthropic.Message;
    try {
      message = await client.messages.create(
        {
          model: request.model,
          max_tokens: request.maxOutputTokens,
          ...(system ? { system } : {}),
          messages: toAnthropicMessages(request.messages),
          ...(request.tools.length
            ? {
                tools: request.tools.map((t): Anthropic.Tool => ({
                  name: t.name,
                  description: t.description,
                  input_schema: { type: 'object', ...t.inputSchema },
                })),
              }
            : {}),
        },
        ctx.signal ? { signal: ctx.signal } : undefined,
      );
    } catch (err) {
      throw providerError(
        this.id,
        err instanceof Anthropic.APIError && typeof err.status === 'number'
          ? err.status
          : undefined,
      );
    }
    return fromAnthropicMessage(message);
  }
}

function toAnthropicMessages(messages: ChatMessage[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  const push = (role: 'user' | 'assistant', blocks: Anthropic.ContentBlockParam[]) => {
    const last = out.at(-1);
    // Consecutive tool results must share one user turn.
    if (last?.role === role && Array.isArray(last.content)) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.toolCallId ?? '', content: m.content }]);
    } else if (m.role === 'assistant') {
      if (Array.isArray(m.raw)) push('assistant', m.raw as Anthropic.ContentBlockParam[]);
      else {
        const blocks: Anthropic.ContentBlockParam[] = m.content
          ? [{ type: 'text', text: m.content }]
          : [];
        for (const c of m.toolCalls ?? [])
          blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.arguments ?? {} });
        push('assistant', blocks);
      }
    } else push('user', [{ type: 'text', text: m.content }]);
  }
  return out;
}

export function fromAnthropicMessage(message: Anthropic.Message): CompletionResult {
  const text: string[] = [];
  const toolCalls: CompletionResult['toolCalls'] = [];
  for (const block of message.content) {
    if (block.type === 'text') text.push(block.text);
    else if (block.type === 'tool_use')
      toolCalls.push({ id: block.id, name: block.name, arguments: block.input });
  }
  const u = message.usage;
  const inputTokens =
    u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  const refused = message.stop_reason === 'refusal';
  return {
    content: refused ? 'The AI provider declined this request.' : text.join('\n'),
    toolCalls: refused ? [] : toolCalls,
    usage: { inputTokens, outputTokens: u.output_tokens },
    finishReason:
      message.stop_reason === 'max_tokens'
        ? 'length'
        : toolCalls.length && !refused
          ? 'tool_calls'
          : 'stop',
    raw: message.content,
  };
}
