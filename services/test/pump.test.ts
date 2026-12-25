// The price from the pump.fun curve while the market does not know the coin: pairs to SOL and to ZEC, everything else has no price.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { unhex } from "../../packages/account/src/index.ts";
import type { RpcChain } from "../client/index.ts";
import { DEFAULTS } from "../admin/settings.ts";
import { curveAddress, curveUsd, quoteByMint, readCurve } from "../tiers/pump.ts";
import { SOL_MINT, TokenDesk } from "../tiers/token.ts";

const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", ZEC = "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", CA = "3d7ozeiWMh5hVUFkire1Devttyrs3iMPbch55rV4pump";
/** A live curve paired with ZEC, mainnet, 2026-12-25. */
const live = unhex("17b7f83760d8ac6030d949aff4c3020015819821000000003041376363c50100774c3909000000000080c6a47e8d030000b6287b3d7b00fc0b430c84bf8fd556afee5d567b272bc32a25834d03a311800a00008769d3af5983df446c4ebf258400afda125d71c13f12c6147cfbca313c9ef2131e0000000000000000002298000000000000e1f0000000000000009e345f1800000000000000000000000000000000000000004b8cf11c00000000b6287b3d7b00fc0b430c84bf8fd556afee5d567b272bc32a25834d03a311800a");
const paired = (quote: PublicKey) => { const d = live.slice(); d.set(quote.toBytes(), 83); return d; };
const curve = (data: Uint8Array) => readCurve({ owner: PUMP, data })!;
const usd: Record<string, number> = { [SOL_MINT]: 80, [ZEC]: 800 }, rate = async (m: string) => usd[m]!;
const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a / b - 1) < 1e-9, `${a} is not ${b}`);
const tokens = 0x2c3f4af49d930 / 1e6, units = 563642645;

test("the pair decides the decimals and the rate", async () => {
  assert.equal(curve(live).quoteMint, ZEC);
  near(await curveUsd(curve(live), 6, rate), (units / 1e8 / tokens) * 800);
  for (const d of [paired(new PublicKey(SOL_MINT)), paired(PublicKey.default), live.slice(0, 83)]) near(await curveUsd(curve(d), 6, rate), (units / 1e9 / tokens) * 80);
});
test("another mint, even one that looks like ZEC, has no price and nobody asks for its rate", async () => {
  const fake = ZEC.slice(0, -1) + "T", never = async () => assert.fail("asked");
  for (const q of [new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), Keypair.generate().publicKey, new PublicKey(fake)]) {
    assert.equal(quoteByMint(q.toBase58()), null);
    assert.equal(await curveUsd(curve(paired(q)), 6, never), null);
  }
  const done = live.slice();
  done[48] = 1;
  assert.equal(await curveUsd(curve(done), 6, never), null);
  assert.equal(readCurve({ owner: SOL_MINT, data: live }), null);
});
function desk(data: Uint8Array, prices: Record<string, number>) {
  const asked: string[] = [], mint = new Uint8Array(82);
  mint[44] = 6; mint[45] = 1;
  const chain = { accounts: async (keys: string[]) => keys.map((k) => (k === CA ? { owner: TOKEN_2022_PROGRAM_ID.toBase58(), data: mint } : k === curveAddress(CA) ? { owner: PUMP, data } : null)) } as unknown as RpcChain;
  const get = (async (u: string) => { const m = u.split("ids=")[1]!; asked.push(m); return new Response(JSON.stringify(prices[m] ? { [m]: { usdPrice: prices[m] } } : {})); }) as unknown as typeof fetch;
  return { asked, price: () => new TokenDesk(chain, { mainnet: true, jupiter: { base: "http://x", fetch: get } }).price({ ...DEFAULTS, token: { ...DEFAULTS.token, ca: CA } }) };
}
test("tiers: the market is silent about the coin, the price comes from the curve; the market knows it, the market wins", async () => {
  const a = desk(live, usd);
  near(await a.price(), (units / 1e8 / tokens) * 800);
  assert.deepEqual(a.asked, [CA, ZEC]);
  near(await desk(paired(PublicKey.default), usd).price(), (units / 1e9 / tokens) * 80);
  assert.equal(await desk(live, { ...usd, [CA]: 0.5 }).price(), 0.5);
  await assert.rejects(desk(live, { [SOL_MINT]: 80 }).price(), /no market price/, "no ZEC rate: not the SOL one instead");
  await assert.rejects(desk(paired(Keypair.generate().publicKey), usd).price(), /no market price/);
});
