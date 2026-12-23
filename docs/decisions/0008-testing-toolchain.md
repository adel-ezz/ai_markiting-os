# ADR-0008: Vitest + SWC for API tests, Playwright for E2E

- Status: Accepted · Date: 2026-12-14

## Context

Single test runner preferred across packages. Vite's default transform does not emit TypeScript
decorator metadata, which NestJS DI requires.

## Decision

Vitest everywhere; API tests use `unplugin-swc` to emit decorator metadata. Supertest for HTTP
integration tests against the fully configured app (`createApp()` shared with `main.ts`). Playwright
for browser E2E; browser path overridable via `PLAYWRIGHT_CHROMIUM_EXECUTABLE`.

## Consequences

- One runner, fast tests, production bootstrap exercised in tests.
  − SWC is a native dependency (allow-listed in `onlyBuiltDependencies`).
