# ADR-0037: Simplified installation — guided Windows setup, loopback local mode, cloud compose stack

- Status: Accepted
- Date: 2026-12-17
- Phase: 24

## Context

The Windows installer (ADR-0027) needed an HTTPS address, a reverse proxy and many parameters.
The founder's first installation is one computer for one person. Production checks (ADR-0009,
PP-04/10/11) require https origins, SMTP, Secure cookies, MFA for privileged users, email
verification and a non-bypassing database login; none of these may be weakened. A cloud option
must not depend on any paid or managed service.

## Decision

1. **Guided Windows setup.** `deploy/windows/setup.ps1` (double-click `Install AI Marketing OS.cmd`
   in the release, self-elevating) runs a read-only `preflight.ps1`, asks a few questions, calls
   the existing `install.ps1`, creates the first administrator and offers a master-key copy. All
   answers can be parameters (`-NonInteractive` for CI). No new installer technology (MSI) is
   introduced: it would need code signing and a build toolchain without adding safety.
2. **Loopback local mode.** In production, an origin may be plain `http://` only when its host is
   `localhost`, `127.0.0.1` or `[::1]` **and** the API itself listens on a loopback address
   (`secureOrigin` in `config/env.ts`; `install.ps1 -LocalOnly`). Browsers treat loopback as a
   secure context, so the `__Host-` session cookie keeps its `Secure` flag (verified in Chromium,
   the engine of Edge and Chrome). Every other production rule is unchanged, including SMTP, MFA,
   email verification and the database role check.
3. **Proxy trust is explicit.** `TRUST_PROXY` (default 0) sets how many reverse proxies' forwarded
   addresses Express trusts. The cloud stack sets 1 so rate limits, lockouts and audit records use
   the client address; with 0 a spoofed `X-Forwarded-For` is ignored (tested).
4. **Cloud stack.** `deploy/cloud/compose.yaml`: PostgreSQL on an internal-only network,
   idempotent provisioning with the same `deploy/sql` scripts and least-privilege logins as the
   installers, the app with a read-only root filesystem, no capabilities and a non-root user, Caddy
   (Apache-2.0) with automatic Let's Encrypt certificates as the only published service, nightly
   `pg_dump` as `amos_backup` with retention, and the daily retention job. CI starts the stack with
   `AMOS_DOMAIN=localhost` and checks HTTPS, the redirect, least privilege, the database not being
   published, a backup and an idempotent restart.

## Consequences

- Local mode cannot be reached from other computers; teams use server mode or the cloud stack.
- Firefox also treats loopback as secure for cookies, but only Chromium was verified here.
- The compose stack runs on any Linux host with Docker; choosing and paying for a host is an owner
  decision. It is a single-server design; managed databases and multiple app instances follow
  docs/CLOUD_DEPLOYMENT.md.
