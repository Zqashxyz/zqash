// Before the account: sign-in and the account key.
import { useState, type ReactNode } from "react";
import { client } from "../client.ts";
import { config } from "../config.ts";
import { errorText } from "../lib/problems.ts";
import { connect, type WalletState } from "../lib/wallet.ts";
import { saveFile } from "./pages.tsx";
import { Action, Cat, Hidden, Icon, Logo, Out } from "./parts.tsx";

const Split = ({ id, art, children }: { id: string; art?: "key" | "wallet"; children: ReactNode }) => (
  <section className={`card split ${art ? "k" : ""}`}><div className="tx" key={id}>{children}</div><div className="yl" aria-hidden="true">{art && <span className="art" key={art}><img src={`/art/${art}.svg`} alt="" /></span>}<Cat /></div></section>
);
const BackLink = ({ run }: { run(): void }) => <button type="button" className="link q backl" onClick={run}><Icon n="chevron-left" c="xs" />Back</button>;
const TITLE = { fontSize: 42, lineHeight: "45px" };

export const Boot = () => <Split id="boot"><p className="form lead" role="status" style={{ font: "450 30px/36px var(--head)" }}>Opening Zqash…</p></Split>;
export const Blocked = () => <Split id="blocked"><div className="form"><h1 tabIndex={-1}>Your browser blocked storage</h1><p className="txt">Zqash keeps your account on this device. Turn off private browsing or open the page in another browser.</p></div></Split>;
export const Welcome = ({ onConnect, onRestore, connected }: { onConnect(): void; onRestore(): void; connected: boolean }) => (
  <>
    <Split id="welcome"><div className="en"><h1 className="xl">Zqash. Quantum Zcash for Solana. Trade anywhere.</h1>
      <p className="lg">Your money sits in a private account. Need to trade? Get a fresh wallet and use it in any terminal. Done? Send it back.</p>
      <div className="bt">
        {connected ? <Action kind="y" run={() => client.create()} data-test="create">Create my account</Action> : <Action kind="y" run={onConnect} data-test="connect">Connect wallet</Action>}
        <Action kind="s" run={onRestore} data-test="have-key">I have an account key</Action>
      </div>
    </div></Split>
    <ul className="pil">{[["Hide like Zcash.", "A shielded balance in SOL or ZEC, any amount."], ["Survive quantum.", "Hash-based proofs, checked by Solana itself."], ["Trade anywhere.", "A fresh Solana wallet whenever you need one."]].map(([b, t], i) => <li key={b} className="card en" style={{ "--n": i + 1 } as React.CSSProperties}><b>{b}</b><span>{t}</span></li>)}</ul>
    <p className="ft">Zqash is an independent project, not affiliated with Zcash.</p>
  </>
);

const mobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
/** Wallets found in the browser and the ones that can be installed. Used before the account and in the right column. */
export function WalletList({ state, done }: { state: WalletState; done(): void }) {
  const missing = config.wallets.filter((k) => k.standard && !state.found.some((f) => f.name.startsWith(k.standard!)));
  return (
    <div className="wls">
      {state.found.map((w) => <Action key={w.name} kind="s" run={async () => { if (await connect(w)) done(); }} data-test={`wallet-${w.name}`}><Logo src={config.wallets.find((k) => k.standard && w.name.startsWith(k.standard))?.icon ?? w.icon} s={28} />{w.name}</Action>)}
      {missing.map((w) => <Out key={w.name} className="btn s" href={mobile && w.browse ? w.browse(location.origin + "/") : w.install!}><Logo src={w.icon} s={28} />{w.name}<small>{mobile && w.browse ? "Open in app" : "Install"}</small></Out>)}
    </div>
  );
}
export const Connect = ({ state, back }: { state: WalletState; back(): void }) => (
  <Split id="connect" art="wallet"><div className="form"><BackLink run={back} /><h1 tabIndex={-1}>Connect your wallet</h1><p className="txt">Use the Solana wallet you add funds from.</p><WalletList state={state} done={back} /></div></Split>
);

