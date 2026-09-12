# Chart reliability and rendering fixes

These changes address the confirmed failures from the [September 12 benchmark](README.md).
The historical report and raw production measurements remain the baseline. Validation below uses
local controlled market-data fixtures and real Chromium, unless stated otherwise. No production
configuration or `.env` was changed.

## Stock stream admission and recovery

Chromium permanently closes a native EventSource after HTTP 429. A local test observed exactly one
request over 5.2 seconds even though the endpoint was ready to return 200; manually constructing
another EventSource immediately received a message. An ordinary successful SSE disconnect instead
entered CONNECTING and retried. The old workspace only marked the feed offline on errors.

The chart now owns reconnect scheduling. It waits 500 ms for subscription edits to settle, explicitly
closes failed sources, backs off network failures, and waits 60–66 seconds after permanent closure.
Native EventSource hides rejection status and headers, so that cooldown conservatively follows the
current endpoint's 60-second admission retry policy. The workspace retains the cooldown across
subscription changes. Successful messages reset network backoff; disposal cancels timers and sockets.

Server limits remain six concurrent streams and 60 accepted opens per minute. A local test using the
actual route, Next HTTP adapters, and admission limiter showed:

- The seventh held stream receives 429; disconnecting releases all leases and reopening succeeds.
- With sequential open/close, the first 60 opens succeed and the next five receive 429 even with
  zero active leases.
- Thirty-two immediate subscription replacements release their leases correctly.

This establishes rate exhaustion independently of a connection leak. Production's generic rejection
response still cannot distinguish which limit fired. The proposed Caddy configuration change remains
withdrawn because it failed to reproduce a cancellation problem.

The actual connection helper is also exercised in Playwright with native EventSource and a local
HTTP endpoint. Tests cover rejection cooldown, recovery, subscription replacement, canceled retries,
and 32 edits spaced 100 ms producing only the final request. Fake-clock unit tests additionally cover
network backoff and ignored callbacks from obsolete connections.

Recorded evidence: [Next/admission probe](fix-stock-stream-admission.json) and
[native browser recovery probe](fix-stock-stream-browser.json).

## Stock opening coverage and freshness

Five regressions fail against the baseline route/cache and pass with the changes:

- An uncached partial opening read containing two old bars now waits for the full repair already
  running, instead of treating that cache-only result as the completed opening response.
- An aged partial snapshot waits briefly on the full repair, rather than the partial cache read.
- Freshness grace uses confirmation age, so a degraded write cannot reset the freshness clock.
- An earlier-started degraded read cannot overwrite a subsequently confirmed snapshot.
- Unknown freshness during an outage remains unknown in response metadata.

Reusable recent snapshots still paint immediately. Stale snapshots retain the existing 1.5-second
grace and outage fallback. An authoritative full response may legitimately contain fewer requested
bars, such as a new listing; the fix does not fabricate rows or infer freshness from bar count alone.

Response metadata separates these facts:

| Header                      | Meaning                                                                  |
| --------------------------- | ------------------------------------------------------------------------ |
| `X-Candle-Age-Ms`           | Snapshot storage age, omitted when unknown for an uncached degraded read |
| `X-Candle-Bar-Count`        | Number of rows returned                                                  |
| `X-Candle-Last-Time-Ms`     | Latest returned candle's bucket timestamp, not quote arrival time        |
| `X-Candle-Confirmed-At-Ms`  | Last successful canonical refresh time, when known                       |
| `X-Candle-Confirmed-Age-Ms` | Age of that confirmation, when known                                     |

Existing confirmation, canonical suffix replacement, deletion, and outage contracts remain covered
by the stock route/snapshot/stream tests. The earlier daily/weekly screenshot discrepancy was not
independently diagnosed; these fixes should not be presented as proof of its cause.

## Idle rendering and formatting

An inline oscillator row ref scheduled a legend render on attachment. Each render created another
ref identity, causing React to detach/attach it and schedule another render. The workspace marks
canvases dirty on render, so this loop also repainted the chart grid.

Removing the redundant ref scheduling preserves the existing stack-change legend effect. The
baseline regression measured 45 legend version advances in 400 ms with market traffic mocked and
the pointer idle. Price formatters now reuse a bounded 32-entry cache; exact timezone/timestamp
wall-clock parts reuse a bounded 4,096-entry cache. Tests cover native precision and validation,
DST transitions, fractional/pre-epoch timestamps, caller mutation isolation, reuse, and eviction.

The fixed local Playwright control loaded 16 panes across all 11 timeframes at 1920×1080, with Volume
and RSI on pane 1. During 2.013 seconds idle, the legend version did not advance and CDP TaskDuration
was 0.069687 seconds (3.46% main-thread busy). A 2.264-second pointer/zoom phase advanced legends
58 times and consumed 1.810870 task seconds (79.99% busy). CDP reported zero runtime exceptions.
See [the controlled measurement](fix-rendering-control.json).

This short development-server test uses mocked data and is not numerically comparable to the
production benchmark. It verifies that idle work settles and interaction remains functional.
Interaction across the full grid is still expensive; the change does not establish an enterprise
capacity limit or eliminate the cost of workspace-wide painting.

## Validation

- 26 stock route tests and four snapshot tests passed. All five added freshness regressions failed
  against an isolated baseline source copy before passing with the fix.
- 28 stream/admission tests passed; one optional integration test requiring a real Redis server
  was skipped. Separate local Next HTTP and native-browser probes passed.
- 87 candle-loading tests, five timezone/formatting tests, and three axis-label tests passed.
- The original idle-indicator regression failed with 45 legend advances in 400 ms; the fixed
  idle test, oscillator visibility, resize/persistence, and 16-pane control passed.
- Three integrated Playwright/DevTools price scenarios passed: APP, AAPL, and BTC daily/weekly
  transitions. Both stock scenarios exercise terminal stream rejection, cooldown, recreation,
  and canonical price updates after recovery. Runtime and console error checks passed.
- TypeScript passed after resolving two already-installed but unlinked local dependencies
  (`@types/mdx` for typechecking, `client-only` for the candle test runner). No dependency versions
  or lockfiles changed. Task-owned temporary links are removed during cleanup.
- Source ESLint reported zero errors. The workspace's 74 existing non-null assertion warnings
  match the baseline, with four more existing warnings in the stage/cache files.

Repeat the standalone probes from the repository root:

```bash
rtk proxy npx -y tsx --tsconfig app/procharts/tsconfig.json scripts/tests/stock-stream-admission-probe.mjs
rtk proxy node scripts/tests/native-eventsource-retry-probe.mjs
```

## Remaining architecture work

Deploy these fixes before repeating the existing market-hours stock benchmark. Weekend fixtures
verify lifecycle and correctness, but cannot establish live equity freshness, provider capacity, or
maximum concurrent customer count.

The next measured improvements remain per-pane canvas invalidation and a separate crosshair layer;
shared canonical stream polling across clients; explicit Redis-backed admission/cache behavior before
adding replicas; and observability that identifies the rejecting limit, stream state, queue delay,
provider freshness, and per-pane paint cost. The prior test did not exhaust the server, so larger
hardware is not an evidence-backed first remedy. The separate asset-details 502s still require
provider-specific diagnosis.
