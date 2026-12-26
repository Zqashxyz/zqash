#!/usr/bin/env bash
# Release of tiers and the admin panel. Does not touch the relayer, the indexer and the site. Does not overwrite keys and settings.
#   tiers/deploy/deploy.sh <ssh key> <root@server>            new version
#   tiers/deploy/deploy.sh <ssh key> <root@server> rollback   return to the previous one
#   ZQASH_ROOT=/opt/zqash-main: the second copy on the same server
set -euo pipefail
cd "$(dirname "$0")/../.."
key=$1 host=$2 R=${ZQASH_ROOT:-/opt/zqash}
run() { ssh -i "$key" -o BatchMode=yes "$host" "$@"; }
if [ "${3:-}" = rollback ]; then
  run "cd $R/panel || exit 1; "'set -e; now=$(readlink current); prev=$(ls -d 2* | sort | grep -B1 -x "$now" | head -1); [ "$prev" != "$now" ]; ln -sfn "$prev" next; mv -T next current; echo "was $now, now $prev"'
else
  npm test
  npx tsc -p .
  node tiers/deploy/build.mjs
  rel=$(date -u +%Y%m%dT%H%M%SZ)
  run "set -e; mkdir -p $R/panel/$rel; cd $R; install -d -o 1000 -g 1000 -m 700 data/tiers data/admin data/drops data/drops-panel keys/drops keys/tiers keys/admin keys/tickets; install -d -o 1000 -g 1000 -m 755 data/settings data/status data/countries"
  scp -qr -i "$key" dist-panel/* "$host:$R/panel/$rel/"
  scp -q -i "$key" tiers/deploy/compose.yml "$host:$R/panel/compose.yml"
  run "[ -f $R/etc/panel.env ]" || scp -q -i "$key" tiers/deploy/panel.env.example "$host:$R/etc/panel.env"
  # Ports are in panel.env: the second copy has other ones.
  sed "s/8730/${ZQASH_TIERS_PORT:-8730}/; s/8731/${ZQASH_ADMIN_PORT:-8731}/; s/8732/${ZQASH_DROPS_PORT:-8732}/; s/8733/${ZQASH_PERPS_PORT:-8733}/" tiers/deploy/panel.caddy | ssh -i "$key" -o BatchMode=yes "$host" "f=$R/etc/panel.caddy; [ ! -f \$f.devnet ] || f=\$f.devnet; cat > \$f"
  run "set -e; chmod 600 $R/etc/panel.env; chmod 644 $R/etc/panel.caddy; cd $R/panel; chmod -R a+rX $rel; docker run --rm --user 1000:1000 -v $R/panel/$rel:/p:ro -v $R/keys/tickets:/tickets node:24-slim node /p/ticket-key.mjs /tickets/ticket.json; ln -sfn $rel next; mv -T next current"
  echo "release $rel"
fi
# The drops service stays stopped until somebody starts it. A running one takes the new version too.
run "cd $R/panel && { [ ! -f current/drops.mjs ] || ! docker compose --profile drops ps -q drops | grep -q . || docker compose --profile drops up -d --force-recreate drops; } 2>/dev/null"
run "cd $R/panel && { [ ! -f current/perps.mjs ] || ! docker compose --profile perps ps -q perps | grep -q . || docker compose --profile perps up -d --force-recreate perps; } 2>/dev/null"
run "cd $R/panel && docker compose up -d --force-recreate --quiet-pull 2>/dev/null; sleep 8; docker compose ps --format '{{.Service}} {{.State}}'; docker compose logs --tail 5 --no-log-prefix"
