# Zqash: core numbers

A circuit with 2 inputs and 2 outputs and the program that verifies it. Proof verification, nullifiers, the tree and the payout fit into one transaction. There has been no external audit.

## Overview

| | Set 1 | Set 2 (devnet) | Set 3 (mainnet build) |
|---|---|---|---|
| Proven bits: Plonky3 / BCHKS25 calculation | 103 / 102.4 | 104 / 103.4 | 114 / 111.7 |
| Exit, CU (devnet) | 1,134,445 and 1,137,994 | 1,248,638 | none, localnet only: up to 1,267,089 |
| Exit and order, maximum (LiteSVM, 32 operations) | 1,157,997 | 1,273,380 | 1,279,838 |
| Proof | 77-82 KB | 85-91 KB | 90-93 KB |
| Transactions per operation | 24 | 26 | 27 |
| Chrome on a desktop, median | 1.0 s | 0.7 s | 1.0 s |
| Chrome, CPU slowed down 6 times | 6.5 s | 3.3 s | 6.3 s |
| WASM memory | 140 MB | 71 MB | 140 MB |

- The transaction limit is 1.4M CU, the heap is the usual 32 KB. A deposit: 210,350 CU, one transaction.
- Transactions per operation: create a buffer, write chunks of 3800 bytes, Transact. Chunks are independent and can be sent at the same time.
- CU varies a little from proof to proof: it depends on shared Merkle paths.
- The CPU slowdown is a DevTools mode. Real phones have NOT been tested.

## Price of an operation

| What | SOL | Returned |
|---|---|---|
| Rent of two nullifiers | 0.000659 | no |
| Network fees, set 1 | about 0.00012 | no |
| **Total for a transfer or an exit** | **about 0.0008** | |
| Buffer rent deposit, set 1 / 2 / 3 | up to 0.211 / 0.233 / 0.242 | yes, in the same Transact |
| Deposit | 0.000005 | no |

Priority fees are not included. The relayer needs a rent deposit for every concurrent operation. Rent of the tree is 0.045 SOL, of the pool 0.003.

| Program build | Accepts sets | Bytes | Rent, SOL |
|---|---|---|---|
| no arguments, devnet | 1, 2 | 163,432 | 0.421 |
| `set3` | 1, 2, 3 | 181,344 | 0.467 |
| `mainnet` | 3 only | 145,520 | 0.375 |

## Bits: classical and quantum computer

| Variant | Proven, classical | Quantum (ESTIMATE) | CU, maximum (measured, LiteSVM) | Transactions | Proof | Chrome | Memory |
|---|---|---|---|---|---|---|---|
| Set 1 | 102 | about 51 | 1.158M | 24 | 77-82 KB | 1.0 s | 140 MB |
| Set 2, phone | 103 | about 51 | 1.273M | 26 | 85-91 KB | 0.7 s | 71 MB |
| **Set 3**: 110+, 33 queries, blowup 64 | 111 | about 55 | 1.280M | 27 | 90-93 KB | 1.0 s | 140 MB |
| 110+, 39 queries, blowup 32 | 110 | about 55 | 1.384M, 1% margin | 29 | 96-101 KB | 0.5 s | 71 MB |
| 110+, 48 queries, blowup 16 | 111 | about 55 | 1.527M, does NOT fit | over 32 | 108-113 KB | 0.3 s | 36 MB |
| Quantum margin, 128 | 130 | about 64 | 3.469M, does NOT fit | over 35 | 118-122 KB | 1.5 s | 176 MB |
| Quantum margin, 160 | 160 | about 80 | 3.979M, does NOT fit | over 42 | 143-150 KB | 1.5 s | 176 MB |

What is measured and what is estimated:
- **Measured:** CU, size, time, memory. CU of the variants that do not fit was taken with the limit turned off. Variants 128 and 160 also need a heap above 32 KB, the measurement gave them 256 KB.
- **Calculated:** proven bits, the lower of the two: the formulas of Plonky3 0.8.0 and our formula by BCHKS25. The proximity gap conjecture is not used. Hash strength is not included here, see below.
- **Estimated:** bits against a quantum computer. We take half of the proven bits: a search over Fiat-Shamir is sped up at most quadratically. This is a guide, not a proof.
- Variants that do not fit into 1.4M need a session of several verifying transactions. It is NOT written, so their transaction count is a lower bound.

