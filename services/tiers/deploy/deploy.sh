#!/usr/bin/env bash
# Release of tiers and the admin panel. Does not touch the relayer, the indexer and the site. Does not overwrite keys and settings.
#   tiers/deploy/deploy.sh <ssh key> <root@server>            new version
#   tiers/deploy/deploy.sh <ssh key> <root@server> rollback   return to the previous one
set -euo pipefail
cd "$(dirname "$0")/../.."
key=$1 host=$2
run() { ssh -i "$key" -o BatchMode=yes "$host" "$@"; }
if [ "${3:-}" = rollback ]; then
  run 'set -e; cd /opt/zqash/panel; now=$(readlink current); prev=$(ls -d 2* | sort | grep -B1 -x "$now" | head -1); [ "$prev" != "$now" ]; ln -sfn "$prev" next; mv -T next current; echo "was $now, now $prev"'
else
  npm test
  npx tsc -p .
  node tiers/deploy/build.mjs
  rel=$(date -u +%Y%m%dT%H%M%SZ)
  run "set -e; mkdir -p /opt/zqash/panel/$rel; cd /opt/zqash; install -d -o 1000 -g 1000 -m 700 data/tiers data/admin keys/tiers keys/admin keys/tickets; install -d -o 1000 -g 1000 -m 755 data/settings data/status"
  scp -qr -i "$key" dist-panel/* "$host:/opt/zqash/panel/$rel/"
  scp -q -i "$key" tiers/deploy/compose.yml "$host:/opt/zqash/panel/compose.yml"
  run '[ -f /opt/zqash/etc/panel.env ]' || scp -q -i "$key" tiers/deploy/panel.env.example "$host:/opt/zqash/etc/panel.env"
  scp -q -i "$key" tiers/deploy/panel.caddy "$host:/opt/zqash/etc/panel.caddy"
  run "set -e; chmod 600 /opt/zqash/etc/panel.env; chmod 644 /opt/zqash/etc/panel.caddy; cd /opt/zqash/panel; chmod -R a+rX $rel; docker run --rm --user 1000:1000 -v /opt/zqash/panel/$rel:/p:ro -v /opt/zqash/keys/tickets:/tickets node:24-slim node /p/ticket-key.mjs /tickets/ticket.json; ln -sfn $rel next; mv -T next current"
  echo "release $rel"
fi
run "cd /opt/zqash/panel && docker compose up -d --force-recreate --quiet-pull 2>/dev/null; sleep 8; docker compose ps --format '{{.Service}} {{.State}}'; docker compose logs --tail 5 --no-log-prefix"
