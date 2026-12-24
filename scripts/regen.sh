#!/bin/bash
# Rebuilds crates/core/src/generated.rs after a change of the circuit or the parameter sets.
set -euo pipefail
cd "$(dirname "$0")/.."
F=crates/core/src/generated.rs
T=$(mktemp)
# A new set needs a stub so that codegen compiles.
for n in $(grep -oE 'SEEDS_[A-Z0-9]+' crates/core/src/params.rs | sort -u); do
  grep -q "static $n:" $F || echo "pub static $n: [&[u8]; 3] = [&[], &[], &[]];" >> $F
done
cargo run --release -q -p zqash-prover --features bench-sets --bin codegen > "$T"
cp "$T" $F
rm "$T"
