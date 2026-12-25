// The usual path with small money: deposit, fresh wallet, return, withdrawal of everything. Works on mainnet and on a local copy of it.
//   node scripts/small.ts <rpc> <pool.json> <relay url> <account key, created if missing> <wallet key> [deposit in lamports, 0: only withdraw from what is inside]
import { existsSync, writeFileSync } from "node:fs";
import { AccountKey, SOL, exportKeyFile } from "../../packages/account/src/index.ts";
import { connect, finish, openAccount, readKey, readPoolFile, say, sol, wallet } from "./_common.ts";

const [url, poolPath, relay, accountPath, walletPath, put = "30000000"] = process.argv.slice(2);
if (!walletPath) throw new Error("see the top of the file");
const file = readPoolFile(poolPath!), chain = await connect(url!, file), user = readKey(walletPath), me = wallet(user);
if (file.cluster === "mainnet" && !url!.includes("127.0.0.1") && process.env.ZQASH_MAINNET !== "yes") throw new Error("this is mainnet: ZQASH_MAINNET=yes is required");
if (!existsSync(accountPath!)) writeFileSync(accountPath!, exportKeyFile(AccountKey.generate()), { mode: 0o600 });
const a = await openAccount(accountPath!, file, chain, relay!), done = async (name: string, id: string, main: typeof me | null = null) => {
  const o = await finish(a, name, id, main);
  if (o.state !== "done") throw new Error(`${name}: ${o.state}`);
};
const before = a.balance(SOL).total;
say(`wallet ${me.address} ${sol(await chain.balance(me.address))}, in the account ${sol(before)}`);
if (BigInt(put) > 0n) {
  await done("deposit", await a.deposit(SOL, BigInt(put), me.address), me);
  await done("fresh wallet", await a.issue(SOL, BigInt(put) / 2n));
  const w = a.wallets.at(-1)!;
  say("  fresh wallet", w.address, sol(await chain.balance(w.address)));
  await done("send it back", await a.sendBack(w.index));
  say("  fresh wallet after the return", sol(await chain.balance(w.address)));
}
// An old account keeps the rest: the check only needs a note that was made before the upgrade.
await done("withdraw", await a.withdraw(SOL, before ? 5_000_000n : await a.maxSpend(SOL), me.address));
say(`wallet ${sol(await chain.balance(me.address))}, in the account ${sol(a.balance(SOL).total)}`);
process.exit(0);
