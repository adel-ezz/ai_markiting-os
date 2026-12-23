# ADR-0025: Account security, email delivery, retention and platform governance

- Status: accepted
- Date: 2026-12-15
- Phase: 13 (PP-01 … PP-11)

## Context

Phase 01 deferred MFA, password recovery, email verification, invitations, audit visibility,
retention, lockout-abuse mitigation, key management, transport rules and database-role checks as
release blockers (SECURITY.md).

## Decision

1. **Email** goes through an `EmailAdapter`: `MockEmailAdapter` (development; messages kept in
   memory, never sent) and `SmtpEmailAdapter` (a minimal SMTP client on `node:net`/`node:tls`, no new
   dependency; STARTTLS or implicit TLS required in production; customer-chosen server). Per-recipient hourly limit. Production refuses to start with the mock.
2. **Account tokens** (reset, verification, invitation, email change) share one table of hashed,
   single-use, short-lived tokens; responses are identical whether or not an account exists.
3. **MFA:** RFC 6238 TOTP with the secret sealed by the vault, ten hashed single-use recovery codes,
   step-up on login; mandatory for owners and platform admins in production; companies can require
   it for all members.
4. **Lockout:** progressive (1 min doubling, capped) instead of a fixed lock, so an attacker cannot
   lock an account indefinitely; platform admins can unlock (audited).
5. **Governance:** a platform audit API and security alerts for platform admins; tenant audit CSV
   export for `audit:read`; per-company retention windows enforced by the `retention:run` CLI under
   the `amos_maintenance` role, which is the only role allowed to delete audit records.
6. **Production startup checks** reject superuser/BYPASSRLS or table-owner database logins,
   self-registration, mock email, plain SMTP, disabled MFA enforcement and non-https CORS origins.
7. **Key rotation:** versioned master keys and a re-wrap CLI (`keys:rotate`) with a drill test
   (docs/SECURITY_OPERATIONS.md).

## Consequences

Operators must schedule `retention:run`, provide SMTP and store keys outside the database. Real
email delivery is implemented but not verified against a live server in this environment.
