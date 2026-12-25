// Forms: deposit, issue a wallet, withdraw.
import { useEffect, useMemo, useState } from "react";
import { AppError, client } from "../client.ts";
import { config } from "../config.ts";
import { asset, format, money, parse, randomDelay, short, suggest } from "../lib/money.ts";
import type { MainWallet } from "../lib/wallet.ts";
import type { View } from "../protocol.ts";
import { Action, Amount, AssetPicker, Panel, Row, Timing, amountError } from "./parts.tsx";

/** How much can be spent at once, including the relayer fee and merging of notes. */
function useMax(id: number, v: View) {
  const [max, set] = useState<bigint>();
  useEffect(() => {
    let on = true, again: ReturnType<typeof setTimeout>;
    set(undefined);
    // The relayer did not answer: we ask again, otherwise the button would stay disabled forever.
    const ask = () => void client.max(id).then((m) => on && set(m), () => on && (again = setTimeout(ask, 2000)));
    ask();
    return () => ((on = false), clearTimeout(again));
  }, [id, v.balance[id]!.available]);
  return max;
}
const richest = (v: View) => (v.balance[1]!.available >= config.assets[1].minIssue || !v.balance[2]!.available ? 1 : 2);

export function AddFunds({ v: view, main, back, onConnect, onStart }: { v: View; main: MainWallet | null; back(): void; onConnect(): void; onStart(id: string): void }) {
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
  return (
    <Panel title="Add funds" back={back}>
      <AssetPicker value={id} set={(n) => { setId(n); setText(""); }} label="Coin" />
      <Amount id={id} text={text} set={setText} chips={chips} hint={error ? <span className="error">{error}</span> : have ? `In your wallet: ${money(have[id]!, id)}` : `From ${money(a.minDeposit, id)}`} />
      {!!v && !error && <div className="rows"><Row k="Goes to your account" v={money(v, id)} /><Row k={`Fee ${feeBps / 100}%`} v={money(fee, id, 9)} /></div>}
      {main
        ? <Action kind="gold" className="wide" disabled={!v || !!error} run={async () => onStart(await client.deposit(id, v!, main.address))} data-test="deposit">Add {v && !error ? money(v, id) : "funds"}</Action>
        : <Action kind="gold" className="wide" run={onConnect}>Connect wallet</Action>}
      {main && <p className="hint center">From {short(main.address)} in {main.name}</p>}
    </Panel>
  );
}

export function Issue({ v, main, back, onStart, onTiers }: { v: View; main: MainWallet | null; back(): void; onStart(id: string): void; onTiers(): void }) {
  const [signIn, setSignIn] = useState(false), t = v.terms, full = !!t && t.active >= t.wallets;
  const [id, setId] = useState(() => richest(v)), max = useMax(id, v), [text, setText] = useState<string>(), [now, setNow] = useState(false), [quote, setQuote] = useState<bigint>();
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
    <Panel title={t.wallets === 1 ? "You have an active wallet" : `All ${t.wallets} wallets are in use`} back={back}>
      <p>Send {t.wallets === 1 ? "it" : "one"} back to get another. You can withdraw at any time.</p>
      <Action kind="gold" className="wide" run={back}>Your wallets</Action>
      {t.next && <Action kind="soft" className="wide" run={onTiers} data-test="more-wallets">{`${t.next.name}: ${t.next.wallets} wallets at once`}</Action>}
    </Panel>
  );
  return (
    <Panel title="Get a fresh wallet" back={back}>
      {v.balance[2]!.total > 0n && <AssetPicker value={id} set={(x) => { setId(x); setText(undefined); }} label="Pay from" />}
      <Amount id={id} text={value} set={setText} chips={s.chips} hint={error ? <span className="error">{error}</span> : same ? "Same as your deposit. A different amount blends in better." : max !== undefined && max < a.minIssue ? `You need at least ${money(a.minIssue, id)} plus the network fee.` : `Balance: ${money(v.balance[id]!.available, id)}`} />
      <Timing now={now} set={setNow} />
      <div className="rows">
        {id === 2 && <Row k="Arrives as SOL, at least" v={quote ? money(quote, 1) : "…"} />}
        {fee !== undefined && <Row k="Network fee, same for everyone" v={money(fee, id)} />}
      </div>
      <Action kind="gold" className="wide" disabled={!n || !!error || max === undefined} run={async () => {
        try {
          onStart(await client.issue(id, n!, now ? 0 : randomDelay()));
        } catch (e) {
          if (main && e instanceof AppError && e.problem === "no-ticket") setSignIn(true);
          throw e;
        }
      }} data-test="issue">Get a fresh wallet</Action>
      {signIn && main && <Action className="wide" run={async () => { await client.signIn(main.address); setSignIn(false); }} data-test="sign-in">Sign in with {main.name}</Action>}
    </Panel>
  );
}

export function Withdraw({ v, back, onStart }: { v: View; back(): void; onStart(id: string): void }) {
  const [id, setId] = useState(() => richest(v)), max = useMax(id, v), [text, setText] = useState(""), [to, setTo] = useState(""), [now, setNow] = useState(false);
  const n = parse(text, id), fee = v.relayFee[id], min = id === 1 ? 1_000_000n : 1n, error = amountError(n, id, min, max, max ? `You can withdraw up to ${money(max, id)}.` : "Not enough in your account.");
  const address = to.trim(), valid = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
  return (
    <Panel title="Withdraw" back={back}>
      {v.balance[2]!.total > 0n && <AssetPicker value={id} set={(x) => { setId(x); setText(""); }} label="Coin" />}
      <label className="field">To any Solana address<input value={to} onChange={(e) => setTo(e.target.value)} autoComplete="off" spellCheck={false} data-test="to" /></label>
      {to && !valid && <p className="error">This isn't a Solana address.</p>}
      <Amount id={id} text={text} set={setText} chips={[]} max={max} hint={error ? <span className="error">{error}</span> : `Balance: ${money(v.balance[id]!.available, id)}`} />
      <Timing now={now} set={setNow} />
      {fee !== undefined && <div className="rows"><Row k="Network fee, same for everyone" v={money(fee, id)} /></div>}
      <Action kind="gold" className="wide" disabled={!n || !!error || !valid || max === undefined} run={async () => onStart(await client.withdraw(id, n!, address, now ? 0 : randomDelay()))} data-test="withdraw">Withdraw</Action>
    </Panel>
  );
}
