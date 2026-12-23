# Security Operations

Operator procedures for a production installation. Each procedure is backed by code and an
automated test; the test named is the drill evidence for the corresponding pre-production item.

## 1. Database roles (PP-11)

| Login             | Member of                           | Used by                                                     |
| ----------------- | ----------------------------------- | ----------------------------------------------------------- |
| schema owner      | owns all tables, `CREATEROLE`       | `pnpm db:migrate` only (`DATABASE_MIGRATION_URL`)           |
| API login         | `amos_app` (no superuser/BYPASSRLS) | the API (`DATABASE_URL`)                                    |
| maintenance login | `amos_app`, `amos_maintenance`      | `retention:run`, `keys:rotate` (`DATABASE_MAINTENANCE_URL`) |

In production the API refuses to start if its login is a superuser, has `BYPASSRLS`, or owns the
tables (`DB_ROLE_CHECK`, on by default and not disableable in production). Tests: `src/database/db-role-check.test.ts`, `test/rls.db.test.ts`.

## 2. Master key storage and backup (PP-09)

- `AMOS_ENCRYPTION_KEYS` holds versioned 32-byte master keys (`1:<base64>,2:<base64>`). Every
  stored secret is sealed with a per-record data key wrapped by the active master key and bound to
  its record (AAD context), so a ciphertext copied to another row or tenant does not decrypt.
- **Storage:** never in the database, the repository or a backup of the database.
  - Windows: `install.ps1` stores it in `C:\ProgramData\AMOS\config\secrets.dpapi`, encrypted
    with DPAPI (machine scope), readable only by SYSTEM, Administrators and LOCAL SERVICE; export an
    offline copy with `export-master-key.ps1` (docs/WINDOWS_DEPLOYMENT.md).
  - Cloud: the platform secret manager / KMS, injected as an environment variable.
- **Backup:** keep an offline copy of every key version that still has data (sealed envelope or
  password manager held by two named people). Losing all copies makes stored credentials, MFA
  secrets and lead contact details unrecoverable.

## 3. Key rotation (PP-09)

1. Generate a key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
2. Append it as a new version to `AMOS_ENCRYPTION_KEYS`, keep the old one, set
   `AMOS_ENCRYPTION_ACTIVE_KEY_VERSION` to the new version and restart the API. New writes use it.
3. Run `pnpm --filter @amos/api keys:rotate`. It re-wraps every data key (MFA secrets, vault
   secrets, ad-platform tokens, pending OAuth states, lead PII) with optimistic concurrency, per
   company, and prints `{"rotated":…, "remaining":…}`. It is idempotent; re-run on exit code 2.
4. Only when `remaining` is 0 for every kind: remove the old version and restart.
5. Update the offline key backup. Rotate immediately if a key may have been exposed.

Drill: `test/key-rotation.e2e.test.ts` (v1 → v1+v2 → rotate → v2 only, every kind still decrypts).

## 4. Backup and restore

- Backups: `pg_dump -Fc` as the read-only `amos_backup` login (BYPASSRLS, `pg_read_all_data`) plus
  a copy of the assets folder. Windows: the daily `\AMOS\Backup` task (`backup.ps1`).
- Restore: as the PostgreSQL superuser, `deploy/sql/01-database.sql`, `02-restore-roles.sql`,
  `pg_restore --exit-on-error`, then `03-logins.sql` and `migrate.js`; start the API with the
  **same** `AMOS_ENCRYPTION_KEYS`. Windows: `restore.ps1` (with `-MasterKeyFile` on a new machine).
- Drill: `scripts/ops/install-restore-drill.mjs` runs the whole cycle on two fresh clusters and
  proves decryption by signing in with MFA after the restore (CI job `install-drill`).

## 5. Data retention (PP-07)

Per-company windows are set by owners (Settings → Data retention). Schedule daily:
`pnpm --filter @amos/api retention:run` (cron or Windows Task Scheduler) with
`DATABASE_MAINTENANCE_URL`. It purges expired sessions, tokens, OAuth codes/tokens, audit records,
AI usage, conversations and knowledge past their windows, and the audit trail of deleted companies
after one year. Test: `test/governance.e2e.test.ts`.

## 6. Accounts and incident response

- Locked or compromised accounts: platform admins unlock in Admin → Users (audited); a password
  reset revokes every session. MFA is enforced for owners and platform admins in production.
- Suspicious activity (repeated login failures and lockouts, platform-admin cross-tenant reads) is
  listed in Admin → Security alerts (`GET /api/v1/admin/security-alerts`, derived from the audit
  trail) and emitted as structured `security_alert` log events for log-based alerting. OAuth
  refresh-token reuse is recorded as `oauth.refresh_reuse` in the company audit log.
- Revoke a third-party MCP client: Account → Connected apps, or a platform admin revokes the user's
  sessions. Refresh-token reuse revokes the whole token family automatically.
- Emergency stop per company halts AI tool execution and pauses managed campaigns.

## 7. Security testing in CI (PP-12)

| Gate                       | Where                                                                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit/integration/RLS tests | `pnpm check:all` (real PostgreSQL)                                                                                                                  |
| Dependency audit, licenses | CI `security` job, `pnpm check:licenses`                                                                                                            |
| Secret scan                | CI `security` job (Gitleaks, full history)                                                                                                          |
| DAST                       | CI `dast` job: authenticated OWASP ZAP API scan of every OpenAPI operation; fails on any High alert and on injection-class rules (`.zap/rules.tsv`) |
| Load budgets               | `node scripts/load/load-test.mjs` (docs/PERFORMANCE.md)                                                                                             |
