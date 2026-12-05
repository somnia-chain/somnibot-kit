/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import 'dotenv/config';
import { Wallet } from 'ethers';
import type { FundingSource, OrderType, SelfMatchingOption } from '@trading/sdk';

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};

const optional = (name: string, fallback: string): string =>
  process.env[name] ?? fallback;

const privateKey = required('SOMNIAX_PRIVATE_KEY');
const wallet = new Wallet(privateKey);
const envName = optional('SOMNIAX_ENV', 'mainnet');

export const config = {
  envName,
  baseUrl: optional(
    'SOMNIAX_BASE_URL',
    envName === 'staging' ? 'https://stg.api.dreamdex.io' : 'https://api.dreamdex.io',
  ),
  chainId: Number(optional('SOMNIAX_CHAIN_ID', envName === 'staging' ? '50312' : '5031')),
  rpcUrl: required('SOMNIAX_RPC_URL'),
  privateKey,
  walletAddress: wallet.address,
  symbol: required('SOMNIAX_SYMBOL'),
  orderAmount: required('SOMNIAX_ORDER_AMOUNT'),
  fundingSource: optional('SOMNIAX_FUNDING_SOURCE', 'wallet') as FundingSource,
  orderType: optional('SOMNIAX_ORDER_TYPE', 'immediateOrCancel') as OrderType,
  selfMatchingOption: optional('SOMNIAX_SELF_MATCHING_OPTION', 'cancelTaker') as SelfMatchingOption,
  siweDomain: optional('SOMNIAX_SIWE_DOMAIN', 'dreamdex.somnia.host'),
  siweUri: optional('SOMNIAX_SIWE_URI', 'https://dreamdex.somnia.host'),
  expireSeconds: Number(optional('SOMNIAX_EXPIRE_SECONDS', '0')),
  dryRun: optional('SOMNIAX_DRY_RUN', 'true') === 'true',
  persistenceDir: optional('SOMNIAX_PERSISTENCE_DIR', './data'),
  strategy: optional('SOMNIAX_STRATEGY', 'threshold'),
  executionMode: optional('SOMNIAX_EXECUTION_MODE', 'http'),
} as const;
