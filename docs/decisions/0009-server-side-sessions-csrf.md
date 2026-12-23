# ADR-0009: Server-side opaque sessions with session-bound CSRF tokens

- Status: Accepted · Date: 2026-12-14

## Context

The roadmap allowed "sessions/JWT". The first client is a same-origin SPA; deployment starts on a
single Windows machine. Requirements: immediate revocation (logout, logout-all, disable user),
idle + absolute expiry, no token readable by JavaScript, CSRF protection.

## Decision

- Opaque 256-bit random session tokens in an `HttpOnly`, `SameSite=Lax` cookie (`__Host-` prefix and
  `Secure` when `COOKIE_SECURE`/production). Only the SHA-256 of the token is stored (`sessions`).
- Absolute lifetime `SESSION_TTL_HOURS` (default 12) and idle timeout `SESSION_IDLE_MINUTES` (60).
- CSRF: token derived from the session token (`sha256("csrf:v1:" + token)`), returned in the session
  response, kept in memory by the SPA, required in `x-csrf-token` on every unsafe authenticated
  request. Plus an Origin / `Sec-Fetch-Site` check on all unsafe requests (covers login CSRF).
- Passwords: Argon2id (m=19 MiB, t=2, p=1), policy ≥ 12 chars, uniform login errors, dummy-hash
  timing equalisation, per-account lockout and per-IP throttling of credential endpoints.
- No public "first user becomes admin": platform admins are created with the `admin:create` CLI.

## Consequences

- Instant revocation, no JWT key management, no token exposure to XSS.
  − One DB read per request (indexed); acceptable for the target scale, cacheable later.
  − Per-account lockout can be abused to lock a known account for `LOGIN_LOCK_MINUTES`; mitigated
  by throttling. MFA (TOTP) is deferred (SRS FR-AUTH-02, priority S).
