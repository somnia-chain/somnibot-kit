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
  type Opts = { net?: NetworkConfig; sdk?: () => Promise<unknown>; stillOpen?: boolean; wsDead?: boolean; httpBlock?: bigint; atBlockFails?: boolean; rpcDown?: boolean; rpcHangs?: boolean; directReverts?: boolean; owner?: `0x${string}`; minedStatus?: "success" | "reverted" };
  async function cancelWith(o: Opts = {}) {
    const ctx = fakeCtx({}, o.net ?? atDefaults(NETWORKS.mainnet)) as unknown as Record<string, unknown>;
    const pc = ctx.publicClient as Record<string, unknown>;
    const inner = pc.readContract as (r: { functionName: string }) => Promise<unknown>;
    pc.readContract = async (r: { functionName: string; blockNumber?: bigint }) => {
      if (r.functionName !== "getOwnOpenOrders") return inner(r);
      if (r.blockNumber !== undefined && o.atBlockFails) throw new Error("block not found");
      if (o.rpcHangs) return new Promise(() => undefined);
      if (o.rpcDown) throw new Error("429 Too Many Requests");
      return o.stillOpen ? [7n] : [];
    };
    pc.simulateContract = vi.fn(async (req: Record<string, unknown>) => {
      if (o.directReverts) throw new Error("execution reverted: OrderNotFound");
      return { request: req };
    });
    pc.waitForTransactionReceipt = vi.fn(async () => ({ status: o.minedStatus ?? "success" }));
    pc.getChainId = async () => 50321;
    pc.getBlock = async () => ({ number: 100n, hash: "0xaa" });
    pc.getBlockNumber = async () => {
      if (o.rpcHangs) return new Promise<bigint>(() => undefined);
      if (o.rpcDown) throw new Error("429 Too Many Requests");
      return o.httpBlock ?? 100n;
    };
    const writeContract = vi.fn(async () => "0xdef");
    const sdkCancel = vi.fn(o.sdk ?? (async () => ({ hash: "0xabc", receipt: { status: "success", blockNumber: 100n } })));
    const ws = {
      getChainId: async () => 50321,
      getBlock: async () => {
        if (o.wsDead) throw new Error("socket closed");
        return { number: 100n, hash: "0xaa" };
      },
    };
    ctx.walletClient = { writeContract, chain: {} };
    ctx.markets = { client: { getViemClient: () => ws }, trader: { cancelOrder: sdkCancel } };
    ctx.account = { address: "0x9999999999999999999999999999999999999999" };
    ctx.owner = o.owner;
    const pool = await Pool.fromAddress(ctx as unknown as ChainContext, POOL);
    return { pool, writeContract, sdkCancel };
  }
  const owner = "0x8888888888888888888888888888888888888888" as const;

  it("cancels for the owner in session-key mode, without the SDK", async () => {
    const { pool, writeContract, sdkCancel } = await cancelWith({ owner });
    expect(await pool.cancel(7n)).toBe("0xdef");
    expect(writeContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: "cancelOrderFor", args: [owner, 7n] }));
    expect(sdkCancel).not.toHaveBeenCalled();
  });

  it("reports a session-key cancel that mines but reverts", async () => {
    const { pool } = await cancelWith({ owner, minedStatus: "reverted" });
    await expect(pool.cancel(7n)).rejects.toThrow(/cancelOrderFor tx reverted: 0xdef/);
  });

  const paired = { ...NETWORKS.mainnet, rpcUrl: "http://127.0.0.1:8545", wsRpcUrl: "ws://127.0.0.1:8546" };

  it("uses the SDK, and returns its hash once RPC_URL no longer lists the order", async () => {
    const { pool, writeContract, sdkCancel } = await cancelWith();
    expect(await pool.cancel(7n)).toBe("0xabc");
    expect(sdkCancel).toHaveBeenCalledWith({ pool: POOL, orderId: 7n });
    expect(writeContract).not.toHaveBeenCalled();
  });

  it("cancels over RPC_URL too when the SDK reports success but RPC_URL still lists the order", async () => {
    const { pool, writeContract, sdkCancel } = await cancelWith({ stillOpen: true });
    expect(await pool.cancel(7n)).toBe("0xdef");
    expect(sdkCancel).toHaveBeenCalledOnce();
    expect(writeContract).toHaveBeenCalledOnce();
  });

  it("keeps the SDK's success when RPC_URL never reaches the cancel's block", async () => {
    // RPC_URL is stuck at block 99 and still lists the order from before the cancel.
    const { pool, writeContract } = await cancelWith({ stillOpen: true, atBlockFails: true, httpBlock: 99n });
    expect(await pool.cancel(7n)).toBe("0xabc");
    expect(writeContract).not.toHaveBeenCalled();
  }, 10_000);

  it("keeps the SDK's cancel when RPC_URL reads fail afterwards", async () => {
    const { pool, writeContract } = await cancelWith({ atBlockFails: true, rpcDown: true });
    expect(await pool.cancel(7n)).toBe("0xabc");
    expect(writeContract).not.toHaveBeenCalled();
  }, 10_000);

  it("finishes within about 3 s when RPC_URL hangs after a confirmed SDK cancel", async () => {
    const { pool, writeContract } = await cancelWith({ rpcHangs: true });
    const t0 = Date.now();
    expect(await pool.cancel(7n)).toBe("0xabc");
    expect(Date.now() - t0).toBeLessThan(4_000);
    expect(writeContract).not.toHaveBeenCalled();
  }, 10_000);

  it("tries the RPC_URL cancel when the SDK refuses and the order list cannot be read", async () => {
    const { pool, writeContract } = await cancelWith({ sdk: async () => { throw new Error("refused"); }, rpcDown: true });
    expect(await pool.cancel(7n)).toBe("0xdef");
    expect(writeContract).toHaveBeenCalledOnce();
  });

  it("cancels over RPC_URL when the node refuses the SDK cancel for a wallet below the envelope", async () => {
    const { pool, writeContract } = await cancelWith({
      sdk: async () => { throw new Error("insufficient funds for gas * price + value"); },
      stillOpen: true,
    });
    expect(await pool.cancel(7n)).toBe("0xdef");
    expect(writeContract).toHaveBeenCalledOnce();
  });

  it("cancels over RPC_URL when the socket fails the endpoint check", async () => {
    const { pool, writeContract, sdkCancel } = await cancelWith({ net: paired, wsDead: true });
    expect(await pool.cancel(7n)).toBe("0xdef");
    expect(sdkCancel).not.toHaveBeenCalled();
    expect(writeContract).toHaveBeenCalledOnce();
  }, 10_000);

  it("cancels over RPC_URL when the SDK call fails and RPC_URL still lists the order", async () => {
    const { pool, writeContract } = await cancelWith({ sdk: async () => { throw new Error("socket closed"); }, stillOpen: true });
    expect(await pool.cancel(7n)).toBe("0xdef");
    expect(writeContract).toHaveBeenCalledOnce();
  });

  it("tries the RPC_URL cancel even when a (possibly stale) list does not show the order", async () => {
    const { pool, writeContract } = await cancelWith({ sdk: async () => { throw new Error("socket closed"); }, stillOpen: false });
    expect(await pool.cancel(7n)).toBe("0xdef");
    expect(writeContract).toHaveBeenCalledOnce();
  });

  it("reports both failures when the order is really gone", async () => {
    const { pool, writeContract } = await cancelWith({ sdk: async () => { throw new Error("already filled"); }, directReverts: true });
    await expect(pool.cancel(7n)).rejects.toThrow(/SDK: already filled; RPC_URL: execution reverted: OrderNotFound/);
    expect(writeContract).not.toHaveBeenCalled();
  });

  it("cancels over RPC_URL directly when only RPC_URL is overridden", async () => {
    const { pool, writeContract, sdkCancel } = await cancelWith({ net: { ...atDefaults(NETWORKS.mainnet), rpcUrl: "http://127.0.0.1:8545" } });
    expect(await pool.cancel(7n)).toBe("0xdef");
    expect(sdkCancel).not.toHaveBeenCalled();
    expect(writeContract).toHaveBeenCalledOnce();
  });
});

