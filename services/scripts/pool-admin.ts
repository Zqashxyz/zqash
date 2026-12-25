// Pool settings that only the admin wallet can change. For emergencies: pause stops new deposits, withdrawals always work.
//   node scripts/pool-admin.ts <rpc> <pool.json> <admin key> status | pause | open | collect | limits <asset> <cap> <min deposit> | bags on|off <fee> | orders on|off, smallest units
import { poolChangeTx, type PoolChange } from "../admin/chain-tx.ts";
import { poolHealth } from "../admin/pool-view.ts";
import { poolConfig } from "../client/index.ts";
import { connect, readKey, readPoolFile, say, send } from "./_common.ts";

const [url, poolPath, adminPath, cmd, ...rest] = process.argv.slice(2);
if (!cmd) throw new Error("see the top of the file");
const file = readPoolFile(poolPath!), c = poolConfig(file), chain = await connect(url!, file), admin = readKey(adminPath!), was = await poolHealth(chain, c);
const show = (p: typeof was) => say(JSON.stringify({ ...p }, (_, v) => (typeof v === "bigint" ? String(v) : v)));
const run = async (x: PoolChange) => {
  if (was.admin !== admin.publicKey.toBase58()) throw new Error("this key is not the pool admin: " + was.admin);
  const { tx, text } = poolChangeTx(c, was, x, await chain.blockhash());
  await send(chain, text, [admin], tx.instructions);
};
if (cmd === "pause" || cmd === "open") await run({ kind: "configure", paused: cmd === "pause", feeBps: was.feeBps, feeSigner: was.feeSigner });
else if (cmd === "limits") await run({ kind: "limits", asset: Number(rest[0]), cap: rest[1]!, minDeposit: rest[2]! });
else if (cmd === "bags" && (rest[0] === "on" || rest[0] === "off")) await run({ kind: "bags", open: rest[0] === "on", fee: Number(rest[1] ?? was.bags.fee) });
else if (cmd === "orders" && (rest[0] === "on" || rest[0] === "off")) await run({ kind: "bags", open: was.bags.open, fee: was.bags.fee, orders: rest[0] === "on" });
else if (cmd === "collect") for (const a of was.assets) { if (a.fees > 0n) await run({ kind: "collect", asset: a.asset }); }
else if (cmd !== "status") throw new Error("see the top of the file");
show(await poolHealth(chain, c));
process.exit(0);
