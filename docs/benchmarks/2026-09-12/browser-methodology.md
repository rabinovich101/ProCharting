# Browser benchmark methodology

This describes `scripts/benchmarks/chart-browser-benchmark.mjs`, not a synthetic multi-user
load test. The harness operates the production UI through Playwright and reads Chromium
DevTools Protocol (CDP) metrics. Its environment record includes browser version, viewport,
device-pixel ratio, hardware concurrency, platform, visibility, and optional source commit.
The source commit is a checkout reference; use the separately captured health SHA to identify
the deployed release. Correlate browser and SSH measurements using their UTC timestamps.

## Workloads and timing

The baseline selects candlesticks, removes the named default indicators, selects `BTCUSDT`
for crypto or `AAPL` for stocks, and starts at `1m`. It checks that cloud layout Auto-save is
off. The environment and setup records identify the requested settings and observed indicators.

| Suite    | Actual sequence                                                                                                                                                                                            |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ramp`   | Duplicate symbol/timeframe at 1, 2, 4, 8, 12, and 16 panes by default. Each count records a layout transition, then idle and interaction samples at the selected duration. `--counts` can select a subset. |
| `mixed`  | Create sixteen panes, disable symbol and interval sync, and sequentially assign timeframes to each pane. Record configuration, then three idle/interaction pairs by default, followed by resizing.         |
| `unique` | Same sequence, with a different selected symbol in every pane as well as mixed timeframes.                                                                                                                 |
| Cleanup  | Return to one pane and record transition plus idle behavior unless `--keep-layout=true`.                                                                                                                   |

Mixed-timeframe cases cycle through `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `8h`, `12h`, `1d`,
`1w`, and `1M` across sixteen panes. The first five intervals therefore occur twice. Views
are reset before the idle/interaction pair at each ramp count and before each repeated pair.
Interactions repeatedly move the crosshair, zoom in/out, and drag in both directions on the
first canvas. Crosshair synchronization remains enabled; this is not simultaneous manual
interaction with every pane. The resize case changes 1920x1080 to 1440x900 and back.

The harness and launcher default to twelve-second idle/interaction sampling. The recorded
crypto duplicate ramp used eight seconds, the stock ramp ten seconds, and mixed/unique
repeated cases twelve seconds. The failed launcher smoke selected three seconds but stopped
before idle/interaction sampling. Configuration, layout, resize, and cleanup transitions run
until their actions finish; the selected sampling target is not the duration of every record.
An interaction can exceed its target while the final action cycle completes. Use each
record's actual timestamps/duration. Ramp has one pair per count by default; mixed/unique
have three repeated pairs, controlled by `--repetitions`. These are repeated windows in the
same browser, not independent fresh-browser trials.

Setup first loads one chart and then configures panes sequentially. A sixteen-pane record
is therefore not a cold simultaneous launch of sixteen charts. Browser and server caches,
existing streams, and earlier suite activity can affect later samples. No shared caches are
cleared. Readiness checks visible canvas dimensions, pane count, loading/error text, and OHLC
text; they do not independently establish market-data freshness or rendering correctness.

## What the metrics mean

