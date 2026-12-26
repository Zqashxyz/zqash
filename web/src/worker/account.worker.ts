// The account key lives only here. The page where sign-in runs gets addresses and amounts, but neither the key nor the notes.
import "./buffer.ts";
import { AccountLayout, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, Transaction } from "@solana/web3.js";
import { Account, AccountKey, SOL, ZEC, coins, decode, encode, exportKeyFile, SealedStore, exportWalletBase58, importKeyFile, isFinal, limits, planSweep, vaultAddress, type MainWallet, type Op } from "../../../packages/account/src/index.ts";
import { DeviceVault, IdbStore, openDb, tabLock } from "../../../packages/account/src/browser.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver } from "../../../services/client/index.ts";
import wasmUrl from "../../../crates/wasm/js/zqash_prover.wasm?url";
import { config } from "../config.ts";
import { BagsDesk } from "../bags/worker.ts";
import { OrdersDesk } from "../orders/worker.ts";
import { Gum } from "../perps/api.ts";
import { PerpsDesk } from "../perps/worker.ts";
import type { PerpsCommands } from "../perps/types.ts";
import type { OrdersCommands } from "../orders/types.ts";
import type { BagsCommands } from "../bags/types.ts";
import { DropsDesk } from "../drops/worker.ts";
import { PENDING } from "../supply/types.ts";
import type { SupplyCommands } from "../supply/types.ts";
import { SupplyDesk } from "../supply/worker.ts";
import { Terms } from "../token/worker.ts";
import type { Commands, FromWorker, HistoryView, OpView, Step, ToWorker, View, WalletView } from "../protocol.ts";
import { problemOf } from "./problem.ts";

const send = (m: FromWorker) => postMessage(m);
const file = config.pool, pool = poolConfig(file);
const chain = new RpcChain(new Rpc(config.rpc, { without: config.rpcWithout }), { priority: file.cluster === "mainnet" ? "auto" : 0 });
const relay = new HttpRelay(config.relay), feed = config.relay + "/feed", quotes = new HttpQuotes(feed);

// Proof: a new worker every time
let compiled: Promise<WebAssembly.Module> | undefined;
const wasm = () => (compiled ??= WebAssembly.compileStreaming(fetch(wasmUrl)).catch((e) => ((compiled = undefined), Promise.reject(e))));
async function prove(job: object): Promise<Uint8Array> {
  const module = await wasm(), w = new Worker(new URL("./prover.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise((ok, no) => {
      w.onmessage = (e) => (e.data.proof ? ok(e.data.proof) : no(new Error(e.data.error)));
      w.onerror = () => no(new Error("prover"));
      w.postMessage({ module, job });
    });
  } finally {
    w.terminate();
  }
}
// The port expects a synchronous prover but is async itself: the promise passes through it.
const prover = wasmProver({ prove: prove as unknown as (a: object) => Uint8Array }, file.params);

// Account
let vault: DeviceVault, store: IdbStore;
let key: AccountKey | null = null, account: Account | null = null;
let takeFee: bigint | undefined, orderInfo: { fee: bigint; min: bigint } | undefined;
let seen = new Set<string>(), relayFee: Record<number, bigint> = {}, online = true, synced = false, visible = true;
const balances = new Map<string, bigint>();

async function open(k: AccountKey, restored: boolean) {
  const a = await Account.open({ key: k, pool, store, ports: { feed: new HttpFeed(feed), prover, relay, chain, quotes, discount: supply?.discount ?? terms.tiers }, lock: tabLock, depositFeeBps: file.depositFeeBps }, restored);
  await terms.open(k, a, pool, store, tabLock);
  await drops?.open(k, a, pool, store);
  if (__PERPS__) await openPerps(k, a);
  supply?.open(a);
  key = k;
  account = a;
  push();
  void loop();
  if (__PERPS__) void perpsLoop();
}
function need() {
  if (!account || !key) throw new Error("no-wallet");
  return { a: account, k: key };
}
const readKey = async (s: File | string) => (typeof s === "string" ? s : s.size > 10_000 ? "" : s.text());

