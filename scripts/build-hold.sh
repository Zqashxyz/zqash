#!/bin/bash
# Builds the proof of holding: crates/hold-wasm/js/zqash_hold.wasm, for the browser and for the service that checks it.
set -euo pipefail
cd "$(dirname "$0")/../crates/hold-wasm"
# Paths of this machine must not end up in a file the browser downloads.
APP=$(cd ../.. && pwd -P)
export RUSTFLAGS="-C target-feature=+simd128,+bulk-memory --remap-path-prefix=$APP=zqash --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo --remap-path-prefix=$HOME=home"
cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/zqash_hold_wasm.wasm js/zqash_hold.wasm
if grep -aqE '/home/|/srv/' js/zqash_hold.wasm; then echo 'machine paths are left in the wasm' >&2; exit 1; fi
sha256sum js/zqash_hold.wasm
