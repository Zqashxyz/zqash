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

> **Status: mainnet, with a limit.** The program runs on Solana mainnet. There has been no external audit and no independent security review, so the pool holds at most 50 SOL and 4 ZEC. The team holds the upgrade key. Use only what you can afford to lose.

## How it works

1. **Add funds.** Your wallet deposits SOL or ZEC into a shared pool. The pool stores a sealed note, not a balance next to your name.
2. **Get a fresh wallet.** Your browser proves that you own a note and that the amounts add up. The pool pays a new address. The proof does not say which deposit the money came from.
3. **Trade anywhere.** The fresh wallet is a normal Solana wallet. Import its key into the terminal you already use.
4. **Send it back.** What is left returns to your hidden balance. A coin you haven't sold can go with it.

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
- **Hidden bags.** A coin bought on a fresh wallet can be hidden unsold and taken out later to another fresh wallet. Only plain coins are accepted: no mint or freeze authority, no transfer fee, no hook.
- **Dark orders.** Set a target for a hidden coin and close the tab. The program refuses a sale below the target. The target is not visible on the chain until its part is sold.
- **Dark Supply.** $ZQASH can be hidden from the main wallet and still counts for a tier and for drops. The browser proves that at least the amount of the tier is hidden and unspent, not the exact amount. Our service checks this proof, it does not go to Solana and the program on mainnet is the same as before.
- **Dark perps.** Long or short from a fresh wallet on ZEC, SOL, BTC, ETH, NVDA and SPCX. Closing sends the money back to the hidden balance. The exchange is GUM Perps, a separate service that we do not run: it holds the margin while you trade, and it is closed in some countries. The program on mainnet is the same as before.
- **ZEC and SOL.** A ZEC balance can pay out as a wallet that holds SOL. If the swap does not meet your minimum in time, the ZEC returns to the hidden balance.

### What is quantum-safe and what is not

The proof, the notes, the tree and the note encryption rely on hashes and symmetric ciphers. Solana signatures do not: your main wallet, every fresh wallet, the relayer and the upgrade key use ordinary Solana keys. The bridge behind ZEC on Solana is outside of this too.

Mainnet uses parameter set 3: 111 proven bits against a classical computer, without unproven conjectures. The mainnet build accepts no other set. The devnet copy uses set 2 with 103 bits. Against a quantum computer we estimate about half of these numbers. The method and all measurements are in [docs/core-report.md](docs/core-report.md).

### What stays visible

