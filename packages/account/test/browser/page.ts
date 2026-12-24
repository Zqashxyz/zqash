// Test page: real IndexedDB, WebCrypto and Web Locks, an in-memory pool (held by the test outside).
import { Account, AccountKey, SOL, decode, encode, exportKeyFile, base64, unbase64, type Ports } from "../../src/index.ts";
import { DeviceVault, IdbStore, openDb, tabLock } from "../../src/browser.ts";
import { PublicKey, Transaction } from "@solana/web3.js";
declare const call: (path: string, args: string) => Promise<string>;
const remote = (path: string) => async (...a: unknown[]) => decode<{ v: any }>(unbase64(await call(path, base64(encode(a))))).v;
const group = (g: string, names: string[]) => Object.fromEntries(names.map((n) => [n, remote(`${g}.${n}`)])) as any;
async function boot() {
  const cfg = await remote("cfg")();
  const db = await openDb(), vault = new DeviceVault(db);
  let key = await vault.load();
  const fresh = !key;
  if (!key) await vault.save((key = AccountKey.generate()));
  const chain = group("chain", ["blockhash", "blockHeight", "balance", "tokenAccounts", "send", "status", "priority"]);
  const ports: Ports = { feed: group("feed", ["events"]), relay: group("relay", ["info", "submit", "status", "refund"]), chain, quotes: group("quotes", ["minOut"]), prover: { params: 1, prove: remote("prover.prove") } };
  const pool = { programId: new PublicKey(cfg.programId), pool: new PublicKey(cfg.pool), tree: new PublicKey(cfg.tree), cluster: cfg.cluster, mints: [new PublicKey(cfg.mint)] };
  const a = await Account.open({ key, pool, store: new IdbStore(db), ports, lock: tabLock });
  const main = { address: cfg.main, sign: async (t: Transaction) => Transaction.from(await remote("sign")(new Uint8Array(t.serialize({ requireAllSignatures: false })))) };
  return { a, fresh, main, key, vault, file: exportKeyFile(key), SOL, addressOf: (i: number) => a.walletKey(i).address };
}
Object.assign(globalThis, { boot });
