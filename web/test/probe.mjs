// A real browser, real workers, devnet: deposit, issue (proof in the browser), return, withdraw.
//   node test/probe.mjs <chrome> <user key with 0.35 SOL>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, Transaction } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { serve } from "./server.mjs";

const [chrome, userPath] = process.argv.slice(2);
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8"))));
const srv = await serve(0, "dist-probe"), url = `http://127.0.0.1:${srv.address().port}/test/probe.html`;
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), c = await b.newContext(), p = await c.newPage();
const t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a);
p.on("console", (m) => m.type() !== "log" && log("console:", m.type(), m.text()));
p.on("pageerror", (e) => log("error:", e.message));
const submits = [];
c.on("request", (r) => r.url().includes("/v1/submit") && submits.push(r.postData()?.length));
await p.exposeFunction("signRaw", (raw) => { const t = Transaction.from(Uint8Array.from(raw)); t.partialSign(user); return [...t.serialize()]; });
await p.goto(url);
log(b.version(), await p.evaluate(() => navigator.userAgent));
const ev = (f, a) => p.evaluate(f, a);
await ev(() => { z.setSigner(async (tx) => Uint8Array.from(await signRaw([...tx]))); });
await ev(async () => { await z.client.boot(); await z.client.create(); await z.client.confirmBackup(await z.client.keyText()); });
const finish = async (name, id) => {
  let was = "";
  for (;;) {
    const o = await ev((id) => { const o = z.getView()?.ops.find((x) => x.id === id); return o && { step: o.step, problem: o.problem, signature: o.signature }; }, id);
    if (o && o.step + o.problem !== was) (was = o.step + o.problem), log(" ", name, o.step, o.problem ?? "");
    if (["done", "refunded", "cancelled"].includes(o?.step)) return log(name, o.signature), assert.equal(o.step, "done"), o.signature;
    if (Date.now() - t0 > 600_000) throw new Error("too long: " + name);
    await p.waitForTimeout(100);
  }
};
const from = user.publicKey.toBase58();
await finish("deposit 0.2", await ev(async (from) => { const id = await z.client.deposit(1, 200000000n, from); void z.client.sign(id, from); return id; }, from));
// How long the page freezes while the proof is computed.
await ev(() => { let t = performance.now(); globalThis.gap = 0; const f = () => { const n = performance.now(); gap = Math.max(gap, n - t); t = n; requestAnimationFrame(f); }; f(); });
const sig = await finish("issue 0.1", await ev(() => z.client.issue(1, 100000000n, 0)));
log("longest page pause during the issue, ms:", Math.round(await ev(() => gap)), "| requests to the relayer:", submits.length, "bytes:", submits);
const w = await ev(() => { const w = z.getView().wallets[0]; return { index: w.index, address: w.address }; });
log("wallet", w.address, "trace:", JSON.stringify(await ev((i) => z.client.trace(i), w.index)));
await finish("refund", await ev((i) => z.client.sendBack(i), w.index));
await finish("withdrawal", await ev(async (to) => z.client.withdraw(1, await z.client.max(1), to, 0), from));
log("tx with a proof from the browser:", sig);
await b.close();
srv.close();
