/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// A push feed of order book (and trade) updates for strategies that requote on
// every change, from the markets SDK's `watchOrderBook` / `watchTrades`. Each
// update arrives as a message in the shape the strategies already read:
//
//   { channel: "orderbook", symbol, data: { bids: [{ price, quantity }], asks: [...] } }
//   { channel: "trades", symbol, data: [UnifiedTrade, ...] }
//
// Prices and quantities are human-unit strings. A feed that fails backs off and
// resumes on its own; a strategy keeps a timer of its own for quiet books.

import { chainMarketRef, type ChainMarketRef } from "@somnia-chain/markets-sdk";
import { verifyEndpoints, type ChainContext } from "./client.js";
import { checkKnownPool } from "./config/pools.js";
import { requireSpotMarket } from "./markets.js";

export type WsMessage = Record<string, unknown> & { channel?: string; type?: string };

/**
 * What to watch: a loaded Pool (or anything with its symbol and address), so
 * the feed follows exactly the pool the strategy trades; or a bare symbol,
 * which the feed resolves once and then keeps.
 */
export type FeedMarket = string | { readonly symbol: string; readonly address: `0x${string}` };

interface Subscription {
  channel: "orderbook" | "trades";
  symbol: string;
  /** Fixed on subscribe for a Pool, on first resolution for a symbol. */
  pool?: `0x${string}`;
}

const BOOK_DEPTH = 10;
const MAX_BACKOFF_MS = 30_000;

export class BookFeed {
  private subs: Subscription[] = [];
  private closed = true;
  private _lastMessageAt = 0;
  /**
   * Each connect() starts a new generation; a loop belongs to the generation
   * that started it and stops when that generation ends. The map holds which
   * generation owns each subscription key, so a loop from before a close()
   * that settles late cannot block or release a newer one.
   */
  private generation = 0;
  private readonly running = new Map<string, number>();
  /** Market refs this feed is watching, released on close. */
  private readonly watched = new Set<ChainMarketRef>();

  constructor(
    private readonly ctx: ChainContext,
    private readonly onMessage: (msg: WsMessage) => void,
    private readonly onReconnect?: () => void,
    private readonly onError: ((err: Error, sub: { channel: string; symbol: string }) => void) | undefined = (err, sub) =>
      console.log(`[feed] ${sub.channel} ${sub.symbol}: ${err.message}; retrying`),
  ) {}

  /** Epoch ms of the last update. 0 if none yet. Used by kill switches. */
  get lastMessageAt(): number {
    return this._lastMessageAt;
  }

  subscribeOrderbook(markets: FeedMarket[]): void {
    for (const m of markets) this.add(toSubscription("orderbook", m));
  }

  subscribeTrades(markets: FeedMarket[]): void {
    for (const m of markets) this.add(toSubscription("trades", m));
  }

  connect(): void {
    this.closed = false;
    this.generation++;
    for (const sub of this.subs) this.start(sub);
  }

  /**
   * Stop the feed and release its SDK watches, which also ends any wait for
   * the next update. The SDK client itself stays open: Pool still reads and
   * trades through it. A watch is per market and per SDK client, so a second
   * feed on the same client and market loses its watch too.
   */
  close(): void {
    this.closed = true;
    for (const ref of this.watched) {
      void this.ctx.markets.unwatchMarket(ref).catch(() => undefined);
    }
    this.watched.clear();
  }

  private add(sub: Subscription): void {
    this.subs.push(sub);
    if (!this.closed) this.start(sub);
  }

  private start(sub: Subscription): void {
    // Keyed by pool, so two pools under one symbol are both watched and one
    // pool is watched once. A bare symbol is keyed by name until run() resolves
    // it, then re-keyed by pool (and dropped if that pool is already watched).
    const key = sub.pool ? poolKey(sub.channel, sub.pool) : `${sub.channel}:symbol:${sub.symbol}`;
    const gen = this.generation;
    if (this.running.get(key) === gen) return;
    this.running.set(key, gen);
    // run() reports the key it ends up holding (its pool key once resolved).
    void this.run(sub, key, gen).then(
      (held) => this.release(held, gen),
      () => this.release(key, gen),
    );
  }

