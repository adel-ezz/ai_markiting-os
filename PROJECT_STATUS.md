# Project Status

_Last updated: 2026-12-17_

The owner granted **standing authorization** (2026-12-14) to complete all roadmap phases autonomously,
merging each phase into `main` once its CI is green. Real-world financial or external actions remain
forbidden (no paid services, live ad spend, real publishing or customer communications).

## Phases

| Phase | Title                                 | Status                                       | Branch / merge     |
| ----- | ------------------------------------- | -------------------------------------------- | ------------------ |
| 00    | Foundation & architecture             | ✅ merged                                    | `main` @ `9b45c00` |
| 01    | Core backend, auth, tenancy, security | ✅ merged                                    | `main` @ `545b202` |
| 02    | AI orchestration & knowledge engine   | ✅ merged (incl. pre-merge hardening)        | `main` @ `2c697e8` |
| 03    | Company, brand identity, assets       | ✅ merged                                    | `main` @ `ae67de2` |
| 04    | Market research & strategy            | ✅ merged                                    | `main` @ `a9c0635` |
| 05    | Creative design & images              | ✅ merged                                    | `main` @ `ca3b94b` |
| 06    | Video & creative QC                   | ✅ merged (CI run 49335836817)               | `main` @ `7e51e24` |
| 07    | Ad platform integrations (mock)       | ✅ merged (CI run 49339053295)               | `main` @ `7e51e24` |
| 08    | Campaign creation & management        | ✅ merged (CI run 49343083528)               | `main` @ `7e51e24` |
| 09    | Performance analytics & reporting     | ✅ merged (CI run 49345608257)               | `main` @ `7e51e24` |
| 10    | CRM, sales & lead quality             | ✅ merged (CI run 49484483194)               | `main` @ `7e51e24` |
| 11    | Continuous learning & optimisation    | ✅ merged (CI run 49486923146)               | `main` @ `7e51e24` |
| 12    | Complete UX                           | ✅ merged (CI run 49489115318)               | `main` @ `7e51e24` |
| 13    | Security, integration & performance   | ✅ merged (CI run 49535507282)               | `main` @ `7e51e24` |
| 14    | Windows deployment & commercial ready | ✅ merged (CI runs 49546099442, 49546099439) | `main` @ `7e51e24` |
| 15    | Real advertising integrations         | ✅ merged (CI run 49756382991)               | `main` @ `dece6e6` |
| 16    | Real AI and creative production       | ✅ merged (CI run 49760362457)               | `main` @ `d216d5c` |
| 17    | Autonomous media buying               | ✅ merged (CI run 49762758516)               | `main` @ `4950fea` |
| 18    | Commercial readiness                  | ✅ merged (CI run 49765438568)               | `main` @ `de8024f` |
| 19    | Advertising platform completion       | ✅ merged (CI run 49836619349)               | `main` @ `d2bfed4` |
| 20    | CRM integrations                      | ✅ merged (CI run 49841994159)               | `main` @ `dda31d1` |
| 21    | Media buying intelligence             | ✅ merged (CI run 49847401016)               | `main` @ `618c0b0` |
| 22    | Autonomous operations                 | ✅ merged (CI run 50003061373)               | `main` @ `06a27f0` |
| 23    | Comprehensive system validation       | ✅ merged (CI run 50007043511)               | `main` @ `0ee8846` |
| 24    | Deployment readiness                  | ✅ merged (CI runs 50014693126, 50014692411) | `main` @ `d6174f8` |

The owner requested Phases 19–24 on 2026-12-16 (ROADMAP.md): live advertising writes stay
disabled, no paid API calls, no production signing keys, no real campaigns.

The owner requested Phases 15–18 on 2026-12-16 (ROADMAP.md). Same rules: no spending, publishing,
live budget changes or production credentials without explicit approval.

## Phase 24 acceptance checklist

- [x] Guided Windows setup with read-only preflight, local and server modes, first administrator
      and master-key copy; double-click launcher in the release (ADR-0037).
- [x] Run in CI on `windows-latest` (**Windows Server**): preflight, non-interactive wizard in local
      mode, backup, restore, key rotation, upgrade, uninstall; release archive published as an
      artifact.
- [x] Cloud: Compose stack with Caddy HTTPS, internal-only database, least-privilege provisioning,
      backups and retention; CI starts it and checks HTTPS, privileges, backups and a restart.
- [x] `TRUST_PROXY` explicit, spoofed forwarding headers ignored by default (`proxy.e2e.test.ts`).
- [ ] **Owner:** install on a physical Windows 10/11 desktop; choose a server or host before any
      cloud deployment (nothing is deployed or paid for).

