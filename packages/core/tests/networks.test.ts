/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  NETWORKS,
  defaultSpotSymbol,
  getNetwork,
  resolveNetworkName,
  toViemChain,
  type NetworkConfig,
} from "../src/config/networks.js";
import { createChainContext } from "../src/client.js";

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

  // Fixtures name the SDK's own endpoints, so an RPC_URL or WS_RPC_URL in the
  // test environment cannot change what these cases check.
  const atDefaults = (net: NetworkConfig): NetworkConfig => ({
    ...net,
    rpcUrl: net.sdkChain.rpcUrls.default.http[0]!,
    wsRpcUrl: net.sdkChain.rpcUrls.default.webSocket![0]!,
  });

  it("keeps the SDK's chain, send routes included, on the default endpoints", () => {
    const chain = toViemChain(atDefaults(NETWORKS.mainnet));
    expect(chain).toBe(NETWORKS.mainnet.sdkChain);
    expect(chain.rpcUrls.send).toBeDefined();
  });

  it("sends nothing to the public network when both endpoints are overridden", () => {
    const fork = { ...atDefaults(NETWORKS.mainnet), rpcUrl: "http://127.0.0.1:8545", wsRpcUrl: "ws://127.0.0.1:8545" };
    const chain = toViemChain(fork);
    expect(chain.id).toBe(50321);
    expect(Object.keys(chain.rpcUrls)).toEqual(["default"]);
    expect(chain.rpcUrls.default.http).toEqual(["http://127.0.0.1:8545"]);
    expect(chain.rpcUrls.default.webSocket).toEqual(["ws://127.0.0.1:8545"]);
  });

  it("allows an override of one endpoint, without the public send routes", () => {
    const chain = toViemChain({ ...atDefaults(NETWORKS.testnet), rpcUrl: "http://127.0.0.1:8545" });
    expect(Object.keys(chain.rpcUrls)).toEqual(["default"]);
    expect(chain.rpcUrls.default.http).toEqual(["http://127.0.0.1:8545"]);
  });

  it("reads endpoint overrides when used, so a .env loaded later still applies", () => {
    const saved = { rpc: process.env.RPC_URL, idx: process.env.INDEXER_URL };
    try {
      process.env.RPC_URL = "http://127.0.0.1:9545";
      process.env.INDEXER_URL = "http://127.0.0.1:8080/v1/graphql";
      expect(NETWORKS.testnet.rpcUrl).toBe("http://127.0.0.1:9545");
      expect(NETWORKS.testnet.indexerUrl).toBe("http://127.0.0.1:8080/v1/graphql");
      process.env.RPC_URL = "  ";
      expect(NETWORKS.testnet.rpcUrl).toBe(NETWORKS.testnet.sdkChain.rpcUrls.default.http[0]);
    } finally {
      if (saved.rpc === undefined) delete process.env.RPC_URL; else process.env.RPC_URL = saved.rpc;
      if (saved.idx === undefined) delete process.env.INDEXER_URL; else process.env.INDEXER_URL = saved.idx;
    }
  });
});

describe("createChainContext", () => {
  const keys = ["NETWORK", "RPC_URL", "WS_RPC_URL"] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const key = "0x" + "33".repeat(32);

  it("refuses WS_RPC_URL without RPC_URL, before anything can be signed", () => {
    process.env.NETWORK = "testnet";
    delete process.env.RPC_URL;
    process.env.WS_RPC_URL = "ws://127.0.0.1:8546";
    expect(() => createChainContext(key)).toThrow(/WS_RPC_URL is set without RPC_URL/);
  });

  it("accepts RPC_URL alone, and sends the kit's own transactions there", () => {
    process.env.NETWORK = "testnet";
    process.env.RPC_URL = "http://127.0.0.1:8545";
    delete process.env.WS_RPC_URL;
    const ctx = createChainContext(key);
    expect(ctx.net.rpcUrl).toBe("http://127.0.0.1:8545");
    expect(ctx.walletClient.transport.url).toBe("http://127.0.0.1:8545");
  });
});
