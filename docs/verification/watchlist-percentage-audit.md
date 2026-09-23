# Watchlist percentage audit: missing previous-session daily candle

Observed September 23, 2026, during the US regular session (America/New_York, EDT). This is read-only production and provider evidence.

## Updated implementation: live provider check

At 2026-09-23T15:02:24.869Z, the locally updated snapshot route returned HTTP 200
using real Yahoo responses, without mocked market data. All six official
previous closes match the independent references below. Daily provenance is
null because the previous-session daily candles remain incomplete.

| Symbol | Regular price | Official previous close | Daily change |
| --- | ---: | ---: | ---: |
| ALAB | 358.295 | 363.46 | -1.421064% |
| MCD | 239.664 | 250.35 | -4.268424% |
| AAPL | 338.21 | 339.75 | -0.453274% |
| NVDA | 226.156 | 228.87 | -1.185826% |
| MSFT | 499.79 | 498 | 0.359438% |
| SPY | 769.95 | 773.38 | -0.443508% |

This verifies the API implementation locally; deployment verification is
recorded separately. Current prices differ from the earlier audit as trading
continued. No claim of synchronized Yahoo/TradingView ticks is made.

## Checklist

- [x] Read the project verification instructions and watchlist feature map.
- [x] Capture production snapshots for ALAB, MCD, AAPL, NVDA, MSFT, and SPY.
- [x] Compare contemporaneous Yahoo metadata, daily candles, and TradingView scanner fields.
- [x] Check exact prior-close metadata across Yahoo request intervals and ranges.
- [x] Separate incorrect baselines from quote timing and delayed-feed differences.
- [x] Check hourly metadata size and representative currency, futures, and index responses.
- [x] Preserve source URLs, request times, raw values, and scope limits.

## Finding

All six sampled production rows used the September 21 close for a September 23 regular-session quote. Yahoo daily candles included September 22, but every OHLC value and volume for that date was `null`. Selecting the latest available earlier daily close therefore skipped the actual previous session.

Yahoo intraday `meta.previousClose` and TradingView `close - change_abs` independently agreed on the September 22 reference close for all six. Recalculating from those exact closes changes ALAB from positive to negative and MSFT from negative to positive. These are baseline errors, not rounding or feed delays.

The first comparison was collected concurrently from **2026-09-23T14:53:49.650820Z to 14:53:50.928768Z**. The corrected column below uses the captured production price, so price movement between providers cannot explain its difference from the production percentage.

| Symbol | Production price | Production previous close | Correct previous close | Production change | Correct change at the same price |
| --- | ---: | ---: | ---: | ---: | ---: |
| ALAB | 356.56 | 340.739990234375 | 363.46 | +4.642839% | -1.898421% |
| MCD | 239.54 | 247.8800048828125 | 250.35 | -3.364533% | -4.317955% |
| AAPL | 338.24 | 338.9800109863281 | 339.75 | -0.218305% | -0.444444% |
| NVDA | 226.55 | 227.3800048828125 | 228.87 | -0.365030% | -1.013676% |
| MSFT | 499.575 | 501.6099853515625 | 498.0 | -0.405691% | +0.316265% |
| SPY | 770.29 | 773.5 | 773.38 | -0.414997% | -0.399545% |


## Production snapshot evidence

