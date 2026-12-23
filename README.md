# AI Marketing OS

Proprietary AI-powered Marketing Operating System for marketing intelligence, brand management,
creative production, multi-platform advertising, performance analytics, CRM integration, and
continuous optimization — for many companies, with strict per-company data isolation.

> **Status (v0.25.0):** all roadmap phases 00–24 are implemented and tested. The product is ready
> for **controlled validation by its founder**, not for commercial launch: every AI provider, ad
> platform and CRM connector is contract-tested only (never live-verified), live ad writes other
> than pausing are disabled, and the legal review, penetration test and a physical Windows 10/11
> install are still open. See [PROJECT_STATUS.md](PROJECT_STATUS.md),
> [docs/FINAL_AUDIT.md](docs/FINAL_AUDIT.md) and [docs/FOUNDER_CHECKLIST.md](docs/FOUNDER_CHECKLIST.md).

## Install (not for development)

- **Windows 10/11, one computer:** extract a release and double-click
  `Install AI Marketing OS.cmd` ([docs/WINDOWS_DEPLOYMENT.md](docs/WINDOWS_DEPLOYMENT.md)).
- **Linux server with HTTPS:** `deploy/cloud` Docker Compose stack
  ([docs/CLOUD_DEPLOYMENT.md](docs/CLOUD_DEPLOYMENT.md)).

The sections below are for developers.

## Stack

| Layer    | Technology                                                     |
| -------- | -------------------------------------------------------------- |
| Web      | React 19, TypeScript, Vite 8, i18next (English/Arabic + RTL)   |
| API      | NestJS 12 (Express), TypeScript, Zod validation, pino logging  |
| Database | PostgreSQL 16, Drizzle ORM + drizzle-kit migrations            |
| Shared   | `@amos/shared` — error codes, roles, API contracts             |
| Tests    | Vitest (unit/integration), Supertest, Playwright (E2E)         |
| Tooling  | pnpm workspaces, ESLint (type-aware), Prettier, GitHub Actions |

## Repository layout

```
apps/api         NestJS modular monolith (REST API, /api/v1)
apps/web         React single-page application
packages/shared  Contracts shared by API and web
docs/            Product, architecture, and engineering documentation
docs/decisions/  Architecture Decision Records (ADRs)
docs/legal/      Draft EULA, privacy policy and DPA (for legal review)
deploy/windows   Guided Windows setup, installer, backup/restore/upgrade scripts
deploy/cloud     Docker Compose production stack (Caddy HTTPS, backups)
deploy/sql       Least-privilege database provisioning shared by all installers
scripts/         Tooling: license check, release packaging, load test, DAST, restore drill
```

## Quick start

Prerequisites: Node.js ≥ 22.12, pnpm ≥ 10 (`corepack enable`), PostgreSQL 16 (required;
`docker compose up -d postgres` or a native Windows install).

```bash
pnpm install
```

```bash
cp .env.example .env
```

```bash
pnpm build
```

```bash
pnpm --filter @amos/api db:migrate
```

```bash
pnpm dev:api
```

```bash
pnpm dev:web
```

- Web: http://localhost:5173 — API: http://127.0.0.1:3000/api/v1/health — Swagger: http://127.0.0.1:3000/api/docs

The API reads environment variables from the process environment. On Windows PowerShell set them
with `$env:DATABASE_URL="postgres://..."` before `pnpm dev:api` (see docs/DEPLOYMENT.md).

## Quality gates

```bash
pnpm check:all
```

Runs format check, lint, typecheck, unit/integration tests, build and the license policy check.
E2E: `pnpm test:e2e`. Dependency audit: `pnpm audit:deps`.

## Documentation

Start with [PROJECT_MASTER.md](PROJECT_MASTER.md). Engineers and AI agents must read
[AGENTS.md](AGENTS.md) before changing code. Security policy: [SECURITY.md](SECURITY.md).

- Using the product: [docs/USER_GUIDE.md](docs/USER_GUIDE.md)
- Installing and operating it: [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md),
  [docs/WINDOWS_DEPLOYMENT.md](docs/WINDOWS_DEPLOYMENT.md)
- Founder's step-by-step checklist: [docs/FOUNDER_CHECKLIST.md](docs/FOUNDER_CHECKLIST.md)
- Cloud server: [docs/CLOUD_DEPLOYMENT.md](docs/CLOUD_DEPLOYMENT.md)
- Turning on real AI and ad platforms: [docs/INTEGRATION_READINESS.md](docs/INTEGRATION_READINESS.md),
  [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md)
- Release notes: [docs/RELEASE_NOTES.md](docs/RELEASE_NOTES.md)
- Legal drafts (not in force): [docs/legal/README.md](docs/legal/README.md)

## License

Proprietary — all rights reserved. See [LICENSE](LICENSE).
