#!/bin/sh
# Switch back to the version that ran before the last deploy/update.sh (its image is still loaded).
# Database migrations only add tables and columns, so the previous version runs on the newer schema; if a release
# note says otherwise, restore the dump in deploy/backups (pg_restore) before starting the old version.
set -eu
cd "$(dirname "$0")/.."
ENV=deploy/.env
PREV="$(cat deploy/.previous-version 2>/dev/null || true)"
[ -n "$PREV" ] || { echo "No previous version recorded (deploy/.previous-version)" >&2; exit 1; }
CUR="$(sed -n 's/^TECHNICIAN_VERSION=//p' "$ENV" | tail -1)"
sed -i.bak "s/^TECHNICIAN_VERSION=.*/TECHNICIAN_VERSION=$PREV/" "$ENV"
echo "$CUR" > deploy/.previous-version
docker compose -f deploy/compose.yaml --env-file "$ENV" up -d --no-build app
echo "Rolled back: $CUR -> $PREV"
