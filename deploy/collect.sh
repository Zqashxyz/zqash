#!/usr/bin/env bash
# Brings our own money home from the pool and from the service wallets. Money of users is never touched.
#   deploy/collect.sh <ssh key> <root@server> <rpc> <pool.json> <relay url> <key folder> <net> <destination> [--go] [--stop-service]
# Without --go: only the plan, nothing is stopped and nothing is sent.
# While the pool holds money of others, the relayer and the filler keep working and keep their SOL.
# --stop-service: stops them and takes their SOL anyway. The program stays open: users can still withdraw through another relayer.
set -euo pipefail
cd "$(dirname "$0")/../services"
key=$1 host=$2 rpc=$3 pool=$4 relay=$5 keys=$6 net=$7 to=$8; shift 8
R=${ZQASH_ROOT:-/opt/zqash-main} go="" stop=""
for x in "$@"; do case $x in --go) go=--go ;; --stop-service) stop=--stop-service ;; *) echo "unknown: $x"; exit 1 ;; esac; done
run() { ssh -n -i "$key" -o IdentitiesOnly=yes -o BatchMode=yes "$host" "$@"; }
[ -z "$go" ] || run "cd $R && docker compose stop background"
node scripts/collect.ts notes "$rpc" "$pool" "$relay" "$keys" "$net" "$to" $go
[ -z "$go" ] || [ -z "$stop" ] || run "cd $R && docker compose stop relayer filler"
node scripts/collect.ts wallets "$rpc" "$pool" "$relay" "$keys" "$net" "$to" $go $stop
