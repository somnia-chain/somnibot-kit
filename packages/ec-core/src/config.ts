/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Config for the kit. Addresses + chainId come from the bundled deployment map
// (addresses.ts); only the endpoints (RPC/WS/indexer), the signer, and the venue
// scope live in .env. Any single address can still be overridden from .env when
// a redeploy lands before this kit is updated.
//
// NETWORK selects the deployment, the same variable the spot and perp bots and
// the Railway entrypoint read, so one repo speaks one dialect. Event Contracts
// trade on Somnia Tokyo: `mainnet` is the Somnia Tokyo chain (50321) and
// `testnet` (the default) the Somnia Tokyo testnet (50383). `hideki` and `tokyo`,
// older names in this kit, still read as `testnet` and `mainnet`. DEPLOY_ENV is
// honoured as a fallback for anyone carrying it over from the standalone EC kit.

import { defineChain, type Chain } from "viem";
import { SOMNIA_TOKYO_PRICE_FEED, type PriceFeedConfig } from "@somnia-chain/markets-sdk";
import { hidekiTestnet, somniaTokyo } from "@somnia-chain/markets-sdk/chains";
import { DEPLOYMENTS, type Address, type EcAddresses } from "./addresses.js";
import { config as dotenv } from "dotenv";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

export type Network = "testnet" | "mainnet";
export type { EcAddresses, Address } from "./addresses.js";
export type { PriceFeedConfig } from "@somnia-chain/markets-sdk";

let envLoaded = false;
/** Load the nearest .env walking up from `startDir`, so an example in
 *  examples/<name> picks up the repo-root .env. Existing vars win (idempotent). */
export function loadEnv(startDir = process.cwd()): void {
  if (envLoaded) return;
  envLoaded = true;
  let dir = startDir;
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) return void dotenv({ path: candidate });
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  dotenv();
}

const num = (name: string, def: number) => (process.env[name] ? Number(process.env[name]) : def);
/** An env var, or undefined when unset or blank. */
const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;

/** Per-address .env overrides, for when a redeploy lands before this kit ships
 *  an updated addresses.ts. e.g. `BINARY_MODULE=0x…`, `COLLATERAL=0x…`. */
const ADDRESS_OVERRIDES: Record<string, keyof EcAddresses> = {
  COLLATERAL: "collateral",
  TEST_USDC: "testUsdc",
  BINARY_MODULE: "binaryModule",
  MARKETS_CORE: "marketsCore",
  MARKET_CREATOR: "marketCreator",
  CLOB_FACTORY: "clobFactory",
  BINARY_POOL_IMPL: "binaryPoolImpl",
  BINARY_SETTLEMENT: "binarySettlement",
  COLLATERAL_ROUTER: "collateralRouter",
  MARKET_CREATOR_FACTORY: "marketCreatorFactory",
  ORACLE_HUB: "oracleHub",
};

/**
 * The underlying-price feed per network: the indexer of that chain's own
 * PriceFeedScheduler.
 *
 * Each feed indexes one chain. The SDK bundles the Somnia
 * Tokyo one; it bundles no feed for the Tokyo testnet, and its
 * SOMNIA_TESTNET_PRICE_FEED indexes the old testnet (chain 50312), so that one
 * is spelled out here. Measured on 2026-12-08: each endpoint's `chain_metadata`
 * reports chain 50383 and 50321 respectively, and both served BTC and ETH
 * prices a second or two old.
 */
const PRICE_FEEDS: Record<Network, PriceFeedConfig> = {
  testnet: { url: "https://price-feed.hideki-dev.oracle.somnia.host/v1/graphql", quote: "USDC" },
  mainnet: SOMNIA_TOKYO_PRICE_FEED,
};

/** The price-feed endpoint for a network. PRICE_FEED_URL overrides it;
 *  PRICE_FEED_QUOTE pins the quote asset (the feed indexes several quotes per
 *  base, so an unpinned read double-counts). */
function resolvePriceFeed(net: Network): PriceFeedConfig {
  const base = PRICE_FEEDS[net];
  return { url: env("PRICE_FEED_URL") ?? base.url, quote: env("PRICE_FEED_QUOTE") ?? base.quote ?? "USDC" };
}

function resolveAddresses(net: Network): EcAddresses {
  const out: EcAddresses = { ...DEPLOYMENTS[net].addresses };
  for (const [envVar, key] of Object.entries(ADDRESS_OVERRIDES)) {
    const v = (process.env[envVar] ?? "").trim();
    if (v) out[key] = v as Address;
  }
  return out;
}

