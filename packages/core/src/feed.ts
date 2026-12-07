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
import type { ChainContext } from "./client.js";
import { requireSpotMarket } from "./markets.js";

export type WsMessage = Record<string, unknown> & { channel?: string; type?: string };

interface Subscription {
  channel: "orderbook" | "trades";
  symbol: string;
}

const BOOK_DEPTH = 10;
const MAX_BACKOFF_MS = 30_000;

export class BookFeed {
  private subs: Subscription[] = [];
  private closed = true;
  private _lastMessageAt = 0;
  private readonly running = new Set<string>();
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

  subscribeOrderbook(symbols: string[]): void {
    for (const symbol of symbols) this.add({ channel: "orderbook", symbol });
  }

  subscribeTrades(symbols: string[]): void {
    for (const symbol of symbols) this.add({ channel: "trades", symbol });
  }

  connect(): void {
    this.closed = false;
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
    const key = `${sub.channel}:${sub.symbol}`;
    if (this.running.has(key)) return;
    this.running.add(key);
    void this.run(sub).finally(() => this.running.delete(key));
  }

  private async run(sub: Subscription): Promise<void> {
    let backoff = 1_000;
    let announced = false;
    while (!this.closed) {
      try {
        const meta = await requireSpotMarket(this.ctx.markets, sub.symbol);
        // The SDK resolves a market ref against its loaded registry, so the
        // registry is loaded before the first watch (a no-op once it is).
        await this.ctx.markets.loadMarkets();
        const ref = chainMarketRef(this.ctx.net.chainId, meta.pool);
        if (this.closed) return;
        this.watched.add(ref);
        while (!this.closed) {
          const data =
            sub.channel === "orderbook"
              ? toBook(await this.ctx.markets.watchOrderBook(ref, BOOK_DEPTH))
              : await this.ctx.markets.watchTrades(ref);
          if (this.closed) return;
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
        if (this.closed) return;
        // The SDK reconnects its own socket; a failure here is a read that
        // gave up. Say why, wait, then resubscribe, and announce the feed again
        // once it is back.
        this.onError?.(err instanceof Error ? err : new Error(String(err)), sub);
        announced = false;
        await new Promise((resolve) => setTimeout(resolve, backoff));
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      }
    }
  }
}

function toBook(book: { bids: [number, number][]; asks: [number, number][] }) {
  const level = ([price, quantity]: [number, number]) => ({ price: String(price), quantity: String(quantity) });
  return { bids: book.bids.map(level), asks: book.asks.map(level) };
}
