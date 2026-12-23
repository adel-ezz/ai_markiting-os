# Cloud Deployment (preparation)

**Nothing is deployed.** This describes how to run AI Marketing OS on your own server or a container
platform; the image build and a production-mode smoke test run in CI (`container` job). Choosing and paying for a
provider is an owner decision.

## Option A: one Linux server with Docker Compose (recommended start)

`deploy/cloud/` holds a complete stack: PostgreSQL 16 (internal network only), provisioning and
migrations (idempotent, re-run on every start), the app (non-root, read-only filesystem, no
capabilities), **Caddy** with automatic free Let's Encrypt HTTPS (the only published ports, 80 and
443), nightly database backups and daily retention (ADR-0037). CI starts it with
`AMOS_DOMAIN=localhost` and checks HTTPS, least privilege, backups and a restart (`compose` job).

1. A Linux server with Docker Engine and the Compose plugin, ports 80 and 443 open, and a DNS
   name (for example `amos.example.com`) pointing at it.
2. Copy the repository (or a release) to the server, then:

```bash
cd deploy/cloud
```

```bash
cp .env.example .env
```

3. Edit `.env`: domain, five database passwords (`openssl rand -base64 24`), the
   master key (`echo "1:$(openssl rand -base64 32)"`), SMTP settings and the license. **Copy the
   master key to offline storage.**
4. Start:

```bash
docker compose up -d --build
```

5. Create the first administrator:

```bash
docker compose run --rm -e AMOS_ADMIN_EMAIL=you@example.com -e AMOS_ADMIN_PASSWORD app node dist/cli/create-admin.js
```

(Compose asks nothing; set `AMOS_ADMIN_PASSWORD` in your shell first so it is not typed on the
command line.)

| Task    | Command (in `deploy/cloud`)                                                                                                                                 |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status  | `docker compose ps` (health of each service)                                                                                                                |
| Logs    | `docker compose logs -f app caddy` (JSON logs; ship them to your log tool if you have one)                                                                  |
| Upgrade | `git pull` (or new release), `docker compose up -d --build`: provisioning and migrations run before the app                                                 |
| Backups | `./backups/amos-<time>.dump`, kept `BACKUP_KEEP_DAYS`; copy them off the server, together with the master key                                               |
| Restore | `docker compose stop app`, `docker compose exec -T db pg_restore -U postgres -d amos --clean --if-exists < backups/<file>.dump`, `docker compose start app` |
| Monitor | `GET https://<domain>/api/v1/health/ready` from any uptime checker                                                                                          |

## Option B: container platform + managed database

## Image

`Dockerfile` (repository root): multi-stage build, runs as the unprivileged `node` user, serves the
web app and API on port 3000 from one origin, health check on `/api/v1/health/ready`, asset files
in the `/data/assets` volume. No secrets, keys or licenses are baked in. FFmpeg is not included
(set `FFMPEG_PATH` to an LGPL build to enable video rendering).

## Required services

| Need              | Typical managed option                          | Notes                                                                           |
| ----------------- | ----------------------------------------------- | ------------------------------------------------------------------------------- |
| PostgreSQL 16     | Any managed PostgreSQL 16                       | Superuser-equivalent admin needed once for `deploy/sql/01-database.sql`         |
| Container runtime | Any platform that runs one container + volume   | One instance is enough to start; the API is stateless apart from assets         |
| Persistent files  | Volume or network file share for `/data/assets` | Back it up with the database                                                    |
| Secrets           | The platform's secret manager                   | `AMOS_ENCRYPTION_KEYS`, database URLs, `SMTP_PASSWORD`, `AMOS_LICENSE`          |
| TLS               | Platform load balancer / ingress                | Forward `/`, `/api/`, `/.well-known/`                                           |
| Email             | Any SMTP relay                                  | Required in production                                                          |
| Scheduled jobs    | Platform cron                                   | `node dist/cli/retention.js` daily, `node dist/database/migrate.js` per release |

## Steps

1. Provision the database with `deploy/sql` (01 as admin, then `migrate.js` with
   `DATABASE_MIGRATION_URL` for `amos_owner`, then 03 as `amos_owner`), exactly as the CI job does.
2. Run the container with `DATABASE_URL` for `amos_api`, `AMOS_ENCRYPTION_KEYS`, `APP_BASE_URL`
   and `CORS_ORIGINS` (https), SMTP settings and the license.
3. Run a release's migrations as a one-off job before switching traffic to it.
4. Back up with `pg_dump -Fc` as `amos_backup` plus a copy of the assets volume; keep the master
   key in the secret manager **and** offline (SECURITY_OPERATIONS.md).

Horizontal scaling: sessions live in PostgreSQL and the job queue claims work with
`FOR UPDATE SKIP LOCKED`, so several API containers can run side by side. Two things to know first:
rate limits are counted per instance (N instances allow N× the configured rate), and every
instance must mount the same assets volume.
