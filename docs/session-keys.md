# Session keys (split-key trading)

The single biggest risk of running a bot 24/7 is that the key it signs with lives on a server.
If that box is compromised, a raw private key means drained funds. SomniaX's **operator**
(split-key) model removes that: your bot runs with a **hot key that can place and cancel orders
but can never move funds**.

## The model

Two keys, two roles:

- **Fund key (owner)** — cold, used rarely. Holds the money. Deposits working capital into the
  pool's vault and grants the operator permission. This is the only key that can withdraw.
- **Operator key (the bot)** — hot, on the server. Places/cancels orders **on the owner's behalf**
  via `placeOrderFor` / `cancelOrderFor`. It can't deposit, withdraw, or grant approvals — those
  are owner-scoped — and every fill settles to the **owner's** vault, never the operator's.

Authorization is recorded in the on-chain **OperatorPermissionsRegistry**, per function selector,
and the pool enforces it inside every `placeOrderFor` / `cancelOrderFor`. Revocation is immediate.

## Setup (once, with the fund key)

```bash
# grant a hot key, top the USDC.e:USDso vault up to 50 USDso of working capital:
PRIVATE_KEY=<fund key> \
OPERATOR_ADDRESS=0x<hot bot key address> \
OP_SYMBOL=USDC.e:USDso OP_DEPOSIT_USDSO=50 \
npx tsx scripts/operator-setup.ts
```

This puts the pool in manual vault mode, tops the vault up to the capital you ask for, and grants
the operator the `placeOrderFor` + `cancelOrderFor` selectors. (Set `OP_DEPOSIT_BASE` too if your
strategy also sells the base, e.g. a two-sided market maker. On a native-base market such as
`STT:USDso` or `SOMI:USDso` the base is the network's coin, and the script deposits it with the
pool's `depositNative`, paid from the fund key's balance.) `OP_DEPOSIT_USDSO` and
`OP_DEPOSIT_BASE` are the least each vault side should hold, not amounts to add. Every step reads
the chain first and does only what is missing, and the script prints the state before and after.
It funds the vault and checks manual mode and both targets before it grants the operator, so the
operator cannot trade the vault while it is being funded. If anything may already be trading the
vault (the operator holds a grant, or the owner has resting orders, whoever placed them), the
script will not top up or switch manual vault mode unless `OP_BOT_STOPPED=yes` confirms no bot is
trading it, because fills during those changes would make the result meaningless. It reports the
setup ready only if manual mode, both targets and both grants all still hold after the grant, and
it resets any ERC-20 allowance left to the pool (manual vault mode draws from the vault). Amounts finer than the token's decimals are refused rather than rounded. If a run
stops partway, wait until the fund key has no unconfirmed transactions (the script refuses to
start while it has any, since a deposit still in flight is not in the vault balance yet), then
run the same command again. Run one setup at a time for an owner and pool: two runs started
together can both see the same shortfall and both top it up.

Before the fund key signs anything, the script checks which pool it is about to fund. The
market list comes from the indexer, so the pool must also be one of the kit's known pools
(`KNOWN_SPOT_POOLS` in `packages/core/src/config/pools.ts`) or one you add with
`EXTRA_SPOT_POOLS=<SYMBOL>=0x<pool>` after checking it on the explorer; keep the same setting for
the bot, which reads that list too. `OP_POOL=0x<pool>` pins the address you expect. On chain, the pool must be listed in the
network's SpotPoolRegistry, its token contracts must spell the market's symbol, their decimals
come from those contracts, and the pool must answer to the network's operator registry. Any
mismatch stops the script with nothing signed. Every strategy runs the same pool checks when it
loads a market.

## Run any strategy in operator mode

Set `OWNER_ADDRESS` and use the **operator** key as `PRIVATE_KEY` — every strategy in this kit then
routes its orders through `placeOrderFor` automatically (no code changes):

```bash
# in the strategy's .env:
PRIVATE_KEY=<operator key>
OWNER_ADDRESS=<fund address>
```

Under the hood, `Pool.place` / `Pool.cancel` detect `ctx.owner` and call the operator entrypoints.
Orders draw from — and settle to — the owner's vault.

## Using the helpers directly

```ts
import { createChainContext, Pool, setManualVaultMode, depositVault, grantOperator } from "@somnibot-kit/core";

// owner (fund key) — one-time:
const fund = createChainContext(FUND_KEY);
await setManualVaultMode(fund, poolAddress, true);
await depositVault(fund, poolAddress, usdsoAddress, amountRaw);
await grantOperator(fund, poolAddress, operatorAddress); // place + cancel

// operator (bot) — set ctx.owner and just trade:
const op = { ...createChainContext(OPERATOR_KEY), owner: fundAddress };
const pool = await Pool.load(op, "USDC.e:USDso");
await pool.place({ isBid: true, price: 0.9999, qty: 5, orderType: 3 /* PostOnly */ }); // → placeOrderFor
```

## Notes & caveats

- **Grant only what you need.** `operator-setup` grants place + cancel. `reduceOrderFor` is a
  separate selector — grant it only if your bot reduces orders.
- **Per pool.** Each pool is its own vault and its own grant. Set up each market you'll trade.
- **Global grants** (`setOperatorApprovalGlobal`) cover every registered pool, *including ones the
  admin adds later* — convenient, but broader. The per-pool grant used here is the tighter default.
- **Manual vault mode** means the operator draws from the vault, not the wallet — so keep the
  vault funded; top it up from the fund key as it depletes.
- **`getOwnOpenOrders()` is caller-scoped.** In operator mode it returns the *operator's* orders
  (none) — your strategy should track the order ids it placed (the ones here do), or read the
  owner's orders from the owner key.
- Verified live on Somnia mainnet: an operator key placed and cancelled an order for the owner,
  and the order settled to the owner — the operator never held funds.
