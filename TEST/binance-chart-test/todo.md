# Fix: stock prices render with too many decimals (NVDA "190.01000000")

Reported: on NVDA every price shows a long tail of zeros; two decimals is all the
instrument needs.

## Root cause (verified against both live feeds)

Every price label in the app — axis, price line, crosshair, OHLC legend, watchlist
price/change cells, data window — takes its decimals from `getPriceDecimals(symbol,
value)` in `app/page.tsx`, which *learns* an instrument's precision from the values
its feed delivers and remembers the maximum. Two things break that assumption on the
stocks/indices venue:

1. **Yahoo serialises candles as float32.**
   `GET query1.finance.yahoo.com/v8/finance/chart/NVDA` →
   `close: [190.00999450683594, 195.0399932861328, 206.63999938964844, ...]`.
   `190.00999450683594.toFixed(8)` is `"190.00999451"` — no trailing zeros to strip —
   so the helper counts **8** decimals and every stock price is padded to 8 places.

2. **Alpaca (intraday) sends real sub-penny prints.**
   `GET data.alpaca.markets/v2/stocks/NVDA/bars?timeframe=1Min` →
   `... 211.105, 210.935, 211.545, 210.745 ...`. Those odd-lot / price-improved
   prints are finer than the instrument's tick, so intraday learns **3** decimals.

## Plan

- [x] Trim float32 noise before counting digits, so a value's *real* precision is
      what gets learned (fixes cause 1 for every Yahoo-backed symbol)
- [x] Cap the stocks/indices venue at its regulated tick — $0.01 at or above $1,
      $0.0001 below — the way TradingView's per-symbol pricescale does (fixes cause 2,
      and keeps sub-$1 stocks at the 4 decimals TV shows them with)
- [x] Leave crypto venues alone: Binance/Bybit send prices as exact decimal strings,
      and the learned precision is what keeps XRP at `1.0802` instead of `1.08`
- [x] Verify in the running app on both feeds (daily = Yahoo, intraday = Alpaca) and
      re-check a crypto symbol for regressions
- [x] Update `ARCHITECTURE.md` (its precision section documents this helper)
- [x] Commit, push, clean up screenshots

## Review

Two edits, both in `app/page.tsx`, both inside the precision helpers every price
label already funnels through — no call site changed.

1. `countPriceDecimals()` now counts the digits of `Number(value.toPrecision(7))`
   rather than the raw double. Float32 carries ~7 significant decimal digits, so
   re-reading at that width erases exactly the storage noise Yahoo introduces and
   leaves any genuine digit untouched. The old float64 trim (`1857.2299999999999`)
   is subsumed by it.
2. `getPriceDecimalsCap()` (new, 4 lines) caps `stocks`/`indices` symbols at the
   regulated equity tick — 2 decimals at or above $1, 4 below — and
   `getPriceDecimals()` applies it. Crypto venues return `MAX_PRICE_DECIMALS`, so
   their learned precision is unchanged.

**Verified in the running app** (dev server, both feeds live, market open):

| Symbol | Feed | Shown |
| --- | --- | --- |
| NVDA 1H | Alpaca intraday (sends `211.105`) | `O 211.49 H 211.65 L 211.08 C 211.08`, axis `250.00…`, badge `211.08` |
| NVDA 1D | Yahoo float32 (sends `190.00999450683594`) | `O 211.49 H 212.17 L 209.05 C 211.16`, badge `211.16` |
| SNTI 1D | sub-$1 equity | `0.3977`, `O 0.3888 H 0.4010 L 0.3742` — finer tick kept |
| BTC / XRP / DOGE / AVAX | Binance | `64,084.01` / `1.0757` / `0.07035` / `6.712` — unchanged |

Legend, price axis, last-price badge, buy/sell buttons, indicator values and the
watchlist/details panel all agree. `npx tsc --noEmit` clean; `npm test` — all five
suites pass; no console errors.

**Known trade-off:** the cap keys off the current price, so a stock between $1 and
$10 whose feed publishes 4-decimal values (e.g. CENN `3.4192`) now renders `3.42`.
That matches the regulated tick and TradingView's display for the overwhelming
majority of equities; a per-symbol pricescale endpoint would be the only way to
follow the handful of exceptions exactly.
