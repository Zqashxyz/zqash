// A run failed: return its test money using the key file. Also proves that the file alone is enough.
//   node test/rescue.ts <key file> <where to withdraw>
import { readFileSync } from "node:fs";
import { Account, MemoryStore, SOL, importKeyFile, isFinal } from "../../packages/account/src/index.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver } from "../../services/client/index.ts";
import { loadWasm } from "../../services/src/wasm.ts";

const [keyPath, to] = process.argv.slice(2), file = JSON.parse(readFileSync(new URL("../../services/deploy/pool.devnet.json", import.meta.url), "utf8")), base = "https://relay.zqash.xyz";
const chain = new RpcChain(new Rpc(["https://api.devnet.solana.com"]));
const ports = { feed: new HttpFeed(base + "/feed"), relay: new HttpRelay(base), chain, quotes: new HttpQuotes(base + "/feed"), prover: wasmProver(await loadWasm(), file.params) };
const a = await Account.open({ key: importKeyFile(readFileSync(keyPath!, "utf8")), pool: poolConfig(file), store: new MemoryStore(), ports, depositFeeBps: file.depositFeeBps }, true);
const finish = async (id: string) => {
  while (!isFinal(a.operations.find((o) => o.id === id)!)) await a.tick().catch(() => {}), await new Promise((r) => setTimeout(r, 1000));
};
await a.tick();
for (const w of a.wallets) if ((await chain.balance(w.address)) > 1_100_000n) await finish(await a.sendBack(w.index));
while ((await a.maxSpend(SOL)) > 1_000_000n) await finish(await a.withdraw(SOL, await a.maxSpend(SOL), to!));
console.log("left in the account", a.balance(SOL).total, "| to", to, await chain.balance(to!));
process.exit(0);
