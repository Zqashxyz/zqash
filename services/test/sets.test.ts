// Proof sets: params in pool.json decides which set the account proves with and which one the relayer accepts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { Tree, ZERO, commitment, nullifier, partialOf, publicValues, type Digest, type Statement } from "../../packages/account/src/index.ts";
import { MAINNET_PARAMS, poolConfig, wasmProver, type PoolFile } from "../client/index.ts";
import { checkStatement, type Rules } from "../src/check.ts";
import { loadWasm } from "../src/wasm.ts";

const file = JSON.parse(readFileSync(new URL("../deploy/pool.devnet.json", import.meta.url), "utf8")) as PoolFile, devnet: PoolFile = { ...file, params: 2 };
const mainnet: PoolFile = { ...devnet, cluster: "mainnet", genesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", params: 3 };
const wasm = await loadWasm(), relayer = Keypair.generate().publicKey, FEE = 1000n;
const secret = (): Digest => Array.from(crypto.getRandomValues(new Uint32Array(8)), (x) => x % 2130706433);

/** A ready request: one note, exit to an address, a proof of set `params`. */
async function job(file: PoolFile, params: number) {
  const pool = poolConfig(file), tree = new Tree(), dummy = { sk: secret(), rho: secret() }, note = { sk: secret(), rho: secret(), amount: 5_000_000n };
  tree.append(commitment(partialOf(note.sk, note.rho), 1, note.amount));
  tree.append(ZERO);
  const amount = 3_000_000n, outputs = [{ partial: secret(), amount: note.amount - amount - FEE }, { partial: secret(), amount: 0n }];
  const statement = {
    program: pool.programId.toBytes(), pool: pool.pool.toBytes(), cluster: pool.cluster, params, action: 1, asset: 1, amount, fee: FEE,
    recipient: Keypair.generate().publicKey.toBytes(), relayer: relayer.toBytes(), rootSeq: 1n, root: tree.root,
    nf1: nullifier(note.sk, 0), nf2: nullifier(dummy.sk, 0), cm1: commitment(outputs[0]!.partial, 1, outputs[0]!.amount), cm2: commitment(outputs[1]!.partial, 1, 0n), ct1: new Uint8Array(72), ct2: new Uint8Array(72),
  } as Statement;
  const inputs = [{ ...note, index: 0, path: tree.path(0) }, { ...dummy, amount: 0n, index: 0, path: Array(24).fill(ZERO) as Digest[] }];
  const proof = await wasmProver(wasm, params).prove({ asset: 1, inputs, outputs } as never, statement);
  return { statement, proof, notBefore: 0 };
}
const rules = (file: PoolFile): Rules => ({ pool: poolConfig(file), relayer, params: file.params, fees: { 1: FEE }, maxDelay: 0, verify: wasm.verify });

test("devnet stays on set 2 by default", { skip: file.cluster !== "devnet" }, () => assert.equal(file.params, 2));

test("the relayer takes only the set from pool.json, on mainnet it is set 3", async () => {
  for (const file of [devnet, mainnet])
    for (const params of [1, 2, 3]) {
      const j = await job(file, params), check = () => checkStatement(rules(file), j as never, 0, 0);
      assert.equal(wasm.verify({ params, publics: publicValues(j.statement), proof: j.proof }), 0, "the proof itself is valid");
      if (params === file.params) check();
      else assert.throws(check, /parameter set/, `${file.cluster}, set ${params}`);
    }
});

test("pool.json for mainnet with set 1 or 2 does not load", () => {
  assert.equal(MAINNET_PARAMS, 3);
  assert.equal(base58.encode(poolConfig(mainnet).cluster), mainnet.genesis);
  for (const params of [1, 2, 0, 4]) assert.throws(() => poolConfig({ ...mainnet, params }), /set 3/);
  // We recognize the network by genesis too: a typo in cluster does not remove the protection.
  assert.throws(() => poolConfig({ ...mainnet, cluster: "localnet", params: 2 }), /set 3/);
});
