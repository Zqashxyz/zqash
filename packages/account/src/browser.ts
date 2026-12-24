import { AccountKey } from "./keys.ts";
import type { Store } from "./codec.ts";

const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
const finished = (t: IDBTransaction) => new Promise<void>((ok, no) => ((t.oncomplete = () => ok()), (t.onabort = t.onerror = () => no(t.error ?? new Error("storage: write was cancelled")))));

export async function openDb(name = "zqash"): Promise<IDBDatabase> {
  const r = indexedDB.open(name, 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore("data");
    r.result.createObjectStore("vault");
  };
  return done(r);
}
/** Asks the browser not to clear the storage when space runs out. */
export const askToPersist = async () => (await navigator.storage?.persist?.()) ?? false;

export class IdbStore implements Store {
  readonly #db: IDBDatabase;
  constructor(db: IDBDatabase) {
    this.#db = db;
  }
  async get(name: string) {
    return ((await done(this.#db.transaction("data").objectStore("data").get(name))) as Uint8Array | undefined) ?? null;
  }
  async put(entries: Record<string, Uint8Array | null>) {
    const t = this.#db.transaction("data", "readwrite", { durability: "strict" });
    const s = t.objectStore("data");
    for (const [k, v] of Object.entries(entries)) v ? s.put(v, k) : s.delete(k);
    await finished(t);
  }
}

/** The account key on this device. Wrapped with a WebCrypto key that cannot be exported from the browser,
 *  so a copy of the profile files or a backup of the storage does not reveal the key by itself. */
export class DeviceVault {
  readonly #db: IDBDatabase;
  constructor(db: IDBDatabase) {
    this.#db = db;
  }
  async save(key: AccountKey) {
    const wrap = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = key.bytes();
    const box = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrap, plain as BufferSource);
    plain.fill(0);
    const t = this.#db.transaction("vault", "readwrite", { durability: "strict" });
    t.objectStore("vault").put({ wrap, iv, box }, "key");
    await finished(t);
  }
  async load(): Promise<AccountKey | null> {
    const r = (await done(this.#db.transaction("vault").objectStore("vault").get("key"))) as { wrap: CryptoKey; iv: Uint8Array; box: ArrayBuffer } | undefined;
    if (!r) return null;
    return new AccountKey(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: r.iv as BufferSource }, r.wrap, r.box)));
  }
  /** Sign out: erases the key and all records. After that only the key file opens the account. */
  async forget() {
    const t = this.#db.transaction(["vault", "data"], "readwrite", { durability: "strict" });
    t.objectStore("vault").clear();
    t.objectStore("data").clear();
    await finished(t);
  }
}
/** Two tabs do not run steps at the same time. */
export const tabLock = <T>(name: string, f: () => Promise<T>): Promise<T> => navigator.locks.request("zqash/" + name, f) as Promise<T>;

export function downloadKeyFile(text: string, name = "zqash-account-key.json") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
