# Testing Strategy

| Level           | Tool                                                      | Location                  | Scope                                                                                   |
| --------------- | --------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------- |
| Unit            | Vitest                                                    | `**/src/**/*.test.ts(x)`  | Pure logic, pipes, schemas, components                                                  |
| API integration | Vitest + Supertest (+ SWC for decorators)                 | `apps/api/test/*.test.ts` | Full Nest app over HTTP, security headers, error envelope                               |
| DB integration  | Vitest + real PostgreSQL                                  | `apps/api/test/`          | Repositories, RLS isolation (from Phase 01)                                             |
| E2E             | Playwright                                                | `apps/web/e2e/`           | User journeys in EN and AR; API mocked via `page.route` until full-stack E2E (Phase 12) |
| Security        | pnpm audit, Gitleaks, license check; ZAP + k6 in Phase 13 | CI                        | Dependencies, secrets, DAST, load                                                       |

## Rules

- New behavior ships with tests; bug fixes ship with a regression test.
- Tests never call real external services; use `Mock*` adapters and synthetic fixtures.
- Tenant-isolation tests are mandatory for every tenant-scoped repository (Phase 01+).
- Coverage targets (enforced from Phase 01): services ≥ 80% lines; security-critical code ≥ 90%.

## Running

```bash
pnpm test
```

```bash
pnpm test:e2e
```

From Phase 01 the API tests **require PostgreSQL 16**: `DATABASE_URL` must point to a disposable
database; a Vitest global setup applies migrations first. Verification queries use
`TEST_DATABASE_ADMIN_URL` (falls back to `DATABASE_URL`), which must see all rows — a superuser (as in
CI and docker-compose) or a `BYPASSRLS` role. Application code under test always runs as `amos_app`.

Security test inventory (Phase 01): `auth.e2e` (cookies, hashing, lockout, CSRF, origin, expiry,
revocation, throttling), `tenancy.e2e` (isolation, RBAC matrix, anti-escalation, last owner, platform
admin, audit, deletion), `rls.db` (DB-level isolation without HTTP, append-only audit),
`secrets.e2e` + `secret-vault` (no plaintext at rest or in the API, AAD binding, rotation, tampering).

Phase 02 inventory: `ai.e2e` (mock labelling, usage metering, knowledge isolation, untrusted-data
wrapping, injection signals, private memory, tool permission/validation/risk policy, approvals
claim-once/expiry/RBAC, PII and secret redaction, budgets and kill switch, usage-ledger immutability),
`mcp.e2e` (official SDK client: role-filtered tool list, tool calls through the policy layer,
auth/CSRF/tenant rejection), `rls.db` (Phase 02 tables), `guardrails.test` (redaction, nonce wrapper,
injection detection, chunking, mock provider, cost). Tests script the mock provider via
`MockLlmProvider.enqueue()` and inspect what would have been sent via `MockLlmProvider.requests`.

Phase 03 inventory: `workspace.e2e` (resource RBAC, validation, optimistic concurrency, singleton,
tenant isolation, brand check, brand memory in AI context), `assets.e2e` (content sniffing, active
content rejection, EICAR, size/quota incl. concurrency, download headers, isolation),
`file-sniffer.test`, `brand.test` (shared), web component tests and an EN/AR translation-parity test.

**Full-stack E2E** (`apps/web/e2e/fullstack/`): when `E2E_DATABASE_URL` is set, Playwright starts the
real API (migrations applied) and the built web app and runs user journeys against PostgreSQL
(desktop and Pixel 7 projects). CI runs them in the `e2e` job with a PostgreSQL service.

```bash
E2E_DATABASE_URL=postgres://amos:amos_dev_password@localhost:5432/amos pnpm test:e2e
```

Phase 23 system validation:

- `journeys.e2e` runs the whole lifecycle (onboarding → research → strategy → content → QC →
  spend controls → connect → campaign with approval-gated launch → sync → CRM attribution →
  report → optimisation → intelligence → daily plan) for seven industries **concurrently**, then
  checks every pair of companies for isolation over HTTP and directly in SQL. All adapters are
  mocks; every result is asserted to be labelled `mock`.
- `intelligence.scenarios.test.ts` (shared) holds **labelled synthetic** scenarios per industry
  (cheap leads vs profitable customers, ROAS, CPI, awareness, small samples, fatigue) and checks
  every KPI formula. Synthetic scenarios validate the logic only; they prove nothing about
  real-world performance.
- `knowledge.e2e` and `e2e/fullstack/knowledge.spec.ts`: founder file import, historical replay,
  versioned feedback and accuracy (ADR-0036).
- Existing suites cover the remaining Phase 23 areas: RTL/LTR and axe accessibility
  (`e2e/a11y.spec.ts`), load and p95 budgets (`scripts/load`), backup/restore drill, retries and
  rate limits (`ad-http.test.ts`), DAST (ZAP in CI). Automated security testing is **not** an
  independent penetration test.
