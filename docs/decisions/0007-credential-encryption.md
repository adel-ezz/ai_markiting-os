# ADR-0007: Envelope encryption for stored credentials

- Status: Accepted · Date: 2026-12-14

## Context

The system stores customers' ad-platform OAuth tokens and AI API keys.

## Decision

AES-256-GCM via Node `crypto` with per-secret random nonce; data keys wrapped by a master key held
outside the database (env/OS key store; Windows DPAPI in Phase 14; KMS for SaaS). Ciphertext rows
carry `key_version` for rotation. Secrets are write-only through the API. Implementation Phase 01.

## Consequences

- Database leak alone does not expose credentials; rotation supported.
  − Master key management becomes an operational responsibility (documented in DEPLOYMENT.md).
