# External Integrations

**Current state: no integration has been verified against a live service.** This file is the
source of truth for the status of each integration. The default AI provider is `MockLlmProvider`
(synthetic output, `mock: true` in every response); real Anthropic, OpenAI and Gemini adapters exist
and are contract-tested with recorded fixtures only. Live adapters for Meta, TikTok, Snapchat and
Google Ads exist (Phase 15, ADR-0028) but every platform runs on `MockAdPlatformAdapter` (synthetic
data, `mode: "mock"`) until a platform administrator enables its developer app; live ad writes
other than pausing are disabled (`AMOS_LIVE_AD_WRITES=false`).

Statuses: `planned` · `mock` (synthetic data, clearly labelled) · `contract-tested` (requests and
documented response shapes asserted with a stub; never called the real service) · `sandbox-verified`
· `live-verified` (only after a real call with owner-provided credentials).

| Integration                                         | Method (official)                                                                     | Status                                                                                                                                                                                                                                                              | Phase  | Credentials needed from owner/customer                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------- |
| Meta (Facebook/Instagram) Marketing API             | OAuth 2.0 via Facebook Login for Business; Graph API                                  | **contract-tested** live adapter (Graph API: OAuth, accounts, campaign and ad-set insights, structure, status per level, budgets, paused campaign/ad set/ad creation, image upload, lead forms); mock by default                                                    | 07, 15 | Meta developer app (App ID/secret), business verification, `ads_read`/`ads_management` app review   |
| TikTok Marketing API                                | OAuth via TikTok for Business developer app                                           | **contract-tested** live adapter (accounts, insights incl. ad-group and ad level, structure, status, budgets, paused campaigns, ad groups and single-image ads, image upload, Instant Form lead import; Phase 19); mock by default                                  | 07, 15 | TikTok for Business developer app approval                                                          |
| Snapchat Marketing API                              | OAuth 2.0 via Snap Business developer app                                             | **contract-tested** live adapter (OAuth with refresh, accounts, timezone-aligned stats, structure, status, budgets, paused campaign/ad squad/ad creation, media upload, ad-squad stats; leads by signed webhook push (Phase 19); no ad-level stats; mock by default | 07, 15 | Snap developer app (client ID/secret)                                                               |
| LLM providers: Anthropic, OpenAI, Google Gemini     | Official SDKs (`@anthropic-ai/sdk`, `openai`); Gemini `generateContent` REST          | **contract-tested** with recorded fixtures (ADR-0023); not sandbox-verified; `MockLlmProvider` is the default                                                                                                                                                       | 13     | Customer's own API key stored in the vault; consumer chat subscriptions do **not** grant API access |
| Image generation: OpenAI Images, Google Imagen      | OpenAI SDK `images.generate`; Gemini API `models/{model}:predict`                     | **contract-tested** adapters (ADR-0029); enabled by `IMAGE_PROVIDERS` + priced by `IMAGE_MODELS_*`; `MockImageProvider` is the default                                                                                                                              | 05, 16 | Customer API key (stored in the vault, bound to its provider)                                       |
| Video generation: Google Veo                        | Gemini API `models/{model}:predictLongRunning` + operation polling + download         | **contract-tested** adapter (ADR-0029); enabled by `VIDEO_PROVIDERS=gemini` + `VIDEO_MODELS_GEMINI`; `MockVideoProvider` is the default. OpenAI video (Sora) is not used: the SDK marks it as shut down (2026-09-24)                                                | 06, 16 | Customer Gemini API key with Veo access                                                             |
| FFmpeg                                              | Local binary (LGPL build, invoked as a separate process)                              | implemented (`FfmpegRenderer`, WebM/VP8); verified with FFmpeg 6.1 locally and in CI                                                                                                                                                                                | 06     | none                                                                                                |
| CRM (HubSpot, Zoho, Salesforce, webhook, CSV/Excel) | HubSpot CRM search API; Zoho CRM v8; Salesforce REST/SOQL; signed webhook             | Read-only connectors implemented (ADR-0033), contract-tested against stubbed APIs only, **not live-verified**; Salesforce client-credentials token request unverified; generic signed webhook, CSV and .xlsx import implemented; `MockCrmAdapter` kept for demos    | 10, 20 | Customer's own CRM app credentials                                                                  |
| MCP server                                          | Official `@modelcontextprotocol/sdk`, Streamable HTTP; OAuth 2.1 for external clients | implemented (session auth for the web app; OAuth 2.1 + PKCE, scopes, revocation for external clients, ADR-0024); tools backed by local data                                                                                                                         | 02, 13 | none                                                                                                |
| Email (SMTP)                                        | SMTP with STARTTLS/TLS (`EMAIL_PROVIDER=smtp`)                                        | implemented (`SmtpEmailAdapter`); `MockEmailAdapter` in development; not verified against a live server here                                                                                                                                                        | 13     | Customer's SMTP server and credentials                                                              |

| Google Ads API | OAuth 2.0 + developer token | **contract-tested** live adapter (OAuth + PKCE, developer token, GAQL accounts/insights/structure, status, budgets, paused campaigns and ad groups, image assets, lead-form submissions, responsive search and display ads with documented limits (Phase 19)); mock by default | 07, 15 | Google Ads developer token (approved), OAuth client |
| ClamAV (optional malware scanning) | clamd INSTREAM over TCP (`CLAMAV_HOST`) | implemented, not verified against a live daemon here | 03 | none (free, run as separate process) |

## AI activation (owner steps, Phase 16)

1. Enable adapters on the server: `AI_PROVIDERS`, `IMAGE_PROVIDERS`, `VIDEO_PROVIDERS`, with model
   catalogues whose prices you confirmed on the provider's current price page.
2. In the company: store the customer's key under **Secrets** with the provider name exactly
   (`openai`, `gemini`, `anthropic`), select it in **AI settings** (text) or **Creative providers**
   (`credentialSecretId`, image/video).
3. Check **AI settings → AI readiness**: every capability you plan to use must show _Ready_.
4. Authorise and make one low-cost sandbox call per provider; only then may the status above move
   to `sandbox-verified` (SECURITY.md PP-14).

## Integration rules

1. Official, documented APIs only; respect platform terms and rate limits. No scraping of logged-in
   areas, no credential sharing, no automation of consumer UIs.
2. Each integration is an adapter implementing a module interface, with a `Mock*` implementation
   used in tests and when credentials are absent. UI/API responses expose `mode: "mock" | "live"`.
3. OAuth: `state` + PKCE where supported; redirect URIs allow-listed; tokens encrypted at rest;
   least-privilege scopes; refresh handled server-side.
4. Write operations (create/modify campaigns, budgets) require approval records and spend checks.
5. Outbound HTTP goes through a shared client with timeouts, retries with backoff, and an
   egress allow-list (SSRF protection).

## Ad platforms (Phases 07 and 15, ADR-0017, ADR-0028)

Implemented and tested **with mock adapters only**: connect (OAuth authorization code + PKCE S256,
hashed single-use state), encrypted token storage and refresh, disconnect (tokens destroyed),
read-only insights sync, and campaign status / daily budget changes that always go through the
approvals queue. Nothing reaches a real platform and no money is spent.

### What exists (Phases 15 and 19)

| Capability                       | Meta                 | TikTok                       | Snapchat                        | Google Ads                    |
| -------------------------------- | -------------------- | ---------------------------- | ------------------------------- | ----------------------------- |
| OAuth                            | code → long-lived    | auth code (no refresh)       | code + refresh token            | code + PKCE + refresh         |
| Accounts, daily insights         | yes                  | yes (no revenue)             | yes (spend in micros)           | yes (no daily reach)          |
| Ad set (audience) insights       | yes                  | yes (AUCTION_ADGROUP)        | yes (per campaign, `adsquad`)   | yes (`FROM ad_group`)         |
| Ad-level insights (fatigue)      | yes (`level=ad`)     | yes (AUCTION_AD)             | **no** (not built)              | yes (`FROM ad_group_ad`)      |
| Campaign / ad set / ad tree      | yes                  | yes                          | yes                             | yes (ad id `adGroup~ad`)      |
| Pause / resume per level         | yes                  | yes                          | yes (read-modify-write)         | yes                           |
| Daily budget                     | campaign (CBO)       | campaign                     | campaign                        | campaign budget               |
| Create (always PAUSED)           | campaign, ad set, ad | campaign, ad group, image ad | campaign, ad squad, ad          | campaign, ad group, RSA / RDA |
| Image upload                     | yes                  | yes                          | yes                             | yes (image asset)             |
| Lead retrieval → CRM             | yes (lead ads)       | yes (Instant Form download)  | yes (signed webhook, push only) | yes (lead-form assets)        |
| Needs page/profile on connection | Facebook Page id     | custom identity id           | public profile id               | no                            |

### Platform limits verified against official documentation (Phase 19, 2026-12-16)

Read from the platforms' own API references; no request was sent to a platform.

- **TikTok API v1.3** (business-api.tiktok.com docs: `/adgroup/create/`, `/ad/create/`,
  "Create single image ads", `/tool/region/`, `/page/get/`, `/page/lead/task/`,
  `/page/lead/task/download/`, report metrics):
  - Single-image ads run **only on Pangle placement** (`PLACEMENT_PANGLE`); TikTok-feed ads need
    video, which this system does not upload yet. Allowed campaign objectives for image ads:
    Traffic and Lead generation (website), among others that need a pixel or an app.
  - Ad groups take **TikTok location ids**, not ISO codes: countries are resolved with
    `/tool/region/` for the placement and objective; unavailable countries are refused.
  - Ages are fixed buckets (18-24 … 55+); the range is widened to whole buckets.
  - Goals: link clicks (TRAFFIC, CLICK, CPC) and leads (LEAD_GENERATION to an external website,
    CLICK, CPC). Reach, video views, conversions (pixel) and app installs (app id) are refused.
  - Ad text is 1-100 characters; ads use a custom identity (`CUSTOMIZED_USER`).
  - Leads: one download task per published Instant Form, polled up to 10 times, CSV only (zip
    outputs for very large forms are skipped). Reporting API v2.0 exists but its reference only
    covers reporting; v1.3 has no announced sunset, so the adapter stays on v1.3.
- **Snapchat Marketing API v1** (Lead Generation Ads Guide, Measurement):
  - Lead form submissions are delivered **only by webhook** (no pull endpoint). The connection's
    "Set up lead webhook" registers `<APP_BASE_URL>/api/v1/hooks/leads/<token>` on every lead form
    that has no webhook yet (one webhook per form is allowed) and stores Snap's `hmacSecret`
    encrypted. Deliveries must carry `t` and `Signature` (hex HMAC-SHA256 of `t + "." + body`);
    the documentation's sample vector could not be reproduced from the rendered page (the sample
    body appears to have lost characters), so confirm with Snap's `GET
