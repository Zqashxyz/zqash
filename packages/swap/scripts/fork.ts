// An order swap on mainnet state in LiteSVM: real Jupiter, pools, ZEC mint. Nothing is sent to the network.
//   node scripts/fork.ts [ZEC ...]
import { readFileSync } from "node:fs";
import { address } from "@solana/kit";
import { AddressLookupTableAccount, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { LiteSVM } from "litesvm";
import { OUT_ADDRESS, ZEC_MINT, buildFillTx, estimateOut, jupiterQuote, jupiterSwap, minOut, orderAddresses, refundIx, type FillOrder } from "../src/index.ts";
import { PROGRAM, SO, VAULT_AUTH, data, lamports, openIx, send, setAcc, setToken, tokens } from "../test/svm.ts";

const RPC = process.env.RPC ?? "https://api.mainnet.solana.com";
const DEXES = "Raydium CLMM,Whirlpool,Meteora DLMM";
const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function rpc(method: string, params: unknown[]): Promise<any> {
  for (let i = 0; i < 6; i++) {
    const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    if (r.status === 429) { await sleep(2500 * (i + 1)); continue; }
    const j = (await r.json()) as any;
    if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
    return j.result;
  }
  throw new Error("429 " + method);
}
type Acc = { lamports: number; data: [string, string]; owner: string; executable: boolean } | null;
const cache = new Map<string, Acc>();
async function load(keys: string[]) {
  const need = [...new Set(keys)].filter((k) => !cache.has(k));
  for (let i = 0; i < need.length; i += 100) {
    const part = need.slice(i, i + 100);
    const r = await rpc("getMultipleAccounts", [part, { encoding: "base64" }]);
    part.forEach((k, n) => cache.set(k, r.value[n]));
    await sleep(300);
  }
}
const raw = (k: string) => Buffer.from(cache.get(k)!.data[0], "base64");

async function scenario(zec: number, sabotage: boolean) {
  const svm = new LiteSVM();
  svm.addProgram(address(PROGRAM.programId.toBase58()), readFileSync(SO));
  const filler = Keypair.generate(), user = Keypair.generate(), vault = Keypair.generate().publicKey;
  svm.airdrop(address(filler.publicKey.toBase58()), 1_000_000_000n as never);
  const amountIn = BigInt(Math.round(zec * 1e8)), gas = 100_000n;

  // As in the browser: an estimate from standard steps, the minimum with a 1% margin.
  const ladder = [];
  for (const a of [amountIn / 2n, amountIn * 2n]) { ladder.push({ amountIn: a, amountOut: BigInt((await jupiterQuote(a, { slippageBps: 0, dexes: DEXES })).outAmount) }); await sleep(1100); }
  const min = minOut(estimateOut(ladder, amountIn), 100, gas);

  await load([ZEC_MINT.toBase58(), SYSVAR_CLOCK_PUBKEY.toBase58()]);
  cache.delete(SYSVAR_CLOCK_PUBKEY.toBase58());
  const order: FillOrder = { nullifier: crypto.getRandomValues(new Uint8Array(32)), amountIn, minOut: min, recipient: user.publicKey, rentPayer: filler.publicKey };
  const swap = await jupiterSwap(order, filler.publicKey, gas, { dexes: DEXES, maxAccounts: 34 });
  await load(swap.tables);
  const tables = swap.tables.map((t) => new AddressLookupTableAccount({ key: new PublicKey(t), state: AddressLookupTableAccount.deserialize(raw(t)) }));
  const own = new Set([filler.publicKey, getAssociatedTokenAddressSync(ZEC_MINT, filler.publicKey)].map(String));
  const keys = [...swap.tables, ...swap.instructions.flatMap((i) => [i.programId, ...i.keys.map((k) => k.pubkey)].map(String))].filter((k) => !own.has(k));
  await load([...keys, SYSVAR_CLOCK_PUBKEY.toBase58()]);

  let programs = 0;
  for (const k of new Set([ZEC_MINT.toBase58(), ...keys])) {
    const a = cache.get(k);
    if (!a) continue;
    if (a.executable) {
      if (a.owner !== LOADER) continue; // LiteSVM already has the built-in programs and SPL Token
      const pd = new PublicKey(raw(k).subarray(4, 36)).toBase58();
      await load([pd]);
      svm.addProgram(address(k), raw(pd).subarray(45));
      programs++;
    } else if (!k.startsWith("Sysvar")) setAcc(svm, new PublicKey(k), { lamports: BigInt(a.lamports), data: raw(k), owner: new PublicKey(a.owner) });
  }
  const c = raw(SYSVAR_CLOCK_PUBKEY.toBase58());
  const slot = c.readBigUInt64LE(0), now = c.readBigInt64LE(32);
  svm.warpToSlot(slot);
  const clock = svm.getClock();
  clock.epoch = c.readBigUInt64LE(16);
  clock.unixTimestamp = now;
  svm.setClock(clock);
  svm.airdrop(address(VAULT_AUTH.toBase58()), 1_000_000_000n as never);
  setToken(svm, vault, ZEC_MINT, VAULT_AUTH, amountIn * 3n);

  const opened = send(svm, [openIx(ZEC_MINT, vault, filler.publicKey, order.nullifier, { outKind: OUT_ADDRESS, amountIn, minOut: sabotage ? min * 2n : min, deadline: now + 300n, recipient: user.publicKey.toBytes(), refundPartial: new Uint8Array(32).fill(9) })], [filler]);
  if (!opened.ok) throw new Error(opened.err);
  const before = lamports(svm, filler.publicKey);
  const tx = buildFillTx(PROGRAM, { order, filler: filler.publicKey, swap, pay: { keep: gas }, solVault: VAULT_AUTH, tables, blockhash: svm.latestBlockhash() });
  tx.message.recentBlockhash = svm.latestBlockhash();
  tx.sign([filler]);
  const size = tx.serialize().length;
  const r = send(svm, tx, [filler]);
  console.log(`\n${zec} ZEC, mainnet slot ${slot}, mainnet programs loaded ${programs}, tx ${size} bytes (limit 1232)`);
  if (sabotage) {
    console.log("minimum twice above the market: fill", r.ok ? "PASSED (an error!)" : "rejected", (r.err.match(/Custom\D+\d+/) ?? [r.err.slice(0, 200)])[0]);
    console.log("  ZEC of the filler:", tokens(svm, getAssociatedTokenAddressSync(ZEC_MINT, filler.publicKey)), "| SOL of the user:", lamports(svm, user.publicKey));
    clock.unixTimestamp = now + 301n;
    svm.setClock(clock);
    const b = send(svm, [refundIx(PROGRAM, { nullifier: order.nullifier, vault, rentPayer: filler.publicKey })], [filler]);
    const amount = b.ok ? Buffer.from(b.ret).readBigUInt64LE(32) : 0n;
    console.log("  refund after the deadline:", b.ok ? "OK" : b.err, "| vault", tokens(svm, vault), "| refund note", amount);
    if (r.ok || !b.ok || tokens(svm, vault) !== amountIn * 3n || amount !== amountIn) process.exitCode = 1;
    return;
  }
  if (!r.ok) { console.log("FAILED", r.err.slice(-1500)); process.exitCode = 1; return; }
  const got = lamports(svm, user.publicKey);
  console.log(`  minimum ${min} | the user received ${got} lamports (${Number(got) / 1e9} SOL) | ${r.cu} CU`);
  console.log(`  filler: ${lamports(svm, filler.publicKey) - before} lamports (gas, fee, rent), ZEC left ${tokens(svm, getAssociatedTokenAddressSync(ZEC_MINT, filler.publicKey))}, order closed: ${data(svm, orderAddresses(PROGRAM.programId, order.nullifier).order) === null}`);
  if (got < min) process.exitCode = 1;
}
for (const z of process.argv.slice(2).length ? process.argv.slice(2).map(Number) : [0.05, 1, 10]) { await scenario(z, false); await sleep(1500); }
await scenario(1, true);
