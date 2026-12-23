# ADR-0006: Provider-agnostic AI adapters and MCP tool registry

- Status: Accepted · Date: 2026-12-14

## Context

Customers bring their own AI credentials; providers change quickly; consumer subscriptions do not
imply API access; AI must never bypass authorization or financial controls.

## Decision

Define `LlmProvider` / `ImageProvider` / `VideoProvider` interfaces with per-provider adapters and
mock implementations. Expose backend capabilities to AI agents through a tool registry built on the
official MCP TypeScript SDK; every tool maps to an authorized service call with permission and risk
level. Implementation in Phase 02.

## Consequences

- Swap providers per company without code changes; deterministic tests with mocks.
  − Lowest-common-denominator interface; provider-specific features via optional capabilities.
