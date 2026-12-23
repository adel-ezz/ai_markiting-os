#!/bin/sh
# Nightly PostgreSQL backup as the read-only amos_backup login (deploy/cloud/compose.yaml).
# Writes /backups/amos-<UTC timestamp>.dump (pg_dump custom format) and keeps $KEEP days.
# A failed dump leaves no partial file and is reported on stderr (visible in `docker compose logs`).
set -u
while true; do
  f="/backups/amos-$(date -u +%Y%m%dT%H%M%SZ).dump"
  if pg_dump -h db -U amos_backup -d amos -Fc -f "$f.part"; then
    mv "$f.part" "$f"
    echo "backup written: $f"
  else
    rm -f -- "$f.part"
    echo "backup FAILED at $(date -u)" >&2
  fi
  find /backups -maxdepth 1 -name 'amos-*.dump' -mtime +"${KEEP:-14}" -delete
  sleep 86400
done
