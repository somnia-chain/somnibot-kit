/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { describe, expect, it } from "vitest";
import type { SomniaMarkets } from "@somnia-chain/markets-sdk";
import type { PerpMarket } from "../src/markets.js";
import { bracketLevels, exitReached, stopLive } from "../src/stops.js";

const human = (raw: bigint) => Number(raw) / 1e18;
const raw = (n: number) => BigInt(Math.round(n * 1e18));

describe("bracketLevels", () => {
  it("puts a long's take-profit above and its stop-loss below, each from its own percentage", () => {
    const { takeProfit, stopLoss } = bracketLevels({ basePrice: 100, position: "long", takeProfitPct: 2, stopLossPct: 1 });
    expect(human(takeProfit)).toBeCloseTo(102, 9);
    expect(human(stopLoss)).toBeCloseTo(99, 9);
  });

  it("mirrors a short: take-profit below by its own percentage, stop-loss above by its own", () => {
    const { takeProfit, stopLoss } = bracketLevels({ basePrice: 100, position: "short", takeProfitPct: 2, stopLossPct: 1 });
    expect(human(takeProfit)).toBeCloseTo(98, 9);
    expect(human(stopLoss)).toBeCloseTo(101, 9);
  });
});

describe("exitReached", () => {
  const short = bracketLevels({ basePrice: 100, position: "short", takeProfitPct: 2, stopLossPct: 1 });
  const long = bracketLevels({ basePrice: 100, position: "long", takeProfitPct: 2, stopLossPct: 1 });

  it("stops a short out once the mark passes its stop-loss", () => {
    expect(exitReached({ mark: raw(101.5), position: "short", ...short })).toBe("stop-loss");
  });

  it("takes a short's profit once the mark falls to it", () => {
    expect(exitReached({ mark: raw(97.9), position: "short", ...short })).toBe("take-profit");
  });

  it("leaves a short alone between its levels", () => {
    expect(exitReached({ mark: raw(100.5), position: "short", ...short })).toBeUndefined();
  });

  it("acts on a long the same way, mirrored", () => {
    expect(exitReached({ mark: raw(102.1), position: "long", ...long })).toBe("take-profit");
    expect(exitReached({ mark: raw(98.9), position: "long", ...long })).toBe("stop-loss");
    expect(exitReached({ mark: raw(100), position: "long", ...long })).toBeUndefined();
  });
});

describe("stopLive", () => {
  const market = { info: { stopRegistry: "0x9538c6a87328a5388dc5d4a83efac242d0454884" } } as unknown as PerpMarket;
  // The registry's answer per order id: an order while it is live, null once it is not.
  const registry = (live: Set<string>) =>
    ({
      client: {
        getPerpStopOrder: async ({ orderId }: { orderId: bigint | string }) =>
          live.has(String(orderId)) ? { orderId } : null,
      },
    }) as unknown as SomniaMarkets;

  it("counts a leg the registry still holds, even one armed a moment ago", async () => {
    expect(await stopLive(registry(new Set(["7"])), market, 7n)).toBe(true);
  });

  it("stops counting a leg cancelled before any earlier read saw it", async () => {
    expect(await stopLive(registry(new Set()), market, 7n)).toBe(false);
  });

  it("holds nothing without an id", async () => {
    expect(await stopLive(registry(new Set(["7"])), market, undefined)).toBe(false);
  });
});
