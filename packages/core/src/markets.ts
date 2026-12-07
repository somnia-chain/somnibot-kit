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

/**
 * The most rows one market-list read asks for. The SDK's own default is 50,
 * which a growing venue outgrows; a list that comes back this full is reported
 * rather than silently cut short.
 */
export const SPOT_MARKET_LIMIT = 1000;

/** Every spot market on the network, sorted by symbol. */
export async function spotMarkets(markets: SomniaMarkets): Promise<MarketMeta[]> {
  const rows = await markets.client.listSpotMarkets({ limit: SPOT_MARKET_LIMIT });
  if (rows.length >= SPOT_MARKET_LIMIT) {
    console.warn(`[markets] the spot market list hit ${SPOT_MARKET_LIMIT} rows; later listings may be missing`);
  }
  return rows.map(toMeta).sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/**
 * One spot market by its `BASE:QUOTE` symbol, or an error that lists the
 * symbols the network has. The exact pair is asked for by name first, so it is
 * found however many markets the network lists; a case-insensitive match over
 * the whole list is the fallback.
 */
export async function requireSpotMarket(markets: SomniaMarkets, symbol: string): Promise<MarketMeta> {
  const [baseSymbol, quoteSymbol, ...rest] = symbol.trim().split(":");
  if (baseSymbol && quoteSymbol && rest.length === 0) {
    const exact = await markets.client.listSpotMarkets({ baseSymbol, quoteSymbol, limit: 2 });
    if (exact.length > 1) {
      throw new Error(`Spot market "${symbol}" names ${exact.length} pools on this network; refusing to pick one.`);
    }
    if (exact.length === 1) return toMeta(exact[0]!);
  }
  const all = await spotMarkets(markets);
  const want = symbol.trim().toLowerCase();
  const found = all.filter((m) => m.symbol.toLowerCase() === want);
  if (found.length > 1) {
    throw new Error(`Spot market "${symbol}" names ${found.length} pools on this network; refusing to pick one.`);
  }
  if (found.length === 0) {
    throw new Error(
      `Unknown spot market "${symbol}". This network lists: ${all.map((m) => m.symbol).join(", ") || "none"}.`,
    );
  }
  return found[0]!;
}
