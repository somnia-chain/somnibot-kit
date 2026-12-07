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
// It puts the pool in manual vault mode, tops the pool's vault up to at least
// the working capital you ask for, checks both, and only then grants the
// operator the place + cancel selectors, so the operator cannot trade the
// vault while it is being funded. Each step checks the chain first, so a rerun
// only finishes what an earlier run left undone. If the operator can already
// trade the pool (a bot may be running), the script will not top up or switch
// vault mode unless OP_BOT_STOPPED=yes confirms no bot is trading it: fills
// during those changes would make the result meaningless. After this, run your bot with
// PRIVATE_KEY=<operator key> and OWNER_ADDRESS=<fund address>.
import "dotenv/config";
import { formatUnits, getAddress, parseAbi, parseUnits } from "viem";
import { createChainContext, closeMarkets, requireSpotMarket, checkKnownPool, Pool, setManualVaultMode, depositVault, depositNativeVault, grantOperator, isOperatorAuthorized, isPoolGrant, readWithdrawableBalance, revokeAllowance, ERC20_ABI, OPERATOR_SELECTOR, SPOT_POOL_ABI } from "@somnibot-kit/core";

const POOL_REGISTRY_ABI = parseAbi(["function getOperatorPermissionsRegistry() view returns (address)"]);

