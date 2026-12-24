#!/usr/bin/env bash
# Release of the app. We build here, only static files go to the server. Old releases stay for a rollback.
#   deploy/deploy.sh <ssh key> <root@server>            new version
#   deploy/deploy.sh <ssh key> <root@server> rollback   return to the previous one
set -euo pipefail
cd "$(dirname "$0")/.."
key=$1 host=$2
run() { ssh -i "$key" -o IdentitiesOnly=yes -o BatchMode=yes "$host" "$@"; }
if [ "${3:-}" = rollback ]; then
  run 'set -e; cd /opt/zqash/web; now=$(readlink current); prev=$(ls -d 2* | sort | grep -B1 -x "$now" | head -1); [ "$prev" != "$now" ]; ln -sfn "$prev" next; mv -T next current; echo "was $now, now $prev"'
  exit
fi
# Sign-in through Privy (VITE_LOGIN=privy) needs the app id. It comes from the environment, not from the code.
export VITE_PRIVY_APP_ID=${VITE_PRIVY_APP_ID:-${ZQASH_PRIVY_APP_ID:-}}
if [ "${VITE_LOGIN:-}" = privy ] && [ -z "$VITE_PRIVY_APP_ID" ]; then echo "VITE_PRIVY_APP_ID is not set" >&2; exit 1; fi
npm test
npm run build
rel=$(date -u +%Y%m%dT%H%M%SZ)
run "mkdir -p /opt/zqash/web/$rel /opt/zqash/etc"
scp -q -r -i "$key" -o IdentitiesOnly=yes dist/. "$host:/opt/zqash/web/$rel/"
# Open tabs still ask for files of the previous version: they have other names, we put them next to the new ones.
run "set -e; cd /opt/zqash/web; if [ -e current ]; then for d in assets worker; do cp -n current/\$d/* $rel/\$d/ 2>/dev/null || true; done; fi; chmod -R a+rX $rel; ln -sfn $rel next; mv -T next current"
scp -q -i "$key" -o IdentitiesOnly=yes deploy/app.caddy "$host:/opt/zqash/etc/app.caddy"
run 'chmod a+r /opt/zqash/etc/app.caddy'
# Caddy sees the new files at once. Settings need a reload only if app.caddy changed: systemctl reload caddy
echo "release $rel"
