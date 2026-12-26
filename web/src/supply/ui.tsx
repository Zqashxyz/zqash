// Dark Supply: how much of the token is hidden by everyone, what your hidden tokens keep for you, and hiding them from the main wallet.
import { useEffect, useState } from "react";
import { client } from "../client.ts";
import { config, solscan } from "../config.ts";
import { asset, format, money, parse, short } from "../lib/money.ts";
import type { Go } from "../lib/nav.ts";
import type { MainWallet } from "../lib/wallet.ts";
import type { View } from "../protocol.ts";
import { Action, Amount, Hidden, Icon, Out, Panel, Row, V, amountError, pct } from "../ui/parts.tsx";
import { FLAG as DROPS } from "../drops/types.ts";
import type { SupplyView } from "./types.ts";

const dollars = (n: number) => n > 0 && n < 0.01 ? "under $0.01" : "$" + n.toLocaleString("en-US", { maximumFractionDigits: n < 100 ? 2 : 0 });
const share = (a: NonNullable<SupplyView["all"]>) => (a.supply ? Number((a.hidden * 1_000_000n) / a.supply) / 10_000 : 0);
/** Small shares are not rounded to zero: the number is there to be checked. */
const percent = (x: number) => (x === 0 ? "0%" : x < 0.01 ? "under 0.01%" : x.toFixed(x < 10 ? 2 : 1) + "%");
const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const wallets = (n: number) => `${n} active ${n === 1 ? "wallet" : "wallets"}`;

export function Supply({ v, s, go }: { v: View; s: SupplyView; go: Go }) {
  const token = v.terms!.token!, usd = token.usd !== undefined ? (Number(s.hidden) / 10 ** token.decimals) * token.usd : undefined, part = s.all && share(s.all);
  return (
    <section className="card wide tp en" style={{ marginBottom: 12, flex: "none", height: "auto" }} aria-labelledby="h-ds" data-test="supply">
      <div className="hd" style={{ padding: 0 }}><h1 id="h-ds">Dark Supply</h1><Hidden /></div>
      <div className="ds">
        <div className="in" data-test="supply-all">
          <p className="mut">Of all ${token.symbol}, hidden here</p>
          <p className="fig" data-test="supply-share">{part === undefined ? "…" : percent(part)}</p>
          <div className="meter" style={{ background: "var(--soft)" }}><i style={{ width: `${Math.min(100, Math.max(part ? 1 : 0, part ?? 0))}%` }} /></div>
          {s.all && <p className="hint">{format(s.all.hidden, token, 0)} of {format(s.all.supply, token, 0)}. Straight from Solana: <Out href={solscan("account", s.all.vault)}>the vault {short(s.all.vault)}<Icon n="arrow-up-right" c="xs" /></Out></p>}
          <p className="hint" style={{ marginTop: "auto" }}>{s.proving ? "Building a proof on your device…" : "Your browser proves that you hid enough. The proof shows the tier, not the amount and not which tokens are yours."} <a className="link" href={config.site.how + "#supply"}>How it works</a></p>
        </div>
        <div className="in" data-test="supply-mine">
          <p className="mut">You hid</p>
          <p className="fig"><V>{money(s.hidden, s.asset)}</V></p>
          {s.tier ? <div className="rows">
            <Row k="Your hidden tier" v={s.tier.name} />
            <Row k="Fresh wallets" v={s.ticketsFrom && !s.kept ? `${s.tier.wallets}, from ${day(s.ticketsFrom)}` : wallets(s.tier.wallets)} />
            <Row k="Deposit fee" v={pct(s.tier.feeBps)} />
            {s.drops && <Row k="Drops, counted" v={s.drops.of ? `${s.drops.counted} of ${s.drops.of} checks` : "From the next check"} />}
          </div> : <p className="hint">{s.hidden > 0n && usd !== undefined ? <>Worth <V>{dollars(usd)}</V>. </> : null}{s.next ? `Hide ${dollars(s.next.minUsd)} of $${token.symbol} and you’re on ${s.next.name}: ${wallets(s.next.wallets)} and a ${pct(s.next.feeBps)} deposit fee.` : "Hidden tokens count for your tier."}</p>}
          {s.tier && s.next && s.next.more > 0n && <p className="hint">{s.next.name} needs <V>{money(s.next.more, s.asset)}</V> more.</p>}
        </div>
      </div>
      {s.next && s.next.more === 0n && <p className="note" role="status">Up to four parts count at a time, and yours has more. Take some out and hide it again as one part to reach {s.next.name}.</p>}
      {s.ticketsFrom && <p className="note" role="status" data-test="supply-from">{s.kept ? `Until ${day(s.ticketsFrom)} you use the fresh wallets you got with your main wallet. From then on, the ${token.symbol} you hid gives you new ones.` : `The lower deposit fee works already. Fresh wallets for the ${token.symbol} you hid open on ${day(s.ticketsFrom)}.`}</p>}
      <div className="ds-a"><Action kind="y" run={() => go.panel({ at: "hide" })} data-test="go-hide">Hide ${token.symbol}</Action>{s.hidden > 0n && <Action kind="w" run={() => go.panel({ at: "take", asset: s.asset })} data-test="go-take">Take out</Action>}</div>
    </section>
  );
}

