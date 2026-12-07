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
// It puts the pool in manual vault mode, tops the pool's vault up to the
// working capital you ask for, and grants the operator the place + cancel
// selectors. Each step checks the chain first, so a rerun only finishes
// what an earlier run left undone. After this, run
// your bot with PRIVATE_KEY=<operator key> and OWNER_ADDRESS=<fund address>.
import "dotenv/config";
import { formatUnits, getAddress, parseAbi, parseUnits } from "viem";
import { createChainContext, closeMarkets, requireSpotMarket, checkKnownPool, Pool, setManualVaultMode, depositVault, depositNativeVault, grantOperator, isOperatorAuthorized, readWithdrawableBalance, OPERATOR_SELECTOR, SPOT_POOL_ABI } from "@somnibot-kit/core";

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
  const listed = checkKnownPool(fund.net.name, meta.symbol, meta.pool);
  if (listed === "unlisted" && !pinned) {
    await closeMarkets(fund.markets);
    throw new Error(
      `${meta.symbol} -> ${meta.pool} is not one of this kit's known pools on ${fund.net.name}. Check it at ` +
        `${fund.net.explorer}/address/${meta.pool}, then rerun with OP_POOL=${meta.pool}; nothing was signed.`,
    );
  }
  // A known pool loads through the market row; an unlisted one you pinned with
  // OP_POOL loads by that address. Both are checked on chain against the
  // SpotPoolRegistry and the token contracts, and must be the pair asked for.
  const p = listed === "known" ? await Pool.fromMarket(fund, meta) : await Pool.fromAddress(fund, meta.pool);
  if (p.symbol !== meta.symbol || p.address !== meta.pool) {
    throw new Error(`${meta.pool} is ${p.symbol} on chain, not ${meta.symbol}; nothing was signed.`);
  }
  // Pool.fromMarket has already checked the pool against the SpotPoolRegistry
  // and its tokens, symbols and decimals against the token contracts.
  const registry = await fund.publicClient.readContract({ address: meta.pool, abi: POOL_REGISTRY_ABI, functionName: "getOperatorPermissionsRegistry" });
  if (getAddress(registry) !== getAddress(fund.net.operatorRegistry)) {
    throw new Error(`${meta.pool} uses operator registry ${registry}, not ${fund.net.operatorRegistry}; nothing was signed.`);
  }
  console.log(`owner(fund)=${owner} operator=${operator} market=${meta.symbol} (${fund.net.name})`);
  console.log(`pool=${meta.pool}  ${fund.net.explorer}/address/${meta.pool}`);

  // Each step reads the chain first and does only what is still missing.
  // OP_DEPOSIT_USDSO / OP_DEPOSIT_BASE are the vault balances to reach, not
  // amounts to add: a rerun tops up only the difference. A deposit that was
  // sent but has not settled is not in the vault balance yet, so the script
  // refuses to start while the fund key has unconfirmed transactions; wait for
  // them to settle, then rerun.
  const [latestNonce, pendingNonce] = await Promise.all([
    fund.publicClient.getTransactionCount({ address: owner, blockTag: "latest" }),
    fund.publicClient.getTransactionCount({ address: owner, blockTag: "pending" }),
  ]);
  if (pendingNonce > latestNonce) {
    await closeMarkets(fund.markets);
    throw new Error(
      `${owner} has ${pendingNonce - latestNonce} unconfirmed transaction(s); wait for them to settle, then rerun. Nothing was signed.`,
    );
  }
  const quoteTarget = parseUnits(process.env.OP_DEPOSIT_USDSO ?? "0", p.quoteDecimals);
  const baseTarget = parseUnits(process.env.OP_DEPOSIT_BASE ?? "0", p.baseDecimals);
  const state = async () => {
    const [manual, quoteVault, baseVault, place, cancel] = await Promise.all([
      fund.publicClient.readContract({ address: meta.pool, abi: SPOT_POOL_ABI, functionName: "getManualVaultMode", args: [owner] }),
      readWithdrawableBalance(fund.publicClient, meta.pool, owner, p.params.quoteToken),
      readWithdrawableBalance(fund.publicClient, meta.pool, owner, p.params.baseToken),
      isOperatorAuthorized(fund.publicClient, meta.pool, owner, operator, OPERATOR_SELECTOR.placeOrderFor as `0x${string}`),
      isOperatorAuthorized(fund.publicClient, meta.pool, owner, operator, OPERATOR_SELECTOR.cancelOrderFor as `0x${string}`),
    ]);
    return { manual, quoteVault, baseVault, place, cancel };
  };
  const show = (label: string, st: Awaited<ReturnType<typeof state>>) =>
    console.log(
      `${label}: manualVault=${st.manual} vault quote=${formatUnits(st.quoteVault, p.quoteDecimals)} ` +
        `base=${formatUnits(st.baseVault, p.baseDecimals)} placeOrderFor=${st.place} cancelOrderFor=${st.cancel}`,
    );

  const before = await state();
  show("before", before);
  const done: string[] = [];
  try {
    if (!before.manual) {
      console.log("→ setManualVaultMode(true):", await setManualVaultMode(fund, meta.pool, true));
      done.push("manual vault mode");
    }
    if (before.quoteVault < quoteTarget) {
      const add = quoteTarget - before.quoteVault;
      console.log(`→ deposit ${formatUnits(add, p.quoteDecimals)} USDso:`, await depositVault(fund, meta.pool, p.params.quoteToken, add));
      done.push("quote deposit");
    }
    if (before.baseVault < baseTarget) {
      const add = baseTarget - before.baseVault;
      // A native base (SOMI, STT) goes in as value through depositNative.
      const hash = p.baseIsNative
        ? await depositNativeVault(fund, meta.pool, add)
        : await depositVault(fund, meta.pool, p.params.baseToken, add);
      console.log(`→ deposit ${formatUnits(add, p.baseDecimals)} ${meta.symbol.split(":")[0]}:`, hash);
      done.push("base deposit");
    }
    if (!before.place || !before.cancel) {
      console.log("→ grantOperator (placeOrderFor + cancelOrderFor):", await grantOperator(fund, meta.pool, operator));
      done.push("operator grant");
    }
  } catch (e) {
    console.error(`stopped after: ${done.join(", ") || "nothing"}. Rerun the same command; it checks the chain and does only what is missing.`);
    await closeMarkets(fund.markets);
    throw e;
  }

  const after = await state();
  show("after ", after);
  await closeMarkets(fund.markets);
  // Ready only when every part is in place: manual vault mode, both vault
  // targets and both grants.
  const missing = [
    !after.manual && "manual vault mode",
    after.quoteVault < quoteTarget && `vault quote below ${formatUnits(quoteTarget, p.quoteDecimals)}`,
    after.baseVault < baseTarget && `vault base below ${formatUnits(baseTarget, p.baseDecimals)}`,
    !after.place && "placeOrderFor grant",
    !after.cancel && "cancelOrderFor grant",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`setup is not complete on ${meta.pool}: ${missing.join(", ")}. Rerun the same command.`);
  }
  console.log(`Now run your bot with:  PRIVATE_KEY=<operator key>  OWNER_ADDRESS=${owner}`);
  console.log(`Revoke later with grantOperator(..., false) or setOperatorApprovalForPool(..., false).`);
}
main().catch((e) => { console.error(String(e).slice(0, 300)); process.exit(1); });
