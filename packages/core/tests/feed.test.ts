/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { describe, expect, it, vi } from "vitest";
import type { ChainContext } from "../src/client.js";
import { NETWORKS } from "../src/config/networks.js";
import { BookFeed } from "../src/feed.js";

// Endpoints pinned to the SDK's own, so RPC_URL or WS_RPC_URL in the test
// environment cannot send the feed's endpoint check down another path.
const net = {
  ...NETWORKS.mainnet,
  rpcUrl: NETWORKS.mainnet.sdkChain.rpcUrls.default.http[0]!,
  wsRpcUrl: NETWORKS.mainnet.sdkChain.rpcUrls.default.webSocket![0]!,
};

function fakeCtx() {
  const watched: string[] = [];
  const markets = {
    // The exact-pair lookup requireSpotMarket makes for a bare symbol.
    client: {
      listSpotMarkets: vi.fn(async () => [
        {
          id: "0x1111111111111111111111111111111111111111",
          marketType: "SPOT",
          baseSymbol: "NEW",
          quoteSymbol: "USDso",
          poolAddress: "0x1111111111111111111111111111111111111111",
          stopRegistry: null,
          baseToken: "0x3333333333333333333333333333333333333333",
          quoteToken: "0x4444444444444444444444444444444444444444",
          baseDecimals: 18,
          quoteDecimals: 18,
          baseIsNative: false,
        },
      ]),
    },
    loadMarkets: vi.fn(async () => undefined),
    // Never resolves: the feed stays on its first watch until closed.
    watchOrderBook: vi.fn((ref: { id: string }) => {
      watched.push(ref.id.toLowerCase());
      return new Promise(() => undefined);
    }),
    unwatchMarket: vi.fn(async () => undefined),
  };
  return { ctx: { net, markets } as unknown as ChainContext, markets, watched };
}

describe("BookFeed subscriptions", () => {
  it("watches two pools listed under one symbol, and a repeated pool once", async () => {
    const { ctx, markets, watched } = fakeCtx();
    const feed = new BookFeed(ctx, () => undefined);
    const a = { symbol: "NEW:USDso", address: "0x1111111111111111111111111111111111111111" as const };
    const b = { symbol: "NEW:USDso", address: "0x2222222222222222222222222222222222222222" as const };
    feed.subscribeOrderbook([a, b, a]);
    feed.connect();
    await vi.waitFor(() => expect(markets.watchOrderBook).toHaveBeenCalledTimes(2));
    expect(watched.sort()).toEqual([a.address, b.address]);
    feed.close();
    expect(markets.unwatchMarket).toHaveBeenCalledTimes(2);
  });

  it("does not watch a bare symbol that resolves to a pool the kit does not know", async () => {
    const { ctx, markets } = fakeCtx();
    const errors: string[] = [];
    const feed = new BookFeed(ctx, () => undefined, undefined, (err) => errors.push(err.message));
    feed.subscribeOrderbook(["NEW:USDso"]);
    feed.connect();
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    expect(errors[0]).toMatch(/not a known pool for NEW:USDso/);
    expect(markets.watchOrderBook).not.toHaveBeenCalled();
    feed.close();
  });

  it("watches a pool once when it is given both as a symbol and as a Pool", async () => {
    process.env.EXTRA_SPOT_POOLS = "NEW:USDso=0x1111111111111111111111111111111111111111";
    const { ctx, markets } = fakeCtx();
    const feed = new BookFeed(ctx, () => undefined);
    const pool = { symbol: "NEW:USDso", address: "0x1111111111111111111111111111111111111111" as const };
    feed.subscribeOrderbook(["NEW:USDso", pool]);
    feed.connect();
    await vi.waitFor(() => expect(markets.client.listSpotMarkets).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(markets.watchOrderBook).toHaveBeenCalledTimes(1);
    feed.close();
    delete process.env.EXTRA_SPOT_POOLS;
  });
});
