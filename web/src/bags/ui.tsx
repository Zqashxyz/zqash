// Bags: hidden coins on Home, taking one out, and the choice of coins in Send it back. Loaded separately and only when the update is on.
import { useEffect, useState } from "react";
import { AppError, client } from "../client.ts";
import { solscan } from "../config.ts";
import { format, money, parse, randomDelay, short } from "../lib/money.ts";
import type { Go } from "../lib/nav.ts";
import type { MainWallet } from "../lib/wallet.ts";
import { ordersOn } from "../orders/types.ts";
import type { View } from "../protocol.ts";
import { Action, Amount, Hidden, Icon, Out, Panel, Row, Timing, V, amountError } from "../ui/parts.tsx";
import type { BagView, WalletCoin } from "./types.ts";

/** SOL that comes together with a coin (TAKE_GAS in the account). */
const GAS = 10_000_000n;
/** Longer than for SOL: a coin has fewer deposits to hide among. */
const DELAY = { min: 600, max: 3600 };
const usd = (x: number) => (x >= 0.01 || x === 0 ? "$" + x.toLocaleString("en-US", { maximumFractionDigits: 2 }) : x >= 1e-9 ? "$" + x.toFixed(12).replace(/^(0\.0*\d{3}).*/, "$1") : "under $0.000000001");
const sum = (amount: bigint, c: { decimals: number }, price: number) => usd((Number(amount) / 10 ** c.decimals) * price);
const people = (n: number) => (n >= 100 ? "100+ other wallets" : n === 1 ? "1 other wallet" : `${n} other wallets`);

export function Bags({ v, go }: { v: View; go: Go }) {
  return (
    <section className="card list en" style={{ "--n": 2, flex: "none", height: "auto" } as React.CSSProperties} aria-labelledby="h-bg" data-test="bags">
      <div className="hd"><h2 id="h-bg">Bags</h2><Hidden /></div>
      <div className="wl" style={{ margin: "12px 5px 14px", gridTemplateColumns: "minmax(0,1fr)" }}>{v.bags!.map((b) => (
        <div className="in wcard" key={b.asset} data-test="bag">
          <button type="button" className="main" onClick={() => go.panel({ at: "take", asset: b.asset })} aria-label={`Take out ${b.symbol}`} />
          <span className="rnd" aria-hidden="true">{b.symbol.slice(0, 1).toUpperCase()}</span>
          <div className="bag-n"><b><V>{money(b.total, b.asset)}</V></b><small style={{ display: "block" }}>{b.usd !== undefined ? <><V>{sum(b.total, b, b.usd)}</V> at {usd(b.usd)}</> : "No price yet"}</small></div>
          <div className="r"><small>{short(b.mint)}</small><span style={{ display: "flex", gap: 14, justifyContent: "flex-end", whiteSpace: "nowrap" }}>{__ORDERS__ && ordersOn(v) && b.max > 0n && <button type="button" className="link" onClick={() => go.panel({ at: "order", asset: b.asset })} data-test="set-price">Set price</button>}<button type="button" className="link" onClick={() => go.panel({ at: "take", asset: b.asset })} data-test="take">Take out</button></span></div>
        </div>
      ))}</div>
    </section>
  );
}

const Crowd = ({ b }: { b: BagView }) => b.others === 0
  ? <p className="note" role="status" data-test="alone">Only you have hidden {b.symbol} here. Anyone can match what went in with what comes out, and waiting doesn’t help. To break the link, sell it and send the SOL back.</p>
  : <p className="note" role="status" data-test="crowd">{people(b.others)} {b.others === 1 ? "has" : "have"} hidden {b.symbol} here. {b.others === 1 ? "It" : "Some"} may have taken it out already. The more of them, the harder it is to tell which one is you.{b.others < 5 && " So far there are few, so a match is still easy to guess."}</p>;

