// Forms of the right column: deposit, issue a wallet, withdraw, send a wallet back.
import { useEffect, useMemo, useState } from "react";
import { AppError, client } from "../client.ts";
import { bagsOn } from "../bags/types.ts";
import { CoinChoice, useCoins } from "../bags/ui.tsx";
import { config } from "../config.ts";
import { asset, format, money, parse, randomDelay, short, suggest } from "../lib/money.ts";
import type { Go } from "../lib/nav.ts";
import { problemText } from "../lib/problems.ts";
import { activeWallets, returning, worth } from "../lib/stats.ts";
import type { MainWallet } from "../lib/wallet.ts";
import type { Inspect, View, WalletView } from "../protocol.ts";
import { Action, Amount, CoinPick, Icon, Panel, Row, Timing, V, amountError, pct } from "./parts.tsx";

/** How much can be spent at once, including the relayer fee and merging of notes. */
export function useMax(id: number, v: View) {
  const [max, set] = useState<bigint>(), have = v.balance[id]!.available;
  useEffect(() => {
    let on = true, again: ReturnType<typeof setTimeout>;
    set(undefined);
    // The relayer did not answer: we ask again, otherwise the button would stay disabled forever.
    const ask = () => void client.max(id).then((m) => on && set(m), () => on && (again = setTimeout(ask, 2000)));
    ask();
    return () => ((on = false), clearTimeout(again));
  }, [id, have]);
  return max;
}
const richest = (v: View) => (v.balance[1]!.available >= config.assets[1].minIssue || !v.balance[2]!.available ? 1 : 2);
type Back = (() => void) | undefined;
const FEE = "Network fee, same for everyone";

export function AddFunds({ v: view, main, back, onConnect, onStart }: { v: View; main: MainWallet | null; back: Back; onConnect(): void; onStart(id: string): void }) {
  const feeBps = view.terms?.feeBps ?? config.pool.depositFeeBps;
  const [id, setId] = useState(1), [text, setText] = useState(""), [have, setHave] = useState<Record<number, bigint>>();
  const a = asset(id), v = parse(text, id), fee = v ? (v * BigInt(feeBps) + 9_999n) / 10_000n : 0n;
  useEffect(() => {
    let on = true;
    setHave(undefined);
    const load = () => main && client.mainBalance(main.address).then((b) => on && setHave(b), () => {});
    void load();
    const t = setInterval(load, 20_000);
    return () => ((on = false), clearInterval(t));
  }, [main?.address]);
  // Left for the network fee.
  const spare = have && (id === 1 ? have[1]! - 100_000n : have[2]!), max = spare !== undefined ? (spare > 0n ? (spare * 10_000n) / BigInt(10_000 + feeBps) : 0n) : undefined, most = config.maxDeposit[id];
  const chips = a.ladder.map((x) => parse(x, id)!).filter((x) => x >= a.minDeposit && (max === undefined || x <= max) && (!most || x <= most)).slice(0, 5);
  // A wallet with ZEC only: without SOL for the fee the network does not accept the transaction, we say so before the signature.
  const error = v && id !== 1 && have && have[1]! < 100_000n ? "Your wallet needs a little SOL for the network fee." : v && most && v > most ? `Up to ${money(most, id)} at a time.` : amountError(v, id, a.minDeposit, max, `Your wallet has ${money(have?.[id] ?? 0n, id)}.`);
  const ok = !!v && !error;
  if (view.terms?.paused) return (
    <Panel id="add" title="Add funds" back={back}><p className="note" role="status">Deposits are closed right now. Withdrawals always work.</p><p className="txt">Your account and its key are ready. Come back here to add funds once deposits open.</p></Panel>
  );
  return (
    <Panel id="add" title="Add funds" back={back} foot={main
      ? <><Action kind="y" disabled={!ok} run={async () => onStart(await client.deposit(id, v!, main.address))} data-test="deposit">Add {ok ? money(v, id) : "funds"}</Action><p className="hint" style={{ textAlign: "center" }}>From {short(main.address)} in {main.name}</p></>
      : <Action kind="y" run={onConnect}>Connect wallet</Action>}>
      <CoinPick label="Add" id={id} sub={have ? <>In your wallet: <V>{money(have[id]!, id)}</V></> : "Paid from your main wallet"} change={(x) => { setId(x); setText(""); }} />
      <Amount id={id} text={text} set={setText} chips={chips} error={error} hint={`From ${money(a.minDeposit, id)}`} fee={[`Fee ${pct(feeBps)}`, money(fee, id, 9)]} />
      <div className="rows" style={{ padding: "0 4px" }}><Row k="Goes to your account" v={ok ? money(v, id, 9) : "…"} /></div>
    </Panel>
  );
}

