# Candlestick TradingView parity fixes

Local verification completed September 25, 2026. **Production deployment,
persisted-data repair, and the fresh live comparison are pending.**

The [original audit](candlestick-tradingview-audit.md) identified two causes of
different results: JavaScript comparisons at exact pattern thresholds and an
extra Yahoo session-end quote becoming the current intraday candle.

## Changes

The detector now compares operands rounded to nine decimal places, as Pine does.
Arithmetic and moving averages retain their precision; midpoint and relative
shadow formulas follow the published Pine source. The scanner writes
`scanner-v11` snapshots and withholds older `Candle.*` values until rebuilt while
preserving compatible reads for other indicator fields.

The Yahoo parser recognizes a terminal flat, zero-volume observation at the
provider's declared regular-session end even when `regularMarketTime` has moved
one second beyond it. Historical trading periods handle the case where current
session metadata already describes the next trading day. Ordinary zero-volume
bars remain valid.

The separate `repair-terminal-quotes` maintenance command uses an authoritative
Alpaca calendar to identify persisted Yahoo/legacy markers for confirmed US stock
exchanges and native 1m/5m/15m/30m/1h intervals. It defaults to a dry run. Applying
requires a new audit file, flushes original row data before deletion, checks the
entire tuple and exact ingestion timestamp against concurrent rewrites, and uses
the existing deletion triggers to invalidate source revisions and queue refreshes.
No production repair is claimed by this report yet.

## Saved comparison

The final detector, including the Pine midpoint formula, was run on the original
immutable captures. The [structured evidence](candlestick-tradingview-fix-evidence.json)
records source and payload hashes.

| Scope                                              | Comparisons | Before differences | After differences |
| -------------------------------------------------- | ----------: | -----------------: | ----------------: |
| 5,195 TradingView OHLC rows × seven shape patterns |      36,365 |                 14 |                 0 |
| 200 production daily histories × 44 patterns       |       8,800 |                  0 |                 0 |
| 12 symbols × nine other intervals × 44 patterns    |       4,752 |                 12 |                12 |

The last row deliberately reuses unmodified histories containing the old terminal
markers. Removing only the final flat, zero-volume 16:00 New York marker in a
diagnostic copy eliminates all 12 differences across 60 intraday series. That
counterfactual is separate from the provider fix and live production results.

The actual corrected parser was also run on the two original Yahoo AAPL payloads
without changing metadata. Five-minute output changes from 391 to 390 candles;
hourly output changes from 36 to 35. Both terminal markers disappear and the
preceding real candles remain. Existing stored data still needs the separate repair.

The full scanner suite passed 370 cases with no failures; its one skipped optional
PostgreSQL case then passed separately, covering all 371 cases. Market data passed
389 cases with no failures and one skip because real `flock` is unavailable on macOS.
The repair suite passed all 11 cases, including conditional deletion against
PostgreSQL. After the final provider type annotation, its focused suite passed
106/106. The market-data build and market-data/scanner/app TypeScript checks passed.

## Browser proof

The focused candlestick Playwright suite passed both cases in 13.7 seconds. It
checks all 44 choices, intervals, OR selection, saved-screen restoration,
select/clear all, independent daily/weekly chips, and the 390px menu layout.
CDP recorded zero runtime exceptions, zero console errors, and six scanner
responses, all HTTP 200. Neither trace contained page, HTTP, or request failures.

These cases use three synthetic scanner rows and mocked account storage. They
prove UI wiring and local persistence. They do not prove live pattern calculations,
provider coverage, or account synchronization. Screenshots were inspected and
removed with traces and test output. Port 3100 was released; existing build
directories and TypeScript configuration were preserved.

## Repeat after deployment

After the provider/scanner release, audited data repair, and snapshot refresh,
collect fresh TradingView flags with same-response OHLC and timestamps. Compare
the prior 200-stock daily universe and 12 symbols across nine other intervals,
then query the live scanner for the prior ten precision-affected stocks and AAPL
bearish Marubozu at 5/30/60 minutes. Require complete coverage before interpreting
an absent scanner row as a negative result. Retain raw live bars unchanged.

Local replay tools and full captures remain under
`.cache/verification/candlestick-tv-fix/`. Monthly files use `monthly`, avoiding
the `1m`/`1M` collision on case-insensitive filesystems. Fresh collection writes a
new directory and records request/receipt times, candle timestamps, raw responses,
source hashes, and coverage. Results from a later trading bar may differ from the
saved September 24 observations.
