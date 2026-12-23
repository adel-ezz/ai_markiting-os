# Deployment

**Nothing is deployed publicly.** Operator procedures (keys, backups, retention, incidents) are in
[SECURITY_OPERATIONS.md](SECURITY_OPERATIONS.md).

## Local development (Windows, Linux, macOS)

1. Install Node.js 22 LTS (≥ 22.12) and enable pnpm: `corepack enable`.
2. PostgreSQL 16: native installer (Windows) or `docker compose up -d postgres`.
3. Create database/user matching `.env.example` (`amos` / `amos_dev_password`, local only).
4. `pnpm install`, `pnpm build`, then apply migrations: `pnpm --filter @amos/api db:migrate`.
5. Create a platform admin (credentials via environment, not arguments):
   `AMOS_ADMIN_EMAIL=… AMOS_ADMIN_PASSWORD=… pnpm --filter @amos/api admin:create`.
6. `pnpm dev:api` and `pnpm dev:web`.

### Security-relevant configuration

| Variable                                                                                | Purpose                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                          | Required. API connection (production: a non-superuser member of `amos_app`)                                                                                                                                                                   |
| `DATABASE_MIGRATION_URL`                                                                | Schema owner for migrations (needs `CREATEROLE` on first run)                                                                                                                                                                                 |
| `AMOS_LIVE_AD_WRITES`                                                                   | Default `false`. Only the owner may set `true`, after live ad-platform adapters are reviewed and authorised; blocks creating, resuming and budget changes on live ad accounts (pausing always allowed)                                        |
| `AMOS_ENCRYPTION_KEYS`                                                                  | Required in production: `1:<base64 32 bytes>[,2:…]`. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Keep outside the database and back it up — losing it makes stored credentials unrecoverable |
| `ASSET_STORAGE_DIR`, `ASSET_MAX_BYTES`, `ASSET_COMPANY_QUOTA_BYTES`                     | Asset storage root (outside web root; include in backups), per-file limit, per-company quota                                                                                                                                                  |
| `CLAMAV_HOST`, `CLAMAV_PORT`                                                            | Optional ClamAV daemon; without it uploads are marked "Not virus-scanned"                                                                                                                                                                     |
| `AMOS_ENCRYPTION_ACTIVE_KEY_VERSION`                                                    | Version for new secrets (defaults to highest). Rotate by adding a version                                                                                                                                                                     |
| `COOKIE_SECURE`                                                                         | Defaults to true in production; requires HTTPS                                                                                                                                                                                                |
| `ALLOW_SELF_REGISTRATION`                                                               | Default false; rejected in production                                                                                                                                                                                                         |
| `SESSION_TTL_HOURS`, `SESSION_IDLE_MINUTES`                                             | Absolute / idle session expiry                                                                                                                                                                                                                |
| `LOGIN_MAX_FAILURES`, `LOGIN_LOCK_MINUTES`, `AUTH_RATE_LIMIT_MAX`                       | Brute-force protection                                                                                                                                                                                                                        |
| `DATABASE_MAINTENANCE_URL`                                                              | Login in `amos_app` + `amos_maintenance`, used only by `retention:run` and `keys:rotate`                                                                                                                                                      |
| `DB_ROLE_CHECK`                                                                         | Refuse to start on superuser/BYPASSRLS/table-owner logins (on, and mandatory, in production)                                                                                                                                                  |
| `APP_BASE_URL`                                                                          | Public https origin of the web app; used for email links, OAuth issuer and MCP resource URLs                                                                                                                                                  |
| `CORS_ORIGINS`                                                                          | Allowed browser origins; https only in production                                                                                                                                                                                             |
| `EMAIL_PROVIDER`, `EMAIL_FROM`, `EMAIL_MAX_PER_RECIPIENT_HOUR`                          | `mock` (development only) or `smtp` (required in production); per-recipient hourly limit                                                                                                                                                      |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USER`, `SMTP_PASSWORD`                 | SMTP server; `starttls` or `tls` in production                                                                                                                                                                                                |
| `AUTH_REQUIRE_EMAIL_VERIFICATION`, `AUTH_ENFORCE_MFA_PRIVILEGED`                        | Default on in production and cannot be turned off there                                                                                                                                                                                       |
| `WEB_DIST_DIR`                                                                          | Serve the built web app from the API (single-origin installs)                                                                                                                                                                                 |
| `AMOS_LICENSE`, `AMOS_LICENSE_FILE`                                                     | License token or file (LICENSING.md); `AMOS_LICENSE_PUBLIC_KEY` is for development only and rejected in production                                                                                                                            |
| `AI_PROVIDERS`                                                                          | Comma list of real adapters to register (`anthropic,openai,gemini`); empty = mock only                                                                                                                                                        |
| `AI_PROVIDER_TIMEOUT_MS`, `AI_MODELS_OPENAI`, `AI_MODELS_ANTHROPIC`, `AI_MODELS_GEMINI` | Provider timeout; model catalogues `id:inMicrosPer1k:outMicrosPer1k:contextTokens,…` used for budgets                                                                                                                                         |
| `IMAGE_PROVIDERS`, `IMAGE_MODELS_OPENAI`, `IMAGE_MODELS_GEMINI`                         | Real image adapters (`openai,gemini`) and catalogues `id:microsPerImage,…`; empty = mock only                                                                                                                                                 |
| `VIDEO_PROVIDERS`, `VIDEO_MODELS_GEMINI`, `VIDEO_JOB_TIMEOUT_MS`                        | Real video adapter (`gemini` = Veo), catalogue `id:microsPerSecond,…`, render job limit                                                                                                                                                       |

Environment variables are read from the process environment. Windows PowerShell:

```powershell
$env:DATABASE_URL="postgres://amos:amos_dev_password@localhost:5432/amos"; pnpm dev:api
```

## Scheduled tasks

| Task            | Schedule                        | Command                                                           |
| --------------- | ------------------------------- | ----------------------------------------------------------------- |
| Retention purge | daily                           | `pnpm --filter @amos/api retention:run`                           |
| Key rotation    | yearly or on suspected exposure | `pnpm --filter @amos/api keys:rotate` (SECURITY_OPERATIONS.md §3) |

## Reverse proxy

Serve the web app and `/api/` from one https origin, and forward `/.well-known/oauth-*` to the API
(OAuth discovery for MCP clients lives at the origin root, outside `/api`).

## Production build

```bash
pnpm build
```

API: `node apps/api/dist/main.js` with `NODE_ENV=production`. Web: static files in `apps/web/dist`.

## Installation targets

- **Windows (single machine):** [WINDOWS_DEPLOYMENT.md](WINDOWS_DEPLOYMENT.md).
- **Containers / cloud:** [CLOUD_DEPLOYMENT.md](CLOUD_DEPLOYMENT.md) and the root `Dockerfile`.
- **Database provisioning (all targets):** `deploy/sql/01-database.sql` (as admin), `migrate.js`
  (as `amos_owner`), `deploy/sql/03-logins.sql` (as `amos_owner`).
- **Licensing:** [LICENSING.md](LICENSING.md).
- FFmpeg: ship or require an **LGPL** build (no `--enable-gpl`/`--enable-nonfree`), invoked as a
  separate process via `FFMPEG_PATH`; the app only uses `libvpx` (VP8/WebM).

## SaaS (future)

The container image and provisioning are ready (CLOUD_DEPLOYMENT.md). A multi-tenant SaaS offering
additionally needs object storage for assets, a shared rate-limit store, billing and an operated
on-call process; none of these are built.
