# ADR-0032: Ad platform completion and signed lead webhooks

- Status: Accepted (Phase 19, 2026-12-16)
- Related: ADR-0017 (ad integrations), ADR-0028 (live ad adapters), ADR-0030 (media buying)

## Context

Phase 15 left gaps: TikTok could not create ad groups or ads or import leads, Snapchat could not
import leads, Google could not create ads, and audience (ad set) analysis only had data from Meta.
The owner asked for each platform's limits to be checked against its official documentation.

## Decisions

1. **Documentation first.** Each new request was written from the platform's own reference
   (sources and dates in docs/INTEGRATIONS.md). Where a platform cannot do something through the
   API, the adapter refuses it with `not_supported` or a pre-flight validation message instead of
   guessing.
2. **TikTok** ad groups and ads are single-image only and therefore Pangle-only (TikTok's rule);
   goals are limited to link clicks and website leads, which need no pixel or app. Countries are
   resolved to TikTok location ids through `/tool/region/`. Leads come from Instant Form download
   tasks (bounded polling, CSV only).
3. **Snapchat leads are push-only.** A new `lead_hooks` table holds inbound webhooks:
   - the URL carries a 256-bit random token stored only as SHA-256; an unauthenticated delivery
     can read and count exactly one row through a token-bound RLS policy
     (`app.hook_token_hash`, like invitations);
   - every delivery must carry a fresh (±300 s) hex HMAC-SHA256 over `timestamp.raw-body`
     (Snap's scheme); the secret is envelope-encrypted; failures are counted, never imported;
   - imports are idempotent by the sender's lead id;
   - the raw request body is kept (`rawBody: true`) so the signature is checked over the exact
     bytes received;
   - registering the webhook on Snap's forms changes no spend and publishes nothing, so it is not
     gated by `AMOS_LIVE_AD_WRITES`; it needs `integrations:manage`, an https `APP_BASE_URL`, and
     is audited. The same table and receiver are reused for generic CRM webhooks (Phase 20).
4. **Google responsive ads**: responsive search ads for SEARCH_STANDARD ad groups and responsive
   display ads for DISPLAY_STANDARD ones, created PAUSED. The ad request gains optional extra
   headlines, descriptions, long headline, business name and a square creative (Google needs a
   1:1 image besides the 1.91:1 one). Documented limits are checked before sending.
5. **Google Ads API default moves from v22 to v26**: v22 is past its sunset on Google's
   schedule. The v23-v26 breaking changes do not affect the fields used.
6. **Audience analysis on all four platforms**: TikTok (`AUCTION_ADGROUP`), Snapchat (campaign
   stats with the `adsquad` breakdown, up to 50 campaigns) and Google (`FROM ad_group`) now
   implement `adSetInsights`, so the existing audience comparison covers them.
7. **Our own validation messages are shown to users** (`specInvalid` → `VALIDATION_FAILED`);
   messages from platform responses still never are.

## Consequences

- All of this is contract-tested against documented request and response shapes only. Nothing
  was sent to a platform; each platform stays unverified until the activation steps are done.
- TikTok video ads, TikTok pixel/app goals and Snapchat lead pulls remain unavailable.
- Snap's signature test vector could not be reproduced from the rendered documentation; the
  scheme must be confirmed with Snap's test endpoint during activation.
