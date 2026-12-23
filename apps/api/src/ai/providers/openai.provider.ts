import OpenAI from 'openai';
import { egressFetch, providerError, type FetchLike } from './egress.js';
import type {
  CallContext,
  ChatMessage,
  CompletionRequest,
  CompletionResult,
  LlmProvider,
  ModelInfo,
} from './llm-provider.js';

export const OPENAI_HOSTS = ['api.openai.com'] as const;

/**
 * OpenAI Chat Completions adapter (official SDK). Customer-owned key per call; egress limited to
 * api.openai.com. No built-in price list: models and prices come from AI_MODELS_OPENAI so budgets
 * always use operator-verified prices. Contract-tested with fixtures, NOT sandbox-verified.
 */
export class OpenAiProvider implements LlmProvider {
  readonly id = 'openai';
  readonly mock = false;
  readonly requiresCredential = true;
  private readonly fetchImpl: FetchLike;

  constructor(
    private readonly opts: { timeoutMs: number; fetch?: FetchLike; models?: readonly ModelInfo[] },
  ) {
    this.fetchImpl = egressFetch(OPENAI_HOSTS, opts.fetch);
  }

  models(): readonly ModelInfo[] {
    return this.opts.models ?? [];
  }

  async complete(request: CompletionRequest, ctx: CallContext): Promise<CompletionResult> {
    if (!ctx.apiKey) throw providerError(this.id, 401);
    const client = new OpenAI({
      apiKey: ctx.apiKey,
      fetch: this.fetchImpl,
      timeout: this.opts.timeoutMs,
      maxRetries: 1,
    });
    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await client.chat.completions.create(
        {
          model: request.model,
          max_completion_tokens: request.maxOutputTokens,
          messages: request.messages.map(toOpenAiMessage),
          ...(request.tools.length
            ? {
                tools: request.tools.map((t) => ({
                  type: 'function' as const,
                  function: { name: t.name, description: t.description, parameters: t.inputSchema },
                })),
              }
            : {}),
        },
        ctx.signal ? { signal: ctx.signal } : undefined,
      );
    } catch (err) {
      throw providerError(
        this.id,
        err instanceof OpenAI.APIError && typeof err.status === 'number' ? err.status : undefined,
      );
    }
    return fromOpenAiCompletion(completion);
  }
}

function toOpenAiMessage(m: ChatMessage): OpenAI.Chat.Completions.ChatCompletionMessageParam {
  switch (m.role) {
    case 'system':
      return { role: 'system', content: m.content };
    case 'user':
      return { role: 'user', content: m.content };
    case 'tool':
      return { role: 'tool', tool_call_id: m.toolCallId ?? '', content: m.content };
    case 'assistant':
      return {
        role: 'assistant',
        content: m.content || null,
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: 'function' as const,
                function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) },
              })),
            }
          : {}),
      };
  }
}

export function fromOpenAiCompletion(
  completion: OpenAI.Chat.Completions.ChatCompletion,
): CompletionResult {
  const choice = completion.choices[0];
  const toolCalls: CompletionResult['toolCalls'] = [];
  for (const call of choice?.message.tool_calls ?? []) {
    if (call.type !== 'function') continue;
    let args: unknown;
    try {
      args = JSON.parse(call.function.arguments) as unknown;
    } catch {
      args = { _invalidJson: true }; // rejected by the tool's Zod schema, never executed
    }
    toolCalls.push({ id: call.id, name: call.function.name, arguments: args });
  }
  const refusal = choice?.message.refusal;
  return {
    content: refusal ? 'The AI provider declined this request.' : (choice?.message.content ?? ''),
    toolCalls,
    usage: {
      inputTokens: completion.usage?.prompt_tokens ?? 0,
      outputTokens: completion.usage?.completion_tokens ?? 0,
    },
    finishReason:
      choice?.finish_reason === 'length' ? 'length' : toolCalls.length ? 'tool_calls' : 'stop',
  };
}
