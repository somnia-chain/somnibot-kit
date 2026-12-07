/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { describe, expect, it, vi } from "vitest";

// A fake SDK whose pair lookup waits until the test releases it, so the test
// can abort while the lookup is in flight.
let releaseLookup: () => void = () => undefined;
const getCandles = vi.fn(async () => []);
const fakeSdk = {
  client: {
    listSpotMarkets: vi.fn(
      () =>
        new Promise((resolve) => {
          releaseLookup = () =>
            resolve([
              {
                id: "0xpool",
                marketType: "SPOT",
                baseSymbol: "SOMI",
                quoteSymbol: "USDso",
                poolAddress: "0xE2bEE2309Eec9C67754c306b5e070a158c99773A",
                baseDecimals: 18,
                quoteDecimals: 18,
              },
            ]);
        }),
    ),
    getCandles,
  },
};

vi.mock("@somnibot-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@somnibot-kit/core")>()),
  createReadOnlyMarkets: () => fakeSdk,
}));

describe("fetchCandles cancellation", () => {
  it("does not start the candle read when the signal aborts during the market lookup", async () => {
    const { fetchCandles } = await import("../src/candles/fetch.js");
    const ctrl = new AbortController();
    const pending = fetchCandles("SOMI:USDso", "1h", 10, { network: "mainnet", signal: ctrl.signal });
    await vi.waitFor(() => expect(fakeSdk.client.listSpotMarkets).toHaveBeenCalled());
    ctrl.abort();
    releaseLookup();
    await expect(pending).rejects.toThrow(/abort/i);
    expect(getCandles).not.toHaveBeenCalled();
  });
});
