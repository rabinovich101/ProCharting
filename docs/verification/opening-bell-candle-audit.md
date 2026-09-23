# Opening-bell candle audit

Observed on September 23, 2026 against the production public APIs for MCD. All
times below are UTC; the regular US session opened at 13:30 UTC (09:30 EDT).
Requests were read-only HTTP GETs. They exercised the application's normal
read-triggered refresh behavior. No production settings, records, or services
were changed directly.

## Checklist

- [x] Compare the latest candle in every supported stock timeframe.
- [x] Compare the candle responses with the watchlist snapshot and its quote time.
- [x] Inspect the provider's daily and minute responses during the discrepancy.
- [x] Reproduce the rejected-candle boundary using the repository's pure functions.
- [x] Record the later recovery and the limits of this observation.

## Production comparison

The following requests completed between **13:43:14.214 and 13:43:14.502**:

`https://procharts.thefiscalwire.com/api/stocks?symbol=MCD&interval=<frame>&limit=3`

| Frame | Response time | Latest candle key | Latest close | Returned bars | Cache age (ms) |
| --- | --- | --- | ---: | ---: | ---: |
| 1m | 13:43:14.347 | Sep 23 13:41 | 243.175003051758 | 3 | 15424 |
| 5m | 13:43:14.215 | Sep 23 13:40 | 243.175003051758 | 3 | 15361 |
| 15m | 13:43:14.214 | Sep 23 13:30 | 243.175003051758 | 1 | 14812 |
| 30m | 13:43:14.341 | Sep 23 13:30 | 243.175003051758 | 1 | 14941 |
| 1h | 13:43:14.412 | Sep 23 13:30 | 243.175003051758 | 1 | 14598 |
| 4h | 13:43:14.334 | Sep 23 12:00 | 243.175003051758 | 3 | 13895 |
| 8h | 13:43:14.387 | Sep 23 08:00 | 243.175003051758 | 3 | 13520 |
| 12h | 13:43:14.372 | Sep 23 12:00 | 243.175003051758 | 3 | 13905 |
| **1d** | **13:43:14.262** | **Sep 22 13:30** | **250.35** | **3** | **12887** |
| 1w | 13:43:14.502 | Sep 21 04:00 | 243.327194213867 | 3 | 13235 |
| 1M | 13:43:14.438 | Sep 1 04:00 | 243.350006103516 | 3 | 13106 |

Every response was HTTP 200 with `x-candle-cache: stale`,
`x-candle-confirmed: true`, and `x-market-data-refresh: fresh`. Confirmation age
equaled the displayed cache age. The daily snapshot was recently refreshed but
still lacked the current session. The table reports candle keys, not last-trade
timestamps; a forming weekly or monthly candle correctly has an earlier key.

An earlier daily request completed at **13:41:57.842** with the same Sep 22 close
of 250.35. It reported `x-candle-cache: fresh`, `x-candle-age-ms: 0`,
`x-candle-confirmed: true`, `x-candle-confirmed-age-ms: 0`,
`x-market-data-refresh: fresh`, and `x-market-data-tail-state: fresh`.

The watchlist endpoint
`https://procharts.thefiscalwire.com/api/stocks/snapshots?symbols=MCD` returned at
**13:42:58.034**:

| Field | Value |
| --- | --- |
| `lastPrice` | 243.35 |
| `quoteTime` | 1790170976000 / Sep 23 13:42:56 |
| `session` | `regular` |
| `exchangeTimezoneName` | `America/New_York` |
| `highPrice` | 250.32 |
| `lowPrice` | 242.52 |
| `volume` | 1169200 |

The snapshot was about two seconds behind receipt time. The responses were not
captured at one frozen market instant, so exact price equality is not an
assertion here. The intraday and higher-period price differences can reflect
response timing and candle aggregation. The daily discrepancy was different:
today's candle was absent while other frames and the quote described today's
session.

## Provider evidence

Both forms of the Yahoo daily request exposed the same malformed current row:

```text
https://query1.finance.yahoo.com/v8/finance/chart/MCD?range=5d&interval=1d
https://query1.finance.yahoo.com/v8/finance/chart/MCD?period1=1789689600&period2=<current-second>&interval=1d&events=div,splits&includePrePost=false
```

The period request uses the lake's query shape. `period1=1789689600` is Sep 18
00:00 UTC; `period2` was the request's current epoch second. This was not a
capture of the service's private outbound HTTP request.

At **13:44:05**, the daily response contained these last three rows:

| Candle key | Open | High | Low | Close | Volume |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sep 21 13:30 | 249.41000366210938 | 250.3800048828125 | 246.52000427246094 | 247.8800048828125 | 6334600 |
| Sep 22 13:30 | null | null | null | null | null |
| Sep 23 13:30 | **250.67999267578125** | **250.32000732421875** | 242.52000427246094 | 243.50750732421875 | 1257680 |

