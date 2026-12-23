# Architecture

## 1. Style

**Modular monolith** (ADR-0001): one deployable NestJS API + one React SPA + PostgreSQL. Modules
have explicit boundaries so they can be extracted later if SaaS scale requires it.

```
┌────────────┐   HTTPS/JSON   ┌──────────────────────────── apps/api (NestJS) ───────────────────────────┐
│ apps/web   │ ─────────────► │ Global: Helmet · CORS · RateLimit · RequestId · Logging · ErrorFilter      │
│ React SPA  │                │ ┌──────────┐  ┌──────────┐  ┌──────────┐        ┌───────────────────────┐ │
└────────────┘                │ │controller│→ │ service  │→ │repository│ ─────► │ PostgreSQL (RLS)      │ │
                              │ └──────────┘  └────┬─────┘  └──────────┘        └───────────────────────┘ │
   AI agents (MCP) ─────────► │  AI orchestration ─┘   └──► adapters ─────────► AI providers / Ad APIs     │
                              └────────────────────────────────────────────────────────────────────────────┘
```

## 2. Layering rules

| Layer      | Location                     | May depend on                                             | Must not                               |
| ---------- | ---------------------------- | --------------------------------------------------------- | -------------------------------------- |
| Controller | `modules/*/**.controller.ts` | own service, shared contracts                             | contain business logic or DB access    |
| Service    | `modules/*/**.service.ts`    | own repository/adapters, other modules' exported services | import another module's repository     |
| Repository | `modules/*/**.repository.ts` | Drizzle, `database/`                                      | call external services                 |
| Adapter    | `modules/*/adapters/`        | HTTP clients/SDKs                                         | leak provider types outside the module |
| Common     | `src/common/`                | shared                                                    | depend on any module                   |
| Shared     | `packages/shared`            | zod only                                                  | depend on api or web                   |

Authorization, tenant scoping, spend limits and approvals live in services/guards — the single path
used by HTTP controllers **and** AI tools.

## 3. Module catalogue

| Module               | Responsibility                                                                                  | Key interfaces (planned)                                                    | Depends on                             | Phase             |
| -------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------- | ----------------- |
| `health`             | Liveness/readiness                                                                              | `GET /health`, `GET /health/ready`                                          | database                               | 00 ✅             |
| `auth`               | Registration, login, sessions, logout, guards                                                   | `AuthService`, `AuthGuard`, `PermissionGuard`                               | security, audit                        | 01 ✅ (MFA later) |
| `security`           | Password hashing/policy, tokens, envelope-encryption vault                                      | `PasswordService`, `SecretVault`                                            | —                                      | 01 ✅             |
| `companies`          | Tenants, memberships, roles, deletion (spend limits: Phase 08)                                  | `CompaniesService`, `TenantContext`                                         | auth, audit                            | 01 ✅             |
| `secrets`            | Write-only credential storage per company                                                       | `SecretsService.reveal()` (internal)                                        | security, audit                        | 01 ✅             |
| `audit`              | Append-only audit log                                                                           | `AuditService.record(tx, …)`                                                | database                               | 01 ✅             |
| `settings-licensing` | Instance settings, license validation                                                           | `LicenseService`                                                            | —                                      | 01/14             |
| `ai-orchestration`   | Provider adapters (mock only), tool policy, MCP endpoint, guardrails, budgets                   | `LlmProvider`, `ToolRegistry`, `ToolExecutor`, `AiService`, `BudgetService` | knowledge, approvals, companies, audit | 02 ✅             |
| `knowledge`          | Company knowledge documents, chunking, full-text retrieval                                      | `KnowledgeService.search()`                                                 | audit                                  | 02 ✅             |
| `approvals`          | Generic human-approval workflow (claim once, expiry)                                            | `ApprovalsService`                                                          | audit                                  | 02 ✅             |
| `resources`          | Typed document resources: per-kind RBAC, validation, transitions, optimistic concurrency, audit | `ResourcesService`                                                          | audit                                  | 03 ✅             |
| `brand`              | Brand kit enforcement (`checkBrandCompliance`), company memory for AI                           | `BrandService`                                                              | resources                              | 03 ✅             |
| `assets`             | Secure uploads (content sniffing, malware hook, quota), storage adapter, downloads              | `StorageAdapter`, `MalwareScanner`, `AssetsService`                         | audit                                  | 03 ✅             |
| `research`           | Market/competitor/audience/trends                                                               | `ResearchService`, `SafeFetcher`                                            | ai, knowledge, resources, security     | 04 ✅             |
| `strategy`           | Strategy & campaign plans                                                                       | `StrategyService`                                                           | ai, resources                          | 04 ✅             |
| `creative`           | Copy & design orchestration                                                                     | `CreativeService`                                                           | brand, ai, assets, resources           | 05 ✅             |
| `image-generation`   | Image provider adapters                                                                         | `ImageProvider`                                                             | ai (budget)                            | 05 ✅ (mock only) |
| `video`              | Video generation/editing/subtitles pipeline                                                     | `VideoProvider`, `VideoRenderer`                                            | assets, ai (budget), resources         | 06 ✅             |
| `creative-qc`        | QC checks, approval workflow                                                                    | `CreativeQcService`, transition guards                                      | brand, assets, resources (guards)      | 06 ✅             |
| `ad-integrations`    | Meta/TikTok/Snapchat OAuth + API adapters                                                       | `AdPlatformAdapter`                                                         | security                               | 07                |
| `campaigns`          | Campaign lifecycle, budgets, emergency stop                                                     | `CampaignService`, `SpendGuard`                                             | ad-integrations, approvals             | 08                |
| `analytics`          | Objective-aware KPI engine, sync                                                                | `KpiEngine`                                                                 | campaigns                              | 09                |
| `reporting`          | Reports, schedules, exports                                                                     | `ReportService`                                                             | analytics                              | 09                |
| `crm`                | CRM connectors, leads, revenue                                                                  | `CrmAdapter`, `LeadQualityService`                                          | companies                              | 10                |
| `optimization`       | Experiments, recommendations, autonomy                                                          | `OptimizationService`                                                       | analytics, crm                         | 11                |

