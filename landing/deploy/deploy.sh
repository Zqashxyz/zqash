#!/usr/bin/env bash
# Release of the landing page. We build here, only static files go to the server. Old releases stay for a rollback.
#   deploy/deploy.sh <ssh key> <root@server>            new version
#   deploy/deploy.sh <ssh key> <root@server> rollback   return to the previous one
set -euo pipefail
cd "$(dirname "$0")/.."
key=$1 host=$2
run() { ssh -n -i "$key" -o IdentitiesOnly=yes -o BatchMode=yes "$host" "$@"; }
if [ "${3:-}" = rollback ]; then
  run 'set -e; cd /opt/zqash/site; now=$(readlink current); prev=$(ls -d 2* | sort | grep -B1 -x "$now" | head -1); [ "$prev" != "$now" ]; ln -sfn "$prev" next; mv -T next current; echo "was $now, now $prev"'
  exit
fi
node src/build.mjs
grep -qF "$(cat dist/csp.txt)" deploy/site.caddy || { echo "the inline script changed: put $(cat dist/csp.txt) into deploy/site.caddy" >&2; exit 1; }
rel=$(date -u +%Y%m%dT%H%M%SZ)
run "mkdir -p /opt/zqash/site/$rel /opt/zqash/etc"
scp -q -r -i "$key" -o IdentitiesOnly=yes dist/. "$host:/opt/zqash/site/$rel/"
run "set -e; cd /opt/zqash/site; chmod -R a+rX $rel; ln -sfn $rel next; mv -T next current"
scp -q -i "$key" -o IdentitiesOnly=yes deploy/site.caddy "$host:/opt/zqash/etc/site.caddy"
run 'chmod a+r /opt/zqash/etc/site.caddy'
# Caddy sees the new files at once. Settings need a reload only if site.caddy changed: systemctl reload caddy
echo "release $rel"
