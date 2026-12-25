#!/usr/bin/env bash
# Puts the program on chain and compares it with the build. Safe to repeat after a break: the same buffer goes on.
#   ZQASH_MAINNET=yes scripts/install-program.sh <rpc> <key folder> <net> <expected sha256> [path to zqash.so]
# Keys: <net>-deployer.json (pays, becomes the upgrade authority), <net>-program.json, <net>-buffer.json (created here).
set -euo pipefail
cd "$(dirname "$0")/.."
rpc=$1 keys=$2 net=$3 want=$4 so=${5:-../program/target/mainnet/zqash.so}
deployer=$keys/$net-deployer.json program=$keys/$net-program.json buffer=$keys/$net-buffer.json
have=$(sha256sum "$so" | cut -d' ' -f1)
[ "$have" = "$want" ] || { echo "the build is $have, expected $want"; exit 1; }
genesis=$(solana genesis-hash -u "$rpc")
if [ "$genesis" = 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d ] && [ "${ZQASH_MAINNET:-}" != yes ]; then echo "this is mainnet: ZQASH_MAINNET=yes is required"; exit 1; fi
id=$(solana address -k "$program")
if solana program show "$id" -u "$rpc" >/dev/null 2>&1; then echo "$id is already installed"
else
  [ -f "$buffer" ] || (umask 077; solana-keygen new -s --no-bip39-passphrase -o "$buffer" >/dev/null)
  echo "before: $(solana balance -u "$rpc" -k "$deployer"), program $(stat -c %s "$so") bytes, rent $(solana rent -u "$rpc" $(($(stat -c %s "$so") + 45)) | head -1)"
  solana program deploy "$so" --program-id "$program" --buffer "$buffer" --upgrade-authority "$deployer" -k "$deployer" -u "$rpc" --use-rpc --max-sign-attempts 20 --with-compute-unit-price "${ZQASH_PRIORITY:-20000}"
  echo "after: $(solana balance -u "$rpc" -k "$deployer")"
fi
solana program show "$id" -u "$rpc"
node ../scripts/verify-program.mjs "$so" "$id" "$rpc"
