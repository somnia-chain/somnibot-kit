/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Spot market discovery, from the markets SDK. The indexer lists every spot
// pool on the network; nothing here is hard-coded, so a new listing or a pool
// that moved shows up on the next run.

import type { SomniaMarkets } from "@somnia-chain/markets-sdk";
import { getAddress } from "viem";
import type { MarketMeta } from "./config/tokens.js";

type SpotRow = Awaited<ReturnType<SomniaMarkets["client"]["listSpotMarkets"]>>[number];

function toMeta(row: SpotRow): MarketMeta {
  return {
    symbol: `${row.baseSymbol}:${row.quoteSymbol}`,
    pool: getAddress(row.poolAddress),
    stopRegistry: getAddress(row.stopRegistry ?? "0x0000000000000000000000000000000000000000"),
    baseToken: getAddress(row.baseToken),
    quoteToken: getAddress(row.quoteToken),
    baseDecimals: Number(row.baseDecimals),
    quoteDecimals: Number(row.quoteDecimals),
    baseIsNative: Boolean(row.baseIsNative),
  };
}

/** Every spot market on the network, sorted by symbol. */
export async function spotMarkets(markets: SomniaMarkets): Promise<MarketMeta[]> {
  const rows = await markets.client.listSpotMarkets();
  return rows.map(toMeta).sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/**
 * One spot market by its `BASE:QUOTE` symbol, case-insensitive, or an error
 * that lists the symbols the network has.
 */
export async function requireSpotMarket(markets: SomniaMarkets, symbol: string): Promise<MarketMeta> {
  const all = await spotMarkets(markets);
  const want = symbol.trim().toLowerCase();
  const found = all.find((m) => m.symbol.toLowerCase() === want);
  if (!found) {
    throw new Error(
      `Unknown spot market "${symbol}". This network lists: ${all.map((m) => m.symbol).join(", ") || "none"}.`,
    );
  }
  return found;
}
