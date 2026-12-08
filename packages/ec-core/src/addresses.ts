/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// The deployed contract addresses the SDK needs, per network.
//
// Event Contracts trade on Somnia Tokyo, the same networks as the spot and perp
// bots: `mainnet` is the Somnia Tokyo chain (50321) and `testnet` the Somnia
// Tokyo testnet (50383). The addresses are the markets SDK's own sets for those
// deployments, so they move with the SDK version this kit pins.
//
// Checked on-chain on 2026-12-08, both networks: every address has code, the
// module's `clobFactory()` and the pool beacon's `implementation()` match the
// set, and the collateral is USDso (18 decimals) on mainnet and tUSDC (6
// decimals, public `faucet(uint256)`) on the testnet. The protocol core
// (binaryModule, marketsCore, binarySettlement, oracleHub) is CREATE3 and has the
// same address on both; the CLOB factory, pool beacon, market creator and
// collateral differ.
//
// Any single address can be overridden from .env without editing this file; see
// `ADDRESS_OVERRIDES` in config.ts. `npm run ec:doctor` checks that the RPC is on
// the network's chain, so a stale endpoint fails loudly.

import {
  SOMNIA_HIDEKI_TESTNET_ADDRESSES,
  SOMNIA_TOKYO_ADDRESSES,
  type SomniaMarketsAddresses,
} from "@somnia-chain/markets-sdk";

export type Address = `0x${string}`;

/** The address set fed straight into `new SomniaMarkets({ addresses })`. */
export type EcAddresses = SomniaMarketsAddresses;

export interface NetworkDeployment {
  chainId: number;
  /** Collateral decimals: 6 (tUSDC) on testnet, 18 (USDso) on mainnet. */
  decimals: number;
  addresses: EcAddresses;
}

export const DEPLOYMENTS: Record<"testnet" | "mainnet", NetworkDeployment> = {
  testnet: {
    chainId: 50383,
    decimals: 6,
    // collateral = testUsdc = tUSDC, minted by `faucet(uint256)`, 10,000 per call.
    addresses: { ...SOMNIA_HIDEKI_TESTNET_ADDRESSES } as EcAddresses,
  },
  mainnet: {
    chainId: 50321,
    decimals: 18,
    // collateral = USDso, a real stablecoin with no faucet.
    addresses: { ...SOMNIA_TOKYO_ADDRESSES } as EcAddresses,
  },
};
