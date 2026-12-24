// Step 1: sign-in and the account key.
import { useState } from "react";
import { client } from "../client.ts";
import { config } from "../config.ts";
import { connect, type WalletState } from "../lib/wallet.ts";
import { errorText } from "../lib/problems.ts";
import { Action, Out, Panel } from "./parts.tsx";

export function Welcome({ onConnect, onRestore, connected }: { onConnect(): void; onRestore(): void; connected: boolean }) {
  return (
    <section className="welcome">
      <h1>Zqash. Quantum Zcash for Solana. Trade anywhere.</h1>
      <p>Your money sits in a private account. Need to trade? Get a fresh wallet and use it in any terminal. Done? Send it back.</p>
      <div className="buttons">
        {connected
          ? <Action kind="gold" run={() => client.create()} data-test="create">Create my account</Action>
          : <Action kind="gold" run={onConnect} data-test="connect">Connect wallet</Action>}
        <Action kind="soft" run={onRestore} data-test="have-key">I have an account key</Action>
      </div>
      <ul className="pillars">
        <li><b>Hide like Zcash.</b><span>A shielded balance in SOL or ZEC, any amount.</span></li>
        <li><b>Survive quantum.</b><span>Hash-based proofs, checked by Solana itself.</span></li>
        <li><b>Trade anywhere.</b><span>A fresh Solana wallet whenever you need one.</span></li>
      </ul>
    </section>
  );
}

const mobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
export function Connect({ state, close }: { state: WalletState; close(): void }) {
  const known = config.wallets, missing = known.filter((k) => !state.found.some((f) => f.name.startsWith(k.standard)));
  return (
    <Panel title="Connect your wallet" back={close}>
      <p>Use the Solana wallet you add funds from.</p>
      <div className="wallet-list">
        {state.found.map((w) => (
          <Action key={w.name} kind="soft" className="wide" run={async () => { if (await connect(w)) close(); }} data-test={`wallet-${w.name}`}>
            <img src={w.icon} alt="" width="24" height="24" />{w.name}
          </Action>
        ))}
        {missing.map((w) => (
          <Out key={w.name} className="pill soft wide ghost" href={mobile && w.browse ? w.browse(location.origin + "/") : w.install}>{w.name}<small>{mobile && w.browse ? "Open in app" : "Install"}</small></Out>
        ))}
      </div>
    </Panel>
  );
}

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
    <form className="key-source" onSubmit={(e) => { e.preventDefault(); const s = file ?? text; if (s) void go(s); }}>
      <label className={`pill soft wide file ${busy ? "busy" : ""}`}>
        {file ? file.name : label}
        <input type="file" accept=".json,application/json,text/plain" disabled={busy} data-test="key-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { setFile(f); void go(f); } }} />
      </label>
      {paste ? (
        <label className="field">Account key<input value={text} onChange={(e) => { setText(e.target.value); setFile(null); }} autoComplete="off" spellCheck={false} placeholder="zq1…" data-test="key-text" /></label>
      ) : <button type="button" className="link" onClick={() => setPaste(true)}>Paste the key instead</button>}
      {ask && <label className="field">Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" /></label>}
      {(ask || (paste && text)) && <button className="pill dark wide" disabled={busy} data-test="key-submit">Continue</button>}
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

export function SaveKey({ note }: { note?: string }) {
  const [saved, setSaved] = useState(false), [password, setPassword] = useState("");
  async function save() {
    const url = await client.keyFile(password || undefined), a = document.createElement("a");
    a.href = url;
    a.download = "zqash-account-key.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setSaved(true);
  }
  return (
    <Panel title="Save your account key">
      <p className="lead">Lose this key, lose the account.</p>
      <p>This file opens your account and every wallet it gives you, on any device. Nobody can reset it.</p>
      <ol className="steps">
        <li className={saved ? "ok" : ""}>
          <b>Save the file</b>
          <details><summary>Add a password</summary><form onSubmit={(e) => { e.preventDefault(); void save(); }}><input type="text" hidden readOnly autoComplete="username" value="Zqash account key" /><label className="field">Password for this file<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></label></form><p className="hint">You'll need both the file and the password.</p></details>
          <Action kind={saved ? "soft" : "gold"} className="wide" run={save} data-test="save-key">{saved ? "Save again" : "Save key file"}</Action>
          <Action kind="soft" className="text" run={async () => { await navigator.clipboard.writeText(await client.keyText()); setSaved(true); }}>Copy the key instead</Action>
        </li>
        <li className={saved ? "" : "off"} inert={!saved}>
          <b>Check your copy</b>
          <p>Pick the file you just saved. Then you can add funds.</p>
          <KeySource label="Choose the saved file" run={(s, p) => client.confirmBackup(s, p)} />
        </li>
      </ol>
      {note && <p className="hint">{note}</p>}
    </Panel>
  );
}
export const Restore = ({ back }: { back(): void }) => (
  <Panel title="Open your account" back={back}>
    <p>Your balance and every wallet come back with one key. The file is read on this device and never uploaded.</p>
    <KeySource label="Choose key file" run={(s, p) => client.restore(s, p)} />
  </Panel>
);
export const Ready = ({ next }: { next(): void }) => (
  <Panel title="Your private account is ready" tone="gold">
    <p>Add SOL or ZEC. Your balance stays hidden.</p>
    <Action run={next} data-test="ready-next">Add funds</Action>
    <img className="cat" src="/cat.svg" alt="" width="180" height="107" />
  </Panel>
);
