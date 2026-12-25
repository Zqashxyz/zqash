#!/usr/bin/env bash
# Everything the server needs. Run it from a machine that has this repository.
#   deploy/zqash.sh <ssh key> <root@server> <command>
#
#   server              clean Ubuntu 24.04: Docker, Caddy, firewall, user, folders, settings, Caddyfile
#   all                 release services, admin panel, app, landing page and backups (one after another, tests run before each)
#   services | panel | web | landing | backup      release one of them
#   rollback <services|panel|web|landing>          return to the previous release
#   copy <folder>       make a backup now, check it and download it
#   restore <archive>   put a backup on a NEW server. Refuses if keys are already there
#   network <mainnet|devnet>   which copy https://app.zqash.xyz shows. Both keep running
#   status              what is running and whether it answers
set -euo pipefail
cd "$(dirname "$0")/.."
key=${1:?see the top of the file} host=${2:?see the top of the file} cmd=${3:?see the top of the file} arg=${4:-}
[ -f "$key" ] || { echo "no ssh key: $key"; exit 1; }
key=$(realpath "$key")
O=(-i "$key" -o IdentitiesOnly=yes -o BatchMode=yes)
# -n: otherwise ssh inside a loop eats the list the loop reads.
run() { ssh -n "${O[@]}" "$host" "$@"; }
put() { scp -q "${O[@]}" "$@"; }

case $cmd in
server)
  # Clean server only: on a working one this command would overwrite a Caddyfile with other sites.
  run '! grep -qs zqash /etc/caddy/Caddyfile && [ -z "$(find /opt/zqash/keys -type f 2>/dev/null | head -1)" ]' || { echo "the server is already set up: the server command is for a clean one only"; exit 1; }
  put deploy/server.sh "$host:/root/zqash-server.sh"
  run "bash /root/zqash-server.sh"
  # Settings that do not exist yet. Existing ones are not touched.
  while read -r from to mode; do
    run "[ -e /opt/zqash/$to ]" || { put "$from" "$host:/opt/zqash/$to"; run "chmod $mode /opt/zqash/$to"; echo "created /opt/zqash/$to"; }
  done <<'LIST'
services/deploy/pool.devnet.json etc/pool.json 644
services/deploy/services.env.example etc/services.env 600
services/tiers/deploy/panel.env.example etc/panel.env 600
services/deploy/relay.caddy etc/relay.caddy 644
services/tiers/deploy/panel.caddy etc/panel.caddy 644
web/deploy/app.caddy etc/app.caddy 644
landing/deploy/site.caddy etc/site.caddy 644
LIST
  put deploy/Caddyfile "$host:/etc/caddy/Caddyfile.zqash"
  run "set -e; caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile.zqash; [ ! -f /etc/caddy/Caddyfile ] || cp -p /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-zqash; mv /etc/caddy/Caddyfile.zqash /etc/caddy/Caddyfile; systemctl reload-or-restart caddy"
  echo "Next: fill in /opt/zqash/etc/*.env, restore a backup (restore) or start with new keys, then all"
  ;;
services) services/deploy/deploy.sh "$key" "$host" ;;
panel) services/tiers/deploy/deploy.sh "$key" "$host" ;;
web) web/deploy/deploy.sh "$key" "$host" ;;
landing) landing/deploy/deploy.sh "$key" "$host" ;;
backup)
  run "install -d -m 700 /opt/zqash/backups; install -d -m 755 /opt/zqash/backup"
  put deploy/backup/backup.mjs deploy/backup/compose.yml "$host:/opt/zqash/backup/"
  run "chmod 644 /opt/zqash/backup/*; cd /opt/zqash/backup && docker compose up -d --quiet-pull 2>/dev/null; sleep 5; docker compose logs --tail 2 --no-log-prefix"
  ;;
all)
  # The ticket key is created together with the admin panel and the relayer does not start without it: the panel goes ahead.
  "$0" "$key" "$host" panel
  pub=$(run "cd /opt/zqash/panel && docker compose exec -T tiers node -e 'fetch(\"http://127.0.0.1:8730/v1/config\").then(r=>r.json()).then(j=>console.log(j.ticketKey))'" | tail -1)
  grep -q "$pub" web/src/config.ts || { echo "The ticket key on the server is new: $pub. Put it into web/src/config.ts (ticketKey) and repeat"; exit 1; }
  for c in services web landing backup; do "$0" "$key" "$host" "$c"; done
  "$0" "$key" "$host" status
  ;;
rollback)
  case $arg in services) f=services/deploy/deploy.sh ;; panel) f=services/tiers/deploy/deploy.sh ;; web) f=web/deploy/deploy.sh ;; landing) f=landing/deploy/deploy.sh ;; *) echo "rollback services|panel|web|landing"; exit 1 ;; esac
  "$f" "$key" "$host" rollback
  ;;
