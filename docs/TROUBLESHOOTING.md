# Troubleshooting

| Symptom                                                    | Cause                                                     | Fix                                                                                                                                                                                                 |
| ---------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Invalid environment configuration: ...` on API start      | An env var fails Zod validation                           | Fix the named variable; compare with `.env.example`                                                                                                                                                 |
| `/health/ready` returns 503 with `database: down`          | PostgreSQL unreachable or wrong credentials               | Check `DATABASE_URL`, that PostgreSQL is running, and firewall                                                                                                                                      |
| `Invalid environment configuration: DATABASE_URL`          | Database required since Phase 01                          | Set `DATABASE_URL`                                                                                                                                                                                  |
| Migration: `permission denied to create role`              | Owner lacks `CREATEROLE`                                  | Run the first migration as a role with `CREATEROLE` (or a superuser)                                                                                                                                |
| Migration: `Role amos_app exists but … cannot use it`      | Role created by another owner in the same cluster         | As superuser: `GRANT amos_app TO <owner>;`                                                                                                                                                          |
| `permission denied to set role "amos_app"`                 | API login user is not a member of `amos_app`              | `GRANT amos_app TO <api_user>;`                                                                                                                                                                     |
| Secrets API returns `SECRET_VAULT_NOT_CONFIGURED`          | `AMOS_ENCRYPTION_KEYS` unset                              | Configure the key ring (see DEPLOYMENT.md)                                                                                                                                                          |
| Every POST returns `CSRF_INVALID`                          | Missing `x-csrf-token`, or `Origin` not in `CORS_ORIGINS` | Send the token from `/auth/session`; add the web origin to `CORS_ORIGINS`                                                                                                                           |
| Login keeps failing after several attempts                 | Account lockout                                           | Wait `LOGIN_LOCK_MINUTES`, or an operator clears `locked_until`                                                                                                                                     |
| API tests see 0 rows in verification queries               | Test admin connection is subject to RLS                   | Use a superuser/BYPASSRLS `TEST_DATABASE_ADMIN_URL`                                                                                                                                                 |
| Typecheck fails with `Cannot find module '@amos/shared'`   | Shared package not built                                  | `pnpm build:shared`                                                                                                                                                                                 |
| NestJS DI errors in tests (`undefined` dependencies)       | Tests not compiled with decorator metadata                | Run via `vitest` in `apps/api` (uses `unplugin-swc`); keep `vitest.config.ts`                                                                                                                       |
| `ERR_PNPM_ENGINE` / engine-strict                          | Node older than 22.12                                     | Install Node 22 LTS                                                                                                                                                                                 |
| Playwright: `Executable doesn't exist`                     | Browsers not installed for pinned version                 | `pnpm --filter @amos/web exec playwright install chromium`, or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to an existing Chromium (cloud containers: `/opt/pw-browsers/chromium-*/chrome-linux64/chrome`) |
| Port 5173/3000/4173 in use                                 | Another process                                           | Stop it or change `API_PORT` / Vite port                                                                                                                                                            |
| CRLF lint/format noise on Windows                          | Git autocrlf                                              | `.gitattributes` enforces LF; run `git add --renormalize .`                                                                                                                                         |
| `pnpm install` warns "Ignored build scripts: @scarf/scarf" | Telemetry script intentionally blocked                    | No action needed                                                                                                                                                                                    |
| `429 RATE_LIMITED` during local testing                    | Global throttle                                           | Raise `RATE_LIMIT_MAX` in `.env` for development                                                                                                                                                    |

## AI and knowledge (Phase 02)

| Symptom                                   | Cause / fix                                                                                                            |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `AI_DISABLED` (423)                       | The company's AI kill switch is off: `PUT /companies/{id}/ai/settings { "enabled": true }` (`ai:settings`).            |
| `AI_BUDGET_EXCEEDED` (429)                | Month-to-date usage plus the request estimate exceeds a limit; check `GET …/ai/usage`, raise limits if intended.       |
| `AI_PROVIDER_UNAVAILABLE` (503)           | Settings name a provider/model that is not registered. Only `mock` / `mock-small` / `mock-large` exist today.          |
| `APPROVAL_NOT_PENDING` (409)              | The approval was already decided or expired (7 days). Ask the AI to request the action again.                          |
| Replies start with `[Mock AI response …]` | Expected: no real provider is connected (see docs/INTEGRATIONS.md).                                                    |
| Knowledge search finds nothing            | Search is lexical (`simple` FTS): use words that appear in the documents; terms shorter than 2 characters are ignored. |
| MCP client gets 401/403                   | `/mcp` needs the session cookie **and** the `x-csrf-token` header, and `ai:use` in that company.                       |

## Workspace and assets (Phase 03)

| Symptom                                     | Cause / fix                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `VERSION_CONFLICT` (409) when saving        | Someone saved the item first. Reload and re-apply your change.                                   |
| Upload returns 415 `UNSUPPORTED_MEDIA_TYPE` | The file content is not an allowed format (SVG/HTML are always blocked). Export as PNG/JPEG/PDF. |
| Upload returns 413                          | File above `ASSET_MAX_BYTES` or company quota `ASSET_COMPANY_QUOTA_BYTES` reached.               |
| Assets show "Not virus-scanned"             | No ClamAV configured. Install ClamAV and set `CLAMAV_HOST`/`CLAMAV_PORT`.                        |
| Upload returns 503                          | `CLAMAV_HOST` is set but the daemon is unreachable.                                              |

## Creative, video and QC (Phases 05–06)

| Symptom                                                  | Cause / fix                                                                                                                             |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Video project status "failed": "FFmpeg is not installed" | Install FFmpeg (LGPL build on Windows) and set `FFMPEG_PATH` if it is not on `PATH`.                                                    |
| "Too many videos are rendering"                          | At most 2 renders run at once per API process. Retry shortly.                                                                           |
| Rendering timed out                                      | Raise `VIDEO_RENDER_TIMEOUT_MS` (default 120 s) or shorten the video.                                                                   |
| Approve returns 409 `QC_NOT_PASSED`                      | Run a QC review for the current version (all checklist items confirmed, no error checks failing). Any edit after QC needs a new review. |
| QC fails "Text length within channel limit"              | Shorten the copy for the channel (e.g. TikTok captions 150, Google headlines 30).                                                       |
| Image generation 422 "banned"                            | The prompt contains a brand-kit banned term.                                                                                            |
| 403 editing a plan, copy set, video or QC review         | Generated/system records are read-only through the generic API; regenerate instead.                                                     |
