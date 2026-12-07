/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import type { SomniaMarkets } from "@somnia-chain/markets-sdk";
import { describe, expect, it } from "vitest";
import { requireSpotMarket, spotMarkets } from "../src/markets.js";

// Two rows in the shape listSpotMarkets returns, addresses lowercased the way
// the indexer hands them back.
const rows = [
  {
    baseSymbol: "WETH",
    quoteSymbol: "USDso",
    poolAddress: "0xc517171260d7968ae9e8fec54f71372a7bfb65c6",
    stopRegistry: null,
    baseToken: "0x1111111111111111111111111111111111111111",
    quoteToken: "0x2222222222222222222222222222222222222222",
    baseDecimals: "18",
    quoteDecimals: "18",
    baseIsNative: false,
  },
  {
    baseSymbol: "SOMI",
    quoteSymbol: "USDso",
    poolAddress: "0xe2bee2309eec9c67754c306b5e070a158c99773a",
    stopRegistry: "0x3333333333333333333333333333333333333333",
    baseToken: "0x28f34defd2b4cb48d9ee6d89f2be4bc601694c00",
    quoteToken: "0x2222222222222222222222222222222222222222",
    baseDecimals: 18,
    quoteDecimals: 18,
    baseIsNative: true,
  },
];

// Answers like the indexer: an exact base/quote filter, then the limit.
const calls: Array<Record<string, unknown>> = [];
const fake = {
  client: {
    listSpotMarkets: async (opts: { baseSymbol?: string; quoteSymbol?: string; limit?: number } = {}) => {
      calls.push(opts);
      const hits = rows.filter(
        (r) =>
          (opts.baseSymbol === undefined || r.baseSymbol === opts.baseSymbol) &&
          (opts.quoteSymbol === undefined || r.quoteSymbol === opts.quoteSymbol),
      );
      return hits.slice(0, opts.limit ?? 50);
    },
  },
} as unknown as SomniaMarkets;

describe("spotMarkets", () => {
  it("maps rows to BASE:QUOTE metadata with checksummed addresses, sorted", async () => {
    const all = await spotMarkets(fake);
    expect(all.map((m) => m.symbol)).toEqual(["SOMI:USDso", "WETH:USDso"]);
    const somi = all[0]!;
    expect(somi.pool).toBe("0xE2bEE2309Eec9C67754c306b5e070a158c99773A");
    expect(somi.baseToken).toBe("0x28f34DeFd2b4CB48d9eE6d89f2Be4Bc601694c00");
    expect(somi.baseIsNative).toBe(true);
    expect(all[1]!.baseDecimals).toBe(18);
    expect(all[1]!.stopRegistry).toBe("0x0000000000000000000000000000000000000000");
  });
});

describe("requireSpotMarket", () => {
  it("asks the indexer for the exact pair rather than scanning a page", async () => {
    calls.length = 0;
    const m = await requireSpotMarket(fake, "WETH:USDso");
    expect(m.symbol).toBe("WETH:USDso");
    expect(calls).toEqual([{ baseSymbol: "WETH", quoteSymbol: "USDso", limit: 2 }]);
  });

  it("finds a market by symbol, ignoring case", async () => {
    const m = await requireSpotMarket(fake, "somi:usdso");
    expect(m.symbol).toBe("SOMI:USDso");
  });

  it("lists past the SDK's default page", async () => {
    calls.length = 0;
    await spotMarkets(fake);
    expect(calls[0]).toEqual({ limit: 1000 });
  });

  it("names the network's markets when the symbol is not one of them", async () => {
    await expect(requireSpotMarket(fake, "STT:USDso")).rejects.toThrow(
      'Unknown spot market "STT:USDso". This network lists: SOMI:USDso, WETH:USDso.',
    );
  });
});