copy)
  [ -d "$arg" ] || { echo "a folder outside the repository is required: the archive contains project keys"; exit 1; }
  if git -C "$arg" rev-parse 2>/dev/null >&2 && ! git -C "$arg" check-ignore -q "$arg/x.tar.gz"; then echo "$arg would get into git: keys do not belong there"; exit 1; fi
  file=$(run "cd /opt/zqash/backup && docker compose exec -T backup node --disable-warning=ExperimentalWarning /backup/backup.mjs once" | sed -n 's/.*"file":"\([^"]*\)".*/\1/p')
  [ -n "$file" ] || { echo "backup failed"; exit 1; }
  (umask 077; put "$host:/opt/zqash$file" "$arg/")
  chmod 600 "$arg/$(basename "$file")"
  node --disable-warning=ExperimentalWarning deploy/backup/backup.mjs verify "$arg/$(basename "$file")"
  echo "$arg/$(basename "$file")"
  ;;
restore)
  [ -f "$arg" ] || { echo "no archive: $arg"; exit 1; }
  node --disable-warning=ExperimentalWarning deploy/backup/backup.mjs verify "$arg"
  # ZQASH_ROOT is changed only for a trial: unpack next to it and compare.
  root=${ZQASH_ROOT:-/opt/zqash}
  run "[ -z \"\$(find $root/keys -type f 2>/dev/null | head -1)\" ]" || { echo "the server already has keys: a backup is not put on top of them"; exit 1; }
  run "install -d -m 755 $root; install -d -m 700 $root/backups"
  put "$arg" "$host:$root/backups/restore.tar.gz"
  # Owners and permissions as after a release: keys and data belong to the service user, settings to root.
  # All folders in the archive are closed, even the root one: without chmod 755 Caddy cannot read the site and the pool data.
  run "set -e; cd $root; tar -xzf backups/restore.tar.gz --no-same-owner --exclude=./MANIFEST.json; chmod 755 . etc data; chown -R 1000:1000 keys/* data/*; chmod 700 keys/* data/tiers data/admin data/background data/relay; chmod 711 keys; chmod 755 data/settings; chown -R root:root etc; chmod 600 etc/*.env*; chmod 644 etc/*.caddy etc/pool.json"
  echo "the backup is in place. Next: $0 <key> <server> all"
  ;;
network)
  # Mainnet: the two files that Caddy reads point to /opt/zqash-main. The devnet ones wait next to them as *.devnet.
  case $arg in
  mainnet) run 'set -e; cd /opt/zqash/etc; for f in app panel; do [ -s /opt/zqash-main/etc/$f.caddy ]; done; [ -e /opt/zqash-main/web/current/index.html ]
for f in app panel; do [ -f $f.caddy.devnet ] || cp -p $f.caddy $f.caddy.devnet; echo "import /opt/zqash-main/etc/$f.caddy" > $f.caddy; done' ;;
  devnet) run 'set -e; cd /opt/zqash/etc; for f in app panel; do [ -f $f.caddy.devnet ]; done; for f in app panel; do cp -p $f.caddy.devnet $f.caddy; rm $f.caddy.devnet; done' ;;
  *) echo "network mainnet|devnet"; exit 1 ;;
  esac
  # Caddy checks the new settings itself and keeps the old ones if they are wrong.
  run 'systemctl reload caddy && echo "caddy reloaded"'
  ;;
status)
  run 'for d in /opt/zqash /opt/zqash/panel /opt/zqash/backup; do (cd $d && docker compose ps --format "{{.Service}} {{.State}}"); done; for d in services panel web site; do echo "release $d: $(readlink /opt/zqash/$d/current)"; done; ls /opt/zqash/backups | tail -1; df -h / | tail -1'
  # We ask the server itself, not the domain: on a new server DNS may still point to the old one. The domain comes from its settings.
  run 'site=$(sed -n "s/^ZQASH_SITE=//p" /opt/zqash/etc/panel.env); relay=$(sed -n "s|^ZQASH_RELAY_URL=https://||p" /opt/zqash/etc/panel.env)
for u in ${site#app.}/ ${site#app.}/how-it-works $site/ $site/api/v1/config $site/admin/ $relay/health $relay/feed/index.json; do
  h=${u%%/*}; set -- $(curl -sk -o /dev/null -w "%{http_code} %{ssl_verify_result}" --max-time 15 --resolve "$h:443:127.0.0.1" "https://$u")
  [ "$2" = 0 ] && c="" || c=" (certificate is not public)"; echo "$1 https://$u$c"
done'
  ;;
*) sed -n 2,15p "$0"; exit 1 ;;
esac
