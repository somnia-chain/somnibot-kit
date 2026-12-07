/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// A Pool handle: the ergonomic API a strategy actually uses. Wraps a market's
// on-chain params and gives you human-unit reads (top of book) and writes
// (place / cancel) that quantize to tick/lot. Strategies should not touch raw
// units or ABIs directly.
//
// The market comes from the markets SDK, and so do the book and own-account
// orders. Split-key orders (OWNER_ADDRESS set) go through the kit's own
// `…For` path in execute.ts, which the SDK does not offer for spot.

import { getAddress } from "viem";
import { endpointOverrides, verifyEndpoints, type ChainContext } from "./client.js";
import { NATIVE_SENTINEL, type MarketMeta } from "./config/tokens.js";
import { checkKnownPool } from "./config/pools.js";
import {
  SPOT_POOL_ABI,
  ERC20_ABI,
  SPOT_POOL_REGISTRY_ABI,
  readPoolParams,
  readWithdrawableBalance,
  type PoolParams,
} from "./contract.js";
import {
  assertPlaceable,
  placeOrderFor,
  cancelOrderFor,
  cancelOrder as cancelOrderDirect,
  type ExecCtx,
  type PlaceOrderParams,
  type PlaceOrderResult,
} from "./execute.js";
import { ORDER_TYPE, SELF_MATCH, buildExpireNs, GotchaError } from "./gotchas.js";
import { requireSpotMarket } from "./markets.js";
import { toRaw, fromRaw, alignToTick, alignToLot } from "./quant.js";

export interface TopOfBook {
  bestBid?: number;
  bestAsk?: number;
  mid?: number;
}

export interface PlaceArgs {
  isBid: boolean;
  price: number; // human units
  qty: number; // human base units
  orderType?: number; // default IOC
  expireMs?: number; // default 1h
}

export class Pool {
  private constructor(
    private readonly ctx: ChainContext,
    readonly symbol: string,
    readonly address: `0x${string}`,
    readonly baseIsNative: boolean,
    readonly params: PoolParams,
    readonly baseDecimals: number,
    readonly quoteDecimals: number,
  ) {}

  /**
   * Load a market by its `BASE:QUOTE` symbol. The market row comes from the
   * SDK; tick, lot and minimum are read from the pool itself, which is the
   * value every order is checked against.
   */
  static async load(ctx: ChainContext, symbol: string): Promise<Pool> {
    return Pool.fromMarket(ctx, await requireSpotMarket(ctx.markets, symbol));
  }

  /**
   * A Pool for a market row already resolved, so a caller that checks the row
   * (operator setup does) signs against exactly the pool it checked. The row
   * must agree with the chain on everything the pool is built from.
   */
  static async fromMarket(ctx: ChainContext, meta: MarketMeta): Promise<Pool> {
    // The indexer picked this pool; check it against the pools the kit knows
    // before anything trades against it (config/pools.ts). A pool the kit does
    // not know is refused unless TRUST_INDEXER_POOLS=yes, the same bar operator
    // setup holds a new pool to; Pool.fromAddress takes a pool you name.
    if (checkKnownPool(ctx.net.name, meta.symbol, meta.pool) === "unlisted") {
      const where = `${ctx.net.explorer}/address/${meta.pool}`;
      if (process.env.TRUST_INDEXER_POOLS?.trim().toLowerCase() !== "yes") {
        throw new Error(
          `${meta.symbol} -> ${meta.pool} is not one of this kit's known pools on ${ctx.net.name}. Check it at ${where}; ` +
            "to trade it anyway set TRUST_INDEXER_POOLS=yes, or add it to KNOWN_SPOT_POOLS.",
        );
      }
      console.warn(`[pool] ${meta.symbol} -> ${meta.pool} is not a known pool; trading it because TRUST_INDEXER_POOLS=yes (${where})`);
    }
    const chain = await readVerifiedPool(ctx, meta.pool);
    const mismatch: string[] = [];
    if (chain.symbol !== meta.symbol) mismatch.push(`symbol ${meta.symbol} vs ${chain.symbol}`);
    if (getAddress(chain.params.baseToken) !== meta.baseToken || getAddress(chain.params.quoteToken) !== meta.quoteToken) {
      mismatch.push(`tokens ${meta.baseToken}/${meta.quoteToken} vs ${chain.params.baseToken}/${chain.params.quoteToken}`);
    }
    if (chain.baseDecimals !== meta.baseDecimals || chain.quoteDecimals !== meta.quoteDecimals) {
      mismatch.push(`decimals ${meta.baseDecimals}/${meta.quoteDecimals} vs ${chain.baseDecimals}/${chain.quoteDecimals}`);
    }
    if (chain.baseIsNative !== meta.baseIsNative) mismatch.push(`native base ${meta.baseIsNative} vs ${chain.baseIsNative}`);
    if (mismatch.length > 0) {
      throw new Error(`${meta.pool}: the indexer row disagrees with the chain (indexer vs chain): ${mismatch.join("; ")}.`);
    }
    return new Pool(ctx, chain.symbol, meta.pool, chain.baseIsNative, chain.params, chain.baseDecimals, chain.quoteDecimals);
  }

