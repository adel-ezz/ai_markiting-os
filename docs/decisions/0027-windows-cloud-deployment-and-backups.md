# ADR-0027: Windows and cloud deployment, least-privilege logins and backups

- Status: accepted
- Date: 2026-12-15
- Phase: 14

## Context

Phase 14 requires a Windows installation with a backup/restore drill and an upgrade path, and the
owner asked for cloud-deployment readiness. PP-09 requires OS-protected key storage.

## Decision

1. **One release format** (`scripts/release/package.mjs`): API with production dependencies, web
   build, deployment scripts, docs and a SHA-256 manifest; built on the target OS (native modules).
2. **Shared database provisioning** (`deploy/sql`) for every target: `amos_owner` (schema owner,
   CREATEROLE, not superuser), `amos_api` (member of `amos_app`, RLS applies), `amos_maint` (adds
   `amos_maintenance`), `amos_backup` (read-only `pg_read_all_data` with BYPASSRLS, because
   `pg_dump` must see every row). Restores run as the superuser, because COPY into tables with
   FORCE row-level security is otherwise impossible.
3. **Windows:** PowerShell scripts; secrets (master key, database and SMTP passwords) in a DPAPI
   machine-scope blob whose ACL admits only SYSTEM, Administrators and LOCAL SERVICE; the API,
   backups and retention run as scheduled tasks under LOCAL SERVICE (no third-party service
   wrapper); bundled `node.exe`; side-by-side releases with `current.txt`, so upgrades can switch
   back. Migrations run in one transaction, so a failed upgrade leaves the schema unchanged.
4. **Cloud:** a multi-stage, non-root container image serving web and API from one origin, with
   the same provisioning SQL; secrets come from the platform's secret manager.
5. **Verification in CI:** a Linux drill (fresh clusters: install, least-privilege start with the
   production role check, maintenance, backup, restore into a second cluster, decryption via MFA
   sign-in), a container smoke test in production mode, and a real Windows runner job (install,
   backup, restore, key rotation, tamper-detected and successful upgrade, uninstall).

## Consequences

The master key is never inside backups; operators must export it (script provided). The Windows
job uses paid-tier-multiplied free minutes, so it runs only when deployment code changes.
