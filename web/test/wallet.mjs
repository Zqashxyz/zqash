// A test Wallet Standard wallet for Playwright. The key stays in Node, the page gets only the signature.
import { Connection, Transaction, VersionedTransaction } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";

/** By default devnet and the production relayer. Another server: ZQASH_TEST_RPC, ZQASH_TEST_RELAY (host name), ZQASH_TEST_HOSTS (a Chrome rule, for example "MAP *.zqash.internal 127.0.0.1:8443", the certificate is not checked then). */
export const NET = { rpc: process.env.ZQASH_TEST_RPC ?? "https://api.devnet.solana.com", relay: process.env.ZQASH_TEST_RELAY ?? "relay.zqash.xyz", hosts: process.env.ZQASH_TEST_HOSTS };
export const browserArgs = ["--no-sandbox", ...(NET.hosts ? [`--host-resolver-rules=${NET.hosts}`, "--ignore-certificate-errors"] : [])];

export async function injectWallet(context, user, name = "Test Wallet") {
  const rpc = new Connection(NET.rpc, "confirmed");
  await context.exposeFunction("__signTx", async (raw, self) => {
    // After the signatures (one byte of their count, 64 bytes each) the message starts: the high bit is set in a versioned one, like the swaps of Jupiter.
    const b = Uint8Array.from(raw), v = b[1 + 64 * b[0]] >= 128, t = v ? VersionedTransaction.deserialize(b) : Transaction.from(b);
    v ? t.sign([user]) : t.partialSign(user);
    if (self) await rpc.sendRawTransaction(t.serialize());
    return [...t.serialize()];
  });
  await context.exposeFunction("__signMessage", (m) => [...ed25519.sign(Uint8Array.from(m), user.secretKey.slice(0, 32))]);
  await context.addInitScript(({ name, address, key }) => {
    const chains = ["solana:devnet", "solana:mainnet"], features = ["solana:signTransaction", "solana:signMessage"];
    const account = { address, publicKey: Uint8Array.from(key), chains, features };
    let accounts = [];
    const wallet = {
      version: "1.0.0", name, icon: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#1b1a1a"/></svg>'), chains,
      get accounts() { return accounts; },
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: (accounts = [account]) }) },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => void (accounts = []) },
        "standard:events": { version: "1.0.0", on: () => () => {} },
        "solana:signMessage": { version: "1.0.0", signMessage: async (...l) => Promise.all(l.map(async (x) => ({ signedMessage: x.message, signature: Uint8Array.from(await __signMessage([...x.message])) }))) },
        "solana:signTransaction": {
          version: "1.0.0", supportedTransactionVersions: ["legacy", 0],
          signTransaction: async (...l) => Promise.all(l.map(async (x) => {
            if (globalThis.__deny) throw new Error("User rejected the request.");
            const signedTransaction = Uint8Array.from(await __signTx([...x.transaction], !!globalThis.__selfSend));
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
  }, { name, address: user.publicKey.toBase58(), key: [...user.publicKey.toBytes()] });
}