  /**
   * A Pool from its address alone, built from the chain without the indexer:
   * for cleanup and other work on a pool you already know. The pool must still
   * be in the network's SpotPoolRegistry.
   */
  static async fromAddress(ctx: ChainContext, address: string): Promise<Pool> {
    const pool = getAddress(address);
    const chain = await readVerifiedPool(ctx, pool);
    return new Pool(ctx, chain.symbol, pool, chain.baseIsNative, chain.params, chain.baseDecimals, chain.quoteDecimals);
  }

  private get exec(): ExecCtx {
    return { publicClient: this.ctx.publicClient, walletClient: this.ctx.walletClient, account: this.ctx.account };
  }

  /**
   * The account whose position we're reading. In session-key mode the signer is
   * the OPERATOR, but orders are placed for (and fills settle to) the OWNER, so
   * balance/order reads must be scoped to the owner, mirroring how `place()` /
   * `cancel()` route through the `*For` variants. With no owner set this is the
   * signer, so the default (non-session-key) path is unchanged.
   */
  private get subject(): `0x${string}` {
    return this.ctx.owner ?? this.ctx.account.address;
  }

  /** Human-unit tick / lot / min for sizing decisions. */
  get tick(): number { return fromRaw(this.params.tickSize, this.quoteDecimals); }
  get lot(): number { return fromRaw(this.params.lotSize, this.baseDecimals); }
  get minQty(): number { return fromRaw(this.params.minQuantity, this.baseDecimals); }

  async topOfBook(depth = 1): Promise<TopOfBook> {
    // A book read over the SDK's socket: check the socket's node first.
    await verifyEndpoints(this.ctx);
    const book = await this.ctx.markets.client.getSpotOrderBook(this.address, { depth });
    const bestBid = book.bids[0] ? fromRaw(book.bids[0].price, this.quoteDecimals) : undefined;
    const bestAsk = book.asks[0] ? fromRaw(book.asks[0].price, this.quoteDecimals) : undefined;
    const mid = bestBid !== undefined && bestAsk !== undefined ? (bestBid + bestAsk) / 2 : (bestBid ?? bestAsk);
    return { bestBid, bestAsk, mid };
  }

  async place(args: PlaceArgs): Promise<PlaceOrderResult> {
    const side = args.isBid ? "bid" : "ask";
    const params: PlaceOrderParams = {
      pool: this.address,
      baseIsNative: this.baseIsNative,
      isBid: args.isBid,
      priceRaw: alignToTick(toRaw(args.price, this.quoteDecimals), this.params.tickSize, side),
      quantityRaw: alignToLot(toRaw(args.qty, this.baseDecimals), this.params.lotSize),
      tickRaw: this.params.tickSize,
      lotRaw: this.params.lotSize,
      minQtyRaw: this.params.minQuantity,
      orderType: args.orderType ?? ORDER_TYPE.ImmediateOrCancel,
      expireTimestampNs: buildExpireNs(args.expireMs ?? 60 * 60_000),
    };
    // Session-key mode: if an owner is set, place on their behalf as the operator.
    if (this.ctx.owner) return placeOrderFor(this.exec, params, this.ctx.owner);

    assertPlaceable(params);
    // Only SDK writes need RPC_URL and WS_RPC_URL to agree (the session-key
    // path above signs and reads over RPC_URL alone).
    await verifyEndpoints(this.ctx);
    const res = await this.ctx.markets.trader.placeSpotOrder({
      pool: this.address,
      isBid: params.isBid,
      price: params.priceRaw,
      quantity: params.quantityRaw,
      baseToken: this.params.baseToken,
      quoteToken: this.params.quoteToken,
      baseIsNative: this.baseIsNative,
      orderType: params.orderType,
      selfMatchingOption: SELF_MATCH.CancelTaker,
      expireTimestampNs: params.expireTimestampNs,
    });
    // The SDK sends with a fixed 10M gas ceiling (above the native-buy floor in
    // NATIVE_BASE_BUY_GAS) and throws on a revert; the status check stays as a
    // second line. An order that neither rested nor filled did nothing, and
    // saying so beats a strategy that thinks it quoted.
    if (res.receipt.status !== "success") {
      throw new GotchaError("SILENT_REJECTION", `order transaction did not succeed: ${res.hash}`);
    }
    if (res.orderId === undefined && res.fills.length === 0) {
      throw new GotchaError("SILENT_REJECTION", `order neither rested nor filled: ${res.hash}`);
    }
    // Return once RPC_URL, where openOrderIds() reads, has reached the order's
    // block, so a strategy that reconciles against it right away finds the
    // order instead of taking it for closed.
    if (res.orderId !== undefined && !(await this.httpReached(res.receipt.blockNumber))) {
      console.warn(`[pool] RPC_URL has not reached block ${res.receipt.blockNumber} yet; order ${res.orderId} may not be listed there for a moment`);
    }
    return { txHash: res.hash, orderId: res.orderId ?? null, gasUsed: res.receipt.gasUsed };
  }