Today's open was above its high. The value also matched the previous day's
open in canonical production data, but the observation does not establish why
Yahoo produced it.

Explicit metadata extraction confirmed that both the daily and minute payloads
contained the regular session window:

```json
{
  "timezone": "EDT",
  "start": 1790170200,
  "end": 1790193600,
  "gmtoffset": -14400
}
```

These boundaries are Sep 23 13:30–20:00 UTC. `regularMarketTime` was
1790171045 and `regularMarketPrice` was 243.508. Missing session metadata was
not the cause in this reproduction.

Minute data was requested with the same session boundaries:

```text
https://query1.finance.yahoo.com/v8/finance/chart/MCD?period1=1790170200&period2=<current-second>&interval=1m&includePrePost=false
```

At approximately **13:45:13**, `parseYahooCandles(payload, 'MCD', '1m')`, session
filtering, and `foldSessionCandles` produced this valid daily aggregate from
15 regular-session minute bars:

```json
{
  "time": 1790170200000,
  "open": 249.80999755859375,
  "high": 250.32000732421875,
  "low": 242.52000427246094,
  "close": 243.62249755859375,
  "volume": 1118183
}
```

The first minute was keyed at 13:30, with open 249.80999755859375, high
250.1555938720703, low 249, close 249.6898956298828, and volume 0. The last parsed
minute was keyed at 13:44. The provider's quote-time terminal row was excluded
by the existing minute parser.

`validateCandle` accepted the aggregate. This establishes a usable recovery
source, not exact equivalence with Yahoo's daily aggregate: minute and daily
snapshots were taken at different times, and the provider's minute volume can
differ from its daily total, including a zero-volume opening minute.

## Proven rejection boundary

The exact malformed row observed at 13:44:05 was reconstructed in memory and
passed through the repository's pure functions. The results were:

```text
parseYahooCandles(payload, 'MCD', '1d') retained the malformed Sep 23 candle.
parsed.some(candle => candle.time === 1790170200000) returned true.
validateCandle(parsed.at(-1)) returned:
"high must be greater than or equal to open and close"
```

The source path at the time of the audit explains the outcome:

1. `services/market-data/src/upstream/stocks.ts`, `parseYahooCandles`, accepted
   finite OHLC fields without enforcing the high/open relationship.
2. `recoverFormingDailyCandle` skipped recovery when any candle had the current
   session's timestamp. The malformed row satisfied that guard.
3. `services/market-data/src/types.ts`, `filterValidProviderCandles`, applied
   `validateCandle` later and omitted the malformed row.
4. Valid historical rows remained available while production reported the
   refresh as fresh. The visible daily tail therefore stayed on Sep 22.

This identifies a local ordering defect: the check that suppresses recovery
ran before the validity check that discarded the candidate. It does not prove
that every previously reported opening-bell incident had the same cause.

## Recovery observed without a patch

By approximately **13:45:13**, a subsequent Yahoo response changed today's open
to 250.2899932861328, below its high of 250.32000732421875.

At **13:45:33.863**, production
`/api/stocks?symbol=MCD&interval=1d&limit=3&confirm=true` returned today's candle:

```json
[
  1790170200000,
  250.289993286133,
  250.320007324219,
  242.520004272461,
  243.010101318359,
  1380927
]
```

It reported fresh cache, confirmation age zero, and fresh tail state. At
**13:45:34.229**, the watchlist snapshot returned 243.01, with quote time
13:45:32. The close agreement is observed at those response times; it is not a
guarantee of synchronous updates.

The production daily discrepancy was directly observed from 13:41:57 through
13:43:14. The provider defect was still present at 13:44:05. The user's earlier
screenshot showed the same 250.35 daily close, but this audit did not establish
the precise start of the incident.

## Separate previous-close anomaly

The watchlist responses at 13:42:58 and 13:45:34 used
`previousClose: 247.8800048828125` and
`previousCloseTime: 1789997400000` (Sep 21 13:30). Canonical production daily data
already contained Sep 22's close of 250.35; Yahoo minute metadata reported a
previous close of 250.36. Consequently the snapshot's daily percentage used
an older session as its baseline.

This is a separate observed issue. The audit did not repair the baseline or
establish why the snapshot chose it. The missing Sep 22 row in Yahoo's daily
response is relevant evidence, not proof of the whole baseline-selection path.

## Review

This report records 11 production timeframe responses, a timestamped watchlist
comparison, provider data, a pure-function reproduction, and the later provider
recovery. No browser verification was performed as part of this read-only API
audit. No source code or production configuration was changed, and no raw
browser artifacts were created. The evidence supports validating a current
daily candidate before allowing its presence to suppress minute recovery.
