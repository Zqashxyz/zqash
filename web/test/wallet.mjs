// A test Wallet Standard wallet for Playwright. The key stays in Node, the page gets only the signature.
import { Connection, Transaction, VersionedTransaction } from "@solana/web3.js";
import { existsSync, readFileSync } from "node:fs";
import { ed25519 } from "@noble/curves/ed25519.js";

/** By default devnet and the production relayer. Another server: ZQASH_TEST_RPC, ZQASH_TEST_RELAY (host name), ZQASH_TEST_HOSTS (a Chrome rule, for example "MAP *.zqash.internal 127.0.0.1:8443", the certificate is not checked then). */
export const NET = { rpc: process.env.ZQASH_TEST_RPC ?? "https://api.devnet.solana.com", relay: process.env.ZQASH_TEST_RELAY ?? "relay.zqash.xyz", hosts: process.env.ZQASH_TEST_HOSTS };
export const browserArgs = ["--no-sandbox", ...(NET.hosts ? [`--host-resolver-rules=${NET.hosts}`, "--ignore-certificate-errors"] : [])];

/** Sign-in from the button of a wallet: the window of Privy opens, this wallet stands first in it, a press there signs in. */
export async function signIn(page, name = "Phantom") {
  await page.locator(`[data-test="wallet-${name}"]`).click();
  await settled(page, name);
  await page.locator("#privy-modal-content button").getByText(name, { exact: true }).first().click();
}
/** The window slides in and may draw its content twice, in a slow browser this takes a while. Waits until it is still, returns its lines. */
export async function settled(page, name) {
  let was = "", same = 0;
  for (const end = Date.now() + 30_000; Date.now() < end; await page.waitForTimeout(150)) {
    const s = await page.evaluate(() => { const e = document.getElementById("privy-modal-content"), r = e?.getBoundingClientRect(); return e ? `${e.innerText}\n${Math.round(r.top)} ${Math.round(r.height)}` : ""; });
    same = s === was ? same + 1 : 0;
    was = s;
    if (same >= 2 && s.split("\n").includes(name)) return s.split("\n");
  }
  throw new Error(`the window of Privy without ${name}: ${JSON.stringify(was)}`);
}
/** `second`: one more account of the same wallet. `names`: one wallet or several with the same accounts; Phantom, Solflare and Backpack get their real icons. In the page: __deny refuses a transaction, __denyConnect and __denyMessage the other two windows, __hold and __holdConnect leave the windows open (__answer() approves the second one later), __noMessage is a hardware wallet that cannot sign messages, __broken fails without a reason, __switch(1) chooses the other account. */
export async function injectWallet(context, user, names = "Test Wallet", second) {
  const users = [user, ...(second ? [second] : [])], who = (address) => users.find((u) => u.publicKey.toBase58() === address);
  const rpc = new Connection(NET.rpc, "confirmed");
  await context.exposeFunction("__signTx", async (raw, self, address) => {
    const user = who(address);
    // After the signatures (one byte of their count, 64 bytes each) the message starts: the high bit is set in a versioned one, like the swaps of Jupiter.
    const b = Uint8Array.from(raw), v = b[1 + 64 * b[0]] >= 128, t = v ? VersionedTransaction.deserialize(b) : Transaction.from(b);
    v ? t.sign([user]) : t.partialSign(user);
    if (self) await rpc.sendRawTransaction(t.serialize());
    return [...t.serialize()];
  });
  await context.exposeFunction("__signMessage", (m, address) => [...ed25519.sign(Uint8Array.from(m), who(address).secretKey.slice(0, 32))]);
  const icon = (n) => { const f = new URL(`../public/logos/${n.toLowerCase()}.svg`, import.meta.url); return "data:image/svg+xml;base64," + (existsSync(f) ? readFileSync(f) : Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#1b1a1a"/></svg>')).toString("base64"); };
  await context.addInitScript(({ wallets, keys }) => {
    const chains = ["solana:devnet", "solana:mainnet"], features = ["solana:signTransaction", "solana:signMessage"];
    const all = keys.map(({ address, key }) => ({ address, publicKey: Uint8Array.from(key), chains, features })), refuse = () => { throw Object.assign(new Error("User rejected the request."), { code: 4001 }); };
    const active = () => { try { return all[Number(localStorage.getItem("__active") ?? 0)]; } catch { return all[0]; } }, heard = new Set();
    for (const { name, icon } of wallets) {
    let accounts = [];
    globalThis.__switch = (i) => { localStorage.setItem("__active", i); accounts = [active()]; heard.forEach((f) => f({ accounts })); };
    const wallet = {
      version: "1.0.0", name, icon, chains,
      get accounts() { return accounts; },
      features: {
        "standard:connect": { version: "1.0.0", connect: async (o) => { if (globalThis.__denyConnect && !o?.silent) refuse(); if (globalThis.__broken && !o?.silent) throw new Error("Internal error"); if (globalThis.__holdConnect && !o?.silent) await new Promise((ok) => (globalThis.__answer = ok)); return { accounts: (accounts = [active()]) }; } },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => void (accounts = []) },
        "standard:events": { version: "1.0.0", on: (_, f) => (heard.add(f), () => heard.delete(f)) },
        "solana:signMessage": { version: "1.0.0", signMessage: async (...l) => globalThis.__denyMessage ? refuse() : globalThis.__noMessage ? Promise.reject(new Error("Not supported on this device")) : globalThis.__hold ? new Promise(() => {}) : Promise.all(l.map(async (x) => ({ signedMessage: x.message, signature: Uint8Array.from(await __signMessage([...x.message], x.account.address)) }))) },
        "solana:signTransaction": {
          version: "1.0.0", supportedTransactionVersions: ["legacy", 0],
          signTransaction: async (...l) => Promise.all(l.map(async (x) => {
            if (globalThis.__deny) throw new Error("User rejected the request.");
            const signedTransaction = Uint8Array.from(await __signTx([...x.transaction], !!globalThis.__selfSend, x.account.address));
            // Sent it by itself and did not answer: like a wallet whose tab was closed.
            if (globalThis.__selfSend) return (globalThis.__sent = true), new Promise(() => {});
            return { signedTransaction };
          })),
        },
      },
    };
    const register = (api) => api.register(wallet);
    dispatchEvent(Object.assign(new Event("wallet-standard:register-wallet"), { detail: register }));
    addEventListener("wallet-standard:app-ready", (e) => register(e.detail));
    }
  }, { wallets: [names].flat().map((name) => ({ name, icon: icon(name) })), keys: users.map((u) => ({ address: u.publicKey.toBase58(), key: [...u.publicKey.toBytes()] })) });
}
