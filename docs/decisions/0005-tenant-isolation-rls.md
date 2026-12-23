# ADR-0005: Shared database with PostgreSQL RLS for tenant isolation

- Status: Accepted · Date: 2026-12-14

## Context

Strict company data isolation is mandatory; deployment starts single-instance, later SaaS with many
tenants. Options: database-per-tenant, schema-per-tenant, shared tables + `company_id`.

## Decision

Shared tables with `company_id` + PostgreSQL Row-Level Security (`FORCE`), app role without
`BYPASSRLS`, tenant set per transaction via `SET LOCAL app.company_id`. Application-level scoping
remains as defense in depth.

## Consequences

- Isolation enforced even if an application query forgets a filter (fails closed).
- Single migration path; scales to many tenants.
  − Every repository must run inside a tenant transaction helper; mandatory isolation tests.
