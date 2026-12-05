/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Config for the perp strategies. Endpoints and the signer come from .env; the
// per-market addresses (pool, MarginBank, stop registry) are read off the market
// row at runtime and are never configured, because a market can be re-pointed at
// a new pool without its symbol changing.
//
// NETWORK selects the deployment, the same variable the spot and EC families
// already read. Perps run on Somnia Tokyo: `mainnet` is the Somnia Tokyo chain
// (50321), where SomniaX perps trade, and `testnet` is the Somnia Tokyo testnet
// (50383), where the testnet app and Perps Arena live. `testnet` is the default.
// `hideki`, the testnet's old name in this kit, still reads as `testnet`.
//
// Live orders on mainnet also need MAINNET_CONFIRM=yes, so a .env copied from a
// testnet run cannot start trading real margin by changing one word.
//
// OWNER_ADDRESS turns on trading-key mode: PRIVATE_KEY is then a bot key linked
// to that SomniaX account in the app (wallet → Link a bot → Perps), and every
// order the bot sends belongs to the account, not to the key. Leave it blank to
// trade the key's own MarginBank account.

import { SOMNIA_TOKYO_ADDRESSES } from "@somnia-chain/markets-sdk";
import { defineChain, isAddress, getAddress, type Chain } from "viem";
import { config as dotenv } from "dotenv";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

export type Network = "testnet" | "mainnet";

let envLoaded = false;
/** Load the nearest .env walking up from `startDir`, so a strategy in
 *  strategies/<name> picks up the repo-root .env. Existing vars win. */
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

/**
 * A numeric env var, or the fallback, never NaN.
 *
 * `Number(process.env.PERP_LEVERAG)` on a typo is NaN, and NaN flows straight
 * into a size or a cap and disables it without a word.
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

/** A boolean env var. Anything but "false"/"0" reads as true when set. */
export function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  return raw !== "false" && raw !== "0";
}

/**
 * The OperatorPermissionsRegistry, which arming a stop order needs.
 *
 * `placePerpStopOrder` throws `NotConfiguredError` unless it is passed
 * explicitly. The SDK's Somnia Tokyo set carries the mainnet one; its testnet
 * set does not, so that one is spelled out. Overridable from .env for the
 * redeploy case.
 */
const OPERATOR_REGISTRY: Record<Network, `0x${string}`> = {
  testnet: "0x6B2FbfeD328FF5F20C0BE7D3C3437613aFFE8D3a",
  mainnet: SOMNIA_TOKYO_ADDRESSES.operatorPermissionsRegistry as `0x${string}`,
};

const ENDPOINTS: Record<Network, { rpc: string; ws: string; indexer: string; chainId: number }> = {
  testnet: {
    rpc: "https://api.hideki2.infra.testnet.somnia.network",
    ws: "wss://api.hideki2.infra.testnet.somnia.network/ws",
    indexer: "https://hideki-dev.smk.somnia.host/v1/graphql",
    chainId: 50383,
  },
  mainnet: {
    rpc: "https://api.tokyo.infra.mainnet.somnia.network",
    ws: "wss://api.tokyo.infra.mainnet.somnia.network/ws",
    indexer: "https://tokyo-prd.smk.somnia.host/v1/graphql",
    chainId: 50321,
  },
};

/** Old NETWORK values that still name a perp network. */
const NETWORK_ALIASES: Record<string, Network> = { hideki: "testnet", tokyo: "mainnet" };

/** The value MAINNET_CONFIRM must hold before a live order goes to mainnet. */
export const MAINNET_CONFIRM_VALUE = "yes";

export interface PerpConfig {
  network: Network;
  chainId: number;
  rpcUrl: string;
  wsRpcUrl: string;
  indexerUrl: string;
  /** Registry that authorises the stop registry to place on the owner's behalf. */
  operatorRegistry: `0x${string}`;
  /** The market to trade, app-canonical `BASE-PERP`. Blank means every market
   *  the account holds a position in, which only perp-guard uses. */
  symbol: string;
  /** Signer for writes; undefined = read-only. */
  privateKey?: `0x${string}`;
  /**
   * Trading-key mode: the SomniaX account this key trades for. Orders, margin
   * and positions are the account's; the key only signs and pays gas.
   * Undefined = the key trades its own account.
   */
  owner?: `0x${string}`;
  /** When true, strategies log intended orders instead of sending them. */
  dryRun: boolean;
}