// Signature by the main wallet: we ask the page, only a finished public transaction goes there
let asked = 0;
const asks = new Map<number, (m: { tx?: Uint8Array; error?: string }) => void>();
async function askPage(m: (n: number) => FromWorker): Promise<Uint8Array> {
  const n = ++asked, r = await new Promise<{ tx?: Uint8Array; error?: string }>((ok) => (asks.set(n, ok), send(m(n))));
  asks.delete(n);
  if (!r.tx) throw new Error("declined");
  return r.tx;
}
const askTx = (from: string, tx: Uint8Array) => askPage((sign) => ({ sign, tx, from }));
const terms = new Terms({ chain, relay: config.relay, signTx: askTx, signMessage: (from, message) => askPage((signMessage) => ({ signMessage, message, from })) });
const drops = __DROPS__ ? new DropsDesk((from, message) => askPage((signMessage) => ({ signMessage, message, from }))) : null;
const bags = __BAGS__ ? new BagsDesk({ chain, feed: new HttpFeed(feed), pool }) : null;
const orders = __ORDERS__ ? new OrdersDesk({ chain, pool }) : null;
let perps: PerpsDesk | null = null;
const gum = __PERPS__ ? new Gum(self.location.origin + "/api/v1/perps") : null;
async function openPerps(k: AccountKey, a: Account) {
  const scope = { cluster: pool.cluster, pool: pool.pool.toBytes() };
  perps?.close();
  perps = new PerpsDesk({ chain, gum: gum!, store: new SealedStore(store, k.storageKey(scope), k.storageName(scope)), lock: tabLock, wallet: (i) => a.walletKey(i), sendBack: async (i) => (await a.sendBack(i), wake()), changed: push });
  await perps.open();
}
/** Its own pace: a position is watched every two seconds. */
async function perpsLoop() {
  const mine = perps!;
  while (account && perps === mine) {
    await mine.tick().catch(() => {});
    push();
    await sleep(mine.busy ? 700 : 3000);
  }
}
const supply = __SUPPLY__ ? new SupplyDesk({ chain, feed: new HttpFeed(feed), terms, changed: () => push() }) : null;
if (supply) terms.hidden = () => supply.plan;
const mainWallet = (address: string): MainWallet => ({
  address,
  async sign(tx) {
    return Transaction.from(await askTx(address, new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false }))));
  },
});

