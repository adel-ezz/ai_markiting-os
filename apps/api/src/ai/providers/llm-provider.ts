/**
 * Provider-independent LLM contract (ADR-0006). Adapters translate to a vendor API; nothing outside
 * `ai/providers` may depend on vendor types.
 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** Tool name for role "tool". */
  name?: string;
  /** Role "tool": id of the call this result answers (required by real provider APIs). */
  toolCallId?: string;
  /** Role "assistant": tool calls the model made in this turn. */
  toolCalls?: ToolCall[];
  /**
   * Role "assistant": provider-native content returned by the same provider (e.g. thinking
   * blocks) that must be replayed unchanged within a tool loop. Never persisted.
   */
  raw?: unknown;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface CompletionRequest {
  model: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  maxOutputTokens: number;
}

export interface CompletionResult {
  content: string;
  toolCalls: ToolCall[];
  usage: { inputTokens: number; outputTokens: number };
  finishReason: 'stop' | 'tool_calls' | 'length';
  /** Provider-native assistant content to replay on the next step of a tool loop. */
  raw?: unknown;
}

/** Per-call inputs that are not part of the prompt. */
export interface CallContext {
  /** Customer-owned API key, decrypted from the vault for this call only. */
  apiKey?: string;
  signal?: AbortSignal;
}

export interface ModelInfo {
  id: string;
  /** Price in micro-USD per 1,000 tokens. */
  inputMicrosPer1k: number;
  outputMicrosPer1k: number;
  contextTokens: number;
}

export interface LlmProvider {
  readonly id: string;
  /** True for providers that return synthetic output (must be labelled as such to users). */
  readonly mock: boolean;
  /** True when the provider needs a customer-owned API key from the vault. */
  readonly requiresCredential: boolean;
  models(): readonly ModelInfo[];
  complete(request: CompletionRequest, ctx: CallContext): Promise<CompletionResult>;
}

/** Conservative token estimate (~4 chars/token) used for budget pre-checks. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function costMicros(model: ModelInfo, inputTokens: number, outputTokens: number): number {
  return Math.ceil(
    (inputTokens * model.inputMicrosPer1k + outputTokens * model.outputMicrosPer1k) / 1000,
  );
}
