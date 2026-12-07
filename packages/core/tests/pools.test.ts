/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkKnownPool, KNOWN_SPOT_POOLS } from "../src/config/pools.js";

// Every case starts without the approval variables, whatever the environment
// sets, and the environment's values come back afterwards.
const saved = { trust: process.env.TRUST_INDEXER_POOLS, extra: process.env.EXTRA_SPOT_POOLS };
beforeEach(() => {
  delete process.env.TRUST_INDEXER_POOLS;
  delete process.env.EXTRA_SPOT_POOLS;
});
afterEach(() => {
  if (saved.trust === undefined) delete process.env.TRUST_INDEXER_POOLS;
  else process.env.TRUST_INDEXER_POOLS = saved.trust;
  if (saved.extra === undefined) delete process.env.EXTRA_SPOT_POOLS;
  else process.env.EXTRA_SPOT_POOLS = saved.extra;
  vi.restoreAllMocks();
});

describe("checkKnownPool", () => {
  it("accepts a listed symbol on its own pool, in any address case", () => {
    expect(checkKnownPool("mainnet", "SOMI:USDso", KNOWN_SPOT_POOLS.mainnet["SOMI:USDso"]!.toLowerCase())).toBe("known");
    expect(checkKnownPool("testnet", "STT:USDso", "0xbE6c45bF96E1B4e5Ec4655BdaE0F23C0410DB35d")).toBe("known");
  });

  it("refuses a listed symbol that the indexer maps to another pool", () => {
    expect(() => checkKnownPool("mainnet", "SOMI:USDso", "0x4444444444444444444444444444444444444444")).toThrow(
      /Refusing to use SOMI:USDso/,
    );
  });

  it("refuses a known pool listed under another symbol", () => {
    expect(() => checkKnownPool("mainnet", "FAKE:USDso", KNOWN_SPOT_POOLS.mainnet["WETH:USDso"]!)).toThrow(
      /knows that pool as WETH:USDso/,
    );
  });

  it("does not carry one network's pools to the other", () => {
    expect(() => checkKnownPool("testnet", "WETH:USDso", KNOWN_SPOT_POOLS.mainnet["WETH:USDso"]!)).toThrow();
  });

  it("treats a pool named in EXTRA_SPOT_POOLS as known, for setup and strategies alike", () => {
    process.env.EXTRA_SPOT_POOLS = "NEW:USDso=0x5555555555555555555555555555555555555555";
    expect(checkKnownPool("mainnet", "NEW:USDso", "0x5555555555555555555555555555555555555555")).toBe("known");
    expect(() => checkKnownPool("mainnet", "NEW:USDso", "0x6666666666666666666666666666666666666666")).toThrow(/Refusing/);
  });

  it("calls a new symbol on a new pool unlisted", () => {
    expect(checkKnownPool("mainnet", "NEW:USDso", "0x5555555555555555555555555555555555555555")).toBe("unlisted");
  });

  it("with TRUST_INDEXER_POOLS=yes warns instead and treats the pool as unlisted", () => {
    process.env.TRUST_INDEXER_POOLS = "yes";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(checkKnownPool("mainnet", "SOMI:USDso", "0x4444444444444444444444444444444444444444")).toBe("unlisted");
    expect(warn).toHaveBeenCalledOnce();
  });
});