/**
 * A numeric env var, or the fallback — never NaN.
 *
 * `Number(process.env.MM_QUOTE_SIZ)` on a typo is NaN, and NaN flows straight
 * into a size or a cap and disables it without a word. Anything set but not a
 * number is a configuration error and says so.
 */
export function envNum(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`${name}="${raw}" is not a number. Unset it to use the default (${fallback}).`);
  }
  return n;
}

export interface EcConfig {
  network: Network;
  chainId: number;
  rpcUrl: string;
  wsRpcUrl: string;
  indexerUrl: string;
  addresses: EcAddresses;
  /** Collateral decimals: 6 on testnet (tUSDC), 18 on mainnet (USDso). */
  decimals: number;
  /** Scope reads/trades to the SomniaX venue. Leave both unset = all binary
   *  markets on the deployment (which today IS the SomniaX venue). */
  venueId?: `0x${string}`;
  operatorId?: number;
  /** Signer for writes; undefined = read-only. */
  privateKey?: `0x${string}`;
  /**
   * The realtime price-feed indexer — the UNDERLYING BTC/ETH spot + EMA mark,
   * keyed by asset. Distinct from anything on a market row: `fetchOrderBook`
   * and `watchPrice`-on-a-symbol give you the event contract's OWN price (a
   * probability), which is circular as a directional signal. Only the feed
   * knows where BTC actually is.
   *
   * Both networks have one built in; PRICE_FEED_URL points elsewhere.
   */
  priceFeed?: PriceFeedConfig;
  /** Book granularity (raw units) — must match the live venue book. */
  tick: bigint;
  lot: bigint;
  /** Shares of YES/NO to mint per market for SELL inventory (mint-a-pair). */
  inventory: number;
  /** Max markets to act on per cycle. */
  maxMarkets: number;
  /** tUSDC faucet — auto-off on mainnet; FAUCET_ENABLED overrides. */
  faucetEnabled: boolean;
  /** When true, examples log intended actions instead of sending them. */
  dryRun: boolean;
}

/** The SDK's chain per network: its RPC and WebSocket are the defaults. */
const SDK_CHAINS: Record<Network, Chain> = { testnet: hidekiTestnet, mainnet: somniaTokyo };
const sdkHttp = (chain: Chain): string => chain.rpcUrls.default.http[0]!;
const sdkWs = (chain: Chain): string => chain.rpcUrls.default.webSocket![0]!;

/** The markets indexer per network, the same ones the spot and perp bots read. */
const INDEXERS: Record<Network, string> = {
  testnet: "https://hideki-dev.smk.somnia.host/v1/graphql",
  mainnet: "https://tokyo-prd.smk.somnia.host/v1/graphql",
};

/** The built-in endpoints of a network, before RPC_URL, WS_RPC_URL, INDEXER_URL or PRICE_FEED_URL. */
export function defaultEndpoints(network: Network): {
  rpcUrl: string;
  wsRpcUrl: string;
  indexerUrl: string;
  priceFeedUrl: string;
} {
  const chain = SDK_CHAINS[network];
  return {
    rpcUrl: sdkHttp(chain),
    wsRpcUrl: sdkWs(chain),
    indexerUrl: INDEXERS[network],
    priceFeedUrl: PRICE_FEEDS[network].url,
  };
}

/** Old NETWORK values that still name a network. */
const NETWORK_ALIASES: Record<string, Network> = { hideki: "testnet", tokyo: "mainnet" };

/**
 * The network NETWORK (or DEPLOY_ENV) names, or an error that says which values
 * work. Blank means the testnet. A value this kit does not know is refused
 * rather than read as the testnet, so a typo cannot pick a network for you.
 * `variable` names the setting the value came from, for the error.
 */
export function resolveEcNetwork(value: string | undefined, variable = "NETWORK"): Network {
  const raw = (value ?? "").trim().toLowerCase() || "testnet";
  const network = NETWORK_ALIASES[raw] ?? raw;
  if (network !== "testnet" && network !== "mainnet") {
    throw new Error(
      `${variable}="${raw}" is not a network. Use NETWORK=testnet (Somnia Tokyo testnet, chain 50383) ` +
        "or NETWORK=mainnet (Somnia Tokyo, chain 50321).",
    );
  }
  return network;
}

/** Read + validate the environment into an `EcConfig`. Call `loadEnv()` first
 *  (createExchange does). */
