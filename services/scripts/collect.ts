// Brings OUR money home. Never touches money of users: from the pool we can take only our own notes, with our own account keys.
//   node scripts/collect.ts notes   <rpc> <pool.json> <relay url> <key folder> <net> <destination> [--go] [more account keys...]
//   node scripts/collect.ts wallets <rpc> <pool.json> <relay url> <key folder> <net> <destination> [--go] [--stop-service] [more wallet keys...]
// Order: background is stopped, notes (the relayer is still running), relayer and filler are stopped, wallets. deploy/collect.sh does all of it.
// Without --go it only shows the plan. While the pool holds money of others, the relayer and the filler keep their SOL: users need them.
// --stop-service: take it anyway. Users then can withdraw only through another relayer.
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { SOL, ZEC } from "../../packages/account/src/index.ts";
import { poolChangeTx } from "../admin/chain-tx.ts";
import { poolHealth } from "../admin/pool-view.ts";
import { poolConfig } from "../client/index.ts";
import { closeBufferIx } from "../src/tx.ts";
import { PRIORITY, buffersOf, connect, finish, openAccount, openOrders, readKey, readPoolFile, say, send, serviceKeys, sol, tokenAmount } from "./_common.ts";

const all = process.argv.slice(2), flags = all.filter((x) => x.startsWith("--")), [cmd, url, poolPath, relay, dir, net, to, ...more] = all.filter((x) => !x.startsWith("--"));
if (!to || (cmd !== "notes" && cmd !== "wallets")) throw new Error("see the top of the file");
const go = flags.includes("--go"), file = readPoolFile(poolPath!), c = poolConfig(file), chain = await connect(url!, file), keys = serviceKeys(dir!, net!), home = new PublicKey(to), mint = c.mints[0]!;
const zec = (x: bigint) => `${Number(x) / 1e8} ZEC`;
if (!go) say("PLAN ONLY, nothing is sent. Add --go to do it");

if (cmd === "notes") {
  for (const path of [keys.backgroundAccount, ...more]) {
    const a = await openAccount(path, file, chain, relay!);
    say(`account ${path.split("/").slice(-2).join("/")}: ${sol(a.balance(SOL).total)}, ${zec(a.balance(ZEC).total)}, wallets ${a.wallets.length}`);
    if (a.history.some((x) => x.order?.status === "open")) throw new Error("a ZEC order is still open: wait for it and repeat");
    for (const w of a.wallets) {
      const left = await chain.balance(w.address), tokens = left ? await chain.tokenAccounts(w.address) : [];
      if (left + tokens.reduce((x, t) => x + t.lamports, 0n) < 1_100_000n) continue;
      say(`  fresh wallet ${w.address}: ${sol(left)}, token accounts ${tokens.length}`);
      if (go) await finish(a, "  back to the pool", await a.sendBack(w.index));
    }
    // Merging of notes costs a relay fee each: the last crumbs below two fees stay.
    for (const asset of [SOL, ZEC]) for (let v; (v = await a.maxSpend(asset)) > (asset === SOL ? 2_000_000n : 50_000n); ) {
      say(`  to withdraw ${asset === SOL ? sol(v) : zec(v)} to ${to}`);
      if (!go) break;
      await finish(a, "  withdrawal", await a.withdraw(asset, v, to));
    }
    if (go) say(`  crumbs left: ${sol(a.balance(SOL).total)}, ${zec(a.balance(ZEC).total)}`);
  }
  for (const f of (await poolHealth(chain, c)).assets.filter((a) => a.fees > 0n)) {
    const p = await poolHealth(chain, c), { tx, text } = poolChangeTx(c, p, { kind: "collect", asset: f.asset }, await chain.blockhash());
    say(text, "to", p.treasury);
    if (go) await send(chain, "deposit fees", [keys.deployer], tx.instructions);
  }
}
if (cmd === "wallets") {
  const p = await poolHealth(chain, c), orders = await openOrders(chain, file), foreign = orders.length > 0 || p.assets.some((a) => a.total > (a.asset === SOL ? 2_000_000n : 50_000n));
  say(`the pool still owes: ${p.assets.map((a) => (a.asset === SOL ? sol(a.total) : zec(a.total))).join(", ")}, open orders ${orders.length}`);
  const service = !foreign || flags.includes("--stop-service");
  if (!service) say("the pool holds money of others: the relayer and the filler are left alone");
  const list = [...keys.background, ...more.map(readKey), ...(service ? [keys.filler, keys.relayer] : [])];
  let total = 0n;
  for (const k of list) {
    const me = k.publicKey;
    if (me.equals(home)) continue;
    for (const { pubkey } of await buffersOf(chain, file, me)) {
      say(`  forgotten buffer ${pubkey}`);
      if (go) await send(chain, "  buffer closed", [k], [closeBufferIx(c, me, new PublicKey(pubkey))]);
    }
    const ata = getAssociatedTokenAddressSync(mint, me), homeAta = getAssociatedTokenAddressSync(mint, home, true), [t] = await chain.accounts([ata]);
    if (t) {
      const n = tokenAmount(t.data);
      say(`  ${me.toBase58()}: ${zec(n)} and the token account rent`);
      if (go) await send(chain, "  ZEC moved, account closed", [k], [...(n ? [createAssociatedTokenAccountIdempotentInstruction(me, homeAta, home, mint), createTransferInstruction(ata, homeAta, me, n)] : []), createCloseAccountInstruction(ata, me, me)]);
    }
    const have = await chain.balance(me.toBase58()), fee = 5000n + BigInt(Math.ceil((1000 * PRIORITY) / 1e6));
    say(`  ${me.toBase58()}: ${sol(have)}`);
    if (have <= fee) continue;
    total += have - fee;
    // Down to zero: an account with a crumb below the rent minimum is not allowed.
    if (go) await send(chain, "  SOL moved", [k], [SystemProgram.transfer({ fromPubkey: me, toPubkey: home, lamports: have - fee })], 1000);
  }
  say(`${go ? "collected" : "to collect"} from wallets: ${sol(total)}. On ${to} now: ${sol(await chain.balance(to))}`);
}
process.exit(0);
