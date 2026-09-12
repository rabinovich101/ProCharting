# Chart capacity and architecture benchmark

Tested production on September 12, 2026, using the real Layout setup UI and read-only SSH monitoring. The screen limit is **16 panes**. Crypto and stock runs covered all **11 timeframes**, duplicate series, and 16 distinct symbols.

**The most important finding is stock-stream admission failure during rapid layout configuration.** A fresh browser reproduced 26 `/api/stocks/stream` HTTP 429 responses in 7.383 seconds while all 30 captured candle responses returned HTTP 200. The test stopped before its steady-state phases. Visible candles therefore do not establish that the live feed is healthy.

The browser also spends substantially more main-thread time during interaction as the grid grows. Server CPU did not saturate in the measured single-screen workloads. These results identify concrete improvements; they do not establish an enterprise concurrent-user capacity figure.

## Conditions and scope

- Production: `https://procharts.thefiscalwire.com`; app release `0dd93dc0ac1bfeb40c6aaf53227a3687b8e0eb2a`. Relevant chart/API/library code matched the local source used for this investigation.
- Headed Playwright Chromium, 1920×1080 viewport, device-pixel ratio 1. With the sidebar open, the chart grid was about 1517 pixels wide; each of 16 panes was about 378×257 pixels. Resize checks also used 1440×900.
- Dedicated test account, Auto-save off, unsaved layout changes. Authentication values and browser profiles are excluded from committed evidence.
- Saturday: stock tests exercise historical data, configuration, interaction, and relay behavior outside the regular trading session. Crypto supplied live traffic. Stock market-hours throughput remains to be tested.
- Baseline charts use Candles with no indicators. A separate indicator case is explicitly labeled below. All 16 panes and all 11 interval labels were visually checked; temporary screenshots were removed after review.
- Intervals: `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `8h`, `12h`, `1d`, `1w`, `1M`.
- Stock symbols: AAPL, MSFT, NVDA, AMZN, META, GOOGL, TSLA, AMD, INTC, NFLX, ORCL, JPM, CSCO, DIS, COST, WMT. Crypto symbols: BTCUSDT, ETHUSDT, SOLUSDT, XRPUSDT, BNBUSDT, DOGEUSDT, ADAUSDT, TRXUSDT, LINKUSDT, AVAXUSDT, LTCUSDT, BCHUSDT, DOTUSDT, UNIUSDT, NEARUSDT, SUIUSDT.

## Browser results

Main-thread busy time is CDP `TaskDuration` divided by the observed window duration. It is not host CPU percentage. Mixed/unique cases contain three separate 12-second idle and interaction windows; ranges below show those observations, not pooled percentiles. The crypto baseline duplicate ramp used 8-second windows; the stock ramp used 10 seconds.

| 16-pane workload                   | Idle main-thread busy | Interaction main-thread busy | rAF heartbeat p95 during idle/interaction |
| ---------------------------------- | --------------------: | ---------------------------: | ----------------------------------------: |
| Crypto, one symbol / 1m            |                  2.7% |                        66.1% |                              17.3–17.4 ms |
| Crypto, one symbol / 11 intervals  |              3.1–4.8% |                   67.0–67.5% |                                   17.6 ms |
| Crypto, 16 symbols / 11 intervals  |              7.8–9.4% |                   60.8–67.1% |                              17.5–17.6 ms |
| Stocks, one symbol / 1m            |                  2.8% |                        66.9% |                              17.5–17.7 ms |
| Stocks, one symbol / 11 intervals¹ |              2.2–2.9% |                   66.7–67.6% |                              17.6–17.7 ms |
| Stocks, 16 symbols / 11 intervals¹ |              1.4–2.3% |                   66.0–68.1% |                              17.4–17.7 ms |

¹ Stock mixed/unique steady-state windows received no SSE messages after configuration. The later admission reproduction and edge evidence mean these are measurements of rendered history with an impaired relay, **not healthy live-stock capacity**.

The crypto duplicate ramp increased interaction busy time from 30.0% at one pane to 33.6%, 43.5%, 54.7%, 69.1%, and 66.1% at 2/4/8/12/16 panes. This is a clear increase in work, with ordinary run-to-run variation; it is not a perfectly linear capacity curve. The sampled baseline idle/interaction windows had no observed long tasks. Configuration did occasionally produce a long task.

The rAF metric measures a page heartbeat. It does **not** measure completed chart frames, presentation latency, or dropped compositor frames. Passing layout/resize readiness likewise does not prove that data is authoritative. Stock SSE `status:live` is a protocol status, not evidence that the exchange is open.

After reducing the grid to one pane, the crypto duplicate run's sampled JS heap dropped from 35.9 MiB at 16 panes to 24.1 MiB, and the stock duplicate run ended at 22.1 MiB. Garbage collection was not forced. These short observations neither show a sustained heap runaway nor constitute a memory-leak soak test.

### Profile and indicator sensitivity

A 20.4-second stock profile covered one idle and one interaction window at 16 panes. The retained top-30 profiler nodes included 920 self samples in `getZonedParts`, 499 in `formatPrice`, 351 in `InstrumentLegend`, and 310 in `getTimelineTickBucket`, out of 16,287 total samples including 10,764 idle samples. Minified bundle bodies were matched to the corresponding source; this is sampled evidence, not a complete source-mapped inclusive-time profile.

Matched non-profiled observations at 16 stock panes measured 67.5% interaction busy time with paint counters enabled and 68.3% disabled. A single pair does not quantify measurement overhead, but the high interaction cost persisted with the counters disabled. The remaining rAF/CDP instrumentation was still active.

The initial indicator check applied Volume, SMA, and RSI to **pane 1 only**. At 16 duplicate crypto panes it measured 53.3% idle and 72.9% interaction busy time; at one pane, idle was 28.3%. This is separate from the bare-candle matrix and is not a test of 48 indicators across the screen.

A fresh-browser stress case displayed Volume and RSI on pane 1, with the sidebar collapsed and wider cells. Its observed rAF cadence also differed from the baseline. At 16 panes, idle task occupancy reached 99.6%, and interaction about 94%. Its profile again concentrated samples in time-zone parts, price formatting, and legend/render work. This strengthens the need to investigate continuous invalidation; differing geometry, cadence, and indicator count prevent a direct before/after comparison with the first case. The attempted indicator-removal control was not measured because a chart-brand overlay intercepted the automation's legend hover; the helper closed its browser afterward. See [separate stress/profile data](browser-indicator-profile.jsonl).

## Reliability and data correctness

The repeatable launcher smoke at 10:16:49.457–10:16:56.840 UTC recorded 26 stream HTTP 429 responses during configuration, alongside 30 HTTP 200 candle responses and 16 canvases. Available bodies had no failed tuple ordering/OHLC checks; two response bodies were unavailable. It stopped subsequent phases. See [smoke findings](launcher-smoke/findings.md).

The browser changes the stock subscription set while configuring symbols and intervals. The client closes and recreates its single EventSource when that set changes. The server admits anonymous streams with a six-stream concurrency limit per recognized IP, 60 opens per minute, and a 15-minute lease; each stream has a 14-minute lifetime. Release occurs on cancellation/abort/stop. The rejection response does not distinguish rate-window exhaustion from held concurrency leases, so the precise limiting counter is not exposed by the rejection itself.

For enterprise use, a per-IP stream ceiling also groups legitimate users behind the same office/VPN address. Define account/workspace quotas for authenticated users, keeping IP controls as an abuse backstop. This is a design constraint from the current admission contract, separate from the cause of this single-browser failure.

The audited Caddy configuration explicitly sets `flush_interval -1`. Caddy documents special early-disconnect behavior for this mode, so it was investigated as a possible lease-retention mechanism. A focused loopback test using the production Caddy version canceled an already-established SSE backend promptly both with and without the setting. That test does **not** establish the setting as the production cause; the proposed template change was withdrawn. Inspect accepted-open counts, active lease overlap, and cancellation across the full Cloudflare → Caddy → Next.js path before selecting the fix. Production configuration is unchanged.

The original recorder captured candle HTTP responses, request cancellations, and SSE messages, but omitted HTTP failures on other endpoints. Edge access logs exposed this gap: four stream 429s during stock mixed setup, 11 during stock unique setup, and 26 during the fresh smoke, all after the excluded pilots. Another 55 HTTP 502 responses came from `/api/asset-details` during the crypto unique run, not candle endpoints. Their provider-level cause is not established. Give metadata enrichment separate failure telemetry, bounded retries with backoff, and short-lived failure caching so an unavailable provider does not trigger repeated work while users change charts. The harness now records all same-origin HTTP errors and checks repeated 429/5xx failures at phase boundaries. The fresh smoke validates that failure path. Earlier absent `httpErrors` fields mean **unmeasured**, not zero. Several configuration request cancellations are expected when changing series and must not all be counted as server failures. The main browser captures also contained two empty monthly crypto backfill responses and two unavailable AAPL bodies; HTTP status alone is not a body-validation result.

AAPL's mixed-layout screenshot showed daily 332.27, weekly 316.27, and monthly 309.90. The later API sweep returned daily 332.27 and weekly/monthly 332.269989, with current September 7/September 1 period anchors. The API discrepancy was therefore not reproduced at that later time. Preview/cache state, display reconciliation, and the impaired stream remain candidates; the screenshot alone does not establish the root cause. A transient compressed view in two duplicate stock panes also disappeared in the subsequent mixed run. Treat visible readiness and authoritative freshness as separate test assertions.

## Server and API observations

The deployment has three vCPUs, 15.25 GiB RAM, and unused swap. App, market-data lake, scanner, and PostgreSQL share the host. The principal services have no explicit CPU/memory limits; the Python runner is bounded separately. No Redis URL or Redis container was configured.

During the valid crypto duplicate ramp, 13 server samples had median host CPU 11.54% and maximum 17.73%. During crypto mixed intervals, median CPU was 12.21%, maximum 15.46%, with about 28–29 database connections. These are whole-host observations with shared background work, not isolated per-browser costs.

An interval `pg_stat_statements` snapshot showed candle reads averaging about 0.27 ms, candle writes about 0.30 ms, and fetch-window writes about 1.16 ms. The scanner's 11,277-row refresh averaged about 591 ms per call and wrote about 8.3 MB of temporary data per call, roughly once a minute. It is a workload-budgeting consideration, not a demonstrated cause of chart latency. Long historical database averages were not substituted for these interval measurements.

One upstream weekly-fetch timeout occurred at 10:02:28 UTC. It overlapped the stock duplicate interaction window, but no client attribution was established. Container log classifications alone did not reveal the edge HTTP failures. Pool queue wait, API phase timing, provider/cache attribution, event-loop lag, and source-to-screen latency are not currently available as correlated production measurements.

The isolated API sweeps ran after the benchmark browser closed, with one request active and at least one second between request starts. Every symbol covered all 11 intervals three times. All 165 responses were HTTP200 with nonempty, valid OHLCV tuples and strictly increasing timestamps; no rate limit, server error, timeout or network error occurred in these HTTP-only windows.

| API sweep                      | UTC window                | Requests |    Median | Observed p95 |     Maximum |
| ------------------------------ | ------------------------- | -------: | --------: | -----------: | ----------: |
| Stocks: AAPL, MSFT, NVDA       | 10:18:27.878–10:20:25.244 |       99 |  43.82 ms |  3,091.25 ms | 6,823.97 ms |
| Binance spot: BTCUSDT, ETHUSDT | 10:21:02.050–10:22:07.443 |       66 | 322.60 ms |    581.35 ms |   614.89 ms |

Stock latency improved between the first-observed pass (p95 5,612.36 ms), the second pass (57.38 ms), and the third (51.84 ms). These are descriptive request distributions, not controlled cold/warm cache measurements or real-user latency estimates. The longest first-pass requests were MSFT/NVDA 4h, 8h and 12h. Crypto monthly history consistently contained 110 bars spanning August 2017 through September 2026; the requested count of 300 exceeded that available history.

**A fast, valid response can still be stale and incomplete.** At 10:18:42.892 UTC, the stock `partial=true` request for MSFT 1h returned only two bars ending September 8 at 14:30 UTC, close 490.790008544922, in 37.55 ms. The next observation at 10:19:35.143 returned 300 bars ending September 11 at 20:00 UTC, close 495.630004882812. Both carried `X-Candle-Confirmed: false` and `X-Candle-Age-Ms: 0`. The exact refresh completion time between probes is unknown. History completeness and latest market timestamp must therefore be measured separately from HTTP success, response age and live confirmation. Across the stock sweep, 89 responses were unconfirmed and 10 confirmed.

These later HTTP results do not negate the earlier stock-stream 429s or establish market-hours streaming health. Detailed results and reproduction: [API findings](api-findings.md), [stock observations](api-stocks.json), [crypto observations](api-crypto.json), and [API methodology](api-methodology.md).

## Recommended implementation order

| Priority | Change                                                                                                                                                                                         | Evidence and acceptance check                                                                                                                                                                                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | Make stock subscription changes reliable: coalesce rapid edits, allow superseded connections to release, and use bounded reconnect backoff. Expose admission reason and active-lease counters. | Fresh 16-symbol configuration produces stream 429s. Repeat the same case with no unexplained rejection, assert final subscribed-series set, then prove bars resume after a reconnect and a 14-minute rollover. Determine the limiting counter before changing quotas.                               |
| 2        | Profile and fix the indicator-related idle work, then give the renderer pane-specific invalidation and a separate transient pointer/crosshair layer.                                           | One indicator-bearing pane substantially increased idle work. The current workspace-wide dirty flag repaints every price/indicator surface; one-pane interaction produces work across the grid. Preserve linked crosshair/viewport behavior and compare the same workloads before and after.        |
| 3        | Reuse bounded number formatters and cache time-zone parts, tick buckets, and stable axis/legend labels for unchanged inputs.                                                                   | The CPU profile identifies these functions. A date formatter object is already cached; repeated `formatToParts` work remains. Cache keys must include time zone, timestamp, precision, scale, and relevant locale; retain DST and price-precision correctness tests.                                |
| 4        | Add end-to-end freshness and request telemetry.                                                                                                                                                | HTTP 200 and visible candles concealed stream failure and a displayed higher-timeframe discrepancy. Record source event time, server receipt, cache/confirmation state, browser receipt, and paint completion with request/series correlation; report p50/p95/p99 separately by venue and interval. |
| 5        | Share stock tail polling across client subscriptions when concurrency measurements justify it, with bounded queues and backpressure.                                                           | Current sharing joins overlapping in-flight reads inside one process; completed tails are not a cross-client retained cache. One browser does not measure the multi-client amplification. Preserve revision/deletion and authoritative-suffix semantics.                                            |
| 6        | Define distributed admission and workload budgets before adding replicas.                                                                                                                      | Redis is absent; process-local coordination cannot enforce fleet-wide policy. Keep scanner refreshes within an explicit resource budget, bound pools/queues, and validate trusted client-address handling. Provision more CPU only after measured contention warrants it.                           |
| 7        | Reduce unnecessary bootstrap/repair traffic while preserving correctness.                                                                                                                      | Mixed crypto configuration issued 31 candle requests, commonly a 300-bar bootstrap plus a 1000-bar repair for a new interval. Measure cache tier and confirmed coverage before reducing repairs; gap repair is a correctness mechanism.                                                             |

These changes fit the existing chart feature/services boundaries. No new state framework or renderer replacement is required by the evidence. Existing request sharing, crypto frame batching, per-pane indicator reference caching, canonical stock deltas, and replay/display separation are useful foundations to retain.

## Market-hours rerun and enterprise acceptance

The fresh-browser launcher is ready for the next regular stock session:

```bash
rtk proxy node scripts/benchmarks/run-chart-benchmark.mjs --venue=stocks --suite=ramp,mixed,unique --seconds=12 --market-state=open
```

`--market-state` is an operator label; verify an actual exchange session and changing feed data. Start the [server monitor](server-methodology.md) with matching UTC timestamps. Keep the browser visible and use the same machine, viewport, and workload. See [launcher instructions](rerun-methodology.md), [browser methodology](browser-methodology.md), and [API methodology](api-methodology.md).

Before calling the architecture enterprise-ready, require:

1. Final subscriptions and confirmed candles for every pane after rapid edits, loss/recovery of connectivity, and stream rollover; no silent stale display.
2. A sustained market-hours stock run that measures source-to-screen lag and revision correctness, plus crypto activity bursts and an indicator workload.
3. Separate staged multi-client tests with increasing clients × unique series, an explicit workload/SLO, bounded queue and memory growth, and recovery after provider failures. A 16-pane browser is not a substitute for this test.
4. A matched before/after comparison for each optimization. This benchmark does not claim an unmeasured speedup.

## Evidence

- [Browser baseline JSONL](browser-candles.jsonl), [mixed/unique/profile/control JSONL](browser-final.jsonl), [indicator JSONL](browser-indicators.jsonl), [browser summary](browser-summary.json).
- [Fresh launcher smoke](launcher-smoke/metadata.json) and [failed workload](launcher-smoke/stocks-unique.jsonl).
- [Server findings](server-findings.md), [local Caddy cancellation characterization](server-caddy-disconnect-test.json), and [edge audit](server-edge-audit.jsonl).
- [Server samples](server-samples.jsonl), [server summary](server-summary.json), [query statistics](server-query-stats.jsonl), and [server methodology](server-methodology.md).
- Source boundaries: [workspace renderer and stock effect](../../../app/procharts/features/chart/components/chart-workspace.tsx), [price formatting](../../../app/procharts/features/chart/lib/price-format.ts), [time-zone parts](../../../app/procharts/features/chart/lib/timezones.ts), [tick formatting](../../../app/procharts/features/chart/lib/time-format.ts), [stock relay](../../../app/procharts/app/api/stocks/stream/route.ts), [admission](../../../app/procharts/lib/anonymous-rate-limit.ts).

Excluded pilots used additional browser tooling or allowed the view to drift into empty future space. Their measurements are not used in the tables. Failed harness attempts retained within authoritative files are identifiable by `type: failure` and do not count as completed runs. Production configuration and application code were not changed by this diagnostic task.
