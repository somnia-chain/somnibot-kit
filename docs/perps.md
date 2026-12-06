# Perps

The `perp-*` strategies trade SomniaX perpetual futures on Somnia Tokyo:

| `NETWORK` | Chain | Gas | Where you trade |
| --- | --- | --- | --- |
| `testnet` (default) | Somnia Tokyo testnet, 50383 | STT | the [SomniaX testnet app](https://app.testnet.somniax.io) and Perps Arena |
| `mainnet` | Somnia Tokyo, 50321 | SOMI | [SomniaX](https://app.somniax.io), where perps are in early access |

Start on the testnet. On mainnet a bot sends real orders only with `DRY_RUN=false` **and**
`MAINNET_CONFIRM=yes`. With `DRY_RUN=true` (the default) it reads the real markets and your
real account and sends nothing, no confirmation needed. `DRY_RUN=false` without
`MAINNET_CONFIRM=yes` is refused at startup.

Until December 2026 `NETWORK=testnet` sent perp bots to the Shannon testnet (chain
50312). It now means the Somnia Tokyo testnet, and perp bots no longer run on Shannon:
a position left there is not managed after the upgrade. `npm run perp:doctor` prints
the chain a bot will use, and perp-starter's startup line names it too.

| Strategy | What it does |
| --- | --- |
| [perp-starter](../strategies/perp-starter) | Opens one position and closes it at a take-profit or stop-loss. |
| [perp-maker](../strategies/perp-maker) | Rests a bid and an ask around the mark and skews them to stay flat. |
| [perp-funding](../strategies/perp-funding) | Holds whichever side funding pays, and steps aside when the rate drops. |
| [perp-guard](../strategies/perp-guard) | Not a trader: trims or closes positions as margin health falls. |

Run `npm run perp:doctor` first. It lists the markets, their live marks and books, and
says whether your key is ready to trade.

## Trade your SomniaX account with a trading key

You do not hand the bot your account's key. You give the bot a key of its own and link
it to your account in the app. The bot can then place, cancel and reduce orders for
your account, and every fill lands in your account. It cannot withdraw or send funds.

1. **Make a bot key.** Any new EOA works, for example `cast wallet new`. Keep it apart
   from your account's own key.
2. **Link it.** In the app, open your wallet and choose **Link a bot**. Paste the bot's
   address, keep **Perps** ticked, and press **Add bot**. The bot pays for its own
   orders in the gas coin (STT on the testnet, SOMI on mainnet); the same screen can
   offer to send it some, or send it to the bot's address yourself.
3. **Fund perps margin.** Perps orders only use margin that is already in your Perps
   account. On the perps page, open **Perps ⇆ Spot**, move USDso from **Spot wallet**
   to **Perps account**.
4. **Run the bot** with the bot key as `PRIVATE_KEY` and your account as
   `OWNER_ADDRESS`:

```bash
NETWORK=testnet
PRIVATE_KEY=0x...
OWNER_ADDRESS=0x...
STRATEGY=perp-starter
PERP_SYMBOL=ETH-PERP
PERP_NOTIONAL_USDSO=20
DRY_RUN=true
```

`STRATEGY` is only read on Railway; locally, run `npm start -w perp-starter`. Read the
dry-run logs first, then set `DRY_RUN=false`.

At startup each strategy checks the link and exits with a message if the bot key
cannot trade that market for your account.

Linking covers the perp markets that exist when you link. When a market is listed
later, add the same bot address again with **Link a bot**: the app only grants
what is missing, so the new markets get covered. `npm run perp:doctor` shows how
many markets the key covers and names the rest.

Competition credit (the Perps Arena airdrop on the testnet) is a voucher, and a voucher
only trades on the markets it allows. On any other market the bot says so and opens
nothing; pick a market the credit covers, or fund the account yourself.

What a trading key cannot do, and how the strategies handle it:

- **Leverage** is your account's setting. The bot reads it and leaves it alone; change
  it in the app.
- **Stop orders** can only be armed by the account itself. perp-starter therefore
  watches its take-profit and stop-loss and closes the position when the mark crosses
  one. That only works while the bot is running. Stops the account armed itself are
  separate: perp-starter neither cancels them nor relies on them, and whichever
  triggers first closes the position.
- **Margin** is not pulled from your spot wallet automatically. Move it to Perps first
  (step 3).

Leave `OWNER_ADDRESS` blank to trade the key's own perps account instead. That key then
needs USDso in its own MarginBank and gas of its own. In that mode perp-starter arms its
take-profit and stop-loss as real stop orders, each locking a small deposit in the gas
coin until it fires or is cancelled, and cancels them when it stops.

- If arming fails, it logs `could not arm the bracket` and watches the exits itself
  instead, which then only act while it runs. When arming works, the log names the
  bracket's stops by id (`armed a long bracket … (#id)`). `npm run perp:doctor` counts
  every pending stop on the account, including stops the bot did not arm.
- If a leg of its bracket is cancelled by hand, it watches that level itself from the
  next check. It reads its own stops from the registry, not the indexer, so a cancelled
  leg is seen at once.
- It manages the position it opened or found at startup. If that position turns to the
  other side, it stops and leaves the new one to the account, and
  `PERP_FLATTEN_ON_EXIT` does not close it.
- Stops armed before it started are the account's: it does not cancel them, not even
  when it stops, and each keeps its deposit locked until it fires or is cancelled.
- On a market without a stop registry (see below) it watches the exits itself, and they
  only act while the bot runs.

## On mainnet

Read these before the first live run. `npm run perp:doctor` with `NETWORK=mainnet`
shows the markets and your account without sending anything.

- **Position limit.** Each account has a limit per market, about a fifth of the
  market's open interest cap, and resting orders on the same side count toward it.
  An order past it reverts with `MaxPositionSizeExceeded()`.
- **Stop orders cost SOMI.** Each pending take-profit or stop-loss locks the registry's
  fee (`somiPaymentPerOrder()`), refunded on cancel. perp-starter reads it at startup.
- **Some markets take no stop orders.** A market listed without a stop registry (today
  LIT-PERP and the RWA markets, such as XAU-PERP and NVDA-PERP) cannot hold a
  take-profit or stop-loss. There perp-starter watches its exits itself, as it does
  with a trading key.
- **One trader per account while a bot closes.** An ordinary perp order has no
  reduce-only flag. A bot re-reads the position right before it closes and never sends
  more than is open, but a manual close that lands between that read and the bot's
  order can still let the order open a position the other way. Do not trade the
  account by hand, or with another bot, while one is closing.
- **Price bands.** A resting order too far through the mark reverts with
  `OrderPriceOutsideBand`. See [Orders](https://app.somniax.io/docs/trading/perp/orders).

The full mainnet reference is [Perps for developers](https://app.somniax.io/docs/developers/perps).

## On Railway

Use the same template as the other strategies (see [railway.md](railway.md)) and paste
the block above into **Variables → RAW Editor** with your bot key. The baked
`NETWORK=testnet` puts a `perp-*` service on the Somnia Tokyo testnet; for mainnet set
`NETWORK=mainnet`, and `MAINNET_CONFIRM=yes` once the dry run looks right.
