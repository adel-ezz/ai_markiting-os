# ADR-0001: Modular monolith with pnpm workspaces

- Status: Accepted · Date: 2026-12-14

## Context

Single small team, first deployment on one Windows machine, many business domains, future SaaS.
Microservices would add network, deployment and consistency costs with no current benefit.

## Decision

One NestJS API (modules per business capability with enforced layering), one React SPA, one shared
contracts package, in a pnpm workspace monorepo (`apps/*`, `packages/*`).

## Consequences

- Simple local/Windows deployment, single transaction boundary, easy refactoring.
- pnpm: strict dependency isolation, fast installs, install-script allow-listing.
  − Module boundaries rely on conventions + review; may add lint boundary rules later.