  /** Free a key, but only if the given generation still owns it. */
  private release(key: string, gen: number): void {
    if (this.running.get(key) === gen) this.running.delete(key);
  }

  private async run(sub: Subscription, startKey: string, gen: number): Promise<string> {
    const live = () => !this.closed && this.generation === gen;
    let held = startKey;
    let backoff = 1_000;
    let announced = false;
    while (live()) {
      try {
        // Resolve a bare symbol once and keep the pool: a retry after a failed
        // watch must not move the feed to another pool than the one it started
        // on (and the strategy trades).
        if (!sub.pool) {
          const meta = await requireSpotMarket(this.ctx.markets, sub.symbol);
          // A lookup that outlived its generation must not touch the keys a
          // newer connect() owns.
          if (!live()) return held;
          // The same approval rule as Pool.fromMarket: a pool the kit does not
          // know is not watched (and its data not published under the symbol)
          // unless TRUST_INDEXER_POOLS=yes. Pass a loaded Pool to watch exactly it.
          if (
            checkKnownPool(this.ctx.net.name, meta.symbol, meta.pool) === "unlisted" &&
            process.env.TRUST_INDEXER_POOLS?.trim().toLowerCase() !== "yes"
          ) {
            this.onError?.(
              new Error(`${meta.pool} is not a known pool for ${sub.symbol}; not watching it (pass a Pool, or set EXTRA_SPOT_POOLS)`),
              sub,
            );
            return held;
          }
          const key = poolKey(sub.channel, meta.pool);
          if (this.running.get(key) === gen) return held; // already watched under its Pool
          this.release(startKey, gen);
          this.running.set(key, gen);
          held = key;
          sub.pool = meta.pool;
        }
        // The feed reads over the SDK's socket: check its node first. The SDK
        // resolves a market ref against its loaded registry, so the registry
        // is loaded before the first watch (a no-op once it is).
        await verifyEndpoints(this.ctx);
        await this.ctx.markets.loadMarkets();
        const ref = chainMarketRef(this.ctx.net.chainId, sub.pool);
        if (!live()) return held;
        this.watched.add(ref);
        while (live()) {
          const data =
            sub.channel === "orderbook"
              ? toBook(await this.ctx.markets.watchOrderBook(ref, BOOK_DEPTH))
              : await this.ctx.markets.watchTrades(ref);
          if (!live()) return held;
          if (!announced) {
            announced = true;
            this.onReconnect?.();
          }
          backoff = 1_000;
          this._lastMessageAt = Date.now();
          this.onMessage({ channel: sub.channel, symbol: sub.symbol, data });
        }
      } catch (err) {
        // A watch released by close() ends its wait with an AbortError.
        if (!live()) return held;
        // The SDK reconnects its own socket; a failure here is a read that
        // gave up. Say why, wait, then resubscribe, and announce the feed again
        // once it is back.
        this.onError?.(err instanceof Error ? err : new Error(String(err)), sub);
        announced = false;
        await new Promise((resolve) => setTimeout(resolve, backoff));
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      }
    }
    return held;
  }
}

function poolKey(channel: Subscription["channel"], pool: string): string {
  return `${channel}:${pool.toLowerCase()}`;
}

function toSubscription(channel: Subscription["channel"], m: FeedMarket): Subscription {
  return typeof m === "string" ? { channel, symbol: m } : { channel, symbol: m.symbol, pool: m.address };
}

function toBook(book: { bids: [number, number][]; asks: [number, number][] }) {
  const level = ([price, quantity]: [number, number]) => ({ price: String(price), quantity: String(quantity) });
  return { bids: book.bids.map(level), asks: book.asks.map(level) };
}