  /**
   * Cancel a resting order. RPC_URL, the node openOrderIds() reads, has the
   * last word on whether it is gone.
   *
   * Fast path: the markets SDK (about 0.55 s on the testnet against 1.9 to 5.4 s
   * over HTTP, 2026-12-07), then one read of the order list on RPC_URL at the
   * cancel's block. Everything else goes to a cancel over RPC_URL with viem's
   * own gas and fee estimate: only RPC_URL overridden, the endpoint check
   * failing, any SDK call that fails (this includes a wallet below the SDK's
   * 0.6 native envelope, which the node refuses before inclusion), or an SDK
   * success that RPC_URL, at or past the cancel's block, still lists. So
   * a low wallet, a dead socket or a forked socket never strands an order that
   * a healthy HTTP node can cancel.
   *
   * Do not give the SDK a small fixed gas limit to save envelope: a receipt
   * understates what a cancel needs (a testnet bid cancel that used 162,029 gas
   * reverted at a 1,000,000 limit, 2026-12-07).
   */
  async cancel(orderId: bigint): Promise<`0x${string}`> {
    if (this.ctx.owner) return cancelOrderFor(this.exec, this.address, this.ctx.owner, orderId);
    const direct = () => cancelOrderDirect(this.exec, this.address, orderId);
    const o = endpointOverrides(this.ctx.net);
    if (o.http && !o.ws) return direct();
    try {
      await verifyEndpoints(this.ctx);
    } catch {
      return direct();
    }
    let res: Awaited<ReturnType<typeof this.ctx.markets.trader.cancelOrder>>;
    try {
      res = await this.ctx.markets.trader.cancelOrder({ pool: this.address, orderId });
      if (res.receipt.status !== "success") throw new Error(`cancel ${orderId} did not succeed: ${res.hash}`);
    } catch (err) {
      // Neither path has confirmed a cancel yet. Cancel over RPC_URL whatever
      // its order list says (a stale list can omit a live order); its own
      // simulation says whether the order is still there. If that fails too,
      // report both.
      try {
        return await direct();
      } catch (directErr) {
        const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0];
        throw new Error(`cancel ${orderId} failed: SDK: ${msg(err)}; RPC_URL: ${msg(directErr)}`, { cause: err });
      }
    }
    // The SDK cancel succeeded. Cancel again over RPC_URL only if RPC_URL, at
    // or past the cancel's block, still lists the order; a failed RPC_URL read
    // leaves the SDK's result standing.
    let listed = false;
    try {
      listed = await this.listedAt(orderId, res.receipt.blockNumber);
    } catch {
      listed = false;
    }
    if (listed) return direct();
    return res.hash;
  }

  /**
   * Whether RPC_URL lists `orderId` as of `block`: one read at that block, or,
   * if RPC_URL could not serve it, a read of its latest state once it has
   * reached the block. If RPC_URL never reaches it, the SDK's receipt stands
   * (false): a view from before the cancel is no reason to cancel again.
   */
  private async listedAt(orderId: bigint, block: bigint): Promise<boolean> {
    // The whole check shares one deadline, so a stalled RPC_URL cannot hold a
    // confirmed cancel for long; running out of time keeps the SDK's result.
    const deadline = Date.now() + CONFIRM_DEADLINE_MS;
    const atBlock = await withinDeadline(this.openOrderIds(block), deadline);
    if (atBlock !== undefined) return atBlock.includes(orderId);
    if (!(await this.httpReached(block, deadline))) return false;
    const latest = await withinDeadline(this.openOrderIds(), deadline);
    return latest !== undefined && latest.includes(orderId);
  }

  /**
   * Whether RPC_URL is at `block` or past it, waiting at most
   * CONFIRM_DEADLINE_MS in all. Each read is cut off at the time left (a viem
   * read alone can take 40 s with its timeout and retries), and a failed or
   * cut-off read counts as not reached yet. It never throws: every caller
   * already holds a confirmed SDK transaction.
   */
  private async httpReached(block: bigint, deadline = Date.now() + CONFIRM_DEADLINE_MS): Promise<boolean> {
    while (Date.now() < deadline) {
      const height = await withinDeadline(this.ctx.publicClient.getBlockNumber(), deadline);
      if (height !== undefined && height >= block) return true;
      const pause = Math.min(200, deadline - Date.now());
      if (pause > 0) await new Promise((r) => setTimeout(r, pause));
    }
    return false;
  }

  /** The subject's resting order ids, at `blockNumber` if given, else the latest block. */
  async openOrderIds(blockNumber?: bigint): Promise<bigint[]> {
    // `getOwnOpenOrders` is msg.sender-scoped on-chain, but this is a read-only
    // eth_call: setting `account` to the subject costs nothing and lets an
    // operator read the owner's resting orders.
    const ids = await this.ctx.publicClient.readContract({
      address: this.address,
      abi: SPOT_POOL_ABI,
      functionName: "getOwnOpenOrders",
      account: this.subject,
      ...(blockNumber !== undefined ? { blockNumber } : {}),
    });
    return [...ids];
  }

  /** Withdrawable vault balance of the base side (uses the native sentinel for native pools). */
  async vaultBase(): Promise<number> {
    const token = this.baseIsNative ? (NATIVE_SENTINEL as `0x${string}`) : this.params.baseToken;
    const raw = await readWithdrawableBalance(this.ctx.publicClient, this.address, this.subject, token);
    return fromRaw(raw, this.baseDecimals);
  }

  /**
   * Base held in the WALLET: ERC-20 `balanceOf`, or the native balance for a
   * native-base pool. Under the default auto-pull / auto-deliver mode fills
   * settle to the wallet (the vault reads ~0), so THIS is the number that
   * reflects live inventory for skew/hedging. Use `vaultBase()` only when you
   * run the market in manual-vault mode (`setManualVaultMode(true)`).
   *
   * In session-key mode this reads the OWNER's wallet: fills settle to them, not
   * to the operator signing the transactions.
   */
  async walletBase(): Promise<number> {
    if (this.baseIsNative) {
      const raw = await this.ctx.publicClient.getBalance({ address: this.subject });
      return fromRaw(raw, this.baseDecimals);
    }
    const raw = await this.ctx.publicClient.readContract({
      address: this.params.baseToken,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [this.subject],
    });
    return fromRaw(raw, this.baseDecimals);
  }
}

