/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Network configuration. SomniaX trades on Somnia Tokyo: `mainnet` is the
// Somnia Tokyo chain (50321) and `testnet` the Somnia Tokyo testnet (50383),
// the network the testnet app runs on. Markets, books and candles come from the
// markets SDK and its indexer; there is no REST API on Tokyo.
//
// The chain ID you SIGN with must match the network you talk to; the SDK and
// the viem clients both take it from here. See docs/gotchas.md.

import { SOMNIA_HIDEKI_TESTNET_ADDRESSES, SOMNIA_TOKYO_ADDRESSES } from "@somnia-chain/markets-sdk";
import { hidekiTestnet, somniaTokyo } from "@somnia-chain/markets-sdk/chains";
import { defineChain, type Chain } from "viem";

/** The SDK chain's own endpoints: the defaults unless RPC_URL / WS_RPC_URL say otherwise. */
const sdkHttp = (chain: Chain): string => chain.rpcUrls.default.http[0]!;
const sdkWs = (chain: Chain): string => chain.rpcUrls.default.webSocket![0]!;

export type NetworkName = "mainnet" | "testnet";

/** The SDK's deployment address set for a network. */
export type SdkAddresses = typeof SOMNIA_TOKYO_ADDRESSES;

export interface NetworkConfig {
  readonly name: NetworkName;
  readonly chainId: number;
  readonly nativeSymbol: string;
  readonly rpcUrl: string;
  /** Chain WebSocket. The SDK reads the chain over it, so it is required. */
  readonly wsRpcUrl: string;
  /** The markets indexer (GraphQL): market lists, candles, history. */
  readonly indexerUrl: string;
  readonly explorer: string;
  /** OperatorPermissionsRegistry, the one the spot pools read for split-key trading. */
  readonly operatorRegistry: `0x${string}`;
  /**
   * The on-chain SpotPoolRegistry: `isRegistered(pool)` is true only for the
   * network's deployed spot pools. Addresses from Somnia's contract registry,
   * behaviour checked on 2026-12-07 (true for every listed pool, false for a
   * random address, a token and the other network's pools).
   */
  readonly spotPoolRegistry: `0x${string}`;
  /** The SDK's chain definition, before any RPC override. */
  readonly sdkChain: Chain;
  /** The SDK's address set for this deployment. */
  readonly addresses: SdkAddresses;
}

// The endpoint fields are getters: they read RPC_URL, WS_RPC_URL and
// INDEXER_URL when used, not when this module loads, so values that loadEnv()
// reads from a .env file afterwards still apply. A blank value means the default.
const env = (key: string): string | undefined => process.env[key]?.trim() || undefined;

export const NETWORKS: Record<NetworkName, NetworkConfig> = {
  mainnet: {
    name: "mainnet",
    chainId: 50321,
    nativeSymbol: "SOMI",
    get rpcUrl() {
      return env("RPC_URL") ?? sdkHttp(somniaTokyo);
    },
    get wsRpcUrl() {
      return env("WS_RPC_URL") ?? sdkWs(somniaTokyo);
    },
    get indexerUrl() {
      return env("INDEXER_URL") ?? "https://tokyo-prd.smk.somnia.host/v1/graphql";
    },
    explorer: "https://explorer.somnia.network/tokyo",
    operatorRegistry: SOMNIA_TOKYO_ADDRESSES.operatorPermissionsRegistry as `0x${string}`,
    spotPoolRegistry: "0x9D0bFa54488e248f70Ac31aDFe9FEfF94479501a",
    sdkChain: somniaTokyo,
    addresses: SOMNIA_TOKYO_ADDRESSES,
  },
  testnet: {
    name: "testnet",
    chainId: 50383,
    nativeSymbol: "STT",
    get rpcUrl() {
      return env("RPC_URL") ?? sdkHttp(hidekiTestnet);
    },
    get wsRpcUrl() {
      return env("WS_RPC_URL") ?? sdkWs(hidekiTestnet);
    },
    get indexerUrl() {
      return env("INDEXER_URL") ?? "https://hideki-dev.smk.somnia.host/v1/graphql";
    },
    explorer: "https://explorer.testnet.somnia.network/tokyo",
    // The SDK's testnet set does not carry the registry; the spot pools name it
    // (getOperatorPermissionsRegistry, read 2026-12-07).
    operatorRegistry: "0x6B2FbfeD328FF5F20C0BE7D3C3437613aFFE8D3a",
    spotPoolRegistry: "0xaC1d9439a6777Bf80D4302Aa08dF1bFc3334Ce9A",
    sdkChain: hidekiTestnet,
    addresses: SOMNIA_HIDEKI_TESTNET_ADDRESSES as SdkAddresses,
  },
};

/** Old NETWORK values that still name a network. */
const NETWORK_ALIASES: Record<string, NetworkName> = { hideki: "testnet", tokyo: "mainnet" };

/**
 * The network NETWORK names, or an error that says which values work. Blank
 * means the testnet.
 */
export function resolveNetworkName(value: string | undefined): NetworkName {
  const raw = (value ?? "").trim().toLowerCase() || "testnet";
  const name = NETWORK_ALIASES[raw] ?? raw;
  if (name !== "mainnet" && name !== "testnet") {
    throw new Error(
      `NETWORK="${raw}" is not a network. Use NETWORK=testnet (Somnia Tokyo testnet, chain 50383) ` +
        "or NETWORK=mainnet (Somnia Tokyo, chain 50321).",
    );
  }
  return name;
}

/** Resolve the active network from the `NETWORK` env var (defaults to testnet). */
export function getNetwork(): NetworkConfig {
  return NETWORKS[resolveNetworkName(process.env.NETWORK)];
}

/**
 * The network's native-coin market, `SOMI:USDso` on mainnet and `STT:USDso` on
 * the testnet: the default market for strategies that need one.
 */
export function defaultSpotSymbol(net: NetworkConfig = getNetwork()): string {
  return `${net.nativeSymbol}:USDso`;
}

/**
 * A viem chain for the network, for the kit's clients and the markets SDK.
 *
 * On the default endpoints it is the SDK's own chain, whose `send` and
 * `session` routes take the SDK's transactions straight to a validator. With
 * RPC_URL and WS_RPC_URL set (a fork, a private node) those routes are left
 * out, so every request, sends included, goes to the configured endpoint and
 * nothing reaches the public network. Setting only one of the two is refused:
 * the SDK would read and send over the public socket while the kit's own
 * clients used the override.
 */
export function toViemChain(net: NetworkConfig): Chain {
  const customHttp = net.rpcUrl !== sdkHttp(net.sdkChain);
  const customWs = net.wsRpcUrl !== sdkWs(net.sdkChain);
  if (!customHttp && !customWs) return net.sdkChain;
  if (customHttp !== customWs) {
    throw new Error(
      `Set RPC_URL and WS_RPC_URL together (now ${customHttp ? "only RPC_URL" : "only WS_RPC_URL"} is set): ` +
        "the markets SDK reads and sends over WS_RPC_URL, the kit's own clients over RPC_URL, and both " +
        "must name the same node.",
    );
  }
  return defineChain({
    ...net.sdkChain,
    rpcUrls: { default: { http: [net.rpcUrl], webSocket: [net.wsRpcUrl] } },
  });
}
