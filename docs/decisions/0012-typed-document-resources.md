# ADR-0012: Typed document resources for configuration and content entities

- Status: Accepted
- Date: 2026-12-14

## Context

Phases 03–11 introduce many tenant-owned entities whose shape is mostly descriptive (company
profile, brand kit, products, audiences, competitors, research reports, strategies, briefs, calendar
items…). A dedicated table, repository, controller and screen for each would multiply boilerplate and
the chance of an inconsistent security check.

## Decision

1. One `resources` table (`company_id`, `kind`, `name`, `status`, `data jsonb`, `version`, audit
   columns) under the same FORCE RLS tenant policy as every other tenant table.
2. Each kind is declared once in `@amos/shared` (`ResourceKindDef`): Zod schema for `data`, read and
   write permissions, statuses, allowed transitions, permissions required to enter a status (used
   for approval-type states), singleton flag and UI field metadata.
3. `ResourcesService` enforces, for every kind: per-kind RBAC (default deny), Zod validation,
   transition rules, optimistic concurrency (`version`, `VERSION_CONFLICT`), and an audit record in
   the same transaction. Modules (brand, research, content…) build business logic on top of it.
4. The web app renders forms and lists from the same definitions, so UI and API validation agree.
5. **Not** stored as resources: money and spend, metrics time series, personal data (CRM), approvals,
   usage ledgers, assets and integrations credentials — they need relational constraints, indexes,
   retention rules or encryption and get dedicated tables.

## Consequences

- New descriptive entities cost a schema declaration plus translations.
- Cross-entity reporting over `jsonb` is less efficient; entities that need it get typed tables.
- Kind names are an API contract; renaming a kind requires a data migration.
