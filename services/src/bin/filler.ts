import { existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { encode } from "../../../packages/account/src/index.ts";
import { HttpFeed } from "../../client/index.ts";
import { env, feedDir, loadChain, loadKey, loadPool, writeAtomic } from "../config.ts";
import { makeExchange } from "../exchange.ts";
import { Filler } from "../filler.ts";
import { forever, log } from "../log.ts";

const { file } = loadPool(), key = loadKey(env("ZQASH_FILLER_KEY")), chain = loadChain(file.cluster), rates = join(feedDir(), "rates.json");
const exchange = makeExchange(env("ZQASH_SWAP", file.testRate ? "test" : "jupiter"), file, chain, {
  keep: BigInt(env("ZQASH_FILL_KEEP", "100000")), microLamports: Number(env("ZQASH_PRIORITY", "0")),
  ...(process.env.ZQASH_JUPITER_URL && { base: process.env.ZQASH_JUPITER_URL }), ...(process.env.JUPITER_API_KEY && { key: process.env.JUPITER_API_KEY }), ...(process.env.ZQASH_JUPITER_DEXES && { dexes: process.env.ZQASH_JUPITER_DEXES }),
});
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
await forever("filler", 4000, () => filler.step());
