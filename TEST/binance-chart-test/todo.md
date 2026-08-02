# Price-line vs watchlist mismatch + countdown removal

## Problem 1 — price on the right price line does not match the watchlist

**Measured (Playwright, BTCUSDT 4H):** sampling the price-axis label and the
watchlist/details price at the same instant every 500 ms, **5 of 24 samples
disagreed (~21% of the time)** — e.g. axis `63,106.99` while the watchlist showed
`63,106.00`.

**Root cause — two different data paths running at different rates:**

| | source | refresh |
|---|---|---|
| Price line / axis label | live Binance kline WebSocket → `chartPanes[i].candles.at(-1).close` (`app/page.tsx:19166-19176`) | every trade |
| Watchlist row + details price | REST `/api/binance/ticker24` poll (`app/page.tsx:9734`, `10787`) | 5 s poll (`WIDGETBAR_QUOTE_POLL_MS`) behind a 4 s server cache (`CACHE_MS`) → up to ~9 s stale |

The REST value itself is correct (verified: our route and `api.binance.com` both
returned `63106.99`); it is simply **older** than the streamed candle close. So
the same symbol shows two different numbers in the same viewport.

**Fix:** the chart already streams the live price for every charted symbol — reuse
it. Build a `symbol → live last` map from the panes and use it for the watchlist
rows/details of any symbol currently on a chart, recomputing the 24h
change/percent from the 24h open so the change column stays consistent.

## Problem 2 — "the watch" on the price line

The `2:27:36` under the last-price label is TradingView's **"Countdown to bar
close"** timer (`formatCountdown`, rendered as the label subtext at
`app/page.tsx:19272-19284`). We shipped it defaulting **on**; TradingView ships it
**off**. Turning the default off both removes the clutter the user did not
recognise and improves TV parity — the toggle stays in Price scale settings.

## Checklist

- [x] Reproduce and measure the mismatch with Playwright
- [x] Confirm the REST value is correct and the gap is staleness, not a bad number
- [x] Add `liveLastBySymbol` (symbol → streamed last close) derived from `chartPanes`
- [x] Add `resolveWatchlistQuote()` that overlays the live last + recomputed 24h change
- [x] Use it at the 3 consumption sites: details panel, watchlist rows, advanced view
- [x] Default `showCountdown` to `false`
- [x] Verify with Playwright: 0 mismatches over a sampling window, no countdown drawn
- [x] Update ARCHITECTURE.md
- [x] Review section

## Follow-up — countdown still showing after the default change

**I got the first diagnosis wrong.** I checked one fresh test-browser profile, saw its
stored layout had no `priceScaleAppearance`, and concluded saved layouts never persist
it. They do: `createSavedPaneSnapshot` writes the whole object, so **every layout saved
while the countdown defaulted on carries `showCountdown: true`** and keeps drawing the
timer no matter what the default becomes.

Reproduced by seeding a layout with `showCountdown: true` → badge measured 38px
(countdown showing) even with the new default.

**Fix:** `stripLegacySavedCountdownPreference()` deletes that key from stored layouts
once, guarded by `procharting.migrations.countdownDefaultOff`. Runs a single time, so a
deliberate re-enable saved afterwards persists normally. Layouts are localStorage-only
(no server copy), so this is complete coverage.

Verified on the dev server from the seeded legacy state: badge 30px (countdown gone),
key stripped from storage, flag `done`, toggle still re-enables it (38px), price moving
and matching the watchlist (0 mismatches).

- [x] Reproduce the persisted-layout regression
- [x] Add the one-time migration
- [x] Verify from the legacy state on the dev server

## Follow-up 2 — watchlist prices look static (measured on production)

Measured on `procharts.thefiscalwire.com`, 30s window, distinct values per row:

```
BTC 3   ETH 7   SOL 4   BNB 3   ADA 3
XRP 1   DOGE 1  AVAX 1  LINK 1        <- frozen
```

The poll was fine. The **formatting** was destroying the movement:

| symbol | real feed value | app showed | digits lost |
|---|---|---|---|
| XRP | 1.0802 | `1.08` | 2 |
| LINK | 8.276 | `8.28` | 1 |
| AVAX | 6.578 | `6.58` | 1 |
| DOGE | 0.07011 | `0.0701` | 1 |

`formatWbPrice` bucketed decimals by magnitude (`>= 1 -> 2`), so XRP ticking
1.0802 -> 1.0817 rendered as `1.08` the whole way and only appeared to change once a
move crossed a whole cent — exactly "static, changes only after refresh". The chart's
`formatPrice` was worse: hardcoded 2 decimals, so charting XRP showed `O1.08 H1.08
L1.08 C1.08` and would have re-broken the price-line/watchlist match.

**Fix:** one shared rule, `getPriceDecimals(symbol, value)` — derives precision from the
values the feed sends (already tick-aligned) and remembers the per-symbol maximum so it
cannot flicker narrower. Used by the price axis, last-price badge, crosshair, drawing
labels, OHLC legend, buy/sell buttons and every watchlist cell; the axis width is
measured with it too. Derived from data rather than a tick-size endpoint so one rule
covers all seven venues.

Verified on the dev server, 30s: XRP `1.0809 -> 1.0811`, DOGE `0.07013 -> 0.07014`,
AVAX `6.571 -> 6.572`, LINK `8.271 -> 8.270` — all previously frozen. Charting XRP:
axis, row, details and legend all read `1.0810`, 0 mismatches over 30 samples, legend
`O1.0795 H1.0818 L1.0773 C1.0810`. BTC/ETH/SOL/BNB still 2 decimals.

