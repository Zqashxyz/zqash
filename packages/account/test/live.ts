// The real pool program in LiteSVM and a real proof. The relayer and the indexer here are minimal, the real ones live in services.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { AccountLayout, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createInitializeMintInstruction, createMintToInstruction, createAssociatedTokenAccountInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { address, getTransactionDecoder } from "@solana/kit";
import { base58 } from "@scure/base";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import { SOL, ZEC, concat, decodeEvent, digestBytes, hex, publicValues, transactData, unbase64, u64le, vaultAddress, view, type PoolConfig, type Ports, type RelayStatus, type SeenEvent, type Statement, type TokenAccount, type Witness } from "../src/index.ts";
import { inventorySwap, buildFillTx, orderAddresses, refundIx, type OrderProgram } from "../../swap/src/index.ts";
import { FEE, RATE } from "./sim.ts";

export const SO = process.env.ZQASH_SO ?? new URL("../../../program/target/deploy/zqash.so", import.meta.url).pathname;
export const PROVER = new URL("prover/target/release/zqash-test-prover", import.meta.url).pathname;
const CREATOR = Keypair.generate();
const m = (pubkey: PublicKey, isWritable = true, isSigner = false): AccountMeta => ({ pubkey, isWritable, isSigner });
const ZK_BYTES = (n: number[]) => new Uint8Array(Uint32Array.from(n).buffer);
const u64w = (v: bigint) => [Number(v & 0xffffffffn), Number(v >> 32n)];

export class LiveWorld implements Ports {
  svm = new LiteSVM().withNativeMints();
  id = new PublicKey(new Uint8Array(32).fill(21));
  relayer = Keypair.generate();
  mintAuth = Keypair.generate();
  cfg!: PoolConfig;
  log: SeenEvent[] = [];
  txs = new Map<string, "ok" | "failed">();
  jobs = new Map<string, { statement: Statement; proof: Uint8Array; notBefore: number; status: RelayStatus }>();
  orders = new Map<string, Statement>();
  height = 0;
  marketOpen = true;
  cu: Record<string, bigint> = {};

