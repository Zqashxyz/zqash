// The owner switches coins and orders on with the buttons of the panel. On a fresh stand of services/scripts/bags-fork.ts --orders --stay.
//   node test/admin-switch.mjs <chrome> <run folder of the fork> <screenshot folder>
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { chromium } from "playwright-core";

const [chrome, run, shots, url = "http://127.0.0.1:9481"] = process.argv.slice(2), problems = [];
mkdirSync(shots, { recursive: true });
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(run, "keys/admin.json"), "utf8")))), pool = new PublicKey(JSON.parse(readFileSync(join(run, "pool.json"), "utf8")).pool), rpc = new Connection("http://127.0.0.1:8899", "confirmed");
/** The bits in the program itself, not what the page says. */
const bits = async () => (await rpc.getAccountInfo(pool)).data[248];
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
async function open(width, height, flags) {
  const phone = width < 820, c = await b.newContext({ viewport: { width, height }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, timezoneId: "UTC" });
  await c.exposeFunction("__sign", (raw) => { const t = Transaction.from(Uint8Array.from(raw)); t.partialSign(admin); return [...t.serialize()]; });
  await c.addInitScript((address) => {
    // The panel asks the wallet for an address and a signature, nothing else.
    const w = { isPhantom: true, publicKey: { toString: () => address, toBase58: () => address }, connect: async () => ({ publicKey: w.publicKey }), signTransaction: async (t) => { const s = await __sign([...t.serialize({ requireAllSignatures: false, verifySignatures: false })]); return { serialize: () => Uint8Array.from(s) }; } };
    window.solana = w;
    window.phantom = { solana: w };
  }, admin.publicKey.toBase58());
  const p = await c.newPage();
  p.setDefaultTimeout(30_000);
  p.on("pageerror", (e) => problems.push(e.message));
  p.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  p.on("dialog", (d) => (console.log("asked:", d.message().replace(/\s+/g, " ")), d.accept()));
  await p.goto(url + "/admin/#updates");
  await p.locator("input[type=password]").fill(readFileSync(join(run, "password.txt"), "utf8").trim());
  await p.getByRole("button", { name: "Log in" }).click();
  await p.locator("main select").first().waitFor();
  for (const [name, v] of Object.entries(flags)) await p.getByLabel(name).selectOption(v);
  await p.getByRole("button", { name: "Save" }).click();
  await p.waitForTimeout(1500);
  await p.goto(url + "/admin/#limits");
  await p.getByText("Pool, on chain").waitFor();
  return p;
}
const until = async (want) => { for (let i = 0; (await bits()) !== want; i++, await new Promise((r) => setTimeout(r, 500))) assert.ok(i < 60, `the pool has ${await bits()}, wanted ${want}`); };
const snap = async (p, name) => { await p.waitForTimeout(6000); const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); await p.screenshot({ path: `${shots}/${p.viewportSize().width}-${name}.png`, fullPage: true }); assert.ok(wide <= 0, name + " overflows by " + wide); console.log("screen", name); };

assert.equal(await bits(), 0, "after the upgrade everything is off");
let p = await open(1440, 900, { bags: "off", orders: "off" });
assert.ok(!/Bags|Dark Orders/.test(await p.locator("main").innerText()), "off: not a word");
await p.context().close();
p = await open(1440, 900, { bags: "admin", orders: "admin" });
await p.getByRole("button", { name: "Take coins in" }).click();
await until(1);
await p.getByRole("button", { name: "Stop taking coins" }).waitFor();
await p.getByRole("button", { name: "Take orders" }).click();
await until(3);
await p.getByRole("button", { name: "Stop taking orders" }).waitFor();
await snap(p, "admin-on");
await p.context().close();
p = await open(390, 844, { bags: "admin", orders: "admin" });
await snap(p, "admin-on");
// The switches do not touch each other.
await p.getByRole("button", { name: "Stop taking coins" }).click();
await until(2);
await p.getByRole("button", { name: "Stop taking orders" }).click();
await until(0);
console.log("the pool went 0, 1, 3, 2, 0. page errors:", problems.length, problems.join("\n"), "\nADMIN SWITCH DONE");
await b.close();
