# ADR-0031: Onboarding, setup checklist and customer-owned credentials

- Status: Accepted (Phase 18, 2026-12-16)
- Related: ADR-0021 (autonomy), ADR-0028 (live ad adapters), ADR-0029 (AI readiness, keys bound to
  providers), ADR-0030 (media buying)

## Context

A new customer must be able to go from an empty installation to a company that is ready for live
campaigns in the UI, using only its own accounts, and must never be told that a mock is ready.

## Decisions

1. **Automatic onboarding**: creating a company opens the four-step workspace wizard (profile,
   brand kit, first product, first audience); finishing it opens the setup checklist.
2. **Server-computed checklist** (`GET /companies/:id/setup`, `workspace:manage`): ten steps read
   from live state through the owning modules' services (resources, members and invitations, AI
   readiness, ad connections, spend controls, KPI targets, licence). States: `done`, `todo`,
   `mock`, `attention` (with a machine-readable detail). Six steps are required for live use
   (profile, brand, AI, ads, spend, licence). `readyForLive` is true only when all of them are
   `done`; **mock states never count**, and `done` for AI or ads means a real adapter is
   configured, not that it was verified. One failing check marks its step `attention` instead of
   failing the request. The endpoint never calls an external provider.
3. **Integration setup wizard** (web): AI provider → ad platform → spend limits → KPI targets. Each
   step embeds the existing settings page, so there is one implementation and one permission path
   per setting.
4. **Customer-owned credentials**:
   - AI keys are company secrets (AES-256-GCM, write-only, bound to their provider). The web app
     now has a Credentials card in AI settings to store and delete them.
   - Ad platforms: the developer app (client id/secret, Google developer token) is per
     installation, entered by the platform administrator; ad accounts are connected per company
     with the customer's own OAuth login. In the self-hosted (Windows) model the customer's IT runs
     the installation, so the customer owns every credential. A per-company developer-app override
     for a multi-tenant SaaS is deferred until a SaaS offering exists.
5. **Legal documents are drafts** in `docs/legal/`, marked "for legal review", describing only
   what the software does today.

## Consequences

- The checklist and the docs cannot drift from reality because the checklist is computed.
- Owners and marketing managers see the checklist; other roles do not need it.
- The OAuth callback returns to the Ad platforms page, not to the wizard step; the checklist shows
  the result on the next visit.