/** The networks a perp bot can run on, in the order the error lists them. */
const PERP_NETWORKS: readonly Network[] = ["testnet", "mainnet"];

/**
 * The perp network NETWORK names, or an error that says which values work.
 * Blank means the testnet.
 */
export function resolvePerpNetwork(value: string | undefined): Network {
  const raw = (value ?? "").trim().toLowerCase() || "testnet";
  const network = NETWORK_ALIASES[raw] ?? raw;
  if (!PERP_NETWORKS.includes(network as Network)) {
    throw new Error(
      `NETWORK="${raw}" is not a perp network. Use NETWORK=testnet (Somnia Tokyo testnet, chain 50383) ` +
        "or NETWORK=mainnet (Somnia Tokyo, chain 50321).",
    );
  }
  return network as Network;
}

/**
 * Refuse a live mainnet run unless MAINNET_CONFIRM=yes.
 *
 * A dry run on mainnet needs no confirmation: it reads the real markets and the
 * real account and sends nothing.
 */
export function assertMainnetConfirmed(network: Network, dryRun: boolean, confirm: string | undefined): void {
  if (network !== "mainnet" || dryRun) return;
  if ((confirm ?? "").trim().toLowerCase() === MAINNET_CONFIRM_VALUE) return;
  throw new Error(
    "NETWORK=mainnet with DRY_RUN=false sends real orders against real margin on SomniaX. " +
      `Set MAINNET_CONFIRM=${MAINNET_CONFIRM_VALUE} to confirm, or DRY_RUN=true to watch without trading.`,
  );
}

/**
 * Read and validate the environment.
 *
 * Mainnet runs dry unless MAINNET_CONFIRM=yes is set as well as DRY_RUN=false
 * (see {@link assertMainnetConfirmed}).
 */
export function loadConfig(): PerpConfig {
  loadEnv();
  const network = resolvePerpNetwork(process.env.NETWORK);
  const ep = ENDPOINTS[network];
  const dryRun = envBool("DRY_RUN", true);
  assertMainnetConfirmed(network, dryRun, process.env.MAINNET_CONFIRM);
  const pk = (process.env.PRIVATE_KEY ?? "").trim();
  const registry = (process.env.OPERATOR_PERMISSIONS_REGISTRY ?? "").trim();
  const ownerRaw = (process.env.OWNER_ADDRESS ?? "").trim();
  if (ownerRaw && !isAddress(ownerRaw)) {
    throw new Error(
      `OWNER_ADDRESS="${ownerRaw}" is not an address. It should be your SomniaX account (0x followed by 40 hex characters), ` +
        "or blank to trade this key's own account.",
    );
  }

  return {
    network,
    chainId: Math.trunc(envNum("CHAIN_ID", ep.chainId)),
    rpcUrl: process.env.RPC_URL ?? ep.rpc,
    wsRpcUrl: process.env.WS_RPC_URL ?? ep.ws,
    indexerUrl: process.env.INDEXER_URL ?? ep.indexer,
    operatorRegistry: (registry || OPERATOR_REGISTRY[network]) as `0x${string}`,
    symbol: (process.env.PERP_SYMBOL ?? "").trim(),
    privateKey: pk ? (pk as `0x${string}`) : undefined,
    owner: ownerRaw ? getAddress(ownerRaw) : undefined,
    dryRun,
  };
}

/** The gas coin's symbol: SOMI on mainnet, STT on the testnet. */
export function gasSymbol(cfg: Pick<PerpConfig, "network">): "SOMI" | "STT" {
  return cfg.network === "mainnet" ? "SOMI" : "STT";
}

/** The viem chain for this config. */
export function makeChain(cfg: PerpConfig): Chain {
  return defineChain({
    id: cfg.chainId,
    name: `somnia-${cfg.chainId}`,
    nativeCurrency:
      gasSymbol(cfg) === "SOMI"
        ? { name: "Somnia", symbol: "SOMI", decimals: 18 }
        : { name: "Somnia Test Token", symbol: "STT", decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl], webSocket: [cfg.wsRpcUrl] } },
  });
}
