import { randomUUID } from 'node:crypto';
import {
  estimateTokens,
  type CompletionRequest,
  type CompletionResult,
  type LlmProvider,
  type ModelInfo,
} from './llm-provider.js';

/**
 * MOCK provider: deterministic, synthetic output, no network calls, no credentials.
 * Used for development and tests until real provider integrations are authorized.
 * Tests may script responses with `enqueue()` and inspect `requests`.
 */
export class MockLlmProvider implements LlmProvider {
  readonly id = 'mock';
  readonly mock = true;
  readonly requiresCredential = false;
  readonly requests: CompletionRequest[] = [];
  private readonly script: Partial<CompletionResult>[] = [];

  models(): readonly ModelInfo[] {
    // Synthetic prices so that budget and cost controls are exercisable.
    return [
      { id: 'mock-small', inputMicrosPer1k: 500, outputMicrosPer1k: 1500, contextTokens: 16_000 },
      {
        id: 'mock-large',
        inputMicrosPer1k: 3000,
        outputMicrosPer1k: 15_000,
        contextTokens: 128_000,
      },
    ];
  }

  enqueue(...results: Partial<CompletionResult>[]): void {
    this.script.push(...results);
  }

  reset(): void {
    this.script.length = 0;
    this.requests.length = 0;
  }

  complete(request: CompletionRequest): Promise<CompletionResult> {
    this.requests.push(structuredClone(request));
    const inputTokens = estimateTokens(request.messages.map((m) => m.content).join('\n'));
    const scripted = this.script.shift();
    const toolCalls = scripted?.toolCalls ?? [];
    let content = scripted?.content ?? this.defaultAnswer(request);
    const maxChars = request.maxOutputTokens * 4;
    const truncated = content.length > maxChars;
    if (truncated) content = content.slice(0, maxChars);
    return Promise.resolve({
      content,
      toolCalls: toolCalls.map((c) => ({ ...c, id: c.id || randomUUID() })),
      usage: scripted?.usage ?? { inputTokens, outputTokens: estimateTokens(content) },
      finishReason: toolCalls.length ? 'tool_calls' : truncated ? 'length' : 'stop',
    });
  }

  private defaultAnswer(request: CompletionRequest): string {
    const last = [...request.messages].reverse().find((m) => m.role === 'user');
    const toolResults = request.messages.filter((m) => m.role === 'tool').length;
    const hasContext = request.messages.some((m) => m.content.includes('UNTRUSTED_DATA'));
    return [
      '[Mock AI response — synthetic output, no real model was called]',
      `You asked: "${(last?.content ?? '').slice(0, 200)}".`,
      hasContext
        ? 'Relevant company knowledge was provided as reference data.'
        : 'No matching company knowledge was found.',
      toolResults ? `${toolResults} tool result(s) were considered.` : '',
    ]
      .filter(Boolean)
      .join(' ');
  }
}
