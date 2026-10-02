# Chart candle loading

How a chart pane sizes its candle load, fetches it from the crypto and stock routes, keeps it
current over sockets and SSE, and decides which rows are authoritative. Paths starting `app/`,
`features/`, `lib/` or `tests/` are relative to `app/procharts/`.

## Bar density and the default view

`features/chart/lib/bar-density.ts` is the single source of truth for density, fitted to
TradingView across 225 widths, 8 timeframes and 3 asset classes
(`research/tv-candle-load-report.md`, rows in `research/tv-candles-by-width.csv`):

```
slots   = ceil(pane_px / 6)     225/225 rows exact
visible = slots - 10            225/225 rows exact
loaded  = max(300, slots - 4)   215/225 rows exact, max error 2 bars
```

- TradingView pins spacing at 6 px and lets the count float. The default view does the same, except
  that a short series stays fitted (deliberate).
- One request replaces TradingView's flat 300 plus top-up, rounded up to `CANDLE_REQUEST_STEP_BARS`
  (100): the limit is part of the request-pool key and the width is an estimate until the price
  axis measures, so an exact limit would turn a pool hit into a second round trip. Ceilings:
  `MAX_CRYPTO_REQUEST_BARS` 1,000, `MAX_STOCK_REQUEST_BARS` 5,000.
