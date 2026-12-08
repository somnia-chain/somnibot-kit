/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Read-only EC preflight: venue scope, live markets, books, and wallet balances.
// Sends no transactions.
//
//   NETWORK=testnet npm run ec:doctor

import { config as dotenv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, formatUnits, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

dotenv({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.env") });

const {
  createExchange,
  loadConfig,
  shutdown,
  resolveVenue,
  activeMarkets,
  marketOnchain,
  isTradable,
  outcomeSymbols,
  snapshot,
  MARKET_STATUS,
  toHuman,
  venueOf,
  operatorOf,
  endpointProblems,
  redactUrl,
  defaultEndpoints,
  DEPLOYMENTS,
} = await import("@somnibot-kit/ec-core");

const statusName = (s: number) =>
  Object.keys(MARKET_STATUS).find((k) => MARKET_STATUS[k as keyof typeof MARKET_STATUS] === s) ?? String(s);

function describeScope(scope: { venueId?: string; operatorId?: number }): string {
  if (scope.venueId) return scope.venueId;
  if (scope.operatorId !== undefined) return `operatorId=${scope.operatorId}`;
  return "(all binary on deployment)";
}

/** An endpoint for printing: credentials redacted, and whether it is the built-in one. */
const endpoint = (url: string, builtIn: string) => `${redactUrl(url)} (${url === builtIn ? "default" : "override"})`;

let failures = 0;
const fail = (label: string, msg: string) => {
  failures++;
  console.log(`${label.padEnd(10)}: ERROR ${msg}`);
};

async function printWallet(
  label: string,
  pkEnv: string | undefined,
  ctx: Awaited<ReturnType<typeof createExchange>>,
): Promise<void> {
  const pk = (pkEnv ?? "").trim();
  if (!pk) {
    console.log(`${label.padEnd(12)} (not set)`);
    return;
  }
  const normalized = pk.startsWith("0x") ? pk : `0x${pk}`;
  const addr = privateKeyToAccount(normalized as `0x${string}`).address;
  const pc = ctx.exchange.client.getViemClient();
  const native = await pc.getBalance({ address: addr });
  const { config } = ctx;
  const collateral = config.addresses.collateral ?? config.addresses.testUsdc;
  let collateralHuman = "—";
  if (collateral) {
    const bal = await ctx.exchange.client.getErc20Balance(collateral, addr);
    collateralHuman = toHuman(bal, config.decimals).toFixed(4);
  }
  console.log(
    `${label.padEnd(12)} ${addr} · gas ${formatUnits(native, 18)} · collateral ${collateralHuman}`,
  );
}

/**
 * Address overrides from .env, each checked for code on this chain, and the
 * collateral's own decimals against DECIMALS. A COLLATERAL or DECIMALS left
 * over from the old networks would otherwise price every order and balance on
 * the wrong token or scale.
 */
async function checkAddresses(cfg: ReturnType<typeof loadConfig>): Promise<void> {
  const pc = createPublicClient({ transport: http(cfg.rpcUrl, { timeout: 20_000, retryCount: 1 }) });
  const defaults = DEPLOYMENTS[cfg.network].addresses as Record<string, string | undefined>;
  const current = cfg.addresses as Record<string, string | undefined>;
  const overridden = Object.keys(current).filter(
    (k) => typeof current[k] === "string" && current[k]!.toLowerCase() !== (defaults[k] ?? "").toLowerCase(),
  );
  if (overridden.length === 0) console.log("addresses : SDK defaults for this network (no overrides)");
  for (const key of overridden) {
    const addr = current[key] as `0x${string}`;
    const code = await pc.getCode({ address: addr }).catch(() => undefined);
    if (!code || code === "0x") fail("addresses", `${key} override ${addr} has no code on chain ${cfg.chainId}`);
    else console.log(`addresses : ${key} override ${addr} (has code)`);
  }
  const collateral = cfg.addresses.collateral ?? cfg.addresses.testUsdc;
  if (!collateral) return;
  const erc20 = parseAbi(["function decimals() view returns (uint8)", "function symbol() view returns (string)"]);
  try {
    const [decimals, symbol] = await Promise.all([
      pc.readContract({ address: collateral, abi: erc20, functionName: "decimals" }),
      pc.readContract({ address: collateral, abi: erc20, functionName: "symbol" }),
    ]);
    if (Number(decimals) !== cfg.decimals) {
      fail("collateral", `${symbol} ${collateral} has ${decimals} decimals, but the kit uses ${cfg.decimals} (DECIMALS)`);
    } else {
      console.log(`collateral: ${symbol} ${collateral} (${decimals} decimals)`);
    }
  } catch (e) {
    fail("collateral", `${collateral} could not be read: ${(e as Error).message.split("\n")[0]}`);
  }
}

/**
 * Every venue the live binary markets sit on, in full, whatever VENUE_ID says.
 * A stale VENUE_ID scopes the rest of the report to nothing; this is where the
 * replacement id is.
 */
function printLiveVenues(all: Record<string, unknown>, venueId?: string): void {
  const live = Object.values(all).filter(
    (m) => (m as { type?: string }).type === "binary" && (m as { active?: boolean }).active,
  ) as Parameters<typeof venueOf>[0][];
  const byVenue = new Map<string, { operatorId: number | null; count: number }>();
  for (const m of live) {
    const v = String(venueOf(m) ?? "(none)").toLowerCase();
    const row = byVenue.get(v) ?? { operatorId: operatorOf(m), count: 0 };
    row.count++;
    byVenue.set(v, row);
  }
  if (byVenue.size === 0) console.log("live venues: none (the indexer lists no active binary market)");
  for (const [v, row] of byVenue) {
    const mark = venueId && v === venueId.toLowerCase() ? "  <- VENUE_ID" : "";
    console.log(`live venue: ${v} · operatorId ${row.operatorId ?? "?"} · ${row.count} active market(s)${mark}`);
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const builtIn = defaultEndpoints(cfg.network);

  console.log(`\nnetwork   : ${cfg.network} (chain ${cfg.chainId})`);
  const chainProblems = await endpointProblems(cfg);
  if (chainProblems.length) {
    for (const p of chainProblems) console.log(`chain     : ERROR ${p}`);
    console.log(
      "hint      : Event Contracts run on Somnia Tokyo (testnet 50383, mainnet 50321). Unset RPC_URL and " +
        "WS_RPC_URL to use the defaults, or point both at a Somnia Tokyo node.",
    );
    process.exit(1);
  }
  console.log(`rpc       : ${endpoint(cfg.rpcUrl, builtIn.rpcUrl)}, on chain ${cfg.chainId}`);
  console.log(`ws        : ${endpoint(cfg.wsRpcUrl, builtIn.wsRpcUrl)}, on chain ${cfg.chainId}`);
  await checkAddresses(cfg);

  const ctx = createExchange({ withSigner: false });
  const all = await ctx.exchange.loadMarkets(true);

  console.log(`indexer   : ${endpoint(cfg.indexerUrl, builtIn.indexerUrl)}`);
  console.log(`priceFeed : ${cfg.priceFeed ? endpoint(cfg.priceFeed.url, builtIn.priceFeedUrl) : "(none)"}`);
  console.log(`dryRun    : ${cfg.dryRun} (doctor ignores this)`);
  console.log(
    `book grid : decimals=${cfg.decimals} tick=${cfg.tick.toString()} lot=${cfg.lot.toString()} ` +
      `(MM_TICK/MM_LOT overrides)`,
  );
  console.log(`venue env : ${cfg.venueId ?? "(unset — may infer or error on multi-venue)"}`);
  printLiveVenues(all as Record<string, unknown>, cfg.venueId);

  let resolved: Awaited<ReturnType<typeof resolveVenue>>;
  try {
    resolved = await resolveVenue(ctx);
  } catch (e) {
    console.log(`\nvenue     : ERROR — ${(e as Error).message}`);
    await shutdown(ctx);
    process.exit(1);
  }

  console.log(
    `\nvenue     : ${describeScope(resolved.scope)} · source=${resolved.source} · scoped active=${resolved.markets}`,
  );

  await printWallet("PRIVATE_KEY", process.env.PRIVATE_KEY, ctx);
  await printWallet("TAKER_KEY", process.env.TAKER_PRIVATE_KEY, ctx);

  const markets = await activeMarkets(ctx, { max: 12, scope: resolved.scope });
  console.log(`\nmarkets   : showing up to ${markets.length} scoped row(s)\n`);

  const nowSec = Math.floor(Date.now() / 1000);
  for (const m of markets) {
    // One slow read is a row's problem, not the report's: say so and go on.
    let onchain: Awaited<ReturnType<typeof marketOnchain>>;
    try {
      onchain = await marketOnchain(ctx, m);
    } catch (e) {
      console.log(`${m.symbol.padEnd(28)} (on-chain read failed: ${((e as Error).message.split("\n")[0] ?? "").slice(0, 80)})`);
      continue;
    }
    if (!onchain) {
      console.log(`${m.symbol.padEnd(28)} (no on-chain snapshot)`);
      continue;
    }
    const left = Number(onchain.expiry) - nowSec;
    const leftS = left > 0 ? `${Math.round(left / 60)}m` : "expired";
    const tradable = isTradable(onchain) ? "Trading" : statusName(onchain.status);
    const { yes } = outcomeSymbols(m);
    let book = "book[—]";
    try {
      const snap = await snapshot(ctx, yes, 3);
      const bid = snap.bestYesBid?.toFixed(3) ?? "—";
      const ask = snap.bestYesAsk?.toFixed(3) ?? "—";
      book = `YES bid=${bid} ask=${ask}`;
    } catch (e) {
      book = `book ERROR: ${(e as Error).message.slice(0, 60)}`;
    }
    console.log(`${m.symbol.padEnd(28)} ${tradable.padEnd(10)} ttl=${leftS.padEnd(8)} ${book}`);
  }

  if (markets.length === 0) {
    console.log(
      "\nhint      : if scoped active=0 but a live venue is listed above, set VENUE_ID to it " +
        "(see docs/event-contracts.md).",
    );
  }

  console.log();
  await shutdown(ctx);
  if (failures > 0) {
    console.log(`${failures} check(s) failed; see the ERROR lines above.`);
    process.exit(1);
  }
}

// Exit explicitly. `shutdown()` races the exchange's close against a 3s timeout,
// so a websocket that outlives it keeps the event loop alive and the doctor
// never returns — with its whole report already printed. Same hang as
// scripts/ec-test/post-check.ts had.
main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
