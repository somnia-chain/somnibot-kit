/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Read-only setup check: prints your wallet address, gas + token balances, and
// top of book for every spot market on the active network (listed by the
// markets SDK). Sends no transactions.
//
//   NETWORK=testnet npx tsx scripts/doctor.ts   (Somnia Tokyo testnet)
//   NETWORK=mainnet npx tsx scripts/doctor.ts   (Somnia Tokyo)
//
import { config as dotenv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.env") });

const { createChainContext, closeMarkets, spotMarkets, Pool, ERC20_ABI, SDK_WRITE_ENVELOPE_WEI, formatUnits } = await import("@somnibot-kit/core").then(async (m) => ({
  ...m,
  formatUnits: (await import("viem")).formatUnits,
}));

async function main(): Promise<void> {
  const ctx = createChainContext();
  const native = await ctx.publicClient.getBalance({ address: ctx.account.address });
  console.log(`\nnetwork : ${ctx.net.name} (chain ${ctx.net.chainId})`);
  console.log(`wallet  : ${ctx.account.address}`);
  console.log(`gas     : ${formatUnits(native, 18)} ${ctx.net.nativeSymbol}`);
  if (native < SDK_WRITE_ENVELOPE_WEI) {
    console.log(
      `  ! below ${formatUnits(SDK_WRITE_ENVELOPE_WEI, 18)} ${ctx.net.nativeSymbol}: the node will not accept an order ` +
        "until the wallet covers the 10M gas x 60 gwei ceiling (unused gas is not charged)",
    );
  }
  console.log("");

  for (const { symbol } of await spotMarkets(ctx.markets)) {
    try {
      const pool = await Pool.load(ctx, symbol);
      const { bestBid, bestAsk } = await pool.topOfBook();
      const quoteBal = await ctx.publicClient.readContract({
        address: pool.params.quoteToken, abi: ERC20_ABI, functionName: "balanceOf", args: [ctx.account.address],
      });
      let baseBal: bigint;
      if (pool.baseIsNative) baseBal = native;
      else baseBal = await ctx.publicClient.readContract({
        address: pool.params.baseToken, abi: ERC20_ABI, functionName: "balanceOf", args: [ctx.account.address],
      });
      const bidS = bestBid !== undefined ? bestBid.toFixed(6) : "—";
      const askS = bestAsk !== undefined ? bestAsk.toFixed(6) : "—";
      console.log(
        `${symbol.padEnd(14)} book[bid=${bidS} ask=${askS}] ` +
        `tick=${pool.tick} lot=${pool.lot} minQty=${pool.minQty} | ` +
        `wallet base=${Number(formatUnits(baseBal, pool.baseDecimals)).toFixed(6)} ` +
        `quote(USDso)=${Number(formatUnits(quoteBal, pool.quoteDecimals)).toFixed(4)} ` +
        `vaultBase=${(await pool.vaultBase()).toFixed(6)}`,
      );
    } catch (err) {
      console.log(`${symbol.padEnd(14)} ERROR: ${(err as Error).message.slice(0, 90)}`);
    }
  }
  console.log();
  await closeMarkets(ctx.markets);
}

main().catch((e) => { console.error(e); process.exit(1); });
