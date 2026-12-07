/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// One-time owner setup for session-key trading, run with your FUND key.
//
//   PRIVATE_KEY=<fund key>  OPERATOR_ADDRESS=0x<hot bot key address>  [OP_POOL=0x<expected pool>] \
//   OP_SYMBOL=USDC.e:USDso  OP_DEPOSIT_USDSO=50  [OP_DEPOSIT_BASE=0] \
//   npx tsx scripts/operator-setup.ts
//
// It puts the pool in manual vault mode, deposits working capital into the pool's
// vault, and grants the operator the place + cancel selectors. After this, run
// your bot with PRIVATE_KEY=<operator key> and OWNER_ADDRESS=<fund address>.
import "dotenv/config";
import { getAddress, parseAbi, parseUnits } from "viem";
import { createChainContext, closeMarkets, requireSpotMarket, checkKnownPool, Pool, setManualVaultMode, depositVault, grantOperator, isOperatorAuthorized, OPERATOR_SELECTOR } from "@somnibot-kit/core";

const POOL_REGISTRY_ABI = parseAbi(["function getOperatorPermissionsRegistry() view returns (address)"]);

async function main() {
  const operator = process.env.OPERATOR_ADDRESS as `0x${string}` | undefined;
  if (!operator) throw new Error("Set OPERATOR_ADDRESS to the hot bot key's address.");

  const fund = createChainContext(process.env.PRIVATE_KEY); // fund/owner key
  const symbol = process.env.OP_SYMBOL ?? "USDC.e:USDso";
  const owner = fund.account.address;

  // Resolve the market ONCE and sign every step against that one pool. The
  // pool's identity comes from outside the indexer: either the kit's known
  // pools (config/pools.ts) or an OP_POOL you set after checking the address
  // yourself. A pool that is neither is refused before the fund key signs.
  // The chain checks below then confirm the pool's tokens and registry.
  const meta = await requireSpotMarket(fund.markets, symbol);
  const pinned = process.env.OP_POOL?.trim();
  if (pinned && getAddress(pinned) !== meta.pool) {
    throw new Error(`OP_POOL=${pinned} but ${symbol} resolves to ${meta.pool} on ${fund.net.name}; nothing was signed.`);
  }
  if (checkKnownPool(fund.net.name, meta.symbol, meta.pool) === "unlisted" && !pinned) {
    await closeMarkets(fund.markets);
    throw new Error(
      `${meta.symbol} -> ${meta.pool} is not one of this kit's known pools on ${fund.net.name}. Check it at ` +
        `${fund.net.explorer}/address/${meta.pool}, then rerun with OP_POOL=${meta.pool}; nothing was signed.`,
    );
  }
  const p = await Pool.fromMarket(fund, meta);
  if (getAddress(p.params.baseToken) !== meta.baseToken || getAddress(p.params.quoteToken) !== meta.quoteToken) {
    throw new Error(`${meta.pool} trades ${p.params.baseToken}/${p.params.quoteToken}, not the listed ${meta.baseToken}/${meta.quoteToken}; nothing was signed.`);
  }
  const registry = await fund.publicClient.readContract({ address: meta.pool, abi: POOL_REGISTRY_ABI, functionName: "getOperatorPermissionsRegistry" });
  if (getAddress(registry) !== getAddress(fund.net.operatorRegistry)) {
    throw new Error(`${meta.pool} uses operator registry ${registry}, not ${fund.net.operatorRegistry}; nothing was signed.`);
  }
  console.log(`owner(fund)=${owner} operator=${operator} market=${meta.symbol} (${fund.net.name})`);
  console.log(`pool=${meta.pool}  ${fund.net.explorer}/address/${meta.pool}`);

  console.log("→ setManualVaultMode(true):", await setManualVaultMode(fund, meta.pool, true));

  const quoteAmt = Number(process.env.OP_DEPOSIT_USDSO ?? "0");
  if (quoteAmt > 0) console.log(`→ deposit ${quoteAmt} USDso:`, await depositVault(fund, meta.pool, p.params.quoteToken, parseUnits(String(quoteAmt), p.quoteDecimals)));

  const baseAmt = Number(process.env.OP_DEPOSIT_BASE ?? "0");
  if (baseAmt > 0 && !meta.baseIsNative) console.log(`→ deposit ${baseAmt} base:`, await depositVault(fund, meta.pool, p.params.baseToken, parseUnits(String(baseAmt), p.baseDecimals)));
  else if (baseAmt > 0) console.log("  (skip base deposit: native base, use depositNative separately)");

  console.log("→ grantOperator (placeOrderFor + cancelOrderFor):", await grantOperator(fund, meta.pool, operator));
  const authed = await Promise.all(
    [OPERATOR_SELECTOR.placeOrderFor, OPERATOR_SELECTOR.cancelOrderFor].map((sel) =>
      isOperatorAuthorized(fund.publicClient, meta.pool, owner, operator, sel as `0x${string}`),
    ),
  );
  console.log(`\noperator authorized: placeOrderFor=${authed[0]} cancelOrderFor=${authed[1]} on ${meta.pool}`);
  await closeMarkets(fund.markets);
  if (!authed.every(Boolean)) throw new Error("the grant did not take; check the pool and registry above before trading");
  console.log(`Now run your bot with:  PRIVATE_KEY=<operator key>  OWNER_ADDRESS=${owner}`);
  console.log(`Revoke later with grantOperator(..., false) or setOperatorApprovalForPool(..., false).`);
}
main().catch((e) => { console.error(String(e).slice(0, 300)); process.exit(1); });