export function Issue({ v, max: maxes, main, back, home, go, onStart }: { v: View; max: Record<number, bigint | undefined>; main: MainWallet | null; back: () => void; home: boolean; go: Go; onStart(id: string): void }) {
  const [signIn, setSignIn] = useState(false), t = v.terms, full = !!t && t.active >= t.wallets;
  const [chosen, setId] = useState<number>(), id = chosen ?? richest(v), max = maxes[id], [text, setText] = useState<string>(), [now, setNow] = useState(false), [quote, setQuote] = useState<bigint>();
  const deposits = useMemo(() => v.history.filter((h) => h.type === "deposit" && h.asset === id).map((h) => h.amount), [v.history, id]);
  const s = suggest(max ?? 0n, id, deposits), value = text ?? (s.pick !== null ? format(s.pick, id, 9) : ""), n = parse(value, id), a = asset(id);
  const error = amountError(n, id, a.minIssue, max, max ? `You can use up to ${money(max, id)}.` : "Not enough in your account yet.");
  const same = n !== null && deposits.includes(n);
  useEffect(() => {
    let on = true, again: ReturnType<typeof setTimeout>;
    setQuote(undefined);
    // The rate did not arrive: we ask again, otherwise an ellipsis would stay in place of the amount.
    const ask = () => void client.quote(n!).then((q) => on && setQuote(q), () => on && (again = setTimeout(ask, 2000)));
    if (id === 2 && n && !error) ask();
    return () => ((on = false), clearTimeout(again));
  }, [id, value, error]);
  const fee = v.relayFee[id];
  if (full) return (
    <Panel id="full" title={t.wallets === 1 ? "You have an active wallet" : `All ${t.wallets} wallets are in use`} back={back} onlyPhoneBack={home} foot={<>
      <Action kind="y" run={() => go.page("wallets")}>Your wallets</Action>
      {t.token && t.next ? <Action kind="s" run={() => go.page("tiers")} data-test="more-wallets">{`${t.next.name}: ${t.next.wallets} wallets at once`}</Action> : <Action kind="s" run={() => go.panel({ at: "withdraw" })}>Withdraw</Action>}
    </>}>
      <div className="stage"><div style={{ display: "flex", gap: 7 }}>{Array.from({ length: Math.min(t.wallets, 5) }, (_, i) => <span key={i} className="tile" style={{ width: 52, height: 52, borderRadius: 18, background: "var(--p)" }}><Icon n="wallet" style={{ width: 20, height: 20 }} /></span>)}</div></div>
      <p className="txt">Send {t.wallets === 1 ? "it" : "one"} back to get another. You can withdraw at any time.</p>
    </Panel>
  );
  const hints = [id === 2 && n && !error && `Arrives as SOL, at least ${quote ? money(quote, 1) : "…"}`, same ? "Same as your deposit. A different amount blends in better." : max !== undefined && max < a.minIssue && `You need at least ${money(a.minIssue, id)} plus the network fee.`].filter(Boolean) as string[];
  return (
    <Panel id="issue" title="Get a fresh wallet" back={back} onlyPhoneBack={home} size={signIn ? "md" : ""} foot={<>
      <Action kind={signIn ? "s" : "y"} disabled={!n || !!error || max === undefined} run={async () => {
        try {
          onStart(await client.issue(id, n!, now ? 0 : randomDelay()));
        } catch (e) {
          if (main && e instanceof AppError && e.problem === "no-ticket") setSignIn(true);
          throw e;
        }
      }} data-test="issue">Get a fresh wallet</Action>
      {signIn && main && <Action kind="y" run={async () => { await client.signIn(main.address); setSignIn(false); }} data-test="sign-in">Sign in with {main.name}</Action>}
    </>}>
      <CoinPick label="Pay from" id={id} sub={<>Balance: <V>{money(v.balance[id]!.available, id)}</V></>} change={v.balance[2]!.total > 0n ? (x) => { setId(x); setText(undefined); } : undefined} />
      <Amount id={id} text={value} set={setText} chips={s.chips} error={error} hint={hints.length ? hints.map((h, i) => <span key={i} style={{ display: "block" }}>{h}</span>) : undefined} fee={fee !== undefined ? [FEE, money(fee, id)] : undefined} />
      <Timing now={now} set={setNow} />
    </Panel>
  );
}