Source: [production stock snapshots](https://procharts.thefiscalwire.com/api/stocks/snapshots?symbols=ALAB,MCD,AAPL,NVDA,MSFT,SPY).

Request started `2026-09-23T14:53:49.650820+00:00`; completed `2026-09-23T14:53:50.274000+00:00`. HTTP `Date` was `Wed, 23 Sep 2026 14:53:50 GMT`.

All rows reported `session: "regular"`, `exchangeTimezoneName: "America/New_York"`, and `previousCloseTime: 1789997400000` (2026-09-21T13:30:00Z). These daily candle timestamps identify the session, not the closing auction time. All instrument types were `EQUITY` except SPY (`ETF`).

| Symbol | `quoteTime` (milliseconds) | Quote UTC | Exact `priceChange` | Exact `priceChangePercent` |
| --- | ---: | --- | ---: | ---: |
| ALAB | 1790175228000 | 2026-09-23T14:53:48Z | 15.820009765625002 | 4.642839179147522 |
| MCD | 1790175227000 | 2026-09-23T14:53:47Z | -8.340004882812508 | -3.364533128339787 |
| AAPL | 1790175228000 | 2026-09-23T14:53:48Z | -0.7400109863281159 | -0.21830519863838294 |
| NVDA | 1790175229000 | 2026-09-23T14:53:49Z | -0.8300048828124886 | -0.3650298465075053 |
| MSFT | 1790175228000 | 2026-09-23T14:53:48Z | -2.0349853515625114 | -0.405690757957351 |
| SPY | 1790175228000 | 2026-09-23T14:53:48Z | -3.2100000000000364 | -0.4149967679379491 |


## Yahoo daily response evidence

Each symbol was requested from `https://query1.finance.yahoo.com/v8/finance/chart/<SYMBOL>?interval=1d&range=5d`. All six responses had HTTP `Age: 0` and `cache-control: public, max-age=10, stale-while-revalidate=20`. Yahoo metadata values below belong to the same response as its quote timestamp.

| Symbol | Response completed UTC | `regularMarketTime` | `regularMarketPrice` | `regularMarketChangePercent` | `chartPreviousClose` |
| --- | --- | ---: | ---: | ---: | ---: |
| ALAB | 2026-09-23T14:53:50.928768+00:00 | 1790175230 | 356.605 | -1.886 | 269.18 |
| MCD | 2026-09-23T14:53:50.024085+00:00 | 1790175227 | 239.54 | -4.318 | 248.56 |
| AAPL | 2026-09-23T14:53:50.009165+00:00 | 1790175228 | 338.24 | -0.444 | 332.41 |
| NVDA | 2026-09-23T14:53:50.008051+00:00 | 1790175228 | 226.57 | -1.005 | 213.9 |
| MSFT | 2026-09-23T14:53:49.990323+00:00 | 1790175229 | 499.59 | 0.319 | 490.3 |
| SPY | 2026-09-23T14:53:49.994425+00:00 | 1790175228 | 770.29 | -0.4 | 754.05 |

Every daily response omitted `previousClose`, `regularMarketPreviousClose`, and `regularMarketChange`. `chartPreviousClose` for this five-session window is a window anchor and is not the previous regular-session close.

All six daily timestamp arrays were exactly `[1789651800, 1789738200, 1789997400, 1790083800, 1790170200]` (September 17, 18, 21, 22, and 23, each at 13:30 UTC). The fourth element, September 22, had null `open`, `high`, `low`, `close`, and `volume` for every symbol.

| Symbol | September 21 `close` | September 22 `close` | September 23 `close` |
| --- | ---: | --- | ---: |
| ALAB | 340.739990234375 | `null` | 356.6050109863281 |
| MCD | 247.8800048828125 | `null` | 239.5399932861328 |
| AAPL | 338.9800109863281 | `null` | 338.239990234375 |
| NVDA | 227.3800048828125 | `null` | 226.57000732421875 |
| MSFT | 501.6099853515625 | `null` | 499.5899963378906 |
| SPY | 773.5 | `null` | 770.2899780273438 |

MCD, AAPL, and SPY production prices exactly matched their Yahoo comparison prices. ALAB differed by $0.045, NVDA by $0.02, and MSFT by $0.015, with source quote timestamps at most two seconds apart. Those differences are consistent with separately sampled moving quotes; the prior-close mismatch is independently established.

## Exact previous-close confirmation

A second concurrent read requested `https://query1.finance.yahoo.com/v8/finance/chart/<SYMBOL>?interval=1m&range=1d`. For every symbol, `meta.previousClose` and `meta.chartPreviousClose` were both present and equal. These values also equal TradingView `close - change_abs`.

| Symbol | Request completed UTC | HTTP Age (seconds) | `regularMarketTime` | Exact `previousClose` |
| --- | --- | ---: | ---: | ---: |
| ALAB | 2026-09-23T14:54:18.364835+00:00 | 1 | 1790175253 | 363.46 |
| MCD | 2026-09-23T14:54:18.322694+00:00 | 0 | 1790175255 | 250.35 |
| AAPL | 2026-09-23T14:54:19.322513+00:00 | 8 | 1790175249 | 339.75 |
| NVDA | 2026-09-23T14:54:18.410528+00:00 | 0 | 1790175257 | 228.87 |
| MSFT | 2026-09-23T14:54:18.376132+00:00 | 0 | 1790175257 | 498.0 |
| SPY | 2026-09-23T14:54:18.719617+00:00 | 1 | 1790175257 | 773.38 |


## TradingView confirmation and delay limits

Source: `POST https://scanner.tradingview.com/america/scan`. Requested symbols were `NASDAQ:ALAB`, `NYSE:MCD`, `NASDAQ:AAPL`, `NASDAQ:NVDA`, `NASDAQ:MSFT`, and `AMEX:SPY`.

Request started `2026-09-23T14:53:49.651486+00:00`; completed `2026-09-23T14:53:49.858663+00:00`. HTTP `Date` was `Wed, 23 Sep 2026 14:53:49 GMT`. The selected response fields are preserved below.

| Symbol | `close` | `change` (%) | `change_abs` | Implied prior close |
| --- | ---: | ---: | ---: | ---: |
| NASDAQ:ALAB | 353.275 | -2.802234083530513 | -10.185000000000002 | 363.46 |
| NYSE:MCD | 239.53 | -4.321949271020569 | -10.819999999999993 | 250.35 |
| NASDAQ:AAPL | 337.205 | -0.7490802060338532 | -2.545000000000016 | 339.75 |
| NASDAQ:NVDA | 225.94 | -1.2802027351771776 | -2.930000000000007 | 228.87 |
| NASDAQ:MSFT | 497.045 | -0.19176706827308918 | -0.9549999999999841 | 498.00 |
| AMEX:SPY | 769.19 | -0.5417776513486179 | -4.189999999999941 | 773.38 |

Every row reported `update_mode: "delayed_streaming_900"` (15-minute delay), `time: 1790170200` (September 23 at 13:30 UTC, the daily bar/session timestamp), `pricescale: 100`, and `minmov: 1`. `previous_close`, `postmarket_close`, and `postmarket_change` were all `null`. The scanner did not supply a separate exact quote-update timestamp in these fields.

The delayed TradingView prices and percentages cannot establish instant quote parity with Yahoo or ProCharting. Their arithmetic reference close remains useful: `close - change_abs` agrees with Yahoo exact `previousClose` to the cent for all six symbols.

## ALAB request-parameter check

Three additional requests were captured concurrently from 14:54:49.161891Z to 14:54:49.487471Z. Each returned `regularMarketTime: 1790175277` (14:54:37 UTC), `regularMarketPrice: 356.485`, and `regularMarketChangePercent: -1.919`. All omitted `regularMarketPreviousClose` and `regularMarketChange`.

| Query | `previousClose` | `chartPreviousClose` | Returned bars |
| --- | ---: | ---: | ---: |
| `interval=1d&range=1d` | ABSENT | 363.46 | 1 |
| `interval=5m&range=1d` | 363.46 | 363.46 | 18 |
| `interval=5m&period1=1789743289&period2=1790175289` | 363.46 | 303.25 | 236 |

Full URL prefix: `https://query1.finance.yahoo.com/v8/finance/chart/ALAB?`. The custom period runs from 2026-09-18T14:54:49Z through 2026-09-23T14:54:49Z.

The custom intraday window exposes the distinction directly: `previousClose` stays **363.46**, while `chartPreviousClose` changes to **303.25** with the window. Its last valid September 22 five-minute candle was timestamp `1790106900` (19:55 UTC), with close `363.2749938964844`; the final intraday candle is not an exact substitute for the official previous close.

The daily `range=1d` query returned one bar, timestamp `1790175277`, close `356.4849853515625`, and `chartPreviousClose: 363.46`. That one-session request has a useful window anchor, but the multi-session daily anchor must not be treated the same way. Prefer the explicit `previousClose` metadata where available, with quote/session compatibility checked by the application. Do not infer an exact close by inverting Yahoo’s rounded change percentage.

## Hourly request and other-venue probes

A further concurrent batch ran from `2026-09-23T14:57:36.069207Z` to `14:57:37.438747Z`. All hourly queries used `interval=60m&period1=1789743456&period2=1790175456` (a five-calendar-day window ending at 14:57:36 UTC). Yahoo reports the resulting `dataGranularity` as `1h`. All six hourly responses omitted `regularMarketPreviousClose` and `regularMarketChange`, while `previousClose` was available even when no candles were returned.

| Symbol | Type / timezone | Bars (null closes) | `previousClose` | `chartPreviousClose` |
| --- | --- | ---: | ---: | ---: |
| ALAB | EQUITY / America/New_York | 23 (0) | 363.46 | 303.25 |
| MCD | EQUITY / America/New_York | 23 (0) | 250.35 | 248.24 |
| SPY | ETF / America/New_York | 23 (0) | 773.38 | 761.69 |
| EURUSD=X | CURRENCY / Europe/London | 74 (1) | 1.1453 | 1.1476 |
| GC=F | FUTURE / America/New_York | 98 (27) | 4376.4 | 4424.9 |
| ^N225 | INDEX / Asia/Tokyo | 0 (0) | 64136.2 | 65018.95 |

| Symbol | Quote UTC (`regularMarketTime`) | `regularMarketPrice` | Metadata change (%) | Calculated from `previousClose` (%) |
| --- | --- | ---: | ---: | ---: |
| ALAB | 2026-09-23T14:57:35Z (`1790175455`) | 356.01 | -2.05 | -2.049744126 |
| MCD | 2026-09-23T14:57:35Z (`1790175455`) | 239.69 | -4.258 | -4.258038746 |
| SPY | 2026-09-23T14:57:35Z (`1790175455`) | 770.15 | -0.418 | -0.417647211 |
| EURUSD=X | 2026-09-23T14:57:06Z (`1790175426`) | 1.1403 | -0.4448 | -0.436566838 |
| GC=F | 2026-09-23T14:47:35Z (`1790174855`) | 4324.0 | -1.197 | -1.197331140 |
| ^N225 | 2026-09-18T06:45:03Z (`1789713903`) | 65018.95 | 1.376 | 1.376367792 |

The ALAB, MCD, and SPY hourly references exactly match their one-minute metadata and TradingView-derived closes. Only 23 bars were returned per symbol. This gives a smaller multi-session response while preserving the explicit reference close.

The other-venue observations constrain fallback behavior:

- **GC=F:** the explicit reference (`4376.4`) agrees with the preceding daily candle (`4376.39990234375`) and rounded metadata percentage. The quote was approximately ten minutes older than the response, so it must retain its provider timestamp.
- **EURUSD=X:** the rounded metadata quote (`1.1403`) and reference (`1.1453`) produce `-0.436566838%`, while Yahoo reports `-0.4448%`. The latest chart close is more precise (`1.1402509212493896`), but the probe does not establish the exact inputs behind Yahoo’s percentage. The ordinary prior daily candle (`1.1464602947235107`, timestamp `1790031600`) is a different reference again. Exact FX percentage parity is not established by this stock fix.
- **^N225:** the custom hourly window returns no bars, but metadata still includes the last reported quote and `previousClose: 64136.2`. Its quote is dated September 18; it must not be relabeled as September 23. A separate daily five-session request returns September 17 close `64136.25` and September 18 close `65018.94921875`; the slight difference from metadata shows the provider’s displayed reference precision. Requiring candles before using a valid metadata quote would discard this available snapshot.

The hourly provider does not give an explicit timestamp for `previousClose`. Preserve that date as unknown when daily data cannot corroborate it. Do not manufacture a previous-session date by subtracting one calendar day; holiday calendars and stale quotes make that unsafe.

Full source URL pattern: `https://query1.finance.yahoo.com/v8/finance/chart/<URL-ENCODED-SYMBOL>?interval=60m&period1=1789743456&period2=1790175456`. The supplementary EURUSD=X, GC=F, and ^N225 daily queries used `interval=1d&range=5d`. Response HTTP Ages were zero except hourly SPY and daily GC=F (`1` second).

## Scope and review

This audit establishes the same failure for all six sampled US equities/ETF during this regular session. It does not establish every symbol, exchange, or time of day is affected. It does not verify premarket/after-hours display semantics or non-US holiday behavior. The supplementary futures, FX, and index probes establish provider metadata availability and limits, not complete production or UI correctness for those venues.

The earlier [ALAB audit](alab-quote-audit.md) captured the missing September 22 candle while the quote was still dated September 22. The present observation captures the next session: a quote dated September 23 still falls back to September 21 because September 22 remains missing. This is a different fallback condition that a quote-date comparison alone does not repair.

Only public read requests were made. No credentials, production state, runtime code, or user account state were accessed or changed. This document records API/provider evidence; local browser and DevTools regression verification belongs to the implementation task. Temporary API capture files were removed after their relevant evidence was recorded here. No screenshots or browser traces were created by this audit.
