/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { describe, expect, it, vi } from "vitest";
import { tryCancelOrder } from "../src/cancel.js";

const reverted = async () => { throw new Error("cancelOrder tx reverted: 0xdef"); };

describe("tryCancelOrder", () => {
  it("says cancelled without reading the order list", async () => {
    const openOrderIds = vi.fn(async () => [7n]);
    expect(await tryCancelOrder({ cancel: async () => "0xabc", openOrderIds }, 7n, vi.fn())).toBe("cancelled");
    expect(openOrderIds).not.toHaveBeenCalled();
  });

  it("says gone when the cancel fails and the pool no longer lists the order", async () => {
    expect(await tryCancelOrder({ cancel: reverted, openOrderIds: async () => [8n] }, 7n, vi.fn())).toBe("gone");
  });

  it("says failed, and why, when the pool still lists the order", async () => {
    const log = vi.fn();
    expect(await tryCancelOrder({ cancel: reverted, openOrderIds: async () => [7n] }, 7n, log)).toBe("failed");
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/may still be resting: cancelOrder tx reverted/));
  });

  it("says failed when the order list cannot be read", async () => {
    const openOrderIds = async () => { throw new Error("429"); };
    expect(await tryCancelOrder({ cancel: reverted, openOrderIds }, 7n, vi.fn())).toBe("failed");
  });
});
