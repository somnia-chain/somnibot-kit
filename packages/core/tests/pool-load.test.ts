/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { describe, expect, it } from "vitest";
import type { ChainContext } from "../src/client.js";
import { verifyEndpoints } from "../src/client.js";
import { NETWORKS, type NetworkConfig } from "../src/config/networks.js";
import type { MarketMeta } from "../src/config/tokens.js";
import { Pool } from "../src/pool.js";

const WETH = "0xd2F22d1D7e3689c79FD8892EDaeb2BC1b5AaCDd8" as const;
const USDSO = "0xcEa80aEb6ed4Ed526d71f34EfED047904C0e387a" as const;
const POOL = "0xC517171260D7968ae9e8fEc54F71372A7bFb65c6" as const; // a known mainnet pool

const meta: MarketMeta = {
  symbol: "WETH:USDso",
  pool: POOL,
  stopRegistry: "0x0000000000000000000000000000000000000000",
  baseToken: WETH,
  quoteToken: USDSO,
  baseDecimals: 18,
  quoteDecimals: 18,
  baseIsNative: false,
};

const atDefaults = (net: NetworkConfig): NetworkConfig => ({
  ...net,
  rpcUrl: net.sdkChain.rpcUrls.default.http[0]!,
  wsRpcUrl: net.sdkChain.rpcUrls.default.webSocket![0]!,
});

/** A context whose chain reads answer from `chain`, on the default endpoints unless `net` says otherwise. */
function fakeCtx(
  chain: { tokens?: [string, string]; decimals?: Record<string, number>; symbols?: Record<string, string>; registered?: boolean },
  net = atDefaults(NETWORKS.mainnet),
) {
  const readContract = async ({ address, functionName }: { address: string; functionName: string }) => {
    if (functionName === "isRegistered") return chain.registered ?? true;
    if (functionName === "symbol") return chain.symbols?.[address] ?? ({ [WETH]: "WETH", [USDSO]: "USDso" } as Record<string, string>)[address];
    if (functionName === "getPoolParams") {
      const [b, q] = chain.tokens ?? [WETH, USDSO];
      return [b, q, 0n, 0n, 10n ** 16n, 10n ** 15n, 10n ** 14n];
    }
    if (functionName === "decimals") return chain.decimals?.[address] ?? 18;
    throw new Error(`unexpected read ${functionName}`);
  };
  return { net, publicClient: { readContract }, markets: { client: {} } } as unknown as ChainContext;
}

describe("Pool.fromMarket", () => {
  it("loads a known pool whose tokens and decimals match the chain", async () => {
    const pool = await Pool.fromMarket(fakeCtx({}), meta);
    expect(pool.address).toBe(POOL);
    expect(pool.lot).toBe(0.0001);
  });

  it("refuses a pool that trades other tokens than the listing says", async () => {
    await expect(
      Pool.fromMarket(fakeCtx({ tokens: ["0x1111111111111111111111111111111111111111", USDSO] }), meta),
    ).rejects.toThrow(/not the listed/);
  });

  it("refuses a pool the network's SpotPoolRegistry does not list", async () => {
    await expect(Pool.fromMarket(fakeCtx({ registered: false }), meta)).rejects.toThrow(/not in the mainnet SpotPoolRegistry/);
  });

  it("refuses a listing whose token contracts spell another pair", async () => {
    await expect(Pool.fromMarket(fakeCtx({ symbols: { [WETH]: "WBTC" } }), meta)).rejects.toThrow(
      /its token contracts are WBTC:USDso/,
    );
  });

  it("refuses indexer decimals that the token contract contradicts", async () => {
    await expect(Pool.fromMarket(fakeCtx({ decimals: { [WETH]: 8 } }), meta)).rejects.toThrow(
      /the token contracts say 8\/18/,
    );
  });
});

describe("verifyEndpoints", () => {
  const custom = { ...NETWORKS.mainnet, rpcUrl: "http://127.0.0.1:8545", wsRpcUrl: "ws://127.0.0.1:8546" };
  function ctxWith(httpHash: string, wsHash: string, wsChain = 50321) {
    const client = (id: number, hash: string) => ({
      getChainId: async () => id,
      getBlockNumber: async () => 100n,
      getBlock: async () => ({ hash }),
    });
    return {
      net: custom,
      publicClient: client(50321, httpHash),
      markets: { client: { getViemClient: () => client(wsChain, wsHash) } },
    } as unknown as ChainContext;
  }

  it("passes when both endpoints serve the same chain state", async () => {
    await expect(verifyEndpoints(ctxWith("0xaa", "0xaa"))).resolves.toBeUndefined();
  });

  it("refuses endpoints that disagree on a block", async () => {
    await expect(verifyEndpoints(ctxWith("0xaa", "0xbb"))).rejects.toThrow(/disagree on block 95/);
  });

  it("refuses an endpoint on another chain", async () => {
    await expect(verifyEndpoints(ctxWith("0xaa", "0xaa", 5031))).rejects.toThrow(/chain 5031/);
  });

  it("does nothing on the default endpoints", async () => {
    const ctx = { net: atDefaults(NETWORKS.testnet), publicClient: {}, markets: { client: {} } } as unknown as ChainContext;
    await expect(verifyEndpoints(ctx)).resolves.toBeUndefined();
  });
});
