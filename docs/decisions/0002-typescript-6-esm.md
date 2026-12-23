# ADR-0002: TypeScript 6.0 (not 7.x), ESM everywhere

- Status: Accepted · Date: 2026-12-14

## Context

TypeScript 7.x is `latest` on npm, but typescript-eslint 8.75 supports TypeScript `>=4.8.4 <6.1.0`
and @nestjs/swagger 12 declares `^5.5.0 || ^6.0.0`. Type-aware linting is a required quality gate.

## Decision

Pin TypeScript 6.0.3. All packages are ESM (`"type": "module"`, `NodeNext` resolution, explicit
`.js` extensions in API imports). The web app uses `Bundler` resolution.

## Consequences

- Supported, compatible toolchain; native Node ESM.
  − Re-evaluate upgrading to TS 7 when typescript-eslint and NestJS tooling declare support.
