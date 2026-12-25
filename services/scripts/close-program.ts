// Closes the program FOREVER and returns the rent of its code. Only on the word of the owner.
// Refuses while the pool owes anything, while an order or a proof buffer exists or deposits are open.
//   node scripts/close-program.ts <rpc> <pool.json> <key folder> <net> [--forever=<program address>]
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { poolHealth } from "../admin/pool-view.ts";
import { poolConfig } from "../client/index.ts";
import { buffersOf, connect, openOrders, readPoolFile, say, serviceKeys, sol } from "./_common.ts";

const [url, poolPath, dir, net, sure] = process.argv.slice(2);
if (!net) throw new Error("see the top of the file");
const file = readPoolFile(poolPath!), c = poolConfig(file), chain = await connect(url!, file), { deployer } = serviceKeys(dir!, net);
// A confirmed look is not enough here: the state is read twice with a pause.
const look = async () => {
  const p = await poolHealth(chain, c), why: string[] = [];
  if (!p.paused) why.push("deposits are open: pause them and wait");
  for (const a of p.assets) {
    if (a.total > 0n) why.push(`the pool owes ${a.total} of asset ${a.asset} to somebody`);
    if (a.fees > 0n) why.push(`uncollected fees ${a.fees} of asset ${a.asset}`);
  }
  // Nobody is owed this: anyone can send a coin to a vault address. It stays there forever, so we say it.
  p.vaults.forEach((v, i) => v > p.assets[i]!.total + p.assets[i]!.fees && say(`asset ${i + 1}: ${v - p.assets[i]!.total - p.assets[i]!.fees} units in the vault belong to nobody`));
  const [orders, buffers] = [await openOrders(chain, file), await buffersOf(chain, file)];
  if (orders.length) why.push(`open orders: ${orders.length}`);
  if (buffers.length) why.push(`proof buffers with somebody's rent: ${buffers.length}`);
  return why;
};
let why = await look();
if (!why.length) await new Promise((r) => setTimeout(r, 20_000)), (why = await look());
if (why.length) {
  say("NOT CLOSED:\n  " + why.join("\n  "));
  process.exit(1);
}
say("the pool is empty, the program can be closed");
if (sure !== "--forever=" + file.program) {
  say(`nothing is done. To close: add --forever=${file.program}. The address can never be used again`);
  process.exit(0);
}
const before = await chain.balance(deployer.publicKey.toBase58());
const r = spawnSync("solana", ["program", "close", file.program, "--bypass-warning", "-u", url!.split(",")[0]!, "-k", join(dir!, `${net}-deployer.json`), "--recipient", deployer.publicKey.toBase58()], { encoding: "utf8" });
say(r.stdout.trim(), r.stderr.trim());
say("returned", sol((await chain.balance(deployer.publicKey.toBase58())) - before));
process.exit(r.status ?? 1);
