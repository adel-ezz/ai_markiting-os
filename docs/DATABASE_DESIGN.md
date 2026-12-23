# Database Design

PostgreSQL 16 · Drizzle ORM 0.45 · migrations by drizzle-kit (ADR-0004).

## Conventions

- Table names: `snake_case`, plural (`companies`, `campaign_metrics`). Columns `snake_case`.
- Primary keys: `uuid` v4 (`gen_random_uuid()`, or generated in the application when needed before
  insert, e.g. as encryption AAD). `audit_events` uses `bigserial` for ordering.
- Timestamps: `created_at`, `updated_at` as `timestamptz`; soft delete via `deleted_at` only where
  retention rules need it.
- Money: `bigint` minor units + `currency char(3)`. Never floating point.
- Every tenant-owned table: `company_id uuid not null references companies(id)` + index + RLS policy.
- Migrations are generated (`db:generate`), reviewed, committed in `apps/api/drizzle/`, and applied
  with `db:migrate`. Never edit an applied migration; add a new one.

## Tenant isolation (RLS)

```sql
ALTER TABLE <t> ENABLE ROW LEVEL SECURITY;
ALTER TABLE <t> FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON <t>
  USING (company_id = current_setting('app.company_id')::uuid)
  WITH CHECK (company_id = current_setting('app.company_id')::uuid);
```

Every transaction executes `SET LOCAL ROLE amos_app` (no superuser, no `BYPASSRLS`) and
`set_config('app.company_id' | 'app.user_id', …, true)` via `Db.tx()`. Missing context → no rows
(fail closed). Migrations run as the schema owner (ADR-0010).

Implemented policies (migration `0001_security.sql`):

| Table               | SELECT                                                                     | INSERT / UPDATE / DELETE                                                                                                        |
| ------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `companies`         | own company, or companies where `app.user_id` has a membership             | only `id = app.company_id`                                                                                                      |
| `memberships`       | `company_id = app.company_id` or `user_id = app.user_id`                   | only `company_id = app.company_id`                                                                                              |
| `secrets`           | `company_id = app.company_id`                                              | same                                                                                                                            |
| `audit_events`      | `company_id = app.company_id`                                              | INSERT if `company_id` is NULL (platform event) or the current company; UPDATE/DELETE/TRUNCATE blocked by trigger for all roles |
| `users`, `sessions` | identity tables, not tenant-scoped, no RLS; accessed only by auth services | —                                                                                                                               |

## Core schema (implemented in Phase 01)

| Table              | Purpose                                                                                   | Tenant-scoped                      |
| ------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------- |
| `users`            | Identity, Argon2id hash, MFA secret (encrypted), status                                   | no                                 |
| `sessions`         | Refresh/session tokens (hashed), device, expiry, revocation                               | no                                 |
| `companies`        | Tenants, locale, timezone, autonomy level, status                                         | self                               |
| `memberships`      | user ↔ company with role                                                                  | yes                                |
| `company_settings` | Spend limits, retention windows                                                           | planned (Phases 07–08)             |
| `secrets`          | Envelope-encrypted credentials: `key_version`, `wrapped_key`, `ciphertext`, masked `hint` | yes                                |
| `audit_events`     | Append-only (no UPDATE/DELETE grants), actor, action, target, metadata, request id        | yes (nullable for platform events) |

## AI and knowledge schema (implemented in Phase 02)

| Table                    | Purpose                                                                                    | RLS policy                                              |
| ------------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| `company_ai_settings`    | Provider/model, kill switch, monthly token and cost limits, per-request cap, PII redaction | tenant                                                  |
| `ai_usage`               | Append-only usage ledger (tokens, cost in micro-USD, provider, model, feature, user)       | tenant SELECT/INSERT only; trigger blocks UPDATE/DELETE |
| `ai_budget_reservations` | In-flight worst-case budget holds (deleted on settle/release; expire after 10 min)         | tenant                                                  |
| `knowledge_documents`    | Company knowledge documents (title, source type, content hash, size)                       | tenant                                                  |
| `knowledge_chunks`       | Chunk text + generated `tsvector` (`simple` config) with GIN index                         | tenant                                                  |
| `ai_conversations`       | Conversation headers                                                                       | owner: company **and** `user_id = app_user_id()`        |
| `ai_messages`            | User/assistant messages                                                                    | owner: company **and** user                             |
| `approvals`              | Generic human-approval requests: action, payload, status, decider, expiry, result          | tenant; CHECK: decided rows carry decider and time      |

