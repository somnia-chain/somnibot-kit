/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// perp-starter: the smallest complete perp bot. It opens ONE leveraged
// position and manages it with a take-profit and a stop-loss, then watches
// until one of them fires.
//
//   • margin is checked once at startup, not discovered one revert at a time
//   • the size comes from the pool's own rule, never from a local calculation
//   • the take-profit and stop-loss are armed as a LINKED pair, so whichever
//     fires cancels the other and refunds its SOMI
//   • with a trading key (OWNER_ADDRESS set) the stop registry is not
//     available, because only the account itself can arm a stop. The bot then
//     watches the mark and closes at either level itself, which protects the
//     position only while the bot is running.
//
// DRY_RUN=true (the default) logs intended orders without sending them. Set
// DRY_RUN=false with a funded PRIVATE_KEY to trade for real.
//
//   npm run dev -w perp-starter

import {
  ORDER_TYPE,
  armBracket,
  bracketLevels,
  cancelStops,
  closePosition,
  createExchange,
  ensureLeverage,
  envNum,
  exitReached,
  stopLive,
  loadEnv,
  liveMark,
  markOf,
  onStop,
  pendingStops,
  placePerp,
  positionIn,
  preflight,
  requireMarket,
  shutdown,
  sizeForNotional,
  sizeOrder,
  sleep,
  somiPerStop,
  hasStopRegistry,
  tradingKeyCheck,
  type BracketResult,
  type Side,
} from "@somnibot-kit/perp-core";

// Read .env BEFORE the constants below are evaluated. ES modules evaluate
// top-level bindings at import time, which is earlier than any call inside
// main(), so a config read here would otherwise always see the defaults.
loadEnv();
const SIDE = ((process.env.PERP_SIDE ?? "long").trim().toLowerCase() === "short" ? "short" : "long") as Side;
const LEVERAGE = envNum("PERP_LEVERAGE", 2);
const NOTIONAL = envNum("PERP_NOTIONAL_USDSO", 50);
const TAKE_PROFIT_PCT = envNum("PERP_TAKE_PROFIT_PCT", 2);
const STOP_LOSS_PCT = envNum("PERP_STOP_LOSS_PCT", 1);
const TICK_MS = envNum("PERP_TICK_MS", 10_000);