- `getInitialCandleLoadBars` adds warmup (`indicator-warmup.ts`): per study, the sum of its current
  settings for the bar-valued inputs its definition declares in `INDICATOR_DEFINITIONS[].defaults`
  (so a user's SMA(500) warms 500 bars), capped at 600 (`MAX_INDICATOR_WARMUP_BARS`); the pane
  takes the max across visible studies. Hidden studies and `sr-multi-timeframe` count 0.
- `createResetViewRange(candleCount, paneIndex)` uses `planDefaultViewRange` on the measured plot
  width, or an estimate before the first paint (`getEstimatedChartWidth`), clamped by the same
  expression as the wheel and pinch handlers so the default is always a range zooming can reach;
  change them together.
- Settle pass: bounds come from the rAF paint, after effects, so the default is re-derived once the
  pane is measured (gated on `chartBoundsVersion`, bumped when measured plot width changes), and
  only while the slot count matches and the newest bar sits exactly at the 10-bar right margin. A
  live append keeps that margin; a drag's first fractional bar does not, so a pan or zoom is never
  overridden. This covers the untouched default after a resize.
- History pages on demand: `max(TV_HISTORY_PAGE_BARS (120), deficit)` per pull, capped by the venue
  ceiling and the 50,000-bar cap, when the view reaches the oldest bar or the pane holds less than
  `getRequiredLoadedBars` (the backfill effect depends on `paneWarmupKey`, so adding a long study
  tops up). **Prepending never re-fits the view**, it shifts the window; a re-fit re-arms paging and
  walks the pane to the 50,000 cap.
- Deferred: TradingView resize semantics. TV keeps `(rightOffset, barSpacing)`, we keep
  `(startIndex, candlesPerView)`; they agree only at a fixed width. Parity (also needed for a saved
  layout to restore spacing) touches `ChartPaneState`, the layout schema, every zoom clamp and both
  draw paths.

## Opening load and request sharing

- `features/chart/components/chart-workspace.tsx` runs a stale-while-revalidate series state
  machine. Every pane (and ratio leg) starts its latest-N request concurrently; each pane load owns
  a signature, generation and abort controller, and unchanged panes are skipped.
- `CandleRequestPool` (`candle-request-pool.ts`) shares one abortable promise per key; cancelling
  releases one lease and aborts only after the last consumer leaves.
- Each bootstrap captures a per-series authority generation. A repair or canonical SSE replacement
  advances it before its React commit, so an older HTTP result cannot overwrite the pane.
  Same-identity transport-first races keep the user's time range and manual price scale.
- `features/chart/services/market-data.ts` builds the URL and adds `partial=true` only to an
  `openingLoad` latest-N non-confirm request on a lake (Yahoo-served) venue. Lake venues count as
  confirmed only on `x-candle-confirmed: true`; crypto unless it says `false`
  (`candle-response-authority.ts`).
- Preflight (`candle-preflight.ts`): the symbol lives in `localStorage`, so the server cannot render
  the request. The transport records each opening URL in `procharting.candlePreflight`;
  `CandlePreflightScript` (`features/chart/components/candle-preflight-script.tsx`, first child of
  `<body>` in `app/layout.tsx`) replays it during bundle download and parks the result on
  `window.__procharting_candlePreflight` (first visit: BTCUSDT 1d, 300). Replaying a recorded URL
  keeps venue routing, bar density and warmup out of the inline script.
  - Adoption is byte-exact on URL, single-use (a Strict-Mode replay or a second pane takes the
    network) and expires after 30 s, so a miss costs one unused request, never the wrong series. A
    request for another URL does not consume it (on reload the default series loads first).
  - `discardCandlePreflight` drops an unclaimed preflight once any opening request returns from the
    network. This assumes a page issues all its opening requests before any completes, so a
    leftover belongs to a series this page did not open and a later switch to it fetches. Staggered
    pane opening would break that assumption.
  - Only requests flagged `openingLoad` on `MarketCandleRequest` are recorded (repairs and history
    pages look alike). The stored URL is untrusted and replayed only as a same-origin candle-route
    path (`isReplayableCandlePreflightUrl`).

## No browser candle cache

- No candle rows survive a load: a seed holds only settled bars, which during trading end on an
  earlier session, and the browser has no trading calendar to know when no newer bar can exist. A
  switch commits the pane empty with the loading skeleton; a failed opening request shows the error
  state. On mount the workspace deletes the obsolete `procharting-candle-snapshots` IndexedDB.
- Candle state is in memory: pane rows, the settled horizon and history exhausted/loading state.
  `MAX_CANDLE_SERIES_LENGTH` (50,000) caps pane rows and the results of crypto repair merges and
  stock REST/SSE merges (`maximumLength`). No candle rows or authority state persist; the only
  candle-loading item in storage is the preflight URL. With no coverage-interval map, a long-gap
  replacement repairs the latest window and pagination refills older history.
- `restoreSavedChartLayout` keeps the bars and view of panes whose symbol and timeframe do not
  change (a newer layout from another device does not blank the plot), comparing after it applies
  a deep-linked symbol to pane 0 so default BTCUSDT bars cannot survive under a deep-linked stock.

## Crypto kline proxies

`lib/crypto-klines-upstream.ts` serves `/api/binance`, `/api/binance/futures`, `/api/binance/coinm`
and `/api/bybit`: a 500-entry TTL cache keyed by exact upstream URL (5 min when `endTime` is at
least 2 min old, else `LIVE_TAIL_CACHE_MS` 2 s), coalescing through `CandleRequestPool` so one
client's disconnect cannot abort another's call, and a 10 s upstream timeout. Caching is
in-process, not `s-maxage`, so no intermediary serves one visitor's tail to another; responses stay
`no-store`. Failures are never cached; Bybit errors arrive in HTTP 200, hence `isCacheable`.

## Stock current-tail route (`/api/stocks`)

`app/api/stocks/route.ts` with `lib/stock-candle-snapshot-cache.ts`:

- Lake client (`lib/market-data.ts`), enabled only when `MARKET_DATA_URL` is set:
  `fetchLakeCandles` returns `null` on any error or timeout (`MARKET_DATA_TIMEOUT_MS`, default
  14 s); `fetchLakeCandlesResult` adds the refresh state and treats a missing refresh header as
  degraded. `lakeVenueForSymbol` partitions symbols across lake venues
  ([market-data-lake.md](market-data-lake.md#app-integration)).
- Only parsed lake output enters the bounded L1/Redis envelope, retained 7 days. Stock-route tails
  reach Redis only through this envelope; the lake service has no Redis client. Redis get and set
  have a 250 ms abortable ceiling, so Redis is never response authority or a latency gate.
- Redis lookup and the shared lake refresh start together; a `fresh` refresh that wins answers.
- A snapshot covering `limit` (any snapshot for `partial=true`) with `confirmedAt` under 30 s old
  returns at once (`X-Candle-Cache: stale`) while `after()` finishes the refresh. It reports
  `X-Candle-Confirmed: true` unless this request has evidence against it: a window short of the
  limit (an undersized `partial=true` answer) or a refresh that resolved first without `fresh`.
  Reporting `true` is deliberate: the SSE relay re-confirms every charted tail via
  `mergeTail({ confirmed: true })` each `STOCK_STREAM_POLL_MS`, and lake venues count as confirmed
  only on this header, so answering stale snapshots unconfirmed would degrade every stock pane.
- An older snapshot waits up to `STALE_SNAPSHOT_REFRESH_GRACE_MS` (1.5 s) for that refresh, then
  paints the stale rows unconfirmed. The wait is a courtesy, not a gate.
- Only a proven refresh re-dates `confirmedAt`. `lakeTailRefreshWasProven` (`lib/market-data.ts`)
  gates its three writers: `storeSnapshot`, the route's `confirmedAt` read-back and the relay's
  `mergeTail`. Proof needs `refresh === 'fresh'` and a tail state that is absent (older lake),
  unrecognized, or anything but `fresh-unverified`/`deferred` (verdicts:
  [market-data-lake.md](market-data-lake.md#refresh-verdicts)). A degraded read that began before a
  newer confirmation cannot overwrite it. Unproven reads are still served, persisted and reported
  `confirmed: true`, because withholding them would disable alerts for every Yahoo venue; a
  delisted series arrives confirmed (correct, per
  `docs/findings-delisted-symbols-confirmed-fresh.md`). Nothing infers delisting from the verdict:
  a live symbol whose upstream went dark looks the same until `symbol_directory` separates them
  (open, app side).
- With no snapshot, a `partial=true` answer of unconfirmed stored rows (often ending on the previous
  session) waits for the full refresh: unbounded if short of `limit`, within the grace otherwise.
  No calendar, so a closed market pays one lake round trip on first open. Stored-row answers are
  degraded, unconfirmed, and start one background refresh. An empty lake never returns early. Lake
  side: `partial` counts only with `refreshTail`, and `getLakeCandles`
  (`services/market-data/src/gapfill.ts`) returns stored rows as `refresh: 'degraded'`, with no
  upstream call, whenever `planGapFill` plans a fetch.
- `confirm=true` skips the snapshot branch and waits, so the deploy gate's `X-Candle-Confirmed:
  true` probe proves a live lake round trip.
- A partial-mode read enters the shared snapshot only when the lake scored it `fresh`, so an
  unrefreshed one cannot overwrite a newer confirmed tail. Partial and full refreshes use separate
  in-process keys that include `limit`; the full key coalesces with the pane's `confirm=true`
  repair when their limits match. `endTime` pagination ignores partial mode and is uncached.
- Headers: `X-Candle-Cache` is provenance, not a verdict; `X-Candle-Bar-Count` is the row count;
  `X-Candle-Last-Time-Ms` is bucket time, not quote arrival; `X-Candle-Confirmed-At-Ms`/`-Age-Ms`
  are separate from storage age (`X-Candle-Age-Ms`); the client never branches on the diagnostic
  `X-Market-Data-Tail-State`.
- Every stock candle path fails closed: nothing calls Yahoo or Alpaca around the lake. This route
  and `lib/mcp/candles.ts` serve only persisted tuples (route-local provider helpers are not a
  fallback), and `/backtester` also requires the lake. The graced wait relies on the lake making a
  `refreshTail` claim loser wait for the owner's write.
- The client stock repair asks for the opening requirement or loaded depth, capped at 1,000
  (`STOCK_REPAIR_MAX_BARS`). Confirmed latest-N results replace their suffix instead of unioning, so
  Redis cannot resurrect a lake quarantine or deletion.

## Stock SSE stream (`/api/stocks/stream`)

- Up to 30 series per connection. Each connection polls the lake every `STOCK_STREAM_POLL_MS`
  (10 s) for 10 rows (32 on 1m) with `refreshTail=true`. Concurrent pollers of a series share one
  in-flight read through a bounded in-process `Map` (`tailCache`), which holds promises only and
  carries no subscriber's abort signal; each tail is written back via `mergeTail`, which is how the
  relay reaches Redis. Revisions include every OHLCV field. The legacy `bar` event shape is sent
  only for a symbols-only request, so either deploy order works. Extended-hours `session` events
  come from `session-chart.ts` (`loadSessionChartShared`, Yahoo, 9 s TTL, shared with watchlist
  `extended=1`). Only the chart response is shared; each caller derives its quote from its own
  clock (`deriveMarketSessionQuote`), and a session failure never delays or fails the lake poll.
- The SSE bootstrap is a separate range claim from the pane request, so the tail cannot suppress
  history coverage. Pre-session cold windows can be empty (5 h on 5m, 15 h on 15m); the pane
  bootstrap supplies prior-session history.
- Strict canonical tuples; a batch with any malformed row is rejected whole. A timestamp vanishing
  inside the tail emits `replaceFrom` plus the full tail; rows rolling out of latest-N stay as
  history. A fresh empty result tombstones the fallback (first observation emits a full reset); a
  degraded empty one leaves the last rows displayable but unconfirmed. A partial failure serves
  persisted rows as `degraded`; only a proven fresh tail emits `live`.
- The client buffers replacements during its `confirm=true` repair, commits REST plus SSE rows
  atomically, keeps a latest-pinned or time-anchored viewport, and goes live only after
  confirmation. Stream errors, degraded statuses and connection errors clear authority at once.
  `ChartWorkspace` replaces, inserts or appends rows without shifting the window and never
  re-aggregates minute volume; candles live in pane state, not the Zustand store.
- Admission (`lib/anonymous-rate-limit.ts`, Redis-backed, 503 when unavailable): 6 concurrent and 60
  opens per minute per trusted address. A response closes after 14 min, inside its 15 min lease,
  and the client helper reopens it under a new admission. One cleanup releases the lease once on
  abort, cancel or timed EOF; a request aborted while queued never polls. Without
  `BACKTESTER_TRUSTED_CLIENT_IP_HEADER` the address is unknown and the stream admits, so strangers
  do not share one cap. Rejections send `Retry-After` (seconds) and `X-RateLimit-Reset` (epoch).
- `features/chart/lib/stock-stream-connection.ts` owns only the connection (candle reconciliation
  stays with the workspace's revision, deletion and repair handlers): one EventSource per
  workspace; edits settle 500 ms before opening the deduplicated set; every error closes the source,
  cancelling native reconnect, before its own retry; network failures back off 1-60 s with jitter;
  a permanently closed source (e.g. 429) waits `STOCK_STREAM_REJECTION_RETRY_MS` (60 s, plus up to
  10% jitter) since EventSource hides the status. That constant mirrors the route's `Retry-After`
  (`STREAM_RATE_WINDOW_MS`, 60 s); change them together. The cooldown survives subscription
  changes; disposal cancels the source and retry timers.

## Crypto WebSocket coordinator and repairs

- `crypto-websocket-coordinator.ts` runs only for venues with subscriptions and diffs them on a
  healthy socket. It reports open only after a matching positive ack or first valid candle (10 s),
  rejects negative acks, and bounds sockets stuck CONNECTING or open-without-authority. Later
  additions get the same deadline, and a candle acknowledges only its own wire key. 60 s inactivity
  watchdog, Bybit heartbeat (20 s) and pong, reconnect backoff 1-30 s with jitter. Events are
  validated, keyed by series and timestamp, and flushed once per frame as one merge and one update.
- Socket open, an unexpected gap, `online`, and tab return each start an overlapped latest-window
  REST repair; stream rows are buffered in order and generation/abort checks drop obsolete work.
  Short gaps merge; past the 1,000-row cap or with no overlap the latest window is replaced and
  pagination resets. Pending frame rows join the repair or stay unconfirmed if the venue fails.
  Monthly close boundaries are calendar-aware.
- Crypto and stock controllers stay separate (index vs time-anchored viewports, interval vs
  calendar gaps, socket buffer vs `replaceFrom`, restart vs refuse-while-running); one controller
  would need six or seven strategy hooks. They share `series-repair-registry.ts`, since diverging
  there lets a superseded repair commit over newer state and roll the pane back. It owns the map,
  generation counter, `isRegistered` (identity, not disposed), `isCurrent` (also not aborted) and
  `retire` (only a still-registered repair, so a stale completion cannot evict its successor).
  Stock passes its `disposed` flag as `isDisposed`; crypto calls `abortAll` at teardown.

## Series authority

- `confirmedThrough` means a feed has authority now and is cleared on any drop or degrade.
  `ChartPaneState.settledHorizon` keeps which bars closed: a monotonic mark tagged with its series,
  so a symbol, timeframe or `refreshNonce` change invalidates it. `setChartPanes` folds
  `reconcileSettledHorizon` over every transition (advance, clamp, tombstone, same object if
  unchanged); writers only set `candles` and `confirmedThrough`. Crypto repair anchors on the
  horizon (the newest row under-fills a reconnect gap), and on the newest row only with no horizon.
- `candle-series.ts` owns `advanceSettledThrough`, `clampSettledThroughToSeries`,
  `resolveSettledThrough`, `selectFormingCandle`, `selectOpenBarClose`, `reconcileSettledHorizon`
  and `settledHorizonThrough`.
- "Confirmed" names three things: the `x-candle-confirmed` header (this request outran its
  refresh), `pane.candlesConfirmed` (feed authority, set by the relay `status` event when the lake
  tail is fresh, cleared on socket loss), and `confirmedThrough`. The legend's stale chip reads
  none of them; it reads `feedUnconfirmedSince` ([quotes-and-symbols.md](quotes-and-symbols.md)).
- Alerts evaluate the newest row including the forming bar on purpose (a price alert fires when the
  live price crosses, not only on a close; do not move them onto `settledHorizonThrough`), gated by
  `canEvaluateCandleAlerts` (`candlesConfirmed`, at least 2 candles), so a symbol whose upstream
  went dark still fires them.
  Withholding confirmation would disable alerts and pin the pane degraded; a pane state set at the
  snapshot-write boundary is open in `todo.md` ("Park chart alerts while the lake tail is
  unproven").
- Ratio panes take both legs' authority: a confirmed window replaces its suffix, confirmed
  no-overlap is an empty tombstone, degraded no-overlap keeps the old ratio display-only.

## Price contracts

- **A series tail is not a live price.** Watchlist row, header and document title overlay
  `liveLastBySymbol` on the polled quote, since the price line draws off the socket and quotes come
  from a REST poll. A pane can hold a settled-only tail (an unconfirmed `stale` answer), so
  `selectOpenBarClose` gates the overlay on the tail bar's interval being open by the calendar
  (`getCandleCloseTime`). `selectFormingCandle` is horizon-based and reads an unconfirmed pane's
  last closed bar as forming, so price display must use `selectOpenBarClose`.
- **A live price is not a licence to rewrite a settled bar.** The 5 s quote poll may drive the
  newest candle when a stream is silent (`fstream.binance.com` can finish TLS and send nothing).
  `reviseFormingCandleFromQuote` allows it only after 2 quiet polls with a disagreeing quote, only
  for `isCryptoWebSocketVenue` panes, and only while `selectOpenBarClose` says the bar is open;
  otherwise a daily stock pane at the bell gets today's price in yesterday's bar. The quiet-poll
  counter is keyed by pane index, symbol and timeframe.

## Background tabs and idle cost

- The paint loop and crypto flush ride `requestAnimationFrame`, suspended when hidden;
  `reconcileAllCryptoSeries` catches up on resume.
- Quote, watchlist and asset-detail pollers and the replay clock use `visibility-aware-interval.ts`:
  hold while hidden, keep cadence across hide/show (away longer than one period refreshes on return;
  flicking tabs cannot burst), leave the leading call to the caller. Replay uses it because the
  background throttle would clamp its 50 ms step to about 1 s; holding keeps `playing` true. The
  Bybit heartbeat and SSE keepalive keep running.
- Oscillator row refs only hold DOM references and never schedule legend updates (that forms a
  render loop); the workspace's stack-change effect handles legend layout. Price formatting reuses
  up to 32 `Intl.NumberFormat`s; timezone parts cache 4,096 entries, copied on return. Canvas
  invalidation is workspace-wide; replacing `chartDirtyRef` with per-pane invalidation and a
  crosshair layer is open in `todo.md`. Measurements: `docs/benchmarks/2026-09-12/fixes.md`.

## Shared API cache and API errors

- `lib/redis-cache.ts` is the optional Redis JSON L2: server-only `REDIS_URL` (never
  `NEXT_PUBLIC_`), keys under `procharting:v1:`, an expiry per key (catalog-style users reuse their
  route's L1 TTL), every failure a miss. Route L1 maps stay as stale fallback, bounded by
  `setBoundedCacheEntry` (insertion-order eviction) because some keys are caller-controlled (the
  crypto quotes key is the whole symbol list). Users include catalogs, asset details, Finnhub
  profiles, stock and symbol search, ticker batches, stock snapshots, crypto quotes, market breadth,
  `/api/stocks/events`, `lib/scannerProviders.ts`, `lib/backtesterScreen.ts` and the stock tail
  envelope.
  Crypto klines, `endTime` pages, admin, auth and user tracking stay off it (live, private or
  request-bound); the stock SSE relay reaches Redis only through the tail envelope's `mergeTail`.
- `docker-compose.yml` runs a private non-persistent `redis:7-alpine` and defaults `REDIS_URL` to
  `redis://redis:6379`; VMs opt in via `REDIS_URL`.
- `lib/api-error.ts`: local failures, including the backtester proxy's and the admission limiter's
  (body size, timeouts, connection failures, throttling, admission storage down), are
  `{ error: { code, message } }`. Upstream responses stream through with status and retry
  metadata; readers accept structured, string and non-JSON errors.

## Known gaps and tests

- Candle-loading telemetry (gap repairs, revalidation, reconnects, snapshot-cache hits) is not
  exported anywhere. Open in `todo.md`, with the `(rightOffset, barSpacing)` viewport, a two-pane
  restore making 3 bootstrap requests, and `bar-density.spec.ts` at 390 px.
- Guards: `tests/e2e/bar-density.spec.ts` (no history pages at rest), `tests/bar-density.test.mts`
  (225 TradingView rows), `tests/e2e/candle-long-idle.spec.ts` (reload waits for the network,
  duplicate panes share bootstrap, reconcile before live), `tests/e2e/stock-first-paint.spec.ts`
  (legend sampled per frame through load, switch, reload and a newer account layout).
- CI: the `admin-security` job runs `test:api-error` and `test:stock-stream-route`
  ([deploy-and-infra.md](deploy-and-infra.md)). The candle unit suites `test:candle-loading`,
  `test:bar-density`, `test:history-backfill`, `test:stock-route` and `test:stock-stream` (which
  guards the client EventSource connection helper) run in no CI job.