## Workspace schema (implemented in Phase 03)

| Table       | Purpose                                                                                             | RLS    |
| ----------- | --------------------------------------------------------------------------------------------------- | ------ |
| `resources` | Typed document resources (ADR-0012): kind, name, status, Zod-validated `data`, `version`, singleton | tenant |
| `assets`    | Asset metadata: sniffed MIME, category, size, SHA-256, server storage key, scan status, tags        | tenant |

## Advertising schema (Phases 07–08)

| Table            | Purpose                                                                                                 | RLS                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `ad_connections` | Connected ad accounts: platform, mode (mock/live), status, envelope-encrypted tokens, last sync/error   | tenant                                                |
| `oauth_states`   | One-time OAuth requests: SHA-256 of state, user, encrypted PKCE verifier, expiry, consumed time         | tenant                                                |
| `ad_insights`    | Daily campaign metrics synced read-only (unique per connection/campaign/day), `mock` flag               | tenant                                                |
| `spend_controls` | One row per company: currency, committed-budget limit, max daily budget, four-eyes flag, emergency stop | tenant; row lock serialises every spend decision      |
| `campaigns`      | Campaign lifecycle, budgets (micros), schedule, creatives, approval, external id, version               | tenant                                                |
| `scheduled_jobs` | Identifier-only job queue (campaign start/end, report runs); `JobsModule` claims with `SKIP LOCKED`     | insert: own company; read/claim/delete: own or worker |

`approvals.require_separate_approver` enforces the four-eyes rule in the atomic claim.

## Analytics schema (Phase 09)

| Table              | Purpose                                                                                         | RLS    |
| ------------------ | ----------------------------------------------------------------------------------------------- | ------ |
| `reports`          | Stored report: title, period, filters, immutable JSON snapshot, optional AI summary + mock flag | tenant |
| `report_schedules` | Weekly/monthly schedule: creator, filters, next run, active flag, last error                    | tenant |

KPIs are computed on read from `ad_insights` (ADR-0019); no derived tables.

## CRM schema (Phase 10)

| Table          | Purpose                                                                                                                                                 | RLS    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `leads`        | Lead record: source, status, campaign attribution, score + reasons, value, dates; contact details envelope-encrypted (`pii_*`), nulled on anonymisation | tenant |
| `crm_settings` | Per-company personal-data retention window and last purge time                                                                                          | tenant |

## Optimisation schema (Phase 11)

| Table                   | Purpose                                                                                                                                                  | RLS    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `playbook_rules`        | Founder/starter/imported rules (validated JSON), enabled flag, version                                                                                   | tenant |
| `recommendations`       | Rule × campaign recommendation with evidence, confidence, status, decision, approval link, feedback; one open per rule × campaign (partial unique index) | tenant |
| `optimization_settings` | Lookback window, auto-apply flag, daily cap, last run                                                                                                    | tenant |
| `experiments`           | Hypothesis, metric, 2–4 variants (connection + campaign), period, status, recorded decision                                                              | tenant |

## Notifications schema (Phase 12)

| Table           | Purpose                                                                                                | RLS                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `notifications` | Per-recipient in-app notification: kind, params (no personal data), section link, read time (ADR-0022) | tenant on insert; tenant **and** recipient to read/update/delete |

Later phases add:, `deals`, `experiments`, `recommendations`.

## Account security, OAuth and licensing (Phases 13–14)

- `user_tokens` (global, hashed single-use tokens: reset, verification, invitation, email change),
  `mfa_recovery_codes` (global, hashed), `users.mfa` (sealed TOTP secret), `invitations` (tenant).
- `retention_settings` (tenant) with purge by `amos_maintenance` only.
- `oauth_clients` (global), `oauth_codes` and `oauth_tokens` (tenant, FORCE RLS; lookups by hash
  through transaction-local settings).
