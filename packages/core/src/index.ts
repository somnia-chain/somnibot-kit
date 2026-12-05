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
//   import { createChainContext, SomniaXRest, Pool, SomniaXWs, ORDER_TYPE } from "@somnibot-kit/core";
//   const ctx = createChainContext();
//   const pool = await Pool.load(ctx, "SOMI:USDso");
//   const { bestBid, bestAsk } = await pool.topOfBook();
//   await pool.place({ isBid: true, price: bestAsk! * 1.0005, qty: 1, orderType: ORDER_TYPE.ImmediateOrCancel });

export * from "./env.js";
export * from "./config/networks.js";
export * from "./config/tokens.js";
export * from "./client.js";
export * from "./rest.js";
export * from "./ws.js";
export * from "./contract.js";
export * from "./execute.js";
export * from "./operator.js";
export * from "./pool.js";
export * from "./nonce.js";
export * from "./gotchas.js";
export * from "./quant.js";
export * from "./yield.js";
export * from "./status.js";
