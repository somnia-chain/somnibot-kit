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

function fakeCtx() {
  const watched: string[] = [];
  const markets = {
    loadMarkets: vi.fn(async () => undefined),
    // Never resolves: the feed stays on its first watch until closed.
    watchOrderBook: vi.fn((ref: { id: string }) => {
      watched.push(ref.id.toLowerCase());
      return new Promise(() => undefined);
    }),
    unwatchMarket: vi.fn(async () => undefined),
  };
  return { ctx: { net: NETWORKS.mainnet, markets } as unknown as ChainContext, markets, watched };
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
});
