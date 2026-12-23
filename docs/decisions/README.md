# Architecture Decision Records

Format: Context → Decision → Consequences. Status: Proposed · Accepted · Superseded by ADR-XXXX.
Never edit an accepted ADR's decision; supersede it with a new ADR.

| ADR                                                             | Title                                                            | Status   |
| --------------------------------------------------------------- | ---------------------------------------------------------------- | -------- |
| [0001](0001-modular-monolith.md)                                | Modular monolith with pnpm workspaces                            | Accepted |
| [0002](0002-typescript-6-esm.md)                                | TypeScript 6.0 (not 7.x), ESM everywhere                         | Accepted |
| [0003](0003-nestjs-express-zod.md)                              | NestJS on Express with Zod validation                            | Accepted |
| [0004](0004-drizzle-orm.md)                                     | Drizzle ORM + drizzle-kit migrations (not Prisma)                | Accepted |
| [0005](0005-tenant-isolation-rls.md)                            | Shared database with PostgreSQL RLS for tenant isolation         | Accepted |
| [0006](0006-ai-provider-abstraction-mcp.md)                     | Provider-agnostic AI adapters and MCP tool registry              | Accepted |
| [0007](0007-credential-encryption.md)                           | Envelope encryption for stored credentials                       | Accepted |
| [0008](0008-testing-toolchain.md)                               | Vitest + SWC for API tests, Playwright for E2E                   | Accepted |
| [0009](0009-server-side-sessions-csrf.md)                       | Server-side opaque sessions with session-bound CSRF tokens       | Accepted |
| [0010](0010-database-roles-and-migrations.md)                   | Database role model and migration privileges                     | Accepted |
| [0011](0011-ai-orchestration-tool-policy-knowledge.md)          | AI orchestration, tool policy, FTS knowledge retrieval and MCP   | Accepted |
| [0012](0012-typed-document-resources.md)                        | Typed document resources for configuration/content entities      | Accepted |
| [0013](0013-asset-storage-and-upload-security.md)               | Asset storage and upload security                                | Accepted |
| [0014](0014-research-fetching-and-deterministic-planning.md)    | SSRF-safe research fetching and deterministic planning           | Accepted |
| [0015](0015-creative-providers-and-output-safety.md)            | Creative provider adapters and output safety                     | Accepted |
| [0016](0016-video-pipeline-and-qc-gate.md)                      | Video pipeline (FFmpeg process) and QC approval gate             | Accepted |
| [0017](0017-ad-platform-oauth-and-approval-gated-writes.md)     | Ad-platform adapters, OAuth PKCE and approval-gated writes       | Accepted |
| [0018](0018-campaigns-spend-controls-and-scheduler.md)          | Campaign lifecycle, spend controls, emergency stop, job worker   | Accepted |
| [0019](0019-objective-aware-analytics-reports-and-job-queue.md) | Objective-aware KPI engine and reports                           | Accepted |
| [0020](0020-crm-lead-quality-and-personal-data.md)              | CRM, lead quality and personal data                              | Accepted |
| [0021](0021-decision-engine-feedback-loop-autonomy.md)          | Playbook decision engine, feedback loop, autonomy                | Accepted |
| [0022](0022-notifications-and-complete-ux.md)                   | In-app notifications, dashboard, chat history, a11y gate         | Accepted |
| [0023](0023-real-ai-provider-adapters.md)                       | Real AI provider adapters (customer keys, egress allow-list)     | Accepted |
| [0024](0024-mcp-oauth-authorization.md)                         | OAuth 2.1 authorization for external MCP clients                 | Accepted |
| [0025](0025-account-security-email-retention-governance.md)     | Account security, email, retention, governance                   | Accepted |
| [0026](0026-offline-licensing.md)                               | Offline signed licenses with read-only degradation               | Accepted |
| [0027](0027-windows-cloud-deployment-and-backups.md)            | Windows and cloud deployment, logins, backups                    | Accepted |
| [0028](0028-live-ad-platform-adapters.md)                       | Live ad-platform adapters, developer apps, outbound HTTP         | Accepted |
| [0029](0029-ai-creative-production-and-retrieval.md)            | Media adapters, hybrid retrieval, expertise notes, AI advisor    | Accepted |
| [0030](0030-media-buying-analysis-and-monitoring.md)            | Media-buying analysis, audience insights, monitoring             | Accepted |
| [0031](0031-onboarding-setup-and-customer-credentials.md)       | Onboarding, setup checklist, customer-owned credentials          | Accepted |
| [0032](0032-ad-platform-completion-and-lead-webhooks.md)        | Ad platform completion and signed lead webhooks                  | Accepted |
| [0033](0033-crm-connectors-and-appointment-funnel.md)           | CRM connectors, generic lead webhooks and the appointment funnel | Accepted |
| [0034](0034-media-buying-intelligence.md)                       | Expertise base, decision journal, explainable CRM-first reports  | Accepted |
| [0035](0035-autonomous-operations-monitoring-and-rollback.md)   | Monitoring signals, daily action plans, change log and rollback  | Accepted |
