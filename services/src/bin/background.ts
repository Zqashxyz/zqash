import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Account, AccountKey, exportKeyFile, importKeyFile } from "../../../packages/account/src/index.ts";
import { HttpFeed, HttpQuotes, HttpRelay, wasmProver } from "../../client/index.ts";
import { Background } from "../background.ts";
import { dataDir, env, loadChain, loadKey, loadPool, writeAtomic } from "../config.ts";
import { forever, log } from "../log.ts";
import { SqliteStore } from "../store.ts";
import { loadWasm } from "../wasm.ts";

const { file, pool } = loadPool(), keys = env("ZQASH_BACKGROUND_KEYS"), own = join(dataDir(), "background");
const path = join(keys, "account-key.json");
if (!existsSync(path)) writeAtomic(path, exportKeyFile(AccountKey.generate()), 0o600);
const chain = loadChain(file.cluster), relay = new HttpRelay(env("ZQASH_RELAY_URL")), feed = env("ZQASH_FEED_URL"), quotes = new HttpQuotes(feed);
const mains = Array.from({ length: Number(env("ZQASH_BACKGROUND_WALLETS", "3")) }, (_, i) => loadKey(join(keys, `main-${i}.json`)));
const account = await Account.open({
  key: importKeyFile(readFileSync(path, "utf8")), pool, store: new SqliteStore(join(own, "account.sqlite")), depositFeeBps: file.depositFeeBps,
  ports: { feed: new HttpFeed(feed), relay, chain, quotes, prover: wasmProver(await loadWasm(), file.params) },
}, true);
const background = new Background({
  account, chain, mains, relayFee: async (asset) => (await relay.info()).fee[asset]!, relayer: async () => (await relay.info()).relayer,
  zec: { mint: pool.mints[0]!, rate: async () => { const r = (await quotes.rates())[1]!; return Number(r.amountOut) / Number(r.amountIn); } },
  controlPath: env("ZQASH_BACKGROUND_CONTROL", join(own, "control.json")), statePath: join(own, "state.json"), ledgerPath: join(own, "ledger.json"),
});
log("background", "started", { wallets: mains.map((k) => k.publicKey.toBase58()).join(" ") });
await forever("background", 10_000, () => background.step());
