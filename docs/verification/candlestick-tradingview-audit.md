# Candlestick results against TradingView

Audited September 25, 2026, approximately 09:10–09:23 UTC, before the US regular
session. ProCharting revision: `19c21ef8e6a593f511efad766c8e89a46b0661a4`.
Daily observations refer to September 24. No production behavior changed.

## Findings

Most sampled results match, but two defects produce different live results:

1. **Intraday bar selection:** an extra Yahoo quote at the session close becomes
   the scanner's current candle and hides patterns on the last trading bar.
2. **Comparison precision:** the JavaScript detector does not implement Pine's
   nine-decimal float-comparison semantics. Exact threshold cases produce both
   false positives and false negatives.

The evidence separates production scanner responses, calculations on real
provider candles, same-OHLC comparisons, and mocked UI tests.

## Reference and method

The requested TradingView MCP was used: `coin_analysis` for AAPL,
`advanced_candle_pattern` for NASDAQ, and `stock_prices` for AAPL, LLYVA, LXFR,
MVBF, and XPON. Daily OHLC from `stock_prices` agrees with the direct reference.
The MCP's advanced tool checks consecutive candle growth; it does not expose
the 44 named candlestick flags. Its empty result is not a named-pattern result.

The audit supplemented MCP with read-only POST requests to
`https://scanner.tradingview.com/america/scan`, obtaining OHLC and named
`Candle.*` flags in the same response. ProCharting histories came from production
`/api/stocks?symbol=...&interval=...&limit=600&confirm=true`. The actual
`scannerCandlestickPatternValues` function evaluated them. Two-hour/four-hour
calculations used `aggregateScannerSessionCandles` over hourly source bars,
matching the scanner's session anchor. Actual persisted flags were checked
separately through `/api/scanner`.

Reference sources:

