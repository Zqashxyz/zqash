// Is the main wallet in the history of a fresh one. Only reads the network, our services are not involved.
//   node scripts/trace.ts <rpc> <fresh>=<main> ...
import { PublicKey } from "@solana/web3.js";
import { Rpc } from "../client/index.ts";

const [url, ...pairs] = process.argv.slice(2), rpc = new Rpc([url!], { paceMs: 300 });
let bad = 0;
const signatures = async (a: string) => (await rpc.call<{ signature: string }[]>("getSignaturesForAddress", [a, { limit: 1000, commitment: "confirmed" }])).map((x) => x.signature);
for (const pair of pairs) {
  const [fresh, main] = pair.split("=").map((x) => new PublicKey(x).toBase58()) as [string, string], all = new Set<string>(), mine = await signatures(fresh), theirs = new Set(await signatures(main));
  for (const s of mine) {
    const t = await rpc.call("getTransaction", [s, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
    if (!t) throw new Error("the node did not return " + s);
    for (const k of [...t.transaction.message.accountKeys, ...(t.meta?.loadedAddresses?.writable ?? []), ...(t.meta?.loadedAddresses?.readonly ?? [])]) all.add(k);
    // The address could also hide in instruction data or in the log.
    if (JSON.stringify(t).includes(main)) all.add(main);
  }
  const common = mine.filter((s) => theirs.has(s)).length, ok = mine.length > 0 && theirs.size > 0 && !all.has(main) && !common;
  if (!ok) bad++;
  console.log(`${ok ? "clean" : "LINK FOUND"}: ${fresh}, transactions ${mine.length}, addresses in them ${all.size}; main ${main} (${theirs.size} own transactions), shared transactions ${common}`);
}
process.exit(bad ? 1 : 0);
