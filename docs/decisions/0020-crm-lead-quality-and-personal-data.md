# ADR-0020: CRM leads, lead quality, attribution and personal data handling

- Status: accepted
- Date: 2026-12-15
- Phase: 10

## Context

Phase 10 adds CRM connectors and import, lead scoring, revenue attribution and conversion analysis.
Acceptance: lead quality metrics are computed, and personal data (PII) is handled under a retention
policy. Leads are the first table holding end-customer personal data.

## Decision

1. **`leads` table, contact details encrypted.** Name, email, phone and company are one JSON blob
   envelope-encrypted with the existing vault (ADR-0007); AAD = `lead:<companyId>:<leadId>`, so a
   row copied to another tenant cannot be decrypted. Everything else (status, campaign, value,
   dates, score) is non-identifying and stays queryable.
2. **Least privilege for personal data.** `crm:read` sees masked contacts (`a***@domain`); only
   `crm:manage` sees full contacts. Audit metadata never contains contact data (tested).
3. **Explainable scoring.** A deterministic rule set in `@amos/shared` (`scoreLead`) returns the
   score and every contributing reason. No AI scoring: sales must be able to see and dispute why a
   lead ranks high. Weights can be made configurable later (Phase 11 feedback loop).
4. **Qualified = ever qualified.** `qualified_at` is set the first time a lead becomes qualified or
   won and is never cleared, so a later "lost" still counts as a qualified lead.
5. **Attribution: last-touch campaign** recorded on the lead (`platform`, `external_campaign_id`,
   the ad platform's campaign id). Leads are counted in the period of their lead date (cohort view).
   CRM KPIs: lead quality rate (qualified ÷ CRM leads), close rate, lead→customer, CAC (ad spend ÷
   won), CRM ROAS (won value ÷ ad spend). They feed the analytics KPI engine (`crmLeads`,
   `qualifiedLeads`, `newCustomers`) only when the company has CRM leads, so "—" is shown instead of a
   misleading 0 when no CRM data exists.
6. **Sources.** Manual entry, CSV import (RFC 4180 parser in shared code, header allow-list, 2 MB /
   5,000 rows, per-line errors, upsert by `external_id`; absent columns never overwrite stored
   values), and a provider-neutral `CrmAdapter`. Only `MockCrmAdapter` exists: it synthesises leads
   (example.com contacts, `mock: true`) for campaigns with synced insights. Live HubSpot / Zoho /
   Salesforce adapters need customer CRM app credentials; sync is read-only.
7. **Retention and erasure.** `crm_settings.pii_retention_days` (30–3,650, default 365). A daily
   `lead_retention` job per company (shared job queue, ADR-0019) anonymises contacts older than the
   window and records the run in the audit log. `POST …/leads/{id}/erase` anonymises immediately
   (right to erasure); `DELETE` removes the record. Anonymisation keeps the lead's outcome so
   historical metrics stay true.
8. **Concurrency.** Lead edits use optimistic versions under `SELECT … FOR UPDATE`; concurrent edits
   return `VERSION_CONFLICT` instead of overwriting (tested).

## Consequences

- Searching leads by email is not possible server-side (encrypted); acceptable at current scale.
- Key rotation re-encrypts lead contacts together with other vault data (PP-09 procedure).
- Retention for audit, sessions, AI usage and knowledge remains PP-07 (Phase 13).