export function HideTokens({ v, s, main, back, onConnect, onStart }: { v: View; s: SupplyView; main: MainWallet | null; back(): void; onConnect(): void; onStart(id: string): void }) {
  const token = v.terms!.token!, [text, setText] = useState(""), [have, setHave] = useState<bigint>(), known = asset(s.asset).decimals === token.decimals, n = known ? parse(text, s.asset) : null;
  useEffect(() => {
    let on = true;
    setHave(undefined);
    const load = () => main && client.supplyBalance(main.address).then((b) => on && setHave(b), () => {});
    void load();
    const t = setInterval(load, 20_000);
    return () => ((on = false), clearInterval(t));
  }, [main?.address]);
  const error = amountError(n, s.asset, 1n, have, `Your wallet has ${money(have ?? 0n, s.asset)}.`), usd = n && token.usd !== undefined ? (Number(n) / 10 ** token.decimals) * token.usd : undefined;
  const drops = __DROPS__ && v.terms!.flags.includes(DROPS);
  // Hidden and open tokens do not add up: the better of the two counts.
  const plans = v.terms!.plans!, worth = (units: bigint) => (Number(units) / 10 ** token.decimals) * (token.usd ?? 0), tierOf = (dollars: number) => plans.filter((p) => p.minUsd > 0 && dollars >= p.minUsd * 0.98).sort((a, b) => b.minUsd - a.minUsd)[0];
  const min = (p?: { minUsd: number }) => p?.minUsd ?? 0, best = (a?: (typeof plans)[number], b?: (typeof plans)[number]) => (min(a) >= min(b) ? a : b);
  const dark = n ? tierOf(worth(s.hidden + n)) : undefined, before = best(have !== undefined ? tierOf(worth(have)) : undefined, plans.find((p) => p.name === s.tier?.name)), after = best(dark, have !== undefined && n ? tierOf(worth(have - n)) : undefined), less = !!n && !error && token.usd !== undefined && min(after) < min(before);
  return (
    <Panel id="hide" title={`Hide ${token.symbol}`} back={back} size="lg" foot={main
      ? <><Action kind="y" disabled={!n || !!error || have === undefined} run={async () => onStart(await client.hideTokens(n!, main.address))} data-test="hide-confirm">Hide {n && !error ? money(n, s.asset) : token.symbol}</Action><p className="hint" style={{ textAlign: "center" }}>From {short(main.address)} in {main.name}</p></>
      : <Action kind="y" run={onConnect}>Connect wallet</Action>}>
      <Amount id={s.asset} text={text} set={setText} chips={[]} max={have} error={error} hint={usd !== undefined ? `About ${dollars(usd)}` : have !== undefined ? `In your wallet: ${money(have, s.asset)}` : "From your main wallet"} />
      <p className="note" role="status" data-test="hide-public">This step is public: your wallet and the amount. Taking {token.symbol} out later or placing an order with it is public too, but Solana doesn’t show whose hidden balance it came from. While few people hide {token.symbol}, it can be guessed.</p>
      {less && <p className="error" role="alert" data-test="hide-less">This changes your tier from {before!.name} to {after?.name ?? plans.find((p) => !p.minUsd)?.name ?? "none"}: hidden and open {token.symbol} don’t add up. To stay on {before!.name}, hide {dollars(before!.minUsd)} or more, or keep that much in your wallet.</p>}
      <div className="rows" style={{ padding: "0 4px" }}>{dark && <><Row k="Deposit fee" v={`${pct(dark.feeBps)}, right away`} /><Row k={`Fresh wallets until ${day(s.nextPeriod)}`} v="The ones you have now" /><Row k={`From ${day(s.nextPeriod)}`} v={wallets(dark.wallets)} /></>}{drops && <Row k="Drops" v="Count from the next check" />}<Row k="Fee for hiding" v="0.001 SOL" /></div>
      <p className="hint">{drops && "For drops, open the app at least once between two of them: your browser has to prove what you hid. "}Your main wallet pays the fee. The tokens are yours all the time, take them out whenever you want.</p>
    </Panel>
  );
}
