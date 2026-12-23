# AI Orchestration and Knowledge Engine

Status: **implemented in Phase 02 with a mock provider only.** No real AI provider is connected.
See ADR-0006 (provider abstraction) and ADR-0011 (orchestration, tool policy, knowledge, MCP).

## Goals

Provider independence, company-scoped context, safe tool execution, cost control, auditable output.

## Components (`apps/api/src/ai`, `knowledge`, `approvals`)

| Component                                   | Responsibility                                                                                                                                                                                           |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LlmProvider` (`providers/llm-provider.ts`) | Provider-neutral contract: `models()`, `complete()` with messages, tool specs and an output-token cap. Exposes `mock: boolean`.                                                                          |
| `MockLlmProvider`                           | Deterministic synthetic output, labelled `[Mock AI response …]`; scriptable in tests. Synthetic per-model pricing for metering only.                                                                     |
| `ProviderRegistry`                          | Resolves the company's configured provider/model; unknown → `AI_PROVIDER_UNAVAILABLE`. Real adapters are added here later.                                                                               |
| `AiService`                                 | Orchestrates a run: budget check → context assembly → provider call → tool loop (max 4 steps) → redaction → persistence → audit.                                                                         |
| `ToolRegistry` / `ToolExecutor`             | Server-side tool catalogue and the single policy-enforcing execution path for chat, MCP and approved actions.                                                                                            |
| `BuiltinTools`                              | `knowledge_search`, `company_get_profile`, `brand_check_text`, `research_list_competitors`, `strategy_kpis_for_objective` (read), `knowledge_add_note` (write), `knowledge_delete_document` (sensitive). |
| `AiService.generate()`                      | Single-shot feature generation (research reports, plan rationale): same budget reservation, redaction, untrusted wrapping, brand check and audit (`ai.generate`), no tools.                              |
| `KnowledgeService`                          | Company knowledge base: documents → chunks with PostgreSQL full-text search (`simple` config, EN + AR), ranked retrieval.                                                                                |
| `ApprovalsService`                          | Generic human-approval records: request, list, atomic claim (once, before expiry), completion.                                                                                                           |
| `BudgetService`                             | Per-company settings, kill switch, monthly token and cost limits, per-request output cap, usage ledger.                                                                                                  |
| `McpController`                             | MCP Streamable HTTP endpoint exposing the same tools through the same executor.                                                                                                                          |
| `guardrails.ts`                             | Secret/PII redaction, nonce-delimited untrusted-data wrapping, injection-signal detection.                                                                                                               |

## Run flow (`POST /companies/:companyId/ai/run`, permission `ai:use`)

1. Load company AI settings. Disabled → `AI_DISABLED` (emergency stop for AI).
2. Load the caller's own conversation (private per user **and** company; RLS policy `<t>_owner`).
3. Retrieve up to 4 knowledge passages from the **current company only** (RLS + explicit filter).
4. Build messages: fixed system prompt (`v1`), knowledge wrapped as untrusted data, last 10 history
   messages, the user message. PII (emails, phone numbers) is redacted before sending when
   `redactPii` is on (default).
5. Before **each** provider call: atomically reserve the worst-case tokens/cost (per-company advisory
   lock; ledger + live reservations + estimate must fit the limits, else `AI_BUDGET_EXCEEDED`).
   Output is capped by `perRequestMaxTokens`.
6. After each call: replace the reservation with a row in the immutable `ai_usage` ledger (one
   transaction); on provider failure the reservation is released (`AI_PROVIDER_UNAVAILABLE`).
7. Tool calls requested by the model go through `ToolExecutor` (below); results are returned to the
   model wrapped as untrusted data.
8. The reply is secret-redacted, stored, and the run is audited (`ai.run`: provider, model, mock
   flag, usage, tool calls, injection-signal count, prompt version). Responses carry `mock: true`.

## Tool execution safety (`ToolExecutor`)

Every tool call, from chat, MCP or an approved action, passes the same chain:

1. **Registry** — unknown tools are denied (`denied`).
2. **Permission** — the caller's RBAC permissions must include the tool's permission; models only
   ever see the tools the caller may use.
3. **Validation** — arguments are parsed by the tool's Zod schema (`invalid` on failure).
4. **Risk policy** — `read`: executes. `write`: executes only at company autonomy ≥ 1, otherwise an
   approval request is created. `sensitive` (destructive; later also spend/publish): **always**
   creates an approval request, at every autonomy level.
5. **Re-validation** — the actor's current role is re-read from the database; revoked permissions deny.
6. **Execution** — the tool calls the normal service layer inside `Db.tx` with the caller's tenant
   context, so RLS, audit and business rules apply. Tools never touch the database or network
   directly.
7. **Output** — redacted and truncated to 4,000 characters; audited as `ai.tool`.

Approvals: `POST /companies/:companyId/approvals/:approvalId/decision` (`approvals:decide`, owners
and marketing managers only). The claim is an atomic conditional update, so a decision happens
exactly once and never after expiry (7 days; lapsed requests become `expired`). On approval the
action re-runs through `ToolExecutor` with the **approver's** permissions (source `approval`),
so revoked permissions cannot be laundered through an old request.

## Prompt-injection defenses

- External content (knowledge documents, tool results; later web pages, uploads, ad and CRM data)
  is wrapped in `<<<UNTRUSTED_DATA {nonce} …>>>` blocks with a fresh random nonce per run, so
  content cannot forge the closing delimiter. The system prompt says such content is data only.
- Injection phrasing (EN + AR) is counted and recorded in the audit trail for monitoring; it is a
  signal, not a filter.
- Tool availability and execution are decided by server-side policy, never by model output.
- Sensitive actions require human approval regardless of model output or autonomy level.
- Regression tests: `apps/api/test/ai.e2e.test.ts`, `src/ai/guardrails.test.ts`.

## MCP

`POST /api/v1/companies/:companyId/mcp` — stateless Streamable HTTP (JSON responses), official
`@modelcontextprotocol/sdk`. Authentication is the normal session cookie + CSRF header, so it is
intended for first-party clients today. Tools listed are filtered by the caller's permissions and
are only offered when AI is enabled for the company. External MCP clients need OAuth 2.1 per the
MCP authorization spec before production (SECURITY.md PP-13).

## Autonomy levels (per company, `ai:settings`)

| Level      | Behavior today (Phase 02)                                                                                                                                                                           | Intended scope later                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 0 Assist   | Read tools only; writes become approvals                                                                                                                                                            | Suggestions only                                      |
| 1 Draft    | Write tools execute                                                                                                                                                                                 | Drafts (copy, creatives, campaign drafts)             |
| 2 Operate  | As level 1                                                                                                                                                                                          | Non-spend changes within rules                        |
| 3 Optimize | As level 1; sensitive tools still need approval; **Phase 11:** the optimiser may auto-PAUSE on high-confidence recommendations if auto-apply is enabled (daily cap, never during an emergency stop) | Budget shifts within pre-approved limits, all audited |

No level permits spend beyond configured limits or bypassing approvals.

## Retrieval, expertise and the advisor (Phase 16, ADR-0029)

- Knowledge search is hybrid: FTS keyword ranking and local-embedding cosine ranking fused with
  reciprocal-rank fusion. Embeddings (`local-hash-v1`) are computed in-process; no text leaves the
  server for retrieval. Hits report `matchedBy` (keyword / vector).
- Founder expertise lives in `expertise_note` resources. The advisor retrieves active notes and
  passes them, with metrics, open recommendations and knowledge hits, as untrusted reference data
  to one metered `generate` call. Each source is included only if the caller can read it.
- The advisor never calls tools or changes anything; its instruction requires any spend increase
  to be marked "requires human approval".

## Adding a real provider (future, requires owner authorization)

Implement `LlmProvider` in `ai/providers/<name>.provider.ts`, read the customer's key from the
secret vault at call time, register it in `ProviderRegistry`, set `mock = false`, add real pricing,
document it in `docs/INTEGRATIONS.md` with status `sandbox-verified`/`live-verified` only after a real
call, and add contract tests using recorded fixtures.