// What the page sees
const STEP: Record<Op["state"], Step> = { planned: "proof", signing: "wallet", signed: "adding", waiting: "proof", proved: "asking", sent: "sending", ordered: "swapping", done: "done", refunded: "refunded", cancelled: "cancelled", superseded: "cancelled" };
const now = () => Math.floor(Date.now() / 1000);
function opView(o: Op): OpView {
  const s = "outs" in o ? o : null, d = "want" in o ? o : null;
  let step = STEP[o.state];
  const bare = __SUPPLY__ && o.kind === "hide" && o.walletIndex === undefined;
  if ((o.kind === "deposit" || bare) && o.state === "planned") step = "wallet";
  // The wallet window closed together with the tab: we wait to see whether that transaction was sent anyway.
  if (o.state === "signing" && !asks.size) step = "checking";
  if (o.kind === "return" && !isFinal(o)) step = "adding";
  // "asking": the relayer has not confirmed the request or the Now choice yet, closing the tab still matters.
  if (o.state === "sent") step = account?.hurrying(o.id) ? "asking" : o.notBefore > now() ? "scheduled" : "sending";
  const v: OpView = {
    id: o.id, kind: o.kind, step, asset: bare && !o.asset ? (supply!.view?.asset ?? PENDING) : o.asset, amount: (d ? (d.amount ?? d.want) : o.amount) ?? 0n,
    ...(s?.amountOut !== undefined && { amountOut: s.amountOut }), ...(s?.to && { to: s.to }), ...(d && { from: d.from }),
    ...(o.walletIndex !== undefined && { walletIndex: o.walletIndex }), notBefore: s?.notBefore ?? 0,
    ...(s?.queue && o.state === "sent" && { queue: s.queue }),
    ...(o.error && !isFinal(o) && { problem: problemOf(o.error) }),
    canCancel: s ? !isFinal(o) && (!s.submitted || o.state === "waiting") : o.state === "planned",
    createdAt: o.createdAt, ...(o.signature && { signature: o.signature }), seen: seen.has(o.id),
  };
  return bags ? bags.join(account!, o, v, opView) : v;
}
function view(a: Account): View {
  const h = a.history, history: HistoryView[] = [];
  for (const x of h) {
    if (x.type === "internal") continue;
    history.push({
      type: x.order?.status === "refunded" ? "refund" : x.type, asset: x.asset, amount: x.amount, signature: x.signature, time: x.time,
      ...(x.order?.amountOut !== undefined && { amountOut: x.order.amountOut }), ...(orders && x.got !== undefined && { got: x.got }), ...(x.address && { address: x.address }), ...(x.walletIndex !== undefined && { walletIndex: x.walletIndex }),
    });
  }
  const wallets = a.wallets.flatMap((w): WalletView[] => {
    const mine = h.filter((x) => x.walletIndex === w.index), issue = mine.find((x) => x.type === "issue"), balance = balances.get(w.address);
    if (issue?.order?.status === "refunded") return [];
    const back = (mine[0]?.type === "return" || (bags && mine[0]?.type === "hide")) && (balance ?? 0n) < 1_000_000n;
    return [{ index: w.index, address: w.address, state: back ? "returned" : w.funded ? "active" : "coming", ...(balance !== undefined && { balance }), issued: issue?.order?.amountOut ?? (issue?.order ? 0n : (issue?.amount ?? 0n)), time: issue?.time ?? 0 }];
  });
  const t = terms.view;
  return {
    ...(t && { terms: t }), backedUp: a.backedUp, synced, online, relayFee, history, wallets: wallets.reverse(),
    balance: { [SOL]: a.balance(SOL), [ZEC]: a.balance(ZEC) },
    ops: a.operations.filter((o) => !bags?.hidden(o)).filter((o) => !isFinal(o) || (bags && "outs" in o && o.pays && a.operations.some((x) => x.id === o.pays && !isFinal(x))) || o.createdAt > now() - 86_400).map(opView).reverse(),
    ...(bags && { bags: bags.bags(a), labels: bags.labels(a), ...(takeFee !== undefined && { takeFee }) }),
    ...(orders && bags && orderView(a)),
    ...(__PERPS__ && perps?.busy && { perps: perps.view }),
    ...(supply && supplyView(a)),
  };
}
const supplyView = (a: Account): Partial<View> => { const s = supply!.view; return { ...(s && { supply: s }), labels: { ...bags!.labels(a), ...supply!.labels() } }; };
const orderView = (a: Account): Partial<View> => {
  const list = orders!.list(a), sol = bags!.usd(SOL), prices = Object.fromEntries(list.flatMap((o) => { const p = bags!.usd(o.asset); return p === undefined ? [] : [[o.asset, p]]; }));
  return { orders: list, prices, ...(orders!.market && { market: orders!.market }), ...(sol !== undefined && { solUsd: sol }), ...(orderInfo && { orderFee: orderInfo.fee, orderMin: orderInfo.min }) };
};
let last = "";
function push() {
  const v = account && view(account), s = v ? new TextDecoder().decode(encode(v)) : "null";
  if (s === last) return;
  last = s;
  send({ view: v });
}

// Progress of operations
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function tick(main: MainWallet | null = null) {
  const a = account;
  if (!a) return false;
  const watch = setInterval(push, 200);
  try {
    const more = await a.tick(main);
    online = synced = true;
    return more;
  } catch {
    online = false;
    return true;
  } finally {
    clearInterval(watch);
    push();
  }
}
let looping = false, wake = () => {};
async function loop() {
  if (looping) return;
  looping = true;
  for (let n = 0; account; n++) {
    const more = await tick();
    if (!relayFee[SOL]) relayFee = await relay.info().then((x) => (__BAGS__ && (takeFee = x.take), __ORDERS__ && (orderInfo = x.order), x.fee), () => ({}));
    if (visible && n % 4 === 0) await refresh();
    if (visible) await bags?.refresh(account);
    if (visible && orders) await orders.refresh(coins.list(account).length > 0 || limits.list(account).some((o) => o.state === "open"));
    if (visible) await terms.refresh().then(() => terms.sync(balances)).catch(() => {});
    if (visible && supply) void supply.refresh().then(push, () => {});
    push();
    await Promise.race([sleep(!visible ? 20_000 : more ? 2500 : 8000), new Promise<void>((r) => (wake = r))]);
  }
  looping = false;
}
/** One by one: a joint request would show the node that these wallets are linked. */
async function refresh() {
  if (!account) return;
  for (const w of view(account).wallets.filter((x) => x.state === "active").slice(0, 30)) {
    try {
      balances.set(w.address, await chain.balance(w.address));
    } catch {
      return;
    }
  }
}
/** The intention is recorded: show it and wake the loop. */
const go = <T>(x: T) => (push(), wake(), x);

