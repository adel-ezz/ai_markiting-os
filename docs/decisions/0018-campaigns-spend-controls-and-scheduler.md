# ADR-0018: Campaign lifecycle, spend controls, emergency stop and the job worker

- Status: accepted
- Date: 2026-12-14
- Phase: 08

## Context

Phase 08 adds campaign creation and management with budgets, spend limits, approvals, an emergency
stop and scheduling. Acceptance: spend-limit and emergency-stop tests, and an approval record for
every spend action. Only approved (QC-gated) creatives may run.

## Decision

1. **Dedicated tables** (`campaigns`, `spend_controls`), not typed resources: money and
   workflow-critical state need relational constraints and row locks (ADR-0012).
2. **Lifecycle.** `draft → pending_approval → scheduled | active ⇄ paused → completed → archived`.
   Launch and resume are the only transitions that start spend; both go through an approval
   (`campaign_launch`, a `sensitive` tool needing `spend:approve`). Pause and end only reduce spend
   and are direct (audited) — stopping spend must never wait for anyone.
3. **Spend controls fail closed.** Without a `spend_controls` row nothing can launch. Checks: emergency
   stop, currency match, `maxDailyBudget` per campaign, and committed budget (sum of total budgets of
   pending, scheduled, active and paused campaigns) ≤ `committedBudgetLimit`. Every check takes the
   company's `spend_controls` row lock (`SELECT … FOR UPDATE`), so concurrent submissions cannot both
   fit under the limit (tested). Checks run at submission **and again** at execution.
4. **Approval integrity.** The approval payload carries the campaign `version`; execution refuses if
   the campaign changed or is no longer pending. Rejected/expired/failed approvals send the campaign
   back to draft. Optional **four-eyes rule** (`requireSeparateApprover`): stored on the approval and
   enforced in the atomic claim (`SEPARATE_APPROVER_REQUIRED`).
5. **Launch under the lock.** The platform campaign is created paused (no spend), then activated
   inside the spend lock after re-checking the emergency stop. Platform budget changes and resumes
   from Phase 07 tools also pass this guard (`SpendGuard`); without a guard registered they are
   refused.
6. **Emergency stop** (`campaigns:emergency_stop`): sets the flag under the lock, then pauses active
   and scheduled campaigns on the platform and withdraws pending requests. Clearing it needs
   `spend:approve` and resumes nothing.
7. **Scheduling.** `scheduled_jobs` holds identifiers only. A worker (every 30 s; disabled in tests,
   which call `runDue()`) claims due jobs with `FOR UPDATE SKIP LOCKED` without tenant context, then
   handles each inside that job's company context. RLS lets a tenant context see and insert only
   its own jobs. Scheduled starts re-check creatives and the stop; failures pause the campaign with
   the reason.

## Consequences

- Limits constrain **committed budgets**, not measured spend; spend pacing against actual platform
  spend comes with analytics (Phase 09) and optimisation (Phase 11).
- Only campaigns created through the product are paused by the emergency stop; pre-existing campaigns
  on a connected account are outside its reach (documented in the UI copy and INTEGRATIONS.md).
- Single-node worker; multiple API nodes are safe because claims use `SKIP LOCKED`.
