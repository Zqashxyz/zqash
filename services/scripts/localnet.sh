#!/usr/bin/env bash
# A local node with our program and a fresh pool. The node keeps running in this window.
#   scripts/localnet.sh <key folder> [program build: deploy, set3, mainnet] [proof set]
# Default as on devnet: deploy and the set from test-pool.json. 110+ bits: scripts/localnet.sh .run/keys mainnet 3
set -euo pipefail
cd "$(dirname "$0")/.."
keys=$1 so=../program/target/${2:-deploy}/zqash.so run=.run/localnet id=$(solana address -k ../program/target/deploy/zqash-keypair.json)
mkdir -p "$run" "$keys"
[ -f "$keys/localnet-deployer.json" ] || solana-keygen new -s --no-bip39-passphrase -o "$keys/localnet-deployer.json" >/dev/null
rm -f "$run/pool.json"
# Without a large limit the node forgets the earliest blocks in 20 minutes, and the data cannot be rebuilt from scratch.
solana-test-validator --reset --quiet --limit-ledger-size 10000000 --ledger "$run/ledger" --bpf-program "$id" "$so" --mint "$(solana address -k "$keys/localnet-deployer.json")" &
trap 'kill %1' EXIT
until solana -u http://127.0.0.1:8899 block-height >/dev/null 2>&1; do sleep 1; done
sleep 2
ZQASH_PARAMS=${3:-} node scripts/provision.ts http://127.0.0.1:8899 localnet "$id" "$keys/localnet-deployer.json" "$run/pool.json"
echo READY
wait %1
