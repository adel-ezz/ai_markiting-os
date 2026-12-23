# ADR-0034: Media buying intelligence — expertise base, decision journal and explainable reports

- Status: Accepted
- Date: 2026-12-16
- Phase: 21

## Context

Phase 11 (ADR-0021) added deterministic playbook rules, recommendations and experiments; Phase 16
(ADR-0029) added free-text expertise notes for the AI advisor; Phase 17 (ADR-0030) added
objective-aware media-buying analysis. What was missing: a place for the founder's media-buying
knowledge that the system can _apply_ (not only quote), a record of decisions and whether they
worked, a way for those outcomes to change what is recommended next, and comparisons that use CRM
outcomes (qualified leads, sales, revenue, profit) instead of cost per lead.

## Decision

1. **Expertise base** (`expertise_entries`, append-only `expertise_revisions`). Entries are typed
   (principle, rule of thumb, warning, benchmark), tagged by platform, objective, industry and
   decision category, versioned with optimistic concurrency (`version` → 409 on conflict) and
   fully revisioned (deletion is a revision too). Four conservative starter entries are seeded on
   first use, labelled "starter", for the founder to edit or delete. Bulk JSON import is supported,
   and Phase 16 advisor notes can be copied in (`POST expertise/import-notes`, idempotent by
   title) so there is one body of knowledge; the advisor now grounds on both.
2. **Economics, CRM first.** Per conversion campaign: CRM leads, qualified, attended, won,
   revenue, cost per lead/qualified/attendance, CAC, ROAS, gross profit and POAS (with a company
   gross-margin setting). Comparisons pick the first available metric in the order POAS → ROAS →
   CAC → cost per qualified lead → platform KPI; the chosen metric is shown with each
   recommendation, so it is visible when CPL was _not_ the judge.
3. **Explainable recommendations** (`buildRecommendations`, pure and deterministic, in
   `@amos/shared`): shift budget, shift platform, fix lead quality, test a conversion objective,
   refresh creative, scale or trim audience. Each carries its measured factors (value, unit,
   benchmark, effect, source: ad platform, CRM, target, expertise or history), the matching
   expertise entries, the track record of similar decisions and a score. Benchmarks from the
   expertise base are applied and cited.
4. **Stored reports** (`intelligence_reports`, append-only): the inputs' result is stored as the
   evidence a decision cites, and each run is audited (`intel.report_run`).
5. **Decision journal** (`decisions`): category, action, KPI and expected direction, review window
   (3–60 days), optional report/recommendation/expertise references. The baseline is measured
   from stored insights over the window before the decision; a scheduled job (`decision_review`)
   measures the window after and judges success / failure / inconclusive (±5% threshold). A person
   can override with a note. Every record and verdict is audited.
6. **Learning.** Each category/action's judged outcomes give a Laplace-smoothed success rate that
   scales the score of similar recommendations (0.75×–1.25×) and is shown as a factor; each
   expertise entry shows the outcomes of decisions that cited it.
7. **No execution.** Nothing in this layer changes a campaign. Acting stays with the approval-gated
   paths of Phases 08, 11 and 17; live ad writes remain disabled.

## Consequences

- All new tenant tables use FORCE RLS; revisions and reports are append-only (immutability
  triggers). Writes need `optimization:manage`; reading needs `campaigns:read`.
- Measured outcomes are only as good as the stored insights. With mock connections every report
  and decision is marked `mock` and must not be read as real performance.
- Decisions are judged on platform KPIs (CPL, CPA, ROAS, CTR…) because those are measured daily;
  CRM-only metrics map to the closest platform KPI in the draft, which the person can change.
- Attribution is not causal: a judged outcome is a before/after comparison, not a controlled
  experiment. Experiments (ADR-0021) remain the tool for causal answers.
