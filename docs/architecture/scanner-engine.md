# Scanner engine (services/scanner)

How the scanner service stores its snapshot, answers scans, refreshes fundamentals and hands over
worker leadership. Per-field filter semantics live in [scanner-fields.md](scanner-fields.md).

## Service and schema

A Dockerized service on the Supabase Postgres the lake writes to. No user request waits on a third
party: universe, technical columns and geometric conditions come from local tables. Provider
(TradingView) calls happen only in leader-only background workers: fundamentals every 60 s, the
symbol directory every 6 h and symbol classification every 48 h.

- Migrations in `infra/supabase/migrations/` (RLS on, `service_role` only):
  - `019_scanner_metrics.sql`: `scanner_metrics`, one row per `(venue, symbol, interval)` at the
    latest settled candle, with a candle revision watermark for the underlying history.
  - `020_scanner_fundamentals.sql`: `scanner_fundamentals` (fields OHLC cannot produce) and
    `scanner_fundamentals_runs` (every refresh attempt). `039` reworks its storage.
  - `021_scanner_refresh_queue.sql`: `scanner_refresh_queue`, filled by statement-level triggers on
    `market_candles`.
  - Settings registries: `scanner_trendline_settings` (031, `swept_at` from 032),
    `scanner_proscript_signals` (035) and `scanner_volume_zone_settings` (036).
- Runtime: Node 22 + TypeScript, `node:http` and `pg` only. `tsc` build for Docker,
  `node --experimental-strip-types` for dev and tests.
