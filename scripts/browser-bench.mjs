// Time and memory of the prover in real Chrome: WASM in one Web Worker, no threads.
//   node browser-bench.mjs <chrome> <bench.wasm> [repeats] [CPU slowdown]
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [chrome, wasm, reps = "5", slow = "1"] = process.argv.slice(2);
const body = `
const bench = async (set, reps) => {
  const { instance } = await WebAssembly.instantiateStreaming(fetch("/p.wasm"));
  const x = instance.exports, t = [];
  let len = 0;
  for (let i = 0; i < reps; i++) {
    x.sample(set);
    crypto.getRandomValues(new Uint8Array(x.memory.buffer, x.input(), 32));
    const a = performance.now();
    len = x.run_prover();
    t.push(Math.round(performance.now() - a));
    if (len < 0) break;
  }
  return { set, bytes: len * 4, ok: len > 0, ms: t, memMB: Math.round(x.memory.buffer.byteLength / 1048576) };
};`;
const page = `<script>${body}
window.inWorker = (set, reps) => new Promise((r, j) => { const w = new Worker("/w.js"); w.onmessage = (e) => { w.terminate(); r(e.data); }; w.onerror = (e) => j(e.message); w.postMessage([set, reps]); });
</script>`;
const files = {
  "/": ["text/html", page],
  "/w.js": ["text/javascript", body + "\nonmessage = async (e) => postMessage(await bench(...e.data));"],
  "/p.wasm": ["application/wasm", readFileSync(wasm)],
};
const srv = createServer((q, r) => {
  const m = files[q.url];
  if (!m) return r.writeHead(404).end();
  r.writeHead(200, { "content-type": m[0] }).end(m[1]);
}).listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const dir = mkdtempSync(join(tmpdir(), "zqchrome-"));
const c = spawn(chrome, ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const ws = await new Promise((r) => { let b = ""; c.stderr.on("data", (d) => { b += d; const m = b.match(/ws:\/\/\S+/); if (m) r(m[0]); }); });
const base = "http://" + new URL(ws).host;
const ver = await (await fetch(base + "/json/version")).json();
const tab = await (await fetch(`${base}/json/new?http://127.0.0.1:${srv.address().port}/`, { method: "PUT" })).json();
const s = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r) => (s.onopen = r));
let id = 0;
const call = (method, params = {}) => new Promise((r) => { const n = ++id; const h = (e) => { const m = JSON.parse(e.data); if (m.id === n) { s.removeEventListener("message", h); r(m.result ?? m); } }; s.addEventListener("message", h); s.send(JSON.stringify({ id: n, method, params })); });
await new Promise((r) => setTimeout(r, 1000));
console.log(ver.Browser, "| wasm", files["/p.wasm"][1].length, "bytes | CPU slowdown", slow);
// The CPU slowdown in DevTools affects only the main thread, so with it we compute on the page.
if (+slow > 1) await call("Emulation.setCPUThrottlingRate", { rate: +slow });
for (const [set, name] of [[1, "P1"], [101, "L4"], [2, "P2"], [3, "P3"], [104, "L5M110"], [105, "L4M110"], [106, "Q128"], [107, "Q160"]]) {
  const r = await call("Runtime.evaluate", { expression: `${+slow > 1 ? "bench" : "inWorker"}(${set}, ${reps})`, awaitPromise: true, returnByValue: true });
  const v = r.result?.value ?? r;
  if (v.ms) v.median = [...v.ms].sort((a, b) => a - b)[v.ms.length >> 1];
  console.log(name, JSON.stringify(v));
}
c.kill();
srv.close();
process.exit(0);