- [x] Measure the frozen rows on production
- [x] Identify formatting (not the poll) as the cause
- [x] Add the shared per-instrument precision
- [x] Wire chart + watchlist surfaces to it
- [x] Verify movement and cross-surface agreement on a low-priced symbol

## Review

### Changes

**`app/page.tsx`**

1. `DEFAULT_PRICE_SCALE_APPEARANCE.showCountdown: true → false` (1 line). The
   countdown timer no longer renders under the last-price label; the "Countdown to
   bar close" checkbox in Price scale settings still turns it on.

2. New `liveLastBySymbol` memo — maps every charted symbol to the last close of
   its newest streamed candle (the exact value the price line draws).

3. New `resolveWatchlistQuote(symbol)` helper — returns the polled quote with
   `last` replaced by the streamed price when that symbol is charted, and
   `change`/`changePercent` recomputed against the 24h open (`polledLast -
   polledChange`) so the change column stays consistent with the live price.
   Falls back to the untouched polled quote for symbols that are not charted.

4. Three call sites now go through the helper instead of reading
   `watchlistQuotes` directly: details panel, watchlist rows, advanced view.

### Verification

Playwright, BTCUSDT 4H, 40 samples at 500 ms:

- before: 5/24 mismatches (~21%)
- after: **0/40 mismatches**, and the axis label agreed with the details price and
  the watchlist BTC row on every sample
- price-label height is back to the no-countdown `30 px`; no `H:MM:SS` subtext
  drawn on the price line
- switching symbol (BTC → ETH) keeps them in lockstep

### Notes

- No new UI elements or styles were introduced (a value fix plus turning an
  existing feature's default off), so the `design/` gallery flow was not
  triggered.
- Non-charted watchlist rows keep the 5 s poll — they have no price line beside
  them to contradict, and streaming all 40 would add a socket for no visible gain.

## Follow-up 3 — "live in any asset", not just the venues I happened to test

SKHYNIXUSDT is a Binance **USD-M futures** symbol. Auditing the quote paths showed only
two of nine venues had a quote source at all:

| venue | quote source before |
|---|---|
| binance-spot | `/api/binance/ticker24` — but only a **hardcoded** symbol list |
| stocks / indices | `/api/stocks/snapshots` |
| binance-futures, binance-coinm, bybit-spot, bybit-futures, bybit-inverse | **none** |

So any user-added spot symbol, and every symbol on the five uncovered venues, had
nothing to refresh it and sat frozen at whatever first populated it. The existing
`/tickers` routes could not help — they are exchangeInfo symbol catalogs, not prices.

**Fix (general, not per-symbol):**
1. New `/api/crypto/quotes?venue=&symbols=` covering all six crypto venues in one
   normalized shape. Binance spot takes a symbol list; futures/COIN-M/Bybit only serve
   one symbol or the whole book, so those fetch the book once and filter behind the same
   4s cache. Bybit's fractional `price24hPcnt` / `prevPrice24h` are normalized to the
   Binance `priceChange` / `priceChangePercent` shape.
2. The browser now groups the **active watchlist's** symbols (plus the charted one) by
   venue and polls each group independently — one venue failing cannot blank the rest.
3. `resolveWatchlistQuote` falls back to the streamed price for a charted symbol with no
   quote yet, so a chart is never paired with an em dash.

Verified with a watchlist holding a Binance-futures, a Bybit and two spot symbols:
SKHYNIXUSDT went from frozen to **6 distinct values in 25s** (1,101.94 -> 1,101.95);
charting it gave axis = row = details = `1,101.97`, 0 mismatches over 30 samples.
Route checks: `binance-futures` -> SKHYNIXUSDT 1101.77, `bybit-spot` -> BTCUSDT 63135.8.

- [x] Audit quote coverage across all nine venues
- [x] Add the unified crypto quote endpoint
- [x] Poll the real watchlist grouped by venue
- [x] Live-stream fallback for charted symbols

## Follow-up 4 — a chart is only as live as its stream host

Testing SKHYNIXUSDT (Binance USD-M futures) the price line sat frozen. Isolating the
stream from this environment, 15s each:

| host | messages |
|---|---|
| `stream.binance.com` (spot) BTCUSDT | 6 |
| `fstream.binance.com` (futures) BTCUSDT | **0** |

BTC futures pushes constantly, so 0 means this network cannot receive futures stream
data — the socket completes its TLS handshake and then delivers nothing. That also means
the frozen price line I measured on *both* localhost and production was my own network,
not proof of a production bug, and I could not verify futures chart streaming from here.

It does expose a real fragility: the app's `feedStatus` flips to `live` when SUBSCRIBE is
sent, not when data arrives, so a silently dead stream looks healthy while the chart
stops. The venue quote poll does not share that failure mode.

**Fix:** when a pane's newest candle has not moved across two consecutive quote polls
(~10s), treat the stream as idle and let the polled price drive the candle. A live
stream always wins — its ticks keep changing the close, so the fallback never engages.

Verified with the futures stream still dead: SKHYNIXUSDT price line went from frozen to
**6 distinct prices in 35s** (1,119.29 -> 1,118.99), 0 mismatches against the watchlist.
BTC spot (live stream) showed **0 bounce-backs** — no stale-poll flicker.

- [x] Isolate stream delivery per host
- [x] Establish the frozen line was environmental, not a prod regression
- [x] Add the idle-stream fallback
- [x] Confirm no jitter where the stream is healthy