Each module's README (created with the module) documents validation rules and error codes used.

## 4. Cross-cutting concerns (implemented in Phase 00)

- **Configuration:** `src/config/env.ts` — Zod schema, fail-fast on invalid values.
- **Errors:** throw `AppException(ErrorCode.X, message, details?)`; `GlobalExceptionFilter` converts
  everything to `{ error: { code, message, requestId, details? } }`. Unknown errors → generic 500 and
  full server-side log.
- **Logging:** pino JSON, request-scoped IDs (`x-request-id`), central redaction list.
- **Validation:** `ZodValidationPipe` for body/query/params.
- **Versioning:** URI (`/api/v1/...`), default version 1.
- **Frontend:** feature folders (`src/features/<feature>`), typed API client validating responses
  with shared Zod schemas, i18n with RTL, CSS logical properties.

## 5. Multi-tenancy and request security chain

Shared database, `company_id` on every tenant-owned row, PostgreSQL Row-Level Security bound to a
per-transaction `app.company_id` setting (ADR-0005, ADR-0010).

Request pipeline (global, in order):

1. `ThrottlerGuard` — global rate limit; stricter limit on `/auth/login` and `/auth/register`.
2. `AuthGuard` — Origin/`Sec-Fetch-Site` check on unsafe methods; session cookie required unless
   `@Public()`; `x-csrf-token` required on unsafe authenticated requests. Sets `req.auth`.
3. `PermissionGuard` — for routes with `:companyId`: membership lookup, **default deny** unless the
   route declares `@RequirePermission(...)` and the role grants it (`ROLE_PERMISSIONS` in
   `@amos/shared`). Platform admins: read-only. Sets `req.tenant`.
4. Service layer — business rules (anti-escalation via `ROLE_RANK`, last-owner protection); all data
   access via `Db.tx({ companyId, userId })` (runs as `amos_app` under RLS); audit records are
   written in the same transaction as the change.

## 6. Deployment topology

Phase 14: Windows service (API) + static web served by API or reverse proxy + local PostgreSQL.
Future SaaS: same images behind a load balancer; managed PostgreSQL. See DEPLOYMENT.md.
