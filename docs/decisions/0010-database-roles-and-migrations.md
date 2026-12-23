# ADR-0010: Database role model and migration privileges

- Status: Accepted · Date: 2026-12-14 · Refines ADR-0005 (implementation detail)

## Context

RLS is bypassed by superusers and `BYPASSRLS` roles. Dev/CI databases often connect as a superuser
(docker `POSTGRES_USER`). Isolation must hold regardless of the login user.

## Decision

- Migration `0001_security.sql` creates the NOLOGIN role `amos_app` (no superuser, no BYPASSRLS) with
  only DML grants; `audit_events` gets SELECT/INSERT only.
- `Db.tx()` is the only data-access path: every transaction runs `SET LOCAL ROLE amos_app` and sets
  `app.company_id` / `app.user_id` with `set_config(..., true)`. RLS is `FORCE`d on tenant tables.
- Migrations run as the schema owner (`DATABASE_MIGRATION_URL`, falling back to `DATABASE_URL`).
  First run needs `CREATEROLE` (PostgreSQL 16+). Verified on a fresh cluster with a non-superuser owner.
- Production: the API's login user should itself be a non-superuser member of `amos_app`.
- Audit log immutability enforced by triggers (UPDATE/DELETE/TRUNCATE) in addition to grants.

## Consequences

- Tenant isolation proven by DB-level tests independent of HTTP code.
  − Roles are cluster-global: two installations sharing one PostgreSQL cluster share `amos_app`;
  the migration fails with an actionable hint if the owner cannot use the existing role.
