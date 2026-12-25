// A dry run that waits for approval, for the screenshots: test/drops-plan.mjs <password file> [site]
import { readFileSync } from "node:fs";
const [pw, url = "http://127.0.0.1:9481"] = process.argv.slice(2), h = { "content-type": "application/json", "x-zqash-admin": "1" };
const r = await fetch(url + "/admin/api/login", { method: "POST", headers: h, body: JSON.stringify({ password: readFileSync(pw, "utf8").trim() }) }), cookie = r.headers.get("set-cookie").split(";")[0];
await fetch(url + "/admin/api/drops", { method: "POST", headers: { ...h, cookie }, body: JSON.stringify({ auto: false, dailySol: 4 }) });
for (let i = 0; i < 400; i++) {
  const s = (await (await fetch(url + "/admin/api/state", { headers: { cookie } })).json()).drops.state;
  if (i % 30 === 0 || s.plan) console.log(s.note, "|", s.why, s.plan?.id ?? "");
  if (s.plan) break;
  await new Promise((r) => setTimeout(r, 1000));
}
