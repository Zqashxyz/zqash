// Admin panel. One file without a framework: the page is opened rarely and by one person.
import { Transaction } from "@solana/web3.js";

type Any = any;
type Child = Node | string | number | null | undefined | false;
function h(tag: string, props: Record<string, Any> = {}, ...children: (Child | Child[])[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== "list") (e as Any)[k] = v;
    else e.setAttribute(k, String(v));
  }
  e.append(...children.flat().filter((c): c is Node | string | number => c !== null && c !== undefined && c !== false).map((c) => (c instanceof Node ? c : String(c))));
  return e;
}
const root = document.getElementById("app")!;
let S: Any = null, busy = false;

class Failed extends Error {
  readonly code: number;
  constructor(code: number, m: string) {
    super(m);
    this.code = code;
  }
}
async function api(path: string, body?: unknown): Promise<Any> {
  const r = await fetch("/admin/api/" + path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json", "x-zqash-admin": "1" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Failed(r.status, j.error ?? "HTTP " + r.status);
  return j;
}
let timer = 0;
function toast(text: string, bad = false) {
  document.getElementById("toast")?.remove();
  document.body.append(h("div", { id: "toast", className: bad ? "bad" : "", role: "status" }, text));
  clearTimeout(timer);
  timer = window.setTimeout(() => document.getElementById("toast")?.remove(), bad ? 8000 : 3500);
}
async function act(done: string, f: () => Promise<unknown>) {
  if (busy) return;
  busy = true;
  document.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    await f();
    await load();
    toast(done);
  } catch (e: Any) {
    if (e instanceof Failed && e.code === 401) login();
    toast(e?.message ?? String(e), true);
  } finally {
    busy = false;
    document.querySelectorAll("button").forEach((b) => (b.disabled = false));
  }
}

// Numbers and time
const when = (t: number) => (t ? new Date(t * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "never");
const units = (v: string | bigint, decimals: number) => {
  const s = String(v).padStart(decimals + 1, "0"), at = s.length - decimals;
  return s.slice(0, at) + (s.slice(at).replace(/0+$/, "") && "." + s.slice(at).replace(/0+$/, ""));
};
function parseUnits(text: string, decimals: number): string {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m || (m[2] ?? "").length > decimals) throw new Error("Amount: a number with up to " + decimals + " decimals");
  return String(BigInt(m[1]! + (m[2] ?? "").padEnd(decimals, "0")));
}
const coin = (asset: number) => (asset === 1 ? "SOL" : asset === 2 ? "ZEC" : "asset " + asset), digits = (asset: number) => S.pool?.assets.find((a: Any) => a.asset === asset)?.decimals ?? 9;
const sums = (m: Record<string, string>) => Object.entries(m).map(([k, v]) => `${units(v, digits(Number(k)))} ${coin(Number(k))}`).join(", ") || "0";
const pct = (bps: number) => bps / 100 + "%";

// Fields
const field = (label: string, value: Any, o: Record<string, Any> = {}) => {
  const input = h("input", { value: String(value), inputMode: o.text ? "text" : "decimal", autocomplete: "off", spellcheck: false, ...o.props }) as HTMLInputElement;
  return { el: h("label", { className: o.wide ? "wide" : "" }, label, input), text: () => input.value.trim(), num: () => {
    const n = Number(input.value);
    if (!input.value.trim() || !Number.isFinite(n)) throw new Error(label + ": number needed");
    return n;
  } };
};
const pick = (label: string, value: string, options: [string, string][]) => {
  const s = h("select", {}, options.map(([v, t]) => h("option", { value: v, selected: v === value }, t))) as HTMLSelectElement;
  return { el: h("label", {}, label, s), text: () => s.value };
};
const card = (title: string, ...c: (Child | Child[])[]) => h("section", { className: "card" }, h("h2", {}, title), ...c);
const button = (text: string, f: () => void, className = "") => h("button", { type: "button", className, onclick: f }, text);
const save = (section: string, value: () => Any, done = "Saved") => button("Save", () => act(done, async () => api("settings", { section, rev: S.settings.rev, value: value() })), "main");
const table = (head: string[], rows: (Child | Child[])[][], numeric: number[] = []) =>
  h("div", { className: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, head.map((x, i) => h("th", { className: numeric.includes(i) ? "n" : "" }, x)))), h("tbody", {}, rows.map((r) => h("tr", {}, r.map((x, i) => h("td", { className: numeric.includes(i) ? "n" : "", title: head[i]! }, x)))))));

