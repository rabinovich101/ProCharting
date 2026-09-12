# Isolated candle HTTP findings — September 12, 2026

The dedicated benchmark browser was closed before these sweeps. Each request used `limit=300`, one active request, at least one second between starts, and a 20-second full-response deadline. Stocks used `partial=true`. No request retries, cache eviction, forced refresh, credentials or stream connections were added. Server telemetry should be correlated with the exact UTC windows below.

| Sweep        | UTC window                | Matrix                                               | HTTP / shape results                                       | Median    | Observed p95 | Maximum     |
| ------------ | ------------------------- | ---------------------------------------------------- | ---------------------------------------------------------- | --------- | ------------ | ----------- |
| Stocks       | 10:18:27.878–10:20:25.244 | AAPL, MSFT, NVDA × 11 intervals × 3 repetitions = 99 | 99 HTTP200; all nonempty, valid OHLCV and strictly ordered | 43.82 ms  | 3,091.25 ms  | 6,823.97 ms |
| Binance spot | 10:21:02.050–10:22:07.443 | BTCUSDT, ETHUSDT × 11 intervals × 3 repetitions = 66 | 66 HTTP200; all nonempty, valid OHLCV and strictly ordered | 322.60 ms | 581.35 ms    | 614.89 ms   |

Both matrices covered `1m,5m,15m,30m,1h,4h,8h,12h,1d,1w,1M`. No 429, 5xx, network error, timeout or stop condition occurred. These are descriptive request observations from one client, not real-user latency estimates or concurrent-user capacity.

The stock first-observed pass had median 53.97 ms, p95 5,612.36 ms and maximum 6,823.97 ms. Pass two had median 42.36 ms / p95 57.38 ms; pass three had median 41.30 ms / p95 51.84 ms. The longest first observations were MSFT 4h/8h/12h and NVDA 4h/8h/12h. The large subsequent improvement is compatible with refresh/bootstrap/cache work, but cache state was not controlled, so these are not proven cold-cache and warm-cache measurements.

## Fast responses can still contain stale, incomplete history

MSFT 1h returned only two bars on the first observation, despite the request for 300. Its two subsequent observations returned 300. This was valid data shape, not complete or fresh history:

| Request UTC  | Bars | Latest timestamp UTC | Latest close     | Elapsed  | Confirmed header | Age header |
| ------------ | ---- | -------------------- | ---------------- | -------- | ---------------- | ---------- |
| 10:18:42.892 | 2    | September 8, 14:30   | 490.790008544922 | 37.55 ms | false            | 0 ms       |
| 10:19:35.143 | 300  | September 11, 20:00  | 495.630004882812 | 46.83 ms | false            | 0 ms       |
| 10:20:08.171 | 300  | September 11, 20:00  | 495.630004882812 | 38.91 ms | false            | 0 ms       |

The [candle-flow contract](../../candle-rendering-flow/README.md) allows a partial opening response to return existing canonical rows while refresh continues. This result establishes that response time, HTTP200 and a zero age header do not establish the market timestamp or requested history completeness. A later complete response was observed roughly 52 seconds after the first request; the exact completion time between probes is unknown.

Across all stock observations, 89 had `X-Candle-Confirmed: false` and 10 had `true`. Neither is a substitute for checking market time and session state. Track history completeness, latest market timestamp, refresh progress and live confirmation separately in diagnostics and user-facing degraded-state handling. Investigate refresh/coalescing latency using the first-pass server window before choosing an implementation change.

## AAPL daily, weekly and monthly tails agreed in this later window

All three repetitions returned the current calendar week/month, with closing values equal when rounded to cents:

| Interval | Latest timestamp UTC | Latest close     | Displayed cents |
| -------- | -------------------- | ---------------- | --------------- |
| 1d       | September 11, 13:30  | 332.27           | 332.27          |
| 1w       | September 7, 04:00   | 332.269989013672 | 332.27          |
| 1M       | September 1, 04:00   | 332.269989013672 | 332.27          |

All nine responses were unconfirmed and had `X-Candle-Cache: miss`, `X-Candle-Age-Ms: 0`. The weekly/monthly timestamps identify the current period rather than a previous closed period. The earlier browser display of 316.27 weekly and 309.90 monthly was not reproduced by these later API tails. This does not determine whether the earlier discrepancy came from provider/lake refresh, a saved preview, a client update, or the displayed candle selection. Preserve that earlier observation as a separate correctness investigation with concurrent pane-state/API evidence.

## Crypto history

BTCUSDT and ETHUSDT monthly requests consistently returned 110 bars spanning August 2017 through September 2026; all other requests returned 300. This is an available-history boundary, not the transient two-bar stock bootstrap pattern. Crypto confirmation followed the existing client default when the header was absent; it does not independently verify exchange freshness. The monthly latest close changed between some probes, consistent with the still-active crypto market.

The canonical shape/order checks do not prove historical prices against an independent provider. Weekend stock measurements do not test market-open stock SSE delivery, correction handling, reconnects or tick throughput. The separate browser smoke run's stream 429 errors are outside these isolated HTTP results and must not be dismissed because all 165 candle HTTP requests succeeded.

Raw bounded observations: [stocks](api-stocks.json), [crypto](api-crypto.json). Reproduction and validation: [API methodology](api-methodology.md).
