# ADR-0004: Drizzle ORM + drizzle-kit migrations (not Prisma)

- Status: Accepted · Date: 2026-12-14

## Context

Need PostgreSQL-native features (RLS, `SET LOCAL`, partitioning, JSONB, pgvector), versioned
migrations, a pure-TypeScript toolchain that installs offline-friendly on Windows.

## Decision

Drizzle ORM 0.45 (stable line; 1.0 is still RC) with drizzle-kit 0.31 for SQL migrations over
`node-postgres`. Raw SQL is allowed in repositories for RLS and advanced features.

## Consequences

- No query-engine binary downloads; SQL-transparent; Apache-2.0 license.
- RLS context per transaction is straightforward with `pg`.
  − drizzle-kit pulls a legacy esbuild (GHSA-67mh-4wv8-2f99, dev-only); mitigated with a pnpm
  override to esbuild 0.25.12 — verified `db:generate` works.
