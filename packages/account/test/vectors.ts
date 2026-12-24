// Test vectors of derivation from the account key. Rewrite: node test/vectors.ts > test/vectors/account.json
// They must not change after launch: old key files would stop opening accounts.
import { hex, digestBytes } from "../src/bytes.ts";
import { AccountKey, exportWalletBase58 } from "../src/keys.ts";
import { SOL, ZEC, commitment, deriveNote, nullifier, ownerOf } from "../src/note.ts";

export function vectors() {
  const cluster = new Uint8Array(32).fill(0xaa), pool = new Uint8Array(32).fill(0xbb);
  return [Uint8Array.from({ length: 32 }, (_, i) => i), new Uint8Array(32).fill(0xff)].map((bytes) => {
    const k = new AccountKey(bytes), s = { cluster, pool };
    return {
      key: k.toString(),
      cluster: hex(cluster),
      pool: hex(pool),
      cipherKey: hex(k.noteCipherKey(s)),
      storageKey: hex(k.storageKey(s)),
      storageName: k.storageName(s),
      notes: [0n, 1n, 2n ** 64n - 1n].map((number) => {
        const n = deriveNote(k, s, number);
        return {
          number: String(number), sk: n.sk, rho: n.rho, owner: hex(digestBytes(ownerOf(n.sk))), partial: hex(digestBytes(n.partial)),
          cmSol: hex(digestBytes(commitment(n.partial, SOL, 1_000_000_000n))), cmZecMax: hex(digestBytes(commitment(n.partial, ZEC, 2n ** 64n - 1n))), nfAt5: hex(digestBytes(nullifier(n.sk, 5))),
        };
      }),
      wallets: [0, 1, 4_000_000_000].map((i) => ({ index: i, address: k.wallet(cluster, i).address, export: exportWalletBase58(k.wallet(cluster, i)) })),
    };
  });
}
if (import.meta.main) console.log(JSON.stringify(vectors(), null, 1));
