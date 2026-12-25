// Who sees the updates, through the admin panel.   node scripts/flags.ts <site> <file with the admin password> [name=off|admin|on ...]
import { readFileSync } from "node:fs";

const [site, passwordFile, ...want] = process.argv.slice(2);
let cookie = "";
const api = async (path: string, body?: unknown): Promise<any> => {
  const r = await fetch(`${site}/admin/api/${path}`, body === undefined ? { headers: { cookie } } : { method: "POST", body: JSON.stringify(body), headers: { cookie, "content-type": "application/json", "x-zqash-admin": "1" } });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return r.json();
};
await api("login", { password: readFileSync(passwordFile!, "utf8").trim() });
const { settings: s, problems } = await api("state");
const saved = want.length ? (await api("settings", { section: "flags", rev: s.rev, value: { ...s.flags, ...Object.fromEntries(want.map((x) => x.split("="))) } })).settings : s;
console.log(JSON.stringify({ rev: saved.rev, flags: saved.flags, problems, public: ((await (await fetch(site + "/api/v1/config")).json()) as any).flags }));
await api("logout", {});
