# ADR-0003: NestJS on Express with Zod validation

- Status: Accepted · Date: 2026-12-14

## Context

Need structured DI/modules, guards (RBAC), OpenAPI, versioning. Validation schemas should be shared
with the frontend.

## Decision

NestJS 12 with the Express platform (largest middleware ecosystem: Helmet, pino-http). Validation via
Zod schemas and a custom `ZodValidationPipe` instead of class-validator, so the same schemas live in
`@amos/shared`. Environment configuration also validated with Zod.

## Consequences

- One validation library across API and web; runtime-validated API responses in the client.
  − Swagger decorators need explicit schemas (consider `zod` → JSON Schema generation in Phase 01).
