# ADR-0011: AI orchestration, tool policy, knowledge retrieval and MCP exposure

- Status: Accepted
- Date: 2026-12-14
- Builds on: ADR-0005 (RLS), ADR-0006 (provider abstraction and MCP)

## Context

Phase 02 needs an AI layer that is provider-independent, cannot be used to bypass RBAC, approvals or
cost limits, keeps every company's context separate, and runs with no paid services.

## Decisions

1. **One execution path for tools.** `ToolExecutor` enforces registry → permission → Zod validation →
   risk policy → service-layer execution → redaction → audit for chat, MCP and approved actions alike.
   Tools are declared with a risk level: `read`, `write` (autonomy ≥ 1 or approval) and `sensitive`
   (always approval). Approved actions re-execute with the approver's permissions.
2. **Generic approvals table** (`approvals`) with atomic claim-once semantics and expiry, reusable later
   for spend, publishing and campaign changes.
3. **Knowledge retrieval uses PostgreSQL full-text search** (generated `tsvector`, `simple`
   configuration, GIN index) instead of embeddings and a vector extension. Reasons: zero extra
   infrastructure or cost, language-neutral for Arabic and English, protected by the same RLS
   policies. Embeddings (e.g. `pgvector`) can be added behind `KnowledgeService.search` later.
4. **Conversation memory is private per user** (RLS policy on company **and** user), not shared
   company-wide, to avoid leaking one employee's prompts to another.
5. **Cost controls are enforced before every provider call** from an append-only `ai_usage` ledger
   (UPDATE/DELETE blocked by trigger and grants), with a per-company kill switch and output cap.
   Each call first **reserves** its worst-case tokens/cost in `ai_budget_reservations` under a
   per-company `pg_advisory_xact_lock`; the check counts settled usage plus live reservations, so
   concurrent requests cannot jointly overshoot. The reservation is replaced by the real usage row in
   one transaction (`settle`) or dropped on provider failure (`release`); stale holds expire in 10 min.
6. **Execution-time re-validation.** `ToolExecutor` re-reads the actor's role from the database
   immediately before running a tool, so demotion or removal takes effect for in-flight runs and
   queued approvals. Tool input schemas are strict (unknown keys such as an injected `companyId` are
   rejected) and tenant scope always comes from the server-side context, never from arguments.
7. **MCP is exposed as stateless Streamable HTTP inside the API**, authenticated by the existing
   session + CSRF mechanism. OAuth 2.1 for third-party MCP clients is deferred (PP-13).
8. **Only a mock provider ships.** It is labelled in every response (`mock: true`) and audit record.

## Consequences

- Adding a provider is an adapter plus registry entry; nothing else changes.
- FTS ranking is lexical, not semantic; acceptable for Phase 02, revisit when real models are used.
- Token estimates (chars/4) are approximations; real adapters must report provider-counted usage.
