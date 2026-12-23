# ADR-0036: Founder knowledge files, historical replay and versioned recommendation feedback

- Status: Accepted
- Date: 2026-12-17
- Phase: 23

## Context

The founder needs to train the media-buying intelligence (ADR-0034) with their own experience:
documents, past campaign reports and corrections of recommendations. The system must not build a
second knowledge store, and it must not treat every note or past result as a universal rule.

## Decision

1. **One knowledge store.** Imported files become entries in the existing expertise base
   (`intelligence_expertise`): CSV/Excel rows map to entries (`EXPERTISE_FILE_COLUMNS`); PDF text
   (local, dependency-free extraction of uncompressed or FlateDecode text streams with size, stream
   and inflation limits; encrypted PDFs refused) becomes principle drafts of at most 4,000
   characters. **Every imported entry is disabled** until the founder reviews and enables it.
2. **Historical replay.** A past performance report (CSV/Excel, `PERFORMANCE_IMPORT_COLUMNS`,
   CRM columns optional) is aggregated per platform and campaign and analysed by the same engine
   as live data. The result is stored in `intelligence_reports` with `source = historical_import`
   and a label (migration 0025) and is shown with a notice. It is data the founder supplied,
   neither live nor mock, and it never touches ad accounts.
3. **Versioned feedback.** `recommendation_feedback` (migration 0026, append-only, FORCE RLS):
   verdict agree / partly / disagree, optional corrected action and mandatory reasoning; versions
   per recommendation key, allocated under an advisory lock. The latest verdict per key is shown
   on the report and feeds the recommendation reliability score as one outcome (agree → success,
   disagree → failure, partly → inconclusive), on equal terms with judged decisions, so one
   opinion never overrides measured results.
4. **Accuracy over time.** `GET …/intelligence/accuracy` groups judged decisions and feedback by
   month (last 12 months): success rate and agreement rate.

## Consequences

- No new knowledge store; files, replays and feedback reuse the expertise base, reports and
  reliability scoring.
- Text extraction from scanned (image-only) PDFs is not supported; the import reports "no
  extractable text".
- Replay results are only as good as the imported numbers. Real-world performance is not proven
  until real campaign data has been evaluated.
