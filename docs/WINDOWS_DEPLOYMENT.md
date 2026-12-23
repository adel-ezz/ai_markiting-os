# Windows Deployment

Single-machine installation for Windows 10/11 and Windows Server 2019+. Scripts live in
`deploy/windows/` (PowerShell 5.1 or 7) and are exercised on a real Windows runner by the
`Windows install` GitHub workflow (install, backup, restore, key rotation, upgrade with integrity
check, uninstall).

## Quick start (guided, recommended)

1. Install **Node.js 22 LTS** (nodejs.org, Windows Installer) and **PostgreSQL 16** (EDB installer
   from postgresql.org; remember the password you give the `postgres` user).
2. Extract the release ZIP, then double-click **`Install AI Marketing OS.cmd`** and accept the
   administrator prompt. (Same as `powershell -ExecutionPolicy Bypass -File .\deploy\windows\setup.ps1`.)
3. Answer the questions. The wizard:
   - checks the computer first (`preflight.ps1`: Windows version, PowerShell, administrator rights,
     Node.js, PostgreSQL and its service, free port, disk space, existing installation, release
     files) and stops with a plain-language fix for anything missing;
   - asks **local** (only this computer, `http://localhost:8080`, nothing exposed to the network;
     ADR-0037) or **server** (colleagues use an `https://` address behind a reverse proxy);
   - asks for email (SMTP) settings: Gmail or Outlook work with an app password;
   - installs (database, least-privilege logins, migrations, DPAPI secrets, scheduled tasks,
     nightly backups), creates the first administrator and offers to copy the master key to a USB
     drive;
   - opens the browser. On first sign-in you set up two-factor authentication.

Everything the wizard asks can be passed as parameters; `-NonInteractive` asks nothing (this is
how the Windows CI workflow runs it). `preflight.ps1` can be run on its own at any time; it changes
nothing.

**Tested where:** the Windows CI workflow runs preflight, the wizard (local mode), backup,
restore, key rotation, upgrade and uninstall on GitHub's `windows-latest` runner, which is
**Windows Server**. It has **not** been run on a physical Windows 10/11 desktop; that is an owner
acceptance step.

## Prerequisites

- Node.js 22 LTS (copied into the installation, so later Node changes do not affect it).
- PostgreSQL 16 (EDB installer), running locally or on the LAN. Its superuser password is needed
  only for installation and restores; it is never stored.
- An SMTP server (any provider; Gmail/Outlook with an app password are fine).
- Server mode only: an HTTPS reverse proxy (IIS with ARR, Caddy or nginx for Windows). Local
  mode needs none.
- A license file from the vendor (without it production runs read-only, see LICENSING.md).

## Manual install (advanced)

1. Build the release **on Windows** (native modules are platform-specific):
   `pnpm install --frozen-lockfile && pnpm build && node scripts/release/package.mjs`.
2. Copy `release\amos-<version>-win32-x64` to the server and, in an elevated PowerShell:

```powershell
.\deploy\windows\install.ps1 -PublicUrl https://amos.example.com -SmtpHost smtp.example.com `
  -SmtpUser amos -SmtpPassword (Read-Host -AsSecureString) -LicenseFile C:\Temp\license.txt
```

For a single-computer install replace `-PublicUrl …` with `-LocalOnly`. 3. Create the first platform administrator: `.\deploy\windows\amos-cli.ps1 -Command admin:create`. 4. **Export the master key now** to offline storage:
`.\deploy\windows\export-master-key.ps1 -Destination E:\amos-master.key`. 5. Server mode: point the reverse proxy at `http://127.0.0.1:8080` (default) for `/`, `/api/` and
`/.well-known/`, with TLS and HSTS.

## What the installer sets up

| Item                  | Location / identity                                                                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Program files         | `C:\Program Files\AMOS\releases\<version>`, `current.txt`, `runtime\node.exe`                                                                            |
| Settings              | `C:\ProgramData\AMOS\config\amos.env` (no secrets)                                                                                                       |
| Secrets               | `config\secrets.dpapi`: master key, database and SMTP passwords, encrypted with DPAPI (machine scope); ACL: SYSTEM, Administrators, LOCAL SERVICE (read) |
| Assets, logs, backups | `C:\ProgramData\AMOS\assets`, `logs`, `backups`                                                                                                          |
| Database logins       | `amos_owner` (migrations), `amos_api` (API, RLS applies), `amos_maint` (retention, key rotation), `amos_backup` (read-only backups)                      |
| Scheduled tasks       | `\AMOS\API` (at startup, restarts on failure), `\AMOS\Backup` (02:15), `\AMOS\Retention` (03:15), all as `NT AUTHORITY\LOCAL SERVICE`                    |

## Operations

| Task                     | Command (elevated, from `C:\Program Files\AMOS\releases\<current>\deploy\windows`)                          |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Backup now               | `.\backup.ps1 -Label manual`                                                                                |
| Restore                  | `.\restore.ps1 -BackupDir C:\ProgramData\AMOS\backups\<folder>`                                             |
| Restore on a new machine | `install.ps1 ... -NoStart`, then `restore.ps1 -BackupDir <copied folder> -MasterKeyFile E:\amos-master.key` |
| Upgrade                  | From the **new** extracted release: `.\deploy\windows\upgrade.ps1`                                          |
| Rotate the master key    | `.\rotate-key.ps1 -Retire`, then export it again                                                            |
| Uninstall                | `.\uninstall.ps1` (keeps data) or `-RemoveData`                                                             |

Backups contain the database dump and the asset files but **not** the master key; copy the backup
folders off the machine (e.g. a nightly robocopy to a NAS). The upgrade script verifies every file
against `MANIFEST.sha256`, takes a pre-upgrade backup, migrates in one transaction (a failure
leaves the database unchanged) and switches back to the previous release if the new one is not
healthy.

## Limitations

- Local mode is for one person on one computer. Other computers cannot reach it (the API listens
  on 127.0.0.1 only); for a team, use server mode or the cloud stack.

- The API runs as a scheduled task rather than a Windows service; this avoids a third-party
  service wrapper. Task Scheduler restarts it on failure.
- The scripts are not code-signed; organisations that enforce `AllSigned` must sign them.
- Restores need the PostgreSQL superuser, because loading data into tables with row-level
  security requires it.