/** A file or a pasted string. The file goes to the worker as a whole, the page does not read it. */
function KeySource({ run, label }: { run(source: File | string, password?: string): Promise<unknown>; label: string }) {
  const [file, setFile] = useState<File | null>(null), [paste, setPaste] = useState(false), [text, setText] = useState(""), [password, setPassword] = useState(""), [ask, setAsk] = useState(false), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  async function go(source: File | string, pass = password) {
    setBusy(true);
    setError("");
    try {
      await run(source, pass || undefined);
    } catch (e) {
      const t = errorText(e);
      if (/password/i.test(t)) setAsk(true);
      setError(t);
    }
    setBusy(false);
  }
  return (
    <form className="keyf" onSubmit={(e) => { e.preventDefault(); const s = file ?? text; if (s) void go(s); }}>
      <label className="btn s cut" style={{ cursor: "pointer" }} aria-busy={busy}><Icon n="file-key-2" c="s" /><span>{file ? file.name : label}</span>
        <input type="file" className="sr" accept=".json,application/json,text/plain" disabled={busy} data-test="key-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { setFile(f); void go(f); } }} />
      </label>
      {paste ? <label className="field">Account key<input value={text} onChange={(e) => { setText(e.target.value); setFile(null); }} autoComplete="off" spellCheck={false} placeholder="zq1…" data-test="key-text" /></label>
        : <button type="button" className="link" onClick={() => setPaste(true)}>Paste the key instead</button>}
      {ask && <label className="field">Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" /></label>}
      {error && <p className="error" role="alert">{error}</p>}
      {(ask || (paste && text)) && <button className="btn k" disabled={busy} data-test="key-submit">Continue</button>}
    </form>
  );
}
export const Restore = ({ back }: { back(): void }) => (
  <Split id="restore" art="key"><div className="form"><BackLink run={back} /><h1 tabIndex={-1}>Open your account</h1><p className="txt">Your balance and every wallet come back with one key. The file is read on this device and never uploaded.</p><div className="ks"><KeySource label="Choose key file" run={(s, p) => client.restore(s, p)} /></div></div></Split>
);
export function SaveKey() {
  const [saved, setSaved] = useState(false), [ask, setAsk] = useState(false), [password, setPassword] = useState("");
  const save = async () => { await saveFile(password || undefined); setSaved(true); setAsk(false); };
  return (
    <Split id="savekey" art="key"><div className="form"><h1 tabIndex={-1}>Save your account key</h1><p className="lead">Lose this key, lose the account.</p>
      <p className="txt">This file opens your account and every wallet it gives you, on any device. Nobody can reset it.</p>
      <ol className="ks">
        <li className={saved ? "ok" : ""}><h2><i>{saved ? <Icon n="check" c="xs" /> : 1}</i>Save the file</h2>
          {ask ? <form className="keyf" onSubmit={(e) => { e.preventDefault(); void save(); }}><input type="text" hidden readOnly autoComplete="username" value="Zqash account key" /><label className="field">Password for this file<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></label><p className="hint">You'll need both the file and the password.</p></form>
            : !saved && <button type="button" className="link" onClick={() => setAsk(true)}>Add a password</button>}
          <Action kind={saved ? "s" : "y"} run={save} data-test="save-key">{saved ? "Save again" : "Save key file"}</Action>
          {!saved && <CopyKey done={() => setSaved(true)} />}
        </li>
        <li className={saved ? "" : "offs"} inert={!saved}><h2><i>2</i>Check your copy</h2><p className="hint" style={{ fontSize: 13, lineHeight: "18px" }}>Pick the file you just saved. Then you can add funds.</p><KeySource label="Choose the saved file" run={(s, p) => client.confirmBackup(s, p)} /></li>
      </ol>
    </div></Split>
  );
}
function CopyKey({ done }: { done(): void }) {
  const [error, setError] = useState("");
  return <><button type="button" className="link" onClick={async () => { try { await navigator.clipboard.writeText(await client.keyText()); done(); } catch (e) { setError(errorText(e)); } }}>Copy the key instead</button>{error && <p className="error" role="alert">{error}</p>}</>;
}
export const Ready = ({ next }: { next(): void }) => (
  <Split id="ready"><div className="form"><h1 tabIndex={-1} style={TITLE}>Your private account is ready</h1><p className="txt" style={{ fontSize: 16 }}>Add SOL or ZEC. Your balance stays hidden.</p><p><Hidden /></p><Action kind="y" run={next} data-test="ready-next" style={{ width: "auto", justifySelf: "start", padding: "0 28px", marginTop: 6 }}>Add funds</Action></div></Split>
);
