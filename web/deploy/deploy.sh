#!/usr/bin/env bash
# Release of the app. We build here, only static files go to the server. Old releases stay for a rollback.
#   deploy/deploy.sh <ssh key> <root@server>            new version
#   deploy/deploy.sh <ssh key> <root@server> rollback   return to the previous one
#   ZQASH_ROOT=/opt/zqash-main: the second copy, together with VITE_NETWORK=mainnet
set -euo pipefail
cd "$(dirname "$0")/.."
key=$1 host=$2 R=${ZQASH_ROOT:-/opt/zqash}
run() { ssh -i "$key" -o IdentitiesOnly=yes -o BatchMode=yes "$host" "$@"; }
if [ "${3:-}" = rollback ]; then
  run "cd $R/web || exit 1; "'set -e; now=$(readlink current); prev=$(ls -d 2* | sort | grep -B1 -x "$now" | head -1); [ "$prev" != "$now" ]; ln -sfn "$prev" next; mv -T next current; echo "was $now, now $prev"'
  exit
fi
# Sign-in goes through Privy, for every way to release. VITE_LOGIN=wallet: straight through the wallet, without Privy.
# The app id is public, it comes from the environment, not from the code. The app secret is never needed here.
export VITE_LOGIN=${VITE_LOGIN:-privy}
export VITE_PRIVY_APP_ID=${VITE_PRIVY_APP_ID:-${ZQASH_PRIVY_APP_ID:-}}
if [ "$VITE_LOGIN" = privy ] && [ -z "$VITE_PRIVY_APP_ID" ]; then echo "VITE_PRIVY_APP_ID is not set" >&2; exit 1; fi
# The Drops page is a part of the app, the admin panel decides whether it is shown.
# Never build without perps while people may hold open positions: the button that closes them is a part of the site.
export VITE_DROPS=${VITE_DROPS:-1} VITE_BAGS=${VITE_BAGS:-1} VITE_ORDERS=${VITE_ORDERS:-1} VITE_SUPPLY=${VITE_SUPPLY:-1} VITE_PERPS=${VITE_PERPS:-1}
npm test
npm run build
rel=$(date -u +%Y%m%dT%H%M%SZ)
run "mkdir -p $R/web/$rel $R/etc"
scp -q -r -i "$key" -o IdentitiesOnly=yes dist/. "$host:$R/web/$rel/"
# Open tabs still ask for files of the previous version: they have other names, we put them next to the new ones.
run "set -e; cd $R/web; if [ -e current ]; then for d in assets worker; do cp -n current/\$d/* $rel/\$d/ 2>/dev/null || true; done; fi; chmod -R a+rX $rel; ln -sfn $rel next; mv -T next current"
# While app.zqash.xyz shows mainnet (deploy/zqash.sh ... network), app.caddy of devnet only points to the other copy and its own settings lie in app.caddy.devnet.
# The site of mainnet talks to another node and lies in another folder.
node="https://api.devnet.solana.com"; [ "${VITE_NETWORK:-devnet}" != mainnet ] || node="https://solana-rpc.publicnode.com https://solana.api.pocket.network"
[ "$VITE_PERPS" != 1 ] || node="$node $(cat deploy/perps.csp)"
sed "s|https://api.devnet.solana.com|$node|; s|/opt/zqash/|$R/|g" deploy/app.caddy | ssh -i "$key" -o IdentitiesOnly=yes -o BatchMode=yes "$host" "f=$R/etc/app.caddy; [ ! -f \$f.devnet ] || f=\$f.devnet; cat > \$f; chmod a+r \$f"
# Caddy sees the new files at once. Settings need a reload only if app.caddy changed: systemctl reload caddy
echo "release $rel"
