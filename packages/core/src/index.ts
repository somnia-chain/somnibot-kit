/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// @somnibot-kit/core — shared SomniaX client.
//
// Typical usage from a strategy:
//   import { createChainContext, defaultSpotSymbol, Pool, ORDER_TYPE } from "@somnibot-kit/core";
//   const ctx = createChainContext();
//   const pool = await Pool.load(ctx, defaultSpotSymbol()); // SOMI:USDso on mainnet, STT:USDso on the testnet
//   const { bestBid, bestAsk } = await pool.topOfBook();
//   await pool.place({ isBid: true, price: bestAsk! * 1.0005, qty: 1, orderType: ORDER_TYPE.ImmediateOrCancel });

export * from "./env.js";
export * from "./config/networks.js";
export * from "./config/tokens.js";
export * from "./config/pools.js";
export * from "./client.js";
export * from "./feed.js";
export * from "./markets.js";
export * from "./contract.js";
export * from "./execute.js";
export * from "./operator.js";
export * from "./pool.js";
export * from "./cancel.js";
export * from "./nonce.js";
export * from "./gotchas.js";
export * from "./quant.js";
export * from "./yield.js";
export * from "./status.js";
