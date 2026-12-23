# ADR-0014: SSRF-safe research fetching and deterministic, objective-aware planning

- Status: accepted
- Date: 2026-12-14
- Phase: 04

## Context

Market research needs to read public web pages (competitor sites, news). Server-side fetching of
user-supplied URLs is the classic SSRF vector (cloud metadata, internal services, DNS rebinding).
Campaign planning must evaluate success by the campaign objective, not by CPL alone, and an LLM must
not be able to change budgets or swap in misleading KPIs.

## Decision

1. **SafeFetcher** (`apps/api/src/security/safe-fetcher.ts`) is the only outbound HTTP path for
   research. Rules: `https` only; no credentials or non-443 ports; host must match the company's
   allow-listed domains (`research_settings` singleton, empty by default = nothing allowed); IP
   literals refused; every DNS answer is checked against private/loopback/link-local/CGNAT/ULA/
   multicast/reserved ranges (any bad address rejects the host, defeating mixed-answer rebinding);
   the TCP connection is pinned to the vetted address (TLS SNI keeps the hostname); redirects are
   re-validated (max 3); 2 MB / 10 s limits; HTML or text only, converted to plain text with
   scripts, styles and markup removed. Every fetch attempt is audited (`research.fetch`).
2. Fetched pages are **untrusted data**: stored in knowledge as `sourceType: research` and passed to
   the AI only inside the untrusted-data wrapper. Report generation calls the model **without tools**.
3. `AiService.generate()` provides single-shot generation for product features with the same
   controls as chat (kill switch, atomic budget reservation, PII redaction, secret redaction,
   brand check, audit `ai.generate`).
4. **Objective profiles** (`packages/shared/src/objectives.ts`) define, for each of the nine
   objectives, primary, secondary and _misleading_ KPIs plus recommended channels. A test asserts no
   KPI is both measured and misleading.
5. **Plans are computed deterministically** (`buildPlanSkeleton`, shared): KPIs from the profile
   only, targets for misleading KPIs rejected, channel budget split in integer cents (sums exactly),
   timeline phases from the dates. The AI writes only the narrative rationale; numbers are never
   parsed from model output. Approving a plan requires `spend:approve`; approving a strategy
   requires `approvals:decide`.

## Consequences

- Research works only after an admin allow-lists domains; this is deliberate least-privilege.
- The deterministic generator is predictable and testable; richer optimisation (Phase 11) will add
  learned allocations behind the same contract.
- An HTTP egress proxy can be added in production as defence-in-depth; SafeFetcher remains the
  application-level control.