export function Withdraw({ v, max: maxes, back, onStart }: { v: View; max: Record<number, bigint | undefined>; back: Back; onStart(id: string): void }) {
  const [id, setId] = useState(() => richest(v)), max = maxes[id], [text, setText] = useState(""), [to, setTo] = useState(""), [now, setNow] = useState(false);
  const n = parse(text, id), fee = v.relayFee[id], min = id === 1 ? 1_000_000n : 1n, error = amountError(n, id, min, max, max ? `You can withdraw up to ${money(max, id)}.` : "Not enough in your account.");
  const address = to.trim(), valid = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address), bad = !!to && !valid;
  return (
    <Panel id="withdraw" title="Withdraw" back={back} size={bad || error ? "lg" : "md"} foot={<Action kind="y" disabled={!n || !!error || !valid || max === undefined} run={async () => onStart(await client.withdraw(id, n!, address, now ? 0 : randomDelay()))} data-test="withdraw">Withdraw</Action>}>
      <label className={`field ${bad ? "bad" : ""}`}>To any Solana address<input value={to} onChange={(e) => setTo(e.target.value)} autoComplete="off" spellCheck={false} data-test="to" /></label>
      {bad && <p className="error" role="alert">This isn't a Solana address.</p>}
      <CoinPick label="Pay from" id={id} sub={<>Balance: <V>{money(v.balance[id]!.available, id)}</V></>} change={v.balance[2]!.total > 0n ? (x) => { setId(x); setText(""); } : undefined} />
      <Amount id={id} text={text} set={setText} chips={[]} max={max} error={error} fee={fee !== undefined ? [FEE, money(fee, id)] : undefined} />
      <Timing now={now} set={setNow} />
    </Panel>
  );
}

export const PickBack = ({ v, back, go }: { v: View; back: Back; go: Go }) => (
  <Panel id="pick" title="Send it back" back={back}>
    <p className="txt">Which wallet are you done with?</p>
    <div className="wl" style={{ margin: 0 }}>{activeWallets(v).map((w) => {
      const busy = returning(v, w);
      return <button type="button" className="in pick" key={w.index} onClick={() => (busy ? go.op(busy.id) : go.sendBack(w.index))}><span className="rnd" style={{ background: "var(--soft)" }}><Icon n="wallet" /></span><span><b>{short(w.address)}</b><small>{busy ? "Sending it back…" : <V>{money(worth(w), 1)}</V>}</small></span><span className="sp" /><Icon n="chevron-right" c="s" /></button>;
    })}</div>
  </Panel>
);

export function SendBack({ v, w, paused, back, onStart }: { v: View; w: WalletView; paused: boolean; back: Back; onStart(id: string): void }) {
  const [x, setX] = useState<Inspect>();
  useEffect(() => {
    let on = true, again: ReturnType<typeof setTimeout>;
    const ask = () => void client.inspect(w.index).then((r) => on && setX(r), () => on && (again = setTimeout(ask, 2000)));
    ask();
    return () => ((on = false), clearTimeout(again));
  }, [w.index]);
  // Known at build time: without the update neither the hook nor its code is there.
  const on = bagsOn(v), coins = __BAGS__ ? useCoins(w.index, on) : null, hide = coins?.hide ?? [];
  const all = x && x.sol + x.extra, few = all !== undefined && all < 1_100_000n && !hide.length, t = on ? 0 : (x?.tokens.length ?? 0);
  if (__PERPS__ && v.perps?.some((p) => p.index === w.index)) return <Panel id={"confirm" + w.index} title="Send it back" back={back} size="md"><p className="txt" data-test="perp-first">There is a perp on this wallet. Close it first, the money comes back with it.</p></Panel>;
  return (
    <Panel id={"confirm" + w.index} title="Send it back" back={back} size={__BAGS__ && coins?.list?.length ? "lg" : "md"} foot={<Action kind="y" disabled={all === undefined || few || paused || (on && !coins?.list)} run={async () => onStart(await (__BAGS__ && hide.length ? client.hideAndReturn(w.index, hide.map((c) => c.mint)) : client.sendBack(w.index)))} data-test="send-back-confirm">Send it back</Action>}>
      {paused && <p className="note" role="status">The pool isn't taking money in right now. It stays on this wallet, and only you have its key.</p>}
      <div className="stage"><div className="path"><span className="nd"><Icon n="wallet" /></span><span className="nd"><img src="/icon-yellow-rounded.svg" width="62" height="62" alt="" /></span></div></div>
      <p className="big"><V>{money(all ?? worth(w), 1)}</V></p>
      <p className="txt">{__BAGS__ && coins?.list && coins.list.length > hide.length ? "All SOL" : "Everything"} on {short(w.address)} returns to your hidden balance.</p>
      {few && <p className="error" role="alert">{problemText("nothing-to-return")}</p>}
      {__BAGS__ && on && <CoinChoice coins={coins!} />}
      {t > 0 && <p className="note" role="status">{t === 1 ? "1 token is" : `${t} tokens are`} still on this wallet. Sell {t === 1 ? "it" : "them"} before you send the SOL back, or it stays there.</p>}
    </Panel>
  );
}