// The pool admin wallet: it signs, its key is not on the server.
function wallet(): Any {
  const w = window as Any, p = w.phantom?.solana ?? w.solflare ?? w.backpack ?? w.solana;
  if (!p) throw new Error("Open this page in a browser with the pool admin wallet");
  return p;
}
const change = (body: Any) => act("Pool updated", async () => {
  const p = await api("pool/prepare", body), w = wallet();
  await w.connect();
  if (w.publicKey?.toString() !== p.admin) throw new Error("Wrong wallet. Pool admin is " + p.admin);
  if (!confirm(p.text + "\n\nSign with the pool admin wallet?")) throw new Error("Cancelled");
  // While the window waited the transaction could have expired: we take a fresh one.
  const fresh = await api("pool/prepare", body), signed = await w.signTransaction(Transaction.from(Uint8Array.from(atob(fresh.tx), (c) => c.charCodeAt(0))));
  await api("pool/send", { tx: btoa(String.fromCharCode(...signed.serialize())), text: fresh.text });
});

const pages: Record<string, [string, () => (Node | null)[]]> = {
  overview: ["Overview", () => {
    const n = S.numbers, p = S.pool, line = (g: Any) => [g.wallets, g.deposits, g.returns, g.exits, g.swaps, sums(g.depositVolume), sums(g.exitVolume), sums(g.fees)];
    return [
      card("Now", S.problems.length ? h("div", { className: "list" }, S.problems.map((x: Any) => h("div", {}, h("span", { className: "pill " + x.level }, x.level), " ", x.text, h("span", { className: "note" }, " since " + when(x.since))))) : h("p", { className: "ok" }, "Everything works.")),
      card("Real numbers", n ? table(["", "Wallets", "Deposits", "Sent back", "Payouts", "Swaps", "Deposited", "Paid out", "Fees"], [["Users", ...line(n.users)], ["Our background operations", ...line(n.background)], ["Our tests", ...line(n.team)]], [1, 2, 3, 4, 5]) : h("p", {}, "Pool data is not available."),
        h("p", { className: "note" }, "Background operations and everything marked as our tests (Background, Our tests) are not in Users. Do not publish these numbers live: next to the chain they show which operations are ours.")),
      h("div", { className: "grid" },
        card("Pool", p ? table(["", ...p.assets.map((a: Any) => coin(a.asset))], [
          ["Owed to accounts", ...p.assets.map((a: Any) => units(a.total, a.decimals))], ["In the vault", ...p.assets.map((a: Any, i: number) => units(p.vaults[i], a.decimals))], ["Fees to collect", ...p.assets.map((a: Any) => units(a.fees, a.decimals))],
          ["Limit", ...p.assets.map((a: Any) => units(a.cap, a.decimals))],
        ], p.assets.map((_: Any, i: number) => i + 1)) : "Not available", p && h("p", { className: "note" }, `Deposits ${p.paused ? "paused" : "open"}. Deposit fee ${pct(p.feeBps)}. Operations ${p.rootSeq}, leaves ${p.leaves} of 12582912. ${S.cluster}.`)),
        card("Services", table(["", "Last signal", ""], S.services.map((b: Any) => [b.service, when(b.at), b.failures ? h("span", { className: "bad" }, b.failures + " failures") : h("span", { className: "ok" }, "ok")])))),
    ];
  }],
  tiers: ["Token and tiers", () => {
    const s = S.settings, ca = field("Token address (CA). Empty: beta, no token on the site", s.token.ca, { text: true, wide: true }), symbol = field("Symbol", s.token.symbol, { text: true });
    const test = S.cluster === "mainnet" ? null : { price: field("Test price, $", s.token.testPriceUsd), sol: field("Test SOL price, $", s.token.testSolUsd) };
    const rows = s.plans.map((p: Any) => ({ name: field("", p.name, { text: true }), minUsd: field("", p.minUsd), wallets: field("", p.wallets), feeBps: field("", p.feeBps / 100) }));
    const bare = (f: { el: HTMLElement }, name: string) => { const i = f.el.querySelector("input")!; i.setAttribute("aria-label", name); return i; };
    const plans = () => rows.map((r: Any) => ({ name: r.name.text(), minUsd: r.minUsd.num(), wallets: r.wallets.num(), feeBps: Math.round(r.feeBps.num() * 100) }));
    const send = (value: Any) => act("Saved", () => api("settings", { section: "plans", rev: S.settings.rev, value }));
    const slack = field("Accept this much below the threshold, %", s.slackPct), wallets = field("Active wallets", s.beta.wallets), fee = field("Deposit fee, %", s.beta.feeBps / 100);
    return [
      card("Token", h("div", { className: "fields" }, ca.el, symbol.el, test?.price.el, test?.sol.el), h("div", { className: "row" }, save("token", () => ({ ca: ca.text(), symbol: symbol.text(), testPriceUsd: test ? test.price.num() : s.token.testPriceUsd, testSolUsd: test ? test.sol.num() : s.token.testSolUsd })), h("span", { className: "note" }, s.token.ca ? "Token is live on the site." : "Beta mode."))),
      card("Tiers", table(["Name", "Token worth, $", "Active wallets", "Deposit fee, %", ""], rows.map((r: Any, i: number) => [bare(r.name, "Name"), bare(r.minUsd, "Token worth, $"), bare(r.wallets, "Active wallets"), bare(r.feeBps, "Deposit fee, %"), i ? button("Remove", () => send(plans().filter((_: Any, j: number) => j !== i))) : ""])),
        h("div", { className: "row" }, button("Save", () => { try { send(plans()); } catch (e: Any) { toast(e.message, true); } }, "main"), button("Add tier", () => { const l = s.plans.at(-1); send([...s.plans, { name: "Tier " + (s.plans.length + 1), minUsd: l.minUsd ? l.minUsd * 2 : 100, wallets: l.wallets, feeBps: l.feeBps }]); })),
        h("p", { className: "note" }, `A tier fee above the pool fee (${S.pool ? pct(S.pool.feeBps) : "?"}) works as the pool fee. The tier fee applies only to deposits.`)),
      h("div", { className: "grid" },
        card("Tolerance", slack.el, h("div", { className: "row" }, save("slackPct", () => slack.num()))),
        card("Beta terms", h("div", { className: "fields" }, wallets.el, fee.el), h("div", { className: "row" }, save("beta", () => ({ wallets: wallets.num(), feeBps: Math.round(fee.num() * 100) })))),
        S.pool && S.feeSigner && S.pool.feeSigner !== S.feeSigner && card("Lower fees are off", h("p", {}, "The pool does not know the key that approves lower fees yet."), h("div", { className: "row" }, button("Connect it", () => change({ kind: "configure", paused: S.pool.paused, feeBps: S.pool.feeBps, feeSigner: S.feeSigner }), "main"))) || h("span", {})),
    ];
  }],
  limits: ["Fees and limits", () => {
    const p = S.pool, r = S.settings.relay, a = S.settings.alerts, sol = field("Relay fee, SOL", r.feeSol), zec = field("Relay fee, ZEC", r.feeZec), delay = field("Longest delay, minutes", r.maxDelayMin), low = field("Relayer below, SOL", a.relayerSol), low2 = field("Order filler below, SOL", a.fillerSol);
    const fee = p && field("Deposit fee, %", p.feeBps / 100);
    return [
      card("Relay", h("div", { className: "fields" }, sol.el, zec.el, delay.el), h("div", { className: "row" }, save("relay", () => ({ feeSol: sol.num(), feeZec: zec.num(), maxDelayMin: delay.num() })), h("span", { className: "note" }, "One fee for everyone, or the fee itself would tell users apart."))),
      p && card("Pool, on chain", h("p", { className: "note" }, "Signed by the pool admin wallet: ", h("span", { className: "mono" }, p.admin), ". Withdrawals can never be stopped."),
        h("div", { className: "fields" }, fee!.el), h("div", { className: "row" }, button("Change fee", () => change({ kind: "configure", paused: p.paused, feeBps: Math.round(fee!.num() * 100) }), "main"),
          button(p.paused ? "Open deposits" : "Pause deposits", () => change({ kind: "configure", paused: !p.paused, feeBps: p.feeBps }), p.paused ? "" : "stop"))),
      p?.bags && (S.settings.flags.bags ?? "off") !== "off" && (() => {
        const f = field("Fee for hiding a coin, SOL", (p.bags.fee || 1_000_000) / 1e9), go = (open: boolean) => change({ kind: "bags", open, fee: Math.round(f.num() * 1e9) });
        return card("Bags, on chain", h("p", {}, `Coins are ${p.bags.open ? "" : "not "}taken in. Different coins so far: ${p.bags.count}.`), h("p", { className: "note" }, "What is already hidden can always be taken out."),
          h("div", { className: "fields" }, f.el), h("div", { className: "row" }, button("Change fee", () => go(p.bags.open)), button(p.bags.open ? "Stop taking coins" : "Take coins in", () => go(!p.bags.open), p.bags.open ? "stop" : "main")));
      })(),
      p?.bags && (S.settings.flags.orders ?? "off") !== "off" && card("Dark Orders, on chain", h("p", {}, `New orders are ${p.bags.orders ? "" : "not "}taken.`), h("p", { className: "note" }, "Open orders still sell, cancel and run out. SOL from a sale needs room under the SOL limit of the pool: without it an order waits."),
        h("div", { className: "row" }, button(p.bags.orders ? "Stop taking orders" : "Take orders", () => change({ kind: "bags", open: p.bags.open, fee: p.bags.fee, orders: !p.bags.orders }), p.bags.orders ? "stop" : "main"))),
      ...(p?.assets ?? []).map((x: Any) => {
        const cap = field("Pool limit", units(x.cap, x.decimals)), min = field("Smallest deposit", units(x.minDeposit, x.decimals));
        return card(coin(x.asset) + " limits, on chain", h("div", { className: "fields" }, cap.el, min.el), h("div", { className: "row" },
          button("Change limits", () => { try { change({ kind: "limits", asset: x.asset, cap: parseUnits(cap.text(), x.decimals), minDeposit: parseUnits(min.text(), x.decimals) }); } catch (e: Any) { toast(e.message, true); } }, "main"),
          x.fees !== "0" && button(`Collect ${units(x.fees, x.decimals)} ${coin(x.asset)} of fees`, () => change({ kind: "collect", asset: x.asset }))));
      }),
      card("Warn me when a wallet is low", h("div", { className: "fields" }, low.el, low2.el), h("div", { className: "row" }, save("alerts", () => ({ relayerSol: low.num(), fillerSol: low2.num() })))),
    ];
  }],
  background: ["Background", () => {
    const c = S.control, b = S.background, names: [string, string][] = [["opsPerDay", "Operations a day"], ["minSol", "Smallest amount, SOL"], ["maxSol", "Largest amount, SOL"], ["maxHeldSol", "Keep at most, SOL"], ["maxFeesPerDaySol", "Fees a day at most, SOL"], ["keepSol", "Leave on main wallets, SOL"], ["maxWallets", "Fresh wallets at once"], ["maxDelayMin", "Longest delay, minutes"], ["minHoldHours", "Wallet lives at least, hours"], ["zecShare", "Share in ZEC, 0 to 1"], ["zecSwapsPerDay", "ZEC swaps a day"]];
    const f = names.filter(([k]) => k in c).map(([k, l]) => [k, field(l, c[k])] as const), team = S.settings.team;
    const wallets = h("textarea", { value: team.wallets.join("\n"), spellcheck: false }) as HTMLTextAreaElement, signatures = h("textarea", { value: team.signatures.join("\n"), spellcheck: false }) as HTMLTextAreaElement, list = (t: HTMLTextAreaElement) => t.value.split(/\s+/).filter(Boolean);
    return [
      card(c.enabled ? "Background operations are on" : "Background operations are off", b && h("p", {}, `Today ${b.opsToday} operations, ${b.feesTodaySol.toFixed(4)} SOL of fees. In the pool and on fresh wallets ${b.heldSol.toFixed(3)} SOL. In progress ${b.pending}. ${c.enabled ? "Next " + when(b.nextAt) + "." : ""}`),
        h("div", { className: "row" }, button(c.enabled ? "Stop" : "Start", () => act(c.enabled ? "Stopped. Started operations will finish." : "Started", () => api("background", { enabled: !c.enabled })), c.enabled ? "stop" : "main"))),
      card("How they run", h("div", { className: "fields" }, f.map(([, x]) => x.el)), h("div", { className: "row" }, button("Save", () => act("Saved", async () => api("background", Object.fromEntries(f.map(([k, x]) => [k, x.num()])))), "main"))),
      card("Our tests", h("p", { className: "note" }, "Marked here, they do not count as users. " + (team.until ? `Everything up to pool operation ${team.until} is ours.` : "")), h("div", { className: "grid" }, h("label", {}, "Wallets", wallets), h("label", {}, "Transactions", signatures)), h("div", { className: "row" }, save("team", () => ({ ...team, wallets: list(wallets), signatures: list(signatures) })), S.pool && button("Everything so far is ours", () => { if (confirm("Count every pool operation so far as our tests? Do this before launch.")) void act("Marked", () => api("settings", { section: "team", rev: S.settings.rev, value: { ...S.settings.team, until: Number(S.pool.rootSeq) } })); }))),
    ];
  }],
  drops: ["Drops", () => {
    const { control: c, state: d } = S.drops ?? {}, on = S.settings.flags.drops ?? "off", sol = (v: string) => units(v, 9) + " SOL", zec = (v: string) => units(v, 8) + " ZEC";
    const plan = (x: Any) => [x.lamports !== "0" && `swap ${sol(x.lamports)} into about ${zec(x.expected)}, not less than ${zec(x.min)}`, x.zec !== "0" && `${zec(x.zec)} from the treasury as it is`].filter(Boolean).join(", and ");
    if (!c) return [card("Drops", h("p", { className: "note" }, "The drops service is not set up on this server."))];
    const set = (done: string, body: Any) => act(done, () => api("drops", body)), names: [string, string][] = [["dailySol", "SOL a day at most"], ["dailyZec", "ZEC from the treasury a day at most"], ["gasSol", "Leave for gas, SOL"], ["minHoldUsd", "Holder has at least, $"], ["minPayoutZec", "Smallest payout, ZEC"], ["maxGasPct", "Gas in a payout at most, %"], ["payoutsPerDay", "Payouts a day"], ["poolPct", "Part of the free pool room, %"], ["snapshotsPerDay", "Snapshots a day"], ["slippageBps", "Slippage, bps"]];
    const f = names.map(([k, l]) => [k, field(l, c[k])] as const), out = h("textarea", { value: c.exclude.join("\n"), spellcheck: false }) as HTMLTextAreaElement, p = d?.plan, link = (sig: string) => h("a", { href: "https://solscan.io/tx/" + sig, target: "_blank", rel: "noreferrer", className: "mono" }, sig.slice(0, 12) + "…");
    return [
      card(c.running ? "Drops are running" : "Drops are stopped",
        h("p", {}, d ? `${d.note || "No news"}. ${d.why ? d.why + ". " : ""}Checked ${when(d.at)}.` : "The service has not reported yet."), d?.alert && h("p", { className: "bad" }, d.alert + "."), on === "off" && h("p", { className: "bad" }, "The update is off on the Updates page: nothing is counted or sent."),
        d?.till && h("p", {}, `On the treasury ${sol(d.till.sol)} and ${zec(d.till.zec)}. Saved up for holders ${zec(d.saved)}. Connected wallets ${d.connected}, new snapshots ${d.snaps}.`),
        d && h("p", {}, `Since the start: received ${sol(d.received)} and ${zec(d.receivedZec)}, sent ${zec(d.distributed)} in ${d.payouts} payouts.`), d && h("p", { className: "note mono" }, "Treasury " + d.treasury),
        h("div", { className: "row" }, button(c.running ? "Stop now" : "Start", () => set(c.running ? "Stopped. What was already sent will only be watched." : "Started", { running: !c.running }), c.running ? "stop" : "main"))),
      card("Dry run", p ? [h("p", {}, `${when(p.at)}: ${plan(p)}. ${p.payouts} payouts for ${zec(p.paysOut)} right away, the rest is saved up. Network gas ${sol(p.gas)}, pool fee ${zec(p.poolFee)}. Smallest payout ${zec(p.least)}.`),
          table(["Holder", "Average, $", "Share, %", "This drop, ZEC", "With saved, ZEC", ""], p.lines.map((l: Any) => [h("span", { className: "whole" }, l.wallet), l.usd, l.share, units(l.zec, 8), units(l.total, 8), l.pays ? "goes now" : "saved up"]), [1, 2, 3, 4]),
          h("div", { className: "row" }, c.approve === p.id ? h("span", { className: "ok" }, c.running ? "Approved, it starts in a few seconds." : "Approved. Press Start to send it.") : button("Approve this drop", () => { if (confirm(`Share out: ${plan(p)}. ${p.payouts} payouts.`+` Send? This is real money.`)) void set("Approved", { approve: p.id }); }, "main"), h("span", { className: "note" }, "Dry run " + p.id))]
        : h("p", { className: "note" }, d?.why || "Nothing to show yet."),
        h("div", { className: "row" }, button(c.auto ? "Turn off automatic drops" : "Turn on automatic drops", () => set("Saved", { auto: !c.auto })), h("span", { className: "note" }, c.auto ? "Next drops go without a click, after the first one approved by hand." : "Every drop waits for your approval."))),
      card("Rules", h("div", { className: "fields" }, f.map(([, x]) => x.el)), h("label", {}, "Never take part: creator, team, market makers", out), h("div", { className: "row" }, button("Save", () => act("Saved", async () => api("drops", { ...Object.fromEntries(f.map(([k, x]) => [k, x.num()])), exclude: out.value.split(/\s+/).filter(Boolean) })), "main"), h("span", { className: "note" }, "New rules apply to the next dry run."))),
      d && card("Sent", d.sent.length + d.runs.length ? table(["When", "What", "Sum", "Transaction"], [...d.runs.map((x: Any) => [x.at, x.sig ? "Swap of " + sol(x.lamports) + (x.zec !== "0" ? `, and ${zec(x.zec)} from the treasury` : "") : "ZEC from the treasury, shared out", zec(String(BigInt(x.got) + BigInt(x.zec))), x.sig]), ...d.sent.map((x: Any) => [x.at, "Payout", zec(x.amount), x.sig])].sort((a, b) => b[0] - a[0]).map((x) => [when(x[0]), x[1], x[2], x[3] ? link(x[3]) : ""]), [2]) : h("p", { className: "note" }, "Nothing yet."), h("p", { className: "note" }, "After a payout is final, the record of who it was for is erased. Drop addresses never get to this page.")),
    ];
  }],
  updates: ["Updates", () => {
    const f = S.flags.map((name: string) => [name, pick(name, S.settings.flags[name] ?? "off", [["off", "Off"], ["admin", "Only me"], ["on", "Everyone"]])] as const);
    return [card("Hidden updates", f.length ? h("div", { className: "fields" }, f.map(([, x]: Any) => x.el)) : h("p", { className: "note" }, "No updates yet. A new one appears here switched off."), f.length > 0 && h("div", { className: "row" }, save("flags", () => Object.fromEntries(f.map(([n, x]: Any) => [n, x.text()])))))];
  }],
  errors: ["Errors", () => [
    card("Errors", S.errors.length ? table(["Service", "What", "Times", "Last"], S.errors.map((e: Any) => [e.service, h("div", { className: "mono" }, e.message, h("div", { className: "note" }, e.error)), e.count, h("span", {}, when(e.last), e.seen ? "" : h("div", { className: "bad" }, "new"))]), [2]) : h("p", { className: "note" }, "No errors."), S.errors.some((e: Any) => !e.seen) && h("div", { className: "row" }, button("Mark as seen", () => act("Done", () => api("errors/seen", {}))))),
    card("Notifications", h("p", {}, S.telegram.on ? "Telegram is connected." : "Telegram is not set up: problems show only here."), S.telegram.error && h("p", { className: "bad" }, S.telegram.error), S.telegram.on && h("div", { className: "row" }, button("Send a test", () => act("Sent", () => api("notify/test", {}))))),
  ]],
  journal: ["Journal", () => {
    const show = (x: Any) => (x === undefined ? "" : h("div", { className: "mono note" }, typeof x === "string" ? x : JSON.stringify(x)));
    return [card("Journal", S.journal.length ? table(["When", "What", "Before", "After"], S.journal.map((j: Any) => [when(j.at), j.action, show(j.before), show(j.after)])) : h("p", { className: "note" }, "Nothing yet."))];
  }],
};
function render() {
  const at = location.hash.slice(1) in pages ? location.hash.slice(1) : "overview", fresh = S.errors.filter((e: Any) => !e.seen).length, y = scrollY;
  const badge: Record<string, number> = { overview: S.problems.length, errors: fresh };
  root.replaceChildren(
    h("header", {}, h("img", { src: "icon.svg", alt: "" }), h("b", {}, "Zqash admin"), button("Log out", () => void api("logout", {}).finally(login))),
    h("nav", {}, Object.entries(pages).map(([k, [name]]) => h("a", { href: "#" + k, className: k === at ? "on" : "" }, name, badge[k] ? h("i", {}, badge[k]!) : null))),
    h("main", {}, h("h1", {}, pages[at]![0]), pages[at]![1]()),
  );
  scrollTo(0, y);
}
async function load() {
  S = await api("state");
  render();
}
function login() {
  S = null;
  const p = h("input", { type: "password", autocomplete: "current-password", required: true }) as HTMLInputElement;
  root.replaceChildren(h("div", { className: "login" }, h("section", { className: "card" }, h("form", { onsubmit: (e: Event) => { e.preventDefault(); void act("Welcome", () => api("login", { password: p.value })); } }, h("h1", {}, "Zqash admin"), h("label", {}, "Password", p), h("button", { className: "main", type: "submit" }, "Log in")))));
  p.focus();
}
addEventListener("hashchange", () => S && (scrollTo(0, 0), render()));
// The overview refreshes by itself, pages with fields do not: otherwise unfinished input would be lost.
setInterval(() => { if (S && !busy && document.visibilityState === "visible" && ["", "#overview"].includes(location.hash)) load().catch(() => {}); }, 15_000);
load().catch((e) => (e instanceof Failed && e.code === 401 ? login() : (login(), toast(e.message, true))));
