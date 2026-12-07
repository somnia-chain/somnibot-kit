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

/** A spot market row as the markets SDK returns it. */
export type SpotRow = Awaited<ReturnType<SomniaMarkets["client"]["listSpotMarkets"]>>[number];

/**
 * Every spot market row on the network, from the SDK's registry sweep, plus
 * how many rows the indexer served that the SDK could not parse. The sweep
 * pages on a (createdAt, id) cursor until it is exhausted, so the list is
 * complete however many markets there are; `dropped > 0` says some rows (of
 * any market type) are missing from it.
 */
export async function sweepSpotMarkets(
  markets: SomniaMarkets,
  signal?: AbortSignal,
): Promise<{ rows: SpotRow[]; dropped: number }> {
  signal?.throwIfAborted();
  const { markets: all, dropped } = await markets.client.listRegistryMarketsChecked();
  signal?.throwIfAborted();
  const rows = all.filter((m) => m.marketType === "SPOT") as SpotRow[];
  return { rows, dropped };
}

/** Every spot market row on the network; warns when the indexer served rows the SDK could not parse. */
export async function listAllSpotRows(markets: SomniaMarkets, signal?: AbortSignal): Promise<SpotRow[]> {
  const { rows, dropped } = await sweepSpotMarkets(markets, signal);
  if (dropped > 0) {
    console.warn(`[markets] the indexer served ${dropped} market row(s) the SDK could not parse; the list may be incomplete`);
  }
  return rows;
}

/** Every spot market on the network, sorted by symbol. */
export async function spotMarkets(markets: SomniaMarkets): Promise<MarketMeta[]> {
  const rows = await listAllSpotRows(markets);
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
    if (exact.length === 1) {
      const meta = toMeta(exact[0]!);
      // The pair filter runs in the indexer; accept only the pair asked for.
      if (meta.symbol !== `${baseSymbol}:${quoteSymbol}`) {
        throw new Error(`Asked the indexer for ${baseSymbol}:${quoteSymbol} and got ${meta.symbol}; refusing it.`);
      }
      return meta;
    }
  }
  const { rows, dropped } = await sweepSpotMarkets(markets);
  const all = rows.map(toMeta).sort((a, b) => a.symbol.localeCompare(b.symbol));
  const want = symbol.trim().toLowerCase();
  const found = all.filter((m) => m.symbol.toLowerCase() === want);
  if (found.length > 1) {
    throw new Error(`Spot market "${symbol}" names ${found.length} pools on this network; refusing to pick one.`);
  }
  if (found.length === 0) {
    const unread = dropped > 0 ? ` The indexer also served ${dropped} row(s) the SDK could not parse; it may be one of them.` : "";
    throw new Error(
      `Unknown spot market "${symbol}". This network lists: ${all.map((m) => m.symbol).join(", ") || "none"}.${unread}`,
    );
  }
  return found[0]!;
}