Keep in mind:
- What is at stake is a forged proof, that is, theft from the pool. It does not reveal old operations.
- Hash collisions: Poseidon2 124 bits, SHA-256 128 bits against classical search, in theory about 83 and 85 against a quantum one. So raising the proof above 160 bits makes little sense without changing the hash.
- The set number is part of the transaction data. A new set is a program upgrade, the notes and the tree do not change.

### Which set is used where

1. Devnet: set 2 for everyone. No fewer bits than set 1, half the memory and time, 9-10% more CU. The set number is visible on chain: two sets would split users into "phone" and "desktop". The client and the relayer use set 2, the program accepts 1 and 2.
2. Mainnet build: set 3 only. The CU margin is 8.6%.

## Set 3: the full path

The program was built with the `mainnet` feature and run with the real relayer, indexer, filler and background operations. This was localnet, neither devnet nor mainnet.

| Operation | CU, localnet | CU, LiteSVM | Margin to 1.4M |
|---|---|---|---|
| Deposit, return from a wallet | up to 210,500 | 210,350 | 85% |
| Internal transfer | 1,239,656 | 1,255,044 | 10.4% |
| Wallet issue, SOL withdrawal | up to 1,267,088 | 1,273,287 | 9.1% |
| ZEC withdrawal | 1,267,089 | 1,268,916 | 9.4% |
| Issue from ZEC, opening an order | up to 1,266,920 | 1,279,838 | 8.6% |
| Filling an order to a wallet | 19,124 | 5,407 | 98% |
| Refund of an expired order | 211,507 | 211,371 | 85% |

- LiteSVM shows the maximum of all runs, the margin is counted from the larger number. The most expensive case is an order whose two nullifier addresses were funded beforehand by a stranger.
- The `mainnet` build rejects sets 1 and 2 with code 112, the note stays intact and is spent with set 3. The build without arguments rejects set 3, `set3` accepts all three (`crates/harness/tests/sets.rs`).
- The relayer takes only the set from `pool.json`. With the mainnet cluster and a set other than 3 the settings do not load (`services/test/sets.test.ts`).

## Devnet

Program `DbzKu3e4ZiZzpGFxwfVj7MZV7ST2JR4hCLCtdyWUBeAo`, SHA-256 `f06994e4aceed1a490513fdf4beee3dc8fddd544e0239db2b189a2f0bb69c38a`. How to compare it with your own build: see the main README. The table below comes from a test pool, `4RMUJ1kdYWGH49H14u839fCHpPNGTyH6pk9tuUXsJZWe`.

