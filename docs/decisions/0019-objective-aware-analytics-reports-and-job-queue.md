# ADR-0019: Objective-aware analytics, stored reports and a shared job queue

- Status: accepted
- Date: 2026-12-14
- Phase: 09

## Context

Phase 09 adds dashboards, objective-aware KPI scorecards, comparisons, exports and scheduled
reports. The product rule (PRD) is that performance is judged by each campaign's objective, never by
CPL alone. Phase 08 had a campaign-only job timer; scheduled reports need the same mechanism.

## Decision

1. **KPI engine in `@amos/shared` (`analytics.ts`).** Pure functions: `computeKpis` over summed raw
   metrics (never averages of ratios), `scorecard(objective, totals, previous)` choosing primary
   and secondary KPIs per objective and listing the KPIs explicitly _not_ used to judge it. The
   same code runs in the API (reports, CSV) and the web app, so numbers cannot drift.
   Division by zero gives `null` (shown as "—"), never 0 or Infinity. Lead quality rate and CAC stay
   `null` until CRM data exists (Phase 10); ad recall lift stays `null` (platform studies only).
2. **Approximate KPIs are labelled.** Reach summed across days/campaigns over-counts people, so
   reach is an upper bound and frequency a lower bound; both carry an "≈" marker and explanation.
3. **Aggregation in SQL** over `ad_insights` (RLS-scoped), grouped per campaign and objective, with
   an automatic previous period of equal length for comparisons. Mixed currencies are flagged, not
   converted (no FX source without a paid API).
4. **Stored reports** (`reports`) keep an immutable JSON snapshot of the overview plus an optional AI
   summary. The AI receives only a numbers brief (no PII, no free text from platforms) through the
   normal `AiService` (budget, redaction, injection guards); the summary is labelled mock when the
   mock provider wrote it.
5. **Shared job queue (`JobsModule`).** `scheduled_jobs` holds identifiers only. `runDue` claims rows
   with `FOR UPDATE SKIP LOCKED`, retries stale claims after 10 minutes, and deletes a job only if it
   was not re-enqueued meanwhile. Campaign start/end and `report_run` register handlers.
6. **Schedules re-check authority at run time.** A `report_run` re-reads the creator's current
   membership; without `reports:manage` the schedule is deactivated with a recorded reason.
7. **CSV export** is UTF-8 with BOM and CRLF; string cells beginning with `= + - @` (or tab/CR) are
   prefixed to neutralise spreadsheet formula injection. Numbers are written raw.
8. **No email delivery** yet: scheduled reports are stored in-app until an email adapter exists
   (owner credentials needed; SECURITY.md PP-02 shares the dependency).

## Consequences

- One source of KPI truth; adding an objective means editing one table in shared code.
- Reports are reproducible snapshots, unaffected by later syncs.
- Approximations are visible to users rather than silently wrong.
- Measured-spend pacing and anomaly alerts are left to Phase 11 (optimisation).
