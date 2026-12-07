/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Market data for the backtester, from the markets SDK: candles, the market
// list and a last-trade check, read from the network's indexer. The SDK hands
// back raw on-chain units (prices in quote units per whole base, unix-second
// buckets); this module turns them into the human-unit strings and millisecond
// timestamps the rest of the backtester works in.

import { closeMarkets, createReadOnlyMarkets, listAllSpotRows, NETWORKS, type NetworkName } from "@somnibot-kit/core";
import { formatUnits } from "viem";
import { INTERVAL_MS, type Candle, type CandleInterval } from "./types.js";

const PAGE_LIMIT = 1000;

export interface FetchCandlesOptions {
  network?: NetworkName;
  signal?: AbortSignal;
}

type Markets = ReturnType<typeof createReadOnlyMarkets>;
type SpotRow = Awaited<ReturnType<Markets["client"]["listSpotMarkets"]>>[number];

/** One read-only SDK per network, kept until closeBacktestMarkets(). */
const sdkByNetwork = new Map<NetworkName, Markets>();

function sdkFor(network: NetworkName): Markets {
  let sdk = sdkByNetwork.get(network);
  if (!sdk) {
    sdk = createReadOnlyMarkets(NETWORKS[network]);
    sdkByNetwork.set(network, sdk);
  }
  return sdk;
}

function symbolOf(row: SpotRow): string {
  return `${row.baseSymbol}:${row.quoteSymbol}`;
}

/**
 * Release the SDKs the fetch helpers opened. A live calibration opens the
 * chain socket, which otherwise keeps the process running after the backtest.
 */
export async function closeBacktestMarkets(timeoutMs = 3_000): Promise<void> {
  const open = [...sdkByNetwork.values()];
  sdkByNetwork.clear();
  await Promise.all(open.map((m) => closeMarkets(m, timeoutMs)));
}

/** Every spot market row on the network, all pages. */
async function spotRows(network: NetworkName, signal?: AbortSignal): Promise<SpotRow[]> {
  return listAllSpotRows(sdkFor(network), signal);
}

async function rowFor(symbol: string, network: NetworkName, signal?: AbortSignal): Promise<SpotRow> {
  signal?.throwIfAborted();
  // The exact pair first, so a market is found however many are listed.
  const [baseSymbol, quoteSymbol] = symbol.split(":");
  if (baseSymbol && quoteSymbol) {
    const exact = await sdkFor(network).client.listSpotMarkets({ baseSymbol, quoteSymbol, limit: 2 });
    signal?.throwIfAborted();
    if (exact.length > 1) throw new Error(`Spot market "${symbol}" names ${exact.length} pools on ${network}.`);
    if (exact.length === 1) {
      // The pair filter runs in the indexer; accept only the pair asked for.
      if (symbolOf(exact[0]!) !== `${baseSymbol}:${quoteSymbol}`) {
        throw new Error(`Asked the indexer for ${baseSymbol}:${quoteSymbol} on ${network} and got ${symbolOf(exact[0]!)}.`);
      }
      return exact[0]!;
    }
  }
  const rows = await spotRows(network, signal);
  throw new Error(`Unknown spot market "${symbol}" on ${network}. It lists: ${rows.map(symbolOf).join(", ")}.`);
}

/** A raw on-chain amount as a human-unit decimal string. */
function human(raw: string | bigint | number, decimals: number): string {
  return formatUnits(BigInt(raw), decimals);
}

/**
 * Fetch up to `limit` candles ending before `endTime` (ms, exclusive), oldest
 * first. Without `endTime`, the most recent buckets.
 */
