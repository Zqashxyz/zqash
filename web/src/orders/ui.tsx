// Dark orders: the form (coin, targets, how long) and the list on Home.
import { useState } from "react";
import { client } from "../client.ts";
import { solscan } from "../config.ts";
import { asset, format, money, parse } from "../lib/money.ts";
import type { Go } from "../lib/nav.ts";
import type { BagView } from "../bags/types.ts";
import type { View } from "../protocol.ts";
import { Action, Amount, Hidden, Icon, Out, Panel, Row, V, amountError, useNow } from "../ui/parts.tsx";
import type { OrderView } from "./types.ts";

const DAY = 86_400, MULTIPLES = [2, 3, 5], DAYS = [1, 3, 7], MOST = 4;
const usd = (x: number) => "$" + x.toLocaleString("en-US", { maximumFractionDigits: x < 10 ? 2 : 0 });
/** Lamports for so much of a coin at the price we know, 0 when we do not. */
const worthOf = (v: View, b: { usd?: number; decimals: number }, amount: bigint) => (b.usd && v.solUsd ? (Number(amount) / 10 ** b.decimals) * (b.usd / v.solUsd) * 1e9 : 0);
const inUsd = (v: View, lamports: bigint) => (v.solUsd ? `about ${usd((Number(lamports) / 1e9) * v.solUsd)} now` : "");
const left = (s: number) => (s >= DAY ? `${Math.floor(s / DAY)}d ${Math.floor((s % DAY) / 3600)}h left` : s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m left` : s > 0 ? `${Math.ceil(s / 60)}m left` : "Time is up");
/** Up to five digits, so the number on the screen is exactly the number in the order. */
const neat = (x: number) => BigInt(Math.max(0, Math.floor(x / 10_000))) * 10_000n;

interface Target {
  /** 0: the price of the user */
  x: number;
  own: string;
  share: string;
}
const even = (n: number) => Array.from({ length: n }, (_, i) => String(i ? Math.floor(100 / n) : 100 - Math.floor(100 / n) * (n - 1)));

export function Order({ v, b, back, go, onStart }: { v: View; b: BagView; back(): void; go: Go; onStart(id: string): void }) {
  const [text, setText] = useState(() => format(b.max, b.asset, 9).replaceAll(",", "")), priced = worthOf(v, b, b.max) > 0;
  const [list, setList] = useState<Target[]>([{ x: priced ? 2 : 0, own: "", share: "100" }]), [days, setDays] = useState(7);
  const n = parse(text, b.asset), error = amountError(n, b.asset, 1n, b.max, `You can sell up to ${money(b.max, b.asset)} in one order.`), total = n && !error ? n : 0n;
  const shares = list.map((t) => (/^\d{1,3}$/.test(t.share) ? Number(t.share) : 0)), whole = shares.reduce((x, y) => x + y, 0), full = whole === 100 && shares.every((x) => x > 0);
  const amounts = shares.map((s) => (total * BigInt(s)) / 100n);
  if (full) amounts[0]! += total - amounts.reduce((x, y) => x + y, 0n);
  const parts = list.map((t, i) => {
    const amount = amounts[i]!, now = worthOf(v, b, amount), typed = t.own ? parse(t.own, 1) : null, minOut = t.x ? neat(now * t.x) : (typed ?? 0n);
    return { amount, now, minOut, times: now ? Number(minOut) / now : 0 };
  });
  const min = v.orderMin ?? 0n, fee = v.orderFee!, poor = v.balance[1]!.available < fee, room = v.market?.room, small = total > 0n && parts.some((p) => p.minOut > 0n && p.minOut < min), ready = total > 0n && full && parts.every((p) => p.minOut >= min && p.amount > 0n);
  const set = (i: number, x: Partial<Target>) => setList(list.map((t, k) => (k === i ? { ...t, ...x } : t)));
  const resize = (l: Target[]) => { const s = even(l.length); setList(l.map((t, i) => ({ ...t, share: s[i]! }))); };
  return (
    <Panel id={"order" + b.asset} title={`Sell ${b.symbol} at a price`} back={back} size="lg" foot={poor ? <Action kind="y" run={() => go.panel({ at: "add" })}>Add funds</Action>
      : <Action kind="y" disabled={!ready} run={async () => onStart(await client.placeOrder(b.asset, parts.map(({ amount, minOut }) => ({ amount, minOut })), days * DAY, neat(worthOf(v, b, total))))} data-test="order-confirm">Place order</Action>}>
      <Amount id={b.asset} text={text} set={setText} chips={[]} max={b.max} error={error} hint={priced && total ? `Worth about ${money(neat(worthOf(v, b, total)), 1)} now` : priced ? undefined : "We don’t know the price of this coin yet, so set yours in SOL."} />
      {list.map((t, i) => {
        const p = parts[i]!;
        return (
          <div className="in" style={{ padding: "13px 14px 12px" }} key={i} role="group" aria-label={`Target ${i + 1}`} data-test="target">
            <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 28 }}>
              <small style={{ color: "var(--mut)", fontSize: 13, marginRight: "auto" }}>{list.length > 1 ? `Target ${i + 1}` : "Sell when it’s worth"}</small>
              {list.length > 1 && <><label style={{ fontSize: 13, display: "inline-flex", alignItems: "center", gap: 6 }}>Sell<input inputMode="numeric" value={t.share} onChange={(e) => /^\d{0,3}$/.test(e.target.value) && set(i, { share: e.target.value })} aria-label={`Share of target ${i + 1}, percent`} data-test="share" style={{ width: 46, height: 28, border: 0, borderRadius: 14, background: "var(--soft)", textAlign: "center", font: "inherit", fontSize: 16 }} />%</label>
                <button type="button" className="link" onClick={() => resize(list.filter((_, k) => k !== i))} aria-label={`Remove target ${i + 1}`}><Icon n="x" c="xs" /></button></>}
            </div>
            <div className="chips">
              {MULTIPLES.map((x) => <button key={x} type="button" aria-pressed={t.x === x} disabled={!priced} onClick={() => set(i, { x })} data-test={`x${x}`}>{x}x</button>)}
              <button type="button" aria-pressed={t.x === 0} onClick={() => set(i, { x: 0, own: t.own || (p.minOut ? format(p.minOut, 1).replaceAll(",", "") : "") })} data-test="own">Own price</button>
            </div>
            {t.x === 0 && <label className="field" style={{ marginTop: 10, display: "block", fontSize: 13 }}>SOL for this part, in total<input inputMode="decimal" autoComplete="off" placeholder="0.0" value={t.own} onChange={(e) => /^[\d.,]*$/.test(e.target.value) && set(i, { own: e.target.value })} data-test="own-price" /></label>}
            {p.minOut > 0n && <p className="hint" style={{ marginTop: 8 }} data-test="target-text">You get at least <b>{money(p.minOut, 1)}</b>{v.solUsd ? `, ${inUsd(v, p.minOut)}` : ""}.{p.times > 0 && t.x === 0 ? ` ${p.times.toFixed(p.times < 10 ? 2 : 0)}x from now.` : ""}{p.times > 0 && p.times <= 1 ? " That’s not above the price now, so it can sell right away." : ""}</p>}
          </div>
        );
      })}
      {list.length < MOST && <button type="button" className="link" style={{ justifySelf: "start", alignSelf: "flex-start", minHeight: 28 }} onClick={() => resize([...list, { x: priced ? (MULTIPLES.find((x) => x > (list.at(-1)!.x || 9)) ?? 0) : 0, own: "", share: "0" }])} data-test="add-target"><Icon n="plus" c="xs" />Add a target</button>}
      {!full && list.length > 1 && <p className="error" role="alert">{shares.some((x) => !x) ? "Every target needs a share." : `The shares make ${whole}%, they need to make 100%.`}</p>}
      {small && <p className="error" role="alert" data-test="order-small">Each target needs to be at least {money(min, 1)}.</p>}
      <div className="in" style={{ padding: "13px 14px 12px" }} role="group" aria-label="How long"><small style={{ color: "var(--mut)", fontSize: 13 }}>Not sold in time? It goes back to your hidden balance.</small>
        <div className="chips">{DAYS.map((d) => <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)} data-test={`days${d}`}>{d === 1 ? "1 day" : `${d} days`}</button>)}</div></div>
      {poor ? <p className="error" role="alert">Placing an order costs {money(fee, 1)}. Add a little SOL first.</p> : <div className="rows" style={{ padding: "0 4px" }}><Row k="Cost of placing it" v={money(fee, 1)} /></div>}
      {room !== undefined && parts.some((p) => p.minOut > room) && <p className="note" role="status" data-test="no-room">The pool has room for {money(room, 1)} right now. If the price comes and there is still no room, the order waits for it.</p>}
      <p className="note" data-test="order-truth">Anyone can see the coin, the amount and the deadline. The price shows up only when a part sells. {b.others >= 5 ? `You are not shown. Others have hidden ${b.symbol} here too. Some may have taken it out already.` : b.others > 1 ? `You are not shown, but few people have hidden ${b.symbol} so far, so a guess is easier. Some may have taken it out already.` : b.others ? `You are not shown, but only one other wallet has hidden ${b.symbol} here, so a guess is easier. It may have taken it out already.` : `You are not shown, but only you have hidden ${b.symbol} here, so people can guess.`}</p>
      <p className="hint">The program won’t sell for less SOL than you set. Dollars are only for reference. We watch the price and need to know your targets. A very short spike can be missed. You can cancel any time.</p>
    </Panel>
  );
}

const STATE = { sold: "Sold", cancelled: "Cancelled", expired: "Time ran out" } as const;
function Card({ v, o }: { v: View; o: OrderView }) {
  const now = useNow(), b = v.bags?.find((x) => x.asset === o.asset), c = asset(o.asset), price = v.prices?.[o.asset], open = o.state === "open";
  return (
    <div className="in" style={{ padding: "14px 14px 12px" }} data-test="order" data-state={o.state}>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <span className="rnd" style={{ background: "var(--soft)", width: 40, height: 40 }} aria-hidden="true">{c.symbol.slice(0, 1).toUpperCase()}</span>
        <span style={{ marginRight: "auto" }}><b style={{ display: "block", fontWeight: 500, fontSize: 15 }}>Sell <V>{money(o.amount, o.asset)}</V></b><small style={{ color: "var(--mut)", fontSize: 12.5 }}>{open ? left(o.deadline - now) : STATE[o.state as keyof typeof STATE]}</small></span>
        {open && (o.cancelling ? <small role="status" style={{ color: "var(--mut)" }} data-test="cancelling">Cancelling…</small> : <Action kind="s" style={{ width: "auto", height: 32, padding: "0 14px", fontSize: 13 }} run={() => client.cancelOrder(o.id)} data-test="cancel-order">Cancel</Action>)}
      </div>
      <div className="rows">{o.parts.map((p, i) => {
        const at = worthOf(v, { decimals: b?.decimals ?? c.decimals, ...(price && { usd: price }) }, p.amount), hit = at >= Number(p.minOut), wait = open && p.got === undefined && v.market !== undefined && v.market.room < p.minOut;
        return <Row key={i} k={<><V>{money(p.amount, o.asset)}</V> for at least <V>{money(p.minOut, 1)}</V></>} v={p.got !== undefined ? <Out href={solscan("tx", p.signature!)}><V>{`+${money(p.got, 1)}`}</V><Icon n="arrow-up-right" c="xs" /></Out> : !open ? "Not sold" : wait && hit ? <span data-test="waits-room">Waiting for room in the pool</span> : at ? <V>{`${money(neat(at), 1)} now`}</V> : "Waiting"} />;
      })}</div>
      {open && v.market && o.parts.some((p) => p.got === undefined && p.minOut > v.market!.room) && <p className="hint" data-test="order-no-room">The pool is close to its limit. This order waits until the SOL fits in.</p>}
      {!open && !!o.back && <p className="hint"><V>{money(o.back, o.asset)}</V> came back to your hidden balance.</p>}
    </div>
  );
}
/** Open orders, and the ones that ended in the last day. The rest is in the history. */
export function Orders({ v }: { v: View }) {
  const day = Date.now() / 1000 - DAY, list = (v.orders ?? []).filter((o) => o.state === "open" || Math.max(o.time, o.state === "expired" ? o.deadline : 0) > day);
  if (!list.length) return null;
  return (
    <section className="card list en" style={{ "--n": 2, flex: "none", height: "auto" } as React.CSSProperties} aria-labelledby="h-or" data-test="orders">
      <div className="hd"><h2 id="h-or">Orders</h2><Hidden /></div>
      <div className="wl" style={{ margin: "12px 5px 14px", gridTemplateColumns: "minmax(0,1fr)" }}>{list.map((o) => <Card key={o.id} v={v} o={o} />)}</div>
    </section>
  );
}
