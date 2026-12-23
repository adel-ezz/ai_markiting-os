# ADR-0021: Playbook decision engine, feedback loop, autonomy policy and experiments

- Status: accepted
- Date: 2026-12-15
- Phase: 11

## Context

Phase 11: experiment framework, recommendations from history and approved feedback, controlled
autonomy. Acceptance: recommendations are explainable; autonomy never exceeds configured
level/limits. The owner also asked for a structured knowledge base, decision engine and feedback
loop that can absorb the founder's own media-buying expertise, while all live advertising
operations stay disabled until explicitly authorised.

## Decision

1. **Expertise as explicit rules (the playbook).** A rule is `objective? + KPI + (value | % change
vs previous period) + gt/lt threshold + minimum spend → action (+ %)` plus a written rationale.
   Rules are stored per company (`playbook_rules`), editable in the UI, and exportable/importable as
   JSON (`amos-playbook/1`) so a founder's playbook can be reused across companies. A small set of
   conservative **starter rules** seeds new companies; they are labelled as a starting point.
   Narrative know-how (case studies, guidelines) continues to live in the knowledge base (ADR-0011),
   where the AI assistant can cite it.
2. **Deterministic decision engine** (`evaluatePlaybook` in `@amos/shared`). No ML model: every
   recommendation stores its evidence (KPI value, previous value, observed change, threshold, spend,
   days, period) and shows the rule's rationale, so it is explainable and disputable. Rules need a
   minimum spend; **confidence** is a sample-size label (spend vs minimum, days of data), not a
   probability of success. Runs are idempotent (one open recommendation per rule × campaign, enforced
   by a partial unique index), serialised per company, and expire recommendations whose condition no
   longer holds. A daily `optimization_run` job runs the engine; users can run it on demand.
3. **Feedback loop.** Accept / dismiss (atomic claim: exactly one decision wins), "useful?" feedback
   and the observed change of the rule's KPI in the lookback window after a decision are aggregated
   per rule ("rule performance"). The founder tunes thresholds with this evidence; the system never
   rewrites rules by itself.
4. **Autonomy policy** (`mayAutoApply`, shared and unit-tested). Recommendations never bypass
   approvals: accepting a pause or budget change creates an approval request through the same tool
   path as the UI (`ToolExecutor`, permission re-checked at execution, spend guard, four-eyes
   option). The only automatic action is a **pause** from a **high-confidence** recommendation when
   the company's autonomy level is **3** _and_ auto-apply is enabled (`spend:approve` to change),
   within `maxAutoActionsPerDay` (serialised counter), never during an emergency stop. Spend
   increases and resumes always require a human approval at every level.
5. **Live-write master switch.** `AMOS_LIVE_AD_WRITES` (default `false`) blocks creating, resuming
   and budget changes on _live_ ad connections in `IntegrationsService` itself, beneath every caller
   (approvals, campaigns, optimiser). Pausing stays allowed because it only reduces spend.
6. **Experiments** compare 2–4 campaigns over a period on CTR, conversion rate, view-through rate
   (two-proportion z-test) or CPL/CPA (Poisson rate test on events per spend). Alpha is
   Bonferroni-adjusted; no verdict below 30 events per variant; results show lift, confidence
   interval and p-value, and the decision is recorded by a person. Analysis is computed on read from
   synced insights, so results update as data arrives. Mock data is labelled.

## Consequences

- Recommendations are only as good as the playbook; the starter rules are generic by design.
- Outcome tracking is observational (before/after), not causal; experiments are the causal tool.
- Budget recommendations need the user to enter the new absolute budget (platform budgets are not
  synced yet).
