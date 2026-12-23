# ADR-0023: Real AI provider adapters behind the existing provider interface

- Status: accepted
- Date: 2026-12-15
- Phase: 13 (PP-14)

## Context

Phase 02 built a provider-independent orchestration layer with only `MockLlmProvider`. PP-14
requires real adapters that use customer-owned keys from the vault, provider-reported usage for
budgets, timeouts and an egress allow-list, without making any paid call during development.

## Decision

1. **Adapters:** `AnthropicProvider` (official `@anthropic-ai/sdk`), `OpenAiProvider` (official
   `openai` SDK, Chat Completions) and `GeminiProvider` (documented `generateContent` REST API with
   the `x-goog-api-key` header; no SDK added, the REST surface is small and stable). Each implements
   `LlmProvider.complete(req, ctx)` including tool calls.
2. **Opt-in per installation:** `AI_PROVIDERS` lists which adapters are registered; `mock` is always
   available. Model catalogues and prices come from `AI_MODELS_*` (`id:inMicros:outMicros:ctx`), with
   Anthropic defaults; budgets use these prices with the provider-reported token usage (estimates
   are charged only if a provider reports zero usage).
3. **Customer-owned keys only:** a company selects a provider, model and one of its own vault
   secrets (same provider). The key is revealed per call, audited as `secret.use`, passed in a
   per-call context and never stored on the adapter. There is no platform-wide key.
4. **Egress:** every adapter uses `egressFetch` — fixed host allow-list, https only, no custom
   ports or userinfo, redirects rejected — and `AI_PROVIDER_TIMEOUT_MS`. Provider errors are mapped
   to generic messages (credential rejected, rate limit) without echoing provider bodies.
5. **Safety:** guardrails (PII redaction in, secret redaction out, fenced untrusted data, tool RBAC
   and approvals) are provider-independent and unchanged. A provider refusal returns a neutral
   message. Automatic model fallback is deliberately not enabled: a silent switch to another model
   would change cost and data handling without the company's choice.
6. **Verification level:** contract tests replay recorded request/response fixtures through each
   adapter (`providers.contract.test.ts`); status is **contract-tested, not sandbox-verified**
   until the owner supplies a key and authorises a live call.

## Consequences

No vendor lock-in; adding a provider is one adapter plus fixtures. Each provider's data-processing
and retention terms must be reviewed by the owner before it is enabled for customers.
