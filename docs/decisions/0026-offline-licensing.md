# ADR-0026: Offline signed licenses with read-only degradation

- Status: accepted
- Date: 2026-12-15
- Phase: 14

## Context

The product is sold to companies that install it themselves (Windows, later SaaS). Licensing must
work without internet access, must not be bypassable by editing a file or the database, must never
destroy or hide customer data, and must never stop a customer from halting ad spend.

## Decision

1. **Ed25519-signed tokens** (`AMOS1.<claims>.<signature>`, Node `crypto`, no dependency). The
   vendor public key is compiled into the release (`vendor-key.ts`); the private key stays with the
   vendor, outside the repository (the key-generation CLI refuses to write inside it). A key override
   exists for development/tests only and is rejected in production.
2. **Claims:** licensee, edition, `maxCompanies`, `maxUsers` (people with a membership), a closed set
   of features, `issuedAt`/`notBefore`/`expiresAt`. Signature covers the exact encoded bytes.
3. **Degradation, not lock-out:** 14-day grace after expiry, then read-only. A global guard refuses
   unsafe methods (`423 LICENSE_READ_ONLY`) except routes marked `@LicenseExempt()`: authentication
   and account security, OAuth token refresh/revocation, campaign pause and the emergency stop.
4. **Limits inside the writing transaction**, serialised by a transaction-scoped advisory lock.
   Installation-wide counts come from `app_license_usage()`, a `SECURITY DEFINER` function owned by
   a dedicated NOLOGIN role (`amos_license`) that may read only the id/user-id columns it counts and
   returns only numbers, so `amos_app` gains no cross-tenant visibility.
5. **No license in production = invalid (read-only)**; outside production = development mode.

## Consequences

A determined administrator of a self-hosted installation can still patch the code; the goal is
honest-customer enforcement and contract evidence, not DRM. Lost vendor private keys require
re-issuing every license. Clock tampering on the host can extend a license; acceptable for this
threat model.