async function main() {
  // Every input is checked before anything is read or signed.
  const rawOperator = process.env.OPERATOR_ADDRESS?.trim();
  if (!rawOperator) throw new Error("Set OPERATOR_ADDRESS to the hot bot key's address.");
  let operator: `0x${string}`;
  try {
    operator = getAddress(rawOperator);
  } catch {
    throw new Error(`OPERATOR_ADDRESS=${rawOperator} is not an address; nothing was signed.`);
  }
  const targetOf = (name: string): string => {
    const raw = (process.env[name] ?? "0").trim() || "0";
    if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error(`${name}=${raw} is not a non-negative amount; nothing was signed.`);
    return raw;
  };
  const quoteRaw = targetOf("OP_DEPOSIT_USDSO");
  const baseRaw = targetOf("OP_DEPOSIT_BASE");
  const botStopped = process.env.OP_BOT_STOPPED?.trim().toLowerCase() === "yes";

  const fund = createChainContext(process.env.PRIVATE_KEY); // fund/owner key
  const symbol = process.env.OP_SYMBOL ?? "USDC.e:USDso";
  const owner = fund.account.address;
  if (getAddress(owner) === operator) {
    throw new Error("OPERATOR_ADDRESS is the fund key itself; use a separate hot key for the bot. Nothing was signed.");
  }

  // Resolve the market ONCE and sign every step against that one pool. The
  // pool's identity comes from outside the indexer: the kit's known pools
  // (config/pools.ts) or EXTRA_SPOT_POOLS, which you set after checking the
  // address yourself. A pool that is neither is refused before the fund key
  // signs. OP_POOL optionally pins the address you expect.
  const meta = await requireSpotMarket(fund.markets, symbol);
  const pinned = process.env.OP_POOL?.trim();
  if (pinned && getAddress(pinned) !== meta.pool) {
    throw new Error(`OP_POOL=${pinned} but ${symbol} resolves to ${meta.pool} on ${fund.net.name}; nothing was signed.`);
  }
  // A pool not in KNOWN_SPOT_POOLS must be in EXTRA_SPOT_POOLS, the list the
  // strategies read too, so the bot later trades the pool you approve here.
  if (checkKnownPool(fund.net.name, meta.symbol, meta.pool) === "unlisted") {
    await closeMarkets(fund.markets);
    throw new Error(
      `${meta.symbol} -> ${meta.pool} is not one of this kit's known pools on ${fund.net.name}. Check it at ` +
        `${fund.net.explorer}/address/${meta.pool}, then set EXTRA_SPOT_POOLS=${meta.symbol}=${meta.pool} for this ` +
        "setup and for the bot; nothing was signed.",
    );
  }
  // Checked on chain against the SpotPoolRegistry and the token contracts,
  // and it must be the pair asked for.
  const p = await Pool.fromMarket(fund, meta);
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
  // OP_DEPOSIT_USDSO / OP_DEPOSIT_BASE are the least each vault side should
  // hold, not amounts to add: a rerun tops up only the difference. A deposit
  // that was sent but has not settled is not in the vault balance yet, so the
  // script refuses to start while the fund key has unconfirmed transactions;
  // wait for them to settle, then rerun.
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
  // An amount finer than the token's decimals would be rounded; refuse it.
  const unitsOf = (name: string, raw: string, decimals: number): bigint => {
    if ((raw.split(".")[1] ?? "").length > decimals) {
      throw new Error(`${name}=${raw} has more than the token's ${decimals} decimals; nothing was signed.`);
    }
    return parseUnits(raw, decimals);
  };
  const quoteTarget = unitsOf("OP_DEPOSIT_USDSO", quoteRaw, p.quoteDecimals);
  const baseTarget = unitsOf("OP_DEPOSIT_BASE", baseRaw, p.baseDecimals);
  const state = async () => {
    const placeSel = OPERATOR_SELECTOR.placeOrderFor as `0x${string}`;
    const cancelSel = OPERATOR_SELECTOR.cancelOrderFor as `0x${string}`;
    // ERC-20 sides of the pool (a native base has no allowance).
    const erc20 = [p.params.quoteToken, ...(p.baseIsNative ? [] : [p.params.baseToken])];
    const [manual, quoteVault, baseVault, place, cancel, poolPlace, poolCancel, ownerOrders, allowances] = await Promise.all([
      fund.publicClient.readContract({ address: meta.pool, abi: SPOT_POOL_ABI, functionName: "getManualVaultMode", args: [owner] }),
      readWithdrawableBalance(fund.publicClient, meta.pool, owner, p.params.quoteToken),
      readWithdrawableBalance(fund.publicClient, meta.pool, owner, p.params.baseToken),
      isOperatorAuthorized(fund.publicClient, meta.pool, owner, operator, placeSel),
      isOperatorAuthorized(fund.publicClient, meta.pool, owner, operator, cancelSel),
      // The per-pool grant itself: an effective yes can also come from a
      // global grant, which the owner may revoke on its own later.
      isPoolGrant(fund, meta.pool, owner, operator, placeSel),
      isPoolGrant(fund, meta.pool, owner, operator, cancelSel),
      // The owner's resting orders, placed by any operator (or the owner):
      // a live sign that something is trading this vault.
      fund.publicClient.readContract({ address: meta.pool, abi: SPOT_POOL_ABI, functionName: "getOwnOpenOrders", account: owner }),
      // Allowance left to the pool, for example by an approval whose deposit
      // never ran. In manual vault mode the pool draws from the vault, not the
      // wallet, so setup clears it.
      Promise.all(
        erc20.map(async (token) => ({
          token,
          amount: await fund.publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: "allowance", args: [owner, meta.pool] }),
        })),
      ),
    ]);
    return { manual, quoteVault, baseVault, place, cancel, poolPlace, poolCancel, ownerOrders: ownerOrders.length, allowances };
  };
  const show = (label: string, st: Awaited<ReturnType<typeof state>>) =>
    console.log(
      `${label}: manualVault=${st.manual} vault quote=${formatUnits(st.quoteVault, p.quoteDecimals)} ` +
        `base=${formatUnits(st.baseVault, p.baseDecimals)} placeOrderFor=${st.place} cancelOrderFor=${st.cancel} ` +
        `(pool grant: place=${st.poolPlace} cancel=${st.poolCancel}) resting orders=${st.ownerOrders}`,
    );

  const before = await state();
  show("before", before);

  // While anything may be trading this vault (this operator can, or the owner
  // has resting orders, whoever placed them), changing the vault (a top-up, or
  // switching manual vault mode, which moves where fills settle) races it.
  // Such a change needs the owner's confirmation that no bot is trading.
  const maybeTrading = before.place || before.cancel || before.ownerOrders > 0;
  const refuseLive = async (what: string): Promise<never> => {
    await closeMarkets(fund.markets);
    throw new Error(
      `${what}, but something may be trading this vault (operator authorized: ${before.place || before.cancel}, ` +
        `resting orders: ${before.ownerOrders}). Stop every bot on it, then rerun with OP_BOT_STOPPED=yes.`,
    );
  };
  const vaultChange = !before.manual || before.quoteVault < quoteTarget || before.baseVault < baseTarget;
  if (vaultChange && maybeTrading && !botStopped) await refuseLive("the vault needs changing (nothing was signed)");

  const done: string[] = [];
  const fail = async (e: unknown): Promise<never> => {
    console.error(`stopped after: ${done.join(", ") || "nothing"}. Rerun the same command; it checks the chain and does only what is missing.`);
    await closeMarkets(fund.markets);
    throw e;
  };

  // 1. Vault mode and funding, each side read again right before its deposit.
  try {
    if (!before.manual) {
      console.log("→ setManualVaultMode(true):", await setManualVaultMode(fund, meta.pool, true));
      done.push("manual vault mode");
    }
    // Each side is read again right before its deposit; a deposit the first
    // read did not call for still needs the confirmation if anything may trade.
    const quoteNow = await readWithdrawableBalance(fund.publicClient, meta.pool, owner, p.params.quoteToken);
    if (quoteNow < quoteTarget) {
      if (maybeTrading && !botStopped) await refuseLive("the quote vault fell below target before its deposit");
      const add = quoteTarget - quoteNow;
      console.log(`→ deposit ${formatUnits(add, p.quoteDecimals)} USDso:`, await depositVault(fund, meta.pool, p.params.quoteToken, add));
      done.push("quote deposit");
    }
    const baseNow = await readWithdrawableBalance(fund.publicClient, meta.pool, owner, p.params.baseToken);
    if (baseNow < baseTarget) {
      if (maybeTrading && !botStopped) await refuseLive("the base vault fell below target before its deposit");
      const add = baseTarget - baseNow;
      // A native base (SOMI, STT) goes in as value through depositNative.
      const hash = p.baseIsNative
        ? await depositNativeVault(fund, meta.pool, add)
        : await depositVault(fund, meta.pool, p.params.baseToken, add);
      console.log(`→ deposit ${formatUnits(add, p.baseDecimals)} ${meta.symbol.split(":")[0]}:`, hash);
      done.push("base deposit");
    }
    // Clear allowance left to the pool: manual vault mode does not need it.
    for (const { token } of (await state()).allowances.filter((a) => a.amount > 0n)) {
      console.log(`→ reset allowance of ${token} to the pool:`, await revokeAllowance(fund, token, meta.pool));
      done.push("allowance reset");
    }
  } catch (e) {
    await fail(e);
  }

  // 2. Check mode and funding before the operator can trade: a grant comes
  // only after the vault is ready.
  const funded = await state();
  const unfunded = [
    !funded.manual && "manual vault mode",
    funded.quoteVault < quoteTarget && `vault quote below ${formatUnits(quoteTarget, p.quoteDecimals)}`,
    funded.baseVault < baseTarget && `vault base below ${formatUnits(baseTarget, p.baseDecimals)}`,
    funded.allowances.some((a) => a.amount > 0n) && "allowance left to the pool",
  ].filter(Boolean);
  if (unfunded.length > 0) {
    await fail(new Error(`the vault is not ready on ${meta.pool}: ${unfunded.join(", ")}; no grant was made. Rerun the same command.`));
  }

  // 3. The per-pool grant.
  try {
    if (!funded.poolPlace || !funded.poolCancel) {
      console.log("→ grantOperator (placeOrderFor + cancelOrderFor):", await grantOperator(fund, meta.pool, operator));
      done.push("operator grant");
    }
  } catch (e) {
    await fail(e);
  }

  const after = await state();
  show("after ", after);
  await closeMarkets(fund.markets);
  // Ready only when everything still holds after the grant: if a bot started
  // trading the moment it landed and moved the vault below target, setup says
  // so instead of reporting it ready.
  const missing = [
    !after.manual && "manual vault mode",
    after.quoteVault < quoteTarget && `vault quote below ${formatUnits(quoteTarget, p.quoteDecimals)} after the grant (a bot may already be trading)`,
    after.baseVault < baseTarget && `vault base below ${formatUnits(baseTarget, p.baseDecimals)} after the grant (a bot may already be trading)`,
    !after.poolPlace && "per-pool placeOrderFor grant",
    !after.poolCancel && "per-pool cancelOrderFor grant",
    !after.place && "placeOrderFor authorization (a denial may override the grant)",
    !after.cancel && "cancelOrderFor authorization (a denial may override the grant)",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`setup is not complete on ${meta.pool}: ${missing.join(", ")}. Rerun the same command.`);
  }
  console.log(`Now run your bot with:  PRIVATE_KEY=<operator key>  OWNER_ADDRESS=${owner}`);
  console.log(`Revoke later with grantOperator(..., false) or setOperatorApprovalForPool(..., false).`);
}
main().catch((e) => { console.error(String(e).slice(0, 300)); process.exit(1); });
