#!/usr/bin/env bash
# Release to a server. We build here and ship the result. Old releases stay for a rollback.
#   deploy/deploy.sh <ssh key> <root@server>            new version
#   deploy/deploy.sh <ssh key> <root@server> rollback   return to the previous one
# The script does not touch settings (/opt/zqash/etc) and keys (/opt/zqash/keys).
#   ZQASH_ROOT=/opt/zqash-main: the second copy on the same server
set -euo pipefail
cd "$(dirname "$0")/.."
key=$1 host=$2 R=${ZQASH_ROOT:-/opt/zqash}
run() { ssh -i "$key" -o BatchMode=yes "$host" "$@"; }
if [ "${3:-}" = rollback ]; then
  run "cd $R/services || exit 1; "'set -e; now=$(readlink current); prev=$(ls -d 2* | sort | grep -B1 -x "$now" | head -1); [ "$prev" != "$now" ]; ln -sfn "$prev" next; mv -T next current; echo "was $now, now $prev"'
else
  npm test
  npm run build
  rel=$(date -u +%Y%m%dT%H%M%SZ)
  run "mkdir -p $R/services/$rel"
  scp -q -i "$key" dist/* "$host:$R/services/$rel/"
  scp -q -i "$key" deploy/compose.yml "$host:$R/compose.yml"
  run "cd $R/services && chmod -R a+rX $rel && ln -sfn $rel next && mv -T next current"
  echo "release $rel"
fi
run "cd $R && docker compose up -d --force-recreate --quiet-pull 2>/dev/null && sleep 8 && docker compose ps --format '{{.Service}} {{.State}}'"