export function loadConfig(): EcConfig {
  loadEnv();
  // NETWORK first: the Railway entrypoint prints it in its banner, so reading a
  // different variable here would let the log say mainnet while the bot traded
  // testnet. A NETWORK that is set but blank still means the testnet, as it
  // always has; only an unset one falls back to DEPLOY_ENV.
  const network =
    process.env.NETWORK !== undefined
      ? resolveEcNetwork(process.env.NETWORK)
      : resolveEcNetwork(process.env.DEPLOY_ENV, "DEPLOY_ENV");
  const deployment = DEPLOYMENTS[network];
  const chain = SDK_CHAINS[network];

  // A fork keeps the chain id of the network it forks (anvil does by default),
  // so CHAIN_ID can only agree with NETWORK or be a leftover. A leftover from
  // the old Event Contracts networks (50312, 5031), next to old endpoints, would
  // otherwise pass every endpoint check while the addresses are Somnia Tokyo's.
  const chainIdRaw = env("CHAIN_ID");
  if (chainIdRaw !== undefined && Number(chainIdRaw) !== deployment.chainId) {
    throw new Error(
      `CHAIN_ID=${chainIdRaw} does not match NETWORK=${network} (chain ${deployment.chainId}). ` +
        "Unset CHAIN_ID; a fork keeps the chain id of the network it forks.",
    );
  }

  const pk = (process.env.PRIVATE_KEY ?? process.env.TAKER_PRIVATE_KEY ?? "").trim();
  const venueId = (process.env.VENUE_ID ?? "").trim();
  const operatorId = (process.env.OPERATOR_ID ?? "").trim();

  return {
    network,
    chainId: deployment.chainId,
    rpcUrl: env("RPC_URL") ?? sdkHttp(chain),
    wsRpcUrl: env("WS_RPC_URL") ?? sdkWs(chain),
    indexerUrl: env("INDEXER_URL") ?? INDEXERS[network],
    addresses: resolveAddresses(network),
    decimals: num("DECIMALS", deployment.decimals),
    venueId: venueId ? (venueId as `0x${string}`) : undefined,
    operatorId: operatorId ? Number(operatorId) : undefined,
    privateKey: pk ? (pk as `0x${string}`) : undefined,
    priceFeed: resolvePriceFeed(network),
    // Book granularity. The binary venue's tick/lot are NOT discoverable through
    // the SDK (binary market rows carry no tickSize/lotSize, unlike spot/perp),
    // so they come from config.
    //   mainnet: 1e15 for both. Measured 2026-12-08 on Somnia Tokyo: a live
    //            pool's getOrderBookParameters() = 1e15/1e15/1e15.
    //   testnet: 1e3 for both (0.001 share). Measured 2026-12-08 on the Somnia
    //            Tokyo testnet: getOrderBookParameters() = 1000/1000/1000.
    // Override if a venue changes them.
    tick: BigInt(num("MM_TICK", network === "mainnet" ? 1_000_000_000_000_000 : 1_000)),
    lot: BigInt(num("MM_LOT", network === "mainnet" ? 1_000_000_000_000_000 : 1_000)),
    inventory: num("MM_INVENTORY", network === "mainnet" ? 1 : 200),
    maxMarkets: num("MM_MAX_MARKETS", 8),
    // Blank means the default, like every other setting here.
    faucetEnabled:
      env("FAUCET_ENABLED") !== undefined ? env("FAUCET_ENABLED") !== "false" : network !== "mainnet",
    dryRun: (process.env.DRY_RUN ?? "true") !== "false" && process.env.DRY_RUN !== "0",
  };
}

/**
 * The viem chain for this config.
 *
 * On the default endpoints it is the SDK's own chain, whose `send` and
 * `session` routes take the SDK's transactions straight to a validator. With
 * RPC_URL or WS_RPC_URL set (a fork, a private node) those routes are left
 * out, so every request, sends included, goes to the configured endpoints and
 * nothing reaches the public network.
 */
export function makeChain(cfg: Pick<EcConfig, "network" | "chainId" | "rpcUrl" | "wsRpcUrl">): Chain {
  const sdk = SDK_CHAINS[cfg.network];
  if (cfg.chainId === sdk.id && cfg.rpcUrl === sdkHttp(sdk) && cfg.wsRpcUrl === sdkWs(sdk)) return sdk;
  return defineChain({
    id: cfg.chainId,
    name: `somnia-${cfg.chainId}`,
    nativeCurrency: sdk.nativeCurrency,
    rpcUrls: { default: { http: [cfg.rpcUrl], webSocket: [cfg.wsRpcUrl] } },
  });
}

// Load .env as soon as the kit is imported. Every ec-* strategy reads its knobs
// (OF_MAX_SHARES, MM_MAX_INVENTORY and the rest) into constants at module load,
// before main() reaches createExchange; without this a value set only in .env
// was ignored and the default applied. Existing variables still win.
loadEnv();