## Phase 23 acceptance checklist

- [x] Customer journeys for seven industries (clinic, e-commerce, real estate, restaurant, B2B,
      education, mobile app), run concurrently through the full lifecycle on mock adapters, then
      cross-company isolation over HTTP and SQL (`journeys.e2e.test.ts`).
- [x] Media-buying validation on labelled synthetic scenarios per industry and every metric
      (CPM, CPC, CTR, CPL, CPA, CPI, frequency, conversion, lead quality, booking, attendance,
      sales, revenue, ROAS, CAC, gross profit, POAS) (`intelligence.scenarios.test.ts`).
- [x] Founder training: CSV/Excel/PDF knowledge import as disabled drafts, historical replay
      through the engine, versioned feedback with reasoning, accuracy over time (ADR-0036,
      `knowledge.e2e.test.ts`, `e2e/fullstack/knowledge.spec.ts`).
- [x] Existing technical and security suites re-run: unit, integration, Playwright (incl. a11y
      and RTL), load test, backup/restore drill, DAST, dependency audit, Gitleaks.
- [ ] **Owner:** independent penetration test (automated testing is not a pen test); evaluate the
      engine on real historical campaign data.

## Phase 22 acceptance checklist

- [x] Continuous monitoring: daily self-rescheduling job; anomalies, deterioration and per-ad
      creative fatigue (`operations.test.ts`, `operations.e2e.test.ts`).
- [x] Daily action plans stored append-only, audited, critical alerts to optimisation managers.
- [x] Automation unchanged and bounded: plan items never execute; platform changes need approval,
      spend limits and the emergency stop (ADR-0035).
- [x] Change log with prior state; rollback through a new approval, linked and audited; browser
      test (`e2e/fullstack/operations.spec.ts`).
- [ ] **Owner:** confirm ad-level insights against each real ad account (Meta, TikTok, Google);
      Snapchat ad-level collection is not built.

## Phase 21 acceptance checklist

- [x] Editable expertise base with revisions, optimistic versioning, import, advisor-note import
      (ADR-0034); advisor grounded on it.
- [x] Recommendations for budget, audience, creative, platform and objective judged by POAS, CRM
      ROAS, CAC or cost per qualified lead before CPL; every factor shows value, benchmark and
      source; reports stored append-only and audited (`intelligence.test.ts`,
      `intelligence.e2e.test.ts`).
- [x] Decision journal: baseline, automatic judging by scheduled job, manual override; outcomes
      feed recommendation scores and expertise track records.
- [x] Intelligence page (EN/AR) and browser test (`e2e/fullstack/intelligence.spec.ts`).
- [ ] **Owner:** review and replace the four starter expertise entries with your own rules and
      benchmarks; set the gross margin.
- Limit: outcomes are before/after comparisons on stored insights, not causal; with mock
  connections everything is synthetic and marked `mock`.

## Phase 20 acceptance checklist

- [x] HubSpot, Zoho and Salesforce read-only connectors with encrypted credentials, exact-host
      egress, mapping and watermark sync (ADR-0033); contract tests (`connectors.test.ts`).
- [x] Booking, attendance, sale and revenue stages; booking rate, show-up rate, cost per
      attendance; attribution by mapped campaign id and platform.
- [x] Generic signed webhook; CSV and Excel import validated row by row (`xlsx.test.ts`,
      `crm-connectors.e2e.test.ts`); browser test for the new page.
- [ ] **Owner:** run each connector once against a real (sandbox) CRM account; confirm the
      Salesforce client-credentials token request.

## Phase 19 acceptance checklist

- [x] TikTok ad groups (Pangle, location ids, age buckets, click/lead goals) and single-image ads,
      paused; Instant Form lead import; ad-group insights (ADR-0032).
