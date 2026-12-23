# ADR-0030: Media-buying analysis, audience insights and monitoring

- Status: Accepted (Phase 17, 2026-12-16)
- Related: ADR-0019 (analytics), ADR-0021 (decision engine, autonomy), ADR-0028 (live adapters)

## Context

Phase 17 asks for continuous monitoring, CPL/CPA/CTR/ROAS analysis, budget allocation
recommendations, creative fatigue and audience analysis, on top of the existing playbook
recommendations, experiments, autonomy policy and emergency stop — without weakening any
spending control.

## Decisions

1. **Pure analysis engine in `@amos/shared` (`media-buying.ts`)**, unit-tested: the efficiency KPI
   per objective (CPL, CPA or ROAS, CPI, CPC, cost per ThruPlay, CPE, CPM), health against company
   targets (good / watch ≤ 20% worse / poor; `insufficient_data` below minimum spend or results),
   fatigue signals, audience comparison and budget-neutral allocation.
2. **Targets and guard-rails** are a singleton resource (`media_buying_targets`, write
   `optimization:manage`): targets per KPI, fatigue thresholds, sample-size minimums and the
   maximum share of a donor budget one proposal may move (5–50%, default 20%).
3. **Fatigue is evidence at campaign level**: CTR in the second half of the window down by at
   least the threshold versus the first half, with enough impressions; frequency above the maximum
   strengthens it. Ad-level fatigue needs ad-level insights (future).
4. **Audience analysis uses ad-set daily insights** (new table `ad_set_insights`, RLS-forced),
   collected by adapters that implement the optional `adSetInsights` (mock and Meta today). The
   engine compares share of spend with share of results inside a campaign.
5. **Allocation is budget-neutral and never automatic**: within one objective and currency, the
   least efficient eligible campaign gives up to `maxShiftPct` of its daily budget to the most
   efficient, pair by pair, only when efficiency differs by ≥ 25%. Proposals are shown; a user with
   `campaigns:manage` and `spend:approve` may request one, which goes through the existing approval
   workflow, spend guard and live-write gate.
6. **Monitoring** runs with the daily optimizer job and only notifies (`performance_alert`) the
   members who manage optimisation. It never changes a platform.
7. **Autonomy stays as decided in ADR-0021**: the only automatic action is a high-confidence pause
   at level 3, within the daily cap, never during an emergency stop. Budget increases always need
   a recorded human approval.

## Consequences

- Platforms without ad-set insights (TikTok, Snapchat, Google today) show no audience analysis
  and say so.
- Multi-currency portfolios are never mixed in allocation.
- All numbers on mock connections are labelled synthetic.
