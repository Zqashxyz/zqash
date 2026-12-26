import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import { DEFAULTS, type Settings } from "../admin/settings.ts";
import { CLOSED, Countries } from "../perps/country.ts";
import { perpsServer } from "../perps/server.ts";

const list = new Countries(["1.0.0.0,1.0.0.255,DE", "2.0.0.0,2.255.255.255,US", "3.0.0.0,3.0.0.9,HK", "9.0.0.0,9.0.0.255,ZZ", "2a01:4f8::,2a01:4ff:ffff:ffff:ffff:ffff:ffff:ffff,DE", "2600::,26ff:ffff:ffff:ffff:ffff:ffff:ffff:ffff,US"].join("\n"));
const W = "Em6jV57Fi2FEFj1hem6A8aEdwxoPYmFnqSmuNBXLfZ5z", T = "7aZZtwx9NwyjhqU5aEduDi3b4ck3EwQmwf7XzBBrceq5";

test("the country of an address", () => {
  assert.deepEqual(["1.0.0.7", "2.9.9.9", "3.0.0.9", "3.0.0.10", "0.0.0.1", "9.0.0.1", "::ffff:2.0.0.1", "2a01:4f8:1::5", "2607:f8b0::1", "::1", "", "nonsense"].map((x) => list.of(x)), ["DE", "US", "HK", undefined, undefined, undefined, "US", "DE", "US", undefined, undefined, undefined]);
  assert.ok(CLOSED.has("US") && CLOSED.has("SG") && CLOSED.has("CN") && CLOSED.has("PR") && !CLOSED.has("HK") && !CLOSED.has("DE"));
});

async function stand(flag: "on" | "off" | "admin", gumStatus = 200, countries = () => list) {
  const asked: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [], logs: string[] = [], real = [console.log, console.error] as const;
  console.log = console.error = (...a: unknown[]) => void logs.push(a.join(" "));
  const fake = (async (url: string, i: any) => {
    asked.push({ url, method: i.method, headers: i.headers, body: i.body });
    if (gumStatus === 0) throw new TypeError("fetch failed " + url);
    const j = gumStatus !== 200 ? { error: `bad ${W}`, error_code: "TRANSACTION_TIMEOUT" } : url.endsWith("/tradingAccount") ? (i.method === "GET" ? { accounts: [] } : { tradingAccount: T }) : url.includes("/markets") ? [{ symbol: "ZEC", markPrice: 1, secret: 2 }, { symbol: "HYPE" }] : i.method === "GET" ? { serializedTransaction: "AAAA" } : { signature: "sig" };
    return new Response(JSON.stringify(j), { status: gumStatus });
  }) as typeof fetch;
  const s = perpsServer({ settings: (): Settings => ({ ...DEFAULTS, flags: { perps: flag } }), countries, behindProxy: true, fetch: fake }).listen(0, "127.0.0.1");
  await once(s, "listening");
  const call = async (ip: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/perps${path}`, { method: body ? "POST" : "GET", headers: { "x-forwarded-for": ip }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    return [r.status, await r.json()] as const;
  };
  return { asked, logs, call, end: () => { s.close(); [console.log, console.error] = real; } };
}
const DE = "1.0.0.7", US = "2.1.1.1", NOWHERE = "3.0.0.99", way = { owner: W, account: T, amount: "9000000" }, sent = { owner: W, tx: "AAAA" };

test("closed countries and unknown ones cannot open, but always get their money out", async () => {
  const s = await stand("on");
  assert.deepEqual(await s.call(DE, "/gate"), [200, { open: true }]);
  assert.deepEqual(await s.call(DE, "/account", { owner: W }), [200, { account: T }]);
  assert.equal(s.asked.at(-1)!.headers["x-client-country"], "DE");
  assert.deepEqual(await s.call(DE, "/in/build", way), [200, { tx: "AAAA" }]);
  assert.deepEqual(await s.call(DE, "/in/send", sent), [200, { signature: "sig" }]);
  const n = s.asked.length;
  // The client writes the first address of the list, our Caddy the last one.
  for (const ip of [US, NOWHERE, `${DE}, ${US}`, "", "::1"]) {
    if (ip) assert.deepEqual(await s.call(ip, "/gate"), [200, { open: false }]);
    for (const [p, b] of [["/account", { owner: W }], ["/in/build", way], ["/in/send", sent]] as const) assert.equal((await s.call(ip, p, b))[0], 451, ip + p);
  }
  assert.equal(s.asked.length, n, "GUM was not asked");
  for (const ip of [US, NOWHERE]) {
    assert.deepEqual(await s.call(ip, "/out/build", way), [200, { tx: "AAAA" }]);
    assert.deepEqual(await s.call(ip, "/out/send", sent), [200, { signature: "sig" }]);
  }
  assert.ok(s.asked.some((x) => x.headers["x-client-country"] === "US"));
  // GUM never gets an address of a visitor.
  assert.ok(!JSON.stringify(s.asked).includes(US) && !JSON.stringify(s.asked).includes(DE));
  s.end();
});
test("switched off or without the file of countries: only the way out", async () => {
  for (const s of [await stand("off"), await stand("admin"), await stand("on", 200, () => { throw new Error("no file"); })]) {
    assert.deepEqual(await s.call(DE, "/gate"), [200, { open: false }]);
    assert.equal((await s.call(DE, "/in/build", way))[0], 451);
    assert.equal((await s.call(DE, "/out/build", way))[0], 200);
    s.end();
  }
});
test("nothing about a request gets into the log or into an answer, whatever GUM does", async () => {
  for (const status of [0, 400, 429, 500, 504]) {
    const s = await stand("on", status);
    for (const [p, b] of [["/account", { owner: W }], ["/in/build", way], ["/out/build", way], ["/out/send", sent], ["/out/send", { owner: "x", tx: 5 }]] as const) {
      const [code, j] = await s.call(DE, p, b);
      assert.ok(code >= 400, p);
      assert.ok(!JSON.stringify(j).includes(W));
    }
    assert.deepEqual(s.logs, [], "log at " + status);
    s.end();
  }
});
test("markets: only ours and only the fields we show", async () => {
  const s = await stand("on");
  assert.deepEqual(await s.call(US, "/markets"), [200, [{ symbol: "ZEC", markPrice: 1 }]]);
  s.end();
});
