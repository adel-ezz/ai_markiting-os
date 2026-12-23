# Release Notes

## 0.25.0 — 2026-12-17 — first founder-validation release

**Who it is for:** the founder, to install, connect accounts and validate with real data under
strict limits. It is **not** a commercial release: no integration has been live-verified, live ad
writes other than pausing are off, and the legal drafts are not in force. See
[FINAL_AUDIT.md](FINAL_AUDIT.md).

### Getting it

- **Windows:** the `Windows install` GitHub workflow publishes `amos-0.25.0-win-x64` (a ZIP built
  on Windows, kept 30 days) as a build artifact. Or build it yourself on Windows:
  `pnpm install --frozen-lockfile`, `pnpm build`, `node scripts/release/package.mjs`. Extract it and
  double-click `Install AI Marketing OS.cmd`.
- **Linux server:** `deploy/cloud` ([CLOUD_DEPLOYMENT.md](CLOUD_DEPLOYMENT.md)).

Every release file is listed with its SHA-256 in `MANIFEST.sha256`; `upgrade.ps1` refuses a
release whose files do not match.

### What is new since 0.19.0

- **Phase 19:** TikTok ad groups, ads and lead import; Snapchat leads by webhook; Google responsive
  search and display ads; audience analysis on all four platforms.
- **Phase 20:** HubSpot, Zoho and Salesforce read-only connectors; booking, attendance, sale and
  revenue tracking; signed lead webhook; CSV/Excel import.
- **Phase 21:** media-buying intelligence judged by lead quality, sales, profit and ROAS; decision
  journal; editable expertise base.
- **Phase 22:** monitoring, anomaly and creative-fatigue detection, daily action plans, rollback,
  escalation, conflicting-change prevention, account-level budget caps; every recommendation with
  reasoning, evidence, expected impact, confidence and risks.
- **Phase 23:** founder knowledge import (CSV, Excel, PDF), historical replay, versioned feedback
  and accuracy over time; seven-industry validation suite.
- **Phase 24:** guided Windows setup with preflight and a single-computer local mode, cloud Compose
  stack with automatic HTTPS and backups, reverse-proxy trust setting.

### Upgrading from an earlier install

Windows: run `deploy\windows\upgrade.ps1` from the new extracted release (it backs up, migrates in
one transaction and rolls back if the new version is unhealthy). Database migrations 0020–0026 are
applied automatically.

### Known limitations

See [PROJECT_STATUS.md § Known limitations](../PROJECT_STATUS.md) and
[INTEGRATION_READINESS.md](INTEGRATION_READINESS.md).