/lead_gen/integrations/{id}/test` at activation. Requires Organization Admin on the ad account.
  - The `adsquad` stats breakdown exists only on the campaign stats endpoint, so audience rows are
    read for up to 50 campaigns per sync.
- **Google Ads API** (sunset schedule, ResponsiveSearchAdInfo, ResponsiveDisplayAdInfo, release
  notes v23-v26):
  - **v22 is no longer available**; the default is now **v26** (sunset November 2027). The v23-v26
    breaking changes (call ads removed, campaign date-time fields, ad sharing, lifecycle goals) do
    not touch the fields this adapter uses. Installations that stored `v22` under Admin → Ad
    platform developer apps must change it.
  - Responsive search ads: 3-15 headlines (≤ 30 characters) and 2-4 descriptions (≤ 90).
  - Responsive display ads: 1-5 headlines, 1-5 descriptions, a long headline (≤ 90), a business
    name (≤ 25), at least one 1.91:1 marketing image and one 1:1 square image.
  - Limits are checked before any request is sent.
- **Meta Marketing API v24.0**: the developer site was not reachable from the build environment;
  not re-verified in Phase 19.

All of it is **contract-tested only** (`adapters/live/live-adapters.test.ts`, `test/ad-live.e2e.test.ts`).
Field mappings may need adjustment once real responses are observed.

### Activation (owner steps, per platform)

1. Create the developer app on the platform (Meta for Developers; TikTok for Business developer
   portal; Snap Business Manager → Business Details → OAuth app; Google Cloud OAuth client plus a
   Google Ads **developer token** from the manager account's API Center).
2. Register the redirect URI `<APP_BASE_URL>/api/v1/integrations/oauth/callback` (https).
3. Request the scopes/permissions: Meta `ads_management`, `ads_read`, `business_management`,
   `leads_retrieval`, `pages_show_list`, `pages_read_engagement` (needs App Review and Business
   Verification); TikTok ads management and reporting scopes; Snapchat
   `snapchat-marketing-api`; Google `https://www.googleapis.com/auth/adwords` (Basic access for
   the developer token to reach production accounts).
