/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { describe, expect, it } from "vitest";
import { bracketLevels, exitReached, legHeld } from "../src/stops.js";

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

describe("legHeld", () => {
  const within = { armedAt: 0, now: 30_000, ms: 60_000 };
  const after = { armedAt: 0, now: 61_000, ms: 60_000 };

  it("counts a fresh leg the indexer has not listed yet as holding, within the grace period", () => {
    expect(legHeld("7", new Set(), new Set(), within)).toBe(true);
  });

  it("stops counting a leg that was never listed once the grace period ends", () => {
    expect(legHeld("7", new Set(), new Set(), after)).toBe(false);
  });

  it("stops holding once a leg that was seen is gone, so the bot takes over that level", () => {
    const seen = new Set<string>();
    expect(legHeld("7", new Set(["7", "8"]), seen, within)).toBe(true);
    expect(legHeld("7", new Set(["8"]), seen, within)).toBe(false);
  });

  it("holds nothing without an id", () => {
    expect(legHeld(undefined, new Set(["7"]), new Set(), within)).toBe(false);
  });
});
