# ADR-0015: Creative generation — provider adapters and output safety

- Status: accepted
- Date: 2026-12-14
- Phase: 05

## Context

Phase 05 adds copywriting and image generation. Acceptance requires brand-compliance checks on
outputs and the ability to swap providers without code changes. No paid provider may be used yet.

## Decision

1. **Copy** uses `AiService.generate()` (one call per variant, no tools). Each variant stores its
   brand-compliance result and a length check against a per-channel/per-format limit table
   (`copyLimit`, shared). Mock output keeps its `[Mock AI response]` marker in stored text.
2. **Images** use a provider-neutral `ImageProvider` interface and `ImageProviderRegistry`. The
   active provider/model is per-company configuration (`creative_settings` singleton, write needs
   `ai:settings`), so swapping is configuration only. `MockImageProvider` renders deterministic
   placeholder PNGs (brand palette, 1/8 scale) with a dependency-free encoder.
3. **Output safety:** prompts are brand-checked (banned terms reject the request before any call)
   and PII-redacted; cost (`microsPerImage × count`) is reserved atomically against the monthly AI
   budget and settled/released like LLM calls; provider bytes are untrusted and pass through
   `AssetsService.upload` (sniffing allow-list, malware scan, quota). Non-image output is rejected
   and reported, never stored.
4. **Creatives** (`creative` resource) combine a copy variant, an optional image asset and an
   optional design template. Workflow draft → in_review → approved, where approval requires
   `content:approve`; Phase 06 adds the QC gate in front of approval.

## Consequences

- Adding a real provider = implement `ImageProvider` (customer-owned key from the secret vault) and
  register it; no change to services, UI or data.
- Brand compliance of image _content_ (logo use, colours) needs vision checks and is out of scope;
  the QC checklist in Phase 06 covers human review.
