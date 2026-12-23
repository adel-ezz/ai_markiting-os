# Changelog

All notable changes are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning: [SemVer](https://semver.org/).

## [Unreleased]

## [0.25.0] — 2026-12-17 — Phase 24: Deployment readiness

### Added

- Guided Windows setup (`deploy/windows/setup.ps1`, double-click `Install AI Marketing OS.cmd` in
  the release): read-only preflight (`preflight.ps1`), local or server mode, email settings,
  install, first administrator, master-key copy; fully scriptable with `-NonInteractive`.
- Single-computer local mode (`install.ps1 -LocalOnly`): production configuration on
  `http://localhost`, allowed only when the API listens on loopback (ADR-0037).
- `TRUST_PROXY` (default 0): trusted reverse-proxy hops for client addresses; a spoofed
  `X-Forwarded-For` is ignored by default (tested).
- Cloud stack `deploy/cloud`: PostgreSQL on an internal network, idempotent least-privilege
  provisioning and migrations, hardened app container, Caddy with automatic HTTPS, nightly backups,
  daily retention; CI `compose` job.
- Windows CI runs preflight and the wizard, and publishes the Windows release archive as a build
  artifact.
- Founder checklist, integration readiness matrix, release notes; README, admin and user guides
  updated; final audit for v0.25.0.

### Fixed

- Out-of-date integration statuses (TikTok ad groups and ads, Snapchat leads, Google responsive
  ads) and an out-of-date CRM adapter comment.
- Empty environment values (for example `SMTP_USER=` from Docker Compose) are treated as unset
  instead of failing validation; required settings still fail when empty.

## [0.24.0] — 2026-12-17 — Phase 23: Comprehensive system validation

### Added

- Founder knowledge files: CSV, Excel and PDF import into the expertise base as disabled drafts
  (row-level errors reported; local PDF text extraction with limits).
- Historical replay: past performance reports (CSV/Excel) analysed by the intelligence engine and
  stored as labelled `historical_import` reports (migration 0025).
- Versioned recommendation feedback (agree / partly / disagree, correction, reasoning), append-only
  (migration 0026), feeding reliability scores; accuracy-over-time view (Intelligence page, EN/AR).
- Seven-industry concurrent customer-journey test, labelled synthetic media-buying scenarios and
  metric coverage tests; ADR-0036.

### Fixed

- Imported dates such as 2026-02-30 are rejected instead of silently rolling over.

## [0.23.0] — 2026-12-16 — Phase 22: Autonomous operations

### Added

- Ad-level daily insights (Meta, TikTok, Google Ads, mock) stored per ad for creative fatigue.
- Monitoring engine: spend spikes, stopped results, cost spikes, CTR drops, stopped delivery
  (robust median/MAD baseline), week-over-week deterioration and per-ad creative fatigue, with
  company thresholds (`operations_settings`).
- Daily action plans: prioritised items from signals, pending approvals, open recommendations,
  due decisions and the emergency stop; stored append-only, audited, critical alerts notified;
  self-rescheduling daily monitoring job.
- Change log of every approved platform write with the prior state, and approval-gated rollback
  that re-runs all spend and permission controls.
- Expected impact, confidence and risks on every recommendation (rules, intelligence, plan
  items) from one shared explanation module, shown in the web app.
- Escalation of critical signals that persist from the previous day to owners and admins.
- Duplicate and conflicting change prevention: one open status change and one open budget change per entity (409),
  safe under concurrency.
- Account-level daily budget cap per ad connection (`PUT …/connections/:id/limits`,
  `spend:approve`), enforced with the company spend guard; migration 0024.
- Operations page and monitoring thresholds page (EN/AR); ADR-0035.

## [0.22.0] — 2026-12-16 — Phase 21: Media buying intelligence

### Added

- Editable expertise base (principles, rules of thumb, warnings, benchmarks) tagged by platform,
  objective, industry and decision category, with optimistic versioning, append-only revision
  history, JSON import, and import of Phase 16 advisor notes; the AI advisor grounds on it.
- CRM-first campaign economics (cost per qualified lead and attendance, CAC, ROAS, gross profit,
  POAS with a company gross-margin setting).
- Explainable recommendation reports for budget, platform, audience, creative, objective and lead
  quality: measured factors with sources, applied expertise and benchmarks, track record of
  similar decisions, score; stored append-only and audited.
- Decision journal with measured baselines and automatic success/failure/inconclusive judging
  after the review window (scheduled job), manual override with note, all audited.
- Learning loop: judged outcomes scale future recommendation scores and are shown per expertise
  entry.
- Intelligence page (EN/AR) with recommendations, decision journal and expertise base.
- ADR-0034.

## [0.21.0] — 2026-12-16 — Phase 20: CRM integrations

### Added

- Read-only CRM connectors for HubSpot (contacts search), Zoho CRM v8 (Leads) and Salesforce
  (SOQL on Lead): encrypted customer-owned credentials, field and status mapping, watermark sync
  every `AD_SYNC_INTERVAL_MINUTES`, manual "Sync now", fatal-error stop. Contract-tested against
  stubbed APIs only; not live-verified. `GET/POST/PUT/DELETE /companies/{id}/crm/connections`,
  `POST …/connections/{id}/sync` (migration `0021`).
- Booking and attendance on leads (`booked`, `attended`), booking rate, show-up rate and cost per
  attendance in the lead-quality funnel.
- Generic signed lead webhook (`POST /companies/{id}/crm/hooks`) for any CRM, form or booking tool.
- Excel (.xlsx) lead import (`POST /companies/{id}/crm/leads/import-xlsx`) with zip-bomb limits;
  `booked`/`attended` CSV and Excel columns.
- Web: CRM connections page (connectors, mapping, webhooks), appointment flags on leads, Excel
  upload, appointment KPIs (EN/AR). ADR-0033.

### Fixed

- Several events for the same lead in one import batch are now folded in order instead of the
  later ones overwriting earlier changes.
- The shared HTTP client accepts `304 Not Modified` as an empty success.

## [0.20.0] — 2026-12-16 — Phase 19: Advertising platform completion

### Added

- TikTok (v1.3): ad group creation (Pangle placement, location ids from `/tool/region/`, age
  buckets, link-click and website-lead goals), single-image ad creation, Instant Form lead import
  via download tasks, ad-group (audience) insights. All created paused.
- Snapchat: lead import by signed webhook (`POST /connections/{id}/lead-hook`, public receiver
  `POST /api/v1/hooks/leads/{token}`), ad squad (audience) insights.
- Google Ads: responsive search and responsive display ads (paused), ad-group (audience) insights.
- `lead_hooks` table (migration `0020`) with token-bound RLS; `GET/PUT/DELETE
/companies/{id}/crm/hooks`.
- Web: "Set up lead webhook" for Snapchat connections; Google responsive-ad fields (EN/AR).
- ADR-0032; documented, source-dated platform limits in `docs/INTEGRATIONS.md`.

### Changed

- Google Ads default API version v22 → v26 (v22 is past Google's sunset date).
- Our own pre-flight validation messages for ad requests are now shown as `VALIDATION_FAILED`.

## [0.19.0] — 2026-12-16 — Phase 18: Commercial readiness

### Added

- Automatic onboarding: creating a company opens the workspace wizard, then the setup checklist.
- `GET /companies/{id}/setup`: setup checklist computed from live state (ADR-0031); mocks never
  count as done.
- Web: Setup checklist, Integration setup wizard (AI → ad platform → spend limits → KPI targets),
  Credentials card for the company's own AI API keys (EN/AR).
- Docs: `docs/USER_GUIDE.md`, `docs/ADMIN_GUIDE.md`, draft `docs/legal/` EULA, privacy policy and
  DPA (marked for legal review), ADR-0031.

### Fixed

- PROJECT_STATUS phase table for Phases 16–17.

## [0.18.0] — 2026-12-16 — Phase 17: Autonomous media buying

### Added

- Media-buying analysis engine (ADR-0030) and `GET /optimization/media-buying?days=`: per-campaign
  KPIs, health against company targets, fatigue signals, audience (ad set) comparison and
  budget-neutral reallocation proposals.
- `media_buying_targets` resource (targets and guard-rails).
- Ad-set daily insights (`ad_set_insights`, migration `0019`) from the mock and Meta adapters; the
  mock now has two synthetic audiences per campaign.
- Daily monitoring with the optimizer: `performance_alert` notifications (no changes made).
- Web: Media buying page (request a proposed budget change → approval queue) and KPI targets.

## [0.17.0] — 2026-12-16 — Phase 16: Real AI and creative production

### Added

- Real media adapters (ADR-0029): OpenAI Images, Google Imagen and Google Veo video behind the
  existing provider interfaces; enabled with `IMAGE_PROVIDERS` / `VIDEO_PROVIDERS` and priced only
  from `IMAGE_MODELS_*` / `VIDEO_MODELS_GEMINI`. Contract-tested; **not verified live**.
- Per-company media credential (`creative_settings.credentialSecretId`); secrets are bound to the
  provider they were stored for and are never sent to another vendor.
- `GET /companies/:id/ai/readiness`: per-capability readiness (local checks, no provider calls).
- Hybrid knowledge search (keyword + local embeddings with reciprocal-rank fusion), Arabic letter
  folding, `POST /knowledge/reindex`; migration `0018_knowledge_embeddings`.
- Founder expertise notes (`expertise_note` resource) and the AI advisor
  (`POST /optimization/advisor`: strategy, content, ads) grounded in metrics, open
  recommendations, expertise and knowledge; mock and synthetic data labelled; text only.
- Creative QC `brand_palette` warning for generated PNG images (in-process decoder).
- Web: AI advisor page, expertise notes, AI readiness card, knowledge re-index (EN/AR).

### Changed

- Gemini image responses with no images (e.g. safety-filtered) now fail instead of returning an
  empty result.

## [0.16.0] — 2026-12-16 — Phase 15: Real advertising integrations

### Added

- Live ad-platform adapters (ADR-0028) for Meta (Graph API), TikTok (API for Business), Snapchat
  (Marketing API) and Google Ads (REST): OAuth, accounts, daily insights, campaign/ad set/ad
  structure, status per level, budgets, paused creation where the API supports it, image upload
  and lead-form retrieval. Contract-tested with stub HTTP; **not verified against live accounts**.
- Shared outbound HTTP client: per-platform host allow-list, no redirects, timeouts, retries with
  backoff and `Retry-After`, per-account rate limiting, typed errors without response bodies.
- Developer-app administration (`/admin/ad-apps`, encrypted secrets, key rotation, audit) — a
  platform stays on the mock until its app is enabled.
- Ad management API and UI: structure tree, per-level pause/resume requests, connection settings
  (page/profile, auto-sync), ad set and ad creation through approval (ads only from approved,
  QC-passed creatives), lead import into the CRM (`source: ads`).
- Scheduled `ad_sync` job (insights for the last 3 days plus new leads; `AD_SYNC_INTERVAL_MINUTES`).
- Migration `0017_ad_platform_apps`; ROADMAP phases 15–18.

### Changed

- `AdPlatformAdapter.setCampaignStatus` replaced by `setStatus` with a level; the mock now has a
  synthetic ad set and ad per campaign.
- Live-write refusals (`LIVE_AD_WRITES_DISABLED`) now happen when a change is requested as well as
  at execution.
- The `ads_create_ad_set` / `ads_create_ad` tools are sensitive (approval) and listed to MCP clients
  with the right permissions.

## [0.15.0] — 2026-12-15 — Phase 14: Windows deployment and commercial readiness

### Added

- Offline licensing (ADR-0026): Ed25519-signed `AMOS1` tokens, editions and features, company and
  seat limits enforced in PostgreSQL (`app_license_usage`, migration `0016`, role `amos_license`),
  14-day grace, read-only mode with safety exemptions, `license` CLI, admin card and banner.
- Deployment (ADR-0027): `deploy/sql` least-privilege provisioning, Windows PowerShell scripts
  (install, service task, DPAPI secrets, backup, restore, upgrade with rollback, key rotation,
  uninstall), release packaging with SHA-256 manifest, Dockerfile, the API serving the built web
  app (`WEB_DIST_DIR`).
- Install/backup/restore drill script and CI jobs `install-drill`, `container`, plus the
  `Windows install` workflow.
- Common/breached password list (ASVS 2.1.7, SecLists, MIT).
- Docs: LICENSING, WINDOWS_DEPLOYMENT, CLOUD_DEPLOYMENT; API and database docs for Phases 13–14.

## [0.14.0] — 2026-12-15 — Phase 13: Security, integration and performance testing

### Added

- Account security (PP-01…PP-05, PP-08): TOTP MFA with hashed recovery codes and per-company
  enforcement; password reset; email verification and verified email change; email invitations
  with role cap; progressive lockout with admin unlock; `EmailAdapter` with SMTP and mock
  implementations (migrations `0012`, `0013`).
- Governance (PP-06, PP-07): platform audit API, security alerts, tenant audit CSV export,
  per-company retention windows and the `retention:run` maintenance CLI.
- Real AI provider adapters (PP-14, ADR-0023): Anthropic, OpenAI and Gemini behind
  `AI_PROVIDERS`, customer-owned vault keys per company, egress allow-list, contract tests with
  recorded fixtures (migration `0014`). Not sandbox-verified.
- OAuth 2.1 for external MCP clients (PP-13, ADR-0024): discovery metadata, dynamic registration,
  PKCE S256, consent page, scopes, refresh rotation with reuse detection, revocation, Connected
  apps on the Account page (migration `0015`).
- Master-key rotation CLI `keys:rotate` with a rotation drill test (PP-09).
- Production startup rules: database-role check, https CORS origins, SMTP with TLS, mandatory
  verification and privileged MFA (PP-10, PP-11).
- PP-12: authenticated OWASP ZAP API scan as a CI job, dependency-free load test with p95
  budgets, `docs/THREAT_MODEL.md`, `docs/ASVS_L2_CHECKLIST.md`, `docs/SECURITY_OPERATIONS.md`,
  `docs/PERFORMANCE.md`; ADR-0025.

### Changed

- Every API response now sends `Cache-Control: no-store`.

### Fixed

- Error responses from download routes (e.g. subtitles) were sent with the download's content type
  and attachment header; errors are now always JSON (found by the ZAP scan).
- Paths outside `/api` and `/.well-known` returned the framework's HTML 404 page; they now return
  the JSON error envelope (found by the ZAP scan).
- Flaky CRM test that depended on random mock campaign IDs.

## [0.13.0] — 2026-12-15 — Phase 12: Complete UX

### Added

- In-app notifications: approval requested/decided, emergency stop, automatic optimiser action and
  scheduled report ready; recipients resolved by permission; private per user by RLS; no personal
  data in notifications. Bell with unread count in the navigation and a Notifications page (EN/AR).
- Dashboard home: unread notifications, pending approvals, open recommendations, last-7-day KPIs
  (mock-labelled), setup progress; widgets the role cannot see are not requested.
- Assistant conversation history (reopen previous conversations).
- Automated WCAG 2.2 AA audit (axe) of every workspace page in English and Arabic; Arabic E2E
  journey; `docs/ACCESSIBILITY.md`; migration `0011_notifications`; ADR-0022.

### Fixed

- Accessibility: AI settings usage meter inside its definition; analytics chart roles.

## [0.12.0] — 2026-12-15 — Phase 11: Continuous learning and optimisation

### Added

- Playbook: founder/starter/imported rules with written rationale; JSON export/import.
- Deterministic decision engine with evidence and sample-size confidence; idempotent runs (manual
  and daily job) that expire stale recommendations.
- Feedback loop: accept (→ approval request), dismiss, "useful?" feedback, per-rule performance with
  observed KPI change after decisions.
- Autonomy policy: only high-confidence pauses auto-apply, at autonomy level 3 with auto-apply on,
  daily cap, never during an emergency stop.
- Experiments: 2–4 variants, two-proportion / Poisson z-tests, Bonferroni, minimum events, CI.
- `AMOS_LIVE_AD_WRITES` master switch (default off) for live ad-account changes.
- Recommendations, Playbook and Experiments pages (EN/AR). Migration `0010_optimization`, ADR-0021.

## [0.11.0] — 2026-12-15 — Phase 10: CRM, sales and lead quality

### Added

- Leads with envelope-encrypted contact details, masked for read-only roles; manual entry, CSV import
  (per-line errors, upsert by external id) and a mock CRM adapter behind a provider-neutral contract.
- Explainable rule-based lead scoring; last-touch campaign attribution; conversion analysis (funnel,
  lead quality rate, close rate, CAC, CRM ROAS) by campaign and source.
- Analytics KPIs lead quality rate and CAC now use CRM data when present.
- Personal-data retention window with a daily anonymisation job; right-to-erasure endpoint.
- Leads and Lead quality pages (EN/AR) under a new "Sales & CRM" navigation group.
- Migration `0009_crm` (tenant RLS), ADR-0020, API/unit/browser tests.

### Fixed

- Re-importing a CSV without a `value` or `status` column no longer resets stored values.

## [0.10.0] — 2026-12-14 — Phase 09: Performance analytics and reporting

### Added

- Objective-aware KPI engine in `@amos/shared` (awareness, reach, traffic, engagement, video views,
  lead generation, sales, app installs, retargeting); approximate KPIs labelled; division by zero → "—".
- Analytics overview API and page: filters, previous-period comparison, per-objective scorecards
  that state which KPIs are _not_ used, accessible daily spend chart with table view, campaign table.
- CSV export (UTF-8 BOM, formula-injection neutralised).
- Stored reports with optional mock-labelled AI summary; weekly/monthly schedules that re-check the
  creator's permission at run time. Reports page EN/AR.
- `JobsModule`: shared `SKIP LOCKED` job queue now used by campaigns and reports.
- Migration `0008_reports` (tenant RLS). ADR-0019. Playwright analytics journey.

## [0.9.0] — 2026-12-14 — Phase 08: Campaign creation and management

### Added

- Campaigns (ADR-0018): lifecycle draft → pending approval → scheduled/active ⇄ paused → completed →
  archived; only approved (QC-gated) creatives; optimistic locking; platform campaigns created
  paused and activated under the spend lock.
- Spend controls: fail-closed committed-budget limit and per-campaign daily cap under a row lock;
  optional four-eyes approval rule; emergency stop (pauses running/scheduled campaigns, withdraws
  pending requests; clearing resumes nothing).
- Every launch/resume is a `campaign_launch` approval re-validated at execution; Phase 07 platform
  resumes and budget changes now pass the same guard.
- Job worker with identifier-only `scheduled_jobs` queue (`SKIP LOCKED`), campaign start/end.
- Migration `0007_campaigns_spend`; error codes `SEPARATE_APPROVER_REQUIRED`, `CREATIVE_NOT_APPROVED`.
- Web: Campaigns page (create, submit, withdraw, pause, end, archive, emergency stop) and Spend
  controls page (EN/AR).
- Tests: API e2e (fail-closed limits, daily cap, concurrent submissions, approval exactly once,
  stale approvals, four-eyes, scheduling, emergency stop across all spend paths), catalog test that
  every `company_id` table has FORCE RLS, job-queue isolation, Playwright campaign journey.

## [0.8.0] — 2026-12-14 — Phase 07: Ad platform integrations (mock adapters)

### Added

- Ad platforms (ADR-0017): `AdPlatformAdapter` contract and registry; `MockAdPlatformAdapter` +
  `MockOAuthServer` for Meta, TikTok, Snapchat and Google Ads (clearly labelled `mode: "mock"`).
- OAuth authorization code + PKCE S256 with hashed, single-use, user-bound, 10-minute state;
  callback re-checks `integrations:manage`; fixed redirect targets; mock consent endpoint accepts
  only the registered redirect URI.
- Envelope-encrypted tokens per connection, server-side refresh, disconnect destroys tokens.
- Read-only insights sync (≤ 93 days, idempotent upsert, `mock` flag on every row) and insights API.
- Platform writes (`ads_set_campaign_status`, `ads_set_daily_budget`) as sensitive tools: UI, chat
  and MCP requests always become approval requests; budgets need `spend:approve`.
- Migration `0006_ad_integrations` (`ad_connections`, `oauth_states`, `ad_insights`, FORCE RLS).
- Error code `INTEGRATION_FAILED` (502); `APP_BASE_URL` setting.
- Web: Ad platforms page (connect, accounts, sync, performance table, change requests) EN/AR.
- Tests: PKCE/state unit tests, API e2e (state replay, foreign user, forged/expired state, redirect
  tampering, PKCE mismatch, encrypted tokens, refresh, tenant isolation, approval-only writes),
  Playwright ad-platform journey.

## [0.7.0] — 2026-12-14 — Phase 06: Video production and creative QC

### Added

- Video (ADR-0016): `VideoProvider` interface, registry and `MockVideoProvider` (storyboard
  frames); `FfmpegRenderer` (separate process, no shell, timeout, concurrency limit, temp-dir
  cleanup, WebM/VP8); budget-metered; output through the secure asset pipeline; failures stored
  with their reason. `POST /video/generate`, `GET /video/providers`.
- Subtitles: `buildSubtitles`, WebVTT/SRT export endpoints; motion templates (aspect, duration,
  fps, fades, style notes).
- Creative QC: `qc_review` records with automated checks (brand, length, media, scan, subtitles,
  aspect vs channel, mock content) and a mandatory four-item human checklist; approval guard
  (`QC_NOT_PASSED`) bound to the exact creative version; QC endpoints.
- Resource transition guards; `managed` kinds ('generated' / 'system') protecting plans, AI output,
  videos and QC reviews from forgery through the generic API.
- Web: Video studio (player with subtitles track, VTT/SRT download), Motion templates, QC panel on
  creatives, media pickers when composing creatives (EN/AR).
- CI installs FFmpeg; tests: API video/QC e2e (6), renderer unit tests, subtitle tests, Playwright
  video journey and QC-gated approval.

## [0.6.0] — 2026-12-14 — Phase 05: Creative design and image production

### Added

- Copywriting (`POST /creative/copy/generate`): 1–5 variants per brief, per-variant brand check and
  channel/format length limits (`copyLimit`), products/audiences as untrusted context, no tools.
- Image generation (ADR-0015): `ImageProvider` interface, `ImageProviderRegistry`,
  `MockImageProvider` (deterministic synthetic PNGs), per-company `creative_settings` for provider
  swap without code changes; budget-metered; output stored only through the secure asset pipeline.
- Design templates, creatives composed from copy variants (+ image, template) with review and
  `content:approve` approval.
- Web: Copywriting, Image studio, Design templates, Creatives, Creative providers (EN/AR).
- Tests: API creative e2e (7), PNG/mock provider unit test, full-stack Playwright creative journey.

### Changed

- `BudgetService` is exported by the AI module for non-LLM metered features.

## [0.5.0] — 2026-12-14 — Phase 04: Market research and marketing strategy

### Added

- `SafeFetcher` (ADR-0014): SSRF-safe https fetcher with per-company domain allow-list, DNS answer
  vetting, connection pinning, re-validated redirects, size/time limits and HTML-to-text.
- Research: `research_settings` (allowed domains), competitors, research reports;
  `POST /research/fetch` (saves to knowledge, audited) and `POST /research/reports/generate`
  (sources passed as untrusted data, no tools, failed sources reported).
- Strategy: strategies with review/approval transitions; objective profiles for nine objectives
  (primary, secondary and misleading KPIs, channels); deterministic `buildPlanSkeleton` (KPIs,
  exact budget split, timeline) with AI-written rationale only; `POST /strategy/plans/generate`,
  `GET /strategy/objectives`. Approving a plan requires `spend:approve`.
- `AiService.generate()` for single-shot feature generation under the same budget and guardrails.
- AI tools `research_list_competitors` and `strategy_kpis_for_objective` (read-only).
- Web: Competitors, Research (fetch, generate, report view), Research domains, Strategies (status
  actions), Campaign plans (generator with live KPI profile, plan view) — EN/AR, responsive.
- Tests: shared planning/objective tests, API research/SSRF/planning e2e (23), web PlansPage tests,
  full-stack Playwright strategy journey.

### Changed

- Model calls share one metered helper (reserve → call → settle/release).
- `ResourceListPage` supports generator-only kinds (`allowCreate`, `allowEdit`, `refreshKey`).

## [0.4.0] — 2026-12-14 — Phase 03: Company, brand identity and asset management

### Added

- Typed document resources (ADR-0012): `resources` table, `ResourcesService` (per-kind RBAC,
  Zod validation, status transitions, optimistic concurrency, audit) and generic API.
- Workspace kinds: company profile and brand kit (singletons), products/services, audiences.
- Brand intelligence: `checkBrandCompliance` (shared; banned terms incl. Arabic, required phrases,
  disclaimer, shouting, exclamations, length), `POST /brand/check`, `brand_check_text` AI tool,
  company memory and brand guidelines in AI context (as untrusted data), brand check on every AI reply.
- Secure asset library (ADR-0013): content sniffing allow-list, malware-scan hook (ClamAV/EICAR),
  size and per-company quota under lock, safe downloads, local-disk storage adapter.
- 16 new permissions for later phases; error codes `VERSION_CONFLICT`, `INVALID_STATUS_TRANSITION`,
  `UNSUPPORTED_MEDIA_TYPE`, `FILE_REJECTED`, `URL_NOT_ALLOWED`, `FETCH_FAILED`.
- Web: company workspace with permission-aware navigation, onboarding wizard, profile, brand kit with
  live compliance check, products, audiences, assets, knowledge base, AI assistant chat (mock
  labelled), approvals, members and AI settings/usage; shared UI components; responsive layout;
  EN/AR translations with a parity test.
- Full-stack Playwright journeys against the real API and PostgreSQL (desktop + mobile), run in CI.

## [0.3.0] — 2026-12-14 — Phase 02: AI orchestration and knowledge engine

### Security (pre-merge hardening)

- Atomic budget reservations (`ai_budget_reservations`, advisory lock) so concurrent AI calls cannot
  exceed limits; reservations released on provider failure.
- `ToolExecutor` re-reads the actor's role from the database before every execution.
- Strict tool input schemas; approval decision logic moved from controller to `AiService`.
- Tool output redaction now walks values instead of re-parsing truncated JSON.
- Tests: concurrent budget, concurrent approval (exactly-once), demotion revalidation, cross-tenant
  tool arguments, injected-instruction tool escalation.

### Added

- Provider-independent AI layer: `LlmProvider` contract, `ProviderRegistry`, and `MockLlmProvider`
  (synthetic, clearly labelled output; `mock: true` in every response and audit record).
- `AiService` orchestration: private per-user conversation memory, company-scoped knowledge
  retrieval with citations, nonce-delimited untrusted-data wrapping, PII redaction, secret redaction,
  injection-signal auditing, bounded tool loop.
- Tool system: `ToolRegistry` + `ToolExecutor` (registry → RBAC → Zod → risk policy → service layer →
  redaction → audit) and built-in tools `knowledge_search`, `company_get_profile`,
  `knowledge_add_note` (write), `knowledge_delete_document` (sensitive, always needs approval).
- Generic approvals workflow (`approvals` table, claim-once with expiry, execution with the approver's
  permissions).
- Knowledge engine: documents, chunking, PostgreSQL full-text search (EN + AR) with GIN index.
- Cost controls: per-company AI settings with kill switch, monthly token and cost limits enforced
  before every provider call, per-request output cap, append-only `ai_usage` ledger.
- MCP Streamable HTTP endpoint (`/companies/{id}/mcp`) via the official SDK, session + CSRF auth,
  permission-filtered tools.
- Permissions `ai:use`, `ai:settings`, `knowledge:read`, `knowledge:manage`, `approvals:read`,
  `approvals:decide`; error codes `AI_DISABLED`, `AI_BUDGET_EXCEEDED`, `AI_PROVIDER_UNAVAILABLE`,
  `APPROVAL_NOT_PENDING`.
- Migrations `0002_ai_knowledge` and `0003_ai_security` (FORCE RLS on all new tables, owner-only
  conversation policies, immutable usage ledger).
- Tests: `ai.e2e`, `mcp.e2e`, `guardrails.test`, Phase 02 RLS cases. ADR-0011.
- SECURITY.md release blockers PP-13 (MCP OAuth for external clients) and PP-14 (real AI providers).

## [0.2.0] — 2026-12-14 — Phase 01: Core backend, database, authentication and security

### Added

- Database schema and migrations: `users`, `sessions`, `companies`, `memberships`, `audit_events`,
  `secrets`; security migration with the `amos_app` role, grants, FORCE row-level security policies,
  append-only audit triggers and CHECK constraints. Programmatic migrator (`db:migrate`).
- `Db.tx()` data-access boundary: every transaction runs as `amos_app` with tenant/user context.
- Authentication: Argon2id hashing, password policy, opaque server-side sessions in hardened cookies,
  idle/absolute expiry, logout / logout-all, account lockout, credential-endpoint throttling,
  uniform errors with timing equalisation, optional self-registration (off by default).
- CSRF protection: session-bound token header + Origin / Sec-Fetch-Site validation.
- Multi-tenancy & RBAC: companies, memberships, 6 roles, 8 permissions (`@amos/shared`), global
  default-deny `AuthGuard` + `PermissionGuard`, anti-escalation, last-owner protection, read-only
  platform admins, company deletion with confirmation.
- Audit logging for auth, company, member and secret events; paginated audit API.
- Encrypted credential vault: AES-256-GCM envelope encryption, key ring with rotation, AAD binding to
  company and secret id, write-only API, audited internal `reveal()`.
- `admin:create` CLI to bootstrap platform administrators.
- Web: sign-in form, session handling with in-memory CSRF token, companies panel, EN/AR strings.
- Tests: auth, tenancy, RLS (DB-level), secrets integration suites on real PostgreSQL; vault, password
  and token unit tests; shared RBAC tests; Playwright sign-in journey.
- ADR-0009 (sessions & CSRF), ADR-0010 (database roles & migrations).
- Audit record `platform_admin.access` for every cross-tenant read by a platform admin.
- Mandatory pre-production security acceptance criteria PP-01…PP-12 (SECURITY.md, ROADMAP).

### Changed

- `DATABASE_URL` is now required; readiness no longer reports `not_configured` in practice.
- Removed the unused `platform_admin` membership role (platform admin is a user flag).

### Fixed

- CI: shared contracts are built before lint; Vite binds to 127.0.0.1 so Playwright's web server
  check succeeds on GitHub runners (Phase 00 follow-up, merged to `main`).

## [0.1.0] — 2026-12-14 — Phase 00: Foundation & Architecture

### Added

- pnpm workspace monorepo: `apps/api` (NestJS 12), `apps/web` (React 19 + Vite 8), `packages/shared`.
- Shared contracts: centralized error codes with HTTP mapping, API error envelope, health schema,
  role catalogue, locale/RTL helpers.
- API foundation: URI versioning (`/api/v1`), Swagger/OpenAPI (`/api/docs`), Zod-validated
  environment config, Zod validation pipe, global exception filter, pino structured logging with
  redaction, request IDs, Helmet, CORS allow-list, global rate limiting, body size limits,
  PostgreSQL pool with readiness check, Drizzle ORM/kit configuration, graceful shutdown.
- Web foundation: i18next with English and Arabic, automatic `dir="rtl"`, typed runtime-validated
  API client, system status view.
- Tests: Vitest (shared, API unit + HTTP integration via Supertest, web components), Playwright smoke.
- Tooling: strict TS config, type-aware ESLint, Prettier, EditorConfig, LF line endings.
- CI (GitHub Actions): quality, E2E, and security jobs (pnpm audit, license policy, Gitleaks);
  Dependabot for npm and Actions.
- Security: install-script allow-list, esbuild override for GHSA-67mh-4wv8-2f99, license policy script.
- Documentation: README, AGENTS/CLAUDE, PROJECT_MASTER/STATUS, ROADMAP, SECURITY, CONTRIBUTING,
  docs/* (PRD, SRS, architecture, database, API, integrations, AI orchestration, testing,
  deployment, troubleshooting) and ADRs 0001–0008.
