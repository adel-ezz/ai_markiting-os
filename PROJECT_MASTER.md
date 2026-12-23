# PROJECT_MASTER — AI Marketing OS

Single entry point for understanding the project. Everything needed to resume work without prior
conversations is linked from here.

## Vision

A professional, secure, modular, commercially distributable operating system that manages the
complete marketing lifecycle for multiple companies and industries: onboarding and company memory,
brand intelligence, assets, research, strategy, content, images, video, creative QA, paid media on
Meta/Instagram/TikTok/Snapchat, campaign management and optimization, analytics, CRM/sales and lead
quality, continuous learning, controlled autonomous execution, and reporting.

Performance is judged **per campaign objective** (awareness, reach, traffic, engagement, video
views, leads, sales, app installs, retargeting) — never by CPL alone. See docs/PRD.md §5.

## Business constraints

- Built entirely in cloud development containers; no dependency on the owner's local machine.
- No paid services, subscriptions, hosting, or paid APIs during development.
- Free/open-source dependencies with commercially compatible licenses only (enforced in CI).
- First deployment target: a single Windows machine (local install). Future: multi-tenant SaaS.
- Customer brings their own AI/ad-platform credentials via officially supported APIs. Consumer AI
  subscriptions are **not** assumed to provide API access.
- Provider-independent AI layer. Mock adapters and synthetic data where credentials are missing —
  always labelled as mocks.

## Document map

| Topic                        | Document                                               |
| ---------------------------- | ------------------------------------------------------ |
| Current state / next step    | [PROJECT_STATUS.md](PROJECT_STATUS.md)                 |
| Phases & acceptance criteria | [ROADMAP.md](ROADMAP.md)                               |
| Working rules (humans + AI)  | [AGENTS.md](AGENTS.md)                                 |
| Product requirements         | [docs/PRD.md](docs/PRD.md)                             |
| Software requirements        | [docs/SRS.md](docs/SRS.md)                             |
| Architecture & modules       | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)           |
| Database                     | [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md)     |
| API conventions              | [docs/API_SPECIFICATION.md](docs/API_SPECIFICATION.md) |
| External integrations        | [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md)           |
| AI orchestration & safety    | [docs/AI_ORCHESTRATION.md](docs/AI_ORCHESTRATION.md)   |
| Testing                      | [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md)   |
| Deployment                   | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)               |
| Troubleshooting              | [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)     |
| Security policy              | [SECURITY.md](SECURITY.md)                             |
| Decisions (ADRs)             | [docs/decisions/](docs/decisions/README.md)            |
| Release history              | [CHANGELOG.md](CHANGELOG.md)                           |
