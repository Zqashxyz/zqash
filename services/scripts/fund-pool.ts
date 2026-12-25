// Puts our own money into the pool, in parts, with the account of the background service. deploy/collect.sh brings it back.
//   ZQASH_MAINNET=yes node scripts/fund-pool.ts <rpc> <pool.json> <relay url> <key folder> <net> <amount in SOL>...
import { existsSync } from "node:fs";
import { SOL } from "../../packages/account/src/index.ts";
import { connect, finish, openAccount, readPoolFile, say, serviceKeys, sol, wallet } from "./_common.ts";

const [url, poolPath, relay, dir, net, ...parts] = process.argv.slice(2);
if (!parts.length || !existsSync(poolPath!)) throw new Error("see the top of the file");
const file = readPoolFile(poolPath!);
if (file.cluster === "mainnet" && process.env.ZQASH_MAINNET !== "yes") throw new Error("mainnet: ZQASH_MAINNET=yes is required");
const chain = await connect(url!, file), keys = serviceKeys(dir!, net!), main = wallet(keys.background[0]!), a = await openAccount(keys.backgroundAccount, file, chain, relay!);
for (const p of parts) {
  const o = await finish(a, `our deposit of ${p} SOL`, await a.deposit(SOL, BigInt(Math.round(Number(p) * 1e9)), main.address), main);
  if (o.state !== "done") throw new Error(o.state);
}
await a.tick();
say(`in the pool: ${sol(a.balance(SOL).total)}, left on ${main.address}: ${sol(await chain.balance(main.address))}`);
process.exit(0);