4. Confirm the API version is still supported (Meta, TikTok, Snapchat and Google publish
   deprecation schedules) and enter it with the client id/secret under **Admin → Ad platform
   developer apps**. Leave it disabled.
5. Enable the app, connect one test ad account, run **Sync** and **Manage ads → structure**, and
   compare the numbers with the platform's own UI. Only then mark the platform `live-verified`
   here, with the date and what was checked.
6. Writes beyond pausing stay disabled until the owner sets `AMOS_LIVE_AD_WRITES=true`; do this
   only after step 5 and with spend limits configured.

Campaigns created in the product (Phase 08) are created on the platform paused and activated only
after an approval and the spend checks. The emergency stop pauses those campaigns; campaigns that
already existed on a connected account are not managed by it.

## CRM connectors (Phase 20, ADR-0033)

Status: implemented and contract-tested against stubbed responses. No connector has been run
against a live CRM account.

| Provider   | Endpoint used                                                      | Auth                                                | Scope / permission                   | Checked against                                                                                               |
| ---------- | ------------------------------------------------------------------ | --------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| HubSpot    | `POST https://api.hubapi.com/crm/objects/2026-09/contacts/search`  | Private/service app token (`Bearer`)                | `crm.objects.contacts.read`          | developers.hubspot.com (2026-12-16)                                                                           |
| Zoho CRM   | `GET https://www.zohoapis.{dc}/crm/v8/Leads` + `If-Modified-Since` | Refresh token → `accounts.zoho.{dc}/oauth/v2/token` | `ZohoCRM.modules.leads.READ`         | zoho.com/crm/developer/docs (2026-12-16)                                                                      |
| Salesforce | `GET https://{domain}.my.salesforce.com/services/data/v65.0/query` | OAuth client credentials (external client app)      | Run-as user with read access to Lead | developer.salesforce.com REST guide (2026-12-16); token flow **unverified** (help.salesforce.com unreachable) |

Limits applied: HubSpot search ≤ 5 requests/s and 100 results/page; Zoho ≤ 200 records/page and
2,000 records without a page token; Salesforce up to 2,000 records per query batch. Each run reads
at most 5,000 records.

Generic webhook: `POST /api/v1/hooks/leads/{token}`, headers `x-amos-timestamp` (Unix seconds) and
`x-amos-signature` = hex HMAC-SHA256(secret, `timestamp + "." + raw body`), ±300 s window.
