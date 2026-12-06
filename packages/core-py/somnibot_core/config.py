# @license
# Copyright DreamDEX S.A.
#
# Use of this source code is governed by an MIT-style license that can be
# found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE

"""Network + market configuration for the Python mirror of the TS core.

SomniaX trades on Somnia Tokyo: `mainnet` is the Somnia Tokyo chain (50321)
and `testnet` the Somnia Tokyo testnet (50383). The TS core reads its market
list from the markets SDK; Python has no SDK, so the spot markets are listed
here, as read from the Tokyo indexers on 2026-12-07. A market listed later is
missing until this table is updated; `npx tsx scripts/doctor.ts` shows the live list.

The chain ID you SIGN with must match the network you talk to. See
docs/gotchas.md.
"""
from __future__ import annotations

import os
from dataclasses import dataclass

NATIVE_SENTINEL = "0x28f34DeFd2b4CB48d9eE6d89f2Be4Bc601694c00"


@dataclass(frozen=True)
class Network:
    name: str
    chain_id: int
    native_symbol: str
    rpc_url: str


NETWORKS: dict[str, Network] = {
    "mainnet": Network(
        name="mainnet",
        chain_id=50321,
        native_symbol="SOMI",
        rpc_url=os.environ.get("RPC_URL", "https://api.tokyo.infra.mainnet.somnia.network"),
    ),
    "testnet": Network(
        name="testnet",
        chain_id=50383,
        native_symbol="STT",
        rpc_url=os.environ.get("RPC_URL", "https://api.hideki2.infra.testnet.somnia.network"),
    ),
}

# Old NETWORK values that still name a network.
_ALIASES = {"hideki": "testnet", "tokyo": "mainnet"}


def get_network() -> Network:
    raw = (os.environ.get("NETWORK") or "testnet").strip().lower()
    name = _ALIASES.get(raw, raw)
    if name not in NETWORKS:
        raise ValueError(
            f'Invalid NETWORK="{raw}". Use "testnet" (Somnia Tokyo testnet) or "mainnet" (Somnia Tokyo).'
        )
    return NETWORKS[name]


@dataclass(frozen=True)
class MarketMeta:
    symbol: str
    pool: str
    base_decimals: int
    quote_decimals: int  # USDso is 18 everywhere
    base_is_native: bool


MARKETS: dict[str, dict[str, MarketMeta]] = {
    "mainnet": {
        "SOMI:USDso": MarketMeta("SOMI:USDso", "0xE2bEE2309Eec9C67754c306b5e070a158c99773A", 18, 18, True),
        "USDC.e:USDso": MarketMeta("USDC.e:USDso", "0x7fF6542BAf5afD01AeAB8d5eED0F1598EBc33677", 6, 18, False),
        "USDT:USDso": MarketMeta("USDT:USDso", "0x84E2e5D6D55Bd327BC9835441621d657C29826b4", 6, 18, False),
        "WBTC:USDso": MarketMeta("WBTC:USDso", "0xdbe4760c5BB086aE15D2Bf8cC9B0CaF3A22f7902", 8, 18, False),
        "WETH:USDso": MarketMeta("WETH:USDso", "0xC517171260D7968ae9e8fEc54F71372A7bFb65c6", 18, 18, False),
    },
    "testnet": {
        "STT:USDso": MarketMeta("STT:USDso", "0xbE6c45bF96E1B4e5Ec4655BdaE0F23C0410DB35d", 18, 18, True),
        "WBTC:USDso": MarketMeta("WBTC:USDso", "0xD61bb202984E4c02DD6dbF51489A7ec6144e7AA0", 8, 18, False),
        "WETH:USDso": MarketMeta("WETH:USDso", "0xFd87D984Bcdd276C3C411C2590acB6a7fF8aB4fF", 18, 18, False),
    },
}


def default_spot_symbol(net: Network | None = None) -> str:
    """The network's native-coin market: SOMI:USDso on mainnet, STT:USDso on the testnet."""
    return f"{(net or get_network()).native_symbol}:USDso"
