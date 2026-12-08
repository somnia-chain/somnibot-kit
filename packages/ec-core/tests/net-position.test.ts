/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Net position counts what our resting sells hold in escrow. The chain gives
// each resting order's remaining quantity but only bid or ask, so the leg comes
// from the placement (this process) or the indexer (anything else).
import { describe, expect, it } from "vitest";
import { holdings, netPosition, netRange, placeLimit } from "../src/orders.js";
import type { EcContext } from "../src/exchange.js";

const ONE = 10n ** 6n;
const POOL = "0x00000000000000000000000000000000000000Aa";
const ONCHAIN = {
  pool: POOL,
  outcomeToken: "0x0000000000000000000000000000000000000003",
  collateral: "0x0000000000000000000000000000000000000004",
  yesId: 1n,
  noId: 2n,
  expiry: BigInt(Math.floor(Date.now() / 1000) + 3600),
} as never;

interface Book {
  /** Wallet balances, raw. */
  yes: bigint;
  no: bigint;
  /** What the chain says is resting for us on the pool. */
  resting: { orderId: bigint; quantityRemaining: bigint; isBid: boolean }[];
  /** What the indexer says, by order id. Throws when `indexerDown`. */
  indexed: { orderId: string; side: string | null }[];
  indexerDown?: boolean;
  nextId: bigint;
  /** The block each read was pinned to, in call order. */
  reads?: bigint[];
}

const BLOCK = 1234n;

function ctxFor(book: Book): EcContext {
  return {
    config: { decimals: 6, lot: 1000n, tick: 1000n, network: "testnet" },
    exchange: {
      walletAddress: "0x0000000000000000000000000000000000000001",
      client: {
        getViemClient: () => ({
          getBalance: async () => 1n,
          getBlockNumber: async () => BLOCK,
          readContract: async ({ args, blockNumber }: { args: [string, bigint]; blockNumber: bigint }) => {
            (book.reads ??= []).push(blockNumber);
            return args[1] === 1n ? book.yes : book.no;
          },
        }),
        getErc20Balance: async () => 10n ** 12n,
        getVaultBalance: async () => 0n,
        getOutcomeBalance: async ({ id }: { id: bigint }) => (id === 1n ? book.yes : book.no),
        getOpenOrdersOnchain: async (_pools: string[], _owner: string, opts: { blockNumber: bigint }) => {
          (book.reads ??= []).push(opts.blockNumber);
          return { orders: book.resting.map((o) => ({ ...o, pool: POOL })), blockNumber: opts.blockNumber };
        },
        getOpenOrders: async () => {
          if (book.indexerDown) throw new Error("indexer unavailable");
          return book.indexed;
        },
      },
      trader: {
        placeOrder: async () => ({ orderId: book.nextId++, fills: [], hash: "0x", receipt: { status: "success" } }),
      },
    },
  } as unknown as EcContext;
}

/** Rest one order through placeLimit, and move its escrow the way the pool does. */
async function rest(ctx: EcContext, book: Book, outcome: "YES" | "NO", side: "buy" | "sell", size: number, price: number) {
  const placed = await placeLimit(ctx, { market: { symbol: "BTC/tUSDC#YES" } as never, onchain: ONCHAIN, outcome, side, price, size });
  expect(placed.rested).toBe(true);
  const qty = BigInt(size) * ONE;
  if (side === "sell") {
    if (outcome === "YES") book.yes -= qty;
    else book.no -= qty;
  }
  // A YES sell and a NO buy are asks on the YES book; the other two are bids.
  const isBid = (outcome === "YES") === (side === "buy");
  book.resting.push({ orderId: placed.orderId!, quantityRemaining: qty, isBid });
  return placed.orderId!;
}

