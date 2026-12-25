import { createReadStream, existsSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { CoinDesk } from "../coins.ts";
import { env, feedDir, loadChain, loadPool } from "../config.ts";
import { Indexer } from "../indexer.ts";
import { errorText, forever, log } from "../log.ts";

const { file } = loadPool(), dir = feedDir(), chain = loadChain(file.cluster);
const indexer = new Indexer({ dir, pool: file, chain, commitment: env("ZQASH_COMMITMENT", "finalized") as "finalized" });
const coins = new CoinDesk({ dir, chain, coins: () => indexer.coins, ...(process.env.ZQASH_PRICES_URL && { prices: process.env.ZQASH_PRICES_URL }) });
const port = Number(process.env.ZQASH_FEED_PORT);
if (port) {
  // For development. On the server Caddy serves this folder, so the data is available even when the indexer is stopped.
  createServer((q, r) => {
    const name = /^\/([a-z0-9]+\.json)$/.exec(q.url ?? "")?.[1], path = name && join(dir, name);
    r.setHeader("access-control-allow-origin", "*");
    if (!path || !existsSync(path)) return void r.writeHead(404).end();
    r.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" });
    createReadStream(path).pipe(r);
  }).listen(port, "127.0.0.1");
}
await forever("indexer", Number(env("ZQASH_POLL_MS", "3000")), async () => {
  await indexer.step();
  // Names and prices do not hold the pool data.
  await coins.step().catch((e) => log("coins", "not updated", { error: errorText(e) }));
});
