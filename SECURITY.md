# Security Policy

## Reporting a vulnerability

Report privately to the repository owner. Do not open public issues for vulnerabilities.
Include reproduction steps and affected versions. Target acknowledgement: 3 business days.

## Security baseline (OWASP ASVS-aligned)

| Control                                                              | Status (Phase 00)                                                                                                                                                                                    | Target phase |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Security headers (Helmet, CSP)                                       | Implemented, tested                                                                                                                                                                                  | 00           |
| CORS allow-list                                                      | Implemented (env `CORS_ORIGINS`)                                                                                                                                                                     | 00           |
| Rate limiting                                                        | Implemented globally (`@nestjs/throttler`), health exempt                                                                                                                                            | 00           |
| Body size limits                                                     | Implemented (JSON 1 MB, form 100 KB), tested                                                                                                                                                         | 00           |
| Structured errors, no leakage                                        | Implemented, tested (no stack traces in responses)                                                                                                                                                   | 00           |
| Log redaction                                                        | Implemented (auth headers, cookies, tokens, passwords)                                                                                                                                               | 00           |
| Config validation (fail fast)                                        | Implemented (Zod)                                                                                                                                                                                    | 00           |
| Server-side input validation                                         | `ZodValidationPipe` implemented                                                                                                                                                                      | 00           |
| Request IDs / traceability                                           | Implemented; unsafe inbound IDs rejected                                                                                                                                                             | 00           |
| Dependency audit                                                     | `pnpm audit` in CI; Dependabot weekly                                                                                                                                                                | 00           |
| License compliance                                                   | `pnpm check:licenses` blocks copyleft                                                                                                                                                                | 00           |
| Secret scanning                                                      | Gitleaks in CI                                                                                                                                                                                       | 00           |
| Install-script allow-list                                            | pnpm `onlyBuiltDependencies`                                                                                                                                                                         | 00           |
| Authentication (Argon2id, server-side sessions, lockout, throttling) | Implemented, tested (ADR-0009)                                                                                                                                                                       | 01           |
| MFA (TOTP)                                                           | Planned                                                                                                                                                                                              | later        |
| RBAC + least privilege                                               | Implemented: global default-deny guards, permission matrix, anti-escalation, tested                                                                                                                  | 01           |
| Tenant isolation (RLS)                                               | Implemented: FORCE RLS, `amos_app` role, DB-level tests (ADR-0005/0010)                                                                                                                              | 01           |
| CSRF protection                                                      | Implemented: session-bound token + Origin/Sec-Fetch-Site checks, tested                                                                                                                              | 01           |
| Audit log (append-only)                                              | Implemented: transactional records; triggers block UPDATE/DELETE/TRUNCATE; tested                                                                                                                    | 01           |
| Encrypted credential storage                                         | Implemented: AES-256-GCM envelope, AAD tenant binding, key rotation, write-only API, tested                                                                                                          | 01           |
| SSRF protections                                                     | Implemented: `SafeFetcher` (https only, allow-list, DNS vetting/pinning, size/time limits), tested (ADR-0014)                                                                                        | 02/04        |
| Prompt-injection defenses                                            | Implemented: untrusted-data framing, tool policy, output sanitising, tested (docs/AI_ORCHESTRATION.md)                                                                                               | 02           |
| Secure file upload                                                   | Implemented: magic-byte sniffing, size/quota limits, optional ClamAV, safe serving (ADR-0013)                                                                                                        | 03           |
| Live ad-account writes                                               | Disabled by default: `AMOS_LIVE_AD_WRITES=false` blocks create/resume/budget on live connections below every caller; pausing always allowed (ADR-0021)                                               | 11           |
| Optimiser autonomy                                                   | Recommendations create approval requests; only high-confidence pauses may auto-apply at autonomy level 3 with auto-apply on (spend:approve), capped per day, never during an emergency stop (tested) | 11           |
| Spend limits, approvals, emergency stop                              | Implemented: fail-closed limits under a row lock (concurrency-tested), approval per launch/resume/budget change, optional four-eyes rule, emergency stop (ADR-0018)                                  | 07/08        |
| OAuth for ad platforms                                               | Implemented (mock adapters): code + PKCE S256, hashed single-use user-bound state, encrypted verifier/tokens, re-checked permission, fixed redirects; tested (ADR-0017)                              | 07           |
| Data retention / deletion                                            | Company hard-delete with cascade + retained audit record; expired-session purge. Retention windows planned                                                                                           | 01/13        |

