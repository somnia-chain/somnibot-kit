/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// The spot pools this kit knows, binding each symbol to its pool. Market
// discovery reads the indexer; Pool.fromMarket also checks every pool against
// the on-chain SpotPoolRegistry and the token contracts, and this table adds
// which pool a known symbol must be. Every entry was checked on 2026-12-07:
// registered in the network's SpotPoolRegistry, the pool's base and quote
// tokens and their symbols match the listing, and (mainnet) the same address
// under the same pair in Somnia's contract registry.
//
// A listed symbol that the indexer maps to another pool is refused, and so is
// a symbol not listed here (a newer market) unless EXTRA_SPOT_POOLS names its
// pool: operator setup and the strategies both read that list.
// TRUST_INDEXER_POOLS=yes turns either refusal into a warning.

import { getAddress } from "viem";
import type { NetworkName } from "./networks.js";

export const KNOWN_SPOT_POOLS: Readonly<Record<NetworkName, Readonly<Record<string, `0x${string}`>>>> = {
  mainnet: {
    "SOMI:USDso": "0xE2bEE2309Eec9C67754c306b5e070a158c99773A",
    "USDC.e:USDso": "0x7fF6542BAf5afD01AeAB8d5eED0F1598EBc33677",
    "USDT:USDso": "0x84E2e5D6D55Bd327BC9835441621d657C29826b4",
    "WBTC:USDso": "0xdbe4760c5BB086aE15D2Bf8cC9B0CaF3A22f7902",
    "WETH:USDso": "0xC517171260D7968ae9e8fEc54F71372A7bFb65c6",
  },
  testnet: {
    "STT:USDso": "0xbE6c45bF96E1B4e5Ec4655BdaE0F23C0410DB35d",
    "WBTC:USDso": "0xD61bb202984E4c02DD6dbF51489A7ec6144e7AA0",
    "WETH:USDso": "0xFd87D984Bcdd276C3C411C2590acB6a7fF8aB4fF",
  },
};

/**
 * Pools you add yourself, for a market newer than KNOWN_SPOT_POOLS:
 * EXTRA_SPOT_POOLS="NEW:USDso=0x...,OTHER:USDso=0x...". Operator setup and the
 * strategies both read it, so the pool you approve for setup is the pool the
 * bot trades. Each one still has to pass the on-chain checks in Pool.
 */
export function extraSpotPools(): Record<string, `0x${string}`> {
  const out: Record<string, `0x${string}`> = {};
  for (const entry of (process.env.EXTRA_SPOT_POOLS ?? "").split(",")) {
    const [symbol, address] = entry.split("=").map((s) => s.trim());
    if (!symbol || !address) continue;
    out[symbol] = getAddress(address);
  }
  return out;
}

export type PoolCheck = "known" | "unlisted";

/**
 * Check an indexer row against the known pools: "known" when the symbol maps
 * to the pool this kit lists for it, "unlisted" when the kit lists neither the
 * symbol nor the pool. A listed symbol on another pool, or a listed pool under
 * another symbol, throws (or warns, with TRUST_INDEXER_POOLS=yes).
 */
export function checkKnownPool(network: NetworkName, symbol: string, pool: string): PoolCheck {
  const known = { ...KNOWN_SPOT_POOLS[network], ...extraSpotPools() };
  const address = getAddress(pool);
  const expected = known[symbol];
  const listedAs = Object.entries(known).find(([, a]) => a === address)?.[0];
  let problem: string | undefined;
  if (expected && expected !== address) {
    problem = `the indexer maps ${symbol} to ${address}, but this kit knows ${symbol} on ${network} as ${expected}`;
  } else if (!expected && listedAs) {
    problem = `the indexer lists ${address} as ${symbol}, but this kit knows that pool as ${listedAs}`;
  }
  if (problem) {
    if (process.env.TRUST_INDEXER_POOLS?.trim().toLowerCase() === "yes") {
      console.warn(`[pools] ${problem}; trusting the indexer (TRUST_INDEXER_POOLS=yes)`);
      return "unlisted";
    }
    throw new Error(
      `Refusing to use ${symbol}: ${problem}. If the pool really moved, check it on the explorer and set ` +
        "TRUST_INDEXER_POOLS=yes, or update KNOWN_SPOT_POOLS.",
    );
  }
  return expected ? "known" : "unlisted";
}
