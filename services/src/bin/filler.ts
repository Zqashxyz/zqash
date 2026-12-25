import { existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { encode } from "../../../packages/account/src/index.ts";
import { HttpFeed } from "../../client/index.ts";
import { env, feedDir, loadChain, loadKey, loadPool, ordersPath, writeAtomic } from "../config.ts";
import { makeExchange } from "../exchange.ts";
import { Filler } from "../filler.ts";
import { Keeper } from "../keeper.ts";
import { forever, log } from "../log.ts";
import { jupiterMarket } from "../market.ts";
import { OrdersDb } from "../orders-db.ts";

const { file } = loadPool(), key = loadKey(env("ZQASH_FILLER_KEY")), chain = loadChain(file.cluster), rates = join(feedDir(), "rates.json");
const keep = BigInt(env("ZQASH_FILL_KEEP", "100000")), microLamports = Number(env("ZQASH_PRIORITY", "0")), jupiter = {
  ...(process.env.ZQASH_JUPITER_URL && { base: process.env.ZQASH_JUPITER_URL }), ...(process.env.JUPITER_API_KEY && { key: process.env.JUPITER_API_KEY }), ...(process.env.ZQASH_JUPITER_DEXES && { dexes: process.env.ZQASH_JUPITER_DEXES }),
};
const exchange = makeExchange(env("ZQASH_SWAP", file.testRate ? "test" : "jupiter"), file, chain, { keep, microLamports, ...jupiter });
const filler = new Filler({ chain, key, pool: file, feed: new HttpFeed(env("ZQASH_FEED_URL")), exchange });
log("filler", "started", { address: key.publicKey.toBase58(), exchange: exchange.name });
/** An old rate is worse than none: without the file the account just waits, the notes are untouched. */
const STALE = 600_000;
void forever("filler", 60_000, async () => {
  try {
    writeAtomic(rates, encode(await exchange.rates()));
  } catch (e) {
    if (existsSync(rates) && Date.now() - statSync(rates).mtimeMs > STALE) rmSync(rates);
    throw e;
  }
});
// Dark orders are on together with their fee in the relayer. They have a loop of their own: a long sale does not hold the swaps of ZEC.
if (process.env.ZQASH_FEE_ORDER) {
  const db = new OrdersDb(ordersPath()), list = join(feedDir(), "orders.json");
  const keeper = new Keeper({ chain, key, pool: file, feed: new HttpFeed(env("ZQASH_FEED_URL")), db, keep, quotes: Number(env("ZQASH_ORDER_QUOTES", "40")), publish: (x) => writeAtomic(list, JSON.stringify(x)), market: jupiterMarket({ microLamports, ...jupiter, ...(process.env.ZQASH_PRICES_URL && { prices: process.env.ZQASH_PRICES_URL }) }) });
  void forever("keeper", 3000, () => keeper.step());
}
await forever("filler", 4000, () => filler.step());