- `company_ai_settings.credential_secret_id` → `secrets` (ON DELETE SET NULL).
- `app_license_usage(user)`: `SECURITY DEFINER` function owned by the NOLOGIN role `amos_license`,
  which may read only `companies.id`, `memberships.user_id` and `users.id/status`; returns counts
  only (ADR-0026).

Database roles: `amos_app` (API, RLS), `amos_maintenance` (purge), `amos_license` (counts), and
the logins created by `deploy/sql`: `amos_owner`, `amos_api`, `amos_maint`, `amos_backup`
(read-only, BYPASSRLS for complete dumps) (ADR-0027).

## Live ad platforms (Phase 15)

- `ad_platform_apps` (global, platform admins only through the API): developer app per platform —
  `client_id`, API version, `enabled`, and the client secret / Google developer token sealed by the
  vault (context `ad_platform_app:<platform>`, rewrapped by key rotation). CHECK constraints on
  lengths. Migration `0017`.
- `ad_connections` gains `identity_id` (page/profile for ads), `auto_sync`, `last_lead_sync_at`.
- `leads.source` accepts `ads` (lead-form submissions; `external_id` = `<platform>:<lead id>`).
- Scheduled job kind `ad_sync` (one per connection).

## Media buying intelligence (Phase 21)

- `expertise_entries` (versioned, tagged entries; `source` starter/manual/import) and
  `expertise_revisions` (append-only snapshot per version, deletions included).
- `intelligence_settings` (one row per company: gross margin).
- `intelligence_reports` (append-only stored reports: range, economics, recommendations, `mock`).
- `decisions` (journal: category, action, KPI, expected direction, baseline, after, change,
  outcome, `judged_by`, review date, cited report/recommendation/expertise). All FORCE RLS by
  `company_id`; see ADR-0034.

## Autonomous operations (Phase 22)

- `ad_connections.max_daily_budget_micros` (migration 0024): optional account-level daily cap.
- `ad_level_insights` (daily per ad, upserted by sync), `ad_changes` (append-only change log with
  prior state; only `rollback_approval_id` may change, enforced by trigger) and `action_plans`
  (append-only daily plans). All FORCE RLS by `company_id`; see ADR-0035.

## Founder training (Phase 23)

- `intelligence_reports.source` (`live` | `historical_import`) and `label` (migration 0025).
- `recommendation_feedback` (migration 0026): append-only, versioned per recommendation key,
  FORCE RLS by `company_id`; see ADR-0036.

## Retention & deletion

- Implemented: `DELETE /companies/{id}` (owner, slug confirmation) hard-deletes the company and all
  tenant rows via FK cascade; a platform-level audit record (company id + slug only) is written; the
  company's own audit trail is retained (append-only; verified by tests) and becomes unreachable
  through the API because no tenant context can match the deleted id (a re-used slug gets a new id).
  Revoked/expired sessions are purged hourly after 7 days.
- Planned (release blocker PP-07 in SECURITY.md): per-company retention windows, audit archival by a dedicated maintenance role (the
  trigger blocks deletion for normal roles), object-storage deletion (Phase 03).

## Migrations

- `0000_init.sql` — generated by drizzle-kit from `src/database/schema/index.ts`.
- `0001_security.sql` — hand-written: role, grants, RLS, audit immutability, CHECK constraints.
- `0002_ai_knowledge.sql` — generated: Phase 02 tables.
- `0003_ai_security.sql` — hand-written: grants, FORCE RLS policies, usage-ledger immutability, CHECKs.
- `0005_resources_assets.sql` — resources + assets tables, tenant RLS.
- `0004_ai_budget_reservations.sql` — budget reservations table + tenant RLS (atomic budget holds).
- `0017_ad_platform_apps.sql` — developer apps, connection settings, `ads` lead source.
- `0018_knowledge_embeddings.sql` — `knowledge_chunks.embedding real[]` + `embedding_model` (local
  embeddings for hybrid search, ADR-0029; similarity computed in the API, no pgvector).
- `0019_ad_set_insights.sql` — daily insights per ad set (audience analysis, ADR-0030); RLS forced.
- Apply: `pnpm --filter @amos/api build && pnpm --filter @amos/api db:migrate`.
