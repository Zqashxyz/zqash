import { createReadStream, existsSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { env, feedDir, loadChain, loadPool } from "../config.ts";
import { Indexer } from "../indexer.ts";
import { forever } from "../log.ts";

const { file } = loadPool(), dir = feedDir();
const indexer = new Indexer({ dir, pool: file, chain: loadChain(file.cluster), commitment: env("ZQASH_COMMITMENT", "finalized") as "finalized" });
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
await forever("indexer", Number(env("ZQASH_POLL_MS", "3000")), async () => void (await indexer.step()));
