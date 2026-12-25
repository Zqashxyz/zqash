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
- Workers have their own CSP: the relayer and the Solana node, nowhere else. The page has another one: besides our site it can reach only Privy.
- This protects against an accidental leak into sign-in, events and logs. It does not protect against foreign code on the page itself: that code can ask the worker for the same things the interface asks for.
- Screens do not get into the page address.

## Sign-in

The main wallet connects through Wallet Standard and signs one message for Privy (`src/lib/wallet.ts`, `src/lib/privy.tsx`). `deploy/deploy.sh` builds with `VITE_LOGIN=privy`; the app id comes from `ZQASH_PRIVY_APP_ID` or `VITE_PRIVY_APP_ID`. `VITE_LOGIN=wallet` builds the app without Privy. The app secret is not used anywhere.

The page before the account is `src/ui/start.tsx` and `src/start.css`: one frame (logo, X, footer, the panel with the cat), only its middle changes. It takes from `lib/wallet.ts`:

| | |
|---|---|
| `choices(state, ["Phantom", "Solflare", "Backpack"])` | the buttons: `connect()` when the wallet is in the browser, otherwise `href` and a hint (Install, on a phone Open in app) |
| `connect()` | true: signed in. false: another button was pressed meanwhile. A refusal is an error with a ready text (`errorText`) |
| `moreWallets()` | the common window of Privy: `connected`, `closed`, or `down`: show `choices(state)` without names |
| `state.step` | what is happening: `connect`, `sign`, `check`, `list`. null: nothing |
| `state.switched` | the user chose another account in the wallet and has to connect it |

- Privy is loaded only when somebody signs in or out. An open page, a reload and an account opened with its key send nothing there.
- Privy is blocked, silent or answers with an error: the wallet is connected directly. It is not an error for the user.
- Privy gets the address of the main wallet, its signature, the name of the wallet app and the IP. Its own frame also sends a browser check (Cloudflare) and its CSP reports (Datadog).
- Their SDK also asks WalletConnect for a list of wallets. `vite.config.ts` removes that request, a new version of the SDK that moves it stops the build.

## Commands

```
npm test && npm run build
node test/server.mjs 4173                                       # serve dist with the production CSP
node test/site.mjs <chrome> <user key> 390 <screenshots> [address]   # the full path on devnet, closing tabs
node test/zec.mjs <chrome> <user key> <screenshots> [address]        # the same with ZEC, sign-out from the device
VITE_LOGIN=privy VITE_PRIVY_APP_ID=<id> npm run build
node test/login.mjs <chrome> <user key> <screenshots> [sizes] [live]                     # every way through the sign-in page, live: on app.zqash.xyz
node test/new-account.mjs <chrome> <wallet key> <1440|390> <screenshots>                  # mainnet, real money: new account, deposit, withdrawal on app.zqash.xyz
node test/privy.mjs <chrome> <user key> <second key> <1440|390> <screenshots>            # sign-in for real, nothing is moved
node test/privy-money.mjs <chrome> <wallet key> <account key file> <1440|390> <screenshots> [cut]   # mainnet, real money
npx vite build --mode probe && node test/probe.mjs <chrome> <user key>    # workers without an interface
node test/stale.mjs, nosol.mjs, flaky-quote.mjs, reopen.mjs      # separate cases, arguments at the top of the file
node test/rescue.ts <key file> <address>                        # return the money of a failed run
node test/now.mjs ...                                            # Now and a tab closed right after it, on localnet
node test/lighthouse.mjs <chrome> <address>
deploy/deploy.sh <ssh key> <root@server> [rollback]
```

A test user needs about 0.25 SOL on devnet. On mainnet add `VITE_NETWORK=mainnet ZQASH_TEST_RPC=<node> ZQASH_TEST_LIMIT=1 ZQASH_TEST_DEPOSIT=0.12` to `test/site.mjs`: this is real money, and every run needs a new main wallet, because tickets go to one account per wallet for 30 days. `test/with-api.mjs` serves the local build together with a real terms service.