describe("netPosition", () => {
  it("counts a resting YES ask as still held, not as a short", async () => {
    const book: Book = { yes: 2n * ONE, no: 2n * ONE, resting: [], indexed: [], nextId: 100n };
    const ctx = ctxFor(book);
    await rest(ctx, book, "YES", "sell", 1, 0.55);
    // What the wallet alone says: one YES gone.
    expect(Number(book.yes - book.no) / Number(ONE)).toBe(-1);
    expect(await netPosition(ctx, ONCHAIN)).toBe(0);
    expect(await holdings(ctx, ONCHAIN)).toEqual({
      yes: 1,
      no: 2,
      yesInOrders: 1,
      noInOrders: 0,
      unknownAsks: 0,
      unknownBids: 0,
    });
  });

  it("reads both balances and the resting orders at one block", async () => {
    const book: Book = { yes: 2n * ONE, no: 2n * ONE, resting: [], indexed: [], nextId: 150n };
    const ctx = ctxFor(book);
    await rest(ctx, book, "YES", "sell", 1, 0.55);
    book.reads = [];
    await holdings(ctx, ONCHAIN);
    expect(book.reads).toEqual([BLOCK, BLOCK, BLOCK]);
  });

  it("counts a resting NO sell on the NO leg, and nothing for buys", async () => {
    const book: Book = { yes: 2n * ONE, no: 2n * ONE, resting: [], indexed: [], nextId: 200n };
    const ctx = ctxFor(book);
    await rest(ctx, book, "NO", "sell", 1, 0.6);
    // A NO buy rests as an ask, like a YES sell, but escrows collateral.
    await rest(ctx, book, "NO", "buy", 1, 0.2);
    await rest(ctx, book, "YES", "buy", 1, 0.3);
    expect(await holdings(ctx, ONCHAIN)).toEqual({
      yes: 2,
      no: 1,
      yesInOrders: 0,
      noInOrders: 1,
      unknownAsks: 0,
      unknownBids: 0,
    });
    expect(await netPosition(ctx, ONCHAIN)).toBe(0);
  });

  it("counts only what is still resting after a partial fill", async () => {
    const book: Book = { yes: 3n * ONE, no: 3n * ONE, resting: [], indexed: [], nextId: 300n };
    const ctx = ctxFor(book);
    await rest(ctx, book, "YES", "sell", 2, 0.55);
    // One share filled: it left escrow for the buyer and the order shrank.
    book.resting[0]!.quantityRemaining = 1n * ONE;
    expect(await netPosition(ctx, ONCHAIN)).toBe(-1);
  });

  it("asks the indexer for the leg of an order another run placed", async () => {
    const book: Book = {
      yes: 1n * ONE,
      no: 2n * ONE,
      resting: [{ orderId: 7n, quantityRemaining: 1n * ONE, isBid: false }],
      indexed: [{ orderId: "7", side: "SELL_YES" }],
      nextId: 400n,
    };
    expect(await netPosition(ctxFor(book), ONCHAIN)).toBe(0);
  });

  it("reports an order it cannot name, and widens the range on the side it may hold", async () => {
    // An ask of unknown leg: a YES sell (YES in escrow) or a NO buy (none).
    const lagging: Book = {
      yes: 1n * ONE,
      no: 2n * ONE,
      resting: [{ orderId: 8n, quantityRemaining: 1n * ONE, isBid: false }],
      indexed: [],
      nextId: 500n,
    };
    for (const book of [lagging, { ...lagging, indexerDown: true }]) {
      const h = await holdings(ctxFor(book), ONCHAIN);
      expect(h.unknownAsks).toBe(1);
      expect(netRange(h)).toEqual({ net: -1, low: -1, high: 0 });
      expect(await netPosition(ctxFor(book), ONCHAIN)).toBe(-1);
    }

    // A bid of unknown leg: a NO sell (NO in escrow) or a YES buy (none).
    const bid: Book = {
      yes: 2n * ONE,
      no: 1n * ONE,
      resting: [{ orderId: 9n, quantityRemaining: 1n * ONE, isBid: true }],
      indexed: [{ orderId: "9", side: null }],
      nextId: 550n,
    };
    expect(netRange(await holdings(ctxFor(bid), ONCHAIN))).toEqual({ net: 1, low: 0, high: 1 });
  });

  it("forgets the leg of an order once it stops resting, so a reused id is asked about again", async () => {
    const book: Book = { yes: 2n * ONE, no: 2n * ONE, resting: [], indexed: [], nextId: 600n };
    const ctx = ctxFor(book);
    const id = await rest(ctx, book, "YES", "sell", 1, 0.55);
    expect(await netPosition(ctx, ONCHAIN)).toBe(0);

    // Filled: gone from the book and from the wallet.
    book.resting = [];
    expect(await netPosition(ctx, ONCHAIN)).toBe(-1);

    // The pool reuses the slot for an order this process did not place: a NO
    // buy, which holds no outcome tokens. The old SELL_YES must not apply.
    book.resting = [{ orderId: id, quantityRemaining: 1n * ONE, isBid: false }];
    book.indexed = [{ orderId: String(id), side: "BUY_NO" }];
    expect(await netPosition(ctx, ONCHAIN)).toBe(-1);
  });
});
