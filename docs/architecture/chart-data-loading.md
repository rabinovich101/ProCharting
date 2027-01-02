# Chart candle loading

How a chart pane sizes, fetches and keeps current its candles, and which rows are authoritative.
Paths starting `app/`, `features/`, `lib/` or `tests/` are relative to `app/procharts/`.

## Bar density and the default view

`features/chart/lib/bar-density.ts` is the single source of truth, fitted to TradingView across 225
widths, 8 timeframes and 3 asset classes (`research/tv-candle-load-report.md`):
`slots = ceil(pane_px / 6)` and `visible = slots - 10` match all 225 rows;
`loaded = max(300, slots - 4)` matches 215, off by at most 2 bars.

- Spacing is pinned at 6 px and the count floats; a short series stays fitted (deliberate).
- One request replaces TV's 300 plus top-up, rounded up to `CANDLE_REQUEST_STEP_BARS` (100): the
  limit is part of the request-pool key and the width is an estimate until the price axis measures,
  so an exact limit would turn a pool hit into a second round trip. Ceilings:
  `MAX_CRYPTO_REQUEST_BARS` 1,000, `MAX_STOCK_REQUEST_BARS` 5,000.
- Warmup (`indicator-warmup.ts`) is added on top: the largest visible study's sum of bar-valued
  inputs at the user's current settings (SMA(500) warms 500), capped at 600; hidden studies and
  `sr-multi-timeframe` count 0. Adding a long study tops an open pane up.
- `createResetViewRange` shares its clamp with the wheel and pinch handlers so the default is a
  range zooming can reach; change them together. While the view is untouched the default is
  re-derived on every measured width change, so it re-fits after a resize too.
- History pages on demand at the oldest bar or below `getRequiredLoadedBars`. **Prepending never
  re-fits the view**; a re-fit re-arms paging and walks the pane to the 50,000-bar cap.
- Deferred: on resize TV keeps `(rightOffset, barSpacing)`, we keep `(startIndex, candlesPerView)`;
  they agree only at a fixed width and saved layouts do not restore spacing. Parity touches
  `ChartPaneState`, the layout schema, every zoom clamp and both draw paths.

## Opening load and request sharing

- `features/chart/components/chart-workspace.tsx` starts every changed pane's (and ratio leg's)
  latest-N request at once; a switch shows the empty pane with the loading skeleton, a failed
  opening request the error state. `CandleRequestPool` shares one abortable promise per key, aborted
  after the last consumer leaves.
- A repair or canonical SSE replacement advances the per-series authority generation before its
  React commit, so an older HTTP result cannot overwrite the pane. Same-identity transport-first
  races keep the user's time range and manual price scale.
- `features/chart/services/market-data.ts` adds `partial=true` only to an opening latest-N
  non-confirm request on a lake (Yahoo-served) venue. Lake venues count as confirmed only on
  `x-candle-confirmed: true`, crypto unless it says `false` (`candle-response-authority.ts`).
- Preflight (`candle-preflight.ts`, `candle-preflight-script.tsx`): the symbol lives in
  `localStorage`, so an inline script replays the recorded opening URL during bundle download (venue
  routing, bar density and warmup stay out of the script). Only `openingLoad` requests are recorded;
  the stored URL is untrusted and replays only as a same-origin candle-route path. Adoption is
  byte-exact, single-use (a Strict-Mode replay or a second pane takes the network) and expires after
  30 s: a miss costs one request, never the wrong series. An unclaimed preflight is dropped once any
  opening request returns (assumes no pane opens late).
- No candle rows persist across loads: a seed holds only settled bars and the browser has no trading
  calendar. Candles live in memory in pane state, not the Zustand store; the preflight URL is the
  only stored candle-loading item. `MAX_CANDLE_SERIES_LENGTH` (50,000) caps pane rows, crypto repair
  merges and stock REST/SSE merges.
- `restoreSavedChartLayout` keeps unchanged panes' bars and view (a newer layout from another device
  must not blank the plot), comparing after it applies a deep-linked symbol so default BTCUSDT bars
  cannot survive under a deep-linked stock.

## Crypto kline proxies

