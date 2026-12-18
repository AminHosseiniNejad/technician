#!/bin/sh
# Offline update of the on-prem stack from a signed bundle (tools/release/bundle.ts).
#   deploy/update.sh /path/to/technician-0.9.0      (a folder with manifest.json, manifest.sig, images/*.tar)
# 1. Verifies the signature (keys in TECHNICIAN_UPDATE_KEYS in deploy/.env) and every file hash. Nothing is loaded
#    before that passes.  2. Backs up the database (pg_dump into deploy/backups).  3. docker load, switch
#    TECHNICIAN_VERSION, compose up.  4. Waits for /api/health; if it does not answer with the new version within
#    3 minutes it switches back to the previous version (deploy/rollback.sh does the same by hand).
set -eu
cd "$(dirname "$0")/.."
BUNDLE="${1:?usage: deploy/update.sh <bundle folder>}"
ENV=deploy/.env
KEYS="$(sed -n 's/^TECHNICIAN_UPDATE_KEYS=//p' "$ENV" | tail -1)"
[ -n "$KEYS" ] || { echo "TECHNICIAN_UPDATE_KEYS is not set in $ENV" >&2; exit 1; }
COMPOSE="docker compose -f deploy/compose.yaml --env-file $ENV"

NEW="$(docker run --rm -v "$(cd "$BUNDLE" && pwd)":/bundle:ro -v "$(pwd)/tools/release":/tool:ro node:22-alpine \
  sh -c 'npx --yes tsx /tool/bundle.ts verify /bundle "$0"' "$KEYS")" || { echo "Bundle refused: signature or hashes do not match" >&2; exit 1; }
OLD="$(sed -n 's/^TECHNICIAN_VERSION=//p' "$ENV" | tail -1)"
echo "Bundle verified: $OLD -> $NEW"

mkdir -p deploy/backups
$COMPOSE exec -T db pg_dump -U technician -Fc technician > "deploy/backups/before-$NEW-$(date +%Y%m%d-%H%M%S).dump"
for t in "$BUNDLE"/images/*.tar; do docker load -i "$t"; done

echo "$OLD" > deploy/.previous-version
sed -i.bak "s/^TECHNICIAN_VERSION=.*/TECHNICIAN_VERSION=$NEW/" "$ENV"
grep -q '^TECHNICIAN_VERSION=' "$ENV" || echo "TECHNICIAN_VERSION=$NEW" >> "$ENV"
$COMPOSE up -d --no-build app

i=0
while [ $i -lt 36 ]; do
  if $COMPOSE exec -T app wget -qO- http://127.0.0.1:3001/api/health 2>/dev/null | grep -q "\"version\":\"$NEW\""; then
    echo "Technician $NEW is up. Previous version $OLD kept for deploy/rollback.sh"; exit 0
  fi
  i=$((i + 1)); sleep 5
done
echo "Version $NEW did not become healthy: rolling back to $OLD" >&2
deploy/rollback.sh
exit 1
