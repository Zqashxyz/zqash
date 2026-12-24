import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { base64, concat, randomBytes, unbase64, utf8 } from "./bytes.ts";

/** JSON that does not lose bigint and bytes. */
export const encode = (v: unknown) =>
  utf8(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? { $n: String(x) } : x instanceof Uint8Array ? { $b: base64(x) } : x)));
export const decode = <T>(b: Uint8Array): T =>
  JSON.parse(new TextDecoder().decode(b), (_, x) => (x && typeof x === "object" ? ("$n" in x ? BigInt(x.$n) : "$b" in x ? unbase64(x.$b) : x) : x)) as T;

/** Local storage. `put` is atomic: either everything is written or nothing. null erases a record. */
export interface Store {
  get(name: string): Promise<Uint8Array | null>;
  put(entries: Record<string, Uint8Array | null>): Promise<void>;
}
export class MemoryStore implements Store {
  data = new Map<string, Uint8Array>();
  async get(name: string) {
    return this.data.get(name)?.slice() ?? null;
  }
  async put(entries: Record<string, Uint8Array | null>) {
    for (const [k, v] of Object.entries(entries)) v ? this.data.set(k, v.slice()) : this.data.delete(k);
  }
}

/** Encrypts records with a key derived from the account key. The record name is authenticated: records cannot be swapped. */
export class SealedStore {
  readonly #store: Store;
  readonly #key: Uint8Array;
  readonly #prefix: string;
  constructor(store: Store, key: Uint8Array, prefix: string) {
    this.#store = store;
    this.#key = key;
    this.#prefix = prefix;
  }
  #name = (n: string) => `${this.#prefix}/${n}`;
  async get(n: string): Promise<Uint8Array | null> {
    const b = await this.#store.get(this.#name(n));
    return b && xchacha20poly1305(this.#key, b.subarray(0, 24), utf8(this.#name(n))).decrypt(b.subarray(24));
  }
  async put(entries: Record<string, Uint8Array | null>) {
    const out: Record<string, Uint8Array | null> = {};
    for (const [n, v] of Object.entries(entries)) {
      const nonce = randomBytes(24);
      out[this.#name(n)] = v && concat(nonce, xchacha20poly1305(this.#key, nonce, utf8(this.#name(n))).encrypt(v));
    }
    await this.#store.put(out);
  }
}
