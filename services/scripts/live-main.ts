// The full path on mainnet with real money, small amounts: deposit, fresh wallet, a trade on it, return, ZEC, an order ZEC to SOL, withdrawals.
// The account key and the wallet key are files: if the run breaks, money is found again with them. Every signature is printed.
//   ZQASH_MAINNET=yes node scripts/live-main.ts <rpc> <pool.json> <relay url> <account key, created if missing> <wallet key with 0.2 SOL> [step to start from]
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { Keypair, VersionedTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { AccountKey, SOL, ZEC, base64, exportKeyFile, type SpendOp } from "../../packages/account/src/index.ts";
import { ZEC_MINT, jupiter } from "../../packages/swap/src/index.ts";
import type { RpcChain } from "../client/index.ts";
import { sleep } from "../src/log.ts";
import { connect, finish, openAccount, readKey, readPoolFile, say, sol, tokenAmount, wallet } from "./_common.ts";

const [url, poolPath, relay, accountPath, walletPath, from = "1"] = process.argv.slice(2);
if (!walletPath || process.env.ZQASH_MAINNET !== "yes") throw new Error("see the top of the file");
const file = readPoolFile(poolPath!), chain = await connect(url!, file), user = readKey(walletPath), me = wallet(user);
if (!existsSync(accountPath!)) writeFileSync(accountPath!, exportKeyFile(AccountKey.generate()), { mode: 0o600 });
const a = await openAccount(accountPath!, file, chain, relay!), step = Number(from), txs: Record<string, string | undefined> = {};
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", WSOL = "So11111111111111111111111111111111111111112", ZECM = ZEC_MINT.toBase58();
const run = async (name: string, id: Promise<string>, main: typeof me | null = null) => {
  const o = await finish(a, name, await id, main);
  txs[name] = o.signature;
  assert.equal(o.state, "done", name);
  return o;
};
const held = async (c: RpcChain, owner: Keypair, mint: string) => {
  const [t] = await c.accounts([getAssociatedTokenAddressSync(new (await import("@solana/web3.js")).PublicKey(mint), owner.publicKey)]);
  return t ? tokenAmount(t.data) : 0n;
};
async function trade(name: string, k: Keypair, inputMint: string, outputMint: string, amount: bigint) {
  const opt = { base: "https://api.jup.ag/swap/v1" };
  const q = await jupiter<object>("/quote?" + new URLSearchParams({ inputMint, outputMint, amount: String(amount), slippageBps: "100" }), opt);
  const { swapTransaction } = await jupiter<{ swapTransaction: string }>("/swap", opt, { quoteResponse: q, userPublicKey: k.publicKey.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: 20_000 });
  const t = VersionedTransaction.deserialize(Buffer.from(swapTransaction, "base64"));
  t.sign([k]);
  const s = await chain.rpc.call<string>("sendTransaction", [base64(t.serialize()), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 10 }]);
  for (let i = 0; i < 60; i++, await sleep(1500)) {
    const st = (await chain.rpc.call("getSignatureStatuses", [[s]])).value[0];
    if (st?.err) throw new Error(`${name}: ${JSON.stringify(st.err)} ${s}`);
    if (st && st.confirmationStatus !== "processed") return say(name, s), void (txs[name] = s);
  }
  throw new Error(name + ": not confirmed " + s);
}
say(`wallet ${me.address} ${sol(await chain.balance(me.address))}, in the account ${sol(a.balance(SOL).total)}, ${a.balance(ZEC).total} ZEC units`);

if (step <= 1) await run("deposit SOL", a.deposit(SOL, 100_000_000n, me.address), me);
// A run that broke after the payout goes on with the same wallet.
let w = a.wallets.at(-1);
if (step <= 2 && !(w && (await chain.balance(w.address)) > 30_000_000n)) {
  const o = (await run("fresh wallet", a.issue(SOL, 60_000_000n))) as SpendOp;
  w = a.wallets.find((x) => x.index === o.walletIndex)!;
  const t = JSON.stringify(await chain.rpc.call("getTransaction", [o.signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]));
  assert.ok(t.includes(w.address) && !t.includes(me.address), "the main wallet is not in the payout");
}
if (step <= 2) {
  const k = Keypair.fromSecretKey(a.walletKey(w!.index).secretKey);
  say("  fresh wallet", w!.address, sol(await chain.balance(w!.address)));
  await trade("trade: buy USDC on the fresh wallet", k, WSOL, USDC, 20_000_000n);
  await trade("trade: sell USDC", k, USDC, WSOL, await held(chain, k, USDC));
}
if (step <= 3) for (const w of a.wallets) if ((await chain.balance(w.address)) > 1_100_000n) await run("return from the fresh wallet", a.sendBack(w.index));
if (step <= 4) {
  await trade("buy ZEC on the main wallet", user, WSOL, ZECM, 50_000_000n);
  await run("deposit ZEC", a.deposit(ZEC, ((await held(chain, user, ZECM)) * 10_000n) / 10_021n, me.address), me);
}
if (step <= 5) {
  // The order: ZEC leaves the hidden balance, the filler swaps it at Jupiter, SOL comes to a new wallet.
  const o = (await run("fresh wallet with SOL from hidden ZEC", a.issue(ZEC, 200_000n))) as SpendOp, w = a.wallets.find((x) => x.index === o.walletIndex)!;
  say("  fresh wallet", w.address, sol(await chain.balance(w.address)));
  await run("return from the second wallet", a.sendBack(w.index));
}
if (step <= 6) {
  await run("withdraw ZEC", a.withdraw(ZEC, await a.maxSpend(ZEC), me.address));
  await run("withdraw SOL", a.withdraw(SOL, 40_000_000n, me.address));
}
say(`wallet ${sol(await chain.balance(me.address))}, in the account ${sol(a.balance(SOL).total)}, ${a.balance(ZEC).total} ZEC units`);
console.log(JSON.stringify(txs, null, 1));
process.exit(0);
