# ADR-0013: Asset storage and upload security

- Status: Accepted
- Date: 2026-12-14

## Decision

- **Storage adapter** (`StorageAdapter`) with a local-disk implementation for the Windows-first
  deployment; keys are server-generated `companyId/uuid` (validated, no user input in paths).
  S3-compatible or Azure Blob adapters can be added without touching the service.
- **Content sniffing** against an allow-list (PNG, JPEG, GIF, WebP, PDF, MP4, MOV, WebM, MP3, WAV,
  M4A, WOFF/WOFF2/TTF/OTF). Client file names and Content-Type are ignored. SVG, HTML, scripts,
  archives and executables are rejected (stored-XSS and malware distribution risk).
- **Malware hook** (`MalwareScanner`): ClamAV daemon via INSTREAM when `CLAMAV_HOST` is set;
  otherwise a signature-only fallback that rejects the EICAR test file and marks everything else
  `unscanned` (never `clean`). Infected uploads are rejected and audited.
- **Limits**: per-file size (`ASSET_MAX_BYTES`, enforced in transport and service) and per-company
  quota checked under an advisory lock (no overshoot from parallel uploads).
- **Downloads**: authenticated, RLS-scoped, `nosniff`, `Content-Security-Policy: sandbox`,
  `attachment` by default; inline only for raster images, video and audio.
- File names are sanitised (paths, control/bidi characters, reserved Windows names).

## Consequences

Production deployments should run ClamAV (free, GPL — used as a separate process, not linked) or
another scanner; until then assets show "Not virus-scanned".
