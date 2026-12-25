// Three attempts to cheat the program, on chain and with a real proof: a forged proof, a foreign recipient, a second spend of one note.
// We are our own relayer here: the program must stand without the checks of our service. Every attempt is really sent, so it has a signature.
//   node scripts/cheat.ts <rpc> <pool.json> <relay url> <account key with SOL in the pool> <payer key with 0.26 SOL> <amount, lamports> <where the honest withdrawal goes>
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { base64, type Statement } from "../../packages/account/src/index.ts";
import { poolConfig } from "../client/index.ts";
import { sleep } from "../src/log.ts";
import { BUFFER_HEAD, CHUNK, TRANSACT_UNITS, closeBufferIx, createBufferIxs, deliver, legacyTx, transactIxs, v1Tx, writeBufferIx } from "../src/tx.ts";
import { PRIORITY, connect, openAccount, readKey, readPoolFile, say, sol } from "./_common.ts";

const [url, poolPath, relay, accountPath, payerPath, amount, to] = process.argv.slice(2);
if (!to) throw new Error("see the top of the file");
const file = readPoolFile(poolPath!), c = poolConfig(file), chain = await connect(url!, file), me = readKey(payerPath!), start = await chain.balance(me.publicKey.toBase58());
let job: { statement: Statement; proof: Uint8Array } | null = null;
const a = await openAccount(accountPath!, file, chain, relay!, { ports: { relay: { info: async () => ({ relayer: me.publicKey.toBase58(), fee: { 1: 0n, 2: 0n } }), submit: async (j) => void (job = j), status: async () => ({ state: "queued" }), hurry: async () => ({ state: "queued" }), refund: async () => {} } } });
const id = await a.withdraw(1, BigInt(amount!), to);
while (!job) await a.tick();
const { statement: s, proof } = job as { statement: Statement; proof: Uint8Array }, space = proof.length + BUFFER_HEAD;
say(`a real proof for ${sol(s.amount)}, ${proof.length} bytes, note marker ${Buffer.from(new Uint32Array(s.nf1).buffer).toString("hex").slice(0, 16)}…`);

async function upload(bytes: Uint8Array, have?: Keypair) {
  const buf = have ?? Keypair.generate();
  if (!have) assert.equal(await deliver(chain, legacyTx(await chain.blockhash(), [me, buf], createBufferIxs(c, me.publicKey, buf.publicKey, space, await chain.rent(space)), 20_000, PRIORITY)), "ok");
  for (;;) {
    const [x] = await chain.accounts([buf.publicKey]), body = x!.data.subarray(BUFFER_HEAD), bh = await chain.blockhash();
    const left = Array.from({ length: Math.ceil(bytes.length / CHUNK) }, (_, i) => i * CHUNK).filter((at) => !Buffer.from(body.subarray(at, at + CHUNK)).equals(Buffer.from(bytes.subarray(at, at + CHUNK))));
    if (!left.length) return buf;
    for (const at of left) await chain.send(v1Tx(bh, me, [writeBufferIx(c, me.publicKey, buf.publicKey, at, bytes.subarray(at, at + CHUNK))], 20_000, PRIORITY).raw, { skipPreflight: true });
    await sleep(2500);
  }
}
const results: Record<string, { signature: string; result: string; code?: number }> = {};
async function attempt(name: string, buf: Keypair, st: Statement, want: "ok" | ((code: number) => boolean)) {
  const t = legacyTx(await chain.blockhash(), [me], transactIxs(c, me.publicKey, buf.publicKey, st), TRANSACT_UNITS, PRIORITY);
  const sim = (await chain.rpc.call("simulateTransaction", [base64(t.raw), { encoding: "base64", commitment: "confirmed", sigVerify: false }])).value, code = sim.err?.InstructionError?.[1]?.Custom;
  if (want !== "ok") assert.ok(code !== undefined && want(code), `${name}: must be rejected, got ${JSON.stringify(sim.err)}`);
  const r = await deliver(chain, t, { skipPreflight: true });
  assert.equal(r, want === "ok" ? "ok" : "failed", name);
  results[name] = { signature: t.signature, result: r, ...(code !== undefined && { code }) };
  say(`${name}: ${r === "ok" ? "accepted" : `REJECTED by the program, error ${code}`}`, t.signature);
}
const proofError = (x: number) => x >= 1 && x <= 12;
// 1. One number of the proof is changed.
const fake = proof.slice();
fake[4000] = fake[4000]! ^ 1;
const buf = await upload(fake);
try {
  await attempt("forged proof", buf, s, proofError);
  // 2. The proof is real, but the money is asked to another address.
  await upload(proof, buf);
  await attempt("foreign recipient", buf, { ...s, recipient: Keypair.generate().publicKey.toBytes() }, proofError);
  const [none] = await chain.accounts([new PublicKey(s.recipient)]), had = none?.lamports ?? 0n;
  await attempt("honest withdrawal", buf, s, "ok");
  assert.equal(BigInt((await chain.accounts([new PublicKey(s.recipient)]))[0]!.lamports) - had, s.amount);
} catch (e) {
  await deliver(chain, legacyTx(await chain.blockhash(), [me], [closeBufferIx(c, me.publicKey, buf.publicKey)])).catch(() => {});
  throw e;
}
// 3. The same proof again.
const again = await upload(proof);
try {
  await attempt("second spend", again, s, (x) => x === 102);
} finally {
  say("buffer closed, the deposit is back:", await deliver(chain, legacyTx(await chain.blockhash(), [me], [closeBufferIx(c, me.publicKey, again.publicKey)])));
}
say(`spent on all of it: ${sol(start - (await chain.balance(me.publicKey.toBase58())) + (to === me.publicKey.toBase58() ? s.amount : 0n))}`);
console.log(JSON.stringify({ operation: id, recipient: to, amount: String(s.amount), results }, null, 1));
process.exit(0);
