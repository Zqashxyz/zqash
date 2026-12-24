<p align="center">
  <img src="docs/brand/banner.png" alt="Zqash" width="100%">
</p>

<p align="center">
  <img src="docs/brand/icon.svg" alt="" width="72">
</p>

<h1 align="center">Zqash</h1>

<p align="center"><b>Quantum Zcash for Solana. Trade anywhere.</b></p>

<p align="center">
  <a href="https://zqash.xyz">Website</a> ·
  <a href="https://x.com/Zqashxyz">X</a> ·
  <a href="SPEC.md">Spec</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="docs/core-report.md">Numbers</a>
</p>

Zqash is a private account for people who trade on Solana. Your money sits in a hidden balance. When you want to trade, you get a fresh wallet with SOL and use it in any terminal. When you are done, you send it back.

> **Status: devnet.** The program runs on Solana devnet with test money. There has been no external audit. The team holds the upgrade key.

## How it works

1. **Add funds.** Your wallet deposits SOL or ZEC into a shared pool. The pool stores a sealed note, not a balance next to your name.
2. **Get a fresh wallet.** Your browser proves that you own a note and that the amounts add up. The pool pays a new address. The proof does not say which deposit the money came from.
3. **Trade anywhere.** The fresh wallet is a normal Solana wallet. Import its key into the terminal you already use.
4. **Send it back.** What is left returns to your hidden balance.

```mermaid
flowchart LR
  W[Main wallet] -- deposit --> P[(Pool of hidden notes)]
  B[Your browser<br/>key, notes, proof] -- proof --> R[Relayer]
  R -- transaction --> S[Zqash program<br/>checks the proof]
  S --- P
  P -- payout --> F[Fresh wallet]
  F -- trades --> T[Any terminal]
  F -- send it back --> P
```

What makes it work:

- **Hidden notes, Zcash style.** Any amount, with change. Spending a note publishes a one-time marker (a nullifier), never the note itself.
- **Proofs from hashes only.** A STARK over Poseidon2 and SHA-256. No elliptic curves in the proof and no trusted setup. The Solana program checks the whole proof itself, in the same transaction that moves the money.
- **The key stays in the browser.** One key file restores the balance, the history and every fresh wallet.
- **The relayer cannot change anything.** Address, amount and fee are bound by the proof.
- **ZEC and SOL.** A ZEC balance can pay out as a wallet that holds SOL. If the swap does not meet your minimum in time, the ZEC returns to the hidden balance.

### What is quantum-safe and what is not

The proof, the notes, the tree and the note encryption rely on hashes and symmetric ciphers. Solana signatures do not: your main wallet, every fresh wallet, the relayer and the upgrade key use ordinary Solana keys. The bridge behind ZEC on Solana is outside of this too.

Devnet uses parameter set 2: 103 proven bits against a classical computer, without unproven conjectures. Set 3 has 111 bits and is the only one the mainnet build accepts. Against a quantum computer we estimate about half of these numbers. The method and all measurements are in [docs/core-report.md](docs/core-report.md).

### What stays visible

Deposits and payouts are public: address, amount and time. Taking out the exact amount you put in, or doing it right away, can still point to you. The full list is on the How it works page, [web/how-it-works.html](web/how-it-works.html).

## Program

| | |
|---|---|
| Network | Solana devnet |
| Program | [`DbzKu3e4ZiZzpGFxwfVj7MZV7ST2JR4hCLCtdyWUBeAo`](https://explorer.solana.com/address/DbzKu3e4ZiZzpGFxwfVj7MZV7ST2JR4hCLCtdyWUBeAo?cluster=devnet) |
| Pool | `H49SguiM58QN5SYmsREWsDEWKz6JujrkEzhedZcJD4EE` |
| SHA-256 of the build | `f06994e4aceed1a490513fdf4beee3dc8fddd544e0239db2b189a2f0bb69c38a` |

### Build it and compare the hash

You need Linux x86_64, Rust 1.95 or newer and Node 24. On Ubuntu also `sudo apt install build-essential pkg-config libssl-dev`. The build downloads the Solana platform tools v1.58 by itself.

```bash
cargo install cargo-build-sbf --version 4.6.0 --locked

git clone https://github.com/Zqashxyz/zqash && cd zqash
scripts/build-program.sh          # prints the SHA-256 of program/target/deploy/zqash.so
node scripts/verify-program.mjs   # downloads the program from devnet and compares
```

The last line must be `MATCH`. The same check with the Solana CLI:

```bash
solana program dump -u devnet DbzKu3e4ZiZzpGFxwfVj7MZV7ST2JR4hCLCtdyWUBeAo onchain.so
sha256sum onchain.so program/target/deploy/zqash.so
```

The result does not depend on the folder you build in. Compiler and tool versions do matter, so keep the ones above.

## Tests

```bash
# circuit and verifier: a cheating prover, every constraint, every byte of the proof
cargo test --release -p zqash-core -p zqash-prover

# the program in LiteSVM: honest paths and attacks
scripts/build-program.sh && scripts/build-program.sh set3 && scripts/build-program.sh mainnet
(cd crates/harness && cargo test --release)

# account, swap, services, app
(cd packages/account/test/prover && cargo build --release)
scripts/build-program.sh swap-harness
for p in packages/account packages/swap services web; do (cd $p && npm ci); done
for p in packages/account packages/swap services web; do (cd $p && npm test); done
node --test crates/wasm/js/prover.test.mjs
```

Runs in a real browser and on devnet are described in [web/README.md](web/README.md) and [services/README.md](services/README.md).

## Layout

| Folder | What is inside |
|---|---|
| [`SPEC.md`](SPEC.md) | protocol: notes, tree, proof, accounts, instructions |
| [`program/`](program) | Solana program |
| [`crates/`](crates) | circuit, verifier, prover, WASM build, test harness |
| [`packages/account`](packages/account) | account in the browser: key, notes, operations, recovery |
| [`packages/swap`](packages/swap) | ZEC to SOL orders |
| [`services/`](services) | relayer, indexer, order filler, background operations, tiers, admin API |
| [`web/`](web) | app, How it works page, admin page |
| [`deploy/`](deploy) | server setup, release, rollback, backup |

## Security

Found a problem? Please report it privately, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE).

Zqash is an independent project, not affiliated with Zcash.
