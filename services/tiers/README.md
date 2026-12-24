# Tiers and the admin panel

Two processes separate from the relayer. The tier service knows the main wallet and does not know fresh ones. The relayer is the other way round. They share no identifier.

| Folder | What is inside |
|---|---|
| `tiers/` | terms by token balance, sign-in with a signature, tickets, the reduced fee signature, purchase |
| `admin/` | settings, numbers, a watchdog with alerts, a journal, pool changes |
| `../web/admin` | the admin page |
| `../web/src/token` | the same on the site: tickets in the account worker, the tier screen |

## Beta and the token

The CA in the admin panel is empty: beta. The terms are the same for everyone (`beta`), and the tier screen is not loaded.
The CA is set: tiers, prices and the purchase turn on without a release. On mainnet the price and the swap come from Jupiter. Devnet has no Jupiter: the rate comes from the admin panel, and the wallet `keys/tiers/test-market.json` sells a test token.

## Fee

A tier only affects deposits. The program takes a fee below the regular one if the pool's `fee_signer` signed the transaction. The service signs exactly one thing: a deposit into our pool with a fee not below the tier of this wallet. The signature lives as long as the blockhash. The pool admin connects a new key with a button in the admin panel.

## Tickets

RFC 9497, POPRF mode, `ristretto255_oprf` from `@noble/curves`. The blinding and the ticket number are derived from the account key, so another device gets the same tickets.
- All tickets of a tier are taken at once, on deposit or purchase and not on issue: the issuance time does not match the redemption.
- A ticket lives until the end of a 30-day period. When a wallet is returned or empty, the relayer blindly signs a new one, and the key of that very fresh wallet confirms the request.
- The public key is built into the site (`web/src/token/config.ts`): the server cannot mark a user with a special key. If the ticket key changes, the site has to be rebuilt.
- One account gets the tickets of a wallet. A second account with the same main wallet waits for the next 30-day period, and the site warns about it before the deposit is signed. So `web/test/site.mjs` needs a new wallet for every run.
- **What the limit does not do.** A withdrawal works without a ticket, and the relayer cannot tell a withdrawal from an issue. So the site keeps the limit, and the relayer only makes sure that a ticket does not work twice. A custom client can go around the limit, this does not harm the money.
- **What tickets do not hide.** Both services are ours and see the IP at the moment of a request. We do not write it down, but someone who takes over the server could match them.

## Admin panel

Password: `node password.mjs <file> < password`, only a scrypt hash is on disk. 5 failures from one address or 30 from all in 15 minutes close the sign-in. Sessions are in memory: a restart closes them.
The pool admin key is not on the server: the fee, limits, pause and fee collection are signed by the admin wallet in the browser.
Users, background operations and our own tests are counted separately. The "Everything so far is ours" button marks everything that happened before launch.
Alerts: `ZQASH_ALERT_BOT_TOKEN` and `ZQASH_ALERT_CHAT` in `etc/panel.env`. Without them problems are visible only in the admin panel.
A new feature flag: its name in `FLAGS` (`admin/settings.ts`). The "Only me" state is only stored for now: the site receives only flags that are on for everyone.

## Checks

```
npm test
node tiers/e2e.ts localnet .run/keys                 # needs scripts/localnet.sh
node tiers/e2e.ts localnet .run/keys --serve         # keep the services running for a browser
node tiers/jupiter-check.ts <mint>                   # the real Jupiter, simulation only
cd ../web && node test/terms.mjs ...                 # the user path, arguments at the top of the file
cd ../web && node test/second.mjs ...                # a second account with the same wallet
cd ../web && node test/flaky.mjs ...                 # the relayer did not answer, the button comes alive by itself
cd ../web && node admin/test/admin.mjs ...           # the admin path
```

## Server

`tiers/deploy/deploy.sh <ssh key> <root@server>`, rollback with the same command and `rollback`. Releases are in `/opt/zqash/panel`, settings in `data/settings`, the journal in `data/admin/journal.jsonl`. Caddy needs the line `import /opt/zqash/etc/panel.caddy` inside app.zqash.xyz.
