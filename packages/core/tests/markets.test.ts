/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import type { SomniaMarkets } from "@somnia-chain/markets-sdk";
import { describe, expect, it, vi } from "vitest";
import { listAllSpotRows, requireSpotMarket, spotMarkets } from "../src/markets.js";

type Row = {
  id: string;
  marketType: string;
  baseSymbol: string;
  quoteSymbol: string;
  poolAddress: string;
  stopRegistry: string | null;
  baseToken: string;
  quoteToken: string;
  baseDecimals: number | string;
  quoteDecimals: number | string;
  baseIsNative: boolean;
};

// Rows in the shape the indexer returns, addresses lowercased the way it hands
// them back.
const weth: Row = {
  id: "0xc517171260d7968ae9e8fec54f71372a7bfb65c6",
  marketType: "SPOT",
  baseSymbol: "WETH",
  quoteSymbol: "USDso",
  poolAddress: "0xc517171260d7968ae9e8fec54f71372a7bfb65c6",
  stopRegistry: null,
  baseToken: "0x1111111111111111111111111111111111111111",
  quoteToken: "0x2222222222222222222222222222222222222222",
  baseDecimals: "18",
  quoteDecimals: "18",
  baseIsNative: false,
};
const somi: Row = {
  id: "0xe2bee2309eec9c67754c306b5e070a158c99773a",
  marketType: "SPOT",
  baseSymbol: "SOMI",
  quoteSymbol: "USDso",
  poolAddress: "0xe2bee2309eec9c67754c306b5e070a158c99773a",
  stopRegistry: "0x3333333333333333333333333333333333333333",
  baseToken: "0x28f34defd2b4cb48d9ee6d89f2be4bc601694c00",
  quoteToken: "0x2222222222222222222222222222222222222222",
  baseDecimals: 18,
  quoteDecimals: 18,
  baseIsNative: true,
};

/** A fake SDK client that answers like the indexer: filters and limit, or the whole registry sweep. */
function fakeMarkets(rows: Row[], dropped = 0) {
  const calls: Array<{ fn: string; opts: Record<string, unknown> }> = [];
  const markets = {
    client: {
      listSpotMarkets: async (opts: { baseSymbol?: string; quoteSymbol?: string; limit?: number } = {}) => {
        calls.push({ fn: "listSpotMarkets", opts });
        const hits = rows.filter(
          (r) =>
            (opts.baseSymbol === undefined || r.baseSymbol === opts.baseSymbol) &&
            (opts.quoteSymbol === undefined || r.quoteSymbol === opts.quoteSymbol),
        );
        return hits.slice(0, opts.limit ?? 50);
      },
      listRegistryMarketsChecked: async () => {
        calls.push({ fn: "listRegistryMarketsChecked", opts: {} });
        return { markets: rows, dropped };
      },
    },
  } as unknown as SomniaMarkets;
  return { markets, calls };
}

/** n filler spot markets, TKN0:USDso .. TKN{n-1}:USDso, with distinct pools. */
function filler(n: number): Row[] {
  return Array.from({ length: n }, (_, i) => {
    const pool = `0x${(i + 1).toString(16).padStart(40, "0")}`;
    return { ...weth, id: pool, poolAddress: pool, baseSymbol: `TKN${i}` };
  });
}

describe("spotMarkets", () => {
  it("maps rows to BASE:QUOTE metadata with checksummed addresses, sorted", async () => {
    const all = await spotMarkets(fakeMarkets([weth, somi]).markets);
    expect(all.map((m) => m.symbol)).toEqual(["SOMI:USDso", "WETH:USDso"]);
    const s = all[0]!;
    expect(s.pool).toBe("0xE2bEE2309Eec9C67754c306b5e070a158c99773A");
    expect(s.baseToken).toBe("0x28f34DeFd2b4CB48d9eE6d89f2Be4Bc601694c00");
    expect(s.baseIsNative).toBe(true);
    expect(all[1]!.baseDecimals).toBe(18);
    expect(all[1]!.stopRegistry).toBe("0x0000000000000000000000000000000000000000");
  });

  it("returns every spot row of the registry sweep, past 1,000 markets, and no other market type", async () => {
    const rows = [...filler(1203), somi, { ...weth, id: "0xperp", marketType: "PERP" }];
    const { markets, calls } = fakeMarkets(rows);
    const all = await listAllSpotRows(markets);
    expect(all).toHaveLength(1204);
    expect(calls.map((c) => c.fn)).toEqual(["listRegistryMarketsChecked"]);
  });

  it("warns when the indexer served rows the SDK could not parse", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await listAllSpotRows(fakeMarkets([somi], 2).markets);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/2 market row\(s\) the SDK could not parse/));
    warn.mockRestore();
  });
});

describe("requireSpotMarket", () => {
  it("asks the indexer for the exact pair rather than scanning a page", async () => {
    const { markets, calls } = fakeMarkets([weth, somi]);
    const m = await requireSpotMarket(markets, "WETH:USDso");
    expect(m.symbol).toBe("WETH:USDso");
    expect(calls).toEqual([{ fn: "listSpotMarkets", opts: { baseSymbol: "WETH", quoteSymbol: "USDso", limit: 2 } }]);
  });

  it("refuses an exact-pair answer for a different pair", async () => {
    const liar = fakeMarkets([somi]);
    (liar.markets.client as unknown as { listSpotMarkets: () => Promise<Row[]> }).listSpotMarkets = async () => [weth];
    await expect(requireSpotMarket(liar.markets, "SOMI:USDso")).rejects.toThrow(/got WETH:USDso; refusing it/);
  });

  it("finds a market past the first 1,000 by a case-insensitive symbol", async () => {
    const { markets } = fakeMarkets([...filler(1203), somi]);
    const m = await requireSpotMarket(markets, "somi:usdso");
    expect(m.symbol).toBe("SOMI:USDso");
    const late = await requireSpotMarket(markets, "tkn1150:usdso");
    expect(late.symbol).toBe("TKN1150:USDso");
  });

  it("says a missing market may be among rows the SDK could not parse", async () => {
    await expect(requireSpotMarket(fakeMarkets([weth, somi], 1).markets, "NEW:USDso")).rejects.toThrow(
      /1 row\(s\) the SDK could not parse; it may be one of them/,
    );
  });

  it("names the network's markets when the symbol is not one of them", async () => {
    await expect(requireSpotMarket(fakeMarkets([weth, somi]).markets, "STT:USDso")).rejects.toThrow(
      'Unknown spot market "STT:USDso". This network lists: SOMI:USDso, WETH:USDso.',
    );
  });

  it("refuses a symbol that names two pools", async () => {
    const twin = { ...weth, id: "0xtwin", poolAddress: "0x4444444444444444444444444444444444444444" };
    await expect(requireSpotMarket(fakeMarkets([weth, twin]).markets, "WETH:USDso")).rejects.toThrow(/names 2 pools/);
  });
});
