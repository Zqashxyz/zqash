// How much SOL is needed to go to mainnet. Read only: rent and priority fees from a mainnet node, rates from Jupiter.
//   node scripts/mainnet-cost.ts [rpc,rpc] [path to zqash.so]  by default the build of scripts/build-program.sh mainnet
import { statSync } from "node:fs";
import { Rpc } from "../client/index.ts";

const rpc = new Rpc((process.argv[2] ?? "https://api.mainnet-beta.solana.com,https://solana-rpc.publicnode.com").split(","), { paceMs: 400 });
if ((await rpc.call<string>("getGenesisHash")) !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") throw new Error("this is not mainnet");
const so = statSync(process.argv[3] ?? new URL("../../program/target/mainnet/zqash.so", import.meta.url)).size, ZEC = "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", WSOL = "So11111111111111111111111111111111111111112";
const rent = (n: number) => rpc.call<number>("getMinimumBalanceForRentExemption", [n]), sol = (l: number) => (l / 1e9).toFixed(6).padStart(10);
const row = (name: string, l: number, note = "") => console.log(sol(l), "SOL ", name, note);
console.log(new Date().toISOString(), "slot", await rpc.call("getSlot"));

console.log("\nOne-time");
const data = await rent(so + 45), program = await rent(36), tree = await rent(832 + 512 * 32), pool = await rent(448), vaults = (await rent(0)) + (await rent(165)), chunks = Math.ceil(so / 1200);
row("program, data", data, `(${so} bytes)`);
row("program, address", program);
row("tree and root journal", tree);
row("pool account, with a margin", pool);
row("SOL and ZEC vaults", vaults);
row("program upload fees without priority", (chunks + 5) * 5000, `(${chunks} chunks)`);
const once = data + program + tree + pool + vaults + (chunks + 5) * 5000;
row("TOTAL locked while the program is alive", once);
row("temporary for the deploy buffer, comes back", data);

console.log("\nNetwork priority now, micro-lamports per CU");
const fees = (await rpc.call<{ prioritizationFee: number }[]>("getRecentPrioritizationFees", [["675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"]])).map((x) => x.prioritizationFee).sort((a, b) => a - b), at = (p: number) => fees[Math.min(fees.length - 1, Math.floor(fees.length * p))]!;
console.log(`  on Raydium accounts: median ${at(0.5)}, 90% ${at(0.9)}, maximum ${at(1)}. Our accounts are quieter, this is an upper estimate`);

console.log("\nOne operation: issue or withdrawal, 27 transactions (set 3), up to 1.4M CU in the last one");
const nullifiers = 2 * (await rent(0)), CU = 25 * 20_000 + 1_400_000;
for (const [name, micro] of [["without priority", 0], ["10 000", 10_000], ["100 000", 100_000], ["1 000 000", 1_000_000]] as const) row("priority " + name, nullifiers + 27 * 5000 + (CU * micro) / 1e6);
row("of it rent of two nullifiers, forever", nullifiers);
const deposit = await rent(94_000);
row("relayer rent deposit during the operation, comes back", deposit, "(buffer up to 94 KB, set 3)");
row("token account rent", await rent(165));

console.log("\nJupiter rates");
for (const zec of [0.1, 1, 10]) {
  const q = (await (await fetch(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${ZEC}&outputMint=${WSOL}&amount=${zec * 1e8}&slippageBps=50`)).json()) as any;
  console.log(`  ${zec} ZEC = ${(Number(q.outAmount) / 1e9).toFixed(4)} SOL, price impact ${(Number(q.priceImpactPct) * 100).toFixed(3)}%`);
  await new Promise((r) => setTimeout(r, 1200));
}
const p = (await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${WSOL}`)).json()) as any;
console.log("  SOL in dollars:", p[WSOL]?.usdPrice?.toFixed(2));
