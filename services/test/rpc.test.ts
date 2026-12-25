import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair } from "@solana/web3.js";
import { Rpc, RpcChain, RpcDown, RpcError, RpcRefused } from "../client/index.ts";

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
test("a node closes one method: the next one answers, nobody waits; the other methods still go to the first", async () => {
  const at: string[] = [];
  const s = createServer(async (q, r) => {
    let b = "";
    for await (const x of q) b += x;
    const m = JSON.parse(b).method;
    at.push(m);
    r.writeHead(m === "heavy" ? 403 : 200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, ...(m === "heavy" ? { error: { code: -32602, message: "needs a token" } } : { result: "a" }) }));
  }).listen(0, "127.0.0.1");
  open.push(s);
  await new Promise((ok) => s.once("listening", ok));
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`, b = await node([{ result: "b" }]), t = Date.now(), rpc = new Rpc([url, b.url], { paceMs: 0 });
  assert.deepEqual([await rpc.call("heavy"), await rpc.call("light"), await rpc.call("heavy")], ["b", "a", "b"]);
  assert.deepEqual(at, ["heavy", "light"], "it is not asked for the closed method again");
  assert.ok(Date.now() - t < 900);
  await assert.rejects(new Rpc([url], { paceMs: 0 }).call("heavy"), RpcRefused);
});
test("no search by owner on the node: token accounts are found in the history, only new transactions the second time", async () => {
  const A = Keypair.generate().publicKey.toBase58(), T1 = Keypair.generate().publicKey.toBase58(), T2 = Keypair.generate().publicKey.toBase58(), X = Keypair.generate().publicKey.toBase58(), SPL = TOKEN_PROGRAM_ID.toBase58();
  const txs: Record<string, any> = {
    one: { transaction: { message: { accountKeys: [A, T1, X] } }, meta: { preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, owner: A }, { accountIndex: 2, owner: X }] } },
    two: { transaction: { message: { accountKeys: [A] } }, meta: { loadedAddresses: { writable: [T2], readonly: [] }, preTokenBalances: [{ accountIndex: 1, owner: A }], postTokenBalances: [] } },
  };
  let list = ["one"];
  const asked: string[] = [];
  const rpc = { call: async (m: string, p: any) => {
    if (m === "getTokenAccountsByOwner") throw new RpcRefused(m);
    if (m === "getSignaturesForAddress") return list.slice(0, p[1].until ? list.indexOf(p[1].until) : undefined).map((signature) => ({ signature, err: null }));
    if (m === "getTransaction") return asked.push(p[0]), txs[p[0]];
    // T1 is closed by the time of the second look.
    return { value: p[0].map((k: string) => (k === T2 || (k === T1 && list.length === 1) ? { owner: SPL, lamports: 5, data: ["AA==", "base64"] } : null)) };
  } } as unknown as Rpc;
  const chain = new RpcChain(rpc);
  assert.deepEqual((await chain.tokenAccounts(A)).map((x) => x.address.toBase58()), [T1]);
  list = ["two", "one"];
  assert.deepEqual((await chain.tokenAccounts(A)).map((x) => x.address.toBase58()), [T2]);
  assert.deepEqual(asked, ["one", "two"]);
});
test("requests go no faster than the given pace", async () => {
  const a = await node([{ result: 1 }]), rpc = new Rpc([a.url], { paceMs: 50 });
  await Promise.all(Array.from({ length: 5 }, () => rpc.call("x")));
  assert.ok(a.at[4]! - a.at[0]! >= 140);
});
