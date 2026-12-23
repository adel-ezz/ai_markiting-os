# ADR-0035: Autonomous operations — monitoring, daily action plans and rollback

- Status: Accepted
- Date: 2026-12-16
- Phase: 22

## Context

Phase 17 (ADR-0030) monitored campaign health and campaign-level fatigue with the daily optimizer
and only notified. Missing: anomaly detection on daily data, week-over-week deterioration,
creative (ad-level) fatigue, a concrete daily plan of what to do, and a way to undo a platform
change. Autonomy levels, spend limits, approvals and the emergency stop already exist (ADR-0018,
ADR-0021) and must not be weakened.

## Decision

1. **Ad-level insights.** Optional adapter method `adInsights` (Meta Insights `level=ad`, TikTok
   integrated report `AUCTION_AD`, Google Ads `ad_group_ad`, mock). Stored in
   `ad_level_insights` (FORCE RLS) during sync. Snapchat has no ad-level collection yet, so it gets
   no creative-fatigue signal. The live requests are contract-tested against stubs only.
2. **Pure monitoring engine** (`@amos/shared` `operations.ts`):
   - anomalies on the latest day against a robust baseline (median and MAD of up to 14 earlier
     days, at least 5): spend spike, results stopped, cost spike, CTR drop, delivery stopped;
   - deterioration: last 7 days against the previous 7 on the objective's cost KPI (cost per
     result, CPC for traffic/engagement, CPM for attention objectives);
   - creative fatigue per ad: second-half CTR against first-half CTR with enough impressions.
     Thresholds are a company singleton (`operations_settings`) with conservative defaults.
3. **Daily action plan.** Signals plus open work (pending approvals, open recommendations,
   decisions due for review, emergency stop) become prioritised items (do first / today / this
   week), each marked "needs an approval to act" or "review only". Plans are stored append-only
   (`action_plans`), audited, and critical signals notify optimisation managers
   (`operations_alert`).
4. **Continuous monitoring** is a self-rescheduling daily job (`operations_monitor`) started by the
   first stored plan and stopped by `monitoringEnabled: false`. A failed run is logged and
   rescheduled.
5. **Change log and rollback.** Every platform write through an approval (and system pauses or
   launches through `setExternalStatus`) records the entity's prior status and budget, read from
   the platform just before the change, in `ad_changes` (append-only except the rollback link,
   enforced by trigger). Rollback requests the reverse change as a **new approval**; when it
   executes it passes the same permission re-check, spend guard, emergency stop and live-write
   gate, and is linked back to the change it reverts. A rollback cannot be requested twice while
   one is pending, approved or done; a budget change whose previous budget was not recorded cannot
   be rolled back automatically.
6. **Automation stays bounded.** No new automatic action: the only automatic platform change is
   still the level-3 high-confidence pause of ADR-0021, inside its daily cap and never during an
   emergency stop.
7. **Every recommendation is explained the same way.** Rule recommendations, intelligence
   recommendations and plan items carry their reasoning and supporting data (rule and evidence,
   factors, or signals) plus a shared explanation (`packages/shared/src/explain.ts`): confidence,
   expected impact (kind, and money at stake only when the data measures it directly, never a
   forecast) and risk codes (volume loss, learning reset, diminishing returns, unproven variant,
   attribution gap, tracking fault, small sample, synthetic data).
8. **Escalation.** A critical signal that was already critical for the same subject in the previous
   day's plan also notifies owners and admins (`members:manage`), not only optimisation managers.
9. **No duplicate or conflicting changes.** At most one open (pending or approved, unexpired)
   status change and one open budget change per campaign, ad set or ad. A second request of the
   same kind from any source (person,
   recommendation, autonomy policy, rollback, AI) gets `409 CONFLICT`; a transaction-scoped
   advisory lock makes concurrent requests safe.
10. **Account-level spend cap.** Each ad connection may have a daily budget cap in its own
    currency, set only with `spend:approve`, checked at request time and again at execution,
    before and in addition to the company spend guard.

## Consequences

- Reading the prior state costs one structure read per approved write; if it fails, the change
  still proceeds and the log says the prior state is unknown.
- Signals on mock connections are synthetic and labelled; the mock "ad 1" deliberately fatigues so
  the feature is visible without real data.
- Anomaly detection is statistical, not causal; thresholds may need tuning per account.
