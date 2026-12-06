/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { afterEach, describe, expect, it } from "vitest";
import { NETWORKS, defaultSpotSymbol, getNetwork, resolveNetworkName, toViemChain } from "../src/config/networks.js";

const saved = process.env.NETWORK;
afterEach(() => {
  if (saved === undefined) delete process.env.NETWORK;
  else process.env.NETWORK = saved;
});

describe("resolveNetworkName", () => {
  it("treats a blank value as the testnet", () => {
    expect(resolveNetworkName(undefined)).toBe("testnet");
    expect(resolveNetworkName("")).toBe("testnet");
    expect(resolveNetworkName("  ")).toBe("testnet");
  });

  it("accepts the two names in any case, and the old aliases", () => {
    expect(resolveNetworkName("MAINNET")).toBe("mainnet");
    expect(resolveNetworkName(" testnet ")).toBe("testnet");
    expect(resolveNetworkName("tokyo")).toBe("mainnet");
    expect(resolveNetworkName("hideki")).toBe("testnet");
  });

  it("refuses anything else and says which values work", () => {
    expect(() => resolveNetworkName("shannon")).toThrow(/NETWORK=testnet .*NETWORK=mainnet/);
    expect(() => resolveNetworkName("global")).toThrow(/is not a network/);
  });
});

describe("network config", () => {
  it("points each network at its Somnia Tokyo chain", () => {
    expect(NETWORKS.mainnet.chainId).toBe(50321);
    expect(NETWORKS.testnet.chainId).toBe(50383);
    expect(NETWORKS.mainnet.sdkChain.id).toBe(50321);
    expect(NETWORKS.testnet.sdkChain.id).toBe(50383);
  });

  it("defaults to the native-coin market of the active network", () => {
    process.env.NETWORK = "mainnet";
    expect(getNetwork().name).toBe("mainnet");
    expect(defaultSpotSymbol()).toBe("SOMI:USDso");
    process.env.NETWORK = "testnet";
    expect(defaultSpotSymbol()).toBe("STT:USDso");
  });

  it("puts the configured RPC endpoints on the viem chain", () => {
    const chain = toViemChain(NETWORKS.testnet);
    expect(chain.id).toBe(50383);
    expect(chain.rpcUrls.default.http).toEqual([NETWORKS.testnet.rpcUrl]);
    expect(chain.rpcUrls.default.webSocket).toEqual([NETWORKS.testnet.wsRpcUrl]);
  });
});
