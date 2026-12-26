import { ORDERS } from "./wide.ts";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { scrypt } from "@noble/hashes/scrypt.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { base58 } from "@scure/base";
import { P, base64, concat, equal, hex, randomBytes, u64le, unbase64, utf8, view, type Digest } from "./bytes.ts";

/** The network and pool the secrets are derived for. Another pool or network: other secrets. */
export interface Scope {
  /** genesis hash */
  cluster: Uint8Array;
  pool: Uint8Array;
}

const PREFIX = utf8("zqash-account-key/1");
const checksum = (key: Uint8Array) => sha256(concat(PREFIX, key)).slice(0, 4);

export interface FreshWallet {
  index: number;
  address: string;
  /** 64 bytes: seed and public key, Solana format */
  secretKey: Uint8Array;
}

/** The account key: 32 random bytes. Everything else is derived from it, it never leaves. */
export let cancelSecret: (k: AccountKey, s: Scope, n: bigint) => Uint8Array;
export class AccountKey {
  readonly #key: Uint8Array;
  constructor(key: Uint8Array) {
    if (key.length !== 32) throw new Error("account key: 32 bytes required");
    this.#key = key.slice();
  }
  static generate(): AccountKey {
    return new AccountKey(randomBytes(32));
  }
  #derive(purpose: string, length: number, ...info: Uint8Array[]): Uint8Array {
    return hkdf(sha256, this.#key, utf8("zqash/account/v1"), concat(utf8(purpose), Uint8Array.of(0), ...info), length);
  }
  #field(purpose: string, s: Scope, n: bigint): Digest {
    const b = view(this.#derive(purpose, 64, s.cluster, s.pool, u64le(n)));
    return Array.from({ length: 8 }, (_, i) => Number(b.getBigUint64(i * 8, true) % BigInt(P)));
  }
  /** Spending secret and randomness of a note by its number (SPEC.md, section 2). */
  noteSecrets(s: Scope, n: bigint) {
    return { sk: this.#field("note/sk", s, n), rho: this.#field("note/rho", s, n) };
  }
  noteCipherKey = (s: Scope) => this.#derive("note/cipher", 32, s.cluster, s.pool);
  /** One spending secret and one cipher key for everything others send here (drops.ts). 1: the address for drops of hidden $ZQASH, nobody can connect it with the first one. */
  dropKeys = (s: Scope, n: 0 | 1 = 0) => ({ sk: this.#field("drop/sk", s, BigInt(n)), cipher: this.#derive("drop/cipher", 32, s.cluster, s.pool, ...(n ? [Uint8Array.of(n)] : [])) });
  /** Ticket secrets (tickets.ts): the same on any device with this key. */
  ticketSecret = (s: Scope, purpose: "nonce" | "blind", id: string, length: number) => this.#derive("ticket/" + purpose, length, s.cluster, s.pool, utf8(id));
  /** Cancels an order (limits.ts). It becomes public when it is used, and it is good for that order only. */
  static {
    if (ORDERS) cancelSecret = (k, s, n) => k.#derive("limit/cancel", 32, s.cluster, s.pool, u64le(n));
  }
  storageKey = (s: Scope) => this.#derive("storage", 32, s.cluster, s.pool);
  /** Record name in the local storage. The key cannot be learned from it. */
  storageName = (s: Scope) => hex(this.#derive("storage/name", 16, s.cluster, s.pool));

  /** A fresh Solana wallet by number. Depends on the network but not on the pool: a new pool does not change addresses. */
  wallet(cluster: Uint8Array, index: number): FreshWallet {
    if (!Number.isInteger(index) || index < 0 || index >= 0xffffffff) throw new Error("wallet number out of range");
    const n = new Uint8Array(4);
    view(n).setUint32(0, index, true);
    const seed = this.#derive("wallet", 32, cluster, n);
    const pub = ed25519.getPublicKey(seed);
    return { index, address: base58.encode(pub), secretKey: concat(seed, pub) };
  }

  /** Key string: base58 of version, key and checksum. */
  toString(): string {
    return "zq1" + base58.encode(concat(this.#key, checksum(this.#key)));
  }
  static parse(text: string): AccountKey {
    const t = text.trim();
    if (!t.startsWith("zq1")) throw new KeyFileError("not-a-key");
    let b: Uint8Array;
    try {
      b = base58.decode(t.slice(3));
    } catch {
      throw new KeyFileError("damaged");
    }
    if (b.length !== 36 || !equal(b.slice(32), checksum(b.slice(0, 32)))) throw new KeyFileError("damaged");
    return new AccountKey(b.slice(0, 32));
  }
  bytes = () => this.#key.slice();
  /** The key must not end up in JSON or a log by accident. */
  toJSON = () => "[account key]";
}

export type KeyFileProblem = "not-a-key" | "damaged" | "newer-version" | "password-needed" | "wrong-password";
export class KeyFileError extends Error {
  readonly problem: KeyFileProblem;
  constructor(problem: KeyFileProblem) {
    super("key file: " + problem);
    this.problem = problem;
  }
}

const FORMAT = "zqash-account-key";
const N = 2 ** 17;
const AAD = utf8(FORMAT + "/1");
const fileKey = (password: string, salt: Uint8Array) => scrypt(utf8(password.normalize("NFKC")), salt, { N, r: 8, p: 1, dkLen: 32, maxmem: 256 * 2 ** 20 });

/** The file to save. With a password the key inside is encrypted (scrypt and XChaCha20-Poly1305). */
export function exportKeyFile(key: AccountKey, password?: string): string {
  if (password === undefined) return JSON.stringify({ format: FORMAT, version: 1, key: key.toString() }, null, 2) + "\n";
  if (!password) throw new Error("empty password");
  const salt = randomBytes(16), nonce = randomBytes(24);
  const box = xchacha20poly1305(fileKey(password, salt), nonce, AAD).encrypt(utf8(key.toString()));
  return JSON.stringify({ format: FORMAT, version: 1, salt: base64(salt), nonce: base64(nonce), encrypted: base64(box) }, null, 2) + "\n";
}
/** Accepts the file or just the key string pasted by hand. */
export function importKeyFile(text: string, password?: string): AccountKey {
  const t = text.replace(/^\uFEFF/, "").trim();
  if (t.startsWith("zq1")) return AccountKey.parse(t);
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(t);
  } catch {
    throw new KeyFileError("not-a-key");
  }
  if (j?.format !== FORMAT) throw new KeyFileError("not-a-key");
  if (j.version !== 1) throw new KeyFileError("newer-version");
  if (typeof j.key === "string") return AccountKey.parse(j.key);
  if (![j.salt, j.nonce, j.encrypted].every((x) => typeof x === "string")) throw new KeyFileError("damaged");
  if (!password) throw new KeyFileError("password-needed");
  let salt, nonce, box;
  try {
    [salt, nonce, box] = [j.salt, j.nonce, j.encrypted].map((x) => unbase64(x as string)) as [Uint8Array, Uint8Array, Uint8Array];
  } catch {
    throw new KeyFileError("damaged");
  }
  if (salt.length !== 16 || nonce.length !== 24) throw new KeyFileError("damaged");
  const k = fileKey(password, salt);
  let plain: Uint8Array;
  try {
    plain = xchacha20poly1305(k, nonce, AAD).decrypt(box);
  } catch {
    throw new KeyFileError("wrong-password");
  }
  return AccountKey.parse(new TextDecoder().decode(plain));
}

/** Export of a fresh wallet. Phantom, Solflare, Backpack and terminals accept base58 of 64 bytes. */
export const exportWalletBase58 = (w: FreshWallet) => base58.encode(w.secretKey);
/** Array of numbers: Solana CLI format, Solflare understands it too. */
export const exportWalletJson = (w: FreshWallet) => JSON.stringify([...w.secretKey]);
