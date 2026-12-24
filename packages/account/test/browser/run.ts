// node test/browser/run.ts <chrome>
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { Transaction } from "@solana/web3.js";
import { base64, decode, encode, unbase64 } from "../../src/index.ts";
import { Wallet, World } from "../sim.ts";
const js = (await build({ entryPoints: [new URL("page.ts", import.meta.url).pathname], bundle: true, write: false, format: "iife", platform: "browser", define: { global: "globalThis" }, inject: [new URL("shim.ts", import.meta.url).pathname], minify: true })).outputFiles[0]!.text;
const srv = createServer((q, r) => (q.url === "/a.js" ? r.setHeader("content-type", "text/javascript").end(js) : r.setHeader("content-type", "text/html").end('<!doctype html><script src="/a.js"></script>'))).listen(0);
const url = `http://localhost:${(srv.address() as any).port}/`;
const w = new World(), main = new Wallet(), ONE = 1_000_000_000n;
w.add(w.sol, main.address, 20n * ONE);
let slow = 0, inside = 0, most = 0;
const api: Record<string, any> = {
  cfg: () => ({ programId: w.cfg.programId.toBytes(), pool: w.cfg.pool.toBytes(), tree: w.cfg.tree.toBytes(), cluster: w.cfg.cluster, mint: w.cfg.mints[0]!.toBytes(), main: main.address }),
  sign: async (raw: Uint8Array) => new Uint8Array((await main.sign(Transaction.from(raw))).serialize()),
};
const profile = mkdtempSync(join(tmpdir(), "zqb-"));
const open = async () => {
  const c = await chromium.launchPersistentContext(profile, { executablePath: process.argv[2]!, headless: true, args: ["--no-sandbox"] });
  await c.exposeFunction("call", async (p: string, a: string) => {
    const [g, n] = p.split("."), args = decode<any[]>(unbase64(a));
    inside++; most = Math.max(most, inside);
    if (p === "prover.prove" && slow) await new Promise((r) => setTimeout(r, slow));
    try { return base64(encode({ v: await (api[p] ?? (w as any)[g!][n!])(...args) })); } finally { inside--; }
  });
  return c;
};
const page = async (c: Awaited<ReturnType<typeof open>>) => { const p = await c.newPage(); p.on("pageerror", (e) => console.log("page error:", e.message)); await p.goto(url); return p; };
const ev = (p: any, body: string) => p.evaluate(`(async () => { const x = globalThis.x ??= await boot(); const S = (v) => JSON.stringify(v, (_, y) => typeof y === "bigint" ? String(y) : y); ${body} })()`);

let c = await open(), p = await page(c);
const file = await ev(p, `if (!x.fresh) throw 1; await x.a.confirmBackup(x.file); await x.a.deposit(1, 5000000000n, x.main.address); await x.a.tick(x.main); await x.a.tick(); return x.file`);
console.log("deposited:", await ev(p, "return S(x.a.balance(1))"));
// We close the tab in the middle of a proof.
slow = 3000;
await ev(p, `await x.a.issue(1, 1000000000n); x.a.tick(); await new Promise((r) => setTimeout(r, 1500)); return 0`);
await c.close();
console.log("browser closed during the proof, requests at the relayer:", w.jobs.size);
assert.ok(w.jobs.size === 0);
slow = 300; inside = 0; most = 0;
c = await open(); p = await page(c);
const st = await ev(p, "if (x.fresh) throw 1; return x.a.operations.at(-1).state");
console.log("opened again, the key and the operation are in place:", st);
assert.equal(st, "planned");
// Two tabs at once.
const q = await page(c);
await Promise.all([ev(p, "await x.a.tick()"), ev(q, "await x.a.tick()")]);
console.log("two tabs: concurrent calls at most", most, "| requests:", w.jobs.size);
assert.ok(most <= 2 && [...w.jobs].length === 1);
w.advance(20);
console.log("result:", await ev(q, "await x.a.tick(); return S({ b: x.a.balance(1), w: x.a.wallets, h: x.a.history.map((h) => h.type) })"));
const addr = await ev(q, "return x.a.wallets[0].address");
assert.equal(w.sol.get(addr), ONE);
// What the browser storage contains.
const dump = await ev(q, `const db = await new Promise((r) => { const o = indexedDB.open("zqash"); o.onsuccess = () => r(o.result) }); const g = (s) => new Promise((r) => { const o = db.transaction(s).objectStore(s).getAll(); o.onsuccess = () => r(o.result) }); const d = (await g("data")).map((u) => String.fromCharCode(...u)).join(); const v = (await g("vault"))[0]; let ex = "denied"; try { await crypto.subtle.exportKey("raw", v.wrap); ex = "ALLOWED" } catch {} return { leak: [x.key.toString(), x.a.wallets[0].address, "issue"].some((s) => d.includes(s)), ex, extractable: v.wrap.extractable }`);
console.log("storage:", JSON.stringify(dump));
assert.deepEqual(dump, { leak: false, ex: "denied", extractable: false });
await ev(q, "await x.vault.forget(); return 0");
const r = await page(c);
assert.equal(await ev(r, "return x.fresh"), true);
console.log("sign out: the key is erased, key file", JSON.parse(file as string).format);
await c.close(); srv.close();
console.log("BROWSER OK");
