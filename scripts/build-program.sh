#!/bin/bash
# Builds the program. Without arguments: the devnet build, sets 1 and 2, in program/target/deploy/zqash.so.
#   build-program.sh set3              sets 1, 2 and 3, in program/target/set3/zqash.so
#   build-program.sh mainnet           set 3 only (110+ bits), in program/target/mainnet/zqash.so
#   build-program.sh bench | profile   measurement builds in program/target/bench/
#   build-program.sh swap-harness      the test pool for packages/swap, not for deployment
# The result does not depend on where the repository lies. Cargo mixes the absolute path of a crate outside the
# workspace into symbol names, and this changes the order of functions in the .so. So the program is built from
# a copy in program/target/src, where both of its own crates lie inside the workspace and have relative paths.
# The folder names there are part of the result: other names give the same code in another order.
set -euo pipefail
cd "$(dirname "$0")/../program"
tools=v1.58
out=$PWD/target/deploy flags=()
case "${1:-}" in
  "") ;;
  set3 | mainnet) out=$PWD/target/$1 flags=(-- --features "$1") ;;
  bench | profile) out=$PWD/target/bench/$1 flags=(-- --features "$1") ;;
  swap-harness) cd ../packages/swap/harness ;;
  *) echo "unknown build: $1" >&2; exit 1 ;;
esac
tools_bin() {
  bin=$HOME/.cache/solana/$tools/platform-tools/rust/bin
  [ -d "$bin" ] || cargo-build-sbf --install-only --tools-version "$tools"
  export PATH="$bin:$PATH"
}
if [ "${1:-}" = swap-harness ]; then
  tools_bin
  exec cargo-build-sbf --no-rustup-override --tools-version "$tools"
fi
src=$PWD/target/src core=crates/zqash-core order=crates/zqash-order
rm -rf "$src"
mkdir -p "$src/$core" "$src/$order" "$out"
cp -r Cargo.lock src "$src/"
cp -r ../crates/core/Cargo.toml ../crates/core/src "$src/$core/"
cp -r ../packages/swap/order/Cargo.toml ../packages/swap/order/src "$src/$order/"
sed -e "s#\"\.\./crates/core\"#\"$core\"#" -e "s#\"\.\./packages/swap/order\"#\"$order\"#" Cargo.toml > "$src/Cargo.toml"
export CARGO_TARGET_DIR=$PWD/target
export RUSTFLAGS="--remap-path-prefix=$core/src=src --remap-path-prefix=$order/src=src"
tools_bin
cd "$src"
cargo-build-sbf --no-rustup-override --tools-version "$tools" --sbf-out-dir "$out" "${flags[@]}"
sha256sum "$out/zqash.so"