export function Take({ v, b, main, back, go, onStart }: { v: View; b: BagView; main: MainWallet | null; back(): void; go: Go; onStart(id: string): void }) {
  const [text, setText] = useState(""), [picked, setNow] = useState<boolean>(), now = picked ?? b.others === 0, [signIn, setSignIn] = useState(false);
  const n = parse(text, b.asset), error = amountError(n, b.asset, 1n, b.max, `You can take up to ${money(b.max, b.asset)} at once.`), t = v.terms, full = !!t && t.active >= t.wallets;
  const same = n !== null && n > 0n && v.history.some((h) => h.type === "hide" && h.asset === b.asset && h.amount === n), fee = v.takeFee, poor = fee !== undefined && v.balance[1]!.available < GAS + fee;
  const parts = b.available > b.max;
  return (
    <Panel id={"take" + b.asset} title={`Take out ${b.symbol}`} back={back} size="lg" foot={full ? <Action kind="y" run={() => go.page("wallets")}>Your wallets</Action> : poor ? <Action kind="y" run={() => go.panel({ at: "add" })}>Add funds</Action> : <>
      <Action kind={signIn ? "s" : "y"} disabled={!n || !!error || fee === undefined} run={async () => {
        try {
          onStart(await client.takeOut(b.asset, n!, now ? 0 : randomDelay(DELAY)));
        } catch (e) {
          if (main && e instanceof AppError && e.problem === "no-ticket") setSignIn(true);
          throw e;
        }
      }} data-test="take-confirm">Take out to a fresh wallet</Action>
      {signIn && main && <Action kind="y" run={async () => { await client.signIn(main.address); setSignIn(false); }} data-test="sign-in">Sign in with {main.name}</Action>}
    </>}>
      {full ? <p className="note" role="status">{t.wallets === 1 ? "You have an active wallet" : `All ${t.wallets} wallets are in use`}. Send {t.wallets === 1 ? "it" : "one"} back to take this out to a new one.</p> : <Crowd b={b} />}
      <Amount id={b.asset} text={text} set={setText} chips={[]} max={b.max} error={error} hint={same ? "Same as the amount you hid. A different amount blends in better." : parts ? `You hid it in several parts. Up to ${money(b.max, b.asset)} goes out at once.` : b.usd !== undefined && n ? `About ${sum(n, b, b.usd)}` : undefined} />
      {poor ? <p className="error" role="alert" data-test="no-gas">You need {money(GAS + fee, 1)} in your balance for this: it pays for selling the coin and for the network. The coin stays hidden until then.</p>
        : <div className="rows" style={{ padding: "0 4px" }}><Row k="SOL on the new wallet, for selling" v={money(GAS, 1)} /><Row k="Network fee, same for everyone" v={fee === undefined ? "…" : money(fee, 1)} /><Row k="Coin" v={<Out href={solscan("account", b.mint)}>{short(b.mint)}<Icon n="arrow-up-right" c="xs" /></Out>} /></div>}
      <Timing now={now} set={setNow} later={["In 10 to 60 minutes", "Random time, harder to match"]} />
    </Panel>
  );
}

/** Coins of a wallet that goes back: hidden as they are, unless the user turns it off. */
export function useCoins(index: number, on: boolean) {
  const [list, set] = useState<WalletCoin[]>(), [off, setOff] = useState<string[]>([]);
  useEffect(() => {
    if (!on) return;
    let live = true, again: ReturnType<typeof setTimeout>;
    const ask = () => void client.coinsOn(index).then((r) => live && set(r), () => live && (again = setTimeout(ask, 2000)));
    ask();
    return () => ((live = false), clearTimeout(again));
  }, [index, on]);
  const hide = (list ?? []).filter((c) => c.plain && c.open && !off.includes(c.mint));
  return { list, hide, flip: (mint: string) => setOff(off.includes(mint) ? off.filter((x) => x !== mint) : [...off, mint]) };
}
export function CoinChoice({ coins: { list, hide, flip } }: { coins: ReturnType<typeof useCoins> }) {
  if (!list) return <p className="hint" role="status">Looking for coins on this wallet…</p>;
  if (!list.length) return null;
  const cost = hide.reduce((a, c) => a + c.cost, 0n), left = list.length - hide.length;
  return (
    <>
      <div className="wl" style={{ margin: 0 }}>{list.map((c) => {
        const on = hide.includes(c);
        return (
          <div className="in pick" key={c.mint} data-test="coin-choice" data-on={on}>
            <span className="rnd" style={{ background: "var(--soft)" }} aria-hidden="true">{c.symbol.slice(0, 1).toUpperCase()}</span>
            <span><b><V>{`${format(c.amount, c)} ${c.symbol}`}</V></b><small>{c.plain ? `${on ? "Goes in unsold" : "Stays on this wallet"}${c.open ? "" : ", coins aren’t taken in right now"}, ${short(c.mint)}` : "Can’t be hidden: its maker can still freeze, print or tax it"}</small></span>
            {c.plain && c.open && <button type="button" className="pill" aria-pressed={on} onClick={() => flip(c.mint)} aria-label={`${on ? "Leave" : "Hide"} ${c.symbol}`}>{on ? "Leave" : "Hide"}</button>}
          </div>
        );
      })}</div>
      {hide.length > 0 && <>
        <div className="rows" style={{ padding: "0 4px" }}><Row k="Fee for hiding" v={money(cost, 1)} /></div>
        <p className="hint" data-test="hide-hint">{hide.some((c) => !c.others) ? `Nobody else has ${hide.filter((c) => !c.others).map((c) => c.symbol).join(", ")} hidden here right now. Until someone does, taking it out can be matched to this wallet.` : "The coin and the amount are public. Which wallet it goes to later is not."}</p>
      </>}
      {left > 0 && <p className="note" role="status">{left === 1 ? "1 coin stays" : `${left} coins stay`} on this wallet. Sell what you don’t want to leave.</p>}
    </>
  );
}
