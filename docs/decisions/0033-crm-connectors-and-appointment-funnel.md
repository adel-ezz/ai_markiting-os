# ADR-0033: CRM connectors, generic lead webhooks and the appointment funnel

- Status: Accepted (Phase 20, 2026-12-16)
- Related: ADR-0020 (CRM and lead quality), ADR-0032 (signed lead webhooks)

## Context

Phase 10 measured lead quality from manual entry, CSV import and a mock CRM. Businesses that sell
through appointments (clinics, real estate, education, automotive) judge campaigns by bookings,
show-ups, sales and revenue, which live in their CRM. The owner asked for HubSpot, Zoho and
Salesforce connectors, booking and attendance tracking, a generic webhook and CSV/Excel import.

## Decisions

1. **Read-only pulls.** Connectors only read leads changed since a stored watermark and never
   write to the CRM. Each run requests records modified at or after the watermark (inclusive);
   imports are idempotent by `provider:recordId`, so re-reading a boundary record is harmless.
   A run stops after 5,000 records and the next run continues from the new watermark.
   - HubSpot: CRM search API on contacts (`lastmodifieddate GTE`, ascending, 100 per page).
   - Zoho CRM v8: Leads with `If-Modified-Since`, sorted by `Modified_Time`, 200 per page, at
     most 10 pages per run (Zoho's limit without a page token). The access token is refreshed
     on each run on the account's data-center host.
   - Salesforce: SOQL on `Lead` (`LastModifiedDate >=`, `LIMIT 5000`) with `nextRecordsUrl`
     paging, authenticated by the OAuth client-credentials flow of an external client app.
     **The token request is not verified** against Salesforce's help pages (unreachable from
     the build environment) and must be confirmed at activation. API version defaults to v65.0.
2. **Customer-owned credentials, sealed.** Tokens and client secrets are envelope-encrypted with
   the secret vault, bound to company, connection id and provider, and never returned by any
   route. Each connector's HTTP client allows only its exact hosts (`api.hubapi.com`; the
   chosen Zoho data-center hosts; the customer's `*.my.salesforce.com` host, validated at input).
   Salesforce pagination links are followed only under `/services/data/`.
3. **Mapping instead of custom code.** Each provider has default fields and status values. A
   company can override the status field, map any CRM status value to a funnel stage, and name
   the fields holding the ad campaign id, ad platform, deal value, and booked/attended flags.
   Field names must be API identifiers (`^[A-Za-z][A-Za-z0-9_]*$`), which also keeps them safe
   inside SOQL.
4. **Appointment funnel.** Leads gain `booked_at` and `attended_at`. Funnel counts add `booked`
   and `attended` (attended implies booked), and rates add booking rate, show-up rate and cost
   per attendance alongside lead quality, close rate, CAC and CRM ROAS.
5. **Generic signed webhook.** `lead_hooks` (ADR-0032) gains kind `generic`. Bodies are
   `{events:[{externalId, stage?, name?, email?, phone?, platform?, campaignId?, value?, …}]}`
   (at most 500), signed with the same timestamped HMAC. Several events for one record in a
   batch are folded in order.
6. **Excel import without a dependency.** `.xlsx` files are read by a small ZIP/XML reader with
   limits on parts, unpacked size, rows and columns (zip-bomb guard), and go through the same
   column mapping and validation as CSV.
7. **Failures are explicit.** Authentication or permission errors mark the connection `error`
   and stop scheduled syncs until it is fixed; transient errors keep the schedule. Messages are
   fixed strings, never provider response bodies. Every sync, failure and change is audited.

## Consequences

- None of the three connectors has run against a live account. Contract tests cover requests,
  paging, token refresh, 304 handling, egress limits and mapping against stubbed responses.
- Deletes in the CRM are not mirrored; data-retention rules still apply to imported leads.
- Very large CRMs back-fill in 5,000-record steps per sync interval.
