// How long a proof of holding takes in a browser worker, and how much memory. Nothing goes to the network.
//   node test/hold-speed.mjs <chrome>   or: node test/hold-speed.mjs webkit
import http from "node:http";
import { readFileSync } from "node:fs";
import * as playwright from "playwright-core";
import { commitment, compress, digestBytes, holdJob, ownerOf } from "../../packages/account/src/index.ts";

const js = new URL("../../crates/hold-wasm/js/", import.meta.url), ZERO = Array(8).fill(0);
// A pool with a thousand deposits of a coin, three of them are ours.
const { Tree } = await import("../../packages/account/src/tree.ts"), tree = new Tree(), events = [], notes = [];
for (let i = 0; i < 1000; i++) {
  const sk = Array.from({ length: 8 }, (_, k) => i * 8 + k + 1), rho = sk.map((x) => x + 9), amount = BigInt(1_000_000 + i), cm = commitment(compress(ownerOf(sk), rho), 256, amount), index = tree.size;
  tree.append(cm);
  tree.append(ZERO);
  events.push({ time: i, signature: "", event: { type: "deposit", index, rootSeq: BigInt(i + 1), root: tree.root, asset: 256, amount, cm } });
  if (i % 400 === 0) notes.push({ sk, rho, amount, index });
}
const t0 = performance.now(), { job } = holdJob({ events, at: 1000, count: 1000, notes, asset: 256, purpose: 1, period: 1, least: 3_000_000n, context: new Uint8Array(32) });
console.log(`the witness of a pool with 1000 deposits: ${Math.round(performance.now() - t0)} ms in Node`);
const plain = JSON.stringify(job, (_, v) => (typeof v === "bigint" ? { big: String(v) } : v instanceof Uint8Array ? { bytes: [...v] } : v));
const worker = `import { loadHold } from "/hold.mjs";
onmessage = async (e) => { try { const job = JSON.parse(e.data, (_, v) => (typeof v !== "object" || !v ? v : v.big ? BigInt(v.big) : v.bytes ? Uint8Array.from(v.bytes) : v)); const h = await loadHold(await (await fetch("/zqash_hold.wasm")).arrayBuffer()), out = []; for (let i = 0; i < 3; i++) { const t = performance.now(), proof = h.prove(job), ms = performance.now() - t; out.push([Math.round(ms), proof.length, h.verify({ publics: job.publics, proof })]); } postMessage({ out, memory: h.memoryBytes() }); } catch (x) { postMessage({ out: String(x), memory: 0 }); } };`;
const srv = http.createServer((q, r) => {
  const f = { "/hold.mjs": ["text/javascript", () => readFileSync(new URL("hold.mjs", js))], "/zqash_hold.wasm": ["application/wasm", () => readFileSync(new URL("zqash_hold.wasm", js))], "/w.js": ["text/javascript", () => worker], "/": ["text/html", () => "<title>x</title>"] }[q.url];
  f ? r.writeHead(200, { "content-type": f[0] }).end(f[1]()) : r.writeHead(404).end();
}).listen(0, "127.0.0.1");
await new Promise((ok) => srv.once("listening", ok));
void digestBytes;
for (const [engine, slow] of process.argv[2] === "webkit" ? [["webkit", 1], ["firefox", 1]] : [["chromium", 1], ["chromium", 4]]) {
  const b = await playwright[engine].launch(engine === "chromium" ? { executablePath: process.argv[2], args: ["--no-sandbox"] } : {}), p = await b.newPage();
  await p.goto(`http://127.0.0.1:${srv.address().port}/`);
  // The slowdown of DevTools does not reach a worker: there the proof runs on the page itself.
  if (slow > 1) await (await p.context().newCDPSession(p)).send("Emulation.setCPUThrottlingRate", { rate: slow });
  const run = slow > 1 ? `(async () => { let answer; globalThis.postMessage = (x) => (answer = x); const m = await import("/w.js"); await onmessage({ data: ${JSON.stringify(plain)} }); return answer; })()` : `new Promise((ok, no) => { const w = new Worker("/w.js", { type: "module" }); w.onmessage = (e) => ok(e.data); w.onerror = (e) => no(new Error(e.message)); w.postMessage(${JSON.stringify(plain)}); })`;
  const r = await p.evaluate(run);
  console.log(engine, slow > 1 ? `slowed down ${slow} times` : "", "ms, bytes, verified:", JSON.stringify(r.out), Math.round(r.memory / 1e6) + " MB");
  await b.close();
}
srv.close();
