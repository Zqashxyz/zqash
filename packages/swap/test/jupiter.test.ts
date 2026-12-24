import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { JUPITER_PROGRAM, SOL_MINT, SwapError, buildFillTx, jupiterSwap, type FillOrder, type SwapFailure } from "../src/index.ts";
import { PROGRAM, VAULT_AUTH } from "./svm.ts";

const key = () => Keypair.generate().publicKey, filler = key();
const order: FillOrder = { nullifier: new Uint8Array(32).fill(3), amountIn: 100n, minOut: 9_900n, recipient: key(), rentPayer: key() };
const meta = (k: PublicKey, isSigner = false) => ({ pubkey: k.toBase58(), isSigner, isWritable: true });
const ata = (mint: PublicKey) => ({ programId: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), accounts: [meta(filler, true), meta(key()), meta(filler), meta(mint), meta(key()), meta(TOKEN_PROGRAM_ID)], data: "AQ==" });
const usdc = key();
const route = (accounts = 4) => ({ setupInstructions: [ata(usdc), ata(SOL_MINT)], swapInstruction: { programId: JUPITER_PROGRAM.toBase58(), accounts: [meta(filler, true), ...Array.from({ length: accounts }, () => meta(key()))], data: "AAAA" }, cleanupInstruction: null, addressLookupTableAddresses: [] as string[] });
/** A fake Jupiter: answers in order, request bodies in seen. */
function fake(...answers: (Error | [number, unknown, Record<string, string>?])[]) {
  const seen: any[] = [];
  const f = (async (_u: string, o: any) => {
    const a = answers[seen.push(o.body && JSON.parse(o.body)) - 1]!;
    if (a instanceof Error) throw a;
    return new Response(typeof a[1] === "string" ? a[1] : JSON.stringify(a[1]), { status: a[0], headers: a[2] });
  }) as unknown as typeof fetch;
  return { fetch: f, seen };
}
const quote = (out: number) => [200, { outAmount: String(out), otherAmountThreshold: "0", slippageBps: 50 }] as [number, unknown];
const fails = (kind: SwapFailure, wait = 0) => (e: unknown) => e instanceof SwapError && e.kind === kind && e.wait === wait;

test("Jupiter refusals can be told apart", async () => {
  const run = (...a: Parameters<typeof fake>) => jupiterSwap(order, filler, 100n, fake(...a));
  await assert.rejects(run([400, { error: "No routes found", errorCode: "NO_ROUTES_FOUND" }]), fails("no-route"));
  await assert.rejects(run([429, "slow down", { "retry-after": "7" }]), fails("limited", 7));
  await assert.rejects(run([502, "<html>"]), fails("unavailable"));
  await assert.rejects(run([200, "<html>"]), fails("unavailable"));
  await assert.rejects(run(new Error("socket hang up")), fails("unavailable"));
  await assert.rejects(run(quote(9_999)), fails("price"));
  await assert.rejects(run(quote(20_000), [429, {}]), fails("limited", 5));
});
test("swap threshold: at most 0.5% and not below the order minimum plus the gas fee", async () => {
  for (const [out, bps] of [[20_000, 50], [10_020, 19], [10_000, 0]] as const) {
    const f = fake(quote(out), [200, route()]);
    await jupiterSwap(order, filler, 100n, f);
    const q = f.seen[1].quoteResponse;
    assert.equal(q.slippageBps, bps);
    assert.ok((out * (10_000 - bps)) / 10_000 >= 10_000);
  }
});
test("rent of intermediate token accounts is paid before ZEC is taken, wSOL inside the swap", async () => {
  const s = await jupiterSwap(order, filler, 100n, fake(quote(20_000), [200, route()]));
  assert.deepEqual(s.before.map((i) => i.keys[3]!.pubkey.toBase58()), [usdc.toBase58()]);
  assert.deepEqual(s.instructions.map((i) => i.programId.toBase58()), [ASSOCIATED_TOKEN_PROGRAM_ID, JUPITER_PROGRAM].map(String));
});
test("we do not sign a foreign program or a foreign signer", async () => {
  const a = route(), b = route();
  a.setupInstructions.push({ programId: "11111111111111111111111111111111", accounts: [meta(filler, true), meta(key())], data: "AgAAAADKmjsAAAAA" });
  b.swapInstruction.accounts.push(meta(key(), true));
  for (const x of [a, b]) await assert.rejects(jupiterSwap(order, filler, 100n, fake(quote(20_000), [200, x])), fails("untrusted"));
});
test("a route that did not fit into 1232 bytes is a separate refusal", async () => {
  const build = async (n: number) => {
    const swap = await jupiterSwap(order, filler, 100n, fake(quote(20_000), [200, route(n)]));
    return buildFillTx(PROGRAM, { order, filler, swap, pay: { keep: 100n }, solVault: VAULT_AUTH, tables: [], blockhash: key().toBase58() });
  };
  assert.ok((await build(3)).serialize().length <= 1232);
  for (const n of [25, 60]) await assert.rejects(build(n), fails("too-big"));
});