/** A token's symbol from its contract; the native coin is the network's (SOMI or STT). */
async function tokenSymbol(ctx: ChainContext, token: `0x${string}`): Promise<string> {
  if (getAddress(token) === NATIVE_SENTINEL) return ctx.net.nativeSymbol;
  return ctx.publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: "symbol" });
}

/** A token's decimals from its contract; the native coin (the sentinel) has 18. */
async function tokenDecimals(ctx: ChainContext, token: `0x${string}`): Promise<number> {
  if (getAddress(token) === NATIVE_SENTINEL) return 18;
  return Number(await ctx.publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: "decimals" }));
}

/**
 * Everything a Pool is built from, read from the chain: the pool must be in the
 * network's SpotPoolRegistry; tokens, symbols, decimals and whether the base is
 * the native coin come from the pool and the token contracts.
 */
async function readVerifiedPool(ctx: ChainContext, pool: `0x${string}`) {
  const registered = await ctx.publicClient.readContract({
    address: ctx.net.spotPoolRegistry,
    abi: SPOT_POOL_REGISTRY_ABI,
    functionName: "isRegistered",
    args: [pool],
  });
  if (!registered) {
    throw new Error(`${pool} is not in the ${ctx.net.name} SpotPoolRegistry ${ctx.net.spotPoolRegistry}.`);
  }
  const params = await readPoolParams(ctx.publicClient, pool);
  const [baseSym, quoteSym, baseDecimals, quoteDecimals] = await Promise.all([
    tokenSymbol(ctx, params.baseToken),
    tokenSymbol(ctx, params.quoteToken),
    tokenDecimals(ctx, params.baseToken),
    tokenDecimals(ctx, params.quoteToken),
  ]);
  return {
    params,
    symbol: `${baseSym}:${quoteSym}`,
    baseDecimals,
    quoteDecimals,
    baseIsNative: getAddress(params.baseToken) === NATIVE_SENTINEL,
  };
}

/** How long a confirmed SDK place or cancel may wait for RPC_URL to agree (ms). */
const CONFIRM_DEADLINE_MS = 3_000;

/** The promise's value if it settles successfully before `deadline` (epoch ms), else undefined. */
async function withinDeadline<T>(p: Promise<T>, deadline: number): Promise<T | undefined> {
  const left = deadline - Date.now();
  if (left <= 0) {
    p.catch(() => undefined);
    return undefined;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), left);
  });
  try {
    return await Promise.race([p.catch(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
