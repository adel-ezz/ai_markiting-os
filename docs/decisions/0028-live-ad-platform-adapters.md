# ADR-0028: Live ad-platform adapters, developer-app credentials and outbound HTTP policy

- Status: accepted
- Date: 2026-12-16
- Phase: 15

## Context

Phases 07–08 shipped the ad-platform contract (OAuth, insights, approval-gated writes) with mock
adapters only. Phase 15 adds real adapters for Meta, TikTok, Snapchat and Google Ads. The
build environment cannot reach the platforms or their documentation sites, and no developer
accounts exist yet, so nothing can be verified against a live account. The owner forbids
spending, publishing or using production credentials without explicit approval.

## Decision

1. **One adapter per platform** behind `AdPlatformAdapter` (`apps/api/src/integrations/adapters/live`):
   Meta Graph API, TikTok API for Business, Snapchat Marketing API, Google Ads REST API. The
   interface grows to cover the ad hierarchy: `structure`, `setStatus` per level
   (campaign / ad set / ad), `createAdSet`, `uploadMedia`, `createAd`, `leads`, and declares
   `capabilities` (lead retrieval, budget level, whether a page/profile identity is needed).
   Operations a platform cannot do through our integration yet reject with
   `AdApiError(kind: 'not_supported')` instead of pretending (TikTok ad groups/ads/leads,
   Snapchat leads, Google responsive ads).
2. **Developer-app credentials belong to the installation** (`ad_platform_apps`, global table,
   platform admins only): client id, encrypted client secret (and Google developer token), API
   version and an `enabled` switch. A platform is `live` for new connections only while its app
   is enabled; otherwise the mock is used. Secrets are write-only through the API, sealed with the
   vault (`ad_platform_app:<platform>` context) and covered by key rotation.
3. **API versions are configuration**, defaulting to the versions the adapters were written for
   (Meta v24.0, TikTok v1.3, Snapchat v1, Google Ads v22) and validated by pattern. The operator
   confirms each is still supported before enabling a platform (docs/INTEGRATIONS.md).
4. **One outbound HTTP client** (`AdHttp`): https only, fixed host allow-list per platform (paging
   links are re-checked), no redirects, timeouts, retries with exponential backoff and jitter that
   honour `Retry-After` (capped at 60 s) only for rate-limit and transient errors and only for
   idempotent calls, a per-account token bucket, and typed errors that never carry response
   bodies. Tokens travel in headers, never in URLs.
5. **Tokens**: refresh happens before expiry (per-adapter window; Meta re-exchanges its
   long-lived token 7 days ahead), concurrent refreshes share one request, and an auth failure
   after refresh marks the connection for reconnection.
6. **Writes keep the Phase 07–08 controls**: every change is an approval; ad sets and ads are
   created PAUSED; creating an ad set needs `spend:approve` and passes the spend guard; ads can
   only use approved, QC-passed creatives with a PNG/JPEG image (malware-scanned for live
   accounts). On live connections everything except pausing is refused unless the owner sets
   `AMOS_LIVE_AD_WRITES=true`; the check runs when the request is made and again at execution.
7. **Scheduled sync** (`ad_sync` job, every `AD_SYNC_INTERVAL_MINUTES`, default 6 h): last 3 days of
   insights plus new lead-form submissions, which are imported into the CRM (source `ads`,
   encrypted contact data, `mock` flag carried through, deduplicated by platform lead id).

## Consequences

- Live adapters are **contract-tested** (stub HTTP asserting requests and documented response
  shapes) and exercised end to end through the API with a stubbed platform. They are **not**
  verified against live accounts; their status in docs/INTEGRATIONS.md stays
  `implemented, not live-verified` until the owner activates a platform and a real read call
  succeeds.
- Field mappings (actions, objectives, lead fields) may need adjustment once real responses are
  seen; the mapping code is isolated per adapter.
- No new dependency: Node's `fetch`, `FormData` and `Blob` are used.
