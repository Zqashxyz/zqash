// CU of every pool operation from real transactions: reads txs.json left by scripts/e2e.ts.
//   node scripts/cu.ts [.run/localnet/txs.json]
import { readFileSync } from "node:fs";
import { base58 } from "@scure/base";

const { program, txs } = JSON.parse(readFileSync(process.argv[2] ?? new URL("../.run/localnet/txs.json", import.meta.url), "utf8")) as { program: string; txs: any[] };
const LIMIT = 1_400_000, ASSET = ["hidden", "SOL", "ZEC"], seen = new Map<string, number[]>(), sets = new Set<number>();
for (const t of txs) {
  if (!t || t.meta.err) continue;
  const keys = [...t.transaction.message.accountKeys, ...(t.meta.loadedAddresses?.writable ?? []), ...(t.meta.loadedAddresses?.readonly ?? [])] as string[];
  for (const ix of t.transaction.message.instructions) {
    if (keys[ix.programIdIndex] !== program) continue;
    const d = base58.decode(ix.data);
    let name: string | undefined;
    if (d[0] === 7) name = `deposit or return, ${ASSET[d[1]!]}`;
    if (d[0] === 12) name = d[1] ? "order filled into a hidden note" : "order filled to a wallet";
    if (d[0] === 13) name = "refund of an expired order";
    if (d[0] === 14) {
      sets.add(d[1]!);
      name = `${["internal transfer", "issue or withdrawal", "issue from ZEC, order"][d[2]!]}, asset ${ASSET[d[3]!]}, set ${d[1]}`;
    }
    if (name) seen.set(name, [...(seen.get(name) ?? []), t.meta.computeUnitsConsumed]);
  }
}
console.log("transactions:", txs.length, "| proof sets:", [...sets].join(", "));
for (const [name, cu] of [...seen].sort()) {
  const max = Math.max(...cu);
  console.log(`${name}: ${cu.length} pcs, CU ${Math.min(...cu)}..${max}, margin ${(100 - (max * 100) / LIMIT).toFixed(1)}%`);
}
