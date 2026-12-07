/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Chain clients. One place to build the markets SDK and the viem clients for
// the active network from a private key. Don't construct clients elsewhere:
// pass this ChainContext around.
//
// The SDK does market discovery, books, candles and own-account orders. The
// viem clients do what the SDK does not: the `…For` writes of split-key
// trading (operator.ts), ERC-20 and vault reads.

import { DEFAULT_FEES, SomniaMarkets } from "@somnia-chain/markets-sdk";
import {
  createPublicClient,
  createWalletClient,
  http,
  type PublicClient,
  type WalletClient,
  type Account,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getNetwork, toViemChain, type NetworkConfig } from "./config/networks.js";

/**
 * The gas ceiling the markets SDK signs every write with: it never estimates,
 * and its own constant is not exported from the package root.
 */
export const SDK_WRITE_GAS = 10_000_000n;

/**
 * The native balance a wallet must hold before the SDK can submit a write:
 * Somnia's mempool admits a transaction only when gas ceiling × fee ceiling is
 * funded (0.6 SOMI or STT at the SDK defaults). Unused gas is not charged.
 */
export const SDK_WRITE_ENVELOPE_WEI = SDK_WRITE_GAS * DEFAULT_FEES.maxFeePerGas;

/** When each context last passed the endpoint check (ms). */
const verifiedEndpoints = new WeakMap<ChainContext, number>();
/** A passed check holds this long; SDK work after that checks again. */
const ENDPOINT_CHECK_TTL_MS = 30_000;

/**
 * With RPC_URL and WS_RPC_URL overridden, check (again every 30 s) that the two
 * name the same chain state: both report the network's chain id, and WS has
 * the HTTP head's hash at the same height. The kit's own reads (open
 * orders, balances) go over RPC_URL while the markets SDK reads and sends over
 * WS_RPC_URL, so two nodes on different forks would let a cancel land where the
 * kit does not look. On the default endpoints this is a no-op.
 */
export async function verifyEndpoints(ctx: ChainContext): Promise<void> {
  const last = verifiedEndpoints.get(ctx);
  if (last !== undefined && Date.now() - last < ENDPOINT_CHECK_TTL_MS) return;
  const { http: customHttp, ws: customWs } = endpointOverrides(ctx.net);
  if (customHttp !== customWs) {
    throw new Error(
      `Set RPC_URL and WS_RPC_URL together for the markets SDK (now ${customHttp ? "only RPC_URL" : "only WS_RPC_URL"} ` +
        "is set): it reads and sends over WS_RPC_URL while the kit reads over RPC_URL, and both must name the same " +
        "node. Work over RPC_URL alone (session-key orders, cleanup by POOL) does not need this.",
    );
  }
  if (customHttp && customWs) {
    const ws = ctx.markets.client.getViemClient();
    const [httpId, wsId] = await Promise.all([ctx.publicClient.getChainId(), ws.getChainId()]);
    if (httpId !== ctx.net.chainId || wsId !== ctx.net.chainId) {
      throw new Error(
        `RPC_URL reports chain ${httpId} and WS_RPC_URL chain ${wsId}; NETWORK=${ctx.net.name} is chain ${ctx.net.chainId}.`,
      );
    }
    // Compare the current state: the HTTP head against the WS block at the same
    // height. A block both share further back would not show a fork after it.
    // WS gets a moment to reach that height; if it does not, refuse.
    const head = await ctx.publicClient.getBlock();
    let wsHash: string | undefined;
    for (let attempt = 0; attempt < 5 && wsHash === undefined; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 400));
      try {
        wsHash = (await ws.getBlock({ blockNumber: head.number })).hash ?? undefined;
      } catch {
        // not there yet
      }
    }
    if (wsHash === undefined) {
      throw new Error(`WS_RPC_URL did not reach RPC_URL's head block ${head.number}; point both at one node.`);
    }
    if (wsHash !== head.hash) {
      throw new Error(`RPC_URL and WS_RPC_URL disagree on block ${head.number} (${head.hash} vs ${wsHash}); point both at one node.`);
    }
  }
  verifiedEndpoints.set(ctx, Date.now());
}