| Field                                                               | Interpretation and limit                                                                                                                                                                                                                           |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frameIntervalsMs`, `framesOver34Ms`                                | Page-level `requestAnimationFrame` heartbeat intervals while visible, with p50/p95/max and a count above 34 ms. This measures scheduling smoothness, not actual chart FPS.                                                                         |
| `longTasksMs`                                                       | Browser Long Tasks API observations. Totals and percentiles describe reported long tasks, not every task or a complete CPU profile.                                                                                                                |
| `eventDurationsMs`                                                  | Event Timing API durations at the requested 16 ms threshold when supported. Zero observations do not establish zero input latency.                                                                                                                 |
| CDP `taskSeconds`, `scriptSeconds`, `layoutSeconds`, `styleSeconds` | Differences in cumulative renderer metrics across the sample. Script/layout/style work overlaps the task total; do not add these fields as independent CPU costs. These are not whole-machine CPU utilization.                                     |
| Heap, nodes, listeners                                              | End-of-window snapshots. Heap includes allocation/GC timing and caches. A higher value after cleanup alone is insufficient evidence of a leak.                                                                                                     |
| Canvas `clears`, `fills`, colors                                    | Instrumented Canvas2D `clearRect`/`fillRect` calls. Drawing operations are not frames or candles. Dataset candle/view counts are supplementary estimates; unavailable fields can serialize as null.                                                |
| Candle responses                                                    | Selected candle endpoint HTTP statuses, request-relative timing, returned bar counts, timestamp ordering, and numeric OHLC/volume consistency. These checks do not prove completeness, freshness, or agreement with an authoritative price source. |
| WebSocket counts and `bytes`                                        | Observed sent/received frames; `bytes` is JavaScript payload-string length, not measured on-wire byte volume.                                                                                                                                      |
| SSE event groups                                                    | Observed EventSource messages grouped by event name and available payload type/state. Heartbeats/status events are distinct from market-data changes.                                                                                              |
| `observedOpenSockets`, `observedOpenStreams`                        | Connections whose creation was observed after CDP attachment, minus observed closures. Already-open connections may be absent; these are not authoritative totals of all active subscriptions.                                                     |

Network samples have a timing caveat: after the browser/CDP snapshots and recorded end time,
the harness waits up to two seconds for pending response bodies. Response and stream counters
remain live during that drain. Their window can extend beyond the browser performance window.
Use `pendingBodiesAtEnd` and each response's `requestStart` phase/time to interpret overlap;
avoid treating all response counts as requests initiated wholly inside the named sample.

The heartbeat and Canvas2D wrappers themselves add browser work. A paint-counter-off control
disables the counting branch but leaves the heartbeat, observers, and wrapper forwarding in
place. Visibility changes, power/display settings, feed activity, and profiling can materially
change measurements. Report these controls with the results rather than assuming equivalence.

## September 12 context and measured controls

September 12, 2026 is Saturday. Stock samples represent closed-market loading and interaction;
they cannot establish throughput during active stock SSE updates. Live crypto has a different
update workload. Repeat stocks during an active regular trading session with feed activity
confirmed. Sixteen panes is the tested UI maximum, not proof of unlimited client scalability
or enterprise multi-user capacity.

The bare sixteen-stock-pane control measured **67.5% interaction main-thread busy time with
paint counters on** and **68.3% with counters off**. This single observation pair does not
provide a causal measurement-overhead estimate. It shows that high interaction occupancy
persisted with the counting branch disabled; the other instrumentation remained active.
The separate 20.4-second profile concentrated non-idle self samples in `getZonedParts`,
`formatPrice`, `InstrumentLegend`, and `getTimelineTickBucket`. CDP profile hits identify
candidate hot functions; they are not exact function timings or source-mapped inclusive
costs. See [profile and control records](browser-final.jsonl).

The [initial indicator case](browser-indicators.jsonl) displayed **SMA, RSI, and Volume on
pane 1 only**, with the other fifteen panes bare. At sixteen duplicate crypto panes it
measured **53.3% idle** and **72.9% interaction** main-thread busy time. It did not apply
three indicators to every pane and is not a forty-eight-indicator workload.

The [fresh follow-up stress/profile case](browser-indicator-profile.jsonl) displayed only
**Volume and RSI on pane 1**, with the sidebar collapsed and wider cells. Its observed rAF
cadence differed from the baseline. At sixteen panes, main-thread occupancy reached
**99.6% idle** and approximately **94% interaction**. Profiling again highlighted time-zone
parts, price formatting, and legend/render work. Different indicator counts, geometry, and
cadence prevent a direct before/after comparison with the initial case. These observations
justify investigating continuous invalidation but do not isolate its cause.

An attempted indicator-removal control produced no measured comparison: the chart-brand
overlay intercepted the automation's legend hover, and the helper closed the browser.
A matched removal control remains necessary to quantify the indicator contribution under
identical settings. The bare-candle matrix does not establish indicator-heavy capacity.

The harness records same-origin HTTP errors and stops escalation after at least three
observed HTTP 429/5xx responses in one sample. This is a bounded error guard, not
comprehensive production health protection.
Operators must also watch server alarms and stop for sustained errors or browser hangs.