`lib/crypto-klines-upstream.ts` serves `/api/binance`, `/api/binance/futures`, `/api/binance/coinm`
and `/api/bybit` from an in-process URL-keyed TTL cache (not `s-maxage`; responses stay `no-store`,
so no intermediary serves one visitor's tail to another), coalesced so one client's disconnect
cannot abort another's call. Failures are never cached (Bybit errors arrive in HTTP 200).

## Stock current-tail route (`/api/stocks`)

`app/api/stocks/route.ts` with `lib/stock-candle-snapshot-cache.ts`. The lake client
(`lib/market-data.ts`), enabled only when `MARKET_DATA_URL` is set, returns `null` on any error or
timeout (`MARKET_DATA_TIMEOUT_MS`, default 14 s) and reads a missing refresh header as degraded;
venue routing: [market-data-lake.md](market-data-lake.md#app-integration). Every `null` from a
candle read is logged as `lake_candles_failed`; see
[observability.md](observability.md#application-and-client-instrumentation).

- Only parsed lake output enters the bounded L1/Redis envelope (7 days); stock-route tails reach
  Redis only through it, and the lake service has no Redis client. Redis calls have a 250 ms
  ceiling, so Redis is never response authority or a latency gate.
- A snapshot covering `limit` (any snapshot for `partial=true`) confirmed under 30 s ago returns at
  once (`X-Candle-Cache: stale`) while `after()` finishes the refresh. It reports
  `X-Candle-Confirmed: true` unless this request has evidence against it: a window short of `limit`,
  or a refresh that resolved first without `fresh`. Deliberate: the SSE relay re-confirms every
  charted tail each poll, and lake venues count as confirmed only on this header. An older snapshot
  waits up to `STALE_SNAPSHOT_REFRESH_GRACE_MS` (1.5 s) for the refresh, then paints unconfirmed.
- Only a proven refresh re-dates `confirmedAt`: `lakeTailRefreshWasProven` gates all three writers
  (`storeSnapshot`, the route's read-back, the relay's `mergeTail`), so an older degraded read
  cannot overwrite a newer confirmation. Proof needs `refresh === 'fresh'` and a tail state that is
  not `fresh-unverified`/`deferred`, so an absent (older lake) or unrecognized one counts
  ([verdicts](market-data-lake.md#refresh-verdicts)). Unproven reads are still served, persisted and
  reported `confirmed: true`, or alerts would stop for every Yahoo venue; a delisted series
  correctly arrives confirmed and looks like a dark upstream until `symbol_directory` separates them
  (open, app side; `docs/findings-delisted-symbols-confirmed-fresh.md`).
- With no snapshot, a `partial=true` answer of unconfirmed stored rows waits for the full refresh
  (unbounded if short of `limit`, else within the grace), so a closed market pays one lake round
  trip on first open. Stored-row answers are degraded and unconfirmed and start one background
  refresh; an empty lake never returns early. The lake honours `partial` only with `refreshTail`,
  answering stored rows `degraded` without an upstream call when `planGapFill` plans a fetch. Only a
  `fresh` partial read enters the shared snapshot.
- `confirm=true` skips the snapshot and waits, so the deploy gate's `X-Candle-Confirmed: true` probe
  proves a live lake round trip. `endTime` pagination ignores partial mode and is uncached.
- Headers: `X-Candle-Cache` is provenance, not a verdict; `X-Candle-Last-Time-Ms` is bucket time;
  the client never branches on the diagnostic `X-Market-Data-Tail-State`.
- Fails closed: no stock candle path calls Yahoo or Alpaca around the lake (`lib/mcp/candles.ts`
  serves only persisted tuples, `/backtester` requires the lake). The graced wait relies on the lake
  making a `refreshTail` claim loser wait for the owner's write.
- Client repair is capped at `STOCK_REPAIR_MAX_BARS` (1,000). Confirmed latest-N results replace
  their suffix instead of unioning, so Redis cannot resurrect a lake quarantine or deletion.
  Until such a result covers them, the snapshot still holds the deleted bars, and a two-bar read (the
  alerts service sends one each pass) dates it as confirmed again: the next request for 1,000 bars got
  182 deleted ones with `X-Candle-Confirmed: true` (2026-12-24, this route over a stand-in lake). After
  taking bars out of the lake, request each series with `limit=5000&confirm=true` until the reply says
  `X-Market-Data-Tail-State: fresh`. With `deferred` (another read holds the series' 10 s claim) the
  reply lacks the bars and says confirmed, but the snapshot is merged, not replaced, and serves them
  again (2026-12-25, this route over the lake service). Each app process has its own copy.

## Stock SSE stream (`/api/stocks/stream`)

- Up to 30 series per connection, polled every `STOCK_STREAM_POLL_MS` (10 s) with
  `refreshTail=true`. Concurrent pollers share one in-flight read that carries no subscriber's abort
  signal; `mergeTail` is the relay's only path to Redis. The legacy `bar` event goes only to
  symbols-only requests (either deploy order).
- Extended-hours `session` events come from `session-chart.ts` (Yahoo, shared with watchlist
  `extended=1`); a session failure never delays or fails the lake poll.
- The SSE bootstrap is a separate range claim from the pane request, so the tail cannot suppress
  history coverage; the pane bootstrap supplies prior-session history when a cold window is empty.
- A batch with any malformed row is rejected whole. A timestamp vanishing inside the tail emits
  `replaceFrom` plus the full tail; rows rolling out of latest-N stay as history. A fresh empty
  result tombstones the series, a degraded empty one stays displayable but unconfirmed, a partial
  failure serves persisted rows as `degraded`, and only a proven fresh tail emits `live`.
- The client buffers replacements during its `confirm=true` repair, commits REST plus SSE rows
  atomically without shifting the window or re-aggregating minute volume, and goes live only after
  confirmation. Stream errors, degraded statuses and connection errors clear authority at once.
- Admission (`lib/anonymous-rate-limit.ts`, Redis-backed, 503 when unavailable): 6 concurrent and 60
  opens per minute per trusted address (without `BACKTESTER_TRUSTED_CLIENT_IP_HEADER` the stream
  admits, so strangers do not share a cap); rejections send `Retry-After` and `X-RateLimit-Reset`.
  The concurrency lease lasts 60 s and every 20 s heartbeat renews it, so the leases of a process
  that died without releasing (the old slot a deploy removes) free within a minute. A response
  closes after 14 min (its lease released exactly once), and the client reopens.
- `features/chart/lib/stock-stream-connection.ts` owns only the connection (one EventSource per
  workspace); the workspace reconciles candles. Every error closes the source, cancelling native
  reconnect. EventSource hides the status, so any permanently closed source (e.g. 429) waits
  `STOCK_STREAM_REJECTION_RETRY_MS` (60 s), even across subscription changes; it mirrors the route's
  `Retry-After` (`STREAM_RATE_WINDOW_MS`): change them together.

## Extended trading hours (`session=extended`)

A US stock pane on an intraday timeframe can read TradingView's ETH series, 04:00-20:00 New York
(the lake's `stocks_extended`, [market-data-lake.md](market-data-lake.md#extended-trading-hours-stocks_extended)).
Controls and shading: [chart-controls.md](chart-controls.md#extended-trading-hours).

- **Eligibility.** `effectiveTradingHours` (`lib/trading-hours.ts`): extended only for a US listing
  ticker (`isUsListingTicker`: 1-5 letters, a class suffix, no foreign `.L/.F/.T/.V`) on 1m-12h.
  The client's `getEffectiveTradingHours(pane)` (`features/chart/lib/extended-hours.ts`) adds the
  `stocks` venue; anything else reads regular bars whatever the pane asked.
- **Route.** `/api/stocks?session=extended` (`regular` or absent otherwise; anything else is 400)
  reads venue `stocks_extended` through `lakeVenueForSymbol(symbol, tradingHours)`, keys its
  snapshot by `session: extended` (a regular key is unchanged), and every response, error and
  historical page included, carries `X-Candle-Session` with the session it actually served. A lake
  that predates the venue answers 400, which the route turns into its ordinary 502.
- **Stream.** The series token is `SYM|TF|extended`; `bars`, `status` and `error` spread the
  subscription, so they carry `tradingHours: 'extended'` (not `session`, which the market-phase
  event uses). A relay that predates it splits the token at its last `|`, reads `SYM|TF` as the
  symbol and drops it, so an old relay fails closed. The relay drops an extended token for a series
  that has no extended hours.
- **Client identity.** `paneCandleSeriesKey(pane)` appends `\u0000extended` only for an extended
  pane, so every regular key (request pool, authority tracker, settled horizon, crypto) is unchanged;
  the history pager's key (`paneHistoryBackfillKey`), the relay subscription
  (`getPaneStockSubscription`) and the replay sub-bar key carry the session the same way. A session
  change opens the other series without bumping `refreshNonce` (`setPaneTradingHours`, the
  first-paint presentation), because every source keyed by the refresh (S/R, the session volume
  profile) would reload for it. Instead the load guards compare the effective session along with
  symbol, timeframe and refresh (`isSamePaneRead`), and so do `paneMarketRequestKey` and the
  history pager, so a response for the other session never lands.
- **Deploy skew (accepted).** Caddy has one upstream, so a forward deploy never puts a new client
  on an old relay; only a rollback does. A relay without the session drops every
  `SYM|TF|extended` token: with only extended stock panes it answers 400, and the workspace-wide
  60 s stream cooldown also holds back a regular pane added meanwhile. If a later deploy's drain
  sends the tab's REST repair to the new slot while its stream stays on the old one, an extended
  pane can read as live without streamed bars until the connection cycles (at most 14 min). Both
  heal on their own, and neither paints regular bars under an extended pane.
- **Fail closed.** `fetchSingleSymbolCandles` sends `session=extended` and throws "Extended trading
  hours are not available right now." unless the response echoes `x-candle-session: extended`, so a
  server that ignores the parameter cannot paint regular bars under an extended pane. The inline
  preflight never records or replays an extended URL (a replayed response has no headers to check).
- **Settled bars.** `getLastClosedCandleTime` closes an extended bar at its interval's end or the
  session's (20:00, 17:00 after an early close), whichever comes first
  (`getExtendedHoursCandleCloseTime`), so the 16:00 12h bar is confirmed at 20:00, not 04:00.
- **What stays regular.** `liveLastBySymbol` (watchlist Last, details, document title) takes an
  extended pane's forming bar only while it is a regular-session bar. Alerts are keyed by symbol and
  interval, so an extended pane feeds them only when no regular pane of the same series is charted.
  VWAP's calculation timeframe counts hours from 04:00 on an extended pane (`getPaneSessionOpenMinutes`).
- **Known gaps.** The session volume profile's hourly source, the PMC benchmark (SPY) and
  `getAggregationLagMs`' one-hour allowance for 4h-12h stay on the regular series; on an extended
  pane they read regular bars or wait an hour longer than needed.

## Crypto WebSocket coordinator and repairs

- `crypto-websocket-coordinator.ts` reports a socket open only after a matching positive ack or
  first valid candle. Socket open, a gap, `online` and tab return each start an overlapped
  latest-window REST repair; pending frame rows join it or stay unconfirmed if the venue fails. Past
  the 1,000-row cap or with no overlap the window is replaced, and with no coverage-interval map
  older history refills by paging.
- Crypto and stock repair controllers stay separate on purpose (one would need six or seven strategy
  hooks) but share `series-repair-registry.ts`, since diverging there lets a superseded repair
  commit over newer state and roll the pane back. Its `retire` drops only a still-registered repair,
  so a stale completion cannot evict its successor.
- Binance USD-M futures stream from `fstream.binance.com/market/ws`. Plain `/ws` accepts a kline or
  ticker subscription and then sends nothing (measured 2027-01-02); COIN-M still uses `/ws`.

## Series authority

- `confirmedThrough` means a feed has authority now; it clears on any drop or degrade.
  `ChartPaneState.settledHorizon` is a monotonic mark of which bars closed, tagged with its series
  (symbol, timeframe or `refreshNonce` changes invalidate it) and reconciled by `setChartPanes` on
  every transition; writers set only `candles` and `confirmedThrough`. Crypto repair anchors on the
  horizon (the newest row under-fills a reconnect gap). Selectors: `candle-series.ts`.
- "Confirmed" names three things: the `x-candle-confirmed` header, `pane.candlesConfirmed` (feed
  authority from the relay `status` event) and `confirmedThrough`. The legend's stale chip reads
  none of them; it reads `feedUnconfirmedSince` ([quotes-and-symbols.md](quotes-and-symbols.md)).
- Alerts evaluate the newest row including the forming bar on purpose (a price alert fires when the
  live price crosses; do not move them onto `settledHorizonThrough`), gated by
  `canEvaluateCandleAlerts` (`candlesConfirmed`, 2+ candles), so a dark upstream still fires them;
  withholding confirmation would disable alerts and pin the pane degraded. Open in `todo.md`:
  "Park chart alerts while the lake tail is unproven".
- Ratio panes take both legs' authority: a confirmed window replaces its suffix, confirmed
  no-overlap is an empty tombstone, degraded no-overlap keeps the old ratio display-only.
  `fetchMarketCandleBatch` throws on unconfirmed no-overlap only for the latest window. An
  `endTime` page with no overlap returns an empty batch whatever its authority, because stock
  history pages always carry `x-candle-confirmed: false` and the empty page is how history
  pagers detect a ratio's first shared date.

## Price contracts

- **A series tail is not a live price.** Watchlist row, header and document title overlay
  `liveLastBySymbol` on the quote (polled, or streamed for the list's crypto rows; a streamed stock
  quote is newer than the pane and stays as it is), gated by `selectOpenBarClose` (the tail bar's interval is
  open by the calendar), because a pane can hold a settled-only tail. `selectFormingCandle` reads an
  unconfirmed pane's last closed bar as forming, so price display must use `selectOpenBarClose`.
- **A live price is not a licence to rewrite a settled bar.** When a stream is silent the 5 s quote
  poll may drive the newest candle, but `reviseFormingCandleFromQuote` allows it only after 2 quiet
  polls with a disagreeing quote, only for `isCryptoWebSocketVenue` panes, and only while
  `selectOpenBarClose` says the bar is open; otherwise a daily stock pane at the bell gets today's
  price in yesterday's bar.

## Background tabs and idle cost

- The paint loop and crypto flush ride `requestAnimationFrame`; `reconcileAllCryptoSeries` catches
  up on resume. Pollers and the replay clock use `visibility-aware-interval.ts` (hold while hidden,
  keep cadence across hide/show); the chart's Bybit heartbeat and SSE keepalive
  keep running. The watchlist's ticker sockets close on hide and reopen on show.
- Oscillator row refs never schedule legend updates (that forms a render loop). Replacing the
  workspace-wide `chartDirtyRef` with per-pane invalidation is open in `todo.md`. Measurements:
  `docs/benchmarks/2026-09-12/fixes.md`.

## Shared API cache and API errors

- `lib/redis-cache.ts` is the optional Redis JSON L2: server-only `REDIS_URL` (never
  `NEXT_PUBLIC_`), every failure a miss. Route L1 maps stay as stale fallback, bounded because some
  keys are caller-controlled. Crypto klines, `endTime` pages, admin, auth and user tracking stay off
  it (live, private or request-bound).
- The connect handshake and each `GET`/`SET` have a 1 s deadline, like `distributed-admission.ts`
  and `admin-login-rate-limit.ts`. A failed or timed-out connect, or a timed-out command, destroys
  the client and makes every call a miss for 30 s. When a Redis that accepts TCP stops answering,
  the calls already waiting on it (sharing the connect, or queued behind the stalled command) miss
  within about 1 s. Every call after that is an instant miss until the backoff ends. A corrupt
  value or a caller's abort is a miss without the backoff. Tests: `tests/redis-cache.test.mts` (`test:redis-cache`, in `npm test`).
- `docker-compose.yml` runs a private non-persistent `redis:7-alpine` and defaults `REDIS_URL` to
  `redis://redis:6379`. The VM deploy runs `infra/redis` and points `REDIS_URL` at it
  ([deploy-and-infra.md](deploy-and-infra.md)).
- `lib/api-error.ts` shapes local failures (the backtester proxy's and admission limiter's too) as
  `{ error: { code, message } }`; upstream errors pass through with status and retry metadata, so
  readers accept structured, string and non-JSON errors.

## Known gaps and tests

- Candle-loading telemetry (gap repairs, revalidation, reconnects, snapshot-cache hits) is not
  exported anywhere. Open in `todo.md`, with the `(rightOffset, barSpacing)` viewport, a two-pane
  restore making 3 bootstrap requests, and `bar-density.spec.ts` at 390 px.
- Guards: `tests/e2e/bar-density.spec.ts` (no history pages at rest), `tests/bar-density.test.mts`
  (225 TradingView rows), `tests/e2e/candle-long-idle.spec.ts` (reload waits for the network,
  duplicate panes share bootstrap, reconcile before live), `tests/e2e/stock-first-paint.spec.ts`
  (per-frame legend through load, switch, reload and a newer account layout).
- CI: the `admin-security` job ([deploy-and-infra.md](deploy-and-infra.md)) runs `test:api-error`,
  `test:stock-stream-route`, `test:stock-route`, `test:candle-loading`, `test:bar-density`,
  `test:history-backfill` and `test:stock-stream` (EventSource helper).
