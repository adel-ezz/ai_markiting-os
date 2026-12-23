# Accessibility (WCAG 2.2 AA)

Target: **WCAG 2.2 level AA** in English (LTR) and Arabic (RTL). Decision: ADR-0022.

## Automated checks (run in CI)

| Check                        | Where                                         | Scope                                                                                           |
| ---------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| axe-core, WCAG 2.0–2.2 A/AA  | `apps/web/e2e/fullstack/a11y.spec.ts`         | Every workspace page reachable from the navigation, EN and AR, with seeded (mock-labelled) data |
| Role/label-based E2E queries | all Playwright specs                          | Controls are found by accessible name, so unlabeled controls fail tests                         |
| i18n key parity              | `apps/web/src/i18n/i18n.test.ts`              | Every English string has an Arabic translation                                                  |
| Arabic primary journey       | `apps/web/e2e/fullstack/ux.spec.ts`           | Dashboard, notifications and assistant history in RTL                                           |
| Mobile layout                | `apps/web/e2e/fullstack/responsive.mobile.ts` | Pixel 7 viewport, no horizontal overflow                                                        |

## Design rules (enforced in review)

- Semantic HTML first: landmarks (`nav` with labels, `main`), headings in order, real `button`/`a`.
- Every form control has a visible `<label>`; errors are announced (`role="alert"`).
- Status is never conveyed by color alone (badges carry text; charts have a data table and
  per-bar labels).
- CSS logical properties only (`margin-inline-start`), so layouts mirror correctly in RTL.
- Live regions: the chat transcript is `aria-live="polite"`; the unread count includes a
  screen-reader-only "unread" label.
- Focus stays visible (browser default outlines are not removed); no keyboard traps.
- Target size ≥ 24×24 CSS px for interactive controls (WCAG 2.2 2.5.8).

## Manual checklist (before each release)

- [ ] Keyboard-only pass of the primary journeys (sign-in, setup, campaign approval, report).
- [ ] Screen reader pass (NVDA on Windows, VoiceOver on macOS) in English and Arabic.
- [ ] 200% zoom and 320 px reflow (1.4.10) without loss of content.
- [ ] Focus not obscured by sticky elements (2.4.11).
- [ ] No drag-only interactions (2.5.7); no redundant entry in multi-step forms (3.3.7).
- [ ] Accessible authentication: no cognitive tests at sign-in (3.3.8); MFA (PP-01) must allow
      paste and password managers.

## Known gaps

- Manual screen-reader testing has not been performed in this cloud environment.
- Charts are simple SVG bars with a data table; complex visualisations would need review.