type Impl = { [K in keyof Commands]: (...a: Parameters<Commands[K]>) => Promise<ReturnType<Commands[K]>> };
const commands: Impl = {
  async boot() {
    const db = await openDb();
    vault = new DeviceVault(db);
    store = new IdbStore(db);
    const s = await store.get("seen"), k = await vault.load();
    if (s) seen = new Set(decode<string[]>(s));
    if (k) await open(k, false);
    return { hasKey: !!k };
  },
  create: () =>
    tabLock("vault", async () => {
      const have = await vault.load(), k = have ?? AccountKey.generate();
      if (!have) await vault.save(k);
      await open(k, false);
    }),
  keyFile: async (password) => new Blob([exportKeyFile(need().k, password || undefined)], { type: "application/json" }),
  keyText: async () => need().k.toString(),
  async confirmBackup(source, password) {
    await need().a.confirmBackup(await readKey(source), password);
    push();
  },
  async restore(source, password) {
    const k = importKeyFile(await readKey(source), password);
    await tabLock("vault", async () => {
      const have = await vault.load();
      if (have && have.toString() !== k.toString()) throw new Error("has-account");
      if (!have) await vault.save(k);
      await open(k, true);
    });
  },
  async deposit(asset, amount, from) {
    const id = await need().a.deposit(asset, amount, from, terms.feeFor(from));
    supply?.prepareFee(from);
    push();
    return id;
  },
  async sign(id, from) {
    const { a } = need();
    if (a.operations.find((o) => o.id === id)?.failures) await a.retry(id);
    // Wallet tickets: a new user sees the sign-in window once. Declined or the service is silent: this does not block the deposit.
    if (__SUPPLY__ && a.operations.find((o) => o.id === id)?.kind === "hide") await terms.beforeHide(from);
    else await terms.beforeDeposit(from);
    await tick(mainWallet(from));
    supply?.touch();
    wake();
  },
  issue: async (asset, amount, delay) => go(await need().a.issue(asset, amount, delay, await terms.ticket())),
  async sendBack(index) {
    if (perps?.has(index)) throw new Error("busy");
    return go(await need().a.sendBack(index));
  },
  async terms(wallet) {
    await terms.setWallet(wallet);
    push();
  },
  async signIn(wallet) {
    await terms.prepare(wallet);
    push();
  },
  drops: async (wallet) => drops!.view(wallet),
  dropsJoin: async (wallet) => drops!.join(wallet),
  dropsLeave: async (wallet) => drops!.leave(wallet),
  ...((__BAGS__ ? {
    coinsOn: async (index) => bags!.on(need().a, index),
    hideAndReturn: async (index, mints) => perps?.has(index) ? Promise.reject(new Error("busy")) : go(await need().a.sendBack(index, [], mints)),
    takeOut: async (asset, amount, delay) => go(await coins.takeOut(need().a, asset, amount, delay, await terms.ticket())),
  } satisfies Pick<Impl, keyof BagsCommands> : {}) as Pick<Impl, keyof BagsCommands>),
  ...((__ORDERS__ ? {
    placeOrder: async (asset, parts, life, worth) => go(await limits.place(need().a, asset, parts, life, worth)),
    cancelOrder: async (id) => go(await limits.cancel(need().a, id)),
  } satisfies Pick<Impl, keyof OrdersCommands> : {}) as Pick<Impl, keyof OrdersCommands>),
  ...((__PERPS__ ? {
    perpsGate: () => gum!.gate(),
    perpsMarkets: () => gum!.markets(),
    perpsLook: async (index) => (need(), perps!.look(index)),
    perpsOpen: async (index, o) => {
      if (need().a.operations.some((x) => x.kind === "return" && x.walletIndex === index && !isFinal(x))) throw new Error("busy");
      await perps!.start(index, o);
    },
    perpsLeave: (index) => perps!.leave(index),
    perpsAgain: (index, shown) => perps!.again(index, shown),
  } satisfies Pick<Impl, keyof PerpsCommands> : {}) as Pick<Impl, keyof PerpsCommands>),
  ...((__SUPPLY__ ? {
    supplyBalance: async (wallet) => supply!.balance(wallet),
    async hideTokens(amount, wallet) {
      const ca = supply!.ca;
      if (!ca) throw new Error("coins-off");
      const id = await coins.hideFrom(need().a, ca, amount, wallet);
      push();
      return id;
    },
  } satisfies Pick<Impl, keyof SupplyCommands> : {}) as Pick<Impl, keyof SupplyCommands>),
  buyQuote: (lamports) => terms.tiers.quote(lamports),
  async buy(lamports, minOut, wallet) {
    const signature = await terms.buy(lamports, minOut, wallet);
    push();
    return signature;
  },
  withdraw: async (asset, amount, to, delay) => go(await need().a.withdraw(asset, amount, to, { delay })),
  async hurry(id) {
    const p = need().a.hurry(id);
    push();
    go(await p);
  },
  retry: async (id) => go(await need().a.retry(id)),
  cancel: async (id) => go(await need().a.cancel(id)),
  async seen(id) {
    seen = new Set([...seen, id].slice(-200));
    await store.put({ seen: encode([...seen]) });
    push();
  },
  max: async (asset) => need().a.maxSpend(asset),
  quote: async (amount) => quotes.minOut(amount),
  async mainBalance(address) {
    const [sol, zec] = await chain.accounts([address, getAssociatedTokenAddressSync(pool.mints[0]!, new PublicKey(address), true)]);
    return { [SOL]: sol?.lamports ?? 0n, [ZEC]: zec ? AccountLayout.decode(zec.data).amount : 0n };
  },
  walletSecret: async (index) => exportWalletBase58(need().a.walletKey(index)),
  async inspect(index) {
    const { address } = need().a.walletKey(index), sol = await chain.balance(address);
    balances.set(address, sol);
    const p = planSweep(new PublicKey(address), await chain.tokenAccounts(address));
    push();
    return { sol, extra: p.close.reduce((x, c) => x + c.lamports, 0n), tokens: p.keep.map((t) => ({ mint: t.mint.toBase58(), amount: t.amount })) };
  },
  async trace(index) {
    const { a } = need(), { address } = a.walletKey(index), all = new Set<string>();
    const mains = [...new Set(a.history.filter((x) => x.type === "deposit" && x.address).map((x) => x.address!))];
    // The main wallet does not get into the request: we look for it here, in the answer.
    const list = await chain.rpc.call<{ signature: string }[]>("getSignaturesForAddress", [address, { limit: 10, commitment: "confirmed" }]);
    if (!list.length) throw new Error("retrying");
    for (const s of list) {
      const t = await chain.rpc.call("getTransaction", [s.signature, { commitment: "confirmed", encoding: "json", maxSupportedTransactionVersion: 1 }]);
      if (!t) throw new Error("retrying");
      for (const k of [...t.transaction.message.accountKeys, ...(t.meta?.loadedAddresses?.writable ?? []), ...(t.meta?.loadedAddresses?.readonly ?? [])]) all.add(k);
    }
    return { transactions: list.length, addresses: all.size, fromPool: all.has(vaultAddress(pool, SOL).toBase58()), mains, found: mains.some((m) => all.has(m)) };
  },
  async forget() {
    if (!need().a.backedUp) throw new Error("backup-first");
    key = account = null;
    terms.close();
    drops?.close();
    perps?.close();
    perps = null;
    supply?.close();
    await vault.forget();
    balances.clear();
    seen.clear();
    synced = false;
    push();
    wake();
  },
};

onmessage = async (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if ("visible" in m) {
    visible = m.visible;
    if (visible) wake();
    return;
  }
  if ("signed" in m) return asks.get(m.signed)?.(m);
  try {
    send({ id: m.id, ok: await (commands[m.cmd] as (...a: unknown[]) => Promise<unknown>)(...m.args) });
  } catch (x) {
    // Only the reason code goes out: the error text could contain data.
    send({ id: m.id, error: problemOf(x instanceof Error ? x.message : "") });
  }
};