export async function fetchCandles(
  symbol: string,
  interval: CandleInterval,
  limit = PAGE_LIMIT,
  opts: FetchCandlesOptions & { endTime?: number } = {},
): Promise<Candle[]> {
  const network = opts.network ?? "mainnet";
  const row = await rowFor(symbol, network, opts.signal);
  const capped = Math.min(Math.max(1, limit), PAGE_LIMIT);
  // The SDK's `to` is inclusive and in seconds; a bucket that opens at
  // `endTime` must not come back.
  const to = opts.endTime !== undefined ? Math.ceil(opts.endTime / 1000) - 1 : undefined;
  const rows = await sdkFor(network).client.getCandles(row.poolAddress, INTERVAL_MS[interval] / 1000, {
    limit: capped,
    to,
  });
  // The SDK read takes no signal; an abort is honoured before and after it.
  opts.signal?.throwIfAborted();
  const quoteDp = Number(row.quoteDecimals);
  const baseDp = Number(row.baseDecimals);
  return rows
    .map((c) => ({
      timestamp: Number(c.bucketStart) * 1000,
      open: human(c.openPrice, quoteDp),
      high: human(c.high, quoteDp),
      low: human(c.low, quoteDp),
      close: human(c.closePrice, quoteDp),
      volume: human(c.baseVolume, baseDp),
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Every candle in [sinceMs, untilMs), paging back from `untilMs` until the
 * window is covered or the market's history runs out.
 */
export async function fetchCandlesRange(
  symbol: string,
  interval: CandleInterval,
  sinceMs: number,
  untilMs: number,
  opts: FetchCandlesOptions = {},
): Promise<Candle[]> {
  if (!(sinceMs < untilMs)) {
    throw new Error(`sinceMs (${sinceMs}) must be < untilMs (${untilMs})`);
  }
  const collected: Candle[] = [];
  let endTime: number | undefined = untilMs;
  for (let page = 0; page < 200; page++) {
    opts.signal?.throwIfAborted();
    const batch = await fetchCandles(symbol, interval, PAGE_LIMIT, { ...opts, endTime });
    if (batch.length === 0) break;
    collected.push(...batch);
    const oldest = Math.min(...batch.map((c) => c.timestamp));
    if (oldest <= sinceMs) break;
    if (batch.length < PAGE_LIMIT) break;
    endTime = oldest;
  }
  // Deduplicate by timestamp (overlapping pages shouldn't happen, but be safe)
  const byTs = new Map<number, Candle>();
  for (const c of collected) {
    if (c.timestamp >= sinceMs && c.timestamp < untilMs) byTs.set(c.timestamp, c);
  }
  return [...byTs.values()].sort((a, b) => a.timestamp - b.timestamp);
}

/** The network's spot markets with human-unit tick, lot and minimum. */
export async function fetchMarkets(opts: FetchCandlesOptions = {}): Promise<
  Array<{
    symbol: string;
    tickSize: string;
    lotSize: string;
    minQuantity: string;
    baseDecimals: number;
    quoteDecimals: number;
  }>
> {
  const rows = await spotRows(opts.network ?? "mainnet", opts.signal);
  return rows.map((r) => {
    const baseDecimals = Number(r.baseDecimals);
    const quoteDecimals = Number(r.quoteDecimals);
    return {
      symbol: symbolOf(r),
      tickSize: human(r.tickSize, quoteDecimals),
      lotSize: human(r.lotSize, baseDecimals),
      minQuantity: human(r.minQuantity, baseDecimals),
      baseDecimals,
      quoteDecimals,
    };
  });
}

/**
 * When each market last traded (epoch ms, null if never) and its lifetime base
 * volume, human units.
 */
export async function fetchTickers(
  symbols: string[] | undefined,
  opts: FetchCandlesOptions = {},
): Promise<Array<{ symbol: string; lastTradeAt: number | null; volume: string }>> {
  const rows = await spotRows(opts.network ?? "mainnet", opts.signal);
  return rows
    .filter((r) => !symbols || symbols.includes(symbolOf(r)))
    .map((r) => ({
      symbol: symbolOf(r),
      lastTradeAt: r.lastTradeAt ? Number(r.lastTradeAt) * 1000 : null,
      volume: human(r.cumulativeBaseVolume ?? 0, Number(r.baseDecimals)),
    }));
}

/** The pool address and decimals of a spot market, for live reads. */
export async function marketRef(
  symbol: string,
  network: NetworkName = "mainnet",
): Promise<{ markets: Markets; pool: `0x${string}`; baseDecimals: number; quoteDecimals: number }> {
  const row = await rowFor(symbol, network);
  return {
    markets: sdkFor(network),
    pool: row.poolAddress as `0x${string}`,
    baseDecimals: Number(row.baseDecimals),
    quoteDecimals: Number(row.quoteDecimals),
  };
}
