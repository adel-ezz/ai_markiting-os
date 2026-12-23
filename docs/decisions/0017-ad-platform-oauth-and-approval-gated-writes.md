# ADR-0017: Ad-platform adapters, OAuth (PKCE + single-use state) and approval-gated writes

- Status: accepted
- Date: 2026-12-14
- Phase: 07

## Context

Phase 07 integrates Meta, TikTok, Snapchat (and Google Ads, prepared for later phases). There are
no developer apps, app reviews or credentials yet, and real spend or publishing is forbidden. The
design still has to be the production one, so that a live adapter later only implements an
interface.

## Decision

1. **Adapter contract.** `AdPlatformAdapter` (`apps/api/src/integrations/adapters`) exposes
   `authorizeUrl`, `exchangeCode`, `refresh`, `accounts`, `insights` (read-only) and two write
   operations (`setCampaignStatus`, `setDailyBudget`). Each adapter declares `mode: 'mock' | 'live'`;
   the mode is stored on every connection and every insight row and shown in the UI.
2. **Mock adapters** (`MockAdPlatformAdapter`, `MockOAuthServer`) are registered for all four
   platforms. The mock OAuth server enforces the real rules: single-use codes, 5-minute expiry,
   exact redirect URI and PKCE S256. Insights are deterministic synthetic data covering several
   objectives (awareness, traffic, leads, sales, app installs, video views) so later phases can test
   objective-aware KPIs.
3. **OAuth.** Authorization code + PKCE S256. The state is `<companyId>.<256-bit random>`; only its
   SHA-256 is stored, bound to the user, single use, 10-minute TTL, consumed atomically
   (`UPDATE … WHERE consumed_at IS NULL AND expires_at > now() RETURNING`). The PKCE verifier is
   envelope-encrypted (ADR-0007) with context `oauth_state:<company>:<stateHash>`. On callback the
   user's **current** `integrations:manage` permission is re-read; any failure ends without a
   connection and is audited. The callback redirect target is fixed (app base + hash route), never
   taken from the request. The redirect URI is `APP_BASE_URL` (or the first CORS origin) +
   `/api/v1/integrations/oauth/callback`.
4. **Tokens** are envelope-encrypted per connection with context
   `ad_connection:<company>:<platform>:<account>`, never returned by the API or logged, refreshed
   server-side (re-encrypted) when expired or rejected, and destroyed (zero-length ciphertext) on
   disconnect. Synced history is kept.
5. **Writes are tools.** `ads_set_campaign_status` (`campaigns:manage`) and `ads_set_daily_budget`
   (`spend:approve`) are `sensitive` tools. Every route — UI (`POST …/actions`, source `user`), AI
   chat and MCP — goes through `ToolExecutor`, which always creates an approval request; the tool
   body refuses to run unless the source is `approval`. Approval execution re-checks the approver's
   current permissions, and approvals are claimed exactly once (ADR-0011). Phase 08 adds spend
   limits and the emergency stop in front of the same tools.
6. **Isolation.** `ad_connections`, `oauth_states` and `ad_insights` are tenant tables with FORCE
   RLS; all access uses `Db.tx({ companyId, userId })`.

## Consequences

- A live adapter needs the owner's developer app, platform review and credentials (client
  ID/secret supplied via environment/secret storage), plus `mode: 'live'`. None is implemented or
  verified (docs/INTEGRATIONS.md).
- The mock OAuth endpoint (`/integrations/mock-oauth/authorize`) exists only to drive the mock
  adapters; it issues codes only to the registered redirect URI and only to signed-in users.
- Insights sync is manual (button/API); scheduled sync belongs with background jobs later.
