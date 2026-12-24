#!/bin/bash
# Builds the prover: crates/wasm/js/zqash_prover.wasm. With the bench argument: a measurement build in target.
set -euo pipefail
cd "$(dirname "$0")/../crates/wasm"
# Paths of this machine must not end up in a file the browser downloads.
APP=$(cd ../.. && pwd -P)
export RUSTFLAGS="-C target-feature=+simd128,+bulk-memory --remap-path-prefix=$APP=zqash --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo --remap-path-prefix=$HOME=home"
T=target/wasm32-unknown-unknown/release/zqash_wasm.wasm
if [ "${1:-}" = bench ]; then
  cargo build --release --target wasm32-unknown-unknown --features bench
  cp $T target/bench.wasm
else
  cargo build --release --target wasm32-unknown-unknown
  cp $T js/zqash_prover.wasm
  if grep -aqE '/home/|/srv/' js/zqash_prover.wasm; then echo 'machine paths are left in the wasm' >&2; exit 1; fi
  sha256sum js/zqash_prover.wasm
fi
