/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Check that RPC_URL and WS_RPC_URL are on the network NETWORK selects.
//
// Event Contracts moved from chains 50312 and 5031 to Somnia Tokyo, so an
// endpoint left over in a .env from before would point a bot at the old
// network while its addresses are Somnia Tokyo's. The markets SDK does not
// catch that: its own chain check only refuses a retired genesis of the same
// chain id. So every ec-* bot asks both endpoints before it starts, and
// `npm run ec:doctor` prints the same answers.

import { createPublicClient, http, webSocket } from "viem";
import type { EcConfig } from "./config.js";

/**
 * An endpoint URL with anything that may be a credential left out: the user
 * part, the path and the query. Providers put API keys in all three, and the
 * doctor's output gets pasted into chats and issues.
 */
export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const hidden = (url.pathname && url.pathname !== "/") || url.search || url.username ? "/..." : "";
    return `${url.protocol}//${url.host}${hidden}`;
  } catch {
    return "(not a URL)";
  }
}

/** Settle `p`, or reject after `ms` with a message that says so. */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([p, expiry]).finally(() => clearTimeout(timer));
}

const firstLine = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0];

/**
 * What is wrong with the configured endpoints, one line each; empty when both
 * answer with the network's chain id. URLs in the lines are redacted.
 *
 * Each probe has a hard deadline covering the connection too: a WebSocket
 * that accepts TCP and never completes the upgrade would otherwise leave the
 * probe pending for good.
 */
export async function endpointProblems(
  cfg: Pick<EcConfig, "chainId" | "rpcUrl" | "wsRpcUrl">,
  timeoutMs = 20_000,
): Promise<string[]> {
  const probes: Array<[string, string, () => Promise<number>]> = [
    [
      "RPC_URL",
      cfg.rpcUrl,
      () =>
        createPublicClient({ transport: http(cfg.rpcUrl, { timeout: timeoutMs, retryCount: 1 }) }).getChainId(),
    ],
    [
      "WS_RPC_URL",
      cfg.wsRpcUrl,
      async () => {
        const client = createPublicClient({
          transport: webSocket(cfg.wsRpcUrl, { timeout: timeoutMs, retryCount: 0, reconnect: false }),
        });
        try {
          return await client.getChainId();
        } finally {
          // On a socket that never opened this stays pending; the caller's
          // deadline has already moved on, and a failed check ends the process.
          void client.transport
            .getRpcClient()
            .then((c) => c.close())
            .catch(() => undefined);
        }
      },
    ],
  ];
  const problems: string[] = [];
  for (const [name, url, read] of probes) {
    try {
      const id = await withDeadline(read(), timeoutMs);
      if (id !== cfg.chainId) problems.push(`${name} ${redactUrl(url)} is on chain ${id}, not ${cfg.chainId}`);
    } catch (e) {
      problems.push(`${name} ${redactUrl(url)} did not answer: ${firstLine(e)}`);
    }
  }
  return problems;
}

/**
 * Throw unless both endpoints are on the network's chain. Every ec-* bot calls
 * it once at startup, so a launch that skips `npm run ec:doctor` (a Railway
 * deploy, say) still refuses a leftover endpoint before reading or sending.
 */
export async function assertEndpoints(
  cfg: Pick<EcConfig, "network" | "chainId" | "rpcUrl" | "wsRpcUrl">,
  timeoutMs = 20_000,
): Promise<void> {
  const problems = await endpointProblems(cfg, timeoutMs);
  if (problems.length === 0) return;
  throw new Error(
    `${problems.join("; ")}. NETWORK=${cfg.network} is chain ${cfg.chainId}: Event Contracts run on Somnia Tokyo ` +
      "(testnet 50383, mainnet 50321). Unset RPC_URL and WS_RPC_URL to use the defaults, or point both at a " +
      "Somnia Tokyo node; npm run ec:doctor shows the details.",
  );
}
