// Brings back the money of ONE account: from its fresh wallets into the pool and from the pool to an address.
//   node scripts/rescue.ts <rpc> <pool.json> <relay url> <account key file> <destination>
import { SOL, ZEC } from "../../packages/account/src/index.ts";
import { connect, finish, openAccount, readPoolFile, say, sol } from "./_common.ts";

const [url, poolPath, relay, keyPath, to] = process.argv.slice(2);
if (!to) throw new Error("see the top of the file");
const file = readPoolFile(poolPath!), chain = await connect(url!, file), a = await openAccount(keyPath!, file, chain, relay!);
for (const w of a.wallets) if ((await chain.balance(w.address)) > 1_100_000n) await finish(a, `return from ${w.address}`, await a.sendBack(w.index));
for (const asset of [SOL, ZEC]) for (let v; (v = await a.maxSpend(asset)) > (asset === SOL ? 2_000_000n : 50_000n); ) await finish(a, "withdrawal", await a.withdraw(asset, v, to));
say(`left in the account: ${sol(a.balance(SOL).total)}, ${a.balance(ZEC).total} ZEC units; on ${to}: ${sol(await chain.balance(to))}`);
process.exit(0);
