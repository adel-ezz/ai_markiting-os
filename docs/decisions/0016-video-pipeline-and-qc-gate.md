# ADR-0016: Video pipeline (FFmpeg as a separate process) and the QC approval gate

- Status: accepted
- Date: 2026-12-14
- Phase: 06

## Context

Phase 06 adds video generation/editing, subtitles, motion templates, and quality control. The
acceptance criteria require a QC checklist and a recorded human approval before any asset is
publishable. FFmpeg is the standard open-source media tool; its licence depends on the build.

## Decision

1. **Providers.** `VideoProvider` returns either a finished video (stored after content sniffing)
   or storyboard frames. `MockVideoProvider` returns deterministic PNG frames. Selection is the
   per-company `creative_settings` (`videoProvider`, `videoModel`); cost is `microsPerSecond ×
duration`, reserved against the AI budget before the call.
2. **Rendering.** `FfmpegRenderer` runs FFmpeg as a **separate process** (`spawn`, `shell: false`,
   fixed argument list; no user text in arguments; private temp directory always removed;
   wall-clock timeout with SIGKILL; at most 2 concurrent renders). Output is WebM/VP8 (`libvpx`, BSD
   licence), available in LGPL builds — Windows distributions must ship an **LGPL** FFmpeg build
   (no `--enable-gpl`/`--enable-nonfree`). Rendered files pass through the secure upload pipeline.
   If FFmpeg is missing or fails, the project is stored as `failed` with the reason (no silent
   failure).
3. **Subtitles** are built from the script (max 2 lines × 42 chars, ≥1 s per cue, no overlap) and
   served as WebVTT/SRT with markup neutralised and `nosniff`.
4. **QC gate.** `CreativeQcService` records a `qc_review` (automated checks + four mandatory manual
   checklist items) for one exact creative version. `ResourcesService` transition guards block
   `creative → approved` unless the latest review for the current version passed and the approval
   request does not change content. Approval itself needs `content:approve` and is audited — this
   is the recorded human approval that makes a creative publishable (Phase 08 launches will only
   accept approved creatives).
5. **Integrity of generated records.** Kinds now declare `managed: 'generated' | 'system'`; the
   generic resources API cannot create them or edit their data (QC reviews are fully read-only),
   so plan numbers, AI provenance and QC results cannot be forged.

## Consequences

- CI installs FFmpeg (free) so the real render path is tested; the renderer is replaceable.
- Rendering runs in-request with bounded concurrency; a background job queue can replace it in
  Phase 13 if load tests require it.
