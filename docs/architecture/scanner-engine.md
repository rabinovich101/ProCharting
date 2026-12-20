# Scanner engine (services/scanner)

How the scanner service stores its snapshot, answers scans, refreshes fundamentals and hands over
worker leadership. Per-field filter semantics live in [scanner-fields.md](scanner-fields.md); the
financials worker and `/financials` live in [financials.md](financials.md).

## Service and schema

A Dockerized Node 22 service (`node:http` and `pg` only; `tsc` for Docker,
`node --experimental-strip-types` for dev and tests) on the Supabase Postgres the lake writes to.
No user request waits on a third party. Outbound providers are called only from leader-only
workers:

- TradingView's scanner REST: fundamentals every 60 s, session bars every 60 s, symbol directory
  every 6 h, classification every 48 h, and the financials worker on demand (`tradingview.ts`).
- TradingView's quote websocket (`wss://data.tradingview.com/socket.io/websocket`,
  `tradingview-quote.ts`): the financials worker only, one paced socket per pass.
- SEC EDGAR (`sec-edgar.ts`) and Yahoo's v8 chart dividend events (`yahoo-dividends.ts`, the payout
  fallback): the financials worker only.

An API pod builds none of the financials clients.

- Migrations (`infra/supabase/migrations/`, RLS on, `service_role` only): `019` `scanner_metrics`
  (one row per `(venue, symbol, interval)` at the latest settled candle); `020`/`039`
  `scanner_fundamentals` and its runs; `021` `scanner_refresh_queue` (triggers on `market_candles`);
  registries `scanner_trendline_settings` (031/032), `scanner_proscript_signals` (035),
  `scanner_volume_zone_settings` (036); `044` the `financials_*` tables; `045` the quote and Yahoo
  sources (`financials_source_status`, `financials_source_failures`, three run counters); `047`
  `scanner_session_bars` ([Session bars](#session-bars)); `054` a refresh trigger on
  `market_ingestion_state` ([Refresh queue](#refresh-queue-and-snapshot-worker)); `058` drops
  `scanner_refresh_queue_claimable_idx` and the `symbol_directory` sector, industry and name-prefix
  indexes, because no statement can use them (the claim orders by `enqueued_at`, the search is unanchored).
- `scanner_metrics` indexes after `062`: the primary key `(venue, symbol, interval)`,
  `scanner_metrics_traded_idx` `(venue, interval, quote_volume desc, symbol)`,
  `scanner_metrics_coverage_idx` `(venue, interval, algo_version, as_of)` and
  `scanner_metrics_watermark_idx` `(venue, interval, updated_at desc)`. `062` drops 019's
  `change_idx`, `close_idx`, `relative_volume_idx` and `rsi_idx`: scans filter and sort in process,
  and no query has those columns in a predicate or an ordering (`idx_scan = 0` on 2026-12-09). The
  generated columns stay. Snapshot updates are still never HOT: every update sets `updated_at`,
  a key of the watermark index, and the table has the default fillfactor. The drop saves four of
  eight index insertions per update and about 41 MB. A replay of 019 recreates the four and `062`
  drops them again.
- Endpoints (`server.ts`): dependency-free `/live`, `/health` (schema and leadership),
  `/coverage?venue=`, `POST /scan`, `/symbols`, `/symbols/classification`, `/financials?symbol=`.
  The browser service keeps cancelled or malformed responses out of React row updates; malformed
  ones show a retryable error.

## Database pools and worker leadership

- `database-pools.ts`: `DB_POOL_MAX` (default 7) is the whole per-process budget. `/health` always
  gets one connection of its own. With workers on, HTTP requests get two and workers plus
  leadership the rest (four at the default). API-only replicas give requests everything but the
  health connection. A worker replica needs at least 4, an API-only one at least 2. Kubernetes still
  sets 6, so there the worker replica runs two background queries at a time instead of three.
- `/health` reads only on its own connection. On 2026-10-06 it shared the two request connections,
  and after the daily reboot every docker healthcheck failed for 32 minutes while two long reads
  held both.
- Background queries enter a FIFO before reaching pg-pool. Its capacity is the background pool
  maximum minus the one connection reserved for leadership. Waiting for a query permit does not
  start pg-pool's ten-second acquisition timer; dispatched queries retain that connection timeout.
  Snapshot, fundamentals, directory, classification and financials queries share this admission
  path. HTTP keeps its separate pool and the advisory-lock client keeps its reserved connection.
- Slow history reads previously occupied the three available background slots while four snapshot
  units each submitted several queries. Pending queries hit the acquisition timeout, even though
  the database was connected. The FIFO bounds dispatch instead of increasing connection counts
  or extending timeouts. Snapshot read groups settle every started query before releasing a failed
  unit, so a retry cannot overlap abandoned sibling reads from that unit.
- Workers are single-writer under an advisory lock (`leader-lock.ts`); the heartbeat runs every 5 s
  with a 3 s timeout, and a miss reads as lost leadership.
- `/health` answers 503 `leadership: waiting` until this process owns the workers, not until
  maintenance is done. `worker-activation.ts` awaits the stale-series sweep inside the activation
  callback: the sweep runs on the lock session and the heartbeat starts only once the callback
  settles, so a detached sweep would queue ahead of the heartbeat and read as lost leadership.
- The lock session sets `client_connection_check_interval` (PostgreSQL 14+) and TCP keepalives, so a
  killed leader's backend exits about 2 s after its socket dies, even mid-statement, and a killed
  waiter leaves the queue; a refused setting logs a warning and keeps leadership
  (`tests/database-pools.test.mts`, which needs `SCANNER_API_POOL_TEST_DATABASE_URL`).
- Every pool (`health`, `api`, `background`) has an `'error'` listener (`db.ts` `createDb`) that
  logs `[scanner] idle database client failed: <SQLSTATE> <message>`. pg-pool has already discarded
  the client, and the next query opens a new one. Without the listener Node throws the re-emitted error
  and the process exits, as at 05:00:04 UTC on 2026-10-06 (57P01). The lock client's listener is
  `on`, not `once`: when Postgres terminates the idle lock session, pg emits the FATAL message and
  then "Connection terminated unexpectedly", and pg-pool removes its own listener at checkout. The
  same test file terminates every scanner session in a real Postgres. Each `/coverage` read holds
  its client for a whole transaction, so it attaches `logHeldClientErrors` (`db.ts`) from
  `connect()` to `release()` and logs `[scanner] held database client failed: ...`; the same file
  terminates a session mid-read.
- `services/scanner/docker-compose.yml`: `start_period: 90s` must cover startup, because
  `docker compose up --wait` treats the first `unhealthy` as terminal (deploy and rollback fail
  alike). No `stop_grace_period`: Docker SIGKILLs after 10 s, before the 20 s shutdown budget.
- Kubernetes (`scripts/deploy-kubernetes.sh`) rolls out `deployment/scanner` before
  `scanner-worker`, so old API pods never meet rows stamped with a version they reject.

Known gaps (todo.md, "Scanner: performance and production checks"):

- After a cold start, the scan's own shared reads (the watermark read and the cold base-row read)
  can still hold both request connections. Scans join those reads. `/coverage` and `/symbols` then
  wait out the 10 s acquisition timeout. `/health` no longer does, and `/coverage` reads are bounded
  (see "Admission and abandoned scans"). The statements that held both connections from 05:06 to
  05:38 UTC on 2026-10-06 are not named. The 2026-12-16 reboot named the slowest one: the
  cold full metrics read, 875 s. The 2026-12-19 reboot named the rest of the first scan's chain:
  the identity read (52 s), the fundamentals read (177 s) and the session-bar overlay read (424 s).
  See [Base-row cache](#base-row-cache-scants) for the warm-up in front of the first three and
  [Session bars](#session-bars) for the 3 s bound on the last.

The activation sweep (`enqueueStaleSeries`, on the lock session) lists the lake's series from
`market_series_revisions`, one row per series written by the candle triggers (migration 037), and
queues each one without a snapshot row at the current algo version. On production it read 75,547
series in 58 ms (2026-11-16). Until then it grouped `market_candles`: a sequential scan of the
14 GB heap on every leader start, 25-60 minutes and over an hour behind the cold cache after the
06:00 UTC reboot. It held the disk the scans read from, and on 2026-11-15 a migration's
`ACCESS EXCLUSIVE` waited behind it (todo.md, "Migrations: a deploy runs only new or edited
files"). A series whose candles were all
deleted keeps its revisions row, so the sweep queues it, and the worker removes any leftover
snapshot row and completes the entry. `stop()` still cannot interrupt the sweep, which no longer
matters at that length. The dead-client check protects a handover only when the outgoing leader's
image runs it; until the todo.md item confirms that, check before a scanner deploy that the
leader's lock session is idle:

```sql
select a.state, left(a.query, 60) from pg_locks l join pg_stat_activity a using (pid)
 where l.locktype = 'advisory' and l.classid = 1347568456 and l.objid = 1396919890 and l.granted;
```

## The snapshot (`scanner_metrics`)

- `values` jsonb is keyed by canonical column names without a timeframe suffix. With several
  parameter sets, one owns the bare key (not always the filter's default, e.g. Stochastic) and the
  rest flatten into it (`Stoch.K_5_3_3`); these are TradingView's column names, so a value means
  what a TradingView scan means. Anchored VWAPs use `@` (`VWAP@Y`), and `VWAPOK` separates a row not
  yet rebuilt from history too short for the anchor. `scannerIndicatorColumn()` gives writer and
  matchers most keys; base keys, `MACD.signal`/`MACD.hist`, `VWAPOK` and `FROMLISTING` are literals
  or shared constants. `previous_values` lags a bar.
- `FROMLISTING` (`SCANNER_FROM_LISTING_KEY`), written on `1d` rows and listed in
  `BASE_TECHNICAL_COLUMNS`, so every base row carries it: 1 when the stored daily history reaches
  listing inception ([Eligibility](#price-extremes-and-performance-columns)), 0 when the lake has
  not proven it yet, -1 when it never can because the listing predates the lake's first storable
  candle (a negative `first_trade_time`, before 1970). A weekly or monthly bar with volume that
  traded before the first daily bar keeps it at 0 (`periodBarsPredateDaily`). Scans read it for
  All-time chips, never for VWAP.
- `isCompleteVwapHistory` is `isWholeStoredVwapHistory(…) && dailyReachesListing`. The first is
  structural: `1d` always; `1w`/`1M` when the read is everything stored (shorter than its limit) and
  its first bar's week or month holds the first daily bar; intraday never. Without both, a VWAP
  period opening at or before the tail's first bar has no value
  ([indicators.md](indicators.md#scanner-vwap-filter)). While the lake can still close that gap, the
  snapshot marks each such bar: `VWAPWAIT` plus the anchor's suffix (`scannerVwapWaitKey`:
  `VWAPWAIT@Y`, `VWAPWAIT@10Y`, `VWAPWAIT@E`; Session's is the bare `VWAPWAIT`), in `values` for the
  latest bar and in `previous_values` for the bar before it (read as `VWAPWAIT@Y[1]`). It marks only
  where it is told the gap can close (`markHistoryWaits`: `isWholeStoredVwapHistory` holds, the
  daily history is not proven to reach inception, and the walk has not verified that Yahoo's daily
  endpoint holds nothing before the first stored bar, which only a pre-1970 listing or one whose
  weekly or monthly bars trade earlier can combine with it), so never on intraday rows (provider
  retention) or on a weekly or monthly read cut by its limit. Earnings waits only on the latest bar,
  when its release is on or before the first bar: the bar before a report belongs to an earlier
  release.
- The scan (`awaitsListingHistory`) counts a computed row (`VWAPOK` 1) as incomplete when the value
  the chip reads is missing and its `VWAPWAIT` mark is set, and, for a cross operator, also when the
  previous bar's value is missing and its previous-bar mark is set: "Anchored VWAP values need
  daily history the lake does not hold yet for N of M candidates. Results are incomplete." Strict
  scans refuse. Any other computed row without a value keeps the "VWAP … has no value for N of M
  candidates: … The condition cannot match them." disclosure: zero-volume periods, read limits,
  retention, no earnings date. Both rules apply on every timeframe.
- Settings are the chart's shipped defaults (`INDICATOR_DEFINITIONS`), so a hit is the event the
  chart draws; changing one is a `SCANNER_ALGO_VERSION` bump. MACD is stored at 12/26/9 only.
- Indexed scalars are GENERATED from `values`, so they cannot drift. `atrPercent` has no stored
  key; Ichimoku `Lead1`/`Lead2` report the cloud at the current bar.
- Extremes ride `BASE_TECHNICAL_COLUMNS`, not named `ScannerRow` props: the exhaustiveness
  assertion in `query.ts` would force a named numeric prop into `SCANNER_SORT_KEYS`.
- Persistence skips identical rows, so an identical recompute does not move `updated_at`, the
  base-row cache watermark.

**Snapshot or per scan.** A filter that exposes a parameter belongs in `refine.ts`; one that does
not is precomputed (Supertrend and MACD pivot divergence too: per scan, the candidate cap would
bias the sample). Trend lines (a universe pass exceeds any request budget; a lookback above
`SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS`, 15,100, runs per scan, capped) and S/R Vol zones (weekly and
monthly tiers need more daily history than a request reads) are precomputed per settings set
([auto-trend-lines.md](auto-trend-lines.md), [support-resistance.md](support-resistance.md)).

## Algo versions and rebuilds

`packages/scanner-core/src/version.ts` owns `SCANNER_ALGO_VERSION` (`scanner-v14`) and
`scannerCompatibleAlgoVersions`; reads accept only compatible versions.

- Bump on any change that can move a value **and on a purely additive key**: `enqueueStaleSeries`
  enqueues only series without a row at the exact writer version, so an unbumped key reaches a
  symbol only when its candles change (never, on a closed market) and its filter silently matches
  nobody. List the old version as compatible so old rows answer while the worker enriches.
- Exception: a daily key no snapshot filter reads may ship without a bump, because every daily row
  with a new session gains it at that candle write (the nightly sweep or the candle audit; the
  session-bar pacing sooner). `previous_week_close` / `previous_month_close` (Chg % 1W / 1M,
  2026-12-10): a row without them has no Chg % 1W / 1M until then, at most one session; that gap
  was accepted for one definition and no cache gap (no `1w` / `1M` fallback). Deploy note: a
  deploy after Friday's nightly run leaves the two columns empty until Monday's session.
  `average_volume_10d_calc` in `previous_values` (Rel vol, 2026-12-10): a row without it keeps
  its stored relative volume.
- `rows.ts` gates by writing version: extremes need `SCANNER_ACCURATE_EXTREME_VERSIONS`, `Candle.*`
  needs `SCANNER_ACCURATE_CANDLESTICK_VERSIONS`. A bump that leaves those families alone must add
  its version to both lists, or New high/New low or every pattern filter goes dark for the rebuild.
  `BaseRowsResult.upgrading` counts only rows whose extremes are withheld, so a bump that keeps the
  previous version in the extremes list does not raise it. While it is above zero, a scan with a
  preset extreme chip (52W/1M/3M/6M/All) warns "Price high/low data is still being calculated for
  N symbols. Results are incomplete until the refresh finishes." and a strict scan refuses.
- `tests/snapshot-keys.test.mts` pins the written key set to a literal list carrying the version and
  asserts every `BASE_TECHNICAL_COLUMNS` entry is written. It excludes trend-line
  level/cross/touch/candidate keys, which `npm run test:indicators` gates.
- Startup queues stock/index series lacking an exact-version row, quiet markets included. The
  worker replaces rows in place; old versions are never bulk-deleted.
- Scans over withheld or missing rows report incomplete enrichment; strict scans (export, MCP)
  reject them. Completeness metadata is read in the same SQL snapshot as the base rows and cached
  with them, so a finishing refresh cannot mark an older cached result complete.

## Price extremes and performance columns

- `High.*`/`Low.*` (`52W` = 364 days; `1M`/`3M`/`6M` calendar months; `All` = the whole stored
  daily history, written only when it reaches listing inception) come from the daily base row; a
  series shorter than the window has no key and is ineligible for that window or incomplete
  (below). `All` is computed from the daily tail, which is read whole (`selectCandleTails` with a
  null limit), so no second read is made. A v13 row keeps serving its All-time
  levels, possibly from a history short of the listing, until the rebuild recomputes it: withholding
  them would refuse strict All scans for the whole rebuild.
- `Perf.*` follow TradingView, with dates from exchange-local days (`resolveExchangeDays`), not
  millisecond arithmetic, because daily bars are stamped 13:30Z or 14:30Z by season. A young listing
  gets no key where TradingView uses since-inception (the root `tradingview-stock-screener-gap.md`).
  Pre-v13 rows serve the old definition, ungated: a value a few points off beats a blank column.
- **New high** / **New low** (`scanner-extreme-editor.tsx`; custom periods up to 10 years):
  `newHigh`/`newLow` compare the daily high/low; percentage offsets compare the last price. Offsets
  keep signed comparisons, so "at most 5% above" also matches prices below the level; legacy ratio
  fields stay for saved queries, and `scanner-extreme-editor.ts` translates them without changing
  matches. Chip identity includes period, operator and normalized bounds, so converting a saved
  ratio to an offset cannot remove a complementary condition on the same period and field. Above
  high and Below low are disabled because the window includes the current candle.
- **Price range** (`priceRangePercent`, `scanner-price-range-editor.tsx`) reads both levels of
  one window: (high − low) / low × 100, no price involved. It is an extreme field
  (`isScannerExtremeField`), so custom windows are loaded and counted the same way; every presence
  check goes through `hasScannerExtremeLevels`, which needs both sides for a range, and a corrupt
  pair (high below low) reads as missing. It adds no snapshot key and no SQL, so no algo bump.
- Custom periods (`services/scanner/src/price-extremes.ts`) run after ordinary conditions with no
  candidate cap; query concurrency is bounded on the API pool (two connections on a worker replica).
  Results never mutate the shared cached base rows.
- **Eligibility.** A candidate without a window's levels is one of two cases, and
  `selectDailyExtremeWindows` tells them apart with the lake's listing-inception marker
  ([market-data-lake.md](market-data-lake.md#listing-inception-marker)):
  - *Listed inside the window* (`listedInsideWindow`): no stored daily candle at or before the
    window's opening instant; the series is current (its newest stored candle is the row's `as_of`,
    or the session bar folds over it); and its stored daily history reaches inception
    (`reachesListingInception`, `listing-inception.ts`): the first stored candle equals
    `history_start_time`, or lies within one day of `first_trade_time` on either side (inclusive,
    86,400,000 ms), and no weekly or monthly bar with volume traded before it
    (`periodBarsPredateDaily`; the lake doc's reader contract has the comparison). Such a series is
    a listing younger than the window and can never read it, so it leaves `coverage.candidates` (the
    sparse-series model of `refine.ts`) and is disclosed once per window, never refused: "N of M
    candidates listed after the 30D window opened, so these conditions cannot match them." Chips are
    ANDed, so one such window rules the row out.
  - *Incomplete*: every other candidate without the levels. Stale (the window does not end at the
    row's `as_of`), no stored candles at all, or not computed yet; or no candle at the opening and
    no proof of inception: a long-listed series the lake never deepened, no marker, a
    `history_start_time` that is no longer the first stored candle, a listing whose weekly or
    monthly bars traded before its daily history starts (HYPAF: one print on 2026-08-17, daily bars
    from 2026-09-22), or a listing before 1970 (a negative `first_trade_time`), which never reaches
    inception even when a history start is verified. It keeps the "Price high/low data (…) is
    unavailable … Results are incomplete." warning, and strict scans (export, MCP) refuse it with
    that sentence only.
  - For `All`, the snapshot writes `High.All`/`Low.All` only for a daily series whose stored history
    reaches inception. `All` has no opening instant, so the scan never asks the lake about it: a
    row without the levels is incomplete for an All-time chip, with the same warning, and a strict
    scan refuses. The exception is a row with `FROMLISTING` -1 (its marker records a first trade
    before 1970): it can never gain the levels, so it leaves `coverage.candidates` and is disclosed
    once, never refused: "N of M candidates listed before 1970, earlier than the lake stores, so
    these conditions cannot match them." A strict "New high All" therefore does not refuse because
    of a pre-1970 listing such as IBM, KO or ^GSPC once its marker is written; without a marker its
    `FROMLISTING` is 0 and it stays incomplete. Whether pre-1970 listings should instead get levels
    from the lake's history since 1970 is an open question with the owner.
  - *A window the listing did not trade in*: a series reaches the window but holds no stored candle
    inside it, and its row was built on a session bar (a sparse listing whose last trade was before
    the opening). When the bar sits at `as_of` and folds over the newest stored candle before the
    opening (`reached`, the history probe's own reading), the bar is the window's only session: its
    high and low are the levels and the window is complete, as the snapshot's preset windows read it
    through `foldSessionBar`. A history-only request, an expired bar and a bar whose previous
    session the lake lacks stay incomplete. On 2026-11-15 this was nine OTC series (AHCTS, AHSRS,
    AOTTS, DPFD, IEMIF, ISPFF, ISXAF, NXRA, SSGUF), and each made every universe-wide strict 30D
    export refuse until 2026-11-16.
  - Known limits: the after-side tolerance (a first stored candle up to a day after Yahoo's claim
    counts) has no measured case behind it. The S/R levels' `history_complete` rule
    (`selectSupportResistanceCandleTails`) does not read the marker: it treats stored daily history
    as complete.
  - Marker coverage on 2026-11-15 (production, read-only): 1,640 of 24,637 stock `1d` series had a
    marker (1,620 `first_trade_time`, 5 pre-1970, 20 `history_start_time`), and 0 of 12 index
    series. Of 3,135 daily rows without a 52W reading, 217 were marked and 152 of those reach
    inception. Of the 65 marked rows that do not, about 45 are long-listed symbols stored only from
    Nov 2026 (VRTC listed 1995, LOGQ 1999, MSHE 2000) and about 15 are young listings whose Yahoo
    first-trade date is days to weeks after the first bar Yahoo serves.
- The history probe is its own lateral (`offset 0`, so it runs once per window). It returns the
  newest candle at or before the opening (`reached`) and whether there is one (`predates`). The
  range read runs only when the series reaches the window; the newest-candle probe and the marker
  lookup only when it does not, and the first-candle probe only where the marker could prove a
  listing after the window's opening: `first_trade_time` null or at least 0, and `first_trade_time`
  later than one day before the opening or `history_start_time` after it. Where that probe ran, two
  more read the first weekly and monthly bars with volume before the first candle (`traded_week`,
  `traded_month`: `min()` under a limit, gated on the first candle like the first-candle probe). A
  long-listed series, such as one listed in 1995, is classified incomplete without reading its first
  candle. Preset windows keep their snapshot levels: for a row without them the lake is asked with
  `historyOnly`, which never runs the range read, so an extremes rollout (every row withheld) costs
  index probes, not range reads. The window reads add no snapshot key and need no algo bump.
- Custom-window levels reach the rows only at that step, after the coverage passes in `scan.ts`
  (SNR, trend lines, ProScript, S/R Vol zones, VWAP, candlesticks). Those passes therefore defer
  extreme chips (`matchesKnownExtremes`): a row narrows on one only once it carries the window's
  levels. Judged there like other chips, a 30-day chip matched no row, emptied every pass, and left
  a pending sweep unclaimed and unreported. A row listed after the window opened never carries
  those levels, so those passes still count it.
- **Cold reads.** Measured on production on 2026-11-14 (PostgreSQL 15, `market_candles` 14 GB of
  heap behind 128 MB of `shared_buffers`), 500-stock 30D batches. The history probe used to be a
  forward `exists`, which reads each series' first daily candle, whose index and heap pages nothing
  else reads: about 7 ms of cold reads per symbol, 3.5 s of a 3.8 s batch. The 22-row window took
  0.13–0.26 s and the session-bar join 6 ms. The probe now asks for the newest candle at or before
  the opening (`max(time)`, a backward index scan under a `Limit`), beside the window's
  own pages. A cold small-cap batch fell from 4.05 s to 0.30 s. The whole universe (24,449 stocks,
  30D) summed 12.6 s over 49 batches, with the OS cache mostly warm. `price-extremes-postgres`
  pins the plan shape. A long window stays costly cold because the window itself is read: 730D
  took 4–8 s per 100 stocks. A window with no stored candle at its opening adds one primary-key
  lookup of `market_ingestion_state` (a lateral with a limit, so the planner cannot turn it into a
  scan of every daily state row) and, where the marker could prove a listing after the opening,
  one forward index read of the series' first stored candle. Unlike the old `exists` probe, that
  read never runs for a series with a candle at the opening, and the candle it finds lies after
  the opening, near pages the scan reads anyway. Local plan tests in `price-extremes-postgres` pin
  both shapes; neither is measured on production yet.
- **Pending answer.** The extremes read therefore answers HTTP 202 (`ScannerPendingError`: "Price
  high/low data (30D) is being calculated for N candidates. Retrying shortly.") once the scan's
  pending budget passes, and runs on into the cache.
  - The budget is `refinePendingAfterMs` (8 s). Refinement's custom SNR wait gets only what the
    window read left of it, so those two waits stay inside the app's 20 s `SCANNER_TIMEOUT_MS`.
    Refinement's other reads (slopes, levels, trend lines) have no pending bound.
  - Queries per pool: at most four, and always one fewer than the pool's connections. Every scan on
    the pool shares that limit. The VM's API pool has two connections, so it runs one window query
    at a time. Extra batches wait in-process, where nothing times out. Inside pg-pool they would
    fail at its 10 s connection timeout after the 202 had gone out, and the polls' own reads would
    queue behind them.
  - A freed slot goes to the waiting batch whose read has the fewest windows left. The handoff
    waits one turn of the event loop, so the read that freed the slot has queued its next round
    and is compared too. Otherwise every other read would get one batch per long batch. A short
    read, such as a preset chip's lake check, now runs ahead of a long read's remaining rounds.
  - A batch is chosen when it gets its slot. It leaves out windows another read landed after this
    read started, reuses those readings, and sends no query when nothing is left.
  - The cache is per window, keyed (venue, symbol, period, `as_of`, `historyOnly`), with a 30 s TTL
    and 100,000 windows. A read registers each round of batches before it starts, lands each round
    into the cache as it completes, and wakes the scans waiting on that round. The key leaves out
    the inception marker, so a marker change reaches a cached window only after its TTL, or after
    up to five minutes while a pending scan holds the window for its polls.
  - A request takes whatever has landed at once. For windows another read has not landed, it waits
    on that read's rounds, not on each window, but only when it needs at least half of what the
    read has left: the read's own polls, or a scan as wide. What a read has left counts only the
    windows still pending on it, not those a later read took over. A narrower scan waits only for
    the round in flight and reads the rest itself, one batch behind that round. It never waits for
    the read's later rounds, and it fails with the read only when that round in flight fails.
  - A read stops before its next round once no scan waits on a later round and no scan holds a
    window it has still to land. A window a later read took over counts for that read only, so a
    narrower scan's hold never carries the long read on. A caller that asks again within the
    five-minute hold, such as an MCP agent, finds the read landed or still running. An orphaned
    long read, whose browser gave up, stops within five minutes of its last pending answer instead
    of holding the one query slot for the rest of its run. Its unread windows stop being pending,
    so the next scan that needs them reads them itself.
  - Until 2026-11-16 a read stopped 30 s after the latest pending answer. A caller asking again
    later than that got one or two batches read per call, and on a long read the first batches aged
    past the hold before the last landed, so it was never served.
  - A failed read fails the round in flight and every later one, and nothing else. Its finished
    rounds stay cached. A failure that no scan is waiting on is logged ("custom price-window read
    failed with no scan waiting on it").
  - A scan whose client left lets go of its reads at once. Settling its lookup also stops its
    pending timer, so it neither answers nor holds its windows for a poll that never comes.
  - A scan that answers pending lets go of the reads (so nothing of it stays reachable from them)
    and holds its windows for its polls. A hold runs five minutes from the scan's latest pending
    answer, and never serves a reading more than five minutes after its own read: the browser's
    polling deadline. Neither the polls nor a narrower scan re-read windows whose TTL ran out while
    another part was still read, for example during a long read on the one query slot, or during
    a second chip's read.
  - Design limit: a read that needs more than five minutes of the slot cannot be served. A cold
    730D read over the whole universe is the example: 4–8 s per 100 stocks, so 16–33 min. Its early
    rounds age past the hold before the last lands, and each retry re-reads them beside the
    original read. todo.md, Open items.
  - A request with more windows than the cache holds (more than four custom periods over the whole
    universe) waits for its read instead. If that takes over 20 s it still ends in the app's 503.
    Another scan's windows can also evict a scan's windows before its poll; that poll re-reads them.
  - The browser already polls 202 (`fetchScannerPage`, 5-minute deadline). An export with any price
    high/low chip prewarms through those GET polls, as a custom SNR export does: a preset's lake
    check can answer 202 too. The export route then waits out a remaining 202 itself, polling every
    2 s for up to 60 s inside the one quota slot it was admitted on, and passes on a 202 only after
    that. It reads the access token after the prewarm, which can last minutes.
  - MCP `scan_market` returns the pending sentence as an error, so the agent calls again.

## Scan path: one filter evaluator

- Filtering, sorting and pagination are `applyScannerQuery` from `packages/scanner-core`, the same
  function the app uses. No SQL filter compiler: a second evaluator would have to agree with the
  first forever. SQL only selects the venue's rows, joins fundamentals and projects named keys.
- Panel and validator both read `scannerFilterOperatorsFor`/`scannerFilterTargetsFor`, so a query
  cannot express what the editor does not offer.
- `rows.ts`: `market` falls back to `symbol_directory.exchange` (stocks venue only); a symbol in
  neither table gets `market: ''`, which no text operator matches.
- `rows.ts`: `listingType` comes from the directory row too (`resolveScannerListingType`), in both
  the joined statement and the by-source reader (`loadScannerDirectoryRows`), so it moves with the
  directory stamp. See [Home listings](#home-listings).

## Base-row cache (`scan.ts`)

Concurrent scans share one in-flight watermark read per venue before deciding whether to reload
rows. The promise is removed after success or failure; the next scan checks a new identity.
A cancelled caller stops waiting immediately while the shared read continues for remaining callers.
This bounds a same-venue burst to one identity query instead of filling the API pool with duplicate
work.

The UI re-runs the query per 100-row page, so base rows are cached per venue by watermark.

- Identity (`readWatermark`) has three parts: membership (the `scanner_metrics` row count and the
  missing-snapshot count, not the queue's `max(enqueued_at)`, which every candle write moves), the
  metrics stamp `max(updated_at)`, and the joined stamp. The fundamentals stamp moves only when
  content changes ([Fundamentals](#fundamentals)).
- Joined stamp: two revision numbers in `public.scanner_source_revisions` (migration 061), read by
  primary key and stamped `r<fundamentals>|r<directory>`. Statement-level triggers on
  `scanner_fundamentals` and `symbol_directory` bump them in the writer's transaction: any insert or
  delete, and any update that moves a row's `fetched_at`. So the omission mark and the
  classification pass move nothing, as before; TRUNCATE fires no trigger and no writer uses it.
  Before 061 the stamp was `max(fetched_at)` and `count(*)` of both tables, two sequential scans of
  unindexed columns on every scan (about 52,000 block reads per call on 2026-12-08); an index on
  `fetched_at` would make every fundamentals update non-HOT (039). `SCANNER_SOURCE_REVISIONS_ENABLED=0`
  reads the tables again with the old statement text. Every
  `SCANNER_SOURCE_REVISION_SHADOW_EVERY`th read (50) runs both in one statement and logs
  `[scanner] source revision missed a change` when the table stamps moved since the previous shadow
  read and both revisions did not. `tests/source-revisions-postgres.test.mts` runs each writer
  against the real migration.
- Chg % 1W / 1M read only the daily row's own `previous_week_close` / `previous_month_close`, so
  they move with its `updated_at` and the identity covers them.
- A membership change invalidates at once, and a `strict` scan never gets held rows. A moved metrics
  or joined stamp may be answered from held rows for `BASE_ROWS_MAX_STALE_MS` (60 s) while one
  shared re-read runs, since in a rebuild, or after a fundamentals refresh, a full read in front of
  a scan can exceed the app's 20 s timeout. The 60 s counts from the entry's `confirmedAt` (the
  last watermark read that matched it), not from its load, so it does not expire between refreshes
  on a busy scanner; the first scan after an idle minute waits.
- `patchBaseRows` merges only rows at or after the held watermark (inclusive: a worker batch shares
  one transaction timestamp) and falls back to a full read when a joined stamp moved, the delta is
  empty, or the merged count disagrees. It is sound only because snapshot upserts commit in stamp
  order ([Refresh queue and snapshot worker](#refresh-queue-and-snapshot-worker)).
  `tests/base-rows-identity-postgres.test.mts` checks which part of the identity each write moves,
  with the revisions on and off, and that the identity statement's plan scans neither joined table.
  Its saving was measured only on synthetic `values` (a 60-row index scan against a full sequential
  scan); a full read's real cost is parsing ~13k `values` documents in Node. todo.md: measure it on
  production-shaped rows, check the 60 s window at production size, stop rebuild brownouts.
- By source (`SCANNER_BASE_ROWS_BY_SOURCE`, on unless `0`). The joined stamp moved on most
  fundamentals refreshes during a session, and `patchBaseRows` refuses that case, so nearly every
  scan after a refresh re-read all ~25,000 snapshot documents (1,180 full reads in 3.4 days on
  2026-12-08). The by-source path reads the three tables with separate statements
  (`loadScannerMetricsRows`, `loadScannerFundamentalsRows`, `loadScannerDirectoryRows` in
  `rows.ts`) and joins them in process with `composeScannerRow`, which returns the joined row key
  for key and in key order, `market` included (`coalesce(nullif(market, ''), exchange)`, the
  exchange for stocks only). The entry keeps the snapshot part (`metricsRows`) beside the composed
  rows. `SnapshotWatermark` splits the joined stamp into `fundamentalsStamp` and `directoryStamp`
  (the two revisions, or each table's `max(fetched_at)|count(*)` with the revisions off); the joined
  stamp is still their concatenation, so the identity string did not change.

  | Moved | Re-read | Composed again |
  | --- | --- | --- |
  | metrics stamp or membership | the delta (`updated_at >=` the held stamp), or the whole snapshot when `patchBaseRows` would refuse for any reason other than the joined stamp | the delta's rows; every row if a joined stamp also moved |
  | fundamentals stamp | the fundamentals table (13k rows) | every row |
  | directory stamp | the directory (stocks only) | every row |

  The fundamentals and directory are held once for both venues under the stamp read before their
  rows, with one read of each in flight; a read for another stamp waits for the one running. A
  failed read stores nothing, rejects that refresh and leaves the held entry; the next scan retries.
  The held entry is never changed in place: a patch works on copies and the new entry replaces it
  in one assignment, as before. Parts can come from reads taken moments apart; each is at least as
  new as its stamp. `loadScannerBaseRows` stays unchanged as the `0` path and as the shadow oracle:
  every `SCANNER_BASE_ROWS_SHADOW_EVERY`th refresh that re-read fundamentals (100) runs it after the
  refresh has returned, one at a time, never awaited by a scan, and logs
  `[scanner] base-row source shadow: <n> of <m> rows differ` (with up to three symbols when `n > 0`).
  A write between the two reads explains a small `n`. `tests/rows.test.mts` and the PostgreSQL case
  in `tests/base-rows-identity-postgres.test.mts` compare composed rows with the joined statement's;
  `tests/scan.test.mts` runs every cache case with the flag on and off.
- Cold-start warm-up (`prewarmBaseRowRelations` in `rows.ts`, migration 064). With no entry held,
  the first scan after a start reads cold pages one block at a time. On the saturated data disk
  after the 06:00 UTC reboot each block is a seek:
  - 2026-12-16: the full metrics read fetched every daily row's `values` from the `scanner_metrics`
    TOAST table, 875 s for 29,816 blocks. The monitor saw the scanner down from about 06:05 to 06:25.
  - 2026-12-19, with only `scanner_metrics` warmed: the identity read before the warm-up took 52 s
    (`scanner_metrics_coverage_idx` and the heap), the warm-up 70 s (708 MB), and the fundamentals
    read after it 177 s for 46,187 blocks of its 394 MB heap.
  - So the first scan with no entry held waits for the warm-up before its identity read. The
    warm-up reads `scanner_metrics`, `scanner_fundamentals` and `symbol_directory` whole: each
    heap, its TOAST table, the TOAST index and its indexes, in file order, with
    `extensions.pg_prewarm`. On 2026-12-19 that was about 1.2 GB.
  - First a `prefetch` pass asks the kernel for every block at once. Then a `buffer` pass loads the
    blocks into shared buffers (4 GB on the VM).
  - Each pass is one multi-statement query whose `set local statement_timeout` (300 s) ends with
    the pass's implicit transaction.
  - It runs once per process, shared by both venues, and never before `/health` or leadership.
  - It logs `[scanner] base-row prewarm: <blocks> blocks in <ms> ms`. A failure (no extension, no
    privilege, a missing table, the timeout) logs `... prewarm failed after <ms> ms; reading cold:
    <error>`, and the reads go ahead as before. A refused `prefetch` (a build without
    `posix_fadvise`) is skipped silently.
  - `postgres` may create `pg_prewarm` on Supabase (`supautils.privileged_extensions`). As the
    owner of the three tables and their indexes it passes the extension's `SELECT` check on every
    relation, without superuser.
  - Tests: `tests/metrics-prewarm-postgres.test.mts` runs it on the three tables as a
    non-superuser owner against PostgreSQL 15, and `tests/scan.test.mts` checks that it comes
    before the identity read, its once-per-process rule and the cold reads after a failure.
  - The session-bar overlay read is left out on purpose: it probes `market_candles` (its 7.1 GB
    primary key), which no warm-up can hold, and a scan no longer waits for it
    ([Session bars](#session-bars), "Overlay at read time").

## Inactive listings

The snapshot keeps a row for every series the lake holds, including series that stopped: a
delisting, a ticker change, an OTC name that no longer trades. Every window opens from the row's own
last bar, so until 2026-11-17 such a row answered every scan from its final weeks. Take-privates
pinned to their deal price read as tight Price range consolidations (ALXN, CERN, ABMD, FLIR, CTXS,
PXD, EA, WBS and APGE on the default 1M page).

- `runScan` answers from `withoutInactiveListings(base.rows, scanTime)`: the cached rows without
  those whose `as_of` is more than `SCANNER_INACTIVE_AFTER_MS` (14 days) before the snapshot's
  session, unless `SCANNER_STALLED_SESSION_MIN_ROWS` (100) rows share that `as_of`. Every later step
  sees only that view: coverage passes, sweep claims, custom-window reads, the strict check,
  refinement and `applyScannerQuery`. `coverage.universe` and the rebuilding notice count it;
  `coverage.asOf` is still the newest row.
- The session is the `as_of` most rows share, the later one on a tie (the rule `/coverage` reports),
  clamped to the scan's clock. It is not the newest row: charted series, foreign listings and
  calendar-day keys (BTC-USD, futures) run ahead of the bulk, and after a missed nightly run only
  charted rows advance. When the whole lake stalls, the session stalls with it.
- Listings stop a few to a session: on 2026-11-17 no `as_of` more than 8 days old held more than 40
  rows. A stalled refresh leaves thousands on one session, and its catch-up moves them a symbol at a
  time, so the moved rows can outnumber the rest before the run ends. The 100-row rule keeps the
  rows it has not reached: with 3,743 stocks pushed three weeks back in a copy of production, the
  rule kept all 23,790 rows, and without it the scan returned 19,920 and still read as complete.
  The cost: 100 or more listings that really stop on the same date are never left out.
- 14 days covers the longest scheduled closures abroad (Lunar New Year shuts Shanghai and Taipei
  for more than a week) and, in the US, a four-day closure plus a week of nightly runs that fail or
  stop early. On 2026-11-17 the 4,459 rows still on Friday's candle (the run killed by the 06:00Z
  reboot) were 3 days behind. A fresh delisting still answers for up to two weeks.
- Filtered per scan, never in the cached set: `patchBaseRows` proves a merge by row count, and a row
  ages past the cutoff without being rewritten. A listing that trades again returns with its next
  snapshot. No warning is added, and an inactive row never makes a strict scan refuse.
- It is not a listing status. On 2026-11-17 it left out 757 of 24,547 stock rows and no index row.
  23 of the 757 are still in `symbol_directory`: OTC names with no bar for over two weeks. No NYSE,
  NASDAQ or AMEX row was left out. Directory absence alone says nothing: 1,614 rows with a bar for
  2026-11-16 are not in the directory (OTC names, warrants, units, foreign listings).
- `/coverage`, the sweep registries and data-quality still count every row.
- Tests: `tests/scan.test.mts` (the cutoff and its boundary, the session against rows running
  ahead, the clock clamp, a held row aging out through a patch, a strict custom-window scan that no
  longer reads an inactive row, a catch-up after a stall, the rebuilding notice).

## Admission and abandoned scans

`POST /scan` admits at most `SCANNER_SCAN_MAX_IN_FLIGHT` (16) scans and answers the rest 429
`The scanner is busy. Try again shortly.` (`retry-after: 2`). The app reports that as a 502
carrying the engine's message, because a scan whose every venue failed gets 502. A slot belongs
to a scan whose client is still connected:

- The app passes `request.signal` to `executeScannerQuery`, and `lib/scanner-service.ts` aborts at
  20 s (`SCANNER_TIMEOUT_MS`). `server.ts` aborts `ScanOptions.signal` when the response closes
  early, listening on `res` because a request's `'close'` fires once its body is read.
- A scan waiting on the shared watermark, base-row reload, or custom-extremes read stops waiting
  through `waitUnlessAborted`; the read continues for other waiters. Cancellation releases admission
  before these reads return. A scan inside another query stops at its next signal check. Custom SNR
  levels and custom price high/low windows answer HTTP 202 within one 8 s budget instead of
  detaching their reads ([Price extremes](#price-extremes-and-performance-columns)).
- `handleScan`'s `finally` releases the slot exactly once and logs `scan abandoned by its client
  after <n>ms; slot released`. `services/scanner/tests/server.test.mts` reproduces the old failure
  (abandoned scans holding slots through a 254 s cold read) with real `fetch` aborts.

There is no pool-wide `statement_timeout` on the request path: one short enough to bound a slot
would kill the shared cold base-row read on every attempt, so a cold engine would never warm; it
would also kill refine's shared candle reads and, with the workers off, reach the snapshot worker.
A per-scan timeout needs a dedicated client with `set local statement_timeout`, as the lake's
breadth kernel does (open in todo.md). Waiting for a pool connection is bounded by
`connectionTimeoutMillis` (10 s), a 500 the app reports as 502.

`/coverage` is bounded that way. Each of its four reads leases a client for one read-only
transaction with `set local statement_timeout = 8000` (`COVERAGE_STATEMENT_TIMEOUT_MS`), so the
connection goes back between reads and carries no timeout afterwards. The first read runs two
statements on its lease: the per-interval snapshot coverage, then the daily sessions; the second
does not start once the client has left. The timeout is per statement, so that lease can hold its
connection for up to 16 s, past the 10 s acquisition timeout; the daily-sessions statement reads
only the `1d` rows of one venue. 8 s is the observability
probe's whole budget, and under the 10 s acquisition timeout, so a scan queued behind a coverage
read still gets the connection. When the client leaves, no further read starts, and the server logs
`coverage abandoned by its client after <n>ms`. A read already running ends at its timeout.
`tests/database-pools.test.mts` reproduces 2026-10-06 against PostgreSQL with a lock on
`scanner_metrics`: `/health` answers, the abandoned coverage read gives its connection back, and
the cold read is not cancelled.

## Refresh queue and snapshot worker

- Triggers on `market_candles` enqueue the exact series a write touched, coalesced on the series
  key. `upsertCandles`' `is distinct from` guard keeps byte-identical rewrites (the 10 s live-tail
  poll) from enqueueing. The data-quality service also requeues missing work.
- Daily rows depend on the listing-inception marker for All-time levels, `FROMLISTING` and VWAP
  completeness; weekly and monthly rows depend on it for VWAP completeness. All three also read the
  symbol's first weekly and monthly bars with volume before its first daily bar
  (`selectFirstTradedPeriodBars`), for the series a marker proves only, after the batch's tails: two
  primary-key probes per series, bounded by that bar. On production (2026-11-17, read-only) a batch
  of 200 stock series read them in 7 ms, with 701 of 2,000 buffers outside shared buffers. A `1w` or
  `1M` candle write queues only that row, so a daily row sees older period bars at its next refresh
  (a new daily candle or a marker change). A marker write changes no candle: the nightly sweep and
  the audit write `first_trade_time` after the candles of the same response, and history mode writes
  `history_start_time` where it found no candle. Migration 054 therefore adds the row-level trigger
  `market_ingestion_state_inception_scanner_enqueue`, after an update of either marker column, when
  a `1d` `stocks` or `indices` marker value changed. Its function
  `enqueue_scanner_refresh_from_inception_marker()` queues only that symbol's `1d` row and resets a
  claim's lease, as the candle triggers do: one row, so it cannot wait on the scanner's batch delete
  in a lock cycle. It is replay-safe: the function is replaced in place and the trigger is created
  only when the catalog lacks it, so a replay takes no lock
  (`tests/inception-refresh-postgres.test.mts`, `SCANNER_INCEPTION_REFRESH_TEST_DATABASE_URL`).
- The snapshot worker queues the weekly and monthly rows. For a daily unit it reads each symbol's
  stored `FROMLISTING`, and whether that row's VWAP waits on lake history (any
  `scannerVwapWaitKey`), before the recompute (`selectStoredFromListing`). When either differs from
  the new row, or the old row lacks the key, it queues that symbol's `1w` and `1M` series that have
  a `market_ingestion_state` row (`enqueueListingDependents`). That also covers a deeper daily
  history from candle writes, which changes no marker, when it moves that answer, and a walk that
  verifies a start which older weekly or monthly trades disprove: `FROMLISTING` stays 0 and only
  the wait marks go (the weekly and monthly rows' marks follow them).
- `claimRefreshBatch` leases with `FOR UPDATE SKIP LOCKED`, so replicas need no coordination.
  Producers re-raise by moving `enqueued_at`; `completeRefresh` deletes only if it still matches the
  claim, so a candle arriving mid-claim is not lost. `enqueueTrendlineSweep` moves it on leased rows
  only, so a filter edit does not reorder the backlog (`tests/refresh-queue-postgres.test.mts`,
  `tests/trendline-settings-postgres.test.mts`).
- A dirty series is recomputed from its stored tail, never from persisted recursive state (see
  migration 021). A daily row reads its whole stored history, unbounded (VWAP, levels, S/R Vol
  tiers). Only a series with no stored candle loses its row (a single candle still makes one). A
  series that stopped keeps its row at its last bar, and scans leave it out
  ([Inactive listings](#inactive-listings)).
- Snapshot upserts run one at a time (`writeInOrder`): each stamps `updated_at = now()` (statement
  start), so overlapping upserts could commit out of stamp order and a base-row patch would miss
  the late one. Candle reads and calculation stay concurrent.
- Settings: `SCANNER_SNAPSHOT_BATCH_SIZE` (200), `SCANNER_SNAPSHOT_CONCURRENCY` (4),
  `SCANNER_SNAPSHOT_IDLE_POLL_MS` (sleep when every claimed series failed),
  `SCANNER_SNAPSHOT_INTERVALS` (all eleven canonical lake intervals, some possibly still sparse).
  An unmaintained timeframe warns interactive scans, refuses strict ones.
- Derived `2h` rows (`120`). The lake stores no two-hour candles.
  - A stock's `1h` job regroups the same hourly tail into bars anchored at the 09:30 New York
    open: `DERIVED_SNAPSHOT_INTERVALS` and `aggregateScannerSessionCandles`, the 2h candlestick
    patterns' grid and TradingView's.
  - It writes the `2h` row beside the `1h` row, in one upsert with the same candle and source
    revisions. A listing with no bar on that grid (not a verified US listing, or off-grid hours)
    loses its `2h` row. Indices have none.
  - `2h` is maintained exactly when `1h` is (`scannerMaintainedIntervals`). It never enters
    `SCANNER_SNAPSHOT_INTERVALS` (data-quality parses it as lake intervals), the queue or a lake
    read.
  - 2h trend-line sets register under `2h` (052). Their sweep queues the `1h` source and checks
    the `1h` revision.
  - No algo-version bump: the rows are new and the base-row watermark reads `1d` only.
  - The fill: leader activation runs `enqueuePendingTwoHourRows` before the stale-series sweep. It
    queues:
    - hourly rows marked `Candle.Ready|120` whose `2h` row is missing or stamped apart;
    - the source of any `2h` row whose `1h` row is gone or unmarked, which that job then deletes.

    A rollback leaves both kinds, because the older build rewrites or deletes the `1h` row alone.
  - A scan that read the `2h` rows (`symbolsByInterval` has `2h`) checks the pending predicate
    (`countPendingTwoHourRows`). Pending rows warn, and strict scans refuse. Orphan rows are not
    counted, because nothing can wait for them. On indices any 2h condition warns, and strict scans
    refuse.
  - S/R Breaks, and trend lines past the snapshot cap or the registry, never read `2h` rows.
    `refine.ts` reads `2N+2` hourly bars per `N` two-hour bars, for US listings only, and discloses
    the rest. Those scans do not wait on the fill.
- `calculateSnapshotMetrics` (`snapshot-calculation.ts`) is a pure function of plain data, run on a
  `worker_threads` pool so scans, `/health` and the heartbeat keep the event loop. A new input that
  needs the database must be resolved in `drainSnapshotQueue` and passed in.
- `SCANNER_SNAPSHOT_CPU_WORKERS`: default 1, clamped to 1..`SCANNER_SNAPSHOT_CONCURRENCY`; the
  Kubernetes pod pins it to 1. On VM 102 raise it only after checking `nproc` and load (todo.md).
- `services/scanner/Dockerfile` runs one calculation through the compiled pool after `tsc`, because
  a missing worker entry leaves `/health` and scans green while every job fails. Threads inherit
  parent flags, because an explicit list rejects flags like `--max-old-space-size`; only under
  `--input-type` does the pool pass them as `execArgv`.

## Session bars

During the session the lake holds a forming daily bar only for symbols someone charts, so every
other stock used to scan on the previous close. `session-bar-worker.ts` (leader only,
`SCANNER_SESSION_BARS_WORKER_ENABLED`, on unless `0`) gives the scanner today's bar for the rest.
Design and the rejected options: `docs/reviews/2026-10-18-scanner-intraday-forming-bar.md`.

- **Source.** One TradingView scan of US stocks, funds and DRs every
  `SCANNER_SESSION_BARS_REFRESH_MS` (60 s), only on New York weekdays from 09:30 to 16:30
  (`isSessionBarFetchWindow`): 20,302 rows, 2.5 MB, about 1.7 s on 2026-10-18. Anonymous scans are
  15 minutes delayed (`update_mode = delayed_streaming_900`). `time` and `time[1]` are the 09:30
  New York keys of the session and the one before it, the keys the lake uses. No Alpaca or Yahoo
  request. Outside the window a cycle only expires bars and queues.
- **Storage.** `scanner_session_bars` (migration 047): one row per symbol that has a daily
  `stocks` row, rewritten only when the bar changes, expired after four days. It is never written to
  `market_candles`. Expired bars are not stored: the scan also returns the last bar of a listing
  that stopped trading, and `upsertSessionBars` drops any bar older than `SESSION_BAR_MAX_AGE_MS`
  at the clock the cycle's delete uses, so the store and the expiry are exact complements. Before
  this (2026-12-08) such bars were inserted and deleted again every cycle of a session, about
  852k of each over 2.8 days, which grew the heap to 104 MB for 17k rows.
- **Fold.** `sessionBarFoldsOver` (`packages/scanner-core/src/session-bar.ts`) decides, by New
  York date: the stored series holds the provider's previous session and nothing from the bar's
  own, and the bar is at most four days old. A series that stopped days ago takes no bar, because
  its change would span several sessions. A stored row for the same session always wins, so a
  charted symbol keeps its Yahoo row and the nightly sweep's settled row replaces the bar.
  - `selectCandleTails` returns the bar as a flagged extra row of the same statement for `stocks`
    `1d` reads, so the snapshot worker, `refine.ts` and per-scan 1D SNR levels fold it in one
    place. A limited read drops its oldest bar to keep its length.
  - The snapshot worker merges the folded bar into the All-time extremes; `selectDailyExtremeWindows`
    adds it to a custom New high / New low window that ends at it and counts the window complete.
    A window with no stored candle inside it is the bar alone when the bar folds over the newest
    stored candle before the opening.
  - Not folded: custom 1W/1M SNR levels (`selectSupportResistanceCandleTails` aggregates stored
    dailies and caches by candle revision) and the 1w/1M snapshot rows.
- **Pacing.** Each cycle `enqueueSessionBarRefreshes` queues at most
  `SCANNER_SESSION_BARS_REFRESH_PER_CYCLE` (default 100; 0 queues nothing) daily rows, minus what the
  daily `stocks` queue already holds. A candidate is a row whose bar folds (the predicate in SQL)
  and that was not built from this bar (`sessionBarFoldsSql`, which the overlay read shares).
  Stalest `updated_at` first, only series not already
  queued, so it never moves another producer's `enqueued_at` and a charted symbol's own candle
  write waits behind at most one cycle of work. A looser "bar differs from row" test would fill the
  budget for ever with rows whose recompute reads the lake and writes an identical row.
- **Overlay at read time** (`SCANNER_SESSION_BAR_OVERLAY_ENABLED`, on unless `0`). On 2026-12-10
  the paced rows lagged their bars by hours (`updated_at` p50 17:57 against a 20:18 read; price
  0.43 % off TradingView at the median, volume 0.61 of it). A `stocks` scan therefore reads every
  bar that folds (`selectFoldingSessionBars`, the pacer's predicate, API pool), held for 15 s with
  one read in flight, and lays it over the held base rows (`overlaySessionBar` in
  `packages/scanner-core/src/session-bar.ts`) before inactive listings, filters, sorts, paging,
  export and strict scans see them. The overlaid set is a new array memoized per held entry and
  bar read; the held rows never change. `coverage.asOf` is the newest overlaid `asOf`.
  - By New York date: a row on the bar's date was built from an earlier version of the bar
    (previous close `price - change`, previous volume and 10-bar mean from its `previous_values`);
    a row on the bar's previous date is the bar before (previous close its price, previous volume
    its volume, 10-bar mean its `average_volume_10d_calc`). Any other row is left alone.
  - Replaced: price, open, high, low, volume, quote volume (`close × volume`), change and Chg %,
    gap, change from open and its percent, volume change and its percent, day volatility, Rel vol
    and its technical column, Chg % 1W / 1M (a bar in a new week or month measures from the row's
    close), the rolling `Perf.*` columns on their stored anchor (`price / (1 + perf / 100)`), and
    `asOf`. The anchor is exact for a row on the bar's date; for a row on the previous date it can
    be one session off until the paced rebuild reaches the row; a bar that opens a new year is its
    own YTD anchor. Indicators, averages, extremes, trend lines and zones stay as stored.
  - Stored extremes against the overlaid bar: a bar whose high passes the stored `High.*` level
    matches New high (the filter reads the bar's high, as a rebuilt row would), and percent of
    high can read above 100 until the rebuild stores the new level.
  - Cost: 156-243 ms for 20,000 bars over 7.2 million candles on a local PostgreSQL 15
    (2026-12-10, two index probes per bar, a freshly vacuumed table: no heap fetches); about 0.8 s
    on production (2026-12-11, `GET /api/scanner` alternating 0.7-0.8 s and 1.55-1.62 s). So a scan
    waits for the read only when nothing is held (the first scan after a start) or the held read is
    60 s old or more. Past the 15 s hold a scan answers from the held read and starts one shared
    background refresh, which replaces the held read when it lands. A failed read logs
    `[scanner] session-bar overlay read failed` once and keeps the held read; a scan that waited on
    it answers from the stored rows, not overlaid. No writes.
  - Cold, the first read after a start is minutes long: 424 s after the 2026-12-19 reboot, two
    index probes per bar into the cold 7.1 GB `market_candles` primary key while the data disk was
    saturated. Every scan used to wait for it. Now an interactive scan waits at most 3 s
    (`SESSION_BAR_OVERLAY_FIRST_READ_WAIT_MS`) for that first read, then answers from the stored
    rows with the warning "Session prices are still loading, so some prices, changes and volumes
    may be out of date." The read runs on; the first scan after it lands is overlaid. A strict scan
    (export, MCP) still waits for it. A held read past 60 s still makes every scan wait, as before.
  - `scanner-audit.ts` reads `scanner_metrics` directly, so the overlay does not change what it
    compares.
- **Freshness.** Quote columns: at most TradingView's 15-minute delay, plus one fetch cycle (60 s),
  plus the overlay's 15 s hold, plus one background refresh. While refreshes fail, a held read
  answers for up to 60 s. Indicators: 15 minutes plus one paced pass, `N / budget` minutes, about
  130 minutes over 13,000 rows at 100. The v8/v9 rebuilds sustained 240-360 rows a minute with the
  worker saturated; measure the worker's read time on VM 102 before raising the budget.
- **Data quality.** `scanner-audit.ts` treats a daily stock row whose `as_of` is the key of a bar
  that still folds as current and skips its price comparison; the pacing refreshes prices.
  Without that rule every audit pass would re-queue every folded row. Release migration 047 and
  data-quality with the scanner (the VM deploys data-quality right after it; Kubernetes rolls them
  together): an older audit beside a newer scanner re-queues folded rows and can open
  `scanner_snapshot_stale` incidents.
- **Limits.** A stored row for the session wins, so a forming Yahoo row written mid-session holds
  the scanner at the moment of that write: a charted symbol whose chart closed. Not measured in
  production. Those rows show today's session, but older than the bar. The data-quality candle
  audit does not write a stock's unsettled session
  ([market-data-lake.md](market-data-lake.md#candle-audits)); when it did, every daily tail it
  fetched during a session was held this way.
- Check it: `select count(*), max(fetched_at), max(time) from scanner_session_bars;` and, for one
  symbol, compare `scanner_metrics.as_of`/`close` with its bar. The budget counts every daily
  `stocks` queue row, stuck failures included, so a queue holding the budget or more stops new
  folds: `select count(*), count(*) filter (where attempts > 0) from scanner_refresh_queue where
  venue = 'stocks' and interval = '1d';`

## Settings-set sweeps

Trend lines, ProScript signals and S/R Vol zones are precomputed per registered settings set.
`refine.ts` drops trend-line requests the snapshot claims to carry and dialled S/R Vol geometries
have no per-scan path, so a lost sweep would leave its set matching zero rows ("being calculated")
forever. A refresh replaces `values` wholesale and the drain reads the registries through a 5 s
cache, so a batch drained just after a set registers writes rows without its keys: a sweep is a
claim retried from observed markers.

- `swept_at` (migration 032) is a claim: `claimTrendlineSweep` stamps and returns a signature in one
  statement, so of two racing scans one sweeps; `claimProScriptSweep` and `claimVolumeZoneSweep`
  follow the same pattern. `runScan` claims sets whose ready marker is missing from rows it just
  read, never by registry age. Repairing a drifted `options` clears the stamp.
- A lost sweep is reclaimed after its retry window, which must outlast a real full-interval sweep:
  `SCANNER_TRENDLINE_SWEEP_RETRY_MS` and `SCANNER_PROSCRIPT_SWEEP_RETRY_MS` 5 min,
  `SCANNER_VOLUME_ZONE_SWEEP_RETRY_MS` 30 min. Retries enqueue only snapshots that lack the marker
  or are behind on algo version or source revision. A completed calculation with no support line is
  complete.
- Progress counts only symbols with a series at that interval (others are disclosed, not refused):
  counting the whole universe would re-claim a full sweep every retry window, forever.
- `/coverage` reports per snapshot interval (`coverage[]`) the row count, the `asOf` most
  current-version rows share (the later one on a tie), `atAsOf`, `staleVersion`, `inactive`, and
  the oldest and newest `updated_at`. `inactive` counts the interval's rows whose `as_of` is more
  than `SCANNER_INACTIVE_AFTER_MS` (14 days) before that `asOf`, exactly 14 days still active, zero
  when no current-version row gives an `asOf`: the listings scans leave out, so a coverage check can
  judge active rows only. Top-level `dailySessions` lists the three newest `1d` `as_of` values that
  at least `SCANNER_STALLED_SESSION_MIN_ROWS` (100) rows share, newest first, over every algo
  version, `[]` without such a session. While a new session is folded in, the rows split between it
  and the one before, so the modal `asOf` alone cannot say the snapshot is current.
- `/coverage` reports `sweptAt` and `missing` per set for `trendlines`, `volumeZones` and
  `indicatorSignals`. **`missing` above zero with `sweptAt` older than one sweep is a defect** (a
  US trend-line sweep takes one to two minutes, a volume-zone sweep up to 25 min). Its reads run
  sequentially (a worker replica's API pool has two connections), and the trend-line ready marker
  comes from the writer's `scannerTrendlineReadyColumn`, never SQL concatenation.
- `symbols` and `missing` come from `countReadyMarkers` (`src/ready-marker-tally.ts`), a tally per
  registry, venue and interval held in the process: which wanted ready markers each row's `values`
  carries. `/coverage` reads the snapshot coverage first and passes each interval's row count and
  `newestUpdate` (`max(updated_at)::text`) as the tally's identity. An unchanged identity costs no
  statement. A moved one reads only rows with `updated_at >=` the stamp the tally holds (inclusive:
  rows sharing the stamp's microsecond may commit later), one detoast per row. The stamp is the
  identity read before the rows, so rows written during the read are read again next time. A
  merged size different from the row count (a delete), a changed set of markers, or a tally older
  than six hours (`READY_MARKER_TALLY_MAX_AGE_MS`) reads the interval in full. Correctness rests on
  every `values` write going through `upsertSnapshotRows`, which moves `updated_at`, in serialized
  order. A restart starts with no tally. Before the tally each probe ran the count statements over
  every row, about 585,000 buffer touches and 3.5 s per call.
- `SCANNER_READY_MARKER_TALLY_ENABLED=0` (in `app.env`, then recreate the scanner container; a
  restart keeps the old environment) runs those count statements (`countReadyMarkersBySql`, text
  unchanged) on every call. `SCANNER_READY_MARKER_TALLY_SHADOW_EVERY` (40, `0` off) also runs
  them on every Nth call per registry and interval; a difference logs `[scanner] ready-marker tally
  mismatch` with both answers, returns the statement's answer and drops that tally. The statement
  runs after the identity was read, so a mismatch while a sweep is writing can be timing, not drift.
  Tests: `tests/ready-marker-tally-postgres.test.mts`.
- `runScan` logs every claim; a recurring set is a sweep being lost (open todo.md check).

## Per-scan conditions (`refine.ts`)

Slopes, pivot S/R and trend lines above the snapshot cap are rebuilt from lake candles after every
other condition has narrowed the candidates, cached per symbol, timeframe, bar count and last bar.

- The candidate budget is latency: 1.5 s divided by the summed per-symbol cost of the named
  conditions, between a 200-symbol floor and `SCANNER_REFINE_MAX_CANDIDATES` (2,000); a flat cap
  would starve cheap conditions or over-serve trend lines. Trend-line cost scales with lookback, so
  a very deep lookback falls to the floor and can exceed 1.5 s.
- Truncation is typed coverage (`coverage.localSeries`), shown in the UI. A `strict` scan over the
  ceiling, on an unmaintained timeframe or with unexplained missing history gets
  `RefineLimitError`, a 413, since a 500 would invite a retry that cannot succeed.
- A candidate with no lake series at the interval drops out of `coverage.candidates` and is
  disclosed as a notice; one that has its series and resolved nothing keeps the incomplete warning
  and strict refusal.

## Availability and database read cost

`/health` proves schema access and worker leadership, not that a scan finishes within
the app's 20-second deadline. The independent
[availability monitor](deploy-and-infra.md#scanner-availability-monitoring) exercises
the public stock scan and manages incident/recovery notifications.

Every stock scan waits for `readWatermark`; since migration 061 its fundamentals and directory
part is two primary-key reads (the shadow read every 50th call still scans both tables). A changed
fundamentals/directory fingerprint re-reads that table only and re-joins the held snapshot rows
(by source, the default); with `SCANNER_BASE_ROWS_BY_SOURCE=0` it forces a full base-row reload,
because the metrics-only delta cannot see changed joined values. Interactive
requests may use held rows during refresh only within the existing 60-second
confirmation bound. A bloated fundamentals heap therefore remains a latency risk
even after change-only writes ship. Reclaiming that existing storage is an explicit
maintenance operation in the [reclaim runbook](../runbooks/scanner-fundamentals-bloat-reclaim.md),
not a deployment migration or automatic response to an alert.

## Fundamentals

- `fundamentals-worker.ts` (leader only) refreshes every `SCANNER_FUNDAMENTALS_REFRESH_MS` (60 s);
  `upsertFundamentals` (`db.ts`) is the only writer. Data older than `SCANNER_FUNDAMENTALS_STALE_MS`
  (15 min) is a scan warning. Fundamentals cover `type` `stock` and `dr` (`in_range`, since
  `tradingview-fundamentals-v5`): depositary receipts such as ASML, ARM and PDD carry the market
  cap, sector and index membership TradingView's Stock Screener filters them on. Funds stay out.
  TradingView's screener also lists closed-end and unit funds (657 on 2026-12-10), none in an index.
- The upsert writes only new rows, rows whose content changed (`is distinct from` over the stored
  value columns and `source_version`, not `fetched_at`) and rows marked unconfirmed. The filter sits
  in the `select`, because `on conflict ... do update ... where` still locks every conflicting row
  and writes WAL for it each minute (`tests/fundamentals-storage-postgres.test.mts`). So
  `fetched_at` is when the stored content was fetched, not when it was last confirmed.
- Confirmation is per run: the newest succeeded `scanner_fundamentals_runs` row with `rows_fetched`
  confirms every symbol it returned, as of its `started_at`. A succeeded run that cannot prune marks
  the stored symbols it did not return with `unconfirmed_since`; the upsert clears the mark when a
  symbol returns. `selectFundamentalsFreshness` (scan warning) and the data-quality
  `scanner_fundamentals_stale` audit read freshness from runs, `fetched_at` and that mark.
- Migration 042 adds `unconfirmed_since` and `rows_fetched` behind a `pg_attribute` check, because
  `add column if not exists` takes ACCESS EXCLUSIVE before checking, and an edit of an earlier file
  or a forced deploy runs the file again;
  its first application retries short lock attempts so a live scan waits at most about one.
- A failed refresh is recorded and swallowed: old rows keep serving with their age disclosed, so a
  provider blip never empties the scanner. Strict mode refuses only never-loaded fundamentals. A
  successful refresh never marks omitted symbols fresh.
- Storage (020 and 039): only the `symbol` primary key, since filtering happens in `scanner-core`;
  020 keeps 039's layout, so a migration replay does not recreate the dropped indexes.
  `fillfactor = 50` keeps updates HOT only while old generations get pruned; a transaction open
  anywhere in this database blocks autovacuum and read pruning, an open write transaction in another
  database on the server blocks read pruning. A bloated heap needs a one-time rewrite with scanner
  and data-quality stopped (`docs/runbooks/scanner-fundamentals-bloat-reclaim.md`, owner-approved,
  never a migration). Checks: `docs/verification/scanner-recovery.md`.
- The prune (`deleteUnreturnedFundamentalsRows`) deletes the stored symbols the payload did not
  contain. It compares symbols, not `fetched_at`, because an unchanged row is not rewritten. It runs
  only when the fetch is complete (`data.length` reaches the provider's `totalCount`; the request
  asks `range: [0, 20_000]` against 13,531 stock and dr rows on 2026-12-10, so a larger universe
  silently stops the prune) and at least
  `SCANNER_FUNDAMENTALS_MIN_PRUNE_ROWS` (5,000) rows were returned (rows written is no measure: an
  unchanged refresh writes nothing). Otherwise `markOmittedFundamentalsRows` runs instead.
  `normalizeFundamentalsPayload` throws on zero stock or receipt rows before any write. A ticker
  returned twice keeps its first row, the larger listing under the request's market-cap sort.
- Pruned symbols are mostly inactive OTC names the screener also omits; their metrics rows stay,
  and scans leave such a row out once it trails the session ([Inactive listings](#inactive-listings)).
  Refreshing them by ticker was rejected as extra provider traffic.

## Symbol directory and classification

`public.symbol_directory` backs symbol search
([quotes-and-symbols.md](quotes-and-symbols.md#symbol-search)), asset-details classification and the
Performance / Returns kind ([chart-widget-bar.md](chart-widget-bar.md#asset-details)) and the scan's
`market` fallback. Two leader-only workers write it. It is a separate table from
`scanner_fundamentals`, which keeps `type` `stock` and `dr` only and answers scans, not keystrokes.

- `SymbolDirectoryWorker` refreshes US `stock`, `fund` and `dr` listings every 6 h
  (`SCANNER_SYMBOL_DIRECTORY_REFRESH_MS`). A failure keeps the previous rows, and the prune is
  skipped below `symbolDirectoryMinPruneRows` (5,000) so a truncated response cannot empty it. Rows
  of another `SYMBOL_DIRECTORY_SOURCE_VERSION` are deleted only after a successful upsert restamped
  every live listing.
- `SymbolClassificationWorker` refreshes `sector`/`industry` every 48 h
  (`SCANNER_SYMBOL_CLASSIFICATION_REFRESH_MS`), apart so a slow pass never delays a listing
  correction. It writes with `update ... from unnest(...)`, never an upsert, so it cannot resurrect
  pruned symbols, and a blank upstream field keeps the stored value. `upsertSymbolDirectory` names
  its columns, so the 6 h pass never touches classification (`classification_fetched_at` is kept
  apart from `fetched_at`). Runs log to `symbol_directory_runs` and `symbol_classification_runs`; a
  failed classification pass is swallowed and old rows keep serving.
- Migration `041` adds `instrument_typespecs` (`type = 'fund'` alone would count closed-end funds as
  ETFs; NULL falls back to Yahoo) and `nav_total_return` (SQL NULL when every period is blank, never
  JSON `null`). Both are overwritten, never coalesced: a stale return is a wrong number, while null
  only hides the Price/Total switch. Typespecs are sent comma-joined and split with
  `string_to_array` (`unnest` would flatten a `text[][]`), so a comma-bearing token is dropped. ETNs
  and mutual funds never reach the directory, so their typespecs and returns come from Yahoo.
- `GET /symbols?q=&limit=` (relevance tiers in SQL, by market cap) and
  `GET /symbols/classification?symbols=` (primary-key probes; every listed symbol returned,
  classified or not) sit outside `/scan` admission.

### Home listings

The scanner's Listing type filter ([scanner-fields.md](scanner-fields.md#country-and-listing-type))
needs to know whether a US-listed ordinary share also trades abroad. TradingView's `type` gives a
depositary receipt (`dr`) but not that: Tower Semiconductor is a `stock` whose primary listing is
NASDAQ, and it trades in Tel Aviv under the same ISIN.

- The 6 h directory pass also reads `scanner.tradingview.com/global/scan` (`fetchForeignListings`:
  every non-US `stock` listing, about 92,000 rows and 8 MB, `isin`, `exchange`, `market`, `country`,
  `is_primary`) and the directory request carries `isin`. Row identity stays on `/america/scan`;
  the global table only feeds two derived columns (migration `065`): `home_exchange` and
  `listings_fetched_at`.
- `resolveHomeExchanges` (`home-listings.ts`) matches a `stock` row to a foreign listing with the
  same ISIN that is either the security's primary listing or on a market in the company's home
  country. German, Polish and Mexican venues mirror thousands of US shares under the same ISIN;
  neither rule matches a mirror (AAPL and CHKP stay unmatched). A market's country is the one most
  of its primary listings report, derived from the same table, because the provider names markets by
  code (`israel`, `uk`, `rsa`) and countries by name.
- Not found: a share whose only other listing is a secondary one outside its home country, which
  nothing tells from a mirror: a US company also listed abroad (Ormat on TASE), or a company whose
  second listing sits on a market that belongs to another country (a Chinese company with a
  non-primary Hong Kong listing). A receipt is never matched: its ISIN is its own.
- `listings_fetched_at` is null until a pass has read the table. A share is then neither
  dual-listed nor US only, and the filter leaves it out. A failed or cut-short global fetch
  (`totalCount` must be reached) is logged and swallowed: the directory still refreshes and both
  columns keep the last answer. Measured 2026-12-17: 3,608 dual-listed (255 on NASDAQ/NYSE/AMEX,
  the rest OTC foreign ordinaries), 1,654 receipts, 8,099 US only among the 13,361 scanned rows.

## Financials

The full design is in [financials.md](financials.md). What it means for this service:

- **Worker.** `FinancialsWorker` is leader-only and opt-in: `SCANNER_FINANCIALS_WORKER_ENABLED=1`.
  This is the only worker flag that defaults off. `index.ts` counts it in `workersEnabled`, so a
  process with only this flag on still takes the worker pool split and competes for leadership.
- **Background pool.** Its queries run one at a time on the background pool, through the FIFO
  above; it leases no client, so none of its writes can bypass that admission. It parses one SEC
  companyfacts body at a time and yields between symbols, so the leadership heartbeat keeps
  running.
- **Quote websocket and Yahoo.**
  - Each pass runs two more steps beside the claim: one quote socket after the scan write, and
    Yahoo after SEC.
  - Their outcomes never complete, fail or postpone a claim. A failing symbol backs off in
    `financials_source_failures`.
  - Each source's state is a `financials_source_status` row, written with every heartbeat.
  - Both clients are built only in `createFinancialsWorker`, which runs only while this process
    leads and `SCANNER_FINANCIALS_WORKER_ENABLED=1`.
  - The quote client needs Node 22's global `WebSocket` and no `ws` dependency.
  - `SCANNER_FINANCIALS_QUOTE_ENABLED` and `SCANNER_FINANCIALS_YAHOO_ENABLED` (on unless `0`)
    switch them off.
  - The pacing, budgets and circuits are constants in `tradingview-quote.ts` and
    `yahoo-dividends.ts`, kept across a leadership change through the status rows and the last
    hour's `financials_runs` ([financials.md](financials.md#tradingview-quote-websocket)).
  - Without migration 045 the worker probes every 10 minutes and runs neither step.
- **`GET /financials`.**
  - It sits outside `/scan` admission, like `/symbols`.
  - It holds one API-pool connection for the whole request: a transaction of a few primary-key
    reads, plus at most one registry write, with `set local statement_timeout = 5000`. On a worker
    replica that is one of the two request connections.
  - A ready company answer then reads its period-end and settled closes from `market_candles`, in
    a savepoint whose timeout is `min(1500, 3000 − elapsed)` ms (about 3 ms warm for AAPL's 74
    period ends). A timeout leaves the view write committed and answers `sections.prices =
    'pending'`. `SCANNER_FINANCIALS_PRICES_ENABLED=0` turns the read off
    ([financials.md](financials.md#ratio-data)).
  - When the client leaves, its reads stop.
  - `jsonText` sends the stored documents spliced in as text: the SEC, scan, quote and Yahoo
    documents, the last two only when their sections are `ready`.
  - With migration 045 it also reads the status rows and the symbol's failure rows, after the
    heartbeat. It decides the quote and Yahoo sections, and a fund's fund and series sections,
    with the worker's own due rules (`financials-sources.ts`).
- **Health.** `/health` does not read the financials tables. The worker's liveness is
  `financials_worker_heartbeat`, which the data-quality audit `financials_worker_stale` reads. The
  sources' health is `financials_source_status`, which `financials_source_degraded` reads
  ([observability.md](observability.md#durable-collection-and-incidents)).

## Freshness and storage

- Quotes, stored OHLCV and scanner snapshots have separate freshness; a live quote does not mean
  stored candles or snapshots are current. A daily stock row may also be one delayed session bar
  ahead of the lake ([Session bars](#session-bars)): read `scanner_session_bars` before calling a
  row newer than its candles a defect. While stock history is being confirmed, streamed candles
  paint at once and candle alerts stay unconfirmed ([chart-data-loading.md](chart-data-loading.md)).
- Tables sit on a rotational disk and WAL on NVMe; `infra/supabase/scripts/market-data-wal.sql`
  tunes WAL outside migrations ([deploy-and-infra.md](deploy-and-infra.md#vm-102-storage-topology),
  `docs/runbooks/postgres-wal-storage.md`).

## Shared core and tests

- `packages/scanner-core` holds the pure maths, filter catalog, evaluator and geometry, imported by
  relative path from app and service. `lib/indicators.ts` and the shims `lib/scanner.ts` and
  `lib/scanner{Indexes,Levels,MacdPivotDivergence,Slope,Supertrend,Trendlines}.ts` re-export it by
  name, never `export *`: a `.mts` test importing by static ESM syntax needs enumerable re-exports.
- CI's `scanner` job runs `postgres:15-alpine` with one database per `SCANNER_*_TEST_DATABASE_URL`,
  because suites build tables in rolled-back transactions and run file-concurrently. A suite
  without its URL skips itself; CI does not set `SCANNER_VOLUME_ZONE_TEST_DATABASE_URL` (todo.md).
  The job also runs when `infra/supabase/migrations/` changes, because its Postgres suites apply
  real migration files.

## Support-distance diagnostics

`support-distance-diagnostics.ts` emits JSON events for active Auto Trend Lines and S/R Vol
support/resistance distance conditions when the scan returns no matches or required calculations
are missing. `scanner-support-distance` records field, timeframe, geometry signature, eligible
candidates, ready/missing calculations, available qualifying levels, per-filter matches, and final
matches. Other snapshot-resolvable conditions still narrow diagnostic candidates; support filters and
conditions needing per-scan calculation are removed before counting so missing values cannot hide
missing work.

Reasons are `missing-calculations`, `no-levels`, `unmaintained-series`, and `healthy-no-matches`. Missing calculations log
at warning level; completed empty scans log at info level. No-levels describes unavailable qualifying
geometry, not proof of a detector failure. A completed marker with no level remains a valid result.
Default-zone readiness counts preserve compatibility with legacy rows. Auto Trend Lines count
only maintained series in readiness; `unmaintainedCount` records absent series separately.

`server.ts` emits `scanner-support-distance-failed` with requested field/geometry, elapsed time, and
error type when a support scan fails before completion. Expected HTTP 202 progress emits no failure
event. Client cancellation emits `scanner-support-distance-abandoned` at info level. Events omit
account identifiers, symbols,
search text, and raw errors. Inspect them alongside `/coverage` and data-quality issues to distinguish
calculation gaps, restrictive conditions, and database/request failures.
