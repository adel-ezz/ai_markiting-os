# ADR-0029: Real media adapters, hybrid retrieval, founder expertise and the AI advisor

- Status: Accepted (Phase 16, 2026-12-16)
- Related: ADR-0011 (knowledge), ADR-0016 (video), ADR-0021 (decision engine), ADR-0023 (LLM adapters)

## Context

Phase 16 makes creative production and AI advice usable with real providers while keeping the
mock as the default and never claiming a live call was verified. Constraints: no paid APIs from
this environment, customer-owned keys, provider independence, tenant isolation, no pgvector in the
supported PostgreSQL images.

## Decisions

1. **Media adapters** behind the existing `ImageProvider` / `VideoProvider` interfaces:
   OpenAI Images (official SDK `images.generate`), Google Imagen (`models/{m}:predict`) and Google
   Veo video (`models/{m}:predictLongRunning` → operation polling → download). Enabled per server
   with `IMAGE_PROVIDERS` / `VIDEO_PROVIDERS`; models and prices only from operator-confirmed
   catalogues (`IMAGE_MODELS_*`, `VIDEO_MODELS_GEMINI`). The OpenAI video (Sora) API is not used:
   the SDK marks it as shut down on 2026-09-24.
2. **Customer credential per company** (`creative_settings.credentialSecretId`). The secret is
   decrypted per call, audited as `secret.use`, and **must have been stored for the same provider**
   (`SecretsService.reveal(..., expectedProvider)`), so a key can never be sent to another vendor.
3. **Hybrid retrieval without new infrastructure.** Chunks get a local embedding
   (`local-hash-v1`: feature-hashed words and character trigrams, Arabic letter folding,
   stopwords removed, 256 dims) stored as `real[]`. Search fuses keyword (FTS) and cosine
   rankings with reciprocal-rank fusion. It is deterministic, free and keeps data in-process, but
   it is **not a neural model**: it matches shared word fragments, not meaning. A neural embedding
   provider can be added behind `Embedder` once embeddings are metered against company budgets.
   `POST /knowledge/reindex` re-embeds chunks after a model change.
4. **Founder expertise** is a typed resource (`expertise_note`: situation, signals, action,
   rationale, objectives, platforms, confidence, linked playbook rule). Notes are data the advisor
   retrieves and cites; automation stays in playbook rules (ADR-0021).
5. **AI advisor** (`POST /optimization/advisor`, `ai:use`): one metered `AiService.generate` call
   grounded in objective-aware metrics, open recommendations, active expertise notes and
   knowledge hits, each included only if the caller holds the matching read permission. It returns
   text plus the grounding it used, labels mock providers and synthetic data, and never executes
   anything: acting goes through recommendations and approvals.
6. **Readiness** (`GET /ai/readiness`) reports per capability whether a real call _could_ be made
   (adapter enabled, model priced, credential stored for that provider, licence). Local checks
   only; it never calls a provider.
7. **Creative QC brand palette**: generated PNGs are decoded in-process (bounded size) and the
   share of pixels near a brand-kit colour is a _warning-level_ QC item for the human reviewer.

## Consequences

- Provider swap remains configuration only; all new paths keep budgets, kill switch, audit, brand
  checks and labels.
- Real media and LLM calls are contract-tested only until the owner authorises one sandbox call
  per provider with a customer key (SECURITY.md PP-14).
- Retrieval quality is better than pure keywords for morphology and Arabic spelling variants but
  below neural embeddings; documented as such in the UI and docs.
