# Zqash server

Everything is done by `deploy/zqash.sh <ssh key> <root@server> <command>`. For the list of commands run it without a command or open the top of the file.

| Need | Command |
|---|---|
| Release everything | `all` |
| Release one part | `services`, `panel`, `web`, `landing`, `backup` |
| Return to the previous release | `rollback services`, `rollback panel`, `rollback web`, `rollback landing` |
| Make a backup now and download it | `copy <folder outside git>` |
| What is running | `status`: asks the server itself, DNS is not needed |
| Clean Ubuntu 24.04 | `server`, refuses on a server that is already set up |

## Install from scratch

Server: Ubuntu 24.04, root login by key. On your own machine: bash, ssh, Node 24.

1. Libraries. Without them a release fails on tests:
   ```
   for p in packages/account packages/swap services web; do (cd $p && npm ci); done
   ```
2. Your own network or domain. Skip this for devnet and zqash.xyz.
   - Network: `services/deploy/pool.devnet.json`. Both the server and the site build read it. On mainnet `params` can only be 3, otherwise the services and the site do not start.
   - RPC node for the browser: `web/src/config.ts` and `connect-src` in `web/deploy/app.caddy`.
   - Domain: `deploy/Caddyfile`, `services/deploy/relay.caddy`, `web/deploy/app.caddy`, `landing/src/build.mjs`, `landing/static/js/config.js`, `services/tiers/deploy/panel.env.example`, `web/src/config.ts`, `web/src/token/config.ts`.
3. Point DNS to the server: Caddy gets the certificates itself. While DNS points elsewhere, every attempt uses up the Let's Encrypt limit.
4. `server`. Installs Docker, Caddy and a firewall, creates folders and settings files.
5. On the server fill in `/opt/zqash/etc/services.env`: `ZQASH_RPC`, for mainnet also the differences from `deploy/.env.example`.
6. Then one of the two: from a backup or with new keys.
7. `status`: seven services are `running` and seven answers are 200.

**From a backup:** `restore <archive>`, then `all`. Keys, settings and tickets stay the same, the site does not need changes. `restore` puts `etc/` from the backup over step 5. The site must be built with the same `ticketKey`, otherwise `all` stops. Turn the old server off before `all`: two relayers with one key get in each other's way.

**With new keys:**
1. `all`. It stops after the admin panel and prints a new ticket key, this is expected.
2. Put it into `web/src/config.ts` (`ticketKey`).
3. Set the admin password, on the server:
   ```
   docker run --rm -i --user 1000:1000 -v /opt/zqash/panel:/panel:ro -v /opt/zqash/keys/admin:/password \
     node:24-slim node /panel/current/password.mjs /password/password.json < password_file
   ```
4. `all` once more, now to the end.
5. Send SOL to the relayer and the filler. Until then the relayer logs `may not be used to pay transaction fees`. Their addresses, on the server:
   ```
   curl -s http://127.0.0.1:8710/v1/info
   cd /opt/zqash && docker compose logs filler | grep address
   ```
6. Put the filler address into `ZQASH_FILLER_ADDRESS` in `/opt/zqash/etc/panel.env` and repeat `panel`: the admin panel watches its balance.

## What lies where

- `/opt/zqash/etc`: settings and Caddy parts. Examples: `services/deploy/services.env.example`, `services/tiers/deploy/panel.env.example`, mainnet differences in `deploy/.env.example`.
- `/opt/zqash/keys`: service keys, each service sees only its own.
- `/opt/zqash/data`: relayer queue, pool data, tickets, admin journal.
- `/opt/zqash/services`, `panel`, `web`, `site` (landing page): releases, `current` points to the active one.
- Docker: `/opt/zqash/compose.yml` (relayer, indexer, filler, background), `panel/compose.yml` (tiers, admin panel), `backup/compose.yml`.
- The on-chain program is not part of the server: it is upgraded separately with the upgrade key.

## Backups

- Once a day into `/opt/zqash/backups`, the last 7 are kept. Inside: settings, keys, tickets, admin journal, the background operations account. The archive is **not encrypted**: only root can read it, download it only into a secret storage.
- The relayer queue is left out on purpose: the relayer promises to erase a request after a day. If the queue is lost, the user's account sends the request again. Pool data is rebuilt from the chain.
- A copy on the same server does not help when the server is lost. Download copies with `copy`.
- A failed backup shows up among the errors in the admin panel.

## Mainnet next to devnet

The second copy lives in `/opt/zqash-main`: its own keys, data, ports (8810, 8811, 8830, 8831) and containers `zqash-main-*`. The same scripts, with `ZQASH_ROOT=/opt/zqash-main ZQASH_TIERS_PORT=8830 ZQASH_ADMIN_PORT=8831`, the site also with `VITE_NETWORK=mainnet`. Settings: `services/deploy/services.mainnet.env.example`. The relayer answers at `https://relay.zqash.xyz/main`.

| Need | Command, from `services/` |
|---|---|
| Rehearse everything on a local node | `node scripts/rehearsal.ts <sha256>` |
| Install the program | `scripts/install-program.sh` |
| Create the pool with limits | `scripts/provision.ts`, numbers in `scripts/mainnet-pool.json` |
| Something is wrong: stop deposits | `node scripts/pool-admin.ts <rpc> <pool.json> <admin key> pause`. Withdrawals go on |
| Return to the previous release | `ZQASH_ROOT=/opt/zqash-main services/deploy/deploy.sh <ssh key> <root@server> rollback` |
| Bring our own money home | `../deploy/collect.sh`, a plan without `--go` |
| Close the program forever | `scripts/close-program.ts`. Refuses while the pool owes anything |

`deploy/zqash.sh <ssh key> <root@server> network mainnet` makes https://app.zqash.xyz show this copy, `network devnet` returns the devnet one. Releases of either copy do not switch it.

The upgrade key and the admin key never go to the server.

## What was tested

Everything above was run on a clean Ubuntu 24.04 with test keys against a local network. Not tested: issuing a real certificate on a new server.
