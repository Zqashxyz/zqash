import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  ExtensionType, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountInstruction, createInitializeMintInstruction, createInitializeTransferFeeConfigInstruction,
  createMintToInstruction, createSyncNativeInstruction, createTransferCheckedWithFeeInstruction, getAssociatedTokenAddressSync, getMintLen,
} from "@solana/spl-token";
import { SystemProgram } from "@solana/web3.js";
import { Account, AccountKey, MemoryStore, SOL, ZEC, exportKeyFile, importKeyFile, type AccountOptions } from "../src/index.ts";
import { FEE, RATE, Wallet } from "./sim.ts";
import { LiveWorld, PROVER, SO } from "./live.ts";

const ONE = 1_000_000_000n;
const skip = !existsSync(SO) || !existsSync(PROVER) ? "zqash.so and test/prover are required (cargo build --release)" : false;

test("real program and proof: full path, swap, order refund, another device", { skip }, async (t) => {
  const w = new LiveWorld(), main = new Wallet(), key = AccountKey.generate();
  const opt = (k: AccountKey): AccountOptions => ({ key: k, pool: w.cfg, store: new MemoryStore(), ports: w, now: w.now });
  const settle = async (a: Account, max = 80) => {
    for (let i = 0; i < max; i++) {
      if (!(await a.tick(main))) return;
      w.advance(20);
    }
    throw new Error("not finished: " + JSON.stringify(a.operations.map((o) => [o.kind, o.state, o.error])));
  };
  w.fund(main.key.publicKey, 20n * ONE);
  w.zecTo(main.key.publicKey, 5n * 100_000_000n);
  const a = await Account.open(opt(key), true);

  await a.deposit(SOL, 5n * ONE, main.address);
  await a.deposit(ZEC, 300_000_000n, main.address);
  await settle(a);
  assert.deepEqual([a.balance(SOL).total, a.balance(ZEC).total], [5n * ONE, 300_000_000n]);

  await a.issue(SOL, 2n * ONE);
  await settle(a);
  const f = a.wallets[0]!, fresh = Keypair.fromSecretKey(a.walletKey(f.index).secretKey);
  assert.equal(w.sol(f.address), 2n * ONE);
  t.diagnostic(`issue: ${w.cu["?transact"]} CU`);

  // Left on the wallet: an empty account, wSOL, dust, Token-2022 with a withheld fee.
  const mk = async (mint: Keypair, program: PublicKey, ext = false) => {
    const len = ext ? getMintLen([ExtensionType.TransferFeeConfig]) : 82, p = w.mintAuth.publicKey;
    w.run("mint", [SystemProgram.createAccount({ fromPubkey: p, newAccountPubkey: mint.publicKey, lamports: w.rent(len), space: len, programId: program }), ...(ext ? [createInitializeTransferFeeConfigInstruction(mint.publicKey, p, p, 100, 1000n, program)] : []), createInitializeMintInstruction(mint.publicKey, 0, p, null, program)], [w.mintAuth, mint]);
  };
  const ata = (mint: PublicKey, owner: PublicKey, program = TOKEN_PROGRAM_ID) => {
    const x = getAssociatedTokenAddressSync(mint, owner, false, program);
    w.run("ata", [createAssociatedTokenAccountInstruction(fresh.publicKey, x, owner, mint, program)], [fresh]);
    return x;
  };
  const [empty, dust, fee] = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  await mk(empty, TOKEN_PROGRAM_ID); await mk(dust, TOKEN_PROGRAM_ID); await mk(fee, TOKEN_2022_PROGRAM_ID, true);
  ata(empty.publicKey, fresh.publicKey);
  const d = ata(dust.publicKey, fresh.publicKey), ws = ata(NATIVE_MINT, fresh.publicKey);
  w.run("dust", [createMintToInstruction(dust.publicKey, d, w.mintAuth.publicKey, 7n)], [w.mintAuth]);
  w.run("wsol", [SystemProgram.transfer({ fromPubkey: fresh.publicKey, toPubkey: ws, lamports: 300_000_000 }), createSyncNativeInstruction(ws)], [fresh]);
  const src = Keypair.generate();
  const from = ata(fee.publicKey, src.publicKey, TOKEN_2022_PROGRAM_ID), to = ata(fee.publicKey, fresh.publicKey, TOKEN_2022_PROGRAM_ID);
  w.fund(src.publicKey, ONE);
  w.run("fee mint", [createMintToInstruction(fee.publicKey, from, w.mintAuth.publicKey, 1000n, [], TOKEN_2022_PROGRAM_ID)], [w.mintAuth]);
  w.run("fee send", [createTransferCheckedWithFeeInstruction(from, fee.publicKey, to, src.publicKey, 1000n, 0, 10n, [], TOKEN_2022_PROGRAM_ID)], [src]);
  w.run("fee back", [createTransferCheckedWithFeeInstruction(to, fee.publicKey, from, fresh.publicKey, 990n, 0, 10n, [], TOKEN_2022_PROGRAM_ID)], [fresh]);
  assert.equal((await w.chain.tokenAccounts(f.address)).length, 4);

  await a.sendBack(f.index);
  await settle(a);
  assert.equal(w.sol(f.address), 0n, "SOL went down to zero");
  const left = await w.chain.tokenAccounts(f.address);
  assert.deepEqual(left.map((x) => x.address.toBase58()), [d.toBase58()], "only the unsold token is left");
  t.diagnostic(`return: +${a.history[0]!.amount} lamports`);

  await a.issue(ZEC, 100_000_000n);
  await settle(a);
  assert.equal(w.sol(a.wallets[1]!.address), 100_000_000n * RATE);
  t.diagnostic(`order: open ${w.cu["?transact"]} CU, fill ${w.cu.fill} CU`);

  const sol = a.balance(SOL).total;
  await a.convert(ZEC, 50_000_000n);
  await settle(a);
  assert.equal(a.balance(SOL).total, sol + 50_000_000n * RATE);

  w.marketOpen = false;
  const zec = a.balance(ZEC).total;
  await a.issue(ZEC, 20_000_000n);
  await settle(a);
  assert.equal(a.operations.at(-1)!.state, "refunded");
  assert.equal(a.balance(ZEC).total, zec - FEE[ZEC]!);

  // Two input notes and a merge, then withdrawal of everything.
  const target = Keypair.generate().publicKey, all = await a.maxSpend(SOL);
  await a.withdraw(SOL, all, target.toBase58());
  await settle(a);
  assert.equal(w.sol(target.toBase58()), all);
  assert.equal(a.balance(SOL).total, 0n);
  await a.withdraw(ZEC, await a.maxSpend(ZEC), w.relayer.publicKey.toBase58());
  await settle(a);
  assert.equal(a.balance(ZEC).total, 0n);

  const b = await Account.open(opt(importKeyFile(exportKeyFile(key))), true);
  await b.tick();
  assert.deepEqual([b.history, b.wallets, b.balance(SOL), b.balance(ZEC)], [a.history, a.wallets, a.balance(SOL), a.balance(ZEC)]);
  t.diagnostic(`history: ${a.history.map((h) => h.type).reverse().join(", ")}; pool events ${w.log.length}`);
});
test("the relayer cannot swap fields: the program rejects it", { skip }, async () => {
  const w = new LiveWorld(), main = new Wallet();
  w.fund(main.key.publicKey, 20n * ONE);
  const a = await Account.open({ key: AccountKey.generate(), pool: w.cfg, store: new MemoryStore(), ports: w, now: w.now }, true);
  await a.deposit(SOL, ONE, main.address);
  await a.tick(main); await a.tick();
  await a.issue(SOL, ONE / 2n);
  await a.tick();
  const [id, job] = [...w.jobs][0]!;
  const evil = Keypair.generate().publicKey.toBytes();
  for (const x of [{ recipient: evil }, { amount: ONE / 2n + 1n }, { fee: 0n }, { ct1: new Uint8Array(72) }]) {
    w.jobs.clear();
    w.jobs.set(id, { ...job, statement: { ...job.statement, ...x }, status: { state: "queued" } });
    w.advance(1);
    assert.equal(w.jobs.get(id)!.status.state, "rejected", JSON.stringify(Object.keys(x)));
  }
  assert.equal(w.log.length, 1);
  w.jobs.clear();
  w.jobs.set(id, { ...job, status: { state: "queued" } });
  w.advance(1);
  await a.tick();
  assert.equal(a.operations.at(-1)!.state, "done");
});