- Endpoints (`server.ts`): dependency-free `GET /live`, `GET /health` (schema and worker
  leadership), `GET /coverage?venue=`, `POST /scan`. `/symbols` and `/symbols/classification` serve
  the symbol directory (see [below](#symbol-directory-and-classification)).
- The browser scanner service checks success envelopes and propagates cancellation after the JSON
  body read, so cancelled or malformed responses never reach deferred React row updates; malformed
  ones show the retryable error notice.

## Database pools and worker leadership

- `database-pools.ts`: `DB_POOL_MAX` (default 6) is the whole per-process budget. With workers on,
  two connections serve HTTP and four serve snapshot/metadata workers plus the persistent leadership
  connection. API-only replicas give HTTP the full budget. A worker replica needs at least 3 (API,
  leader, one background query). Both pools close on shutdown.
- Workers are single-writer under a PostgreSQL advisory lock (`leader-lock.ts`). The heartbeat runs
  every 5 s with a 3 s timeout on the lock session; a missed heartbeat reads as lost leadership.
- `/health` answers 503 `leadership: waiting` until `workerLeadershipReady`. Readiness means this
  process owns the workers and can answer scans, not that maintenance is done.
  `worker-activation.ts` orders it: start workers, publish readiness, then run the stale-series
  sweep, awaited inside the callback because `ScannerWorkerLeader` starts its heartbeat only once
  the callback settles, and a detached query on the same session would queue ahead of it.
- Before queueing in `pg_advisory_lock`, the lock session sets
  `client_connection_check_interval = '2s'` (PostgreSQL 14+) and TCP keepalives (10 s idle, 5 s
  interval, 3 probes), so a killed leader's backend exits about 2 s after the socket dies, even
  mid-statement, and a killed waiter leaves the queue. All four are user-settable; a refusal is
  unexpected, logs a warning and keeps leadership. `tests/database-pools.test.mts` proves it against
  PostgreSQL 15 by destroying the lock session's socket mid-statement; it needs
  `SCANNER_API_POOL_TEST_DATABASE_URL`, which CI sets.
- `services/scanner/docker-compose.yml`: healthcheck 5 s interval, 3 s timeout, 5 retries,
  `start_period: 90s` (about 115 s; `docker compose up --wait` treats the first `unhealthy` as
  terminal, which fails a deploy and its rollback alike). No `stop_grace_period`, so Docker SIGKILLs
  after 10 s and the scanner's 20 s shutdown budget never applies under Docker.
- Kubernetes (`scripts/deploy-kubernetes.sh`) applies the release without `scanner-worker`, waits
  for `deployment/scanner`, then applies the full release with ApplySet pruning, so old API pods
  never meet rows stamped with a version they reject. VM mode replaces the combined process at once.

Known gaps (todo.md, "Scanner: performance and production checks"):

- The activation sweep (`enqueueStaleSeries`, an `insert ... select` over `market_candles` on the
  lock session) takes 25-60 minutes and inserts nothing.
- `stop()` cannot interrupt activation, so an outgoing leader mid-sweep works until Docker kills it.
- The dead-client check protects a handover only when the outgoing leader's image runs it. Whether
  the running leader does is an open item in todo.md; until it is closed, check before a scanner
  deploy that the leader's lock session is idle:

```sql
select a.state, left(a.query, 60) from pg_locks l join pg_stat_activity a using (pid)
 where l.locktype = 'advisory' and l.classid = 1347568456 and l.objid = 1396919890 and l.granted;
```

## The snapshot (`scanner_metrics`)

- `values` jsonb is keyed by canonical column names (`SMA50`, `RSI`, `BB.upper`) without a
  timeframe suffix. Indicator keys mostly come from `scannerIndicatorColumn()`, so writer and
  matchers share one key space; base keys, `MACD.signal`/`MACD.hist` and `VWAPOK` are literals or
  shared constants, and `tests/snapshot-keys.test.mts` pins the written key set. `previous_values`
  holds the same keys one bar back for `crosses up`/`crosses down`.
- With several parameter sets, one owns the bare key and the rest flatten parameters into it
  (`BB.upper_50`, `Stoch.K_5_3_3`). These are TradingView's column names, so a value means what a
  TradingView scan means, even where the bare key is not the filter's default set (Stochastic).
- Anchored VWAPs put the anchor after `@` (`VWAP@Y`, `VWAP.sd@10Y`, `VWAP@E[1]|1W` as a query
  column) because `|` and `[` belong to the column grammar and bare `VWAP` is the Session anchor.
  `scannerVwapSnapshotValues` stamps `VWAPOK` on every row, separating a row not yet rebuilt from
  one whose history does not reach the anchor.
- Settings are the chart's shipped defaults from `INDICATOR_DEFINITIONS`, so a hit is the event the
  chart draws. Changing one is a `SCANNER_ALGO_VERSION` bump.
- Indexed scalars (`change_percent`, `rsi`, `sma_50`, ...) are GENERATED from `values`, so they
  cannot drift; `quote_volume` is generated from the row's `close * volume`.
- No stored key: `atrPercent` is `ATR / price * 100` on both sides; Ichimoku `spanA`/`spanB` are
  trimmed so `Lead1`/`Lead2` report the cloud at the current bar, not the displaced tip.
- MACD stores `MACD.macd`, `MACD.signal`, `MACD.hist` at 12/26/9 only; the filter's `line` picks
  `MACD.macd` (`level`) or `MACD.signal`. The panel shows periods as a read-only chip; tunable
  periods would need a re-snapshot per value or the refine cap.
- Extremes ride `BASE_TECHNICAL_COLUMNS`, not named `ScannerRow` props: the exhaustiveness
  assertion in `query.ts` would force a named numeric prop into `SCANNER_SORT_KEYS`.
- Persistence skips identical rows (same source revision and values).

**Snapshot or per scan.** A filter that exposes a parameter belongs in `refine.ts`; one that does
not is precomputed. Supertrend (`STD`/`STA`) and MACD pivot divergence (`MPD`) are computed in
`computeSeriesMetrics` from the row's own interval: per scan they would fall under the traded-value
candidate cap, which biases the sample (bullish divergences live in thin, beaten-down names). Two
parameterized families are snapshot exceptions, precomputed per registered settings set:

- Automatic trend lines, for coverage: a universe pass is a minute or more of single-threaded work,
  beyond any request budget. A lookback above `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS` (15,100), or a
  timeframe whose interval the snapshot does not maintain, is answered per scan, capped and saying
  so (`snapshotTrendlineRequests` in `scan.ts`; [auto-trend-lines.md](auto-trend-lines.md)).
- S/R Vol zones (`SRVZS`/`SRVZR`, legacy `SRVS`/`SRVR`), for correctness: weekly and monthly tiers
  read `lookbackBars` of their own bars (300 monthly is about 6,500 daily), while every request-path
  reader clamps to `SCANNER_MAX_DAILY_BARS` (1,300). Truncation yields a different level set and no
  depth converges; only the worker's unbounded daily read (`selectCandleTails`, null tail on `1d`)
  answers ([support-resistance.md](support-resistance.md)).

## Algo versions and rebuilds

`packages/scanner-core/src/version.ts`:

- `SCANNER_ALGO_VERSION` is `scanner-v13`. Reads accept only `scannerCompatibleAlgoVersions`
  (v13 back to v3); unknown versions stay excluded.
- Bump on any change that can move a value **and on a purely additive key**. `enqueueStaleSeries`
  enqueues only series without a row at the exact writer version, so an unbumped key reaches a
  symbol only when its candles change (never, on a closed market) and its filter silently matches
  nobody. Bump, list the old version as compatible, and old rows answer while the worker enriches.
- Gating a family on older rows is separate from compatibility and keys on the version that wrote
  the row. `loadScannerBaseRows` (`rows.ts`) withholds price extremes from rows outside
  `SCANNER_ACCURATE_EXTREME_VERSIONS` (v5+) and reads `Candle.*` only from rows in
  `SCANNER_ACCURATE_CANDLESTICK_VERSIONS` (v11+).
  A bump that leaves those families alone must add its version to both lists, or New high/New low
  or every pattern filter goes dark for the rebuild.
- `tests/snapshot-keys.test.mts` runs the writer over 1,200 deterministic bars and pins the key set
  to a literal list carrying the version, and asserts every `BASE_TECHNICAL_COLUMNS` entry is
  written. Trend-line level/cross/touch/candidate keys are excluded (`npm run test:indicators` gates
  that geometry); `ATLOK` is pinned.
- Startup queues stock/index series lacking an exact-version row, quiet markets included. The worker
  replaces rows in place; startup never bulk-deletes old versions, and deleted snapshots can only
  come back through the worker.
- Pre-v5 rows withhold price extremes; a scan using them reports incomplete enrichment while other
  filters read the compatible universe. Queued daily series with no compatible row produce a
  rebuild warning with available/missing counts. Strict scans (export, MCP) reject incomplete
  results.
- Completeness metadata is read in the same SQL snapshot as the base rows and cached with them; the
  daily queue count and latest enqueue time are in the cache identity, so a finishing refresh cannot
  mark an older cached result complete.

## Price extremes and performance columns

- Keys per window, no timeframe suffix: `High.52W`, `High.1M`, `High.3M`, `High.6M`, `High.All` and
  `Low.` twins, always read from the daily base row. `52W` is 364 days; months subtract calendar
  months with month-end clamping. A series shorter than the window gets no key.
- `All` comes from `selectCandleExtremes` (`max(high)`/`min(low)` over the whole stored daily
  series, one indexed range scan per symbol, daily refreshes only), because the 1,000-bar
  `SCANNER_SNAPSHOT_BARS` tail would make it a four-year high. It means stored history, not listing
  inception, and the UI says so.
- `Perf.W`, `Perf.1M`, `Perf.3M`, `Perf.6M`, `Perf.Y` follow TradingView: last close against the
  open of the last bar dated on or before the last bar's exchange-local date minus 7/30/90/180/365
  days (weekends fall back to Friday). Dates come from `resolveExchangeDays` in `VENUE_TIME_ZONES`,
  not millisecond arithmetic, because daily bars are stamped 13:30Z or 14:30Z by season.
  `Perf.YTD` uses the year's first bar's open. A young listing gets no key where TradingView uses
  since-inception (recorded in the root `tradingview-stock-screener-gap.md`). Pre-v13 rows serve
  the old definition; the family is not gated, because a value a few points off is closer to right
  than a blank column on six filters.
- Catalog: **New high** and **New low** only, presets `52W`/`1M`/`3M`/`6M`/`All`; Custom opens
  `scanner-extreme-editor.tsx`. Draft edits are local and do not re-render the result table. Chips
  keep the New high/New low name and show period, comparator, percentage and direction. Apply
  replaces the originating chip, adding a separate custom period keeps the other conditions, and
  Cancel leaves the submitted filter untouched. The contract accepts positive integer
  `D`/`W`/`M`/`Y` counts up to 3,650 days, 520 weeks, 120 months or 10 years; days and weeks are
  elapsed days, months and years are calendar periods clamped at month-end and leap day.
  `newHigh`/`newLow` compare the daily high/low; custom percentages compare the last price, so a
  bar that touches a new high and closes below it differs from a close exactly on the high.
- Fields `percentOffHigh`, `percentAboveHigh`, `percentAboveLow`, `percentBelowLow` carry offsets;
  `percentOfHigh`/`percentOfLow` stay for saved queries. `scanner-extreme-editor.ts` translates
  legacy ratios without changing matches; Between may cross the level (a ratio range internally).
  Offsets are nonnegative; below-offsets cap at 100%, above-offsets may exceed it. Comparisons keep
  signed values, so "at most 5% above" a level also matches prices below it; the shared API keeps
  signed comparisons for backward compatibility. The window includes the current candle, so Above
  high and Below low are disabled: a saved selection stays visible with an immediate explanation,
  Apply requires a supported direction, and saved zero-offset comparisons reopen on the supported
  side with the comparator reversed. Bounds use a 1e-9 tolerance. Chip identity includes period,
  operator and normalized bounds, so converting a saved ratio to an offset cannot silently remove a
  complementary condition on the same period and field; exact duplicates are still deduplicated.
- Custom periods (`services/scanner/src/price-extremes.ts`) run after ordinary conditions, before
  pagination and the capped geometry pass. `selectDailyExtremeWindows` aggregates indexed daily
  ranges bound to `ScannerRow.asOf`, requiring history to the boundary and a candle at the snapshot
  time; the boundary check runs first, so an unavailable window skips its range scan. Coverage also
  checks the requested side of every preset/All level already in the snapshot, without extra SQL.
  Missing levels stay absent with an incomplete-results warning (strict rejects), and missing daily
  history is reported once with its cause. Known preset nonmatches are dropped before coverage
  accounting; refreshed windows replace their keys. No version bump.
- The custom path bounds SQL batch size and query concurrency, not the symbol count: unlike
  `refine.ts` it has no candidate cap. Limits: at most four concurrent queries per pool
  (`MAX_CUSTOM_QUERIES`; scans use the API pool, which has two connections on a worker replica,
  so the rest queue there), coalesced identical selections, and a 30 s cache of at most 8
  selections or 100,000 symbol/window pairs. Cache keys hold venue and sorted
  period/symbol/snapshot time, so paging and percentage changes reuse levels while new bars
  invalidate at once; the TTL bounds staleness after same-timestamp history repairs. Results copy
  the values onto result rows and never mutate the cached base rows, which are shared across scans
  and pages; operator row-cache resets clear custom levels too.
- `ScannerNotices` shows the most-traded/candidate-limit text only on a real truncation warning;
  service warnings keep their own counts when venues are combined.

## Scan path: one filter evaluator

- Filtering, sorting and pagination are `applyScannerQuery` from `packages/scanner-core`, the same
  function the app uses. No SQL filter compiler: a second evaluator would have to agree with the
  first across every field, operator, target and band forever.
- SQL only selects the venue's rows, joins fundamentals and projects the named metric keys as bound
  parameters. A query names at most sixteen of a row's hundred-plus metrics.
- Panel and validator both read `scannerFilterOperatorsFor(field)` (twelve moving-average
  conditions for comparable indicators, five for `atrPercent`, the trend-line set, or the plain
  numeric or text sets) and `scannerFilterTargetsFor(field)`, so a query cannot express what the
  editor does not offer. Averages and bands target the whole catalog; `SCANNER_FIELD_TARGETS`
  narrows each oscillator to `value` or itself (DMI also `adx`). A target indicator carries
  `targetLength`, `targetLine` and `targetTimeframe` (a daily reading against the same symbol's
  weekly one). `isScannerConstantCrossField` lets an oscillator cross a constant; an average
  crossing a fixed price is refused.
- `loadScannerBaseRows` (`rows.ts`) left-joins fundamentals onto metrics. `market` is
  `coalesce(nullif(fundamentals.market, ''), directory.exchange)`, so funds and receipts get their
  exchange. The `symbol_directory` join is limited to the `stocks` venue so an index or crypto
  symbol cannot pick up a US ticker's exchange. A symbol in neither table maps to `market: ''` (not
  null: `ScannerRow.market` is required), and `matchesScannerFieldFilter` treats empty text as no
  value: no `is`, `is not` or `contains` matches it.

## Base-row cache (`scan.ts`)

The UI pages 100 rows at a time and re-runs the query per page, so the query-independent base rows
are cached per venue and re-read only when the watermark moves.

- Identity (`readWatermark`), in three parts:
  - *membership*: the `scanner_metrics` row count and the missing-snapshot count
    (`MISSING_SNAPSHOTS_SQL` in `rows.ts`, the same expression the base-row read reports). The
    queue contributes that count, not `max(enqueued_at)`, which the candle trigger moves on every
    write;
  - the metrics stamp, `max(updated_at)`;
  - *joined* stamps for the left-joined tables: `scanner_fundamentals` and `symbol_directory`,
    each `max(fetched_at)` and row count (a delete moves a set without moving its maximum). The
    fundamentals stamp moves only when content changes ([Fundamentals](#fundamentals)); the
    directory stamp moves on every 6 h refresh. A joined table never adds or removes a row.
- A moved value (the metrics stamp or a joined stamp) may be answered from held rows for
  `BASE_ROWS_MAX_STALE_MS` (60 s), measured from the entry's `confirmedAt`: the last watermark read
  that matched it, at its load or at any later scan's cache hit. One re-read runs behind them that
  every other scan shares (a scan whose client leaves stops waiting on it without cancelling it;
  see [Admission and abandoned scans](#admission-and-abandoned-scans)). A membership change
  invalidates at once, and a `strict` scan never gets held rows. Reasons: during a version rebuild
  the worker rewrites `scanner_metrics` continuously, and the one-minute fundamentals refresh moves
  the joined stamp about every 65 s; a full read in front of the next scan can exceed the app's
  20 s `SCANNER_TIMEOUT_MS` (502 from `/api/scanner`). A bound from the load would expire between
  refreshes on a scanner in constant use; from `confirmedAt` it does not, and served rows are still
  never more than 60 s behind. The first scan after an idle minute waits.
- `patchBaseRows` reads only rows with `updated_at` at or after the held watermark, via
  `scanner_metrics_watermark_idx (venue, interval, updated_at desc)`, and merges them. On a 13k-row
  table with synthetic `values` (not the production ~96-key documents), one worker batch was a
  60-row index scan touching 3 buffers (0.03 ms) against a full sequential scan touching 200
  (2.2 ms); the real cost of a full read is parsing ~13k `values` documents in Node. The bound is
  inclusive because a worker batch shares one transaction timestamp. It falls back to a full read
  when a joined stamp moved, the delta is empty, or the merged count disagrees; a smaller count is a
  delete, caught before any query. A moved missing count does not stop a patch: the delta read
  computes it over the whole queue. `upgrading` is a symbol set because a delta sees part of the
  universe. The patch is sound only because snapshot upserts commit in stamp order
  ([Refresh queue and snapshot worker](#refresh-queue-and-snapshot-worker)).
- Open todo.md items measure the patch saving on production-shaped rows, check the 60 s window at
  production size, and track rebuild brownouts from identity moves.
- `tests/base-rows-identity-postgres.test.mts` runs the real queue trigger and writers against
  Postgres and checks which part of the identity each write moves.

## Admission and abandoned scans

`POST /scan` admits at most `SCANNER_SCAN_MAX_IN_FLIGHT` (16) scans at once and answers the rest
429 `The scanner is busy. Try again shortly.` with `retry-after: 2`. The app reports that refusal as
a 502 carrying the engine's message, because `executeScannerQuery` gives a scan whose every venue
failed the default 502 status.

A slot belongs to a scan whose client is still connected:

- The app route passes `request.signal` to `executeScannerQuery`; `lib/scanner-service.ts` closes
  the engine request at its own 20 s `SCANNER_TIMEOUT_MS` abort.
- `server.ts` aborts the scan's `ScanOptions.signal` when the response closes before it finished.
  It listens on `res`, not `request`, because a request's `'close'` fires once its body is read.
- A scan waiting on a shared read stops waiting through `waitUnlessAborted`
  (`wait-unless-aborted.ts`): the base-row reload (`refreshBaseRows`) and the custom-extremes read
  (`cachedCustomExtremeValues`). The read keeps running for the other waiters and fills the cache.
- A scan inside its own query cannot withdraw it. It keeps the slot until that query returns, then
  stops at the next `signal.throwIfAborted()` stage boundary in `runScan`.
- The slot is released only in `handleScan`'s `finally`, never twice; the engine logs
  `scan abandoned by its client after <n>ms; slot released`.
- The custom-SNR shared calculation is not detached, because `pendingAfterMs` already answers 202
  after 8 s.
- Without this, scans the app abandoned at 20 s held their slots through a cold base-row read (254 s
  after a VM reset) until the engine refused everything. `services/scanner/tests/server.test.mts`
  reproduces it with real `fetch` aborts.

The request path has no `statement_timeout`:

- The API pool runs the shared base-row read, which can take minutes cold. A pool-level timeout
  short enough to bound a slot would kill that read on every attempt, so a cold engine would never
  warm.
- With the workers off, `background === api` (`database-pools.ts`), so it would also reach the
  snapshot worker, and it would kill refine's shared candle reads.
- A timeout scoped to a scan's own queries needs a dedicated client with `set local
  statement_timeout`, as the lake's breadth kernel does; that is an open item in `todo.md`. The wait
  for a pool connection is bounded by `connectionTimeoutMillis` (10 s), which surfaces as a 500 that
  the app reports as a 502.

## Refresh queue and snapshot worker

- Triggers on `market_candles` enqueue the exact series a write touched; the queue coalesces on the
  series key. `upsertCandles`' `is distinct from` guard means a byte-identical forming-candle
  rewrite enqueues nothing, so the 10 s live-tail poll cannot spin the worker. The data-quality
  service also audits readiness and requeues missing work.
- `claimRefreshBatch` leases with `FOR UPDATE SKIP LOCKED` (replicas need no coordination), ordered
  by `enqueued_at`. Producers (candle trigger, `enqueueStaleSeries`, `enqueueTrendlineSweep`)
  re-raise a request by moving `enqueued_at`; `completeRefresh` deletes only if it still matches the
  claim, so a candle arriving mid-claim is not lost. `enqueueTrendlineSweep` moves it on leased
  rows only, so a filter edit does not reorder the backlog. Pinned by
  `tests/refresh-queue-postgres.test.mts` and `tests/trendline-settings-postgres.test.mts`.
- A dirty series is recomputed from its stored tail, never advanced from persisted recursive state.
  Migration 021 names the condition (1m/5m ingestion) that would justify an incremental path. A
  daily row reads its whole history (VWAP, levels, zones). A registered trend-line set costs what
  the `refine.ts` model charges (see [Per-scan conditions](#per-scan-conditions-refinets)): about
  50 ms per symbol at 15,000 bars.
- A series with too little history has its row deleted, so a delisted symbol stops answering.
- Claims of `SCANNER_SNAPSHOT_BATCH_SIZE` (200) run as 50-symbol units per venue/interval,
  `SCANNER_SNAPSHOT_CONCURRENCY` (4) at a time. Their `upsertSnapshotRows` calls run one at a time
  (`writeInOrder`). Each stamps `updated_at = now()`, the statement's start, so overlapping upserts
  could commit in the opposite order to their stamps, and a base-row patch (rows at or after the
  held stamp) would never read the late one. Serialized, a visible stamp implies every earlier one
  is visible. Candle reads and calculation stay concurrent.
- `SCANNER_SNAPSHOT_INTERVALS` defaults to all eleven canonical lake intervals. The data-quality
  service maintains their source coverage through bounded audits, and initial ingestion and
  provider rate limits decide when each becomes ready, so a configured interval can still be
  sparse. `120` has no stored interval and derives from `1h`. A filter on an unmaintained
  timeframe is a warning to an interactive scan and a refusal to a strict one.

Snapshot calculation pool:

- `calculateSnapshotMetrics` (`snapshot-calculation.ts`) is the per-symbol step of
  `drainSnapshotQueue` as a pure function of plain data: candles, venue, interval, extremes, the
  US-session flag, the complete-VWAP-history flag, the earnings time and the registered trend-line,
  zone and ProScript sets. A new input that needs the database must be resolved in the drain and
  passed in. The drain keeps claims, revisions, candle reads, writes and completion on the main
  thread.
- `snapshot-calculation-pool.ts` / `-worker.ts`: a `worker_threads` pool that keeps calculation off
  the event loop serving scans, `/health` and the heartbeat. Threads start on the first job; a
  crashed thread is replaced and a failure rejects only its job. Running plus queued jobs are capped
  at `snapshotConcurrency`.
- `SCANNER_SNAPSHOT_CPU_WORKERS`: default 1, clamped to 1..`SCANNER_SNAPSHOT_CONCURRENCY`. The
  Kubernetes worker pod is limited to one CPU and pins it to 1. On VM 102 raise it only after
  checking `nproc` and the load from Postgres and the app slots; the core count is an open todo.md
  check.
- `SnapshotWorker.stop()` aborts the drain, closes the pool (terminating calculations) and waits
  for the drain, which releases unfinished claims as `released: snapshot worker stopped`. `loop`
  sleeps `SCANNER_SNAPSHOT_IDLE_POLL_MS` when every claimed series failed, instead of re-reading
  the same 200 histories as fast as Postgres serves them.
- `services/scanner/Dockerfile` runs one calculation through the compiled pool after `tsc`, since
  a missing worker entry leaves `/health` and scans green while every job fails. Under
  `--input-type` (which file workers refuse) the pool passes the other parent flags as `execArgv`;
  otherwise threads inherit, because an explicit list rejects flags like `--max-old-space-size`.

## Settings-set sweeps

Trend lines, ProScript signals and S/R Vol zones are precomputed per registered settings set. The
registry row is durable, so the sweep that fills it must be recoverable too: `refine.ts` drops
trend-line requests the snapshot claims to carry (`snapshotTrendlineSignatures`) and dialled S/R
Vol geometries have no per-scan path, so a sweep that were never recovered would leave its set
matching zero rows ("being calculated") indefinitely, with nothing to fall back on.

- A refresh replaces `scanner_metrics.values` wholesale (`values = excluded.values` in `db.ts`), so
  a key the writer does not compute on that refresh is deleted, not kept. The drain reads the
  registries through a 5 s cache (`CACHE_TTL_MS` in `trendline-settings.ts`,
  `proscript-signals.ts`, `volume-zone-settings.ts`), so a batch drained just after a set registers
  writes rows without its keys. That is why a sweep is a claim retried from observed markers.
- `swept_at` (migration 032) is a claim. `claimTrendlineSweep` stamps and returns a signature in
  one statement, so of two racing scans one sweeps. `runScan` calls it for sets whose ready marker
  is missing from rows it just read: the trigger is observed snapshot state, never registry age.
  Repairing a drifted `options` clears the stamp. `claimProScriptSweep` and `claimVolumeZoneSweep`
  follow the same pattern.
- A lost sweep is reclaimed after its family's retry window, which must outlast a real
  full-interval sweep or a scan during a drain claims a redundant second one:
  `SCANNER_TRENDLINE_SWEEP_RETRY_MS` and `SCANNER_PROSCRIPT_SWEEP_RETRY_MS` 5 min,
  `SCANNER_VOLUME_ZONE_SWEEP_RETRY_MS` 30 min, because a sweep with every registered cost can take
  15-25 min worst case (`config.ts`).
- Retries enqueue only snapshots lacking the marker, the current algo version or the current source
  revision. A completed calculation with no support line is complete.
- Progress counts only rows that can gain a value. `loadScannerTechnicals` returns
  `symbolsByInterval` (collected before the value check), and `snapshotConditionCoverage` counts
  trend-line, ProScript and VWAP conditions over it. The unready set is what `claimTrendlineSweep`
  and `claimProScriptSweep` are handed: counting the whole universe would make rows that can never
  be marked re-claim a full-interval sweep every `*_SWEEP_RETRY_MS` forever, and a finished sweep
  would report "being calculated" permanently. Symbols with no series at that interval are
  disclosed ("does not maintain a 1w series for 45 of 51 candidates"), not refused, since the gap
  is permanent. On 1D this is a no-op.
- `/coverage` returns, per registered set, `trendlines` (`{interval, signature, sweptAt, readable,
  symbols, missing}`), `volumeZones` and `indicatorSignals` (ProScript). For all three, **`missing`
  above zero with `sweptAt` older than one sweep is a defect** (a trend-line sweep over the US
  universe takes one to two minutes, a volume-zone sweep up to 25 min). Its four reads run
  sequentially: each takes its own connection, and a worker replica's API pool has two. The
  trend-line ready marker is built with `scannerTrendlineReadyColumn`, the writer's function, not
  by concatenating `ATLOK` in SQL. A row whose stored `options` do not derive its signature is
  `readable: false`.
- `runScan` logs venue, interval, signature and missing count on every claim; a set that recurs is
  a sweep being lost. todo.md has an open check for stuck sets.

## Per-scan conditions (`refine.ts`)

Slopes, pivot S/R and trend lines above the snapshot cap are rebuilt from lake candles after every
other condition has narrowed the candidates. Values are cached by symbol, timeframe, bar count and
last bar time, so the next page recomputes nothing.

- The candidate budget is latency: 1.5 s divided by the summed per-symbol cost of the named
  conditions (`COST_PER_SYMBOL_MS`: slope 0.03, level 0.05, trend line 3.3 ms), clamped between a
  200-symbol floor and `SCANNER_REFINE_MAX_CANDIDATES` (2,000). A flat symbol cap either starves
  cheap conditions or over-serves trend lines.
- Trend-line cost scales by `requiredTrendlineBars / TRENDLINE_COST_REFERENCE_BARS` (1,000), never
  below 1; the 50,000-bar maximum falls to the floor. The floor is the one case the budget cannot
  shrink: a very deep lookback still evaluates 200 symbols and can exceed 1.5 s.
- History batches hold `BATCH_CANDLE_BUDGET` (85,000) candles per slot: symbols per batch is that
  divided by the widest requested bar count, clamped to 1-100.
- Truncation is typed coverage (`coverage.localSeries`: `candidates`, `evaluated`, `complete`) and
  logged; the UI shows both numbers and the footer stops saying "All results loaded". A `strict`
  scan refuses above the ceiling with `RefineLimitError`, which `server.ts` maps to 413 ("narrow
  it"; a 500 would invite a retry that cannot succeed). The same error refuses a strict scan on an
  unmaintained timeframe or with unexplained missing history.
- A candidate with no lake series at the requested interval (known from the `selectCandleTails`
  read) leaves `coverage.candidates` and is disclosed as a notice, counted once. One that has its
  series and still resolved nothing keeps the incomplete warning and strict refusal.

## Fundamentals

- `fundamentals-worker.ts` (leader only) runs `refreshFundamentals` every
  `SCANNER_FUNDAMENTALS_REFRESH_MS` (60 s). `upsertFundamentals` (`db.ts`), the only writer of
  `scanner_fundamentals`, writes in one statement only the rows that are new, changed (row-wise
  `is distinct from` over every stored value column and `source_version`, not `fetched_at` or the
  generated `market_cap` / `pe_ratio`) or marked unconfirmed. The filter is in the `select`:
  `on conflict ... do update ... where` would skip the update but still lock the conflicting row,
  which sets `xmax`, dirties the page and writes WAL for every row each minute.
  `tests/fundamentals-storage-postgres.test.mts` checks each row's `(ctid, xmin, xmax)` across an
  identical refresh. `fetched_at` is therefore when the stored content was fetched, not when it was
  last confirmed. During a session about a fifth of the rows change per refresh.
- The prune or the omission mark runs as a separate statement; a scan landing between them is
  covered by the fundamentals row count in the base-row cache identity. Data older than
  `SCANNER_FUNDAMENTALS_STALE_MS` (15 min) is a scan warning.
- Confirmation is per run. The newest succeeded `scanner_fundamentals_runs` row that recorded
  `rows_fetched` confirms every symbol it returned, as of its `started_at`. A succeeded run that
  cannot prune stamps `unconfirmed_since` on the stored symbols it did not return, with their last
  confirmation: `greatest(fetched_at, newest such run's started_at)`, taken before the run records
  its own success, so the newest such run is the previous one. That run returned every unmarked row
  still stored, or the row would already be marked or deleted. A row keeps its first mark, and the
  upsert clears it when the symbol returns. Runs from code before migration 042 left `rows_fetched`
  null and marked nothing, so they do not count; the rows they returned carry their restamp in
  `fetched_at`. Readers: `selectFundamentalsFreshness` (scan warning, `coverage.fundamentals`) uses
  `greatest(newest succeeded started_at, max(fetched_at))`; the data-quality
  `scanner_fundamentals_stale` audit uses, per listed row,
  `coalesce(unconfirmed_since, greatest(newest such started_at, fetched_at))`. `rows_fetched` is
  what the provider returned and `rows_written` what changed.
- A failed refresh is recorded and swallowed: old rows keep serving and the scan reports their age
  in `coverage.fundamentals.ageMs`, because clearing the table or letting the error reach the scan
  would turn a provider blip into an empty scanner. Strict mode refuses never-loaded fundamentals
  but only discloses old ones: failing a purely technical export over 15-minute-old market caps
  would be a refusal with nothing wrong behind it. A successful refresh never marks omitted symbols
  fresh.
- Storage (020 and 039): only the `symbol` primary key. No market-cap, sector, industry or
  index-membership indexes: the scan joins fundamentals by `symbol` and filters and sorts in
  `scanner-core`, so SQL would never use them. 020 has the same layout as 039, so a migration
  replay does not recreate them. `fillfactor = 50` reserves room for one replacement generation so
  updates are HOT. The room frees only when autovacuum or read pruning removes the old generation;
  a transaction open in this database blocks both, a write transaction open in another database on
  the server blocks read pruning but not VACUUM, and refreshes meanwhile move rows to new pages.
  The replayable migrations change only indexes, storage settings and nullable columns; a bloated
  heap needs a separate one-time rewrite with scanner and data-quality stopped
  (`docs/runbooks/scanner-fundamentals-bloat-reclaim.md`, owner-approved, never a migration). The
  layout cut fundamentals WAL by 79-87% locally. Checks: `docs/verification/scanner-recovery.md`.
- Migration 042 adds `unconfirmed_since` and `scanner_fundamentals_runs.rows_fetched` behind a
  `pg_attribute` check, because `add column if not exists` takes ACCESS EXCLUSIVE before it checks
  and the runner replays the phase on every migration change. The first application still needs
  that lock once while the previous release writes and scans the table, so it retries 2 s lock
  attempts, up to 60, a second apart, each in a subtransaction whose rollback releases what it
  took; a scan waits at most about one attempt behind it. The storage suite covers a replay under a
  held lock and a first application behind a reader that holds on for 7 s.
- Prune: after a successful upsert, `deleteUnreturnedFundamentalsRows` deletes the stored symbols
  the payload did not contain (an anti-join over `unnest`, a hash join; `<> all` over ~11k
  elements would compare every pair). It compares symbols, not `fetched_at`, because an unchanged
  row is not rewritten. It runs only when both hold, and otherwise `markOmittedFundamentalsRows`
  runs instead:
  - The fetch is complete: `data.length` reaches the provider's `totalCount`, the full match count
    whatever `range` asked. The request asks `range: [0, 20_000]` (`tradingview.ts`), so a universe
    past 20,000 rows, a cut-short page or a payload without `totalCount` reads as incomplete and
    the prune stops without any error.
  - At least `SCANNER_FUNDAMENTALS_MIN_PRUNE_ROWS` (5,000; ~11.4k are returned) rows were
    returned. Rows written is no measure: an unchanged complete refresh writes nothing and must
    still prune. This stops a provider-side collapse that reports itself complete.
- `normalizeFundamentalsPayload` throws on zero stock rows before any write. The delete compares
  symbols, so it needs no `source_version` clause. Only refreshes that removed rows are logged.
- Pruned symbols are mostly inactive OTC names that TradingView's screener and the symbol directory
  also omit, plus delistings and renames; their metrics rows stay. Refreshing them by ticker was
  rejected as extra provider traffic. Fundamentals cover `type = stock` only (see `market` above).

## Symbol directory and classification

`public.symbol_directory` backs symbol search
([quotes-and-symbols.md](quotes-and-symbols.md#symbol-search)), the asset-details classification
and Performance / Returns kind ([chart-widget-bar.md](chart-widget-bar.md#asset-details)) and the
scan's `market` fallback. Two leader-only workers write it.

- `SymbolDirectoryWorker` refreshes it every 6 h (`SCANNER_SYMBOL_DIRECTORY_REFRESH_MS`; listings
  change hourly at most) with ticker, name, exchange, type and TradingView typespecs, currency,
  country, logo URL, market cap and fund NAV total returns for every US `stock`, `fund` and `dr`.
  It is separate from `scanner_fundamentals`, which keeps `type = 'stock'` only and answers scans,
  not keystrokes. Runs log to `symbol_directory_runs`; a failure keeps the previous rows. The prune
  is skipped below `symbolDirectoryMinPruneRows` (5,000), so a truncated provider response cannot
  empty the directory, and deletes rows of another `SYMBOL_DIRECTORY_SOURCE_VERSION`
  (`tradingview-directory-v2`) only after a successful upsert restamped every live listing.
- `SymbolClassificationWorker` refreshes `sector`/`industry` every 48 h
  (`SCANNER_SYMBOL_CLASSIFICATION_REFRESH_MS`), fetching only name, type, sector and industry. It is
  kept apart from the 6 h pass so a slow classification scan never delays a listing correction
  reaching search, and because sector effectively never changes. The write is `update ... from
  unnest(...)` on the primary key, never an upsert, so it cannot resurrect pruned symbols, and a
  blank upstream field keeps the stored value. `upsertSymbolDirectory` names its columns
  explicitly, so the 6 h pass never touches classification; `classification_fetched_at` tracks it
  apart from `fetched_at`. Runs log to `symbol_classification_runs`; failures are swallowed and old
  rows keep serving.
- Migration `041_symbol_directory_fund_details.sql`, written by the 6 h pass:
  `instrument_typespecs text[]` (funds `{etf}`, `{closedend}`, `{unit}`, `{reit}`; stocks `{common}`
  or `{preferred}`; DRs stored as `{}`), needed because `type = 'fund'` alone would count closed-end
  funds and unit trusts as ETFs. Rows are sent comma-joined and split with `string_to_array` (the
  `index_ids` encoding), because `unnest` flattens a `text[][]`; comma-bearing tokens are dropped.
  NULL means not yet written and is returned as `typespecs: null` so the app falls back to Yahoo.
  `nav_total_return jsonb` holds `1M 3M YTD 1Y 3Y 5Y`, SQL NULL when all are blank (never JSON
  `null`). Both are overwritten, not coalesced: a stale return is a wrong number, while null only
  hides the Price/Total switch. Both ride the existing directory response; there is no second,
  fund-only request. ETNs and mutual funds never reach the directory, so their block is Yahoo's.
- `GET /symbols?q=&limit=` applies the relevance tiers in SQL, ordered by market cap; one indexed
  query, so it sits outside the `/scan` in-flight admission counter.
- `GET /symbols/classification?symbols=A,B,C`: bounded batch of primary-key probes, outside `/scan`
  admission. Returns `{ symbol, instrumentType, typespecs, sector, industry,
  classificationFetchedAt, navTotalReturn }` for every listed symbol, classified or not (the pane
  needs the type to choose Performance or Returns); only unlisted symbols are absent.

## Freshness and storage

- Quotes, persisted OHLCV and scanner snapshots have separate freshness; a live quote does not mean
  stored candles or snapshots are current. Data-quality `/health` reports process and schema; its
  coverage and issues endpoints report incomplete audits and pending scanner work.
- Production tables sit on a rotational disk and WAL on an NVMe volume.
  `infra/supabase/scripts/market-data-wal.sql` sets WAL compression and smoother checkpoints outside
  migrations, keeping `fsync` and full-page writes. See
  [deploy-and-infra.md](deploy-and-infra.md#vm-102-storage-topology) and
  `docs/runbooks/postgres-wal-storage.md`.
- While full stock history is being confirmed, streamed canonical candles paint immediately; the
  chart keeps the repair buffer, rejects older opening responses, keeps candle-alert authority
  unconfirmed until repair ends, and an empty pane resets its viewport around the first rows
  ([chart-data-loading.md](chart-data-loading.md)).

## Shared core and tests

- `packages/scanner-core` holds the pure indicator maths, filter catalog, evaluator and geometry
  modules, imported by relative path from app and service like `packages/proscript`. The app's
  `lib/indicators.ts` re-exports scanner-core's maths by name above its chart-facing code;
  `lib/scanner.ts`, `scannerIndexes.ts`, `scannerLevels.ts`, `scannerMacdPivotDivergence.ts`,
  `scannerSlope.ts`, `scannerSupertrend.ts` and `scannerTrendlines.ts` are pure named re-export
  shims. Never `export *`: a `.mts` test importing by static ESM syntax needs statically
  enumerable re-exports.
- CI's `scanner` job runs `postgres:15-alpine` (Supabase's major version) with one database per
  `SCANNER_*_TEST_DATABASE_URL`: nine, where the trend-line and ProScript suites share one,
  `SCANNER_API_POOL_TEST_DATABASE_URL` serves `database-pools.test.mts` and
  `SCANNER_IDENTITY_TEST_DATABASE_URL` serves `base-rows-identity-postgres.test.mts`. Suites build
  `market_candles` or `scanner_refresh_queue` in rolled-back transactions and the runner is
  file-concurrent, so they cannot share freely. A suite without its URL skips itself; CI does not
  set `SCANNER_VOLUME_ZONE_TEST_DATABASE_URL` (todo.md).
