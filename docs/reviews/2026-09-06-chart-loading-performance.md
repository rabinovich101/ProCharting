# Chart loading performance — 2026-09-06

The chart has a sound cache and data-authority foundation, but first-time startup
still contains a JavaScript-to-history waterfall. Stock history also has a separate
long-tail backend problem. This change improves browser startup and removes cache
I/O from the fresh stock response path; it does not claim to resolve production
database contention.

## Browser evidence

Playwright and Chrome DevTools Protocol measured the production homepage with fresh
anonymous browser contexts, a 1440 x 1000 viewport, and BTCUSDT daily candles.
First candles were detected from actual candlestick-colored Canvas2D draw calls;
OHLC text followed within 4–23 ms. The constrained scenario uses fourfold CPU
slowdown, 150 ms network latency, and 1.6 Mbps download throughput.

| Production scenario                 | First candles | History begins | History duration |
| ----------------------------------- | ------------: | -------------: | ---------------: |
| Cold desktop #1                     |      1,381 ms |         749 ms |           614 ms |
| Cold desktop #2                     |      1,261 ms |         693 ms |           556 ms |
| Warm browser and persisted snapshot |        351 ms |         183 ms |           468 ms |
| Constrained cold browser            |      4,760 ms |       3,865 ms |           848 ms |

The constrained browser finishes the largest chart chunk at 3,422 ms and only then
starts history. Drawing after the response takes about 47 ms. Initial JavaScript
is approximately 439 KB compressed / 1.54 MB decoded across 16 scripts. Ten
auxiliary calls also start near the history request: six exchange catalogs, two
quote requests, asset details and the indicator catalog. Static chunks already
receive Cloudflare cache hits and immutable one-year caching. Desktop runs have
no main-thread tasks longer than 50 ms; the constrained run has five, totaling
598 ms (348 ms beyond the 50 ms thresholds).

These are small sequential samples from one location, with simulated constraints,
not real-user percentiles or measurements on a physical phone. The production
release and local branch differ; local before/after results below use the same
source baseline and controlled market fixtures instead of comparing unlike releases.

## Implemented changes

- A fresh bare-homepage visit starts the default BTCUSDT/1d/300-bar request from
  the existing inline preflight script. It overlaps downloading and executing
  JavaScript. Stored opening URLs continue to support returning visitors.
- Preflight runs only on `/`, so visiting documentation or other app routes does
  not replay unrelated chart data. Runtime URLs are restricted to candle API
  paths, and inline fallback serialization escapes script termination characters.
- Adoption remains byte-exact, single-use and age-bounded. A different layout,
  symbol, interval or larger required history window uses normal transport.
  Fresh query-string links deliberately keep normal client routing; this is a
  bounded homepage optimization, not a second venue/layout router.
- Chart settings and indicator settings fields load on demand. Their existing
  open-state guards remain in place. Search remains immediate to preserve its
  focus and select-on-open keyboard behavior.
- Fresh stock responses validate canonical tuples and race the snapshot read.
  A ready fresh result no longer waits behind Redis lookup or persistence. The
  existing per-identity serialized write remains intact and runs through Next
  `after()`; request coalescing remains registered until persistence settles.
  Stale labels, grace windows, confirmation, partial bootstrap and authoritative
  deletion/tombstone behavior retain their contracts.

The implementation keeps the existing App Router → chart feature → shared server
infrastructure boundaries. No new state framework, caching dependency or rendering
engine was added.

## Controlled before/after verification

Both versions used production builds, a 1440 × 1000 viewport, 4× CPU slowdown,
150 ms network latency, 1.6 Mbps throughput, a deterministic 300-bar fixture and
a 600 ms history-response delay. Each timing is the median of three fresh browser
contexts. Runs were isolated from other browser tests. This comparison measures
startup behavior without external exchange or production-server variability.

| Metric                      |        Before |         After |
| --------------------------- | ------------: | ------------: |
| First candles               |    4,251.5 ms |    3,564.8 ms |
| History request begins      |      3,601 ms |      1,328 ms |
| Initial JavaScript transfer | 435,077 bytes | 430,579 bytes |
| Largest chart chunk, raw    | 861,994 bytes | 839,382 bytes |
| Largest chart chunk, gzip   | 236,587 bytes | 232,002 bytes |
| Candle requests per run     |             1 |             1 |

First candles appeared **16.2% sooner**, a median improvement of about 687 ms.
The history request started about 2.3 seconds earlier, overlapping the JavaScript
load. The remaining startup cost is largely JavaScript transfer and execution.
The two deferred settings chunks were absent from initial network requests and
loaded successfully when their controls were opened.

Raw first-candle samples, rounded to milliseconds: before 4,314 / 4,225 / 4,252;
after 3,672 / 3,558 / 3,565. These are three-run local results for a fresh default
homepage under one simulated device/network profile, not production percentiles
or a deployed improvement. Wider layouts and query-string deep links may follow
the normal client fetch path. Production rollout and real-user monitoring remain
necessary to establish population-level impact.

An independent route benchmark injected 200 ms Redis reads and writes with a fast
mocked lake. Five fresh requests measured a median **404.45 ms before / 2.66 ms
after**. Deterministic gated tests also prove that a fresh response can finish
while cache reads/writes remain blocked. Production currently has no configured
Redis URL, so this is cache-latency resilience, not a measured current production gain.

## Architecture and operations

The [infrastructure evidence](2026-09-06-chart-infrastructure.md) records the
read-only SSH audit, request strata, query plans, storage and hardware details.

