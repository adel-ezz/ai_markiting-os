# Final System Audit — Roadmap Phases 00–24

_Date: 2026-12-17. Version 0.25.0. Supersedes the Phase 14 audit (v0.15.0)._

**Nothing in this system has been verified against a live external service.** Every figure below
comes from automated runs in this repository; synthetic and mock data are labelled as such.

Classification used throughout:

1. **Implemented and tested** — code plus automated tests; no external service involved.
2. **Implemented, not live-verified** — a real adapter exists and is contract-tested against stubs
   of the documented API; it has never called the real service.
3. **Partially implemented** — works, with a documented gap.
4. **Blocked by external requirements** — needs an account, approval, payment or physical access
   that only the owner can provide.
5. **Not implemented.**

## 1. Phases

| Phases | Scope                                                                             | Status                       |
| ------ | --------------------------------------------------------------------------------- | ---------------------------- |
| 00–14  | Foundation, security, AI, brand, research, creative, ads (mock), CRM, UX, Windows | Merged, CI green             |
| 15–18  | Real ad/AI adapters, media buying, commercial readiness                           | Merged, CI green             |
| 19–22  | Platform completion, CRM connectors, intelligence, autonomous operations          | Merged, CI green             |
| 23     | Comprehensive validation                                                          | Merged (`0ee8846`), CI green |
| 24     | Deployment readiness                                                              | Merged (`d6174f8`), CI green |

## 2. Feature classification

| Feature                                                                                   | Class                                                | Evidence / gap                                            |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------- |
| Sessions, CSRF, MFA, reset, verification, invitations, lockout, RBAC                      | 1                                                    | `auth.e2e`, `account.e2e`, `tenancy.e2e`                  |
| Company isolation (FORCE RLS on every tenant table, 27 migrations)                        | 1                                                    | `rls.db`, `journeys.e2e` (7 companies, HTTP and SQL)      |
| Audit log, credential vault with key rotation, retention, licensing                       | 1                                                    | `secrets.e2e`, `licensing` tests, restore drill           |
| AI orchestration: budgets, approvals, MCP tools, prompt-injection defences, PII redaction | 1                                                    | `ai.e2e`, `mcp` tests                                     |
| Brand, assets (validated uploads), products, audiences, research, strategy                | 1                                                    | e2e suites per module                                     |
| Copy, image and video jobs, subtitles, creative QC and approval                           | 1 (mock generators)                                  | real generators are class 2                               |
| Campaigns with approval, spend limits, account caps, emergency stop                       | 1                                                    | `campaigns.e2e`, `operations.e2e`                         |
| Analytics, reports, KPI engine (CPM … POAS)                                               | 1                                                    | `intelligence.scenarios.test.ts` metric coverage          |
| CRM: leads, CSV/Excel import, signed webhook, funnel (booked, attended, won, revenue)     | 1                                                    | `crm-connectors.e2e`, `lead-hooks.e2e`                    |
| Media-buying intelligence: explainable recommendations, decision journal, expertise base  | 1 (synthetic data)                                   | real-world accuracy not evaluated                         |
| Founder training: file import, historical replay, versioned feedback, accuracy            | 1                                                    | `knowledge.e2e`, `knowledge.spec.ts`                      |
| Autonomous operations: monitoring, anomalies, fatigue, daily plans, rollback, escalation  | 1                                                    | `operations.e2e`                                          |
| Web app, EN/AR with RTL, accessibility checks                                             | 1                                                    | 30 Playwright tests incl. axe                             |
| Ad adapters: Meta (incl. Instagram placements), TikTok, Snapchat, Google Ads              | 2 → 4                                                | contract tests; needs developer apps and app review       |
| AI adapters: Anthropic, OpenAI, Gemini (text, image, video)                               | 2 → 4                                                | contract tests; needs keys and an authorised paid call    |
| CRM connectors: HubSpot, Zoho, Salesforce                                                 | 2 → 4                                                | contract tests; Salesforce token flow unverified          |
| SMTP email                                                                                | 2 → 4                                                | needs an SMTP account                                     |
| Windows install, backup, restore, upgrade, uninstall, guided setup                        | 1 on Windows Server CI; 4 for desktop                | physical Windows 10/11 install pending                    |
| Cloud Compose stack with HTTPS                                                            | 1 in CI (`localhost` certificate); 4 for a real host | no server chosen                                          |
| Live ad writes beyond pausing                                                             | 4                                                    | disabled until the owner sets `AMOS_LIVE_AD_WRITES=true`  |
| Video ad creation; TikTok feed placements; Snapchat ad-level stats                        | 5                                                    | documented in INTEGRATION_READINESS.md                    |
| Currency conversion                                                                       | 3                                                    | mixed currencies are flagged, not converted               |
| Semantic retrieval                                                                        | 3                                                    | keyword + local hashing embeddings, not neural embeddings |
| Scanned (image-only) PDF import                                                           | 5                                                    | text PDFs only                                            |
| Signed MSI installer / code signing                                                       | 5                                                    | PowerShell scripts; signing needs a certificate           |

## 3. Audit findings fixed in Phases 23–24

- A real date bug: imports accepted impossible dates such as 2026-02-30.
- A test that depended on which of two concurrent requests won the race (now deterministic).
- Out-of-date integration statuses in INTEGRATIONS.md, an out-of-date CRM adapter comment and an
  out-of-date README status.