- [Official All Candlestick Patterns v37.0](https://pine-facade.tradingview.com/pine-facade/get/STD%3BCandlestick%251Pattern%251All%251Candlestick%251Patterns/37.0).
- [Pine float comparison semantics](https://www.tradingview.com/pine-script-docs/language/type-system/).
- [Catalog and implementation reference](../tradingview-candlestick-reference.md).

Official source SHA-256:
`e851e8e852c00cecaeacf638644a349582cf646fdbd49d1eafbc97496241ca5c`.

## Broad sample

The daily sample contains the 200 largest common-stock listings by TradingView
market cap on NASDAQ, NYSE, and AMEX. All 44 flags were compared. The 42 positive
flags cover 40 symbols and 15 pattern types; rare patterns without positive
examples are not thereby validated.

Other intervals use AAPL, NVDA, MSFT, AMZN, GOOG, META, TSLA, JPM, WMT, XOM, UNH,
and AMD. Each row compares all 44 flags per symbol.

| Interval                 | Symbols | Comparisons | TV positive flags | Mismatches |
| ------------------------ | ------: | ----------: | ----------------: | ---------: |
| 1 day                    |     200 |       8,800 |                42 |          0 |
| 1 minute                 |      12 |         528 |                 1 |          1 |
| 5 minutes                |      12 |         528 |                 4 |          4 |
| 15 minutes               |      12 |         528 |                 3 |          3 |
| 30 minutes               |      12 |         528 |                 3 |          2 |
| 1 hour                   |      12 |         528 |                 3 |          2 |
| 2 hours, session-derived |      12 |         528 |                 3 |          0 |
| 4 hours, session-derived |      12 |         528 |                 2 |          0 |
| 1 week                   |      12 |         528 |                 5 |          0 |
| 1 month                  |      12 |         528 |                 3 |          0 |

Current daily OHLC matches within `1e-6` for 197/200 symbols. BRK.A, BRK.B, and
ECL differ without changing flags. Derived 2-hour/4-hour OHLC matches exactly.
Weekly/monthly data differs: META's weekly open is 680.299987792969 in
ProCharting versus 665.225 in TradingView. Those flags happen to match; this is
not proof of candle-data parity or of every historical predicate.

A production scan selecting all patterns returned 100 rows sorted by market
cap. Its intersection with the daily sample contains 39 stocks; all 1,716
stored flags agree with the recalculation and TradingView. BRK-A was outside
that page; a separate query confirmed its expected bearish Harami. A first
page is not the whole market.

## Intraday defect and cause

AAPL's final real five-minute bar starts at 19:55 UTC / 15:55 New York on
September 24: `O 336.73, H 336.731, L 335.86, C 335.89`. The lake then supplies
a 20:00 UTC / 16:00 New York row with `O = H = L = C = 335.920013427734` and
zero volume. Evaluating that extra row misses the bearish Marubozu.

The live AAPL scanner query returns no result for Marubozu Black at 5, 30, and
60 minutes. Each response is HTTP 200 with one candidate, one evaluated
candidate, and `complete: true`. TradingView's three corresponding flags are 1.

Excluding only the final flat, zero-volume session-end marker in diagnostic
copies removes **all 12 mismatches across 60 series / 2,640 comparisons**:

| Interval   | Mismatched patterns before exclusion                                                       |
| ---------- | ------------------------------------------------------------------------------------------ |
| 1 minute   | NVDA Doji                                                                                  |
| 5 minutes  | AAPL Marubozu Black; AMZN Long Upper Shadow; XOM Spinning Top White; UNH Long Lower Shadow |
| 15 minutes | MSFT Long Upper Shadow; META Long Upper Shadow; AMD Spinning Top White                     |
| 30 minutes | AAPL Marubozu Black; META Doji                                                             |
| 1 hour     | AAPL Marubozu Black; META Doji                                                             |

Fresh Yahoo AAPL 5-minute and 60-minute responses reproduce the cause:

```text
final quote timestamp:  1790280000 seconds = 20:00:00 UTC
regularMarketTime:     1790280001 seconds = 20:00:01 UTC
```

`services/market-data/src/upstream/stocks.ts:193` returns the series unchanged
when `candidate.time !== liveQuoteTime`. The one-second difference prevents
`omitYahooTerminalLiveQuote` from removing the quote. The exported
`parseYahooCandles` retains it from both saved upstream responses; changing
only diagnostic metadata to 20:00:00 makes the same parser remove it.
Production data was not modified.

The scanner reads the persisted tail at `services/scanner/src/db.ts:252` and
evaluates it at `services/scanner/src/snapshot-worker.ts:171`. Derived
2-hour/4-hour grouping excludes out-of-session hourly rows, explaining why
those samples avoid the problem. A correction needs to recognize the quote
using provider/session semantics, preserve genuine zero-volume bars, repair
affected persisted tails, and refresh scanner snapshots.

META's live text query also omitted the expected Doji, but matched 279
candidates and reported two missing evaluations. It is not used as the clean
production proof; AAPL's single-candidate queries have complete coverage.

## Precision defect and cause

Pine's documentation says comparison operators round float operands to nine
fractional digits. The port directly compares JavaScript doubles at
`packages/scanner-core/src/candlestick-patterns.ts:198` and subsequent shape
and recognition predicates, including strict shadow tests at lines 416–417.

The same-response audit covers 5,195 US common stocks × seven shape-only
patterns = **36,365 comparisons**. Every row reports 15-minute delayed data;
the US session had not opened. The seven patterns are Doji, Dragonfly Doji,
Gravestone Doji, Long Lower Shadow, Long Upper Shadow, Spinning Top Black, and
Spinning Top White. No fields are missing.

The **actual production detector** on that OHLC differs in 14 flags across
12 symbols. An independent implementation of the official Pine predicates
produces the same differences. Applying Pine's comparison rounding to that
independent implementation reduces mismatches to zero. This isolates numeric
semantics without a second provider or historical warmup.

MVBF is a concrete example:

```text
O 29.77  H 30.155  L 29.555  C 29.8
body:        0.030000000000001137
5% of range: 0.030000000000000072
JavaScript:  body <= cutoff is false
Pine:        0.03 <= 0.03 is true
```

Targeted production queries confirmed **12 differing flags across 10 stocks**,
all HTTP 200 with complete reported coverage:

| Symbol | Pattern            | TradingView | Live ProCharting |
| ------ | ------------------ | ----------: | ---------------: |
| LXFR   | Doji               |           0 |                1 |
| MVBF   | Doji               |           1 |                0 |
| MVBF   | Spinning Top White |           0 |                1 |
| XPON   | Doji               |           1 |                0 |
| XPON   | Spinning Top Black |           0 |                1 |
| AREC   | Long Lower Shadow  |           0 |                1 |
| FC     | Long Lower Shadow  |           0 |                1 |
| PLYX   | Long Lower Shadow  |           0 |                1 |
| AEXA   | Long Upper Shadow  |           0 |                1 |
| PETS   | Long Upper Shadow  |           0 |                1 |
| RNAZ   | Long Upper Shadow  |           0 |                1 |
| PRT    | Long Upper Shadow  |           0 |                1 |

The other two same-OHLC calculation differences are EFSI Gravestone Doji and
LLYVA Long Lower Shadow. Their stored live flags happen to agree with TV.
EFSI's scanner row uses float-expanded OHLC while its refreshed chart route
returns decimal OHLC. Thus a calculation difference must not automatically
be counted as a live scanner difference.

A correction should implement Pine comparison semantics at the predicate
boundary, retain full precision in arithmetic/averages, cover equality cases
in regression tests, and rebuild snapshots. Rounding all input prices or
adding a generic epsilon is not the same rule.

## Verification and evidence

The focused detector/session suites passed **61 tests**. Both candlestick
Playwright tests passed. CDP recorded zero runtime exceptions, zero console
errors, and six scanner HTTP 200 responses; neither trace contained HTTP or
request failures. The browser tests verify the 44-option checklist, OR
selection, intervals, local presets, select/clear all, and the 390px layout.
They use three mocked scanner rows and mocked account storage, so they do not
prove live detector parity. Passing tests do not negate these live findings.

```sh
rtk proxy node --experimental-strip-types --test services/scanner/tests/candlestick-patterns.test.mts services/scanner/tests/candlestick-timeframes.test.mts
rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner-candlestick.spec.ts --trace on
```

[Structured evidence](candlestick-tradingview-evidence.json) preserves counters,
affected OHLC, live outcomes, and parser proof. Full public responses and replay
scripts remain locally in `.cache/verification/candlestick-tv/`,
`.cache/verification/candlestick-tv-backend/`, and
`.cache/verification/candlestick-tv-ui/`. Re-fetching after new bars arrive can
change results; saved observations reproduce these counts.

The observed MVBF arithmetic is reproducible without network access:

```sh
rtk proxy node --experimental-strip-types --input-type=module -e 'import {scannerCandlestickPatternValues} from "./packages/scanner-core/src/candlestick-patterns.ts"; console.log(scannerCandlestickPatternValues([{time:0,open:29.77,high:30.155,low:29.555,close:29.8,volume:0}]));'
```

Inspect `Candle.Doji` and `Candle.SpinningTop.White`. A live AAPL request uses
`assets=stocks`, `query=AAPL`, and JSON `filters` equal to
`[{"field":"candlestickPattern","operator":"is","value":"","patterns":["marubozuBlackBearish"],"timeframe":"5"}]`.

Task-created screenshots, traces, and test-results were cleaned after
inspection. Port 3100 was released. Existing build artifacts and TypeScript
configuration were preserved; no environment files changed.
