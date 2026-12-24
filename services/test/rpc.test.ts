import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { Rpc, RpcDown, RpcError } from "../client/index.ts";

const open: Server[] = [];
after(() => open.forEach((s) => (s.closeAllConnections(), s.close())));
/** A node that answers from a list: a number is an HTTP code, anything else is the response body. */
async function node(answers: (number | object)[], headers: Record<string, string> = {}) {
  const at: number[] = [];
  const s = createServer((q, r) => {
    q.resume();
    const a = answers[Math.min(at.length, answers.length - 1)]!;
    at.push(Date.now());
    r.writeHead(typeof a === "number" ? a : 200, { "content-type": "application/json", ...headers });
    r.end(typeof a === "number" ? "{}" : JSON.stringify({ jsonrpc: "2.0", id: 1, ...a }));
  }).listen(0, "127.0.0.1");
  open.push(s);
  await new Promise((ok) => s.once("listening", ok));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/?api-key=SECRET`, at };
}

test("429: the main node rests, the backup answers, then the main one again", async () => {
  const a = await node([429, { result: "a" }], { "retry-after": "2" }), b = await node([{ result: "b" }]);
  const rpc = new Rpc([a.url, b.url], { paceMs: 0 });
  assert.equal(await rpc.call("x"), "b");
  assert.equal(await rpc.call("x"), "b", "during the pause the main one is not touched");
  assert.equal(a.at.length, 1);
  await new Promise((r) => setTimeout(r, 2100));
  assert.equal(await rpc.call("x"), "a", "the last in the list only during the pause");
  assert.deepEqual(rpc.stats, [{ calls: 2, limited: 1 }, { calls: 2, limited: 0 }]);
});
test("one node and a 429: we wait as long as it asks", async () => {
  const a = await node([429, { result: 1 }], { "retry-after": "3" });
  await new Rpc([a.url], { paceMs: 0 }).call("x");
  assert.ok(a.at[1]! - a.at[0]! >= 2900, `pause ${a.at[1]! - a.at[0]!} ms`);
});
test("a real error is not retried, the node address with a key does not get into the text", async () => {
  const a = await node([{ error: { code: -32602, message: "bad params" } }]);
  await assert.rejects(new Rpc([a.url]).call("x"), (e) => e instanceof RpcError && e.code === -32602);
  assert.equal(a.at.length, 1);
  const dead = new Rpc(["http://127.0.0.1:1/?api-key=SECRET"], { paceMs: 0, tries: 1 });
  await assert.rejects(dead.call("x"), (e) => e instanceof RpcDown && !e.message.includes("SECRET") && !String(e.stack).includes("SECRET"));
});
test("requests go no faster than the given pace", async () => {
  const a = await node([{ result: 1 }]), rpc = new Rpc([a.url], { paceMs: 50 });
  await Promise.all(Array.from({ length: 5 }, () => rpc.call("x")));
  assert.ok(a.at[4]! - a.at[0]! >= 180);
});
