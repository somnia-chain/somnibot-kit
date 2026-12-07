/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { describe, expect, it, vi } from "vitest";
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
    ).rejects.toThrow(/disagrees with the chain .*tokens 0x/);
  });

  it("refuses a pool the network's SpotPoolRegistry does not list", async () => {
    await expect(Pool.fromMarket(fakeCtx({ registered: false }), meta)).rejects.toThrow(/not in the mainnet SpotPoolRegistry/);
  });

  it("refuses a listing whose token contracts spell another pair", async () => {
    await expect(Pool.fromMarket(fakeCtx({ symbols: { [WETH]: "WBTC" } }), meta)).rejects.toThrow(
      /symbol WETH:USDso vs WBTC:USDso/,
    );
  });

  it("refuses indexer decimals that the token contract contradicts", async () => {
    await expect(Pool.fromMarket(fakeCtx({ decimals: { [WETH]: 8 } }), meta)).rejects.toThrow(/decimals 18\/18 vs 8\/18/);
  });

  it("refuses an indexer row whose native-base flag the chain contradicts", async () => {
    await expect(Pool.fromMarket(fakeCtx({}), { ...meta, baseIsNative: true })).rejects.toThrow(/native base true vs false/);
  });
});

describe("Pool.cancel", () => {
  async function poolWith(estimate: () => Promise<bigint>) {
    const ctx = fakeCtx({}) as unknown as Record<string, unknown>;
    const cancelOrder = vi.fn(async () => ({ hash: "0xabc", receipt: { status: "success" } }));
    (ctx.publicClient as Record<string, unknown>).estimateContractGas = estimate;
    ctx.markets = { client: {}, trader: { cancelOrder } };
    ctx.account = { address: "0x9999999999999999999999999999999999999999" };
    const pool = await Pool.fromAddress(ctx as unknown as ChainContext, POOL);
    return { pool, cancelOrder };
  }

  it("sends a cancel with the gas estimated for it, not the SDK's fixed 10M", async () => {
    const { pool, cancelOrder } = await poolWith(async () => 3_407_163n);
    await pool.cancel(7n);
    expect(cancelOrder).toHaveBeenCalledWith({ pool: POOL, orderId: 7n, gas: 3_407_163n });
  });

  it("cancels over RPC_URL directly when only RPC_URL is overridden, without the SDK", async () => {
    const half = { ...atDefaults(NETWORKS.mainnet), rpcUrl: "http://127.0.0.1:8545" };
    const ctx = fakeCtx({}, half) as unknown as Record<string, unknown>;
    const pc = ctx.publicClient as Record<string, unknown>;
    pc.simulateContract = vi.fn(async (req: Record<string, unknown>) => ({ request: req }));
    pc.waitForTransactionReceipt = vi.fn(async () => ({ status: "success" }));
    const writeContract = vi.fn(async () => "0xdef");
    const cancelOrder = vi.fn();
    ctx.walletClient = { writeContract, chain: {} };
    ctx.markets = { client: {}, trader: { cancelOrder } };
    ctx.account = { address: "0x9999999999999999999999999999999999999999" };
    const pool = await Pool.fromAddress(ctx as unknown as ChainContext, POOL);
    expect(await pool.cancel(7n)).toBe("0xdef");
    expect(writeContract).toHaveBeenCalledOnce();
    expect(cancelOrder).not.toHaveBeenCalled();
  });

  it("leaves the SDK default when the estimate fails", async () => {
    const { pool, cancelOrder } = await poolWith(async () => {
      throw new Error("estimate reverted");
    });
    await pool.cancel(7n);
    expect(cancelOrder).toHaveBeenCalledWith({ pool: POOL, orderId: 7n });
  });
});

describe("Pool.fromAddress", () => {
  it("builds a registered pool from the chain alone, symbol and units included", async () => {
    const pool = await Pool.fromAddress(fakeCtx({ decimals: { [WETH]: 18 } }), POOL.toLowerCase());
    expect(pool.symbol).toBe("WETH:USDso");
    expect(pool.address).toBe(POOL);
    expect(pool.baseIsNative).toBe(false);
  });

  it("refuses an address the SpotPoolRegistry does not list", async () => {
    await expect(Pool.fromAddress(fakeCtx({ registered: false }), POOL)).rejects.toThrow(/not in the mainnet SpotPoolRegistry/);
  });
});

describe("verifyEndpoints", () => {
  const custom = { ...NETWORKS.mainnet, rpcUrl: "http://127.0.0.1:8545", wsRpcUrl: "ws://127.0.0.1:8546" };
  // HTTP's head is block 100; WS answers for a block number with `wsHash`, or
  // has not reached it when `wsHash` is undefined.
  function ctxWith(httpHash: string, wsHash: string | undefined, wsChain = 50321) {
    const http = { getChainId: async () => 50321, getBlock: async () => ({ number: 100n, hash: httpHash }) };
    const ws = {
      getChainId: async () => wsChain,
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => {
        if (wsHash === undefined) throw new Error(`block ${blockNumber} not found`);
        return { number: blockNumber, hash: wsHash };
      },
    };
    return { net: custom, publicClient: http, markets: { client: { getViemClient: () => ws } } } as unknown as ChainContext;
  }

  it("passes when both endpoints serve the same chain state", async () => {
    await expect(verifyEndpoints(ctxWith("0xaa", "0xaa"))).resolves.toBeUndefined();
  });

  it("refuses endpoints whose heads differ at the same height", async () => {
    await expect(verifyEndpoints(ctxWith("0xaa", "0xbb"))).rejects.toThrow(/disagree on block 100/);
  });

  it("refuses a WS endpoint that does not reach the HTTP head", async () => {
    await expect(verifyEndpoints(ctxWith("0xaa", undefined))).rejects.toThrow(/did not reach RPC_URL's head block 100/);
  });

  it("refuses an endpoint on another chain", async () => {
    await expect(verifyEndpoints(ctxWith("0xaa", "0xaa", 5031))).rejects.toThrow(/chain 5031/);
  });

  it("refuses SDK work when only one endpoint is overridden", async () => {
    const half = { ...NETWORKS.mainnet, rpcUrl: "http://127.0.0.1:8545", wsRpcUrl: NETWORKS.mainnet.sdkChain.rpcUrls.default.webSocket![0]! };
    const ctx = { net: half, publicClient: {}, markets: { client: {} } } as unknown as ChainContext;
    await expect(verifyEndpoints(ctx)).rejects.toThrow(/only RPC_URL/);
  });

  it("does nothing on the default endpoints", async () => {
    const ctx = { net: atDefaults(NETWORKS.testnet), publicClient: {}, markets: { client: {} } } as unknown as ChainContext;
    await expect(verifyEndpoints(ctx)).resolves.toBeUndefined();
  });
});