  constructor() {
    this.svm.addProgram(address(this.id.toBase58()), readFileSync(SO));
    for (const k of [CREATOR, this.relayer, this.mintAuth]) this.fund(k.publicKey, 1_000_000_000_000n);
    const pid = Uint8Array.of(1, 0), tree = Keypair.generate(), mint = Keypair.generate(), cluster = new Uint8Array(32).fill(10);
    const pool = PublicKey.findProgramAddressSync([Buffer.from("pool"), CREATOR.publicKey.toBytes(), pid], this.id)[0];
    this.cfg = { programId: this.id, pool, tree: tree.publicKey, cluster, mints: [mint.publicKey] };
    const size = 832 + 512 * 32, big = 1n << 60n, c = CREATOR.publicKey;
    this.run("tree", [SystemProgram.createAccount({ fromPubkey: c, newAccountPubkey: tree.publicKey, lamports: this.rent(size), space: size, programId: this.id })], [CREATOR, tree]);
    this.run("initialize", [this.ix([m(pool), m(tree.publicKey), m(vaultAddress(this.cfg, SOL)), m(c, true, true), m(SystemProgram.programId, false)], concat(Uint8Array.of(0), pid, cluster, u64le(big), u64le(1n), Uint8Array.of(0, 0), c.toBytes(), c.toBytes()))], [CREATOR]);
    this.run("mint", [SystemProgram.createAccount({ fromPubkey: c, newAccountPubkey: mint.publicKey, lamports: this.rent(82), space: 82, programId: TOKEN_PROGRAM_ID }), createInitializeMintInstruction(mint.publicKey, 8, this.mintAuth.publicKey, null)], [CREATOR, mint]);
    this.run("add asset", [this.ix([m(pool), m(vaultAddress(this.cfg, ZEC)), m(mint.publicKey, false), m(c, true, true), m(SystemProgram.programId, false), m(TOKEN_PROGRAM_ID, false)], concat(Uint8Array.of(1), u64le(big), u64le(1n)))], [CREATOR]);
    this.zecTo(this.relayer.publicKey, 0n);
  }
  rent = (n: number) => Number(this.svm.minimumBalanceForRentExemption(BigInt(n)));
  fund = (k: PublicKey, v: bigint) => void this.svm.airdrop(address(k.toBase58()), v as never);
  sol = (k: string) => BigInt(this.svm.getBalance(address(k)) ?? 0n);
  zec(owner: PublicKey) {
    const a = this.svm.getAccount(address(getAssociatedTokenAddressSync(this.cfg.mints[0]!, owner).toBase58()));
    return a.exists && a.data.length >= 165 ? AccountLayout.decode(new Uint8Array(a.data)).amount : 0n;
  }
  zecTo(owner: PublicKey, v: bigint) {
    const mint = this.cfg.mints[0]!, ata = getAssociatedTokenAddressSync(mint, owner), c = CREATOR.publicKey;
    this.run("zec", [createAssociatedTokenAccountInstruction(c, ata, owner, mint), createMintToInstruction(mint, ata, this.mintAuth.publicKey, v)], [CREATOR, this.mintAuth]);
  }
  ix = (keys: AccountMeta[], data: Uint8Array) => new TransactionInstruction({ programId: this.id, keys, data: Buffer.from(data) });
  exec(raw: Uint8Array, sig: string): string | null {
    const r = this.svm.sendTransaction(getTransactionDecoder().decode(raw));
    if (r instanceof FailedTransactionMetadata) return r.toString().slice(0, 300) + "\n" + r.meta().logs().slice(-6).join("\n");
    this.cu.last = r.computeUnitsConsumed();
    for (const l of r.logs()) {
      if (!l.startsWith("Program data: ")) continue;
      const event = decodeEvent(unbase64(l.slice(14)));
      if (event) this.log.push({ event, signature: sig, time: this.now() });
    }
    return null;
  }
  run(name: string, ixs: TransactionInstruction[], signers: Keypair[]): string | null {
    this.svm.expireBlockhash();
    const t = new Transaction({ feePayer: signers[0]!.publicKey, recentBlockhash: this.svm.latestBlockhash() }).add(...ixs);
    t.sign(...signers);
    const e = this.exec(new Uint8Array(t.serialize()), base58.encode(t.signature!));
    if (!e) this.cu[name] = this.cu.last!;
    else if (!name.startsWith("?")) throw new Error(name + ": " + e);
    return e;
  }
  now = () => Number(this.svm.getClock().unixTimestamp);
  advance(sec: number) {
    const c = this.svm.getClock();
    c.unixTimestamp += BigInt(sec);
    this.svm.setClock(c);
    this.height += Math.ceil(sec * 2.5);
    for (const j of this.jobs.values()) {
      if (j.status.state !== "queued" || j.notBefore > this.now()) continue;
      const e = this.#transact(j.statement, j.proof);
      j.status = e ? { state: "rejected", reason: e } : { state: "sent" };
    }
    if (this.marketOpen) for (const [k, s] of this.orders) if (BigInt(this.now()) <= s.order!.terms.deadline) this.#fill(k, s);
  }
  #transact(s: Statement, proof: Uint8Array): string | null {
    const b = Keypair.generate(), r = this.relayer.publicKey, size = proof.length + 64, { pool, tree } = this.cfg;
    this.run("buffer", [SystemProgram.createAccount({ fromPubkey: r, newAccountPubkey: b.publicKey, lamports: this.rent(size), space: size, programId: this.id }), this.ix([m(b.publicKey), m(r, false, true)], Uint8Array.of(8))], [this.relayer, b]);
    for (let at = 0; at < proof.length; at += 950) {
      const o = new Uint8Array(4);
      view(o).setUint32(0, at, true);
      this.run("write", [this.ix([m(b.publicKey), m(r, false, true)], concat(Uint8Array.of(9), o, proof.subarray(at, at + 950)))], [this.relayer]);
    }
    const nf = [s.nf1, s.nf2].map((n) => PublicKey.findProgramAddressSync([Buffer.from("nf"), pool.toBytes(), digestBytes(n)], this.id));
    const o = orderAddresses(this.id, digestBytes(s.nf1)), keys = [m(pool), m(tree), m(b.publicKey), m(r, true, true), m(nf[0]![0]), m(nf[1]![0]), m(SystemProgram.programId, false)];
    if (s.amount + s.fee > 0n) keys.push(m(vaultAddress(this.cfg, s.asset)));
    if (s.amount + s.fee > 0n && s.asset !== SOL) keys.push(m(getAssociatedTokenAddressSync(this.cfg.mints[0]!, r)), m(TOKEN_PROGRAM_ID, false));
    if (s.action === 1) keys.push(m(new PublicKey(s.recipient)));
    if (s.action === 2) keys.push(m(o.order), m(o.orderToken), m(this.cfg.mints[0]!, false));
    const e = this.run("?transact", [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), this.ix(keys, transactData(s, { nf1: nf[0]![1], nf2: nf[1]![1], order: o.orderBump, token: o.tokenBump }))], [this.relayer]);
    if (!e && s.order) this.orders.set(hex(digestBytes(s.nf1)), s);
    return e;
  }
  orderProgram = (): OrderProgram => ({ programId: this.id, takeTag: 11, settleTag: 12, refundTag: 13 });
  #extra = () => [m(this.cfg.pool), m(this.cfg.tree)];
  #fill(k: string, s: Statement) {
    const t = s.order!.terms, r = this.relayer.publicKey, solVault = vaultAddress(this.cfg, SOL);
    this.svm.expireBlockhash();
    const tx = buildFillTx(this.orderProgram(), { order: { nullifier: digestBytes(s.nf1), amountIn: t.amountIn, minOut: t.minOut, recipient: t.outKind ? solVault : new PublicKey(t.recipient), rentPayer: r }, filler: r, swap: { ...inventorySwap(), units: 400_000 }, pay: { exact: t.amountIn * RATE }, mint: this.cfg.mints[0]!, solVault, tables: [], blockhash: this.svm.latestBlockhash(), extra: this.#extra() });
    tx.sign([this.relayer]);
    const e = this.exec(tx.serialize(), base58.encode(tx.signatures[0]!));
    if (e) throw new Error("fill: " + e);
    this.cu.fill = this.cu.last!;
    this.orders.delete(k);
  }

  feed = { events: async (from: number) => this.log.slice(from) };
  prover = {
    params: 1,
    prove: async (w: Witness, s: Statement) => {
      const seed = [...new Uint32Array(crypto.getRandomValues(new Uint8Array(32)).buffer)];
      const input = ZK_BYTES([...seed, w.asset, ...u64w(s.amount + s.fee), ...publicValues(s), ...w.inputs.flatMap((i) => [...i.sk, ...i.rho, ...u64w(i.amount), i.index, ...i.path.flat()]), ...w.outputs.flatMap((o) => [...o.partial, ...u64w(o.amount)])]);
      const r = spawnSync(PROVER, { input, maxBuffer: 1 << 24 });
      if (r.status) throw new Error("prover: " + r.stderr);
      return new Uint8Array(r.stdout);
    },
  };
  relay = {
    info: async () => ({ relayer: this.relayer.publicKey.toBase58(), fee: FEE }),
    submit: async (j: { statement: Statement; proof: Uint8Array; notBefore: number }) => void this.jobs.set(hex(digestBytes(j.statement.nf1)), { ...j, status: { state: "queued" } }),
    status: async (n: string): Promise<RelayStatus> => this.jobs.get(n)?.status ?? { state: "unknown" },
    hurry: async (): Promise<RelayStatus> => ({ state: "unknown" }),
    refund: async (n: string) => {
      const s = this.orders.get(n);
      if (!s) return;
      this.run("refund", [ComputeBudgetProgram.setComputeUnitLimit({ units: 500_000 }), refundIx(this.orderProgram(), { nullifier: digestBytes(s.nf1), vault: vaultAddress(this.cfg, s.asset), rentPayer: this.relayer.publicKey, extra: this.#extra() })], [this.relayer]);
      this.orders.delete(n);
    },
  };
  quotes = { minOut: async (a: bigint) => (a * RATE * 99n) / 100n };
  chain = {
    blockhash: async () => (this.svm.expireBlockhash(), { blockhash: this.svm.latestBlockhash() as string, lastValidBlockHeight: this.height + 150 }),
    blockHeight: async () => this.height,
    balance: async (a: string) => this.sol(a),
    status: async (s: string) => this.txs.get(s) ?? ("unknown" as const),
    accounts: async (keys: string[]) => keys.map((k) => {
      const a = this.svm.getAccount(address(k));
      return a.exists ? { owner: String(a.programAddress), lamports: BigInt(a.lamports), data: new Uint8Array(a.data) } : null;
    }),
    rent: async (n: number) => Number(this.svm.minimumBalanceForRentExemption(BigInt(n))),
    priority: async () => 1000,
    send: async (raw: Uint8Array) => {
      const sig = base58.encode(raw.subarray(1, 65));
      if (this.txs.has(sig)) return;
      const e = this.exec(raw, sig);
      if (e) throw new Error(e);
      this.txs.set(sig, "ok");
    },
    tokenAccounts: async (owner: string): Promise<TokenAccount[]> =>
      [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].flatMap((program) =>
        this.svm.getProgramAccounts(address(program.toBase58())).filter((a) => a.lamports > 0n && a.data.length >= 165 && base58.encode(new Uint8Array(a.data).subarray(32, 64)) === owner)
          .map((a) => ({ address: new PublicKey(a.address), program, lamports: BigInt(a.lamports), data: new Uint8Array(a.data) }))),
  };
}
