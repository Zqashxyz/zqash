# Zqash app

Static files only: the app has no server of its own. `index.html` is the app, How it works lives in `landing/`, `admin/` is a separate admin page with its own build.

| Path | What |
|---|---|
| `src/config.ts` | network, relayer, nodes, X address, sign-in, amounts, delay, list of wallets |
| `src/worker/account.worker.ts` | account key, notes, operations, requests to the relayer and the node |
| `src/worker/prover.worker.ts` | one proof, then it is closed together with its memory |
| `src/client.ts`, `src/protocol.ts` | everything the page can ask the worker for |
| `src/lib/wallet.ts`, `src/lib/privy.tsx` | the main wallet: Wallet Standard or Privy, one interface |
| `src/ui/` | screens. Colors, fonts and radii: the top of `src/app.css`. `npx vite build --mode states && node test/states.mjs` shows every screen without a network |

## Where the key lives

- The account key is created and used in a worker. The page hands over and accepts the key file without reading it. The key reaches the page only through the Copy the key and Copy private key buttons.
- Workers have their own CSP: the relayer and the Solana node, nowhere else. The page has another one: a build without Privy has no network addresses at all.
- This protects against an accidental leak into sign-in, events and logs. It does not protect against foreign code on the page itself: that code can ask the worker for the same things the interface asks for.
- Screens do not get into the page address.

## Privy

Now `VITE_LOGIN` is not set and the build has no Privy code. To turn it on:
1. allow Solana wallet sign-in in the Privy settings, turn email off;
2. build with `VITE_LOGIN=privy` and `VITE_PRIVY_APP_ID=<your app id>`;
3. replace the CSP line in `deploy/app.caddy`, the ready one is next to it.

## Commands

```
npm test && npm run build
node test/server.mjs 4173                                       # serve dist with the production CSP
node test/site.mjs <chrome> <user key> 390 <screenshots> [address]   # the full path on devnet, closing tabs
node test/zec.mjs <chrome> <user key> <screenshots> [address]        # the same with ZEC, sign-out from the device
VITE_LOGIN=privy VITE_PRIVY_APP_ID=<id> npm run build && node test/privy.mjs <chrome> <user key> <screenshots>
npx vite build --mode probe && node test/probe.mjs <chrome> <user key>    # workers without an interface
node test/stale.mjs, nosol.mjs, flaky-quote.mjs, reopen.mjs      # separate cases, arguments at the top of the file
node test/rescue.ts <key file> <address>                        # return the money of a failed run
node test/now.mjs ...                                            # Now and a tab closed right after it, on localnet
node test/lighthouse.mjs <chrome> <address>
deploy/deploy.sh <ssh key> <root@server> [rollback]
```

A test user needs about 0.25 SOL on devnet. On mainnet add `VITE_NETWORK=mainnet ZQASH_TEST_RPC=<node> ZQASH_TEST_LIMIT=1 ZQASH_TEST_DEPOSIT=0.12` to `test/site.mjs`: this is real money, and every run needs a new main wallet, because tickets go to one account per wallet for 30 days. `test/with-api.mjs` serves the local build together with a real terms service.