export interface ChainContext {
  net: NetworkConfig;
  account: Account;
  publicClient: PublicClient;
  walletClient: WalletClient;
  /**
   * The markets SDK on this network. With an owner set it is read-only for the
   * owner's account (reads land on the account, writes go through the `…For`
   * path); otherwise it signs with `account`.
   */
  markets: SomniaMarkets;
  /**
   * Split-key / session-key mode. When set (via OWNER_ADDRESS), `account` is the
   * OPERATOR key and orders are placed on behalf of this owner via placeOrderFor.
   * The operator can never move funds. See docs/session-keys.md.
   */
  owner?: `0x${string}`;
}

/**
 * Which endpoints the network config overrides. Only RPC_URL overridden is the
 * HTTP-only case: the kit's own reads and writes go to that node, and work
 * that needs the markets SDK's socket is refused (verifyEndpoints).
 */
export function endpointOverrides(net: NetworkConfig): { http: boolean; ws: boolean } {
  const d = net.sdkChain.rpcUrls.default;
  return { http: net.rpcUrl !== d.http[0], ws: net.wsRpcUrl !== d.webSocket?.[0] };
}

export function createChainContext(privateKey?: string): ChainContext {
  const net = getNetwork();
  const key = privateKey ?? process.env.PRIVATE_KEY;
  if (!key) throw new Error("Set PRIVATE_KEY (env) or pass one to createChainContext().");
  // The kit signs and sends its own transactions over RPC_URL. With only
  // WS_RPC_URL set they would go to the default public node instead of the
  // override, so that configuration is refused before anything is signed.
  const overrides = endpointOverrides(net);
  if (overrides.ws && !overrides.http) {
    throw new Error(
      "WS_RPC_URL is set without RPC_URL: the kit's own transactions would go to the default public node. " +
        "Set RPC_URL to the same node, or unset WS_RPC_URL.",
    );
  }

  const pk = key.startsWith("0x") ? (key as `0x${string}`) : (`0x${key}` as `0x${string}`);
  const account = privateKeyToAccount(pk);
  const chain = toViemChain(net);

  const publicClient = createPublicClient({ chain, transport: http(net.rpcUrl) });
  const walletClient = createWalletClient({ account, chain, transport: http(net.rpcUrl) });

  const ownerRaw = process.env.OWNER_ADDRESS?.trim();
  const owner = ownerRaw ? (ownerRaw as `0x${string}`) : undefined;

  const base = { chain, indexerUrl: net.indexerUrl, wsRpcUrl: net.wsRpcUrl, addresses: net.addresses };
  const markets = owner ? new SomniaMarkets({ ...base, account: owner }) : new SomniaMarkets({ ...base, privateKey: pk });

  return { net, account, publicClient, walletClient, markets, owner };
}

/**
 * A read-only markets SDK on the active network, for scripts that need no key
 * (market lists, books, candles).
 */
export function createReadOnlyMarkets(net: NetworkConfig = getNetwork()): SomniaMarkets {
  return new SomniaMarkets({
    chain: toViemChain(net),
    indexerUrl: net.indexerUrl,
    wsRpcUrl: net.wsRpcUrl,
    addresses: net.addresses,
  });
}

/**
 * Close the SDK's chain socket so a script can exit. Strategies that end with
 * process.exit need not call it; a one-shot script that returns does.
 */
export async function closeMarkets(markets: SomniaMarkets, timeoutMs = 3_000): Promise<void> {
  try {
    await Promise.race([
      Promise.resolve((markets as { close?: () => unknown }).close?.()),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  } catch {
    // A close that fails is not worth failing a run over.
  }
}
