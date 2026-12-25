// Coins and dark orders with real money, small amounts: buy on a fresh wallet, hide, an order that sells, an order that is cancelled, the rest out, everything back.
//   ZQASH_MAINNET=yes node scripts/live-orders.ts <rpc> <pool.json> <relay url> <account key> <wallet key> <CA> [step to start from]
// A run that broke goes on from a step with the same account: the money is found again with its key.
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { SOL, base64, coins, isFinal, limits } from "../../packages/account/src/index.ts";
import { jupiter } from "../../packages/swap/src/index.ts";
import { sleep } from "../src/log.ts";
import { connect, finish, openAccount, readKey, readPoolFile, say, send, sol, tokenAmount, wallet } from "./_common.ts";

const [url, poolPath, relay, accountPath, walletPath, CA, from = "1"] = process.argv.slice(2);
if (!CA || process.env.ZQASH_MAINNET !== "yes") throw new Error("see the top of the file");
const file = readPoolFile(poolPath!), chain = await connect(url!, file), user = readKey(walletPath!), me = wallet(user), a = await openAccount(accountPath!, file, chain, relay!), step = Number(from), base = "https://api.jup.ag/swap/v1", WSOL = "So11111111111111111111111111111111111111112";
const done = async (name: string, id: string, main: typeof me | null = null) => { const o = await finish(a, name, id, main); assert.equal(o.state, "done", name); };
const held = async (owner: PublicKey) => { const [t] = await chain.accounts([getAssociatedTokenAddressSync(new PublicKey(CA), owner, true, TOKEN_2022_PROGRAM_ID)]); return t ? tokenAmount(t.data) : 0n; };
const quote = (inputMint: string, outputMint: string, amount: bigint) => jupiter<{ outAmount: string }>("/quote?" + new URLSearchParams({ inputMint, outputMint, amount: String(amount), slippageBps: "300" }), { base });
async function trade(name: string, k: Keypair, inputMint: string, outputMint: string, amount: bigint) {
  const { swapTransaction } = await jupiter<{ swapTransaction: string }>("/swap", { base }, { quoteResponse: await quote(inputMint, outputMint, amount), userPublicKey: k.publicKey.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: 20_000 });
  const t = VersionedTransaction.deserialize(Buffer.from(swapTransaction, "base64"));
  t.sign([k]);
  const s = await chain.rpc.call<string>("sendTransaction", [base64(t.serialize()), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 10 }]);
  for (let i = 0; i < 60; i++, await sleep(1500)) {
    const st = (await chain.rpc.call("getSignatureStatuses", [[s]])).value[0];
    if (st?.err) throw new Error(`${name}: ${JSON.stringify(st.err)} ${s}`);
    if (st && st.confirmationStatus !== "processed") return say(name, s);
  }
  throw new Error(name + ": not confirmed " + s);
}
const show = () => say(`  account: ${sol(a.balance(SOL).total)}, coins ${coins.list(a).map((c) => `${c.available} free of ${c.total}`).join() || "none"}, orders ${limits.list(a).map((o) => o.state).join() || "none"}`);
const until = async (nf1: string, want: string, seconds: number) => {
  for (let i = 0, was = ""; ; i++, await sleep(2000)) {
    await a.tick().catch((e) => say("  retrying:", e.message));
    const o = limits.list(a).find((x) => x.nf1 === nf1)!;
    if (o.state !== was) say("  order:", (was = o.state));
    if (o.state === want) return o;
    assert.ok(i * 2 < seconds && (o.state === "open"), `the order is ${o.state}`);
  }
};
const place = async (name: string, amount: bigint, minOut: bigint) => {
  const known = new Set(limits.list(a).map((o) => o.nf1)), asset = coins.list(a)[0]!.asset;
  await done(name, await limits.place(a, asset, [{ amount, minOut }], 3600, 0n));
  // The pool data comes from finalized blocks, a little later than the operation.
  for (let i = 0; i < 60; i++, await sleep(1500)) {
    await a.tick().catch(() => {});
    const o = limits.list(a).find((o) => !known.has(o.nf1));
    if (o) return o.nf1;
  }
  throw new Error("the order is not in the pool data");
};
say(`wallet ${me.address} ${sol(await chain.balance(me.address))}`);
show();
for (const o of limits.list(a)) say(`  ${o.state}: ${o.parts.map((p) => `${p.amount} units for at least ${sol(p.minOut)}, got ${p.got === undefined ? "nothing yet" : sol(p.got)} ${p.signature ?? ""}`).join("; ")}`);
if (step <= 1) await done("deposit", await a.deposit(SOL, 52_000_000n, me.address), me);
if (step <= 2) await done("fresh wallet", await a.issue(SOL, 32_000_000n));
if (step <= 3) {
  const w = a.wallets.at(-1)!, k = Keypair.fromSecretKey(a.walletKey(w.index).secretKey);
  await trade("bought the coin on the fresh wallet", k, WSOL, CA, 26_000_000n);
  say("  it holds", String(await held(k.publicKey)), "units and", sol(await chain.balance(w.address)));
}
if (process.env.ZQASH_STOP === "3") process.exit(0); // the browser goes on from here: web/test/orders-live.mjs
if (step <= 4) {
  await done("HIDE the coin", await a.sendBack(a.wallets.at(-1)!.index, [], [CA]));
  await a.tick();
  show();
}
if (step <= 5) {
  const all = coins.list(a)[0]!.available, part = (all * 70n) / 100n, now = BigInt((await quote(CA, WSOL, part)).outAmount);
  say(`  ${part} units cost ${sol(now)} now, the target is ${sol(20_000_000)}`);
  assert.ok(now > 20_500_000n, "too cheap for the smallest target");
  const o = await until(await place("ORDER that sells", part, 20_000_000n), "sold", 180);
  say(`SOLD for ${sol(o.parts[0]!.got!)}, ${o.parts[0]!.signature}`);
  show();
}
if (step <= 6) {
  const nf1 = await place("ORDER that waits", coins.list(a)[0]!.available / 2n, 5_000_000_000n);
  await sleep(10_000);
  await a.tick();
  assert.equal(limits.list(a).find((o) => o.nf1 === nf1)!.state, "open");
  await limits.cancel(a, nf1);
  await until(nf1, "cancelled", 180);
  say("CANCELLED, the coins are back");
  show();
}
// 8: only sells what lies on fresh wallets and brings the money home.
if (step === 8) for (const w of a.wallets) {
  const k = Keypair.fromSecretKey(a.walletKey(w.index).secretKey), n = await held(k.publicKey);
  if (!n) continue;
  say("  wallet", w.address, "holds", String(n), "units and", sol(await chain.balance(w.address)));
  if ((await chain.balance(w.address)) < 3_000_000n) await send(chain, "gas for it", [user], [SystemProgram.transfer({ fromPubkey: user.publicKey, toPubkey: k.publicKey, lamports: 4_000_000n })]);
  await trade("sold on the fresh wallet", k, CA, WSOL, n);
  await done("send it back", await a.sendBack(w.index));
}
if (step <= 7) {
  // What an earlier run left on fresh wallets.
  for (const w of a.wallets) if ((await chain.balance(w.address)) > 2_000_000n) await done("back from " + w.address.slice(0, 6), await a.sendBack(w.index));
  if (a.balance(SOL).available < 15_000_000n) await done("deposit for the fees", await a.deposit(SOL, 20_000_000n, me.address), me);
  const c = coins.list(a)[0]!;
  await done("TAKE the rest OUT, the first part", await coins.takeOut(a, c.asset, c.available));
  // Two operations: SOL for gas, then the coin itself. The second one is sent by the account, so it must stay open.
  for (let i = 0; a.operations.some((o) => !isFinal(o)); i++, await sleep(1500)) (await a.tick(me).catch((e) => say("  retrying:", e.message)), assert.ok(i < 200, "the coin did not come"));
  const w = a.wallets.at(-1)!, k = Keypair.fromSecretKey(a.walletKey(w.index).secretKey), n = await held(k.publicKey);
  say("TAKEN OUT", a.operations.at(-1)!.signature, "wallet", w.address, "holds", String(n), "units and", sol(await chain.balance(w.address)));
  assert.equal(n, c.available);
  await trade("sold on the fresh wallet", k, CA, WSOL, n);
  await done("send it back", await a.sendBack(w.index));
}
show();
await done("withdraw", await a.withdraw(SOL, await a.maxSpend(SOL), me.address));
say(`wallet ${sol(await chain.balance(me.address))}`);
process.exit(0);
