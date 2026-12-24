// A fresh wallet buys and sells a token on the real pump.fun program on devnet, then everything returns to the account.
// The key comes from the same export that is pasted into Phantom. Phantom itself and terminals are not covered by this.
//   node scripts/trade.ts <https://relay...> <pool.json> <user key with 0.14 SOL> <folder with @pump-fun/pump-sdk installed> <where to save the account key> [existing token]
// If a run fails, web/test/rescue.ts returns the money using the saved key.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Keypair, type Transaction } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { Account, AccountKey, MemoryStore, SOL, exportKeyFile, exportWalletBase58, isFinal } from "../../packages/account/src/index.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver, type PoolFile } from "../client/index.ts";
import { sleep } from "../src/log.ts";
import { loadWasm } from "../src/wasm.ts";

const [base, poolPath, userPath, sdkDir, keyOut, ready] = process.argv.slice(2), file = JSON.parse(readFileSync(poolPath!, "utf8")) as PoolFile, RPC = "https://api.devnet.solana.com";
if (file.cluster !== "devnet") throw new Error("devnet only");
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath!, "utf8")))), key = AccountKey.generate(), chain = new RpcChain(new Rpc([RPC]));
writeFileSync(keyOut!, exportKeyFile(key), { mode: 0o600 });
const ports = { feed: new HttpFeed(base + "/feed"), relay: new HttpRelay(base!), chain, quotes: new HttpQuotes(base + "/feed"), prover: wasmProver(await loadWasm(), file.params) };
const a = await Account.open({ key, pool: poolConfig(file), store: new MemoryStore(), ports, depositFeeBps: file.depositFeeBps }, true);
const main = { address: user.publicKey.toBase58(), sign: async (t: Transaction) => (t.partialSign(user), t) }, say = (...x: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...x);
async function finish(name: string, id: string) {
  for (let i = 0; i < 400; i++, await sleep(1000)) {
    await a.tick(main).catch(() => {});
    const o = a.operations.find((x) => x.id === id)!;
    if (isFinal(o)) return say(name, o.state, o.signature), o;
    if (o.failures >= 3) break;
  }
  throw new Error(name + ": " + a.operations.find((x) => x.id === id)!.error);
}

// The SDK has its own copy of web3.js: everything about pump.fun is done with it.
const need = createRequire(join(sdkDir!, "package.json")), web3 = need("@solana/web3.js"), pump = need("@pump-fun/pump-sdk"), BN = need("bn.js"), { TOKEN_2022_PROGRAM_ID } = need("@solana/spl-token");
const rpc = new web3.Connection(process.env.HELIUS_API_KEY ? `https://devnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}` : RPC, "confirmed"), online = new pump.OnlinePumpSdk(rpc), made = web3.Keypair.generate(), mint = { publicKey: ready ? new web3.PublicKey(ready) : made.publicKey }, creator = web3.Keypair.fromSecretKey(user.secretKey);
const send = (signers: unknown[], ixs: unknown[]) => web3.sendAndConfirmTransaction(rpc, new web3.Transaction().add(web3.ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs), signers) as Promise<string>;
if (!ready) say("token created", mint.publicKey.toBase58(), await send([creator, made], [await pump.PUMP_SDK.createV2Instruction({ mint: mint.publicKey, name: "Test", symbol: "TEST", uri: "https://example.com/t.json", creator: creator.publicKey, user: creator.publicKey, mayhemMode: false })]));

await finish("deposit 0.1 SOL", await a.deposit(SOL, 100_000_000n, main.address));
await finish("fresh wallet, 0.05 SOL", await a.issue(SOL, 50_000_000n));
const w = a.wallets[0]!, wallet = web3.Keypair.fromSecretKey(base58.decode(exportWalletBase58(a.walletKey(w.index)))), me = wallet.publicKey;
assert.equal(me.toBase58(), w.address);
const [global, feeConfig] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig()]), quoteAmount = new BN(10_000_000);
const s = await online.fetchBuyState(mint.publicKey, me, TOKEN_2022_PROGRAM_ID);
const amount = pump.getBuyV3TokenAmountFromQuoteAmount({ global, feeConfig, mintSupply: s.bondingCurve.tokenTotalSupply, bondingCurve: s.bondingCurve, amount: quoteAmount, curveBaseTokenBalance: s.curveBaseTokenBalance });
say("bought from", w.address, await send([wallet], await pump.PUMP_SDK.buyExactQuoteInV3Instructions({ bondingCurve: s.bondingCurve, associatedUserAccountInfo: s.associatedUserAccountInfo, mint: mint.publicKey, user: me, quoteAmount, amount, slippage: 5, quoteTokenProgram: s.quoteTokenProgram })));
const held = async () => BigInt((await rpc.getParsedTokenAccountsByOwner(me, { mint: mint.publicKey })).value[0]?.account.data.parsed.info.tokenAmount.amount ?? 0);
const got = await held();
assert.ok(got > 0n);
say("  tokens on the wallet:", String(got));
const q = await online.fetchSellState(mint.publicKey, me, TOKEN_2022_PROGRAM_ID), all = new BN(String(got));
const back = pump.getSellSolAmountFromTokenAmount({ global, feeConfig, mintSupply: q.bondingCurve.tokenTotalSupply, bondingCurve: q.bondingCurve, amount: all });
say("sold everything", await send([wallet], await pump.PUMP_SDK.sellV3Instructions({ bondingCurve: q.bondingCurve, mint: mint.publicKey, user: me, amount: all, quoteAmount: back, slippage: 5, quoteTokenProgram: q.quoteTokenProgram })));
assert.equal(await held(), 0n);
const before = await chain.balance(w.address);
await finish("Send it back", await a.sendBack(w.index));
assert.equal(await chain.balance(w.address), 0n);
assert.equal((await chain.tokenAccounts(w.address)).length, 0, "empty token account closed, rent returned");
say("  the wallet had", String(before), "lamports, returned to the account", String(a.history.find((x) => x.type === "return")!.amount), "including the token account rent");
const seen = new Set<string>();
for (const x of await rpc.getSignaturesForAddress(me)) {
  const t = await rpc.getTransaction(x.signature, { maxSupportedTransactionVersion: 1, commitment: "confirmed" }), m = t.transaction.message;
  for (const k of [...(m.staticAccountKeys ?? m.accountKeys), ...(t.meta?.loadedAddresses?.writable ?? []), ...(t.meta?.loadedAddresses?.readonly ?? [])]) seen.add(String(k));
}
// Here the main wallet is also the token creator, so the trade shows it as the creator: from here on we do not search for its address.
say("  addresses in the wallet history:", seen.size);
while ((await a.maxSpend(SOL)) > 1_000_000n) await finish("withdrawal", await a.withdraw(SOL, await a.maxSpend(SOL), main.address));
process.exit(0);
