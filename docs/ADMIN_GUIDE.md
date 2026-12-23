# Administrator Guide

For whoever installs and runs AI Marketing OS (Media Point): IT staff, platform administrators and
company owners. Day-to-day use is in [USER_GUIDE.md](USER_GUIDE.md).

## 1. Install

| Target                               | Guide                                                                                                                                   |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Windows 10/11, one computer (guided) | Double-click `Install AI Marketing OS.cmd`: [WINDOWS_DEPLOYMENT.md § Quick start](WINDOWS_DEPLOYMENT.md#quick-start-guided-recommended) |
| Windows 10/11 or Server              | [WINDOWS_DEPLOYMENT.md](WINDOWS_DEPLOYMENT.md)                                                                                          |
| Linux server with HTTPS              | `deploy/cloud` Compose stack: [CLOUD_DEPLOYMENT.md § Option A](CLOUD_DEPLOYMENT.md)                                                     |
| Container platform                   | [DEPLOYMENT.md](DEPLOYMENT.md), [CLOUD_DEPLOYMENT.md § Option B](CLOUD_DEPLOYMENT.md)                                                   |
| Local evaluation                     | [DEPLOYMENT.md § Local development](DEPLOYMENT.md#local-development-windows-linux-macos)                                                |

Before production: a licence file ([LICENSING.md](LICENSING.md)), an SMTP server
(`EMAIL_PROVIDER=smtp`), HTTPS in front of the app with `APP_BASE_URL` set to the public HTTPS URL
(or the single-computer local mode, `http://localhost`, ADR-0037), and
an **offline copy of the master key** (losing it makes stored credentials unrecoverable).

## 2. First run

1. Create the first platform administrator (`admin:create`, see the install guide).
2. Sign in, create the first company. Onboarding opens automatically; then follow the
   **Setup checklist**.
3. Decide whether people may register themselves (`ALLOW_SELF_REGISTRATION`, default `false`).
   Normally, owners invite colleagues under **Members**.

## 3. Customer-owned credentials

Every external account belongs to the customer; the software never ships shared keys.

| What                                                                  | Where it is entered                                                                        | Who                                |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------- |
| AI provider API keys                                                  | Company → **AI settings → Credentials**, then selected in AI settings / Creative providers | Owner or marketing manager         |
| Ad platform developer apps (client id/secret, Google developer token) | **Admin → Ad platform developer apps** (one per installation)                              | Platform administrator             |
| Ad accounts                                                           | Company → **Ad platforms → Connect** (OAuth with the customer's own login)                 | Company owner or marketing manager |
| SMTP, licence                                                         | Installation settings (`amos.env`, DPAPI-protected secrets on Windows)                     | IT                                 |

Keys and tokens are encrypted (AES-256-GCM) and write-only: the interface only shows whether one
is stored. In a self-hosted installation, the customer's IT registers its own developer apps, so
the customer owns every credential end to end. Details: [ADR-0031](decisions/0031-onboarding-setup-and-customer-credentials.md).

## 4. Turning on real integrations

Follow [INTEGRATIONS.md](INTEGRATIONS.md): "AI activation" and "Ad platforms → Activation". In
short:

1. Enable the adapters on the server (`AI_PROVIDERS`, `IMAGE_PROVIDERS`, `VIDEO_PROVIDERS`) with
   model price lists you have checked.
2. Store each company's own API key and select it; **AI settings → AI readiness** must show
   _Ready_.
3. Register developer apps with each ad platform (Meta needs App Review and Business
   Verification), enter them, connect one test account, sync, and compare figures with the
   platform's own interface.
4. Only then set `AMOS_LIVE_AD_WRITES=true`, with spend limits configured. Until then, only pausing
   reaches the platforms.

## 5. Daily operations

| Task              | Where                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Backups / restore | [WINDOWS_DEPLOYMENT.md § Operations](WINDOWS_DEPLOYMENT.md#operations), [SECURITY_OPERATIONS.md](SECURITY_OPERATIONS.md) |
| Data retention    | Company → **Governance**; daily `retention:run` job                                                                      |
| Audit log         | Company → **Governance** (company), platform audit for admins                                                            |
| Key rotation      | [SECURITY_OPERATIONS.md § Key rotation](SECURITY_OPERATIONS.md)                                                          |
| Upgrades          | `upgrade.ps1` (Windows) or the steps in DEPLOYMENT.md                                                                    |
| Health            | `GET /api/v1/health/ready`                                                                                               |
| Emergency stop    | Company → **Spend controls**                                                                                             |

## 6. Security checklist before go-live

- [ ] HTTPS with HSTS; `COOKIE_SECURE` on (default in production).
- [ ] Master key exported offline; backup copied off the machine; restore tested.
- [ ] Owners use two-factor authentication.
- [ ] Spend limits set and a separate approver required for budgets above your comfort level.
- [ ] External penetration test done ([SECURITY.md](../SECURITY.md) pre-production items).
- [ ] Legal documents reviewed by a lawyer ([legal/README.md](legal/README.md)).

## 7. Troubleshooting

[TROUBLESHOOTING.md](TROUBLESHOOTING.md) covers start-up errors, database roles, OAuth callbacks,
email delivery and browser tests.