async function main(): Promise<void> {
  const ctx = createExchange({ withSigner: process.env.DRY_RUN === "false" });
  const stopped = onStop();
  const market = await requireMarket(ctx.exchange, ctx.config.symbol || "BTC-PERP");
  const me = ctx.exchange.walletAddress as `0x${string}` | undefined;
  // A trading key cannot arm stops for the account, and a market without a stop
  // registry takes none, so in either case the bot guards the exit itself.
  const watchedExits = Boolean(ctx.config.owner) || !hasStopRegistry(market);
  // Read before anything else: a restarted bot manages the position it left
  // rather than opening another, and needs no margin for a new one to do that.
  const existing = me ? await positionIn(ctx.exchange, market) : undefined;

  /**
   * The pool's live mark, waited for. A dry run or a run without a key asks
   * once; a live bot keeps the position under watch and retries every tick
   * until the market is priced again, rather than setting exits at zero.
   */
  async function waitForLiveMark(): Promise<number | undefined> {
    for (;;) {
      const live = await liveMark(ctx.exchange, market);
      if (live !== undefined && live > 0) return live;
      if (ctx.config.dryRun || !me || stopped()) return undefined;
      console.log(`${market.display} has no live mark yet; waiting before setting the exits`);
      await sleep(TICK_MS, stopped);
    }
  }

  /**
   * Close on the way out and check it took. One close can be skipped (no book,
   * no price) or fill only part of an immediate-or-cancel order, and nothing
   * else guards what is left once the bot stops.
   */
  async function flatten(account: `0x${string}`, managed: Side): Promise<boolean> {
    const attempts = 3;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await closePosition(ctx, market, account, { label: `flatten on exit (${attempt}/${attempts})`, expectSide: managed });
      } catch (err) {
        console.log(`flatten attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      // A read that fails says nothing about the position, so it is never
      // taken as flat: the next attempt reads again.
      let left: Awaited<ReturnType<typeof positionIn>> | "unknown";
      try {
        left = await positionIn(ctx.exchange, market);
      } catch (err) {
        console.log(`could not read the position after attempt ${attempt}: ${err instanceof Error ? err.message : String(err)}`);
        left = "unknown";
      }
      if (left === undefined) {
        console.log("flat");
        return true;
      }
      if (left !== "unknown" && left.side !== managed) {
        console.log(`not flattening: the open position is ${left.side}, not the ${managed} this run managed`);
        return true;
      }
      if (attempt === attempts) {
        console.log(
          left === "unknown"
            ? `could not confirm the position is flat after ${attempts} attempts: check it in the app`
            : `still ${left.side} ${left.contracts} ${market.info.baseSymbol} after ${attempts} attempts: close it in the app`,
        );
        return false;
      }
      await sleep(2_000);
    }
    return false;
  }

  console.log(
    `perp-starter on ${market.display} (${market.symbol}), ${ctx.config.network} chain ${ctx.config.chainId} | ` +
      `${SIDE} ${NOTIONAL} USDso at ${LEVERAGE}x | ` +
      `take-profit ${TAKE_PROFIT_PCT}% stop-loss ${STOP_LOSS_PCT}% | dry-run ${ctx.config.dryRun}`,
  );

  if (!me) {
    console.log("read-only: no PRIVATE_KEY, so nothing will be sent. Set one to trade.");
  } else {
    const link = await tradingKeyCheck(ctx, market);
    if (link.message) console.log(link.message);
    if (!link.ok && !ctx.config.dryRun) process.exit(1);

    if (!existing) {
      // PERP_NOTIONAL_USDSO is position value, not margin posted: at 2x a
      // notional of 50 needs about 25 in the bank.
      const check = await preflight(ctx.exchange, market, me, {
        requiredUsdso: NOTIONAL / Math.max(1, LEVERAGE),
        linkedAccount: Boolean(ctx.config.owner),
      });
      console.log(check.message);
      if (!check.ok) process.exit(1);
    }

    if (watchedExits) {
      console.log(
        `${ctx.config.owner ? "trading key" : `${market.display} has no stop registry`}: ` +
          "the take-profit and stop-loss are watched by this bot, not armed on the stop registry, " +
          "so they only act while the bot runs.",
      );
    } else {
      const somi = await somiPerStop(ctx.exchange, market);
      console.log(`each pending stop locks ${Number(somi) / 1e18} SOMI, refunded on cancel; a bracket needs two.`);
    }
  }

  // The lever is per market and per account, and it is a floor on margin rather
  // than a display preference: choosing 10x on a market whose initial margin is
  // 5% means holding 10% instead. Set it before sizing, so the preview the pool
  // returns is the one this bot will trade against.
  if (me) {
    const lev = await ensureLeverage(ctx, market, me, LEVERAGE);
    // A dry run has already said what it would set.
    if (!lev.dryRun) console.log(
      lev.changed
        ? `leverage set to ${lev.to}x on ${market.display} (was ${lev.from || "unset"})`
        : lev.ownerOnly
          ? `leverage on ${market.display} is ${lev.from ? `${lev.from}x` : "unset"} for this account; a trading key cannot change it. ` +
            `Set ${LEVERAGE}x in the app if you want it, sizing follows the account's setting.`
          : `leverage already ${lev.to}x on ${market.display}, left alone`,
    );
  }

  if (existing) {
    console.log(
      `already ${existing.side} ${existing.contracts} ${market.info.baseSymbol}, managing it instead of opening another` +
        (existing.side !== SIDE ? ` (PERP_SIDE is ${SIDE}; the exits follow the position)` : ""),
    );
  } else {
    const book = await ctx.exchange.fetchOrderBook(market.symbol, 1);
    const touch = SIDE === "long" ? book.asks[0]?.[0] : book.bids[0]?.[0];
    if (touch === undefined) {
      console.log("no counterparty resting on the book, nothing to cross");
      await shutdown(ctx);
      return;
    }
    const price = BigInt(Math.round(touch * 1e18));
    const wanted = sizeForNotional(NOTIONAL, market.info, await liveMark(ctx.exchange, market));
    const sized = me
      ? await sizeOrder(ctx.exchange, { market, account: me, side: SIDE, price, wanted, autoPull: true, tradingKey: ctx.tradingKey })
      : { ok: true as const, quantity: wanted, limitedBy: undefined };

    if (!sized.ok) {
      console.log(`cannot open: ${sized.reason}`);
      await shutdown(ctx);
      return;
    }
    if (sized.limitedBy) {
      console.log(`size ceiling is set by ${sized.limitedBy} (this is not an error on its own)`);
    }
    const opened = await placePerp({
      ctx,
      market,
      side: SIDE,
      price,
      quantity: sized.quantity,
      orderType: ORDER_TYPE.MARKET,
      label: "open",
    });
    if (opened.sent && opened.filled === 0n) {
      console.log("nothing crossed, the price moved. Exiting rather than resting an unintended maker order.");
      await shutdown(ctx);
      return;
    }
  }

  // Set the levels from the position's own entry price, so a restart resumes
  // the plan the position was opened with. Without a position (a dry run) use
  // the mark the POOL acts on, never the market row's: the row lags by tens of
  // minutes, so triggers derived from it sit at prices the pool never had.
  // Direction and entry come from this one read, so a position reversed by
  // hand since startup is managed as what it is now.
  // After an entry fills nothing guards the position until this read returns,
  // so a failed read is retried rather than ending the run.
  let held: Awaited<ReturnType<typeof positionIn>> = undefined;
  for (;;) {
    try {
      held = me ? await positionIn(ctx.exchange, market) : undefined;
      break;
    } catch (err) {
      console.log(`could not read the position: ${err instanceof Error ? err.message : String(err)}; retrying`);
      if (stopped()) {
        // No read has succeeded yet, so the side is the one this run found at
        // startup or opened: the only position it may flatten.
        const flat = me && process.env.PERP_FLATTEN_ON_EXIT === "true" ? await flatten(me, existing?.side ?? SIDE) : false;
        if (!flat) process.exitCode = 1;
        await shutdown(ctx);
        return;
      }
      await sleep(TICK_MS, stopped);
    }
  }
  if (me && !ctx.config.dryRun && !held) {
    // This run has armed nothing yet, so any stop left in this market is the
    // account's and stays.
    console.log(`no position open on ${market.display}, so there is nothing to manage`);
    await shutdown(ctx);
    return;
  }
  const side: Side = held?.side ?? SIDE;
  const basePrice = held && held.entryPrice > 0 ? held.entryPrice : await waitForLiveMark();
  if (basePrice === undefined) {
    console.log(
      `${market.display} has no live mark (row ${markOf(market.info)}), so there is nothing to set the exits against yet.`,
    );
    if (me && held && stopped() && process.env.PERP_FLATTEN_ON_EXIT === "true" && !(await flatten(me, side))) {
      process.exitCode = 1;
    }
    await shutdown(ctx);
    return;
  }
  const { takeProfit, stopLoss } = bracketLevels({
    basePrice,
    position: side,
    takeProfitPct: TAKE_PROFIT_PCT,
    stopLossPct: STOP_LOSS_PCT,
  });
  const px = (v: bigint) => (Number(v) / 1e18).toFixed(2);

  // Armed stops own the exit while they are armed, whoever armed them; the bot
  // closes at its own levels only when none are. That covers a trading key, a
  // market without a registry, a close that left size behind, and stops
  // cancelled by hand. Stops are read when each decision is made, not earlier.
  // The bot holds its own levels with exactly one mechanism: the bracket it
  // arms on the registry when it can, and otherwise its own watch. Stops armed
  // before it started, or by hand while it runs, are the account's: the bot
  // never cancels them and never relies on them, and whichever triggers first
  // closes the position. So nothing it decides rests on reading other stops.
  const registry = !watchedExits;
  const raw = (n: number) => BigInt(Math.round(n * 1e18));
  if (held && hasStopRegistry(market)) {
    try {
      const others = me ? await pendingStops(ctx.exchange, market, me) : [];
      if (others.length > 0) {
        console.log(`${others.length} stop(s) already armed on ${market.display}: the account's own, left alone and not relied on`);
      }
    } catch {
      // Only a report; the decisions below do not read it.
    }
  }

  // A level the mark has already passed is an exit that is due now, and the
  // registry would refuse a bracket that does not straddle the mark.
  const nowMark = held ? await liveMark(ctx.exchange, market) : undefined;
  const due = nowMark === undefined ? undefined : exitReached({ mark: raw(nowMark), position: side, takeProfit, stopLoss });

  let bracket: BracketResult = { sent: false };
  if (due) {
    console.log(`${ctx.config.dryRun ? "[dry-run] would close" : "closing"}: the mark is already past the ${due} at ${px(due === "take-profit" ? takeProfit : stopLoss)}`);
    if (!ctx.config.dryRun && me) {
      try {
        await closePosition(ctx, market, me, { label: due, expectSide: side });
      } catch (err) {
        console.log(`startup close failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      // Whatever is left has no bracket, so the watch below closes it at the
      // level that is still due, retrying every tick.
    }
  } else if (registry) {
    try {
      bracket = await armBracket({ ctx, market, position: side, takeProfit, stopLoss });
    } catch (err) {
      console.log(`could not arm the bracket: ${err instanceof Error ? err.message : String(err)}; watching the exits instead`);
    }
  } else {
    console.log(`${ctx.config.dryRun ? "[dry-run] would watch" : "watching"} take-profit ${px(takeProfit)} and stop-loss ${px(stopLoss)}`);
  }

  if (ctx.config.dryRun || !me) {
    await shutdown(ctx);
    return;
  }

  // The bot's own bracket, by id: the only stops it ever cancels, read from
  // the registry so a fresh leg counts at once and a cancelled one stops
  // counting at once.
  const own = { "take-profit": bracket.takeProfitId, "stop-loss": bracket.stopLossId };
  const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

  /**
   * Whether one leg of the bot's own bracket still holds its level. A leg that
   * cannot be read counts as armed, so the bot never closes on a level that may
   * still be covered, and a failed read on one leg does not stop the other
   * leg's level from being watched.
   */
  const legArmed = async (m: typeof market, id: bigint | undefined): Promise<boolean> => {
    if (!bracket.sent || id === undefined) return false;
    try {
      return await stopLive(ctx.exchange, m, id);
    } catch (err) {
      console.log(`could not read stop #${id}, counting it as armed: ${msg(err)}`);
      return true;
    }
  };

  /**
   * Cancel what is left of the bot's own bracket, one leg at a time so a leg
   * that went away in between cannot reject the other's cancel, then check.
   * True only when every leg is confirmed gone.
   */
  const removeOwnBracket = async (m: typeof market): Promise<boolean> => {
    const ids = Object.values(own).filter((id): id is bigint => id !== undefined);
    for (const id of ids) {
      if (!(await legArmed(m, id))) continue;
      try {
        await cancelStops(ctx, m, [id]);
      } catch (err) {
        console.log(`could not cancel stop #${id}: ${msg(err)}`);
      }
    }
    const left: bigint[] = [];
    for (const id of ids) if (await legArmed(m, id)) left.push(id);
    if (left.length > 0) {
      console.log(`stop(s) ${left.map((id) => `#${id}`).join(", ")} of the bot's bracket may still be armed: cancel them in the app`);
    }
    return left.length === 0;
  };
  // Set when the bot could not confirm its own bracket is gone, so the run ends
  // with a failure code instead of reporting a clean exit.
  let bracketLeft = false;
  // The bot watches every level its own bracket does not hold: all of them
  // without a bracket, and a leg once it is cancelled.
  let guarding = !bracket.sent;
  // A position that flipped to the other side is the account's, and the run
  // does not flatten it on the way out.
  let flipped = false;

  // Watch until the position closes or the operator stops the bot.
  let exited = false;
  while (!stopped()) {
    await sleep(TICK_MS, stopped);
    try {
      // Re-read the market each cycle. `market.info` is a snapshot taken when
      // the registry was loaded, so a loop that reuses it reports the mark it
      // started with forever, which is exactly the number a watcher is watching.
      // A halted market still holds a position to manage.
      const fresh = await requireMarket(ctx.exchange, market.symbol, { reload: true, includeHalted: true });
      const position = await positionIn(ctx.exchange, fresh);
      if (!position) {
        console.log("position is closed");
        if (bracket.sent && !(await removeOwnBracket(fresh))) bracketLeft = true;
        break;
      }
      const held = {
        "take-profit": await legArmed(fresh, own["take-profit"]),
        "stop-loss": await legArmed(fresh, own["stop-loss"]),
      };
      guarding = !held["take-profit"] || !held["stop-loss"];
      // This run manages the position it opened or found at startup. One that
      // now points the other way replaced it, and its exits are the account's.
      if (position.side !== side) {
        // The handoff is final: the loop ends here even if the cleanup fails, so
        // the old plan never acts on the account's position again.
        console.log(`the position is now ${position.side}, not the ${side} this run manages; leaving it to the account`);
        flipped = true;
        if (bracket.sent && !(await removeOwnBracket(fresh))) bracketLeft = true;
        break;
      }
      const live = await liveMark(ctx.exchange, fresh);
      const cover =
        held["take-profit"] && held["stop-loss"]
          ? "bracket armed"
          : held["take-profit"] || held["stop-loss"]
            ? `${held["take-profit"] ? "take-profit armed, stop-loss" : "stop-loss armed, take-profit"} watched`
            : "exits watched";
      console.log(
        `${position.side} ${position.contracts} ${fresh.info.baseSymbol} | uPnL ${position.unrealizedPnl?.toFixed(4) ?? "?"} | ` +
          `${cover} | mark ${live?.toFixed(2) ?? "un-priceable"}`,
      );

      // Close the whole position the first cycle the live mark reaches a level
      // no armed leg holds. An un-priceable mark acts on nothing.
      const reached = live !== undefined ? exitReached({ mark: raw(live), position: side, takeProfit, stopLoss }) : undefined;
      const hit = reached && !held[reached] ? reached : undefined;
      if (hit) {
        await closePosition(ctx, fresh, me, { label: hit, expectSide: side });
        exited = true;
      }
    } catch (err) {
      // A failed read or close must not end the watch, or the position is left
      // with nothing guarding it. Say so and try again on the next tick.
      console.log(`watch cycle failed: ${err instanceof Error ? err.message : String(err)}; retrying next tick`);
    }
  }

  if (stopped()) {
    if (registry && bracket.sent) {
      // The bracket this run armed goes with it, so its SOMI is not left locked
      // behind a bot that is no longer managing the position. Stops that are
      // not the bot's own stay.
      if (!(await removeOwnBracket(market))) bracketLeft = true;
    }
    if (process.env.PERP_FLATTEN_ON_EXIT === "true" && flipped) {
      console.log("not flattening: the open position is the account's, not the one this run managed");
    } else if (process.env.PERP_FLATTEN_ON_EXIT === "true") {
      // A position that could not be confirmed flat ends the run with a
      // failure code, so a supervisor can tell it from a clean exit.
      if (!(await flatten(me, side))) process.exitCode = 1;
    } else if (guarding) {
      console.log("the bot is stopping: its take-profit and stop-loss stop with it, the position stays open.");
    }
  }

  console.log(bracket.sent || exited || guarding ? "done" : "done (nothing was armed)");
  if (bracketLeft) process.exitCode = 1;
  await shutdown(ctx);
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
