/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import 'dotenv/config';
import { Wallet } from 'ethers';
import type {
  AllowedSide,
  ExecutionMode,
  FundingSource,
  OrderType,
  SelfMatchingOption,
  StrategyMode,
} from '@trading/sdk';

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
};

const optional = (name: string, fallback: string): string => {
  return process.env[name] ?? fallback;
};

const envName = optional('SOMNIAX_ENV', 'mainnet');
const strategy = optional('SOMNIAX_STRATEGY', 'threshold') as StrategyMode;
const baseUrl = optional(
  'SOMNIAX_BASE_URL',
  envName === 'staging'
    ? 'https://stg.api.dreamdex.io'
    : 'https://api.dreamdex.io',
);
const wsUrl = optional(
  'SOMNIAX_WS_URL',
  envName === 'staging'
    ? 'wss://stg.api.dreamdex.io/v0/ws/public'
    : 'wss://api.dreamdex.io/v0/ws/public',
);

const privateKey = required('SOMNIAX_PRIVATE_KEY');
const wallet = new Wallet(privateKey);
const chainId = Number(
  optional('SOMNIAX_CHAIN_ID', envName === 'staging' ? '50312' : '5031'),
);

export const config = {
  envName,
  baseUrl,
  wsUrl,
  chainId,
  rpcUrl: required('SOMNIAX_RPC_URL'),
  privateKey,
  walletAddress: wallet.address,
  symbol: required('SOMNIAX_SYMBOL'),
  strategy,
  executionMode: optional('SOMNIAX_EXECUTION_MODE', 'http') as ExecutionMode,
  orderAmount: required('SOMNIAX_ORDER_AMOUNT'),
  allowedSide: optional('SOMNIAX_ALLOWED_SIDE', 'both') as AllowedSide,
  buyBelowPrice: Number(
    strategy === 'threshold'
      ? required('SOMNIAX_BUY_BELOW_PRICE')
      : optional('SOMNIAX_BUY_BELOW_PRICE', '0'),
  ),
  sellAbovePrice: Number(
    strategy === 'threshold'
      ? required('SOMNIAX_SELL_ABOVE_PRICE')
      : optional('SOMNIAX_SELL_ABOVE_PRICE', '0'),
  ),
  fundingSource: optional('SOMNIAX_FUNDING_SOURCE', 'wallet') as FundingSource,
  orderType: optional('SOMNIAX_ORDER_TYPE', 'immediateOrCancel') as OrderType,
  selfMatchingOption: optional(
    'SOMNIAX_SELF_MATCHING_OPTION',
    'cancelTaker',
  ) as SelfMatchingOption,
  siweDomain: optional('SOMNIAX_SIWE_DOMAIN', 'dreamdex.somnia.host'),
  siweUri: optional('SOMNIAX_SIWE_URI', 'https://dreamdex.somnia.host'),
  expireSeconds: Number(optional('SOMNIAX_EXPIRE_SECONDS', '0')),
  cooldownMs: Number(optional('SOMNIAX_COOLDOWN_MS', '20000')),
  dryRun: optional('SOMNIAX_DRY_RUN', 'true') === 'true',
  mmStartingQuoteBalanceQuote: Number(
    optional('SOMNIAX_MM_STARTING_QUOTE_BALANCE_QUOTE', '50'),
  ),
  mmStartingBaseBalance: Number(
    optional('SOMNIAX_MM_STARTING_BASE_BALANCE', '0'),
  ),
  mmQuoteSizeQuote: Number(optional('SOMNIAX_MM_QUOTE_SIZE_QUOTE', '3')),
  mmTargetBaseInventoryQuote: Number(
    optional('SOMNIAX_MM_TARGET_BASE_INVENTORY_QUOTE', '8'),
  ),
  mmMaxBaseInventoryQuote: Number(
    optional('SOMNIAX_MM_MAX_BASE_INVENTORY_QUOTE', '15'),
  ),
  mmMinSpreadBps: Number(optional('SOMNIAX_MM_MIN_SPREAD_BPS', '5')),
  mmTargetHalfSpreadBps: Number(
    optional('SOMNIAX_MM_TARGET_HALF_SPREAD_BPS', '35'),
  ),
  mmInventorySkewBps: Number(optional('SOMNIAX_MM_INVENTORY_SKEW_BPS', '20')),
  mmMaxSessionLossQuote: Number(
    optional('SOMNIAX_MM_MAX_SESSION_LOSS_QUOTE', '3'),
  ),
  rebalanceTradeSizeQuote: Number(
    optional('SOMNIAX_REBALANCE_TRADE_SIZE_QUOTE', '10'),
  ),
  rebalanceTargetBaseQuote: Number(
    optional('SOMNIAX_REBALANCE_TARGET_BASE_QUOTE', '6'),
  ),
  rebalanceTargetToleranceQuote: Number(
    optional('SOMNIAX_REBALANCE_TARGET_TOLERANCE_QUOTE', '2'),
  ),
  rebalanceMaxSpreadBps: Number(
    optional('SOMNIAX_REBALANCE_MAX_SPREAD_BPS', '15'),
  ),
  gridTradeSizeQuote: Number(optional('SOMNIAX_GRID_TRADE_SIZE_QUOTE', '20')),
  gridStepBps: Number(optional('SOMNIAX_GRID_STEP_BPS', '8')),
  gridMaxSpreadBps: Number(optional('SOMNIAX_GRID_MAX_SPREAD_BPS', '25')),
  gridMaxLongQuote: Number(optional('SOMNIAX_GRID_MAX_LONG_QUOTE', '60')),
  gridMaxSessionLossQuote: Number(optional('SOMNIAX_GRID_MAX_SESSION_LOSS_QUOTE', '5')),
  gridStuckTimeoutMs: Number(optional('SOMNIAX_GRID_STUCK_TIMEOUT_MS', String(20 * 60_000))),
  persistenceDir: optional('SOMNIAX_PERSISTENCE_DIR', './data'),
  autoVault: optional('SOMNIAX_AUTO_VAULT', 'false') === 'true',
  vaultGasReserve: optional('SOMNIAX_VAULT_GAS_RESERVE', '0.02'),
  metricsPort: Number(optional('METRICS_PORT', '0')),
} as const;

