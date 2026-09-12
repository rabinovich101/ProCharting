# Read-only candle API benchmark

The reusable runner is `scripts/benchmarks/candle-api-benchmark.mjs`. It uses Node built-ins and measures one client's public HTTP history requests. It does not read `.env`, send credentials, follow redirects, retain response bodies, open streams, change application data, or claim a concurrent-user capacity result. Normal GET requests can refresh the application's existing caches and candle lake.

Run only during an agreed measurement window, with server telemetry active and browser-generated requests identified separately. Use Node 22 or later. The commands below are examples, not evidence that requests have run.

```bash
rtk node scripts/benchmarks/candle-api-benchmark.mjs --base-url https://procharts.thefiscalwire.com --output /tmp/stock-candle-api.json --venue stocks --symbols AAPL,MSFT,NVDA --intervals all --repetitions 3 --concurrency 1 --pause-ms 1000 --max-requests 100
rtk node scripts/benchmarks/candle-api-benchmark.mjs --base-url https://procharts.thefiscalwire.com --output /tmp/crypto-candle-api.json --venue crypto --symbols BTCUSDT,ETHUSDT --intervals all --repetitions 3 --concurrency 1 --pause-ms 1000 --max-requests 100
```

All 11 canonical application intervals are covered: `1m,5m,15m,30m,1h,4h,8h,12h,1d,1w,1M`. The runner requests `limit=300` on `/api/stocks` or `/api/binance` and adds `partial=true` for stocks, matching the illustrative opening request in the [candle-flow report](../../candle-rendering-flow/README.md). It does not synthesize unsupported provider intervals or hide a provider error.

The first example has 99 requests; the second has 66. Defaults are one symbol (`AAPL` or `BTCUSDT`), three repetitions, all intervals, one active request, a 1,000 ms minimum between request starts, a 20-second full-response deadline, and a maximum matrix of 200 requests. `--concurrency` accepts 1–2, `--pause-ms` 500–60,000, `--timeout-ms` 100–20,000, `--repetitions` 1–10, and `--max-requests` 1–500. An oversized matrix is rejected before sending traffic. Output paths must be new; existing files are never overwritten at startup.

The runner stops scheduling after two consecutive HTTP 429/5xx completions, a timeout, a network failure, or an interrupt. Up to one other request may already be in flight at concurrency two. `Retry-After` delays further scheduling; a requested delay longer than 60 seconds stops the run. It does not retry requests. HTTP redirects are recorded as errors. Each completion is saved, and interruption drains/aborts in-flight requests before the final report. Non-success, invalid or empty candle data produces exit status 1; completed measurements remain in the JSON file.

Each request stores UTC start/end time, the sanitized URL assembled from validated symbol/interval input, time to response headers, time through body consumption and validation, status, bytes consumed, selected cache/canonical/rate-limit headers, bar count, invalid tuple count, ordering violations, first/last timestamps, and the latest close. Only an explicit allowlist of response headers is retained; cookies and authorization headers are excluded. Response buffering is bounded to 5 MB.

The validation boundary follows the candle-flow report: tuples start `[timeMs, open, high, low, close, volume]`, finite numeric strings are accepted, timestamps are positive safe integers, volume is nonnegative, high contains open and close, low contains open and close, and timestamps increase strictly. Zero or negative prices are valid at this client boundary. Empty arrays are a separate `empty` outcome with validity fields `null`, never a successful candle or live-data observation. Additional provider tuple fields are not compared.

`clientConfirmation` reproduces the reported client rule: successful nonempty stock history requires `X-Candle-Confirmed: true`; successful nonempty crypto history is confirmed unless the header explicitly says `false`. This field is not proof of exchange freshness. In particular, Saturday stock results establish historical loading and data shape only. Market-open stock SSE updates, tail corrections, provider lag, sustained tick throughput and reconnect recovery still require the later live-session benchmark.

The report provides overall nearest-rank median/p95/max elapsed times and counts by outcome; compare successful requests separately by venue, symbol, interval and repetition for diagnosis. Three samples per series are descriptive and insufficient for stable tail-latency conclusions. Repetition one is first-observed, and later repetitions are subsequent observations: neither guarantees a cold or warm server cache. No cache eviction, cache-busting or provider refresh is forced. Record deployed commit, UTC telemetry window and browser phase alongside the JSON before drawing architectural conclusions.

## Validation

Validated with `rtk node --check scripts/benchmarks/candle-api-benchmark.mjs`, the repository's Prettier, and an ephemeral local HTTP fixture (eight runs, 17 loopback requests). The fixture verified report schema fields, numeric-string/negative-price tuples, empty and invalid responses, duplicate timestamps, redirects, repeated 429/5xx stopping, timeout, `Retry-After`, the 5 MB body limit, minimum launch spacing, concurrency/input limits, and omission of cookies, authorization headers and raw bodies. Fixture files and temporary results were removed. No production results are implied by these offline checks.

Production results from the later isolated HTTP window are recorded separately in [api-findings.md](api-findings.md), [api-stocks.json](api-stocks.json), and [api-crypto.json](api-crypto.json).