- Behind a reverse proxy every client would have shared one rate-limit and lockout bucket; fixed
  with an explicit `TRUST_PROXY` (default off, spoofing tested).
- No placeholders, `TODO`/`FIXME` markers or duplicate modules were found in application code. The
  i18n test enforces identical English and Arabic key sets. `pnpm audit` reports no known
  vulnerabilities, and every production dependency has a permissive licence.

## 4. Test and security results (local run on 2026-12-17, v0.25.0)

- Unit and integration: API 393, shared 100, web 13. API tests run on a real PostgreSQL 16 and
  include cross-company access checks without HTTP, concurrency tests (budgets, approvals,
  licences, conflicting changes, feedback versions) and a 7-industry concurrent journey.
- Playwright: 30 passing (EN/AR, accessibility, full-stack journeys).
- Format, lint (0 warnings), typecheck, build: pass. License check: 180 packages, all permissive.
  `pnpm audit`: no known vulnerabilities. Gitleaks: no leaks.
- In CI only: OWASP ZAP DAST, container smoke test, install/restore drill, Windows install,
  cloud compose stack. CI results per phase are listed in PROJECT_STATUS.md.
- **Not done:** an independent penetration test and an external review of AI tool permissions.
  Automated security tests do not replace them.

## 5. Readiness by area (evidence-based)

| Area                      | Assessment                                                                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Software development      | Roadmap complete; all suites green; maintainable (ADRs 0001–0037, docs per module).                                                                       |
| Local installation        | Ready for the founder to try: guided setup tested on Windows Server in CI; not yet on a desktop PC.                                                       |
| AI functionality          | Works end to end with the labelled mock; real providers ready but unverified until a paid test call is authorised.                                        |
| Advertising integrations  | Built and contract-tested for four platforms; **none live-verified**; developer apps and app reviews outstanding; live writes off.                        |
| Media buying intelligence | Logic validated on labelled synthetic scenarios across seven industries; **real-world performance unproven** until evaluated on real campaign history.    |
| Automation                | Bounded by autonomy levels, approvals, spend and account caps, conflict guard and emergency stop; all tested. Recommendations never execute on their own. |
| Security                  | Strong automated coverage (RLS, RBAC, MFA, vault, audit, DAST, dependency and secret scans); independent pen test outstanding.                            |
| Commercial launch         | **Not ready.** Blocked by: live verification of at least one ad platform and AI provider, legal review, pen test, vendor license key, desktop install.    |

## 6. Required credentials and external dependencies

| Need                                                                            | Who provides   | Used for                               |
| ------------------------------------------------------------------------------- | -------------- | -------------------------------------- |
| Vendor licence key pair (offline)                                               | Owner          | Signing customer licences              |
| AI API keys (Anthropic, OpenAI, Gemini)                                         | Each customer  | Real AI                                |
| Developer apps: Meta (+ App Review), TikTok, Snap, Google Ads (developer token) | Owner          | Live ad platforms                      |
| CRM app credentials                                                             | Each customer  | HubSpot / Zoho / Salesforce sync       |
| SMTP account                                                                    | Owner/customer | Reset, verification, invitations       |
| Domain name (server or cloud only)                                              | Owner/customer | HTTPS (free Let's Encrypt certificate) |
| Code-signing certificate (optional)                                             | Owner          | Signed Windows scripts                 |

## 7. Estimated operating costs (planning figures, not quotes)

Assumptions: one company per installation at first, low email volume, AI paid by each customer on
their own key; prices change, so check before deciding.

| Item                                                      | Estimate                                                                                                                                                                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local Windows install                                     | US$0 hosting (customer hardware)                                                                                                                                                                                                                                   |
| Cloud: one Linux VM (2 vCPU, 4 GB) with the Compose stack | ~US$10–40/month; certificates free (Let's Encrypt)                                                                                                                                                                                                                 |
| Off-site backup storage                                   | ~US$1–5/month                                                                                                                                                                                                                                                      |
| Email                                                     | US$0 (Gmail/Outlook app password) to ~US$20/month (transactional service)                                                                                                                                                                                          |
| AI tokens (customer-paid, capped by budgets)              | e.g. list prices per million input/output tokens: Claude Haiku 5.5 US$0.10/0.50, Claude Sonnet 5.5 US$2/10, Claude Opus 5.5 US$4/20. A company generating ~200 pieces of content a month at ~3k tokens each uses ~0.6M tokens: well under US$10 on mid-tier models |
| Image/video generation                                    | Per image/second of video at the provider's price; capped by budgets                                                                                                                                                                                               |
| Ad platform APIs                                          | No API fee; ad spend is the customer's                                                                                                                                                                                                                             |
| Penetration test (one-off)                                | ~US$5,000–20,000                                                                                                                                                                                                                                                   |
| Code signing (optional)                                   | ~US$200–500/year                                                                                                                                                                                                                                                   |
| Legal review (one-off)                                    | Varies by jurisdiction                                                                                                                                                                                                                                             |

## 8. Exact blockers before commercial launch

1. Live verification of at least one ad platform (developer app, app review, one test account).
2. One authorised test call per AI provider you intend to sell (PP-14).
3. Lawyer review of docs/legal/ (drafts, not in force).
4. Independent penetration test (PP-12).
5. Vendor licence key generated offline.
6. Install on a physical Windows 10/11 desktop.
7. Evaluation of the recommendations on real historical campaign data.

The founder's step-by-step path through these is docs/FOUNDER_CHECKLIST.md.
