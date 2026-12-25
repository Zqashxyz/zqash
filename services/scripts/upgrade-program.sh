#!/usr/bin/env bash
# Puts new code into the program that is already on chain. Safe to repeat after a break: the same buffer goes on.
#   ZQASH_MAINNET=yes scripts/upgrade-program.sh <rpc> <program> <authority key> <buffer key, created if missing> <sha256 on chain now> <expected sha256> <new zqash.so>
# The buffer needs its rent on the wallet at once, it comes back when the program is upgraded and also pays for the longer program account.
set -euo pipefail
rpc=$1 id=$2 key=$3 buffer=$4 was=$5 want=$6 so=$7
sha() { sha256sum "$1" | cut -d' ' -f1; }
[ "$(sha "$so")" = "$want" ] || { echo "the build is $(sha "$so"), expected $want"; exit 1; }
if [ "$(solana genesis-hash -u "$rpc")" = 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d ] && [ "${ZQASH_MAINNET:-}" != yes ]; then echo "this is mainnet: ZQASH_MAINNET=yes is required"; exit 1; fi
now=$(mktemp); trap 'rm -f "$now"' EXIT
solana program dump -u "$rpc" "$id" "$now" >/dev/null
# After an upgrade to shorter code the account keeps zeros at the end.
trimmed() { local n; n=$(stat -c %s "$1"); head -c "$n" "$now" | cmp -s - "$1" && [ "$(tail -c +$((n + 1)) "$now" | tr -d '\0' | wc -c)" = 0 ]; }
if trimmed "$so"; then echo "already upgraded: $want"; exit 0; fi
[ "$(sha "$now")" = "$was" ] || { echo "on chain is $(sha "$now"), expected $was: nothing is done"; exit 1; }
[ -f "$buffer" ] || (umask 077; solana-keygen new -s --no-bip39-passphrase -o "$buffer" >/dev/null)
echo "before: $(solana balance -u "$rpc" -k "$key"), buffer $(solana address -k "$buffer")"
solana program deploy "$so" --program-id "$id" --buffer "$buffer" --upgrade-authority "$key" -k "$key" -u "$rpc" --use-rpc --max-sign-attempts 20 --with-compute-unit-price "${ZQASH_PRIORITY:-20000}"
echo "after: $(solana balance -u "$rpc" -k "$key")"
solana program show "$id" -u "$rpc"
solana program dump -u "$rpc" "$id" "$now" >/dev/null
trimmed "$so" || { echo "THE CODE ON CHAIN IS NOT THE BUILD: $(sha "$now")"; exit 1; }
echo "MATCH $want"