## Secrets handling

- Never commit secrets. `.env` files are git-ignored; only `.env.example` is tracked.
- The only credentials in the repo are clearly-marked local development/CI database passwords
  (`amos_dev_password`, `amos_ci_password`) that grant access to throwaway local databases.
- Customer third-party credentials (ad platforms, AI providers) are stored envelope-encrypted with
  a context bound to company and connection, and never returned by any API after creation. Ad
  platform tokens are destroyed on disconnect (ADR-0017).

## AI safety controls

AI agents and tools are untrusted callers: they execute through the same authorization, validation,
spend-limit and approval layers as human users. See docs/AI_ORCHESTRATION.md.

Uploads (Phase 03, ADR-0013): content sniffing against an allow-list (SVG/HTML/executables
rejected), malware-scan hook (ClamAV or signature-only fallback marked `unscanned`), size limit and
per-company quota under lock, server-generated storage keys, sanitised names, downloads with
`nosniff` + sandbox CSP + attachment disposition. Resources: per-kind RBAC enforced in the service
(default deny), optimistic concurrency, audit per mutation.

Research (Phase 04, ADR-0014): all outbound fetching goes through `SafeFetcher` — https only,
per-company domain allow-list (empty by default), every resolved address checked against
private/reserved ranges with the connection pinned to the vetted IP, redirects re-validated, size and
time limits, HTML stripped to text; fetched content is untrusted data and report generation runs
without tools. Plan numbers are computed deterministically; approving a plan needs `spend:approve`.

Creative (Phase 05, ADR-0015): image prompts are brand-checked before any provider call and
PII-redacted per company setting; image cost is reserved against the AI budget before the call and
released on failure; provider output is treated as untrusted bytes and stored only through the
upload pipeline (content sniffing, malware scan, quota) — non-image output is rejected. Provider
selection requires `ai:settings`. Creative approval requires `content:approve`.

Video and QC (Phase 06, ADR-0016): FFmpeg runs as a separate process without a shell, with a
fixed argument list, private temp directory, timeout and concurrency limit; rendered files pass the
upload pipeline. Subtitles are served as text with markup neutralised and `nosniff`. A creative can
only be approved after a passing QC review of its exact version (server-side transition guard);
generated and system records (plans, AI output, QC reviews) cannot be forged or edited through the
generic API.

Implemented in Phase 02: a single `ToolExecutor` path (registry → RBAC → Zod → risk policy →
service layer → redaction → audit); sensitive tools always need human approval; approvals are
claimed atomically once, before expiry, by `approvals:decide` holders and re-checked with the
approver's permissions; per-company kill switch, monthly token/cost limits checked before every
provider call, append-only usage ledger; nonce-delimited untrusted data; PII redaction before
providers; secret redaction of model output and tool results; conversation memory private per user;
knowledge and tools scoped by RLS.

## Mandatory pre-production security acceptance criteria

The items below were deliberately deferred. **Each one is a release blocker:** no production or
customer deployment (Phase 14) may ship until every item is implemented, tested and signed off in
Phase 13. Status is tracked in `PROJECT_STATUS.md`.