| Step | Result | CU | Transaction |
|---|---|---|---|
| Deposit of 0.2 SOL | passed | 210,350 | [4k16Kem5…](https://explorer.solana.com/tx/4k16Kem5edA5q6dzBGWB41bsmASzdfPZsF2Lm6akUW1MeoqPMoMcTCTi5GWK7A5VZLZz2DwzuJkKswJ8zLEUox5V?cluster=devnet) |
| Internal transfer, amount and asset hidden | passed | 1,137,694 | [jWQHPseb…](https://explorer.solana.com/tx/jWQHPseb9RBT1xATsWnMaF484hz3v5rtEr1GGDgdMoo6t1WHdKELV2cqhyqWC4r767cecQ9vdaPTX5NxaQv7U9E?cluster=devnet) |
| Wrong recipient | rejected, code 3 | 20,713 | [dU3XEqAF…](https://explorer.solana.com/tx/dU3XEqAFy2jbiuQcm4pvdyj9bmceLFuiyebTqJaDPxASJdD5zaFazmo6Au5jdHVitY3pUikv7AiARS9kxY5bQCT?cluster=devnet) |
| Forged proof, 1 bit | rejected, code 6 | 541,427 | [3DA8vieW…](https://explorer.solana.com/tx/3DA8vieW6FTD3QSZ5aCrxfyXnW6hjCQoZMttbuezRRDZ3pXDHtjLVZXTDPbScy19U61gZLL4tKaqL7F3CL4Yi4zw?cluster=devnet) |
| Exit of 0.1 SOL to the empty address `9foLvu6gVTto4bgPxGZ3iCNaYa7cFFL2qjCH9z5HL19D` | passed | 1,134,445 | [MWsadqin…](https://explorer.solana.com/tx/MWsadqinntzao5vRaqZmhtXwYmuXksDeZG8JqZsPwqE5mbGLjAkG6ZwP9VPPqjM6MLDBsjM43d6ttrGwr9NZ6bK?cluster=devnet) |
| Replay of the same spend | rejected, code 102 | 960 | [2e1KS27E…](https://explorer.solana.com/tx/2e1KS27Ev39nnarCNENxkzkK7c2xN6hg9TBghv73ekA18trRecZmWcHs36C8b3DvVWjgAfTvGo16ngrGWCAaoUR?cluster=devnet) |
| New proof for a spent note | rejected, code 102 | 960 | [3GTV9zdA…](https://explorer.solana.com/tx/3GTV9zdAUWTpPYpmmtbnZa8adQhiuPLFHnsT5djURxvYtKSdXqd8vsCAsNV7fHMnpWsZHQbYH8SP3pCwVUEd1Wbe?cluster=devnet) |
| Withdrawal of the rest, set 2 | passed | 1,248,638 | [4DXoZ33h…](https://explorer.solana.com/tx/4DXoZ33hCVava6U1A2moGAhSbZgkA9nPzYbGGcY96jm5D773NtEhfHYf3MbjSiDNZRm2tJpqQSZY6yKgZxkdQ32H?cluster=devnet) |

The proofs in this table were made by the native prover.

## Attacks we test

The circuit (`crates/prover/tests/soundness.rs`):
- a cheater builds a proof with a violated constraint, for each of the 244 constraints. Our verifier and stock Plonky3 rejected 244 of 244;
- 66,560 trace cells corrupted one by one, none is free;
- 79,996 proof bytes corrupted by one bit each, all rejected;
- printing money: output larger than input, an amount limb above 16 bits, negative change, a swapped asset, a dummy input with an amount, a foreign leaf index, withdrawing 1 more;
- 24 honest and 24 corrupted proofs: our verifier and Plonky3 gave the same answers.

The program (`crates/harness/tests/program.rs`, LiteSVM with mainnet features):
- foreign recipient, amount, fee, relayer, network, program, pool, root, nullifier, output, ciphertext, set;
- a flipped bit in 11 sections, an expired root, a replay, one note on both inputs;
- swapped accounts, a foreign buffer, repeated initialization, a foreign admin;
- pause and a zero cap: withdrawals and order refunds work;
- a nullifier address funded by a stranger does not block the spend; 700 deposits in a row give the right tree; a full tree.

In the program most swaps of public fields are caught by the grinding check (code 3). The tests with a cheating prover show that the constraints hold them too.

The JS wrapper (`crates/wasm/js/prover.test.mjs`): notes and the tree are built by SPEC.md with separate JS code.

## Not done

- An external audit.
- Real phones.
- Set 3 on devnet. It was tested in LiteSVM and on localnet.
- A session of several transactions for the variants with a quantum margin.
- A byte-for-byte reproducible build of the WASM prover. The program build is reproducible.
- The upgrade key of the devnet program is a single ordinary key.

## Repeat

```
scripts/build-program.sh && scripts/build-program.sh set3 && scripts/build-program.sh mainnet && scripts/build-program.sh bench
cargo test --release -p zqash-prover
(cd crates/harness && cargo test --release)
(cd crates/harness && cargo run --release --features bench-sets --bin bench_full -- 8)
scripts/build-wasm.sh && node --test crates/wasm/js/prover.test.mjs
scripts/build-wasm.sh bench && node scripts/browser-bench.mjs <chrome> crates/wasm/target/bench.wasm 7 [6]
crates/harness/target/release/flow <rpc> <program> <key folder> <pool number> devnet
(cd services && scripts/localnet.sh .run/keys mainnet 3)                       # node and pool with set 3, a separate window
(cd services && node scripts/e2e.ts localnet .run/keys --refund --background && node scripts/cu.ts)
```

Raw data: `docs/data/`.