- Keep the private Docker service hops, Cloudflare/Caddy edge and health-gated
  blue/green deployment. Caddy adds negligible measured local overhead. CI builds
  already run on a separate VM.
- The production VM has 3 vCPU and about 16 GB RAM, with roughly 12.6 GiB available
  at inspection. Neither host nor guest shows current CPU or memory pressure.
  This quiet snapshot is not proof of peak capacity.
- Actual deployed latest-520 candle queries use the primary-key backward index:
  AAPL daily 0.503 ms, minute 1.168 ms, hourly 3.544 ms execution in the warm sample.
  The chart does not need an extra index or a GPU rewrite based on these results.
- A retained stock-history sample contains six 502s among 83 requests and some
  14-second timeouts. Market-data logs identify `pg-pool` acquisition timeouts
  during the slow burst. HTTP, ingestion and background backtesting share a
  four-connection pool. The retained evidence cannot identify each historical
  blocker; no nested checkout was found in the inspected current or deployed paths.
- PostgreSQL is on a Seagate rotating/SSHD volume with `shared_buffers=128MiB`
  and `effective_cache_size=128MiB`. Scanner workloads share this database and
  perform expensive full-history aggregation, full-lake queue seeding and
  temporary-file-heavy bulk upserts.

The next operational work should add pool wait and request-phase telemetry, then
isolate and budget background worker capacity. Do not blindly increase pool sizes
or timeouts. PostgreSQL cache tuning should follow a reviewed memory budget; for
example, 2 GiB shared buffers and an 8 GiB effective-cache estimate are starting
proposals, not proven optimal settings. Keep global work memory conservative and
target worker spill-heavy operations separately.

NVMe storage for hot database state is a sensible hardware priority once capacity
and recovery are planned. The current 256 GB NVMe thin pool is already about 84%
used, with roughly 24 GiB free. Guest free extents are not host capacity. Additional
NVMe capacity should precede a migration that consumes that headroom. Kubernetes
may later help availability and explicit API/worker scaling, but does not itself
remove these browser, query or storage delays.

No production configuration, database setting, service topology or `.env` file
was changed in this task.

## Validation

- Production build, including TypeScript checks, passed.
- Targeted ESLint passed with existing workspace non-null assertion warnings;
  focused formatting checks and `git diff --check` passed.
- **124 targeted unit tests passed:** 87 candle-loading cases, 29 adjacent stock
  route/stream/cache cases and 8 stock SSE-route cases.
- **28 distinct production Playwright cases passed**, covering startup before
  hydration, no preflight on documentation pages, settings, indicator fields,
  symbol switching, bar density and history loading.
- Chrome DevTools Protocol supplied the CPU/network constraints and request
  timings. The final chart screenshot was visually checked; controlled startup
  runs produced no application JavaScript errors.

The indicator browser fixture now mocks its shared catalog, and its first field
assertion allows a cold development server to compile the deferred chunk. The
production test server was given its required local public-origin configuration.
These are test-harness corrections. The full repository test suite was not run.
Temporary screenshots, traces and benchmark outputs are removed after the results
are recorded here. The initial performance review preceded the deployment recorded below.

## Production deployment follow-up

The user authorized deployment after the initial review. The performance branch
was merged with production baseline `994497bf40aa9d1bf5edd15e49ce3085a1c8652b`
to preserve the newer mobile account menu, native Watchlist and drawing changes.
[PR #369](https://github.com/rabinovich101/ProCharting/pull/369) passed required
CI and merged to main as `c2d65f0fded176950b03f62cd1168cbce303bf79`.

[Deploy VM run 34044827020](https://github.com/rabinovich101/ProCharting/actions/runs/34044827020)
completed successfully on September 6, 2026. Public `/api/health` reports that exact
release SHA and `status: ok`; the replacement app started at 16:20:49 UTC. The
workflow passed readiness and end-to-end routing checks, switched traffic, and
completed its 90-second drain. Unchanged migration phases, market-data services
and scanner service were reused. The hardware and database-tuning proposals were
not applied. The previous image tag remains the rollback reference.

After integrating main, all 87 candle-loading and 20 stock-route unit tests passed.
Nine of ten additional Playwright cases passed, including all startup/settings
and drawing-thickness cases plus three account-menu cases. The remaining test,
failed remote logout, fails identically on a detached checkout of the unchanged
production baseline: a single simulated logout 503 returns in about 2.3 ms, and
the existing auth code retains the session/menu while showing the error. This is
an existing auth behavior/test mismatch, not a chart-loading regression or a
retry timeout. No auth source changes are included in this release.

Live Playwright/CDP checks confirmed that fresh desktop and mobile visits issue
the exact 300-bar default history request from the inline script while the
document is still loading, before the chart canvas mounts. Candles rendered in
both contexts, and neither produced a page JavaScript error. The mobile guest
account-menu chooser works. Guest production does not expose Chart settings;
its authenticated lazy interaction was verified in the local browser suite.
Single live first-candle samples were about 1.23 s desktop and 1.20 s mobile;
these are smoke-test observations, not a causal before/after comparison or
real-user percentiles.

The merged-release CI run
[34044827058](https://github.com/rabinovich101/ProCharting/actions/runs/34044827058)
also completed successfully. Guest trendline creation and Drawing settings were
confirmed in the live DOM and a visually inspected screenshot. Initial optional
smoke selectors assumed exact labels without shortcut/option text; inspecting
the actual controls resolved those harness mismatches. Analytics DNS failures
and an asset-details cancellation appeared in network diagnostics; they did not
prevent chart rendering and produced no page JavaScript exception. Temporary
logs, screenshots, traces and smoke scripts were removed after recording results.
