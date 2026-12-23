# Licensing

AI Marketing OS enforces commercial licenses **offline**: no call home, no license server. A
license is a signed token; the API verifies it with the vendor's public key compiled into the
release (ADR-0026).

## Behaviour

| State         | When                                                                                            | Effect                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `development` | No license and `NODE_ENV` is not `production`                                                   | No limits. Never possible in production                                      |
| `valid`       | Signature valid, between `notBefore` and `expiresAt`                                            | Limits and features apply                                                    |
| `grace`       | Up to 14 days after `expiresAt`                                                                 | Everything works; every user sees a renewal warning                          |
| `expired`     | More than 14 days after `expiresAt`                                                             | **Read-only**: data stays visible; changes are refused (`LICENSE_READ_ONLY`) |
| `invalid`     | Missing in production, damaged, foreign signature, not yet valid, or no vendor key in the build | Read-only, as above                                                          |

Read-only mode still allows signing in and out, account security (password, MFA), OAuth token
refresh/revocation, **pausing campaigns and the emergency stop**: a lapsed license never prevents
stopping spend.

Limits (checked in the same transaction as the change, serialised with an advisory lock so
concurrent requests cannot overshoot):

- `maxCompanies`: companies in the installation.
- `maxUsers`: people with at least one membership (a person in several companies uses one seat;
  disabled accounts do not count).
- `features`: `real_ai_providers` (selecting Anthropic/OpenAI/Gemini instead of the mock),
  `live_ad_platforms`, `crm_connectors` (reserved for the live adapters).

Platform admins see licensee, limits, usage and features in **Admin → License**; other users only
see the state banner.

## Installing a license

Put the token in a file and point `AMOS_LICENSE_FILE` at it (Windows installer:
`C:\ProgramData\AMOS\config\license.txt`), or set `AMOS_LICENSE` to the token. Restart the API.

## Vendor operations (owner)

1. **Once:** create the vendor key pair on an offline machine, outside the repository:
   `pnpm --filter @amos/api build && node apps/api/dist/cli/license.js keygen D:\vendor\amos-license.pem`.
   Put the printed public key into `apps/api/src/licensing/vendor-key.ts` and release. Back up the
   private key offline; it can never be rotated without re-issuing every license.
2. **Per customer:** write the claims, e.g.
   `{"licensee":"Example Agency","edition":"professional","maxCompanies":5,"maxUsers":25,"features":["real_ai_providers"],"expiresAt":"2027-12-31T00:00:00Z"}`,
   then `node apps/api/dist/cli/license.js issue D:\vendor\amos-license.pem claims.json > license.txt`.
   `licenseId` and `issuedAt` are filled in automatically; unknown features are rejected.
3. `license.js inspect license.txt` prints the claims of a token (support).

Until step 1 is done, release builds contain no vendor key and production installations stay
read-only (`no_vendor_key`). Development and tests use `AMOS_LICENSE_PUBLIC_KEY`, which production
refuses at startup.
