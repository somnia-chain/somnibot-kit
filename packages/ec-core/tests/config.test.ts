/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Which network NETWORK names, and what each one resolves to: chain, endpoints,
// addresses, price feed and book grid. Pure config, no network calls.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SOMNIA_HIDEKI_TESTNET_ADDRESSES,
  SOMNIA_TESTNET_PRICE_FEED,
  SOMNIA_TOKYO_ADDRESSES,
  SOMNIA_TOKYO_PRICE_FEED,
} from "@somnia-chain/markets-sdk";
import { hidekiTestnet, somniaTokyo } from "@somnia-chain/markets-sdk/chains";
import { loadConfig, makeChain, resolveEcNetwork } from "../src/config.js";

// Every variable loadConfig reads for these cases. Set blank rather than
// deleted, so a developer's own .env cannot fill them in (dotenv never
// overrides a variable that exists).
const KEYS = [
  "NETWORK",
  "DEPLOY_ENV",
  "RPC_URL",
  "WS_RPC_URL",
  "INDEXER_URL",
  "CHAIN_ID",
  "PRICE_FEED_URL",
  "PRICE_FEED_QUOTE",
  "BINARY_MODULE",
  "DECIMALS",
  "MM_TICK",
  "MM_LOT",
];
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) process.env[k] = "";
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("resolveEcNetwork", () => {
  it("reads blank as the testnet and the old names as their networks", () => {
    expect(resolveEcNetwork(undefined)).toBe("testnet");
    expect(resolveEcNetwork("  ")).toBe("testnet");
    expect(resolveEcNetwork("hideki")).toBe("testnet");
    expect(resolveEcNetwork("tokyo")).toBe("mainnet");
    expect(resolveEcNetwork(" MAINNET ")).toBe("mainnet");
  });

  it("refuses a value it does not know instead of reading it as the testnet", () => {
    expect(() => resolveEcNetwork("shannon")).toThrow(/NETWORK=testnet .*NETWORK=mainnet/);
    expect(() => resolveEcNetwork("mainet")).toThrow(/not a network/);
  });
});

describe("loadConfig", () => {
  it("puts the testnet on Somnia Tokyo testnet with tUSDC and its own price feed", () => {
    process.env.NETWORK = "testnet";
    const cfg = loadConfig();
    expect(cfg.chainId).toBe(50383);
    expect(cfg.rpcUrl).toBe(hidekiTestnet.rpcUrls.default.http[0]);
    expect(cfg.wsRpcUrl).toBe(hidekiTestnet.rpcUrls.default.webSocket![0]);
    expect(cfg.indexerUrl).toBe("https://hideki-dev.smk.somnia.host/v1/graphql");
    expect(cfg.addresses.binaryModule).toBe(SOMNIA_HIDEKI_TESTNET_ADDRESSES.binaryModule);
    expect(cfg.addresses.collateral).toBe(SOMNIA_HIDEKI_TESTNET_ADDRESSES.collateral);
    expect(cfg.decimals).toBe(6);
    expect(cfg.tick).toBe(1_000n);
    expect(cfg.lot).toBe(1_000n);
    expect(cfg.faucetEnabled).toBe(true);
    // The SDK's testnet feed indexes the old testnet, chain 50312.
    expect(cfg.priceFeed?.url).toBe("https://price-feed.hideki-dev.oracle.somnia.host/v1/graphql");
    expect(cfg.priceFeed?.url).not.toBe(SOMNIA_TESTNET_PRICE_FEED.url);
  });

  it("puts mainnet on Somnia Tokyo with USDso and the SDK's Tokyo price feed", () => {
    process.env.NETWORK = "mainnet";
    const cfg = loadConfig();
    expect(cfg.chainId).toBe(50321);
    expect(cfg.rpcUrl).toBe(somniaTokyo.rpcUrls.default.http[0]);
    expect(cfg.indexerUrl).toBe("https://tokyo-prd.smk.somnia.host/v1/graphql");
    expect(cfg.addresses.collateral).toBe(SOMNIA_TOKYO_ADDRESSES.collateral);
    expect(cfg.decimals).toBe(18);
    expect(cfg.tick).toBe(10n ** 15n);
    expect(cfg.lot).toBe(10n ** 15n);
    expect(cfg.faucetEnabled).toBe(false);
    expect(cfg.priceFeed).toEqual({ url: SOMNIA_TOKYO_PRICE_FEED.url, quote: "USDC" });
  });

  it("falls back to DEPLOY_ENV when NETWORK is blank", () => {
    process.env.DEPLOY_ENV = "mainnet";
    expect(loadConfig().network).toBe("mainnet");
  });

  it("refuses an unknown DEPLOY_ENV rather than trade the testnet", () => {
    process.env.DEPLOY_ENV = "mainnet-production";
    expect(() => loadConfig()).toThrow(/^DEPLOY_ENV="mainnet-production" is not a network/);
  });

  it("takes PRICE_FEED_URL and per-address overrides from the environment", () => {
    process.env.PRICE_FEED_URL = "https://feed.example/v1/graphql";
    process.env.BINARY_MODULE = "0x0000000000000000000000000000000000000001";
    const cfg = loadConfig();
    expect(cfg.priceFeed?.url).toBe("https://feed.example/v1/graphql");
    expect(cfg.addresses.binaryModule).toBe("0x0000000000000000000000000000000000000001");
  });
});

describe("makeChain", () => {
  it("is the SDK's own chain, send routes included, on the default endpoints", () => {
    process.env.NETWORK = "mainnet";
    const chain = makeChain(loadConfig());
    expect(chain).toBe(somniaTokyo);
    expect((chain.rpcUrls as Record<string, unknown>).send).toBeDefined();
  });

  it("drops the public send and session routes once the endpoints are overridden", () => {
    process.env.NETWORK = "testnet";
    process.env.RPC_URL = "http://127.0.0.1:8545";
    process.env.WS_RPC_URL = "ws://127.0.0.1:8546";
    const chain = makeChain(loadConfig());
    expect(chain.id).toBe(50383);
    expect(chain.rpcUrls.default.http).toEqual(["http://127.0.0.1:8545"]);
    expect(chain.rpcUrls.default.webSocket).toEqual(["ws://127.0.0.1:8546"]);
    expect(Object.keys(chain.rpcUrls)).toEqual(["default"]);
    expect(chain.nativeCurrency.symbol).toBe("STT");
  });

  it("drops them too when only CHAIN_ID differs", () => {
    process.env.NETWORK = "mainnet";
    process.env.CHAIN_ID = "31337";
    const chain = makeChain(loadConfig());
    expect(chain.id).toBe(31337);
    expect(Object.keys(chain.rpcUrls)).toEqual(["default"]);
    expect(chain.nativeCurrency.symbol).toBe("SOMI");
  });
});