- [x] Snapchat lead import by signed webhook (push only per Snap's docs); token-bound RLS, HMAC
      with replay window, idempotent import, audit (`lead-hooks.e2e.test.ts`, 4 tests).
- [x] Google responsive search and display ads with documented limits checked before sending.
- [x] Audience (ad set) insights for TikTok, Snapchat and Google; media-buying audience analysis now
      covers all four platforms.
- [x] Limits verified against official docs (sources and date in docs/INTEGRATIONS.md); Google
      default moved v22 → v26 (v22 sunset).
- [x] Contract tests (`live-adapters.test.ts`, 37 tests); UI for webhook setup and Google fields.
- [ ] **Owner:** live verification per platform; confirm Snap's signature scheme with its test
      endpoint; Meta v24.0 not re-verified (site unreachable from the build environment).

## Phase 18 acceptance checklist

- [x] Automated onboarding: a new company opens the workspace wizard, then the setup checklist.
- [x] Setup checklist computed server-side (`GET /setup`, ADR-0031); mocks never count as done;
      tested for progress, mock labelling, emergency stop, permissions and isolation.
- [x] Integration setup wizard (AI → ad platform → spend limits → KPI targets) reusing the real
      settings pages.
- [x] Customer-owned credentials: Credentials card (store/delete own AI keys, write-only); ad
      accounts via the customer's OAuth; developer apps per installation (ADR-0031).
- [x] Installation readiness: Windows installer (CI-tested on Windows Server), administrator guide.
- [x] Draft EULA, privacy policy and DPA in `docs/legal/`, marked for legal review.
- [x] User guide (`docs/USER_GUIDE.md`) and administrator guide (`docs/ADMIN_GUIDE.md`).
- [ ] Legal review by a lawyer; install on a physical Windows 10/11 desktop (owner actions).

## Phase 17 acceptance checklist

- [x] Objective-aware analysis (CPL, CPA, ROAS, CPI, CTR, CVR, frequency…) and health against
      company targets (`media_buying_targets`), unit-tested engine (ADR-0030).
- [x] Creative-fatigue signals (campaign level), audience analysis from ad-set insights (mock and
      Meta; migration `0019_ad_set_insights`, RLS forced).
- [x] Budget-neutral reallocation proposals; requesting one creates a normal approval request
      (tested: 202 `approval_required`, budget unchanged until approval).
- [x] Continuous monitoring with the daily optimizer: `performance_alert` notifications only.
- [x] Autonomy unchanged and strict (ADR-0021): only high-confidence pauses at level 3; emergency
      stop and audit history from earlier phases; experiments from Phase 11.
- [x] API e2e (`media-buying.e2e.test.ts`, 4 tests), engine unit tests (7), UI (EN/AR), Playwright.
- [x] Audience insights for TikTok, Snapchat and Google (Phase 19). Ad-level fatigue: Phase 22.

## Phase 16 acceptance checklist

- [x] Real media adapters behind the provider interfaces (ADR-0029): OpenAI Images, Google
      Imagen, Google Veo video; enabled by env, priced from operator catalogues; contract tests
      with stub HTTP (`media-adapters.contract.test.ts`). OpenAI video not used (API shut down).
- [x] Customer-owned media credentials per company, bound to their provider (mismatch refused
      before any call), audited per use.
- [x] AI readiness per capability (text, image, video, embeddings), local checks only.
- [x] Hybrid knowledge retrieval (FTS + local embeddings, RRF), re-index endpoint, tenant isolation
      tested; migration `0018_knowledge_embeddings`.
- [x] Founder expertise notes (`expertise_note`) and the grounded AI advisor (strategy / content /
      ads), mock-labelled, brand-checked, metered, never executing.
- [x] Creative QC brand-palette check (warning level) for generated PNG images.
- [x] API e2e (`ai-creative.e2e.test.ts`, 7 tests), unit tests (embedder, PNG decoder), UI (EN/AR)
      and Playwright journey (`advisor.spec.ts`).
- [ ] **Owner:** authorise one sandbox call per real provider with a customer key (PP-14).

## Phase 15 acceptance checklist

- [x] Live adapters for Meta, TikTok, Snapchat, Google Ads behind `AdPlatformAdapter`
      (ADR-0028); unsupported operations reject with `not_supported` (documented per platform).
- [x] OAuth per platform (Google with PKCE), token refresh before expiry, single shared refresh,
      reconnect state on auth failure.
- [x] Shared HTTP policy: egress allow-list, no redirects, timeouts, retries/backoff/Retry-After,
      per-account rate limiting (`ad-http.test.ts`, 9 tests).
- [x] Contract tests per adapter with a stub platform (`live-adapters.test.ts`, 25 tests).
- [x] Ad hierarchy management, settings, ad set / ad creation through approval, lead import into
      the CRM, scheduled sync, developer-app admin; end to end incl. the live path with a stubbed
      Graph API (`ad-live.e2e.test.ts`, 11 tests). UI (EN/AR) and Playwright journey.
- [ ] **Owner:** create developer apps, pass app review, confirm API versions, enable one platform
      and verify a real read call (docs/INTEGRATIONS.md → Activation). Status stays
      contract-tested until then.

## Phase 14 acceptance checklist

ROADMAP deliverables: Windows installer/service, backup/restore, licensing module, upgrade path,
operator docs. Acceptance: clean install on Windows 10/11; backup/restore drill; license
enforcement tests; release blocked unless PP-01…PP-14 are signed off.

- [x] Licensing: signed offline Ed25519 tokens, editions, company/seat limits enforced in the
      database under an advisory lock (concurrency-tested), grace period, read-only mode that keeps
      login, reads, campaign pause and emergency stop working; admin card and banner (EN/AR);
      `license` CLI (`keygen`, `issue`, `inspect`); ADR-0026, docs/LICENSING.md. 18 tests.
- [x] Backup/restore drill: `scripts/ops/install-restore-drill.mjs` provisions with least-privilege
      roles (`deploy/sql`), dumps as read-only `amos_backup`, restores to a fresh cluster and proves
      login with MFA, vault secrets and key rotation. Passed locally; CI job `install-drill`.
- [x] Windows scripts (`deploy/windows`): install, scheduled-task service as LOCAL SERVICE, DPAPI
      machine-scoped secrets with ACLs, backup, restore, upgrade with manifest check and rollback,
      key rotation/export, uninstall. Parse-checked with pwsh; executed by the `Windows install`
      workflow on `windows-latest` (Windows Server, not desktop Windows 10/11): green in run
      49546099439 (install, verify, admin, retention, backup/restore, key rotation, upgrade with
      tamper rejection, uninstall).
- [x] Release package (`scripts/release/package.mjs`) with SHA-256 manifest; the packaged API serves
      the web app (`WEB_DIST_DIR`). Dockerfile (non-root) with CI `container` job.
- [x] Breached/common password list (ASVS 2.1.7). Operator docs: WINDOWS_DEPLOYMENT,
      CLOUD_DEPLOYMENT, SECURITY_OPERATIONS; ADR-0027.
- [ ] Owner: clean install on a real Windows 10/11 desktop; generate the vendor license key and
      set `VENDOR_LICENSE_PUBLIC_KEY`; sign off PP items that need external action (pen test, live
      SMTP, AI sandbox call). Release stays blocked until then.

## Phase 13 acceptance checklist

| Criterion (ROADMAP)                  | Result                                                                                                                           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Threat model review                  | ✅ `docs/THREAT_MODEL.md` (STRIDE per trust boundary, residual risks)                                                            |
| DAST (OWASP ZAP)                     | ✅ authenticated API scan of every OpenAPI operation in CI (`dast` job); gate: no High alerts, no injection-class findings       |
| Load tests, performance budgets      | ✅ `scripts/load/load-test.mjs` (k6 not downloadable here; Node equivalent); all p95 budgets met, 0 errors (docs/PERFORMANCE.md) |
| Pen-test checklist                   | ✅ `docs/ASVS_L2_CHECKLIST.md` self-assessment; external pen test is an owner action                                             |
| No high/critical open findings       | ✅ pnpm audit clean, Gitleaks clean, ZAP gate in CI; ASVS gap 2.1.7 (breached-password list) is medium, planned for Phase 14     |
| PP-01…PP-14 implemented and verified | ⚠️ see SECURITY.md status: PP-09 storage/restore (Phase 14), PP-12 external review and PP-14 sandbox call need the owner         |

## Phase 12 acceptance checklist

| Criterion (ROADMAP)                       | Result                                                                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Full app navigation                       | ✅ permission-aware grouped navigation, bell, dashboard home linking every area                 |
| Accessibility (WCAG 2.2 AA), a11y audit   | ✅ axe scan of every workspace page EN + AR with data: 0 violations; manual checklist in docs   |
| Employee chat interface                   | ✅ assistant with conversation history (private per user)                                       |
| Notifications                             | ✅ in-app, permission-targeted, RLS-private per recipient (API + DB tests); email later (PP-04) |
| E2E coverage of primary journeys, EN + AR | ✅ English journeys per phase + Arabic journey (dashboard, notifications, chat history)         |

## Phase 11 acceptance checklist

| Criterion (ROADMAP)                                      | Result                                                                                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Experiment framework                                     | ✅ significance-aware analysis (unit-tested stats), recorded decisions, UI                                   |
| Recommendations from history + approved feedback         | ✅ playbook engine over synced history; feedback and outcomes per rule                                       |
| Recommendations explainable                              | ✅ stored evidence + rule rationale shown with every recommendation                                          |
| Autonomy never exceeds configured level/limits           | ✅ shared policy + API tests: level 2 none, emergency stop none, daily cap enforced, increases need approval |
| Founder expertise knowledge base / feedback loop (owner) | ✅ editable playbook with rationale, JSON export/import, rule performance                                    |
| Live advertising disabled until authorised (owner)       | ✅ `AMOS_LIVE_AD_WRITES=false` default, tested                                                               |

## Phase 10 acceptance checklist

| Criterion (ROADMAP)                      | Result                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| CRM connectors / import                  | ✅ CSV import + mock CRM sync; live HubSpot/Zoho/Salesforce need customer credentials      |
| Lead scoring                             | ✅ explainable rules with reasons (unit + API tests)                                       |
| Revenue attribution, conversion analysis | ✅ last-touch campaign; funnel, CAC, CRM ROAS; totals checked against SQL                  |
| Lead quality metrics computed            | ✅ conversion API + analytics KPIs (lead quality rate, CAC)                                |
| PII handling per retention policy        | ✅ encrypted contacts, masking by role, retention job, erasure; audit free of contact data |
| Tenant isolation, concurrency            | ✅ cross-tenant 403/404; concurrent edits → one 409                                        |

## Phase 09 acceptance checklist

| Criterion (ROADMAP)                      | Result                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| KPIs per objective, not CPL alone        | ✅ shared KPI engine; scorecards list KPIs not used per objective (unit + API tests)    |
| Dashboards, comparisons                  | ✅ Analytics page, previous-period deltas, accessible chart + table                     |
| Exports                                  | ✅ CSV, formula-injection tested                                                        |
| Scheduled reports                        | ✅ weekly/monthly via job queue; permission re-checked at run (tested); in-app only     |
| Aggregations consistent with source data | ✅ API test compares overview totals with direct SQL sums                               |
| Tenant isolation                         | ✅ cross-company report/schedule access denied (tested); RLS catalog test covers tables |

## Phase 08 acceptance checklist

| Criterion (ROADMAP)                                  | Result                                                                                        |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Campaign builder, budgets, scheduling                | ✅ API + UI; start/end via job worker (tested)                                                |
| Spend limits                                         | ✅ fail closed; daily cap + committed limit under row lock; concurrent submissions tested     |
| Approvals; every spend action has an approval record | ✅ launch/resume/budget change only via approval; re-validated at execution; four-eyes option |
| Emergency stop                                       | ✅ pauses, withdraws, blocks launch/resume/budget paths; clearing resumes nothing (tested)    |
| Only approved creatives                              | ✅ enforced at submit, execution and scheduled start                                          |
| Frontend                                             | ✅ Campaigns + Spend controls pages EN/AR; Playwright journey                                 |

## Known limitations (release blockers: SECURITY.md PP-01…PP-14)

- Real AI adapters (Anthropic, OpenAI, Gemini text; OpenAI/Imagen images; Veo video) are
  contract-tested only; the mock is the default until a customer key is configured and a sandbox
  call is authorised (PP-14). Knowledge retrieval is hybrid keyword + local hashing embeddings,
  not neural semantic search.
- Email (SMTP) is implemented but not verified against a live server; development uses the mock.
- Malware scanning requires ClamAV in production; without it uploads are marked "Not virus-scanned".
- Docker images are built only in CI (no daemon in the cloud container). ZAP runs only in CI.
- The vendor license public key is empty: until the owner generates it, development builds run
  in development licensing mode and a production build without a valid license is read-only.
- Ad platforms: live adapters exist but are contract-tested only and disabled until the owner's
  developer apps are enabled (docs/INTEGRATION_READINESS.md). Not supported: video ad creation on
  any platform, TikTok feed placements (needs video), Snapchat ad-level stats. Live writes other
  than pausing are disabled (`AMOS_LIVE_AD_WRITES`).
- Totals across currencies are flagged, not converted.
- CRM connectors (HubSpot, Zoho, Salesforce) are read-only and contract-tested only.
- Windows installation is CI-tested on Windows Server only; the cloud stack has never been
  deployed to a real server.

## Next execution step

All roadmap phases (00–24) are implemented. No further development phase is authorised; the
remaining work needs the owner, in the order of docs/FOUNDER_CHECKLIST.md: install on a Windows
10/11 desktop, vendor license key, SMTP, one paid test call per AI provider, developer apps and app
review per ad platform, a real CRM run, evaluation on real historical campaign data, the first
controlled live test, legal review and an external penetration test (docs/FINAL_AUDIT.md).
