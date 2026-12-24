# Zqash services

Four independent processes. Any of them can be killed at any moment: only the network decides about money, the rest catches up.

| Service | What it does | What it stores |
|---|---|---|
| `indexer` | pool events from the blockchain into immutable chunks | public data only, the folder can be erased |
| `relayer` | accepts a proof, checks it, sends it, returns the rent deposit | queue, relayer key |
| `filler` | ZEC to SOL orders: fills them or refunds after the deadline | nothing, its own key |
| `background` | our background operations along the same path as a user | its own account and wallets, a journal of its signatures |

`client/` holds the account ports for the browser and the services: `HttpFeed`, `HttpRelay`, `HttpQuotes`, `RpcChain`, `wasmProver`, `poolConfig`.

## Pool data

`/feed/index.json` (how many events and which root), `/feed/000000.json` and so on (256 events each), `/feed/pool.json`, `/feed/rates.json`.
- A full chunk never changes again. Data rebuilt from scratch is the same byte for byte.
- Only finalized data is served: what was published is not rolled back.
- The browser downloads whole chunks and looks for its notes by itself.
- If a foreign program truncated the transaction log, the event is built from the instruction data.

## Relayer API

No cookies and no sign-in, `Access-Control-Allow-Origin: *`. The body uses `encode` from `packages/account`.

| Request | Answer |
|---|---|
| `GET /v1/info` | `relayer`, `fee` by asset, `params`, `maxDelay` |
| `POST /v1/submit` `{statement, proof, notBefore, owner?}` | `{state}`; 400 with `reason`: do not send again; 429 and 503: send later |
| `POST /v1/status` `{nf1}` | `unknown`, `queued`, `sent`, `rejected` |
| `POST /v1/now` `{nf1}` | the same answers; a waiting request is sent without waiting for `notBefore` |

- Before anything is spent it checks the fields, pool, fee, set, the proof itself, root, nullifiers and whether the recipient can be paid. Before Transact there is also a dry run. A note that wasted three fees is blocked for a day.
- The buffer address is derived from the relayer key, nf1 and the attempt number, so the same buffer is found after a restart. Forgotten buffers are closed every 5 minutes.
- A root lives for 512 operations. When 96 are left (more with a queue: 2 extra for every request with an older root, up to 384), the relayer sends early. The delay gets shorter, the request is not lost.
- The program does not accept an order more than an hour before its deadline. If the root of such an order expires, the relayer rejects it, the notes are intact, and the account builds a new proof the next time it is opened.

**What the relayer knows.** While a request waits: the public fields of the future transaction and the time to send. After that: `nf1` and the result, the rest is erased, and a day later these are erased too. There is no IP, no headers, no request time and no order of arrival anywhere. Covered by `test/relay.test.ts` and step 11 in `scripts/e2e.ts`.

What this does not cover: the process itself and Caddy see the IP at the moment of a request; the RPC node the browser reads sees the IP and the wallet addresses it asks about; our RPC node learns the recipient when a request is accepted, that is, before it is sent.

## ZEC orders

`ZQASH_SWAP` chooses how orders are filled: `test` (the `testRate` from `pool.json`, the filler pays with its own SOL, does not start on mainnet) or `jupiter` (only a pool where asset 2 is the real ZEC, checked by mint).

Taking ZEC, swapping and paying is one transaction. If it fails, the ZEC stays in the order. Deadline passed: `filler` itself returns it to the hidden account.

| What happened | What `filler` does |
|---|---|
| no route, rate below the minimum, Jupiter does not answer | retries after 5, 10, 20 and then 30 seconds, refunds after the deadline |
| 429 | all swaps wait as long as Jupiter asks; refunds go on |
| did not fit into 1232 bytes | asks for a shorter route: 40, 28, 18 accounts |
| the rate moved after the quote | the dry run on the node rejects it for free, a new quote |
| failed on chain | 5 times at most, then waits for the deadline |
| killed in the middle of a swap | after a restart it asks the network whether the order is closed or open |
| the indexer is down | known orders are filled and refunded |

- The user receives all proceeds except `ZQASH_FILL_KEEP`. The program does not let through less than the minimum from the proof.
- From the Jupiter answer we sign only the swap and token accounts, the only signer is our key.
- `rates.json` is refreshed once a minute. Older than 10 minutes it is removed: a new swap waits for a rate, the notes are untouched.
- Anyone can send a refund: `refundIx` in `packages/swap`.

## Background operations

We keep some of our own money in the pool and move it through the same steps as a user. These are not users and not volume, and the How it works page says so. The settings are in `data/background/control.json` (`Control` in `src/background.ts`), the admin panel writes the same file. No file or a broken one means stop.
`node ctl.mjs start | stop | set '{"opsPerDay":48}' | status | stats`
- Stop: no new operations, the started ones are completed.
- `stats` counts users without our operations. User numbers must not be shown on the site in real time: comparing them with the chain would separate our operations from those of users and shrink the group a user hides in.
- `ledger.json` is private for the same reason.
- `zecShare`: share of operations in ZEC (0: SOL only), `zecSwapsPerDay`: how many of them swap to SOL.

**ZEC and privacy.** The asset and amount of a deposit and a withdrawal are visible to everyone, so a ZEC user hides only among ZEC operations. Ours reveal nothing about a user: the account, keys and relayer are the same as for everyone. Whoever recognizes our operations can subtract them, so we never present them as the size of the group. On devnet the test ZEC was minted straight to these wallets, so they are easy to find there.

## Checks

```
npm test && npm run typecheck
scripts/localnet.sh .run/keys                         # node and pool, a separate window. 110+ bit set: add  mainnet 3
node scripts/e2e.ts localnet .run/keys --refund --background
node scripts/cu.ts                                   # CU of every operation of the last run
node scripts/provision.ts <rpc> devnet <program> <key> .run/devnet/pool.json <number>
node scripts/e2e.ts devnet <key folder> --refund --background
node scripts/fork.ts                                 # orders through the real Jupiter on a mainnet fork
node scripts/old-root.ts .run/keys                   # a delayed issue and 416 foreign operations, needs localnet.sh
node scripts/live-zec.ts <https://relay...> <pool.json> <user key> <mint key>   # orders on released services
```

Separate checks:

```
node scripts/trade.ts ...          # a fresh wallet buys and sells on pump.fun on devnet
node scripts/trace.ts ...          # is the main wallet in the history of a fresh one
node scripts/mainnet-cost.ts       # how much SOL mainnet needs, read only
```

## Server

`deploy/deploy.sh <ssh key> <root@server>`, rollback with the same command and `rollback`. Everything is in `/opt/zqash`: `compose.yml`, `etc/`, `keys/`, `data/`, `services/<release>`. The services create their keys in place.

## Not done

- The swap through Jupiter was tested on a mainnet fork, nothing was sent to mainnet itself. The fork only has DEXes whose rate lies in the pools: private market makers do not work there.
- The keyless Jupiter endpoint limits the number of requests. Mainnet needs your own key: `JUPITER_API_KEY` and `ZQASH_JUPITER_URL=https://api.jup.ag/swap/v1`.
- On devnet `filler` gives away SOL and collects test ZEC: it has to be topped up with SOL.
