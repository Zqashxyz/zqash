#!/usr/bin/env bash
# Release of the landing page. We build here, only static files go to the server. Old releases stay for a rollback.
#   deploy/deploy.sh <ssh key> <root@server>            new version
#   deploy/deploy.sh <ssh key> <root@server> rollback   return to the previous one
# After launch the token address lies on the server, so every later release keeps it.
set -euo pipefail
cd "$(dirname "$0")/.."
key=$1 host=$2 H=${ZQASH_HOME:-/opt/zqash}
run() { ssh -n -i "$key" -o IdentitiesOnly=yes -o BatchMode=yes "$host" "$@"; }
if [ "${3:-}" = rollback ]; then
  run "cd $H/site || exit 1; "'set -e; now=$(readlink current); prev=$(ls -d 2* | sort | grep -B1 -x "$now" | head -1); [ "$prev" != "$now" ]; ln -sfn "$prev" next; mv -T next current; echo "was $now, now $prev"'
  exit
fi
token=$(run "cat $H/etc/launch/token.json 2>/dev/null || true")
if [ -n "$token" ]; then
  export ZQASH_CA=$(node src/field.mjs ca <<<"$token") ZQASH_PLANS=$(node src/field.mjs plans <<<"$token")
  echo "token $ZQASH_CA"
fi
export ZQASH_SUPPLY=${ZQASH_SUPPLY:-1} ZQASH_PERPS=${ZQASH_PERPS:-1}
node src/build.mjs
grep -qF "$(cat dist/csp.txt)" deploy/site.caddy || { echo "the inline script changed: put $(cat dist/csp.txt) into deploy/site.caddy" >&2; exit 1; }
rel=$(date -u +%Y%m%dT%H%M%SZ)
run "mkdir -p $H/site/$rel $H/etc"
scp -q -r -i "$key" -o IdentitiesOnly=yes dist/. "$host:$H/site/$rel/"
run "set -e; cd $H/site; chmod -R a+rX $rel; ln -sfn $rel next; mv -T next current"
scp -q -i "$key" -o IdentitiesOnly=yes deploy/site.caddy "$host:$H/etc/site.caddy"
run "chmod a+r $H/etc/site.caddy"
# Caddy sees the new files at once. Settings need a reload only if site.caddy changed: systemctl reload caddy
echo "release $rel"