describe("Pool.place", () => {
  it("returns once RPC_URL has reached the order's block, so the order is listed there", async () => {
    const ctx = fakeCtx({}) as unknown as Record<string, unknown>;
    const pc = ctx.publicClient as Record<string, unknown>;
    const heights = [98n, 99n, 100n];
    const getBlockNumber = vi.fn(async () => heights.shift() ?? 100n);
    pc.getBlockNumber = getBlockNumber;
    const placeSpotOrder = vi.fn(async () => ({ hash: "0xabc", orderId: 9n, fills: [], receipt: { status: "success", blockNumber: 100n, gasUsed: 1n } }));
    ctx.markets = { client: {}, trader: { placeSpotOrder } };
    ctx.account = { address: "0x9999999999999999999999999999999999999999" };
    const pool = await Pool.fromAddress(ctx as unknown as ChainContext, POOL);
    const res = await pool.place({ isBid: true, price: 1500, qty: 0.01, orderType: 3 });
    expect(res.orderId).toBe(9n);
    expect(getBlockNumber).toHaveBeenCalledTimes(3);
  });
});

describe("Pool.place with RPC_URL failing after the order is placed", () => {
  it("still returns the order, with a warning, when getBlockNumber keeps failing", async () => {
    const ctx = fakeCtx({}) as unknown as Record<string, unknown>;
    const pc = ctx.publicClient as Record<string, unknown>;
    pc.getBlockNumber = vi.fn(async () => {
      throw new Error("503 Service Unavailable");
    });
    const placeSpotOrder = vi.fn(async () => ({ hash: "0xabc", orderId: 9n, fills: [], receipt: { status: "success", blockNumber: 100n, gasUsed: 1n } }));
    ctx.markets = { client: {}, trader: { placeSpotOrder } };
    ctx.account = { address: "0x9999999999999999999999999999999999999999" };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pool = await Pool.fromAddress(ctx as unknown as ChainContext, POOL);
    const res = await pool.place({ isBid: true, price: 1500, qty: 0.01, orderType: 3 });
    expect(res).toMatchObject({ txHash: "0xabc", orderId: 9n });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/has not reached block 100/));
    warn.mockRestore();
  }, 10_000);
});