| ID    | Requirement                                                                                                                                                                                                                              | Acceptance evidence                                                                    |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| PP-01 | **MFA (TOTP)** for all users; enforceable per company; mandatory for platform admins and owners; recovery codes (hashed)                                                                                                                 | Integration tests for enrolment, login with MFA, enforcement, recovery-code single use |
| PP-02 | **Password recovery**: single-use, hashed, short-lived (≤ 30 min) reset tokens; no account enumeration; all sessions revoked on reset                                                                                                    | Tests for expiry, reuse, enumeration-safe responses, session revocation                |
| PP-03 | **Email verification** before access to company data; verified change-of-email flow                                                                                                                                                      | Tests: unverified users cannot access tenant routes                                    |
| PP-04 | **Email delivery** through a configurable, customer-approved provider (SMTP/API) with rate limits                                                                                                                                        | Adapter + mock tests; no provider hard-coded                                           |
| PP-05 | **Invitations** by email with expiring, single-use tokens (replaces "user must already exist")                                                                                                                                           | Tests for expiry, role cap (no escalation), audit                                      |
| PP-06 | **Audit visibility**: platform-level audit API (logins, admin actions, company deletions) for platform admins; tenant audit export; alerting on suspicious events (lockouts, admin cross-tenant access)                                  | API + RBAC tests; admin cross-tenant reads already audited (Phase 01)                  |
| PP-07 | **Data retention**: per-company retention windows for audit, sessions, AI usage and knowledge; scheduled purge/archival by a dedicated maintenance role; retention of deleted-company audit trails defined (default 1 year) and enforced | Tests for purge jobs; documented legal basis                                           |
| PP-08 | **Account lockout abuse mitigation**: progressive delays or CAPTCHA-free challenge instead of hard lock for unknown IPs; admin unlock                                                                                                    | Tests; lockout cannot be used to deny service indefinitely                             |
| PP-09 | **Key management**: master key stored in OS key store (Windows DPAPI) or KMS, documented rotation and backup procedure                                                                                                                   | Rotation drill; restore drill                                                          |
| PP-10 | **Transport security**: HTTPS only, `COOKIE_SECURE=true`, HSTS, verified TLS configuration                                                                                                                                               | Config test + scan                                                                     |
| PP-11 | **Dedicated DB login role**: API connects as a non-superuser member of `amos_app`; migrations use a separate owner role                                                                                                                  | Startup check rejects superuser/BYPASSRLS connections in production                    |
| PP-12 | **Security testing**: threat model review, OWASP ASVS L2 checklist, DAST (ZAP), dependency and secret scans clean, external review of AI tool permissions                                                                                | Phase 13 report with no open high/critical findings                                    |
| PP-13 | **MCP authorization for external clients**: OAuth 2.1 per the MCP authorization spec, per-client scopes and revocation, before exposing `/mcp` to third-party clients                                                                    | Tests for token audience, scope enforcement and revocation                             |
| PP-14 | **Real AI providers**: each adapter reviewed for data handling and retention terms, provider-reported token usage used for budgets, customer-owned keys from the vault, timeouts and egress allow-list                                   | Contract tests with recorded fixtures; status `sandbox-verified` in INTEGRATIONS.md    |

### Status at Phase 13 (2026-12-15)

"Implemented" means built and covered by automated tests in this repository. Items marked **owner**
cannot be closed by development alone.

| ID    | Status                                                                                                                                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PP-01 | ✅ Implemented: TOTP MFA, hashed recovery codes, per-company enforcement, mandatory for owners/admins in production                                                                                    |
| PP-02 | ✅ Implemented: hashed single-use 30-min reset tokens, enumeration-safe, sessions revoked                                                                                                              |
| PP-03 | ✅ Implemented: verification required before tenant access (mandatory in production); verified email change                                                                                            |
| PP-04 | ✅ Implemented (SMTP adapter + mock, per-recipient limits); **owner**: real SMTP server, not verified live here                                                                                        |
| PP-05 | ✅ Implemented: expiring single-use invitations with role cap and audit                                                                                                                                |
| PP-06 | ✅ Implemented: platform audit API, tenant CSV export, security alerts, structured alert logs                                                                                                          |
| PP-07 | ✅ Implemented: per-company windows, `retention:run` under `amos_maintenance`, deleted-company trails kept 1 year                                                                                      |
| PP-08 | ✅ Implemented: progressive lockout, admin unlock                                                                                                                                                      |
| PP-09 | ✅ Versioned keys with rotation (`keys:rotate`, Windows `rotate-key.ps1`); Windows stores the key with DPAPI (machine scope, restricted ACL); restore drill automated in CI (Linux drill; Windows job) |
| PP-10 | ✅ Production config enforces https origins, Secure cookies, HSTS; **owner**: TLS on the target host                                                                                                   |
| PP-11 | ✅ Implemented: startup check rejects superuser/BYPASSRLS/owner logins in production                                                                                                                   |
| PP-12 | ⚠️ Threat model, ASVS L2 self-assessment, DAST in CI, dependency and secret scans done; **owner**: external pen test and external review of AI tool permissions                                        |
| PP-13 | ✅ Implemented: OAuth 2.1 + PKCE, audience binding, scopes, rotation, revocation (ADR-0024)                                                                                                            |
| PP-14 | ⚠️ Anthropic, OpenAI, Gemini adapters contract-tested with fixtures; **owner**: customer key and authorisation for a sandbox call, provider terms review                                               |

Status updated at Phase 14 (2026-12-15). Production release remains blocked until the ⚠️ items
and owner actions are closed.