if (
  Number.isNaN(config.chainId) ||
  Number.isNaN(config.expireSeconds) ||
  Number.isNaN(config.mmStartingQuoteBalanceQuote) ||
  Number.isNaN(config.mmStartingBaseBalance) ||
  Number.isNaN(config.mmQuoteSizeQuote) ||
  Number.isNaN(config.mmTargetBaseInventoryQuote) ||
  Number.isNaN(config.mmMaxBaseInventoryQuote) ||
  Number.isNaN(config.mmMinSpreadBps) ||
  Number.isNaN(config.mmTargetHalfSpreadBps) ||
  Number.isNaN(config.mmInventorySkewBps) ||
  Number.isNaN(config.mmMaxSessionLossQuote) ||
  Number.isNaN(config.rebalanceTradeSizeQuote) ||
  Number.isNaN(config.rebalanceTargetBaseQuote) ||
  Number.isNaN(config.rebalanceTargetToleranceQuote) ||
  Number.isNaN(config.rebalanceMaxSpreadBps) ||
  Number.isNaN(config.gridTradeSizeQuote) ||
  Number.isNaN(config.gridStepBps) ||
  Number.isNaN(config.gridMaxSpreadBps) ||
  Number.isNaN(config.gridMaxLongQuote) ||
  Number.isNaN(config.gridMaxSessionLossQuote) ||
  Number.isNaN(config.gridStuckTimeoutMs) ||
  Number.isNaN(config.metricsPort)
) {
  throw new Error(
    'SomniaX numeric env vars include invalid numbers. Check thresholds, chain id, expiry, and market-maker settings.',
  );
}

if (
  config.strategy === 'threshold' &&
  (Number.isNaN(config.buyBelowPrice) || Number.isNaN(config.sellAbovePrice))
) {
  throw new Error(
    'Threshold strategy requires numeric SOMNIAX_BUY_BELOW_PRICE and SOMNIAX_SELL_ABOVE_PRICE values.',
  );
}
