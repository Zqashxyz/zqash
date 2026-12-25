import { PublicKey } from "@solana/web3.js";
import { base58 } from "@scure/base";
import type { PoolConfig } from "../../packages/account/src/index.ts";

/** Public network settings: pool.json. The same for the site and the services. */
export interface PoolFile {
  cluster: "localnet" | "devnet" | "mainnet";
  genesis: string;
  program: string;
  pool: string;
  tree: string;
  mints: string[];
  /** deposit fee, hundredths of a percent */
  depositFeeBps: number;
  /** number of the proof parameter set, one for everyone */
  params: number;
  /** only where there is no Jupiter: lamports per smallest unit of asset 2 */
  testRate?: number;
}
/** 110+ bits. The mainnet program (scripts/build-program.sh mainnet) accepts no other sets. */
export const MAINNET_PARAMS = 3;
export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

export function poolConfig(p: PoolFile): PoolConfig {
  if ((p.cluster === "mainnet" || p.genesis === MAINNET_GENESIS) && p.params !== MAINNET_PARAMS) throw new Error(`pool.json: on mainnet only set ${MAINNET_PARAMS} is allowed, got ${p.params}`);
  return {
    programId: new PublicKey(p.program),
    pool: new PublicKey(p.pool),
    tree: new PublicKey(p.tree),
    cluster: base58.decode(p.genesis),
    mints: p.mints.map((m) => new PublicKey(m)),
  };
}