describe("Pool.place with RPC_URL hanging after the order is placed", () => {
  it("returns the order within about 3 s", async () => {
    const ctx = fakeCtx({}) as unknown as Record<string, unknown>;
    const pc = ctx.publicClient as Record<string, unknown>;
    pc.getBlockNumber = vi.fn(() => new Promise<bigint>(() => undefined));
    const placeSpotOrder = vi.fn(async () => ({ hash: "0xabc", orderId: 9n, fills: [], receipt: { status: "success", blockNumber: 100n, gasUsed: 1n } }));
    ctx.markets = { client: {}, trader: { placeSpotOrder } };
    ctx.account = { address: "0x9999999999999999999999999999999999999999" };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pool = await Pool.fromAddress(ctx as unknown as ChainContext, POOL);
    const t0 = Date.now();
    const res = await pool.place({ isBid: true, price: 1500, qty: 0.01, orderType: 3 });
    expect(res.orderId).toBe(9n);
    expect(Date.now() - t0).toBeLessThan(4_000);
    warn.mockRestore();
  }, 10_000);
});

describe("Pool.fromMarket and unlisted pools", () => {
  const unlisted = { ...meta, pool: "0x5555555555555555555555555555555555555555" as const, symbol: "WETH:USDso" };
  const saved = process.env.TRUST_INDEXER_POOLS;
  const savedExtra = process.env.EXTRA_SPOT_POOLS;

  it("refuses a pool the kit does not know, by default", async () => {
    delete process.env.TRUST_INDEXER_POOLS;
    delete process.env.EXTRA_SPOT_POOLS;
    // A known symbol on an unknown pool is a substitution; use a new symbol instead.
    const fresh = { ...unlisted, symbol: "NEW:USDso" };
    const ctx = fakeCtx({ symbols: { [WETH]: "NEW" } });
    await expect(Pool.fromMarket(ctx, fresh)).rejects.toThrow(/not one of this kit's known pools/);
    process.env.TRUST_INDEXER_POOLS = "yes";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pool = await Pool.fromMarket(ctx, fresh);
    expect(pool.symbol).toBe("NEW:USDso");
    warn.mockRestore();
    if (saved === undefined) delete process.env.TRUST_INDEXER_POOLS;
    else process.env.TRUST_INDEXER_POOLS = saved;
    if (savedExtra !== undefined) process.env.EXTRA_SPOT_POOLS = savedExtra;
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

  it("checks again once a passed check is 30 s old", async () => {
    let wsHash = "0xaa";
    const http = { getChainId: async () => 50321, getBlock: async () => ({ number: 100n, hash: "0xaa" }) };
    const ws = { getChainId: async () => 50321, getBlock: async () => ({ number: 100n, hash: wsHash }) };
    const ctx = { net: custom, publicClient: http, markets: { client: { getViemClient: () => ws } } } as unknown as ChainContext;
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    await verifyEndpoints(ctx);
    wsHash = "0xbb"; // the WS backend moves to another fork
    await expect(verifyEndpoints(ctx)).resolves.toBeUndefined(); // still inside the window
    now.mockReturnValue(1_000_000 + 31_000);
    await expect(verifyEndpoints(ctx)).rejects.toThrow(/disagree on block 100/);
    now.mockRestore();
  });

  it("does nothing on the default endpoints", async () => {
    const ctx = { net: atDefaults(NETWORKS.testnet), publicClient: {}, markets: { client: {} } } as unknown as ChainContext;
    await expect(verifyEndpoints(ctx)).resolves.toBeUndefined();
  });
});
