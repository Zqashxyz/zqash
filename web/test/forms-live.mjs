// The live site with an account that has a history: opens it by its key file, looks at the balance, opens Add, Fresh wallet, Send it back and Withdraw. Nothing is sent.
//   node test/forms-live.mjs <chrome> <account key file> <1440|390> <screenshots>
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const [chrome, keyFile, width, shots] = process.argv.slice(2), phone = width === "390", lines = [];
mkdirSync(shots, { recursive: true });
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), c = await b.newContext({ viewport: { width: Number(width), height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone });
c.on("console", (m) => ["error", "warning"].includes(m.type()) && lines.push(m.text()));
c.on("weberror", (e) => lines.push("pageerror: " + e.error().message));
const p = await c.newPage(), menu = (name) => p.getByRole("navigation", { name: "Main" }).getByRole("button", { name, exact: true }).click();
await p.goto("https://app.zqash.xyz");
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await p.locator('[data-test="go-add"]').first().waitFor({ state: "attached", timeout: 60_000 });
await p.waitForTimeout(9000);
console.log("balance", await p.locator('[data-test="balance"],[data-test="balance-2"]').allInnerTexts());
console.log("drops in the menu:", await p.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Drops", exact: true }).count());
await p.screenshot({ path: `${shots}/${width}-old-home.png` });
for (const id of ["go-add", "go-issue", "go-withdraw"]) {
  const e = p.locator(`[data-test="${id}"]`).locator("visible=true").first();
  if (!(await e.count()) || !(await e.isEnabled())) { console.log(id, "not available"); continue; }
  await e.click();
  await p.waitForTimeout(900);
  await p.screenshot({ path: `${shots}/${width}-old-${id}.png` });
  console.log(id, "opened:", (await p.locator("#right").innerText().catch(() => "")).split("\n").slice(0, 4).join(" | "));
  await p.reload();
  await p.getByRole("navigation", { name: "Main" }).waitFor();
  await p.waitForTimeout(2500);
}
for (const n of ["Wallets", "History"]) { await menu(n); await p.waitForTimeout(700); await p.screenshot({ path: `${shots}/${width}-old-${n}.png` }); console.log(n, (await p.locator("#left").innerText()).split("\n").slice(0, 14).join(" | ")); }
console.log("console:", lines.length, [...new Set(lines)].join("\n "));
await b.close();
process.exit(0);
