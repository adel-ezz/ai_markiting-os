# Integration Readiness (Phase 24 review, 2026-12-17)

One row per integration: what works, what does not, what the founder must provide, and how far it
has been verified. **No integration has been live-verified.** "Contract-tested" means the requests
and documented response shapes were checked against a stub, never against the real service.
Details, API limits and official sources: [INTEGRATIONS.md](INTEGRATIONS.md).

Verification levels: mock → contract-tested → sandbox-verified → live-verified.

## Advertising platforms

Shared by all: OAuth with encrypted tokens and refresh; shared HTTP policy (egress allow-list, no
redirects, timeouts, retries with backoff and Retry-After, per-account rate limiting); every write
goes through an approval, spend limits, the account cap and the emergency stop; **live writes other
than pausing are off** (`AMOS_LIVE_AD_WRITES=false`). Setup: Admin → Ad platform developer apps,
then Integrations → Connect.

| Platform   | Supported                                                                                                                                                                              | Not supported                                                             | Developer account and approvals                                                                                                                                              | Verified        | Blockers                                                          |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------- |
| Meta       | Accounts, campaign / ad set / ad insights, structure, status, budgets, paused campaign / ad set / ad creation, image upload, lead forms                                                | Video ad creation, catalogue / Advantage+ shopping, audiences management  | Meta developer app, Business Verification, App Review for `ads_management`, `ads_read`, `business_management`, `leads_retrieval`, `pages_show_list`, `pages_read_engagement` | contract-tested | App Review; API version v24.0 not re-checked (docs unreachable)   |
| Instagram  | Through Meta: Instagram placements of Meta campaigns and their insights                                                                                                                | Organic Instagram publishing, Instagram-only API                          | Same Meta app; the Instagram account linked to the Page in Business Manager                                                                                                  | contract-tested | Same as Meta                                                      |
| TikTok     | Accounts, campaign / ad group / ad insights, structure, status, budgets, paused campaigns, ad groups, single-image ads (Pangle placement), Instant Form leads                          | Video ads (needed for the TikTok feed), Spark Ads, catalogue ads          | TikTok for Business developer app, approved for ads management and reporting scopes                                                                                          | contract-tested | Developer app approval                                            |
| Snapchat   | Accounts, campaign and ad-squad stats, structure, status, budgets, paused campaign / ad squad / ad creation, media upload, leads by webhook                                            | Ad-level stats (no creative-fatigue signal), lead pull (Snap only pushes) | Snap Business Manager OAuth app (client id / secret); lead webhook configured in Snap                                                                                        | contract-tested | Snap's webhook signature scheme to confirm with its test endpoint |
| Google Ads | Accounts, campaign / ad group / ad insights (GAQL), structure, status, budgets, paused campaigns and ad groups, image assets, responsive search and display ads, lead-form submissions | Performance Max, Shopping, video campaigns                                | Google Cloud OAuth client, Google Ads developer token with Basic access (from the manager account's API Center)                                                              | contract-tested | Developer token approval                                          |

## AI providers

Customer-owned API keys (consumer chat subscriptions do not include API access), stored encrypted
per company, bound to their provider; per-company token and cost budgets; mock by default.
Setup: Secrets → AI settings / Creative providers → AI readiness.

| Provider         | Supported                                   | Not supported                        | Needs                                 | Verified               | Blockers                                    |
| ---------------- | ------------------------------------------- | ------------------------------------ | ------------------------------------- | ---------------------- | ------------------------------------------- |
| Anthropic Claude | Text generation, tool use through MCP tools | Images, video                        | Anthropic API key                     | contract-tested        | One owner-authorised paid test call (PP-14) |
| OpenAI           | Text, images (Images API)                   | Video (Sora API shut down by OpenAI) | OpenAI API key                        | contract-tested        | One owner-authorised paid test call         |
| Google Gemini    | Text, images (Imagen), video (Veo)          | —                                    | Gemini API key (Veo access for video) | contract-tested        | One owner-authorised paid test call         |
| Local embeddings | Semantic knowledge retrieval                | —                                    | nothing                               | implemented and tested | —                                           |

## CRM and data

| Integration    | Supported                                                                                 | Not supported             | Needs                                                  | Verified               | Blockers                                  |
| -------------- | ----------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------ | ---------------------- | ----------------------------------------- |
| HubSpot        | Read contacts (search API), stage mapping, watermark sync                                 | Writing back to the CRM   | Private/service app token, `crm.objects.contacts.read` | contract-tested        | One run against a real or sandbox account |
| Zoho CRM       | Read leads, data-centre aware, watermark sync                                             | Writing back              | OAuth refresh token, `ZohoCRM.modules.leads.READ`      | contract-tested        | Same                                      |
| Salesforce     | Read leads via SOQL                                                                       | Writing back              | External client app (client credentials), run-as user  | contract-tested        | Token flow unverified; one real run       |
| Signed webhook | Lead create / update with HMAC and replay window                                          | —                         | Nothing external (secret generated in the app)         | implemented and tested | —                                         |
| CSV / Excel    | Lead import and export; historical performance import; knowledge import (CSV, Excel, PDF) | Scanned (image-only) PDFs | Nothing                                                | implemented and tested | —                                         |

## Infrastructure

| Item             | Status                                                                  | Needs                                                 |
| ---------------- | ----------------------------------------------------------------------- | ----------------------------------------------------- |
| Email (SMTP)     | Implemented; not sent through a real server here                        | Any SMTP account (Gmail / Outlook app password works) |
| HTTPS            | Local mode needs none; cloud stack gets free Let's Encrypt certificates | A domain name for server or cloud installs            |
| Malware scanning | ClamAV adapter, optional                                                | A ClamAV daemon (free)                                |
| Video rendering  | FFmpeg adapter (LGPL build), verified                                   | FFmpeg installed                                      |