Deposits and payouts are public: address, amount and time. Taking out the exact amount you put in, or doing it right away, can still point to you. Hiding a coin and taking it out are public too: the coin, the amount and the wallet. So are the coin, the amount and the deadline of an order. A perp shows the fresh wallet, its transfers to and from GUM, its orders and its position. The full list is on the How it works page, [zqash.xyz/how-it-works](https://zqash.xyz/how-it-works).

## Program

| | Mainnet |
|---|---|
| Program | [`5NcQqGVxjTvPaWMMMEwwzovzcFmbZ7tphPsKFadbbEQ5`](https://solscan.io/account/5NcQqGVxjTvPaWMMMEwwzovzcFmbZ7tphPsKFadbbEQ5) |
| Pool | `ABiuh9LmK1moy4DUwfbuhSFGdtP9vJaQKfKW5MXKjmT6` |
| ZEC | `A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS` |
| Pool limit | 50 SOL and 4 ZEC, until an external audit |
| SHA-256 of the build | `e108ee89d68574e844b078321a3fbd691b5da78a670f3015642989d7073a334c` |

| | Devnet, for tests |
|---|---|
| Program | [`DbzKu3e4ZiZzpGFxwfVj7MZV7ST2JR4hCLCtdyWUBeAo`](https://explorer.solana.com/address/DbzKu3e4ZiZzpGFxwfVj7MZV7ST2JR4hCLCtdyWUBeAo?cluster=devnet) |
| Pool | `H49SguiM58QN5SYmsREWsDEWKz6JujrkEzhedZcJD4EE` |
| SHA-256 of the build | `f06994e4aceed1a490513fdf4beee3dc8fddd544e0239db2b189a2f0bb69c38a` |

### Build it and compare the hash

You need Linux x86_64, Rust 1.95 or newer and Node 24. On Ubuntu also `sudo apt install build-essential pkg-config libssl-dev`. The build downloads the Solana platform tools v1.58 by itself.

```bash
cargo install cargo-build-sbf --version 4.6.0 --locked

git clone https://github.com/Zqashxyz/zqash && cd zqash
scripts/build-program.sh mainnet          # prints the SHA-256 of program/target/mainnet/zqash.so
node scripts/verify-program.mjs mainnet   # downloads the program from mainnet and compares
```

The last line must be `MATCH`. The same check with the Solana CLI:

```bash
solana program dump -u mainnet 5NcQqGVxjTvPaWMMMEwwzovzcFmbZ7tphPsKFadbbEQ5 onchain.so
sha256sum onchain.so program/target/mainnet/zqash.so
```

The result does not depend on the folder you build in. Compiler and tool versions do matter, so keep the ones above. For the devnet copy run both commands without `mainnet`.

### First run on mainnet

Our own small test, 25 December 2026. These are our checks, not an audit.

| Step | Result | Transaction |
|---|---|---|
| Deposit of 0.1 SOL | passed | [`dT5Xdk6Y…`](https://solscan.io/tx/dT5Xdk6Yzogfq3kRZNZgriNWQLtrXqrW5pfW45m6u5rzfXxeyfQVtYTgY3PNBMXk9rRy3KMXJV3Wg4cKaXhY5Ev) |
| Fresh wallet with 0.06 SOL | passed | [`4pQ1vyFD…`](https://solscan.io/tx/4pQ1vyFDzYjznNjbAZxf2kWDnNjbw6ky7utsghtS4XBkBM2QdJU785P4MAd3seYNt9xL7oDM9SszZcqKhjY6J7Us) |
| Trade on it, SOL to USDC | passed | [`ai5hcFU5…`](https://solscan.io/tx/ai5hcFU5bFt2HMuNdXwekwxUNbcZoQJ1bGec8cdSUpkFwUmJhFj8AGFbPWkDfM3Dwj9qYaF4wAiRVJEWCJWRpqM) |
| Sent back to the pool | passed | [`4vthHDUU…`](https://solscan.io/tx/4vthHDUUTb557T1Kr2LKm8ZiZFtFWRovF3NLNFVeBNAGx6bSxrEKVvSLXmugx3uTaaXPCXViucroEiixbCSE7SVL) |
| Fresh wallet with SOL from a ZEC balance | passed | [`2uMsQ9U5…`](https://solscan.io/tx/2uMsQ9U5TX9W92x51PWrbqAJC1JtA6gk6shCcu59ZrGGwywYNb3Z9QvwoLXHH9JzRbSDS317fvFB4gpfGdNmj6Fq) |
| Forged proof | rejected, code 3 | [`3AfNwBJ8…`](https://solscan.io/tx/3AfNwBJ8wtxZ6PCggjRvB8Y6WU8SKQgo3GXcPyNkX6WdKgENwj9nV9qMXzs8jp7AiWiGF9xdYqDks4RR3w6n3eJs) |
| Payout to another address | rejected, code 3 | [`32sUhaWS…`](https://solscan.io/tx/32sUhaWSPy8MYM2h9u31L1rZzbGxyvLWeGZ3hNTT6cJBx5Yuwb7yBmVc5XKvxooaMxf9i35RrjUpgZpzm2Bi5ZHs) |
| Second spend of one note | rejected, code 102 | [`5t2Jw7k8…`](https://solscan.io/tx/5t2Jw7k86z6V4Px4D9Q6b8osfPcdLjAAWyMBCkvkGj1ZvdvTX6CqitAsyYwELJJqfc3dm1EXm6qLfrDNjNBWDoiV) |

The program was upgraded the same day for hidden bags and dark orders. The hash above is the one after the upgrade. Our own checks after it, with small amounts:

| Step | Result | Transaction |
|---|---|---|
| Upgrade of the program | the hash matches the build | [`3YoUqCBn…`](https://solscan.io/tx/3YoUqCBnXUTW4vEoZNPAhCZW3jLDtS5ZhzhaetG8urSH1161kiEzF25BLZfayEvKptyx8wiCPFbQmouYD6QwZnCv) |
| A coin hidden from a fresh wallet | passed | [`5mE7Htwx…`](https://solscan.io/tx/5mE7Htwxj3qgFMbLDft1UdQ2Nu7Fn4XqpND5rTvnEYbwwAnZCdiApZW674oXLyYknyi1kHChW9Q6YFN71cETtv1N) |
| Dark order, target 0.02 SOL | placed | [`64dhVtkJ…`](https://solscan.io/tx/64dhVtkJAtDnbukiUouWgQTuYSXLuvevpPRRqcTbhh4JZ8hHJQAQjXhK7MJVvv9iLyPeVFZL1HNBwtYghKNWMbWP) |
| The same order | sold for 0.028 SOL | [`XRiVwYUA…`](https://solscan.io/tx/XRiVwYUAzBJ5MHwF5oM2mPe6tiiFj4vwsUFwdh2sGPzuzTXxdUU91ouXsZiHf8fuBgxfYaSSwJAfA1hPR7JAh6J) |
| Another order, cancelled | the coins returned | [`5dmzvEhJ…`](https://solscan.io/tx/5dmzvEhJrhZinBPyGottLrtxbdvghQKUPAiqnMS65N122iH3yJn5tBKYuoqS5SWnKd6DWmjyumiPvQD3rfd9JwSb) |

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
