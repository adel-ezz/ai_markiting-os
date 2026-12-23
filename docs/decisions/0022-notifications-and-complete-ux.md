# ADR-0022: In-app notifications, dashboard home, chat history and accessibility gate

- Status: accepted
- Date: 2026-12-15
- Phase: 12

## Context

Phase 12 (ROADMAP): full app navigation, accessibility (WCAG 2.2 AA), employee chat interface and
notifications; verified by an accessibility audit and E2E coverage of primary journeys in EN and AR.
No email service may be used yet (PP-04), so notifications must work entirely in-app.

## Decision

1. **Per-recipient notification rows** (`notifications`), written by the producing service **inside
   its own transaction** through the global `NotificationsService`, so a notification exists exactly
   when the event committed. Recipients are resolved from memberships and `ROLE_PERMISSIONS` at event
   time (e.g. `approvals:decide` holders for a new approval, `campaigns:read` holders for an
   emergency stop, the requester for a decision, the schedule creator for a report). The actor is
   excluded from notifications about their own action.
2. **Privacy by RLS, not only by filters.** INSERT requires the tenant context; SELECT/UPDATE/DELETE
   additionally require `user_id = app_user_id()`. A colleague (or a bug that forgets the user
   filter) sees zero rows; this is tested directly against PostgreSQL.
3. **No personal data in notifications.** Rows store a kind, small interpolation params (action type,
   report title, campaign id, decision) and a workspace section link. The UI renders localized
   text (EN/AR) from the kind; free-text reasons are never copied.
4. **Delivery by polling** (30 s, plus on window focus and after local changes) instead of
   WebSockets/SSE: no new dependency or connection state, adequate for approval latency. Push can be
   added later behind the same API.
5. **Dashboard home** aggregates existing endpoints per permission (pending approvals, open
   recommendations, last-7-day KPIs with the mock label, unread count, setup progress). A widget that
   fails hides itself instead of breaking the page.
6. **Chat history** reuses the existing per-user conversation API (RLS-private since Phase 02).
7. **Accessibility gate:** `@axe-core/playwright` (MPL-2.0, dev-only, not shipped) scans every
   workspace page in English and Arabic (RTL) with seeded data against WCAG 2.0/2.1/2.2 A/AA rules
   in the full-stack E2E suite. Manual criteria are tracked in `docs/ACCESSIBILITY.md`.

## Consequences

- Email/push delivery and per-user notification preferences are deferred (PP-04 email adapter).
- Notifications are retained until company deletion (FK cascade); a retention window joins the
  data-retention work in Phase 13 (PP-07).
- Automated axe checks cover roughly a third to a half of WCAG criteria; the rest are manual and
  listed in the accessibility document.
