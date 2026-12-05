/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { describe, expect, it } from "vitest";
import { bracketLevels, exitReached, ownExitDue } from "../src/stops.js";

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

describe("ownExitDue", () => {
  const long = bracketLevels({ basePrice: 100, position: "long", takeProfitPct: 2, stopLossPct: 1 });

  it("leaves the exit to armed stops even when the mark is past the bot's own level", () => {
    // Long at 100, own levels 102/99, registry stops at 105/95: a mark of 98 is
    // past the bot's stop-loss, but the armed stop at 95 has not triggered.
    expect(ownExitDue({ armedStops: 2, mark: raw(98), position: "long", ...long })).toBeUndefined();
  });

  it("acts on its own levels once no stop is armed", () => {
    expect(ownExitDue({ armedStops: 0, mark: raw(98), position: "long", ...long })).toBe("stop-loss");
  });

  it("does nothing on an un-priceable mark", () => {
    expect(ownExitDue({ armedStops: 0, mark: undefined, position: "long", ...long })).toBeUndefined();
  });
});
