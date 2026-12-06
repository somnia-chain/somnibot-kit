/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// Market metadata. There is no hard-coded market table: the spot markets are
// read from the markets SDK (the Tokyo indexer) at runtime, see markets.ts, so a
// listing or a re-pointed pool reaches the bot without a kit release.
//
// GOTCHA: the native coin sentinel. On a native-base pool (SOMI:USDso on
// mainnet, STT:USDso on the testnet) the base is the chain's native coin and has
// no ERC-20 contract. Vault-balance reads for the native side use this sentinel
// address, NOT address(0). See docs/gotchas.md.

export const NATIVE_SENTINEL = "0x28f34DeFd2b4CB48d9eE6d89f2Be4Bc601694c00" as const;

export interface MarketMeta {
  /** App-canonical `BASE:QUOTE`, e.g. `SOMI:USDso`. */
  readonly symbol: string;
  readonly pool: `0x${string}`;
  readonly stopRegistry: `0x${string}`;
  readonly baseToken: `0x${string}`;
  readonly quoteToken: `0x${string}`;
  readonly baseDecimals: number;
  readonly quoteDecimals: number; // USDso is 18 on every pool
  readonly baseIsNative: boolean;
}
