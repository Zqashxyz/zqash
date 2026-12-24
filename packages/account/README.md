# @zqash/account

The account in the browser: key, notes, fresh wallets, operations. Formats: `SPEC.md`.

| File | What |
|---|---|
| `keys.ts` | account key, key file (with and without a password), derivation of secrets, wallet export |
| `note.ts`, `poseidon2.ts`, `tree.ts`, `statement.ts`, `events.ts` | notes, tree, public values, Transact data, event parsing |
| `ledger.ts` | balance, history and wallets from public pool data |
| `account.ts` | operations that save every step |
| `solana.ts` | Deposit, closing token accounts, the whole sum without a remainder |
| `browser.ts` | IndexedDB, the key protected by WebCrypto, a lock between tabs |
| `ports.ts` | what is needed from outside: pool data, prover, relayer, network, quotes |

```ts
const a = await Account.open({ key, pool, store: new IdbStore(db), ports, lock: tabLock });
await a.confirmBackup(fileText);           // deposit is refused without this
await a.deposit(SOL, 1_000_000_000n, main.address);
await a.tick(main);                        // on a click: may open the wallet window
await a.tick();                            // on open and by timer: completes everything else
```

## Rules
- Call `tick(main)` only on a user click, otherwise the wallet window opens by itself.
- An operation went through only if it is visible in the pool data. The answers of the relayer and the network are not trusted.
- A note number is assigned once and survives all attempts. The account recognizes its operation by it.
- The tree root is compared after every event: incomplete or altered data is rejected.
- Request balances of fresh wallets one by one. A joint request would show the RPC node that they are linked.

## What is left on a wallet
Empty token accounts and wSOL are closed, their rent goes to the account, SOL goes down to zero. Unsold tokens are not touched, they and their rent stay. Dust is burned only with explicit consent (`burn`). Service accounts of terminals and pump.fun are not closed.

## Tests
`npm test`. `live.test.ts` needs `program/target/deploy/zqash.so` and `cargo build --release` in `test/prover`, otherwise it is skipped.
Browser: `node test/browser/run.ts <chrome>`. The vectors in `test/vectors/account.json` must not change after launch.
