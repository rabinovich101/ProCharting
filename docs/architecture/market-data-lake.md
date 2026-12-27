# Market data lake and stock data quality

How `services/market-data` stores and serves OHLCV for the Yahoo-served venues, the provider rules
that decide which bar is canonical, the repair CLIs, and how `services/data-quality` audits it.

## Scope and ownership

- The lake owns OHLCV for `stocks`, `indices`, `forex`, `commodities` and `bonds`; crypto
  (Binance/Bybit) keeps the app's direct-upstream routes. `fetchYahooCandles` is symbol-generic,
  so `EURUSD=X`, `GC=F` and `^TNX` need no other provider. Alpaca is US equities only:
  `STOCK_SYMBOL_PATTERN` makes `getStockProviderMode` return `'yahoo'` for any other shape whatever
  the credentials (Alpaca has no futures, no historical fixed income, and no OHLC for forex).
- A sixth venue, `stocks_extended`, holds a US stock's extended-hours intraday series (see
  [Extended trading hours](#extended-trading-hours-stocks_extended)). It is a storage partition,
  not a market: the scanner, breadth, the session census and the data-quality audits keep their
  own venue lists and never read it.
- The app asks the lake first; the lake serves Postgres, fetches only missing head/tail ranges and
  persists them. A lake outage is an application error; nothing bypasses the lake with an
  unpersisted provider row.

## Schema

`infra/supabase/migrations/`, applied by `infra/supabase/scripts/supabase.sh migrate`; RLS on,
`service_role` only.

- `market_candles` (006): PK `(venue, symbol, interval, time)`, upsert-on-conflict, integrity
  CHECKs (013) mirroring the validation boundary, `source_provider` (017). 026 widens the venue
  CHECK to the five venues, exempts `commodities`/`bonds` from positivity (negative crude and zero
  bill yields are real) and limits scanner-refresh enqueue triggers to `stocks` and `indices`.
  049 adds `stocks_extended` to `market_candles_venue` and `market_candle_revisions_venue` (the
  revision trigger writes the venue inside the candle write's statement, so both widen together):
  NOT VALID in a short transaction with a 5 s lock timeout, then VALIDATE under SHARE UPDATE
  EXCLUSIVE. 050 widens `data_quality_jobs`' venue CHECK the same way, so the candle audit takes
  the venue.
- `market_candles_quarantine` (013): originals removed by integrity enforcement, including some
  valid prints (CL=F 2020-04-20, `^IRX`) whose restoration is open in todo.md, intraday bars a
  split left behind ([Intraday price level](#intraday-price-level-intraday-levelts)), the bars of
  [early closes](#yahoo-intraday-live-quotes), and old bars
  [off the regular grid](#known-gaps-and-open-items) once the owner has run their script.
- `market_fetch_windows` (certified-coverage log plus token-owned live leases),
  `market_ingestion_state` (resumable bounds; 053 adds the
  [listing inception marker](#listing-inception-marker)), `market_candle_revisions` (018) and
  `market_series_revisions` (037), bumped by statement-level triggers on every insert, rewrite and
  delete. 024: unique index `market_candles_calendar_period_unique`, one `1w`/`1M` row per UTC
  period. 029 (adjustment epochs) is unused at runtime.
  058 drops `market_series_revisions_updated_idx`: the only `updated_at` filter compares with
  `clock_timestamp()`, which cannot be an index condition, and the index made every revision bump
  a non-HOT update.
  063 adds `market_fetch_windows_empty_recent_idx` on `(venue, symbol, interval, provider,
  fetched_at desc) where bars = 0` for `findRecentEmptyWindowCoveringEnd` (backfill CLI), whose
  predicate carries `bars = 0`. Few receipts are empty, so it stays small and a receipt with bars
  never writes to it. A chart history page's receipt is empty since 2026-12-21 (its fetch starts
  after the page's newest stored bar; it held that one bar before), one per page a chart reads.
  `market_fetch_windows_provider_recent_idx` (007) stays: the 1 h cooldown
  reader `wasWindowFetchedRecently` plans on it (4 buffers on production's heaviest series against
  about 3,190 for the primary-key fallback). Dropping it waits for the purge of receipts past
  retention and is a later migration. 063 builds concurrently, outside a transaction, and drops an
  invalid leftover of an interrupted build on the next run. `candle-read-plans-postgres.test.mts`
  asserts both indexes and both readers' plans.

### Query plans and statistics

- **Series range reads take subquery bounds.** `selectRangeRows` (`selectRangeCandles`,
  `selectRangeSourcedCandles`), `selectLatestCandlesInRange` and `selectBounds` write their time
  bounds as `(select $4::bigint)` / `(select $5::bigint)`. A range that starts after the table's
  last ANALYZE is estimated at 1 row on both `market_candles_pk` and
  `market_candles_venue_interval_time_idx` at equal cost, and the planner took the census index and
  filtered on symbol (10,718 buffers instead of 10 on production, 2026-12-08). A live tail always
  starts after the last ANALYZE. A subquery bound is unknown at plan time, gets the default range
  estimate, and plans on the primary key.
  `services/market-data/tests/candle-read-plans-postgres.test.mts` checks the plans on real
  PostgreSQL with stale statistics.
- **The `1w`/`1M` write check probes the period index.** The stored side of the period match in
  `upsertCandles` is written exactly as `market_candles_calendar_period_unique`'s expression (024),
  `date_trunc(case when interval = '1w' then 'week' else 'month' end, ...)`, with
  `stored.interval in ('1w', '1M')` for the partial predicate. With `$3` in the CASE the planner
  folds it to a constant, the expressions differ, and the index can serve only its leading
  columns: the whole series was read for every write (445 buffers against 15 for AAPL `1w`).
- **Autoanalyze threshold (056).** `market_candles` analyzes after 300,000 changed rows
  (`autovacuum_analyze_scale_factor = 0`), about once a day. The default 10% (7.3M of 73M rows)
  never fired at about 360k changed rows a day with counters that reset on a crash, so the `time`
  histogram stopped at 2026-10-05. 056 leaves the VACUUM thresholds unchanged; see
  "Deployment, migrations and host" for the vacuum scripts.

## Service and HTTP API

Node 22 + TypeScript on `node:http`, no framework (`pdfkit` for backtest PDF export). `tsc` builds
the image; local dev and tests use `node --experimental-strip-types`. `GET /live` is
dependency-free; `GET /health` is database- and compiler-aware.

`index.ts` and every CLI `main` that calls `createDb` call `logIdleClientErrors(db)` (`db.ts`),
which logs an idle client's error as `[market-data] idle database client failed: <SQLSTATE>
<message>`. Without that listener pg-pool's re-emitted error exits the process. `createDb` attaches
nothing itself: data-quality shares it and logs its own `database_connection_failed`.

pg-pool also removes its listener from a client it checks out. Every `db.connect()` checkout
(`upsertCandlesDetailed` 1w/1M, `runBreadthTransaction`, `createBacktestRun`, `readBacktestHealth`
and the repair-quarantined/daily/evening-daily/weekend-daily transactions) calls
`logHeldClientErrors(client)` right after `connect` and the function it returns right before
`release`, which restores the pool's listener. It logs `[market-data] held database client failed:
<SQLSTATE> <message>`. When Postgres terminates a session mid-statement, pg rejects the statement
and then emits "Connection terminated unexpectedly" on the client; with no listener that emit exited
the process (reproduced with `pg_terminate_backend` on 2026-10-06). The listener is `on`, not
`once`, because pg emits twice when no statement is running. `tests/held-client-errors.test.mts`
drives every checkout and terminates real sessions mid-statement (with `BREADTH_TEST_DATABASE_URL`).

- `GET /candles` (`venue`, `symbol`, `interval`, `limit`, `endTime`, `startTime`, `refreshTail`):
  oldest-first `[ms,o,h,l,c,v]` tuples (the `/api/stocks` shape) plus `X-Market-Data-Source`,
  `X-Market-Data-Refresh: not-requested|fresh|degraded` (a closed cross-deploy set, see Refresh
  verdicts), `x-market-data-tail-state`, `x-market-data-bars`. `endTime` and `startTime` take any
  positive safe integer, the same rule as the app's `/api/stocks`. A time before the stored history
  answers 200 `[]`, which ends the app's history pagers. `POST /candles/batch` and `/breadth` keep
  their 10-16 digit rule; their callers send times near now.
- Every request gets one access-log line, `[market-data] GET /candles?... → 400 (1ms)`. The
  listener is registered before routing; in a `finally` it missed every response that finished
  without awaiting, which was every validation 400. The collector redacts the query string, so the
  full URL is only in `docker logs`.
- `POST /ingest` for external producers: an invalid batch gets 400, a nonempty ingest clears a
  stale unsupported marker, and ingested extrema never move the certified resumable anchor.
- `POST /candles/batch/v2` (at most 200 symbols, 500 bars, 50,000 symbol x bar rows; a settlement
  cutoff keeps Yahoo forming rows out of "signal now") returns tails in request order, and its
  diagnostic `asOf` never truncates newer minority tails. It and `POST /candles/batch` (kept for
  older apps during service-first deploys) are read-only, private/no-store, and answer excess work
  with a retryable 429.

## Candle validation boundary

One validator (positive safe-integer timestamp, finite OHLC positive unless
`venueAllowsNonPositivePrices`, finite non-negative volume, valid envelope) drops bad bars
individually in gap-fill and backfill and is asserted again by `upsertCandles`; the 013 CHECKs
mirror it. Zero volume is valid. Rejected bars become gaps; prices are never fabricated or clamped.

## Gap-fill and live tail refresh (`services/market-data/src/gapfill.ts`)

- Coverage is boundary-based (head/tail), never interior density, so weekends do not cause
  refetch loops. A range is fetched unless a recent fetch-window row for the configured provider
  covers it; the log records certified coverage, not the request. Responses are a final Postgres
  re-read. Writes widen the contiguous `market_ingestion_state` anchor only when coverage connects;
  disjoint clusters stay cached without moving resumable progress.
- `refreshTail=true` re-fetches a rolling window spanning the stored maximum (eight days for 1d).
  Live refreshes claim one token-owned `market_fetch_windows` lease per series per 10 s bucket (a
  20 s lease recovers from a dead worker); a live provider operation is capped at 8 s.
- A read without `refreshTail` whose newest stored row is older than `min(interval,
  TAIL_STALE_CAP_MS)` before `endTime` fetches up to `endTime`. From that row when the series ends
  there, so a series that stopped is extended and its last row, perhaps an unfinished session, is
  restated. From 1 ms after it when the series stores a candle after `endTime` (`hasCandleAfter`,
  `db.ts`): that row is settled history, and the fetch can only add a session the lake lacks. Every
  chart history page is the second case, because it ends 1 ms before the first bar the chart holds
  (`TV_HISTORY_PAGE_BARS`, 120). Until 2026-12-21 the fetch started at the row in both cases, so
  each page replaced its newest bar with the provider's, alone, on whatever price basis the
  provider serves now ([Reused tickers](#reused-tickers)).

### Refresh verdicts

- `degraded`: a failed range, or one failed leg of a Yahoo/SIP hybrid. Never `fresh`. A live
  tail is `degraded` too when the boundary rejected a provider row newer than every valid one and
  the lake does not already hold that key: the tail stops short of the quote (CMI's 1W on
  2026-10-19). A key it holds from an earlier valid write (a Yahoo-only session's minute fold) is
  served as is.
- `fresh-unverified`: completed without a single bar. The window spans the stored maximum, so an
  empty live-tail answer means upstream stopped serving the series (delisted), never "market
  closed".
- `deferred`: another request held the claim, so no upstream call happened; it outranks the empty
  reading. It exists because the bucket and the SSE poll are both 10 s, so ordinary `/api/stocks`
  reads routinely lose the claim. A deferred read of a populated series waits for the owner (up to
  `liveTailFetchTimeoutMs`) so it does not serve the bar being replaced. A failed owner releases at
  once; a killed owner holds the claim until its 20 s lease expires, so each waiter spends up to
  8 s and then serves the stored rows: added latency, not an error.
- The receipt: with two or more relays on one series (app replicas, or both blue-green slots
  during the drain) one relay can lose every bucket, so a deferred refresh of a populated series
  reports `fresh-unverified` when the shared claim got no bar in three buckets. Gotcha: test bars
  (`wasWindowFetchedRecentlyWithBars`), not completions; `wasWindowFetchedRecently` reads an
  outage's zero-row completion as a fetch. An empty-series bootstrap keeps `deferred`.
- `X-Market-Data-Refresh` collapses `fresh-unverified` and `deferred` onto `fresh` because the
  separately deployed app coerces unknown tokens to `degraded`; `x-market-data-tail-state` carries
  the precise state, and `/api/stocks` echoes it (omitting it when an older lake sends none). The
  app re-dates a confirmation only when `lakeTailRefreshWasProven` accepts the verdict
  ([chart-data-loading.md](chart-data-loading.md#stock-current-tail-route-apistocks)).

## Upstream adapters (`services/market-data/src/upstream/stocks.ts`)

Ported from `app/procharts/app/api/stocks/_lib.ts`; the duplication keeps the lake independently
deployable. Transient failures (connection, body, 429, 5xx) get up to three attempts.

- **Yahoo**: 4h/8h/12h aggregate the 60m feed; retention per interval is `YAHOO_MAX_LOOKBACK_MS`
  (1m about 30 days, 5m-30m 60 days, 1h-derived about 730 days, daily and up uncapped). The hours of
  15 indices are made of 5m rows and reach back 60 days ([below](#overlapping-index-hours)). Only
  canonical empty forms mean exhaustion; a missing timestamp beside price arrays throws. Results
  carry the actual provider and proven coverage, so a retention-clamped Yahoo fallback cannot pass
  as contiguous Alpaca history. A 4h to 12h bucket keyed before the hour where Yahoo's history starts
  is left out: it can hold only its last hours. Until 2026-12-23 it was returned, and stored over a whole
  one unless SIP served the bucket (none found among ^GSPC's 547 `12h` bars with stored hours).
- **Alpaca SIP**: US `1m`-`12h` and `1d` use `feed=sip`, `adjustment=split,spin-off` (cash
  dividends excluded; split-only leaves spikes at spin-offs, HON 2021-06-02); IEX is never
  canonical (one exchange). Daily prices pass a [basis check](#sip-daily-price-basis-upstreamsip-basists)
  against Yahoo first, because some of Alpaca's adjustments are wrong or missing, and intraday bars
  [follow their days](#intraday-price-level-intraday-levelts). Yahoo owns forming rows; an Alpaca row
  replaces the tuple only once its close is `ALPACA_SIP_DELAY_MS` (15 min) old. Which days a ticker has
  depends on the end of the range asked for: on 2026-12-25 FLD's started on 2025-02-19 in a range up to that
  day, and a range that ended in September 2024 held 39 days from 2024-08-02 on. `1h`-`12h` build from `30Min` bars: hourly rows
  from the 09:30 New York open, higher intervals at Yahoo-compatible UTC-floor keys. Daily SIP
  keys sit at the 09:30 New York open; daily history before 2020-07-27
  (`ALPACA_DAILY_CANONICAL_HISTORY_START_MS`) stays Yahoo. Pre/post rows never enter a regular
  series (they build `stocks_extended` instead), and no client-side jump filter alters data.

### Extended trading hours (`stocks_extended`)

TradingView's ETH session for a US stock: one session from 04:00 to 20:00 New York (pre-market
04:00-09:30, regular, post-market 16:00-20:00), intraday only. Its daily bars are the same in both
sessions, so the venue holds `1m`-`12h` and every route (`GET /candles`, `/ingest`, the batch
routes, `backfill`) answers 400 for `1d`/`1w`/`1M` (`venueSupportsInterval`); the daily repair
CLIs walk `DAILY_SERIES_VENUES`. The batch routes refuse the venue at every interval: their
settlement cutoff (`settledCandleBatchEndTime`) follows the regular session and would end an
extended series at 16:00, and nothing reads extended hours in batches. `tradingHoursForVenue`
turns the venue into the provider's `tradingHours` argument, which `gapfill`, `backfill`,
`repair-quarantined` and the candle audit pass on.

- **One grid for both providers.** A day's extended session is 04:00 to the regular close plus
  four hours: 20:00, or 17:00 on an early-close day (`extendedTradingSession`). Every interval
  counts from 04:00 and ends at the session close (`aggregateSessionBoundCandles`): 1h bars on the
  hour (the 09:00 bar spans the open), 4h at 04/08/12/16, 8h at 04/12, 12h at 04 (to 16:00) and 16
  (to 20:00). This is TradingView's grid, measured on NASDAQ:AAPL on 2026-11-11. Yahoo and SIP must
  emit the same keys, because the live merge and the upsert replace by exact time.
- **SIP** binds bars to that session from the Alpaca calendar's regular open and close
  (`toExtendedTradingSession`; `session_open`/`session_close` are not read), so overnight prints
  stay out once US trading runs 23/5. 1h-12h build from `30Min`. A bucket settles when it or the
  session ends: the 16:00 12h bar settles at 20:00.
- **Yahoo** asks with `includePrePost=true`. 1m-30m read their own interval and 1h-12h re-bucket
  `30m` bars, because Yahoo's 60m grid restarts at every subsession (a half-hour 09:00 bar, then
  bars at :30). So without SIP, 1h-12h history reaches back 60 days, not 730
  (`clampStockHistoryStart` with `tradingHours`). Yahoo answers from the source bar holding
  `period1`, so a window cut by that retention keeps only buckets keyed from the clamped start: the
  bucket holding it would carry only its last source bars.
  `bindYahooExtendedHoursCandles` takes each day's regular close from `meta.tradingPeriods`
  ({pre, regular, post}) and keeps only rows on the source grid inside the session. That drops the
  quote row, which during pre- and post-market is stamped at the wall clock (07:40:07), flat with
  volume 0. The regular path's `regularMarketTime` tests are not used: outside regular hours that
  clock is the previous close, and the flat zero-volume 16:00 row it would drop is the first
  post-market bar. A payload from an exchange outside New York throws.
- **Volume.** Every Yahoo pre- and post-market bar has volume 0, and Yahoo skips some post-market
  stretches. The live merge therefore asks SIP for the whole window, not its newest `limit`
  buckets, so a settled key is stored from SIP and only the bars SIP has not settled
  (`ALPACA_SIP_DELAY_MS`, 15 min after they end) come from Yahoo. A forming bar the live path
  stored shows volume 0 until a later read inside the tail window, or the candle audit, rewrites it
  from SIP. A key outside `STOCK_SYMBOL_PATTERN` (Yahoo only) keeps 0 for good. The Yahoo-over-Yahoo
  `greatest(volume)` rule covers the venue's regular-session rows too.
- **Convergence.** The candle audit takes the venue's stored intraday series (migration 050), so a
  row stored from Yahoo, a bar Yahoo skipped and a pre-split row are re-read and rewritten from SIP
  as they are for `stocks`. After a split the rows outside the audited windows are found by the
  [level pass](#intraday-price-level-intraday-levelts), as in `stocks`.

### Provenance ranking

The upsert ranks whole rows `alpaca_sip` > `yahoo` > `legacy` > `external`, allows settled
same-source restatements, and never lets a Yahoo fallback downgrade a settled SIP row. Where SIP's
price basis is refused, the candle audit deletes the stored SIP row in its own transaction and
stores Yahoo's; no other writer does. Exception to the ranking:
a Yahoo restatement of a US stock's stored Yahoo intraday row keeps the larger volume, because
Yahoo re-serves NYSE and NYSE Arca minutes 15 minutes back with volume zeroed. The auditor applies
the same rule (`selectRangeSourcedCandles`).

### Dot-form keys

Keys are stored as spelled: `BRK.B` (directory, fundamentals, chart seeds) and `BRK-B` (nightly
NASDAQ Trader sweep) are separate keys and scanner rows, and only the dot key joins fundamentals.
Alpaca serves the dot form up to 1d; on Yahoo's `Not Found`, `fetchYahooCandles` and the app's
`fetchYahooChartData` retry once as `X-Y` (`X-UN` for units). Warrants and rights get no 1w/1M
(Yahoo has no history, Alpaca no weekly timeframe here).

### Reused tickers

A key is a ticker, and a ticker can pass to another company. Both providers then serve the new
holder's whole price history under it: Yahoo by name, Alpaca through its `asof` symbol mapping,
which is on by default (`fetchAlpacaCandles` sends no `asof`) and takes effect the day after the
change. TradingView does the same.

- SUPN, 2026-10-27: Indivior became "Supernus, Inc." and took the ticker of Supernus
  Pharmaceuticals. The providers serve Indivior's history under SUPN from its first trade on
  2014-12-29 (2024-12-20 closes 11.66; 2026-10-26 closes 34.56). On 2026-12-21 the lake still held
  the previous company's bars up to 2026-10-26 (close 40.77).
- The [stored-basis probe](#candle-audits) reports the change; no write path converges the
  stored series. The live tail
  restates eight days. The audit rewrites a window only where the provider's rank allows it: a
  Yahoo row never replaces a stored SIP row, so the SIP-era sessions the new holder traded only
  off-exchange (Indivior before its 2023-06-12 Nasdaq listing) stay. No path deletes a row that no
  provider serves any more (the previous company's sessions before the new holder's first trade).
- The stored series therefore mixes two companies: a step at the change, and single bars of the
  new holder wherever something refetched one session. A chart's history pages did that at every
  page boundary until 2026-12-21 (Gap-fill above).
- Repair: `docs/runbooks/reused-ticker-series-reset.sql`, owner-run. It copies the symbol's
  candles to `procharting_internal.reused_ticker_candles`, deletes them with their fetch windows
  and ingestion state for `stocks` and `stocks_extended`, and restarts the audit jobs; `backfill`
  then refills `1d`, `1w` and `1M`. It refuses a series whose newest daily bar is older than 10
  days, because a delisted symbol's stored rows are the only copy. A split is not this case: its
  rows keep their keys (`repair-candle-adjustments`).

## SIP daily bad prints (`verifySipDailyCandles`)

A SIP `1Day` bar can carry an extreme its own intraday bars never reach (SPY 2026-02-02 low
69.005). Such extremes are mostly real auction prints and Yahoo is poor on thin names, so
`resolveSipDailyExtremeClaims` refuses one only when Yahoo (scaled to SIP's basis) and SIP's
30-minute bars both miss it by more than 1%, and clamps it to SIP's intraday reach so the row
stays one provider's. If Yahoo is unreadable, SIP passes unchecked and the result is degraded; a
failed 30-minute request or a live deadline serves Yahoo's whole row instead. `unclampedSipDaily`
(`services/market-data/src/db.ts`) stops a same-source SIP update that only widens extremes from
undoing a repair, and `repair-adjustments` and the audit treat a clamped row as the provider's bar.
Not refused: bad opens or closes (the lake consistency sweep reports some), sessions Yahoo lacks,
and prints SIP's intraday bars also carry (reported as `provider_disagreement`). Gotcha: the
candle audit fetches through this path, so an unrefused bad bar matches itself and reads `healthy`.

The check runs only on a fetch, and nothing refetches a stored interior row: a chart refreshes
its last 8 days (until 2026-12-21 also each history page's newest bar, see Gap-fill), and the
audit's history walk returns to a window months later. A row stored before the check existed (SPY
2026-02-02, written 2026-08-07)
or through one of its unchecked branches therefore stayed until the lake consistency sweep began
sending each SIP daily row that sticks out of its settled week or month back through the audit
(see below).

## Days Alpaca completed later

Alpaca corrects old bars without notice, and the lake sees it only when a walk comes back. Five sessions
showed it: 2021-04-19, 2021-10-25, 2022-01-24, 2022-01-26 and 2022-03-08.

- **What was wrong.** Alpaca lacked trades of the stocks listed on the NYSE, on four of the days most of them.
  Nasdaq, NYSE Arca, NYSE American and Cboe listings were whole. On three of the days the `1Day` bar held little
  more than the opening and closing prints: BA 69,503 shares on 2021-04-19, KO on 2022-03-08 the closing print
  alone, 58.66 as open, high, low and close of a day that opened at 61.45. On 2022-01-24 it held about a third of
  the trading, two days later about two thirds.
- **How much, measured on 2026-12-25** against Yahoo's volume times price, which matches Alpaca's on other days:
  7,396 stored bars of 1,988 stocks (1,831, 1,759, 1,506, 360 and 1,940 by day), and 269 more of 107 stocks Yahoo no
  longer covers, judged by the days around. A bar counted when it held under 90% of the usual share of Yahoo's and
  its high or low was off as well, or when it held under half. High or low was off by over 0.5% in 5,448 bars and by
  over 2% in 1,549, the open by over 2% in 153 (125 of them on 2022-03-08), the close by over 1% in 30. In 266
  random and large stocks, 138 of them on the NYSE, no other session since 2020-07-27 has the fault across the
  market, and before that date every bar is Yahoo's. A stock that is not on the NYSE today counted with two such
  days or more. That left out at least eight that moved to NASDAQ later in 2021 and are short on 2021-04-19 alone:
  ACB, CCEP, EVGO, HON, LCID, PANW, SOFI and XRX.
- **When Alpaca completed them.** The walks date it, because a week or month is rebuilt from the days Alpaca
  serves at that moment. Weeks built until 2026-11-24 had the short days. By 2026-12-05 2021-04-19 was whole, and
  2022-03-08 and January 2022 for most stocks, the rest of January on 2026-12-24, and 2021-10-25 from 02:00 UTC on
  that day. On the three days of prints the half-hour bars were as empty until then (LMT's hours of 2022-03-08,
  read on 2026-11-17, are one bar), so a day could not be rebuilt from them.
- **Why the lake kept the old bars.** An audit compares a bar with Alpaca's own, so it read `healthy` as long
  as Alpaca was wrong. The [extreme check](#sip-daily-bad-prints-verifysipdailycandles) looks for prices Yahoo
  does not reach, not for missing ones. After the correction a weekly walk is back in about 25 days and a
  monthly one in 10, but a daily walk only in about three months. In between, right weeks stood beside old days.
- **Now** the [consistency sweep](#candle-audits) compares a week's volume with its days and has the days of a
  week that holds more read again, within a day of the weekly walk.
- **Stored bars.** The daily walks would have reached the five days between the end of January and the end of
  February 2027. On 2026-12-26 `docs/runbooks/2026-12-25-nyse-short-days-reread.sql` put those of 2,184 stocks first.
  The days were done after 8.5 hours, weeks and months after 17.7. The bars around the five days were compared with
  a copy from the day before, and `docs/runbooks/nyse-short-days-census.sql` counts what is left.
  - *Days.* 7,100 of the 7,665 short bars hold more volume. Of these 7,100, where Yahoo still has the stock, 95% hold
    at least 95% of its volume on the first four days. On 2022-03-08 only 80% of them reach that. Another 1,716 bars
    of the five days have new values, 1,622 of them on 2022-01-26. 63 of these more than doubled their volume, so the
    count had missed them (AES, UTZ, SST).
  - *Weeks and months,* counted where the bar and all its days are Alpaca's. Before the run 4,870 of 7,909 weeks held
    over 5% more volume than their days. Now 6 do, of four stocks (ATTOF, CNDA, IP, MSGK). Many stored weeks were
    short themselves, most of them that of 2021-10-25. Measured against the repaired days, 2,160 weeks were over 5%
    too small and 1,949 months over 1%. 86 weeks and 80 months still are.
  - *Other days.* Around the five days 104 bars of ENOV, FBIN, XPO and CIG.C moved: Alpaca's bars from before a
    spin-off or stock dividend gave way to Yahoo's adjusted ones. Further away the worker's log shows the same for 89
    days of SNX in 2020, and another factor of Yahoo's for about 640 older days of SCCO. Days further away were not
    compared bar by bar. By 18:20 UTC, with the sweep about two thirds through, the lake's own checks had closed 38
    old findings in the restarted stocks and opened one.
  - *Not reached:* the eight stocks above, which the sweep finds, and 87 bars of 35 stocks (SI, RVI, CNDA) whose
    series has a gap after the five days: the script takes only a series without one. SW follows after some days,
    because its priority ended one step too early. FRC, PXD and TWTR follow after about ten: their first window is
    empty, which ends the priority.
  - *The daily walks* started again from the day of the run. Most had stood between 1972 and 1981, so the years before
    May 1977 of up to 119 stocks (WMT, F, AXP) reach the lake about two months later.
- **Not covered.**
  - A day Alpaca has not completed. On 2026-12-26 it still served the stored bar, or its price was refused, for 467
    of the bars, 415 of them on 2022-03-08. Over half of those are closed-end funds (VKQ has 2 shares, 785,000 on
    Yahoo), the rest mostly notes, preferred shares and thinly traded stocks. About 70 more of that day are completed
    in part and hold less than 80% of Yahoo's volume (RYAM, GMED, LADR). 14 others are under 80% only because their
    volume differs from Yahoo's by a factor on every day. The sweep picks a day up after Alpaca has added enough to
    lift its week by 5%, the daily walk any change.
  - The December 26 repair left 32 stocks (including AES, ATKR and ACA) with too little volume in some weeks
    or months because Yahoo no longer supplied those periods. The history audit can now rebuild a stored SIP
    bar from verified days (see “Weeks and months left behind”). It cannot fill missing periods. LEG and AVB
    had no stored weeks or months before July 2026 at the time of the repair.
  - Intraday bars. 31 stored `1h` and `4h` series of 21 stocks (LMT, IBM, VZ, MCD, PLTR among them) hold the first
    bar alone on one to three of the days. Their own walks bring the rest, a window of 200 days at a time.
  - Single days around a merger or a change of exchange, for which Alpaca has a bar with hardly any volume: 14
    days of 5 stocks in the sample (GSK 2022-07-19 to 07-21, PGC 2025-07-30 and 07-31, VTRS, FG, NVRI).

## SIP daily price basis (`upstream/sip-basis.ts`)

Alpaca restates a stock's whole SIP history for every split and spin-off it has on record, and some
records are wrong or missing. FGL's bars before 2026-11-30 came ten times too high for a reverse
split that did not happen, ENVX's before 2026-11-13 14% too low for a spin-off the price did not
follow, and ITUB, HR, GGB, FBIN, FTV and CANG lack an adjustment. Yahoo is no referee by itself:
weeks after EMBJ's 4:1 and CAN's 1:25 split it still served the old prices, and for GP, AMTD and
FRGT it applied the October 2026 splits to 2026 only.

- **Rule** (`findTrustedDailyBasis`). Both providers quote the same price today. Walking back from
  today, the first day from which their closes differ by more than 9% for three sessions in a row is
  a changeover. The market moved once across it, and the provider at fault also jumps by the whole
  factor. The one that moves at most half as far as the other is trusted before the changeover, the
  other is not. If neither is that clear, neither is trusted. The walk goes on to older changeovers
  with the trusted one. Without one traded session both hold, neither is trusted: SIP's word alone
  proves nothing.
  - *Today's price* is the open of the running session, which Yahoo alone has. Before the open there is
    none and neither provider is trusted. Nor is SIP's own last session one, in the hours after
    midnight UTC when Yahoo drops that day: Alpaca restates a stock the evening before a split, that
    session included, whether the split is real or not. Nor are several of Yahoo's: it has followed
    IDWM over the counter since 2023, always continues itself, and its older rows are 100 times off.
  - *A spin-off only SIP applied* is not judged by the prices: SIP's older prices lower than Yahoo's by one
    factor under a split's (2:1, less the 9%). Alpaca works a spin-off's factor out from market prices of
    the day, so its prices run on smoothly whether the factor is right or not. SKYD fell from 9.27 to
    7.06 on 2026-10-14 and Alpaca multiplied every price before it by 7.07 / 9.27, where TradingView has a
    factor of 0.979 and the fall. TradingView agrees with SIP on APTV (2026-04-01) and not on SKYD, METC
    (2023-06-22) or ENVX. Neither provider is trusted then. A split's factor is fixed beforehand, so
    there smooth prices are evidence. One or two sessions that begin both histories are a listing's, and
    a bad close there is Yahoo's.
  - *One factor* means that four of five closes, over up to ten sessions before the changeover, are
    within 0.5% and half of Yahoo's price step of their median distance. The step is a cent, times every
    later reverse split: OBAI's prices move by 0.20. Where Yahoo has another company's prices they drift
    (SW before 2024-07-08, SAFE before 2023-03-31, at most seven of ten). There TradingView agrees with
    SIP, and the smoother provider stays the right one.
  - *A gap.* The provider judged smoother must not itself jump by half the factor between two of its
    own trades inside the gap. AOMC left Alpaca for 814 days and fell 90%, so over the whole gap
    Yahoo, which lacks its 1:25 split, seemed to move less; its own rows jump 23x inside.
  - *Traded* is a session with volume or a price range: Alpaca's volumes are whole numbers after
    later reverse splits, and 12,007 stored rows of traded days read 0.
  - *Where the rows end*, one or two sessions can clear SIP and never refuse it.
  - *Before Yahoo's first row* neither is trusted (`findWindowDailyBasis`). Yahoo cuts the history of a
    stock that leaves its exchange, and the sessions left can agree while SIP's older ones are wrong.
    With AIIO cut to 2026-07-17, the build of #832 took 1,470 false days as proven.
- **Result** (`judgeSipSession`). SIP's row stands where SIP is trusted or Yahoo's close agrees with
  it. Where only Yahoo is trusted, Yahoo's whole row is served, or nothing if Yahoo has none, and the
  session is listed in `StockCandleFetchResult.refusedSipTimes`. Where neither is, SIP's row is served
  with `isUnproven`. Settled weeks and months are built from the days judged this way, Yahoo's
  included, and keep SIP's rank so that they replace the ones built from false days; Yahoo's own
  period bar is no source, because it opens at an unadjusted price around later splits. One with an
  unproven day is unproven.
- **Days only Yahoo has** (`selectYahooOnlyDays`). A settled window since 2020-07-27 with any SIP day serves
  SIP's days alone: Yahoo lists days without a trade too, as flat rows, and serving them would add them to
  every thin stock. Yahoo's other days are named in `StockCandleFetchResult.yahooOnlyDays` where a day both
  have bears its price out: one Yahoo is trusted on, or one where the providers are less than a split's factor
  apart (GPUS before 2023, which Yahoo rounds to 9,000 dollars). Such a day speaks for the ones after it. For
  the ones before it Yahoo's own prices must also run on up to it: a split Yahoo invents, or applies to some
  of its days only, steps there by its factor. The candle audit compares the days the lake stores, by the
  same rules as Yahoo's other rows, and adds none (`details.yahooOnlyDays` counts them). Until 2026-12-24
  nothing compared them, and the window still counted as covered: after its 1:25 split FLD's 525 days from
  before SIP's first one kept a 25th of their price through every walk, and 128 of GPUS a fifth.
- **SIP days SIP serves no more** (`findSplitLeftDays`). SIP serves a ticker from the day its company took it,
  and the lake can hold SIP rows from before. Yahoo's row never replaces a SIP one, so a later split leaves
  them on the old price: LAB's 428 days before 2022-04-06 stayed at a 35th after its 1:35 of 2026-11-30.
  A history audit compares them with Yahoo's rows (`details.leftBehindDays`: `found` on another price,
  `replaced`). Yahoo's rows replace them only where all of this holds:
  - The days up to now, read in a second request, hold the very rows that would be written. Where one of them
    differs, Yahoo is between two states and nothing is replaced.
  - Yahoo's price agrees with SIP's from today back to SIP's first day, and Yahoo's own prices run on from there.
  - The stored open and close are both off by the splits Yahoo records since the day, in their direction.
  - The market bears out every split since the day: prices run on across it (`proveDays`). Both providers can
    apply one that did not happen. SIP's days count here too: Yahoo has none of LAB after 2026-11-18.
  - The days are one factor apart, and at least four of five days found pass. Another company's drift.

  Anything else keeps every row, and the window stays `unresolved`: CAPS is right in the lake and wrong on
  Yahoo. That includes splits below 2:1, whose factor a price can meet by chance. Until 2026-12-26 a window
  that began after 2020-07-27 passed over such days as `healthy`. Weeks and months follow their days as below
  ([Candle audits](#candle-audits)). A day Yahoo lacks as well has nothing to be compared with and stays.
- **Requests.** Where Yahoo confirms every session, nothing more is asked. Otherwise both providers are
  asked for the days from two weeks before the window up to now, because the changeover can be later
  than the window (`findWindowDailyBasis`, kept 10 minutes per stock, or until either provider
  restates the window's first day). In a window that reaches now the newest session needs no
  confirmation of its own, because Alpaca restates it only with the ones before it and those speak for
  it: Yahoo serves it hours late, and the nightly sweep would ask twice for every stock. In 100 random stocks (2026-12-22) 32 of 218 history windows and 9 of 95 live windows
  needed the second pair.
- **Writers.** Every one goes through the upsert in `db.ts`, which judges unproven prices with the
  stored series as the second witness (`selectHeldBackTimes`, the same rule).
  - *A later split.* A stretch the providers quote apart stays as unproven as before, and so does every
    price of a stock Yahoo does not hold. The batch's newest session, if proven, or the stored days
    above are on the new price, so the older stored ones jump by the factor where SIP's do not, and
    SIP's replace them, window after window down the walk.
  - *A split only Alpaca applied* jumps in SIP's rows: the stored ones stay, and gaps between them are
    not filled. So a fetch made while Yahoo is unreadable, when every SIP row is unproven, cannot undo a
    repair.
  - *A new session* enters with the stored days SIP still agrees with. Where it does not, it waits until
    it is proven, usually by Yahoo's next open, or until another session follows on a stock Yahoo says
    nothing about (`isDisputed` marks what Yahoo contradicts). Until then the chart lacks that day.
  - *An unproven week or month* follows the lake's own days where Yahoo does not hold the stock. Where
    Yahoo contradicts SIP (`isDisputed`), the lake's days can be the contested ones: FIEE's SIP days of
    2020-2023 are another instrument's beside right weeks, and the build of #832 would have
    overwritten 150 of them at its next weekly walk. Those are judged against the stored weeks, like
    days, but by their closes, because a split or a fall can come inside a period.
  - *A step the size of a spin-off's* needs Yahoo as a witness. An unproven price stays out where it would
    lower the stored one by less than a split's factor and Yahoo is still on the stored one (`yahooClose`)
    or could not be asked. So does the first price to change where Yahoo has cut the history before it and
    the days it still has did not move. The older ones of the batch stay out as well, and so do the newer
    ones up to the next stored day SIP agrees with. The build of #833 took SKYD's 298 days, 61 weeks and
    13 months. A later event both providers applied moves the contested days: Yahoo has left the stored
    price too (COSM). Of a warrant or a right Yahoo serves the last quote and no history (217 of 558
    sampled stocks): there SIP's word is the only one, and stands.
  - *Yahoo's rows from before SIP's* have no second provider. Yahoo recorded a 1:100 split of BFLR on
    2026-12-18 that did not happen and multiplied its older prices by 100, and the build of #833 wrote
    1,110 days from before SIP's first one (2021-12-28). Yahoo's days, weeks and months stay out where
    they would jump by a split's factor beside stored ones that do not. After a real split the newer ones
    have moved first. A smaller factor is not judged: a thin stock moves as far between two trades, and
    AKRBF and ARAFF would have lost a real one.
  - *The last word on them* is Yahoo's own (`hasInventedYahooSplit`). The stored rows can be the wrong
    witness: GPUS and ZYLM keep some at an old price that no provider serves any more. So before the audit
    leaves such rows out it asks for Yahoo's days since then, one request. After a split that did not
    happen they step by its factor on its day; after a real one they run on, and the rows are written. A
    split whose day has not traded is not borne out yet. Without an answer the window stays unresolved.
  - *The open of a week or month* can move without its close: SIP's of SKYD's week of 2026-10-12, Yahoo's
    of BFLR's December 2026. The close of the period before it decides, as the batch leaves it.

  The audit does not count what was held back (`heldBackTimes`) as a defect. It alone replaces a row by
  one of lower rank: for a refused session it keeps a stored SIP row whose close is within 9% of
  Yahoo's and swaps any other for Yahoo's, before the rest of its batch is judged. `repair-adjustments`
  treats an unproven row as unavailable. When Alpaca corrects a record, its rows agree again and replace
  Yahoo's.
- **Evidence, 2026-12-22.** 490 stored series held 284 changeovers, and one provider was clearly
  smoother in nine of ten. In 15 of the 16 checked against TradingView, its prices were the smoother
  provider's (ADEA's were neither's). A real move close to the factor misleads the rule, such as a
  stock that halves on the day of a 1:2 split only one provider applied: over the 736 splits and
  spin-offs Yahoo lists since 2010 for 1,700 stocks, the market's own move that day would have done so
  once (AVZO, a 69% fall).
- **Evidence, 2026-12-23**, the build of #833 against this one.
  - 71 ordinary stocks with staged faults, real audits: a split Yahoo invents put 5,798 days, 1,341 weeks
    and 337 months off their price, now 28 days (4 stocks that trade a few times a month). A spin-off SIP
    invents on a day the price really falls: 82,706 days and none. Splits and spin-offs both providers
    know end right on both.
  - 196 real splits since June 2026, production's rows put back to the day of the split: no stock ends
    worse, five end better (HUBC by 169 days, GCAND by 340 weeks).
  - 630 of the flagged stocks with staged events: invented ones end worse on none. Real ones end worse on
    AGSS, MHPC and FLLLF, which trade rarely or at fractions of a cent, and on NTZ and RYET, whose
    history Yahoo has cut to days after the event.
  - Production's rows of 637 stocks: the same right days, and no stock with fewer right weeks or months.
  - Of 1,972 stocks, Yahoo records 57 events under 2:1 since August 2020, and SIP alone applied four (AMC,
    APTV, METC, SKYD).
- **Not covered.**
  - A real spin-off or a 3:2 split only SIP has (APTV): the stored days keep the old price until Yahoo
    follows, and the probe reports the stock as disputed. METC is stored at SIP's prices, 25% below
    TradingView's before 2023-06-22.
  - A spin-off SIP invents on a warrant or a right, worth half the price or more on any stock, or one
    only Yahoo invents: the older prices are overwritten, since 2026-12-24 also those of the days only
    Yahoo has beside SIP days.
  - Days only Yahoo has, after a split: those before a step of a split's size in Yahoo's own prices (a thin
    stock that moved that far between two sessions), and those after SIP's last day where the providers are
    a split's factor apart on it (a stock that left its exchange before the split; BURU has one such day).
    They keep the old price, and the probe reports them as unrepaired.
  - A later split or spin-off of both providers moves a contested stretch to SIP's prices (SKYD's after
    its next one), its months not where the step beside them is unclear.
  - A stock whose history Yahoo cuts at the moment of a small event: a real one leaves the older days on
    the old price, and a chart page that ends on the last day before an invented one takes SIP's price.
  - Once Yahoo has cut a stock such as SKYD, the probe reads its contested days as off, restarts the walks
    twice for nothing and ends as unrepaired. The runbook says to leave it.
  - A day the lake lacks right before a contested fall stays missing.
  - A split Yahoo invents for a stock without a trade since, or one SIP does not hold where the days
    before it are stored again before it first trades: Yahoo's word stands.
  - While Yahoo invents a split, the running week or month keeps its last bar until it ends (BFLR's
    December 2026).
  - A stock that moves by half a split between two trades can make a real split look invented (AGSS at
    $0.0001 to $0.0005). Its older days then keep the old price.
  - A disagreement under 9% (a small spin-off or stock dividend), where SIP stands. Small ones that add
    up (CBSH's yearly 5%) end as unproven.
  - Unproven days behind a data gap of years, after a later split: no stored day beside them shows the
    jump (AVZO, FIEE, GORO, AOMC, FLYT). They keep the old price and are reported as unrepaired.
  - Older days of a stock Yahoo has cut, after a later split, where the step beside them is not clear: a
    small factor beside a large move (AMZE at 5:4), or 14 days without a trade at the end of a walk's
    window (AMTD, NIVF). The probe reports them and walks the stock again every week, which moves the
    second kind as the windows slide.
  - Weeks and months of a stock Yahoo has cut: months where the price fell by more than half in the month
    of the split (MOBX, AXG, GDHG), and SIP weeks older than a Yahoo week that stayed on the old price
    (SGLY). Right weeks beside contested days do not move with the next split (FIEE, BSFC).
  - Unproven days the lake does not store and has no stored day among to compare with (an older chart
    page of a new series while Yahoo is unreadable): stored as Alpaca sends them until the next walk.
  - A wrong factor that equals the one Yahoo lacks: both providers then quote the same wrong price.
  - A refused session Yahoo has no row for: a wrong stored price stays, because no audit deletes a row
    without a replacement.
  - Yahoo's rows before 2020-07-27, where SIP has none: if Yahoo has not applied a split there, the
    chart keeps a step at that date (EMBJ, CAN).

## Days from before a listing (`upstream/sip-listing.ts`, `pre-listing.ts`)

Of some stocks Alpaca's daily bars begin on its own first session, 2020-07-27, and not with the first
trade: one repeated price with volume 0 on every session up to the listing. DV had 185 such days at 36.90
before it opened at 35 on 2021-04-21. They outrank Yahoo's rows, no path deletes a stored one, and the
listing's week and month were built from them (DV's April 2021 opened at 36.90).

A listed stock that did not trade has the same rows, so their shape decides nothing. Only the days an
answer of SIP's begins with, before the first session with a trade, are judged (`judgeUntradedDays`), and
only where they repeat one price. SIP's and Yahoo's whole histories are read for that when the oldest SIP
row of an answer has no trade, and kept for ten minutes per symbol. A session with a trade always stays.

**The rows and the whole history are two answers of Alpaca's, and either can be incomplete.** So the
whole history has to hold exactly the answer's days up to the first trade: the same sessions, price and
absence of a trade. Where it does not, those days are left out and the result is degraded, so that it is
asked again. A kept history that does not match is read again at once, and one that does not match is never
kept.

| Yahoo's whole history | The days, where SIP's two answers agree |
| --- | --- |
| Its first trade date and its first bar are on one day after the last untraded one, up to SIP's first trade | Left out of every fetch, the days behind a week or month included |
| It has a bar, a first trade date or a listed session without prices on or before the last untraded day | Kept: a listing from before SIP, a reused ticker, a gap of SIP's |
| It begins later, names no day or another one, or has nothing | Marked with `listing`; the lake decides |
| No answer | Left out, and the result is degraded |

- **The lake decides** (`omitPreListingDays`, in gap-fill, backfill and the audit) because Yahoo cuts the
  history of a stock that leaves its exchange, and the first trade date with it: DV's reads 2026-07-17. The
  days are left out where the lake's `1d`, `1w` and `1M` all begin at the listing, on a day SIP's history allows;
  the weeks and months are the periods Yahoo served before the cut. A series that is missing or holds
  anything older keeps the days. The audit's `details.preListingDays` counts what was left out.
- **A walk waits** (`unresolved`) at a window whose first days Alpaca's two answers keep telling apart. That can
  last: for some tickers Alpaca's days depend on where the range ends (FLD, LAB). Its trades are stored all the same.
- **A walk steps past** a window that holds nothing but such days, still stored
  (`provider-empty-for-stored-history`); the empty window below it settles the series.
- **`repair-quarantined`** fetches by itself and does not ask the lake. It must not read what the clean-up script moved:
  #854 leaves such rows out, so it has to be deployed before the script runs.
- **Not decided, so stored as before:** a stock whose history Yahoo has cut and the lake does not hold; one
  that has not traded on SIP yet; days at more than one price; a stock whose answer begins with a trade.
- **Stored days stay.** DV's are taken out by `docs/runbooks/2026-12-26-dv-pre-listing-days.sql`. FGL, DDC,
  AXG and BITI held such days on 2026-12-23 as well (3,166 together). Flat days after a delisting (GPMT,
  AATC) are another case and are not judged.
- Why Alpaca serves these days is not known, and its answer about DV was not recorded: the tests build it from the
  rows the lake stored.

## Intraday price level (`intraday-level.ts`)

Alpaca multiplies a session's intraday bars by the same split and spin-off records as its daily bar, so
a wrong or missing record is in both: FGL's first half-hour bar of 2026-11-25 and its day open at 6.218,
ten times too high. The days are [checked](#sip-daily-price-basis-upstreamsip-basists) and the bars follow
them. Yahoo is asked for days only, because it keeps 60 days of 5m bars and 730 of hourly ones.

- **Fetch** (`fetchSipCandles`, `upstream/stocks.ts`). A request for SIP bars that reaches a settled
  session also judges the stock's days since 2020-07-27 with the daily rule: the daily history of both
  providers, Alpaca's with its calendar, kept for 10 minutes per stock. The bars of a session whose SIP
  price is refused or not proven are not among `candles` but in `StockCandleFetchResult.contested`, beside
  SIP's own daily row.
  A caller that ignores them stores nothing rather than a wrong price: `repair-adjustments` reports
  them as unavailable. Without SIP's days its bars are not used.
- **Without Yahoo's answer** every session is contested. Only those pass whose stored day is on SIP's
  price, or whose split the stored days show. The others stay out and the result is degraded: the lake keeps
  the bars it has, as it does its days, and an audit asks again. Yahoo gets half of the caller's time, so one
  that hangs does not cost SIP's bars, and is not asked again about the stock for a minute.
- **Level** (`levelContestedSessions`: gap-fill, backfill, candle audit). A contested session goes on the
  price of a daily bar:
  - *refused*: the stored day where it is on Yahoo's price, otherwise Yahoo's;
  - *not proven*: the stored day. After a step as large as a split's it is SIP's where a daily write of
    these days would take SIP's (`selectHeldBackTimes`): the stored days around it show which of the two
    jumped. A smaller step shows nothing;
  - *none*, where the lake lacks the day and a daily write would hold it back, or Yahoo has no row for a
    refused one: the bars stay out, as the day does (`details.sessionsWithoutDay` of an audit, with
    `sessions-without-day` as the reason where the window holds nothing else).

  Prices are multiplied by the ratio of that day's close to SIP's daily close, volume by the ratio of the
  two volumes: a split moves the volume, a spin-off leaves it. The bars' own last close is no measure,
  because the closing auction can be far from the last trade.
- **A proven session is never scaled**, whatever the lake stores for its day. After a real split the
  stored day keeps the old price until a walk reaches it, and SIP's bars are on the new one at once. So a
  difference between the stored day and SIP's does not say which of them is wrong; the daily verdict does.
- **Stored bars** (`services/data-quality/src/intraday-level.ts`). They are left behind when the days
  move: an intraday history walk takes one window every few days. The worker compares a stock's stored
  sessions with its daily bars, without a request, and audits only the stretches that are off again
  (`auditCandleSeries` with a `window` of 200 days at most, `DATA_QUALITY_INTRADAY_LEVEL_SPACING_MS` apart).
  The audit decides the price, so beside days that are the ones left behind it changes nothing. What stays
  off is an open `intraday_level_mismatch`.
  - *When* (`levelNextStocks` in `worker.ts`, a turn every 5 minutes, `DATA_QUALITY_INTRADAY_LEVEL_MS`):
    the stocks whose days an audit has moved since the last turn, the charted ones at most once an hour,
    and the next one of a pass over all 294, whose position is the `intraday-level` row of
    `data_quality_leases`.
  - *Brakes.* A window that another write overtakes, or whose audit throws, is tried three times. A series
    ends at the first window without an answer. One stock's failed comparison or audit costs its own series
    only. After a check that repaired nothing, a charted stock waits a day.
  - *Cost.* The bars of a stock lie apart on disk: one comparison reads about 190 blocks that are rarely in
    memory. All stocks took 28 seconds on 2026-12-23 while the blocks were cached, and 2 to 45 seconds
    *each* from production's disk in market hours. That is why no pass goes through all of them at once,
    and why each series has its own statement: a series of 1,611 sessions took 4 seconds with the disk 98%
    busy, of the 45 a statement may.
  - A session is off when its first and its last SIP bar are more than 9% from the day's open and close by
    one factor, or when one of the two reaches more than 9% outside the day's low to high.
    - The close alone is no measure: after a closing auction it was that far from the last trade in 164 of
      624,970 sessions on 2026-12-23. The day's range holds the auction and every trade.
    - The range finds what the factor misses. An auction hid AAOG's session of 2026-11-30, 50 times too low,
      and of the one after it only the first bars were: a request that begins in the middle of a session
      moves the bars after it and leaves the ones before.
    - Together they name the same 2,738 of 181,274 stored sessions of 77 stocks as a comparison of every bar,
      and none that is right. That one would read about a fifth more blocks in a pass, and twice as many for
      the longest `1m` series. Of right sessions scaled by 15% or more they name 99.98%, by 10% at least 99.4%.
    - Not seen: bars that are off in the middle of a session only. The newest finished day waits until the next
      one has closed, a Friday until Monday evening: until the night its row can be the one a chart stored
      before the close.
  - The day must have traded: Alpaca repeats a price without volume after a stock has left its exchange
    (TAIT, AATC). Bars of Yahoo's and `legacy` rows are not compared.
  - *Bars no provider serves.* Yahoo left a bar at the close of a short day (470 series on 2026-11-27,
    [no longer stored](#yahoo-intraday-live-quotes)), and leaves single minutes SIP shows no trade in.
    After a split nothing moves them. An intraday audit
    moves such a bar to `market_candles_quarantine` where it is a split's factor or more from SIP's nearest
    bar of the session (`findStrayTimes`). It is the only audit that takes out a row without a
    replacement.
- **Evidence, 2026-12-23**, this build against the one before, on production's rows with Alpaca from a
  stand-in and Yahoo's own days.
  - The 37 splits and spin-offs Yahoo lists since 2020 for the stocks with intraday bars, the lake put back
    to the day of the event, with a Yahoo that has the event and one that does not yet: no bar ends off its
    day (3,878 sessions before), and the bars move in the first audit, before the days do.
  - 355 splits and spin-offs only Alpaca has, invented on 45 stocks, 865,275 sessions: every bar ends with
    its day. In two of them, on AACOW, a warrant Yahoo has no history of, the days themselves take the
    invented price, as before. All 40 replayed on the build before ended wrong.
  - 60 real and 60 false events on stocks Yahoo has no history of: the bars end with their days in all but
    one, where the bars are right and the days are the ones left behind.
  - 36 of the real splits on their own day, the bars moved and the days not yet, with Yahoo unreadable: no
    session goes back to the old price. Of 36 splits only SIP has, with Yahoo unreadable, four end on
    SIP's price: their factor is under 9%, which nothing judges.
  - 77 stocks as they are, 181,009 sessions: nothing changes, but WDC's `4h` bars follow its days to
    Yahoo's price (11% up before 2025-02-24, SanDisk's spin-off).
  - Alpaca's own bars of FGL, ENVX and ITUB carry its daily factor exactly.
- **Evidence, 2026-12-24, in production**, compared with TradingView by hand.
  - None of the 154,711 stored bars of AAOG, AAOX, ABTS, SKYD, FGL, ENVX and ITUB reaches more than 1.9% outside
    its day's low to high. FGL's, ENVX's and ITUB's were stored that morning, by the first charts of them.
  - ENVX's hours around its event close within 0.5% of TradingView's, AAOG's around its 1:50 split within 2.3%
    and FGL's within 3%. The last two trade little, and TradingView's hours hold a part of the trades (0.7 of
    9.3 million shares in SKYD's first hour of 2026-10-08). ITUB's days are within 0.1%, ABTS's day of
    2022-09-29 is the same.
  - SKYD's hours before 2026-10-14 are 2.1% above TradingView's, as its days are: neither provider has
    TradingView's factor of 0.979 ([above](#sip-daily-price-basis-upstreamsip-basists)).
  - WDC's stored days and `4h` bars before 2025-02-24 are 10% below TradingView's (46.81 beside 51.92 on
    2025-02-21). They are Alpaca's; TradingView has Yahoo's price, which the daily rule trusts. The stored-basis
    probe had not come to WDC yet. Expected, not seen: it restarts the walk of the days, and the bars follow.
- **Not covered.**
  - Everything the daily rule leaves open: the bars go with the days. A 3:2 split or a real spin-off only
    SIP has keeps the old price until Yahoo follows (AAON's with a late Yahoo, APTV).
  - Yahoo's own intraday bars, of stocks Alpaca does not serve and while Alpaca fails: a split Yahoo
    invents is in them.
  - `legacy` rows, up to 16% below the days in 2020 because they are adjusted for dividends. The history
    walks put SIP's bars over those of LMT and VSH in `30m`, `8h` and `12h` from the newest down, and until
    one is through, the bars below its cursor stay low. The ones at a time SIP has no bar for stay
    ([Known gaps](#known-gaps-and-open-items)).
  - Alpaca restates a stock at any time, and a verdict is up to 10 minutes old: bars stored in between are
    on the wrong price until the next read of the same window or the next pass.
  - A day the lake holds only as Yahoo's running bar, because its settled row was held back the evening
    before a split: the bars of that one session follow it. The settled day comes with the next open,
    and the next pass moves the bars.
  - Another company's bars under the same ticker, where SIP's old days are that company's and the lake's
    are not (AVZO, which has no intraday bars): each session goes on the price of its day and keeps the
    other company's moves. Where Yahoo has the other company's (SW, SAFE), SIP is proven.
  - A difference under 9%, as for the days.

## Yahoo intraday live quotes

- Active Yahoo `1m`-`60m` payloads end with a flat, zero-volume quote keyed at
  `meta.regularMarketTime`. Kept, each poll would add a flat row that displaces real history and
  feeds false samples to indicators, scans, backtests and exports. `omitYahooIntradayLiveQuote`
  drops it only when flat, `volume === 0`, and keyed exactly at `regularMarketTime` or (once the
  quote clock has passed it) at a declared session end outside every session.
- **Early closes** (`omitYahooEarlyCloseRows`). On a short day Yahoo ends every intraday chart of a US
  stock with a row keyed at the close, 13:00 New York, also months later: the closing auction as a flat
  bar, with or without its volume, or the first bar of the post-market. SIP has no regular bar there, so
  nothing replaced it. No shape tells it from a candle. The rule drops every row from the end of a session
  Yahoo declares shorter than 6.5 hours (`meta.tradingPeriods`) to the end of that New York date, for
  listings on New York time of type `EQUITY` or `ETF`. `4h` to `12h` are built from the hourly rows it
  leaves; before, a stock without a trade in the last hours got a whole bar out of the row at the close
  (ACCS `4h`, 2025-07-03 12:00, flat, volume 0). `stocks_extended` is parsed without it: there the 13:00
  bar is a post-market bar like the others.
  - *Checked on 2026-12-23* on 407 charts of US stocks and funds, 275,000 rows: 236 go, every one keyed at
    an early close, and no other row changes. Yahoo declares every session, also in a window of two years.
    At the close of a full day it lists nothing but the live quote above.
  - *Left alone.* Futures and DX-Y.NYB (26 series in the lake): Yahoo declares the stock session for them on
    such a day, but they trade on and the 13:00 bar is real. US stock indices: below. Exchanges elsewhere, which get the same
    row on their own short days (Toronto, London, Hong Kong): the lake has intraday bars of one such
    stock, 005935.KS.
  - *The 60m chart has two forms.* On the evening of a short day the half hour from 12:30 has its own row, and
    the one at 13:00 holds what came after the close. By the next morning the 12:30 row is null and only the one at
    13:00 is left. Read every half hour from the close of 2026-12-24 on: AAPL changed between 01:56Z and 02:26Z,
    `^GSPC` between 02:26Z and 02:56Z. `^GSPC`'s later row is the two as one, volumes added. AAPL's is not: it has
    the range of the 12:30 row, another close (345.15; the two rows had closed at 345.74 and 345.90) and volume 0.
    No answer had both rows with everything in the second.
  - *The last half hour of a stock.* In the later form the two cannot be taken apart, so the row goes as a whole.
    SIP serves the half hour from 13:15 on; if it does not answer, a `1h` series first read in that form ends at
    11:30. Stocks only Yahoo serves keep the 12:30 row for good (9 of 9 that traded in it on 2026-11-27), because
    Yahoo has no post-market prices for them.
  - *US stock indices* (`mergeYahooEarlyCloseIndexRows`). An index is still computed from the last prints after
    13:00, so its 13:00 row is a real bar up to `30m`, and TradingView has the same one (`SP:SPX`, 2026-11-27, `5m`:
    7301.62 to 7297.49). On `1m` its bars of 13:01 and 13:02 move as well. Yahoo lists no minute after 13:00, with
    `includePrePost` neither, so the last `1m` close of that day is 0.69 (`^GSPC`) and 2.73 points (`^DJI`) off the
    day's. On `1h` TradingView has one bar, keyed 12:30, with the prices of both rows (`SP:SPX` and
    `DJ:DJI`, 2026-12-24). The rule makes that bar out of either form, so the next morning's read replaces the
    evening's bar. `4h` to `12h` do not change: both times lie in the same bar. It has a list of symbols (`^GSPC`,
    `^DJI`, `^IXIC`, `^NDX`, `^RUT`, `^NYA`, `^SOX`, `^MID`), because DX-Y.NYB has the same instrument type, time zone
    and declared session. In the later form the prices do not depend on the window asked for, the volume does (606
    or 36 million). On the evening a window from after 12:30 gives a bar without the prices before it, which is
    dropped because it starts before the window. TradingView also draws flat bars after the last print (13:30 on
    `1h`), which Yahoo does not serve.
  - *`^VIX`* trades until 13:15 on a short day. Its last hour starts at 12:30, as TradingView's does
    ([Overlapping index hours](#overlapping-index-hours)).
  - *Stored index hours.* Releases before #841 stored the 13:00 row of both forms, those up to #846 the evening's,
    and nothing takes a stored bar away when a later answer lacks it. `^GSPC` and `^DJI` had 13 such bars, on seven
    short days since 2024-11-29, three of them beside a 12:30 bar. Since 2026-12-25, 20:47Z, there is one 12:30 bar
    for each, made by `docs/runbooks/2026-12-24-early-close-index-hour-rekey.sql`; the 16 old bars are in
    `market_candles_quarantine`. `^GSPC`'s of 2025-07-03 still has the volume it was stored with, the whole day's.
    The [history walk](#candle-audits) writes Yahoo's when it reads that day again. No other index with this
    session had a `1h` series.
  - *Not observed:* the evening form of the six other indices.
  - *Stored bars* from before the rule are in `market_candles_quarantine` since 2026-12-24, 14:17Z, moved by
    `docs/runbooks/2026-12-23-early-close-bars-quarantine.sql`: 497 at or after 13:00 and 68 `4h` to `12h` bars
    made of nothing else, of 162 stocks. 31 `8h` and `12h`
    bars of nine busy stocks hold trading as well and stay: their close is up to 0.47% off, and AAPL's `8h`
    bar of 2025-07-03 has a low 5% under the day's. SIP's bars replace them when the
    [history walks](#candle-audits) of those intervals pass these days.
- **Read filter** (`canonicalCandlePredicate`, `services/market-data/src/db.ts`): for `1m`-`1h`,
  every persisted-candle selector hides flat zero-volume Yahoo/legacy rows off the phases of the
  series' non-flat Yahoo/legacy rows, before ordering and pagination. It fails open when no such
  row exists, never classifies `external` or `alpaca_sip`, and is `true` for `1d`, `1w` and `1M`.
  A flat row on a known phase stays visible even beside a proven artifact (ambiguous provenance).
- **Migration 025** applies the same rule to stored rows (deletions logged to
  `market_candles_intraday_quote_audit`) and runs only after the canonicalizing service is ready.
  Ambiguous `poll_cluster` rows are restored and never freshly deleted; restores are conflict-safe.
  It is the only file of the `post-market-data` phase, so it runs again only when it is edited or a
  deploy is forced (`PROCHARTS_FORCE_DEPLOY`, `PROCHARTS_SUPABASE_MIGRATIONS=force`).
  `repair-terminal-quotes` removes stored session-end rows (see Repair CLIs).

## Overlapping index hours

Some indices have 60m rows at Yahoo that also hold the last prices before their key, on every day. `^VIX`'s row of
10:00 New York has the prices from 09:30 to 11:00, the next one those from 10:30 to 12:00. The lake stored them as
they were. `OVERLAPPING_HOUR_OPEN_CLOCKS` (`services/market-data/src/upstream/stocks.ts`) lists these indices with the
times their bars count from.

- **Rule.** Their `1h` to `12h` bars are made of Yahoo's 5m rows. The hours count from the day's opens, and the next open
  cuts an hour off: `^VIX` has 03:15 to 09:15 for the night session and 09:30 to 15:30 for the
  day, the yields 08:20 to 14:20, the others 09:30 to 15:30. On a short day `^VIX` ends at 13:15, inside the hour of
  12:30. These are TradingView's times, compared for `^VIX`, `^TNX` and `^VVIX`. `^OMXC25` has two bars a day, 09:30 and
  10:30: Yahoo has only the last 95 minutes of Copenhagen's session. `4h` to `12h` keep their UTC keys, and only their
  content changes.
- **Which.** `^VIX`, `^TNX`, `^TYX`, `^FVX`, `^IRX` and `^OMXC25`, which the app offers, and Cboe's volatility indices
  (`^VIX1D`, `^VIX9D`, `^VIX3M`, `^VIX6M`, `^VVIX`, `^VXN`, `^VXD`, `^OVX`, `^GVZ`), which the symbol search finds. The
  other 80 Yahoo symbols the app offers with intraday data are right.
  - It is a list, because neither the exchange nor the instrument type tells: `^OEX`, `^XSP` and `^VXSLV` are right, on
    the exchange of `^VVIX`.
  - Not on it, but with the same defect: `^OMXH25`, `^OMXN40`, `^COR1M`, `^COR3M`, `^VXEEM`, `^VXAPL`, `^VXAZN`,
    `^VXGOG`, `^VXGS` and `^VXIBM`. The app does not offer them. Before one is offered, compare its 60m rows with the
    twelve 5m rows of each hour.
- **60 days.** Yahoo keeps 5m rows for 60 days and 60m rows for 730. Older hours are not made of the 60m rows: each right
  bar would be overwritten by a wide one once it is that old, and `^VIX` would get bars at both times. A window from
  before the 60 days is empty for chart reads, backfills and [history walks](#candle-audits) (`yahooSourceInterval`),
  and a series read for the first time starts 60 days back.
- **Evidence** (2026-12-26, Yahoo's charts since 2026-10-28).
  - 492 of `^VIX`'s 577 hourly rows hold the half hour before, in 46 it changes nothing, and the 39 of 16:00 are right.
    The yields' rows hold 20 minutes more on some days and 50 on others. The 5m rows add up to each of `^VIX`'s 3,257
    15m and 30m rows.
  - Compared by hand with TradingView: the 64 `1h` bars of `^VIX` on five days, one of them in summer time, have its
    times. Their prices are within 0.03, on 2026-10-30 within 0.09 (opens, one print apart). The old ones were off by up
    to 1.80. `^TNX` has 18 of its 21 bars on three days, within 0.005; for the other three, on 2026-12-24, Yahoo has no
    rows. `^VVIX` has all seven of 2026-12-23, within 0.06.
- **Stored bars.** Of these series production has `1h` to `12h` bars of `^VIX` and of the four yields, since autumn 2024.
  - *Since 2026-10-28 they are right.* The yields' hours and all `4h` to `12h` bars have the same keys as before, and the
    history walks corrected them in place. `^VIX`'s hours have other times, and so have the yields' on a short day,
    which Yahoo starts at 10:30. `docs/runbooks/2026-12-26-overlapping-index-hours.sql` moved those 611 old bars to
    `market_candles_quarantine` on 2026-12-26, 15:16Z, after the walks had stored the new ones. In that order, because a
    read cannot fill the 60 days once they are taken out: it starts at the newest stored bar, and a chart that polls puts
    the last few back at once. Tried that way round on a local lake, 58 days were missing and the read said `fresh`.
  - *`^VIX` at both times.* On the evenings of 2026-11-20 and 2026-12-18 Yahoo served the day session's rows at half past,
    with the same defect. The lake stored them beside those of the full hour, on 97 days since 2026-07-16. Since
    2026-10-28 (24 days) the walk has corrected them in place. Elsewhere such a bar only looks like a new one: before the
    window of the walk, and in an hour Yahoo has no 5m rows for, where the walk is `repaired` and complete and the old
    bar stays. So the script counts only bars inside that window, and it moves nothing of a series that has more bars
    at the new times than Yahoo served (`checked` of the job).
  - *Older ones stay.* Their closes are right. `^VIX`'s opens are off by 1.3% on average, 40% of its highs are too high
    and 32% of its lows too low, by 1.2 and 1.4%; the yields are off by a tenth of that. Old and new meet on one day,
    where the old bars end and the new ones begin. Before it `^VIX`'s hours are keyed on the full hour, and on the 73 days
    from 2026-07-16 to 2026-10-27 at half past as well: a `1h` chart shows both there. No fetch writes there.
  - *What Yahoo still has of them.* A 60m request that ends at half past returns the hour up to there as its last row,
    also for old days. 18 such hours of three recent days equal its 30m rows, and three of 2025-06-17 TradingView's bars
    within a cent. That is one request per bar, and it reaches neither the last hour of a day nor TradingView's night
    hours. Not built.
- **Below an hour.** Yahoo's shorter rows do not overlap, but some start at other times than TradingView's bars. It keys
  `^VIX`'s night session 03:00, 03:30 to 09:00 on `30m`, though the first price is from 03:15, and a yield's short day
  10:30, 10:45 and so on, though those of all other days count from 08:20. Where an open lies between two of Yahoo's rows
  like that, the bars are made of 5m rows as well (`findBarOpenClocks`).
  - *Which.* `^VIX` on `30m`: 03:15, 03:45 to 09:15 at night, the last one a quarter of an hour. The four yields on `15m`
    and `30m`: on a short day 10:20, 10:35 and 10:20, 10:50. From 09:30 on, and on a yield's full day, they are Yahoo's
    own rows again. `^VIX`'s `15m`, everybody's `5m` and `1m`, and the ten indices that open at 09:30 fit as they are.
  - *Reach.* Unchanged: Yahoo keeps 5m, 15m and 30m rows for the same 60 days.
  - *Evidence* (2026-12-26). All 1,111 `30m` rows of `^VIX` since 2026-10-28 equal their own 5m rows. Compared by hand with
    TradingView: 96 of 96 `30m` bars of `^VIX` on four days, one of them in summer time, within 0.03, on 2026-10-30 within
    0.09 (44 of 96 before). `^TNX` has 30 of its 40 `30m` bars on three days and 22 of 31 `15m` bars, within 0.005; for the
    others Yahoo has no rows.
  - *Other symbols, not changed.* Of the 81 other Yahoo symbols the app offers with intraday data, `CC=F` and `^ATX` have
    all their bars at other times than TradingView: Yahoo counts from 04:30 and 08:55, TradingView from the open at 04:45
    and 09:00 (`30m`, 2026-12-23). `KC=F` and `^TA125.TA` get their first price after Yahoo's first key as well and have not
    been compared. `DX-Y.NYB` does too and fits.
  - *Stored bars.* On 2026-12-26 production had `30m` bars of `^VIX` since 2026-07-23, and `15m` and `30m` ones of the
    yields. The new bars replace none of the old ones, so after the deploy a chart draws both, as soon as an audit or a new
    night session has stored the first. `docs/runbooks/2026-12-26-index-bars-at-old-times.sql` queues the nine history
    walks and moves old bars to `market_candles_quarantine`, but only those that `scripts/verify-index-bars-at-old-times.mjs`
    has verified, and only while the bars it compared are unchanged. It copies first, takes out what it has copied, and never
    overwrites a backup.
  - *Why new bars at both times are not enough.* Take `^VIX` on 2026-12-23 without Yahoo's rows from 04:00 to 04:25. The new
    bars of 03:45 and 04:15 are there, made of the rows beside the hole, with lows of 17.20 and 17.25. The old bar of 04:00
    has 17.15. A comparison of the new bars with Yahoo's rows passes, because both lack the same prices. So the check looks
    for each old bar in the rows of its own time: they have to give the same bar, or be complete with its range inside the
    new ones. On 2026-12-26 that held for 719 of 726 old bars within Yahoo's 60 days.
  - *Two quotes of `^VIX`.* Closing quotes of 2026-09-18 and 2026-09-23 are stored as `30m` bars of 16:15.
    `canonicalCandlePredicate` hides a flat bar at a minute where the series has no real one. With the new night bars a
    quarter past is a minute like any other, and both would show up, so the script moves them too.
  - *Older night bars stay.* Those of `^VIX` from before the 60 days keep Yahoo's times: 896 on 2026-12-26, from before
    2026-10-28, and 13 more for every trading day until the script runs. Each holds the right prices, from its own time on,
    and nothing can make the others: Yahoo's 5m rows do not reach there, and the lake has no `5m` or `15m` bars of `^VIX`. A
    day has one kind or the other. Only where the 60 days start inside a night session, the last old bar and the first new
    one share a quarter of an hour.
  - *The last bar of a yield's short day.* Yahoo's charts end it with a row of 14:00 and do not agree on what comes after
    14:05. On 2026-12-24 `^TNX` ends at 5.030 on 5m, at 5.034 on 30m, and the day closed at 5.028. `15m` to `12h` all go by the
    5m row now. Seven of the 13 stored bars of 14:00 have such later prints. Those stay, beside the new bar of 13:50.
- **Not as on TradingView.** `^VIX`'s older night bars on `30m` (above). On a short day TradingView has a
  yield's bars from 08:20 to 14:20, Yahoo only rows from 10:30 to 14:00. On 2026-11-26, a holiday with the night session
  alone, Yahoo has bars and TradingView none (14 such days in two years).

## Yahoo daily keying

`parseYahooCandles` applies these to `1d` in order: `omitYahooTerminalLiveQuote`,
`realignYahooDailyLiveQuote`, the weekend filter, `omitYahooNextSessionDailyRow`. Stored daily
rows have no read-side filter; they depend on this chain and on `repair-daily`.

- The terminal-quote drop must precede the realign, which would otherwise put the quote on the
  session open, indistinguishable from a real untraded session (Yahoo publishes those as flat
  zero-volume rows at the open; no repair may delete them).
- The realign re-keys a forming day keyed at `regularMarketTime` to
  `currentTradingPeriod.regular.start`, failing closed on bad metadata. A New York listing with a
  09:30 period whose row is from an earlier session (thin names) gets 09:30 on the row's own date;
  any other earlier-session row is dropped.
- Yahoo keys a single-session window at the quote clock until its evening restatement
  (00:30Z-02:00Z) and a multi-session window at the open. Yahoo widens `period1` to whole days, so
  the nightly sweep's window holds the previous session too.
- From about 00:00Z (measured under EDT; Yahoo's `post` period also ends then) until the
  restatement, the session that just closed has no valid row for most symbols, and
  `parseYahooCandles` drops it. The sweep takes that session from SIP (see Backfill and scheduled
  maintenance).
- No New York weekend bars (`isWeekendKeyForNewYorkListing`; futures reopen Sunday 18:00; New York
  only, Tadawul trades Sundays) and no next-session evening rows
  (`isNextSessionTimeForNewYorkPeriod`: a midnight New York period with the quote clock at or past
  18:00); `repair-evening-daily` restores rows stored that way. Both rules rest on weekday
  payloads; a Sunday-evening payload is not captured yet (todo.md).

## Forming daily bar recovery (`recoverFormingDailyCandle`)

Yahoo publishes the running session as a null placeholder, so without recovery the last candle at
the bell is yesterday's. From the open until SIP settles the session (close plus 15 minutes;
Yahoo's meta still names the session after the close; a New York midnight period such as GC=F
keeps its evening guard judged at the period's end), recovery folds Yahoo's 1m bars into the row at
`currentTradingPeriod.regular.start` (volume is a floor) and rebuilds a session row with invalid
OHLCV; a failure marks the result degraded so the old tail is not confirmed fresh. No prints
means no bar; Yahoo's filled daily row, and later the settled SIP row, supersede it. No ticker
allowlist; bounded by `FORMING_CANDLE_RECOVERY_TIMEOUT_MS` (2.5 s). Evidence:
`docs/verification/opening-bell-candle-audit.md`.

Only charted symbols get a forming row this way (the candle audit skips a stock's unsettled
session, see [Candle audits](#candle-audits)). For the rest, the scanner folds its own 15-minute
delayed TradingView bar into daily reads and never writes it here
([scanner-engine.md](scanner-engine.md#session-bars)). Writing it here as `external` was rejected:
a session held by half the venue becomes one the data-quality census expects of every series.

## Weekly and monthly candles

- **Sources**: Yahoo `1wk`/`1mo`, calendar-canonicalized. Settled periods of a New York stock with
  Alpaca access are rebuilt from SIP dailies (`rebuildSettledPeriodsFromSip`, same path and
  bad-print check as 1d), keyed at New York midnight of the first date, stored as `alpaca_sip`:
  Yahoo's period bar can be wrong while its dailies are right (SPY and others open the week of
  2024-09-02 at an unadjusted close), and neither a refetch nor a Yahoo-path repair fixes it.
- Yahoo's bar stays for periods before 2020-07-27 and July 2020, the forming period, periods not
  wholly SIP-covered, symbols without Alpaca access, non-New-York listings, and periods holding a
  session the SIP check disputes (a rebuild would copy a wrong 1D into a right 1W). The disputed
  case holds only while Yahoo is on SIP's price basis there. The period is rebuilt from SIP when
  one session's Yahoo and SIP closes, or the bar's close and the last SIP close, differ by more
  than 1% and a cent.
  A split one provider has not applied puts every price of Yahoo's bar on another basis (DHY's
  week of 2026-04-27 read 1.76 beside 17.6 dailies).
- A failed daily leg rebuilds nothing, keeps stored rebuilt bars, and degrades the result. It runs
  after the period request and forming recovery on the caller's remaining `timeoutMs` less 0.5 s
  (skipped under 1 s), so a slow Alpaca leg costs the rebuild, never the forming bar. Stored
  history converges via data-quality history mode (`DATA_QUALITY_HISTORY_RECHECK_MS`).
- **A month's last quote** (`omitYahooRepeatedMonthQuote`). Yahoo adds the last quote to a `1mo` answer as a
  row of its own, also for a stock that has stopped trading. Once it is over a week older than the current
  session the month's row normally holds that session, and the quote is dropped: its range can be in the price
  from before a split (FOTB's of 2026-12-11 read 250 to 258, beside days of 24.5 to 27.74 after its 10:1).
  A month that is impossible with the quote keeps it, because only that gets it rebuilt from the lake's days:
  NXTC's December row stayed on the price from before a 1:3 split, and the quote's close alone was on the new
  one.
- **Canonicalization** (`canonicalizePeriodCandles`) collapses Yahoo's forming period (settled part
  plus a row at `regularMarketTime`) by exchange calendar: last snapshot per local day, days merged
  per period, earliest provider timestamp kept so settled history is never re-keyed. Periods
  anchor to Monday or the 1st, never `floor(time / INTERVAL_MS)`. `getLakeCandles` re-applies it
  on read because `POST /ingest` accepts arbitrary timestamps.
- **A quote already in the week** (`omitRepeatedQuoteVolume`, `1w` only). During a session Yahoo's week row ends
  the day before and the quote row is today, so their volumes add up. After it Yahoo puts the day into the week
  row and still sends the quote: SPY's week of 2026-12-21 came to 182.8M shares instead of 154.8M. Outside the
  regular session the lake asks for Yahoo's `1d` rows (one request, at most 2.5 s) and leaves the quote's volume
  out only when Yahoo's days have one traded row for every date from Monday to the quote's, the week row is exactly
  their sum, and the quote has the last one's volume (Yahoo rounds a listed day to hundreds). With a day missing the
  sum proves nothing: four days of 100 shares without Wednesday are 300, as many as a week that ends on Wednesday.
  Anything else is added as before: a day missing or without volume, a holiday before the quote's day (it looks like
  a missing day), a thin stock's quote with another volume, a failed request. It reads and changes no price, so a quote
  that makes a period impossible still gets it rebuilt. A proof is remembered while Yahoo sends the same two
  volumes at the same quote time, anything else is asked again after ten minutes, and a failed request at the next
  poll. A stored forming week keeps the larger volume, so one answer without a proof leaves the doubled volume
  there until the week settles. `1M` is not covered: no monthly answer with a proven repeat was
  captured.
- **Request start** (`yahooPeriod1`): a `1wk` request's `period1` is the UTC Monday at or before
  the start, never before 1970-01-05. If `period1`'s UTC date falls from Jan 1 up to that year's
  first Monday (`period1=0` included), Yahoo keys every row on Jan 1's weekday, and each row
  aggregates seven days from that weekday: 2016-01-01..03 give Friday rows, 1970 gives Thursday
  rows, and ^N225 does the same at 2026-01-04 15:00Z. The extra week this returns is keyed before
  the start and is filtered out. `1mo` rows are always keyed on the 1st, so `1mo` keeps the start.
- **Year-start listings** (`readYearStartListingWeek`):
  - Yahoo grids a `1wk` response from the later of `period1` and `meta.firstTradeDate`. A listing
    whose first trade falls in a year-start partial week therefore gets the Jan 1 grid from any
    `period1` up to it, a Monday one included.
  - ABBV (2013-01-02) gets Tuesday rows through 2026 and ^DJI (1992-01-02) Wednesday rows. So do
    the January buffer ETFs, and names whose Yahoo history starts 1980-01-02 (LUV, PEG, UNP).
  - The weeks from the year's first Monday come from a second request starting there. The listing
    week comes from its `1d` bars, keyed at its New York Monday, as Yahoo keys any other listing
    week (DHY 1998-07-27). No `1wk` request returns it: ABBV's 2013-01-01 row is Wed 01-02..Mon
    01-07 whatever `period2` is.
  - A failed extra request fails the fetch. The stored damage and its repair are in todo.md
    (`docs/runbooks/2026-10-19-yahoo-1wk-year-start-repair.sql`).
- **Forming period recovery** (`recoverFormingPeriodCandles`): the running week or month is also a
  null placeholder. While the session is open and today's row is missing, recovery rebuilds the
  period from Yahoo `1d` under one 2.5 s deadline; a failure costs only the forming bar.
- **Impossible forming period** (`rebuildRejectedFormingPeriod`): Yahoo's day row can open at the
  opening print with a high from later prints (CMI 2026-10-19: O 536.15, H 535.495; its 09:30
  minute reached 536.59). On a period's first session the `1wk`/`1mo` row is that row and its open
  stays the period's open, so the boundary rejected the period all week and the series ended on the
  previous one. When the merged current-period row is impossible, the period is rebuilt from
  `fetchStockCandlesForPersistence` `1d` (SIP for settled days, Yahoo or its minute fold today),
  asked from a whole period back, so it agrees with the 1D series. It is written only when whole: every day valid, the last trade's
  day present, and every session Yahoo's daily response lists up to it covered. The listed keys
  (`listedTimes`) include null placeholders, which the parsed rows drop without trace, and a period
  key on a weekend or holiday (a month's 1st, Labor Day's Monday) says nothing about sessions.
  Otherwise nothing is written and the result is degraded; a failed SIP leg on a whole period
  writes it and still reports degraded. It
  ignores Yahoo's session meta (so it works after the close and on weekends) and runs on what is
  left of `timeoutMs` less the settled rebuild's 1.5 s, at most 4 s, skipped under 1 s. A period
  whose merged row is valid makes no extra request. Each poll of an affected series repeats the
  rebuild until Yahoo's row turns valid or the period settles.

### East of UTC and the UTC period index

Index 024 buckets by UTC while canonicalization uses the exchange calendar, so a non-stock eastern
anchor write deletes the series' rows in the next UTC period except on its last day. `stocks` is
excluded (no eastern anchors; a thin symbol keyed at its last trade can land on a month's last
day). The same "key plus one day" test marks a non-stock eastern anchor as forming for the upsert
merge and the auditor. Gap: London, Dublin and Lisbon put two periods in one UTC period at the
spring switch; they fold into the earlier key (March absorbs April, the last GMT week absorbs the
first BST week), are replaced outright on every write while forming, and their tail audits report
`repaired` when the close moves. The fix is index 024 bucketing by exchange calendar (todo.md).

### Persistence rules (`upsertCandles`, `1w`/`1M`)

- Under one transaction and a per-series advisory lock, stale in-period rows are deleted so a
  moved key restates instead of doubling.
- A row is rejected only for a lower-ranked provider or a later key inside the current Yahoo
  week/month; the rest of the batch persists.
- At an exact key, forming fields merge: high and volume take the larger, low the smaller, open and
  close the latest. Merged, high, low and volume converge in any write order; open and close come from the
  last accepted write the lock serializes, and a refused candle changes nothing. Rejecting on a
  regressive-looking field would freeze the forming bar for the period (Yahoo restates opens), and
  gating close on volume fails the same way because the collapse sums days. A poorer snapshot is
  not a write and fires no triggers.
- A stock's forming bar that reaches more than 9% past both the answer and the lake's days of the period is
  cut back to them before the merge (`trimOutdatedForming`). A split inside the period puts those two on the
  new price and leaves the stored range on the old one. On 2026-12-24 the December candle of 115 stocks that
  had split held an old price, FLD's a low of 0.15 beside days of 3.75 and more, and until then it stayed to
  the end of the period.
  - The days only bear the stored prices out and add none, because until the walks after a split have
    rewritten them they are the ones on the old price. The next answer after that repairs the bar, whether a
    chart or a tail audit asks; that audit reads `healthy` with `changed: 1`.
  - A day without a trade bears out nothing. Alpaca repeats a stock's last exchange price after it left (3.61
    for SBDS, beside trades of 1.085 to 1.975).
  - The merge stays for everything else: an answer can hold Monday alone. Replayed through the whole fetch
    path on 2026-12-24, 147 of 1,032 running bars of volatile stocks came nearer to their days.
  - A session that neither the answer nor the days hold is cut as well, until an answer holds it again. Here
    the order of the writes counts. TGHL's December low of 0.1202 goes this way: Yahoo withdrew the days from
    2026-12-11 on, and the lake has none after that one.
  - Not covered: a running bar that is wrong in Yahoo's own answer, because Yahoo has not applied the split
    (CAN, TTMX), adds a quote from the days before it (BOLD), or sends the quote of the month's first session
    in place of the month (SST); a factor under 9%; volume alone.
- The auditor's reread is one-sided: stored high, low and volume that contain the provider's
  verify. Historical Yahoo corrections are unrestricted. Callers inside a transaction (quarantine
  restoration) use the in-transaction entry point. Migration 023 records only the duplicate set it
  found, so ledgerless replays cannot delete a later-restored candle.

## Repair CLIs

Defaults differ: `repair-adjustments`, `repair-weekend-daily`, `repair-evening-daily` and
`repair-terminal-quotes` print a plan unless `--apply`; `repair-daily` and `repair-period` write
unless `--dry-run`; `repair-quarantined` always writes. The image has only `dist/`: run
`node dist/services/market-data/src/<name>.js`. Runbook: `services/market-data/README.md`.

- `repair-candle-adjustments` (`repair-adjustments`): re-fetches stored SIP keys after an
  adjustment-policy fix (`--symbols=`, `--intervals=`); it never inserts or deletes. `--apply`
  requires a new `--audit-file=PATH`; misses and conflicts exit nonzero. Deploy the corrected
  provider first. Intraday bars of a [contested session](#intraday-price-level-intraday-levelts) count
  as misses.
- `repair-daily-candles` (`repair-daily`, `--venue=V`): re-keys daily rows off the session phase
  and merges orphans; it fails closed per series and reports a `skipped` total, so zero planned
  mutations is not a clean lake. A writing run replans each series under a table lock and reports
  that plan, which can differ from the `--dry-run` preview. Forex orphans are deleted, never
  re-keyed (Yahoo keys FX only at London midnight Monday-Friday; a per-series calendar would learn
  DX-Y.NYB's stray Sunday).
- `repair-weekend-daily-candles` (`repair-weekend-daily`): deletes stored New York weekend `1d`
  rows after re-proving each against Yahoo.
- `repair-evening-daily-candles` (`repair-evening-daily`, `--venue=V`): restores a New York
  midnight `1d` row holding the next session's evening (GC=F 2026-09-28) from a futures contract
  proven to match the continuous series. Under `stocks` only `=F` symbols are read.
- `repair-period-candles` (`repair-period`) refetches and re-canonicalizes the `1w`/`1M` periods
  023 touched; `repair-quarantined-candles` (`repair-quarantined`) restores a 013 key only from a
  valid provider bar at that key. It leaves out what a clean-up script moved, whose reason ends in
  `, source <provider>`: no provider has a bar to put back, and a run takes the oldest 1,000 rows.
- `repair-terminal-quotes`: deletes stored Yahoo/legacy `1m`-`1h` and `4h` session-end live-quote
  rows (see Yahoo intraday live quotes) on confirmed US exchanges, only at an exact Alpaca calendar
  close outside all regular sessions. A `4h` bar starts at a close only on full summer days
  (20:00Z), `8h` and `12h` bars never do; `--symbols=` and `--intervals=` narrow it. For a hundred
  symbols and all intervals PostgreSQL can read the whole table: `--explain` plans the tool's own
  read and fails unless an index narrows it by interval. `--apply` requires a new
  `--audit-file=PATH`. Numerics compare as `float8send` bytes; a text or numeric comparison brings
  back spurious conflict skips. Concurrent rewrites are preserved; delete triggers advance source
  revisions and queue scanner snapshot refreshes.

Stored-data caveats: correctly keyed legacy daily rows can hold old forming-session OHLCV beyond
the eight-day tail correction, so repair must re-fetch full tuples
(`docs/qa/daily-candle-divergence-2026-09-06.md`). There is no symbol-wide adjustment gate: it
would make daily charts wait on every interval's repair. A replacement must prove cold-rollout
chart availability and scanner/backtest coverage (`docs/qa/stock-chart-recovery-2026-09-08.md`).

## App integration

- The app's lake client, `/api/stocks` with its Redis snapshot envelope, and the SSE relay:
  [chart-data-loading.md](chart-data-loading.md#stock-current-tail-route-apistocks).
- `lakeVenueForSymbol` (`app/procharts/lib/market-data.ts`): seed catalog
  (`app/procharts/lib/marketCatalog.ts`) first, then `^` means `indices`, else `stocks`; shape
  cannot decide (`GC=F`, `ZN=F`, `DX-Y.NYB`). Deriving it from the symbol keeps the route, SSE
  stream, MCP bridge and Redis snapshot cache on one partition.

## Configuration

- Lake: `LIVE_TAIL_FETCH_TIMEOUT_MS` (default and max 8,000), `TAIL_REFRESH_BUCKET_MS` (default and
  max 10,000), `TAIL_REFRESH_LEASE_MS` (20,000), `TAIL_STALE_CAP_MS` (4 h; a tail is stale after
  `min(intervalMs, cap)`). SIP credentials: `ALPACA_API_KEY`/`ALPACA_API_KEY_ID` and
  `ALPACA_SECRET_KEY`/`ALPACA_API_SECRET_KEY`.
- App: `MARKET_DATA_URL`, `MARKET_DATA_TIMEOUT_MS`.

## Backfill and scheduled maintenance

- `services/market-data/src/backfill.ts` (`--symbols`/`--symbols-file`, `--from`, `--to`) walks
  five-year windows back, resumes from `market_ingestion_state`, and writes through
  `upsertCandles`, so the same validation and provenance rules apply. It records Yahoo's
  `first_trade_time` with the candles of each response ([listing inception
  marker](#listing-inception-marker)). `--tail-only=1`
  (`TAIL_ONLY=1`) skips older history: at most `MAX_WINDOWS` recent windows, or one window of at
  most 500 bars for a new series. Gotcha: `backfillSeries` takes an injectable `now` because
  retention is measured from the present; backfill tests must pin it.
- `services/market-data/scripts/backfill-us-market.sh` is the `flock`ed, resumable runner over the
  NASDAQ Trader directory (`services/market-data/scripts/fetch-us-symbols.mjs`): `VENUE`,
  `INTERVALS` (all 11, sequential), `REFRESH=0|1`, `TAIL_ONLY`, `MAX_WINDOWS`, `MIN_FREE_GB`,
  `USE_ALPACA=1` (credentials from `PROCHARTS_ENV_FILE`), `TO` (an ISO UTC end passed as
  `backfill.ts --to`; default now). Exit 0 complete, 10 partial series
  failures, others fatal; a build that exits 10 is reported as 2 so it cannot pass as partial.
  Universe intraday runs need `ALLOW_LARGE_BACKFILL=1`; universe-wide intraday, weekly and monthly
  maintenance needs a capacity-approved producer.
- `BUILD_IMAGE=0` reuses the deployed image (`MARKET_DATA_IMAGE` or the running lake container's;
  production pins an immutable GHCR `sha-` tag), avoiding daily VM build-cache growth, and refuses
  to run without one, since the compose default `procharting-market-data:local` can be stale.
- `.github/workflows/market-data-daily-tail.yml` ("Maintain Daily Market Data") is the only
  scheduled candle sweep: `1d`, dispatched at 21:30 UTC weekdays by a timer on VM 104, with the
  cron as a fallback that GitHub starts late (00:54Z-21:02Z the next day, measured over the 30
  runs before 2026-12-09) and a session guard that skips a run after the night's refresh
  succeeded, and while the New York session is open ends the fetch window 1 ms before that day's
  09:30 open (`TO`, `--to`) so no forming stock bar is stored
  ([deploy-and-infra.md](deploy-and-infra.md#daily-tail-dispatch)),
  `TAIL_ONLY=1`, `MAX_WINDOWS=1`, `BUILD_IMAGE=0`, `USE_ALPACA=1`, `SLEEP_MS=400`, a 2 GiB disk
  floor, over `stocks`, `forex`, `commodities`, `bonds` (not `indices`). It shares the
  `procharts-vm-deploy` concurrency group and runs up to 360 minutes (the stocks leg takes about
  2.5 h), so a deploy can queue behind it. Status 10 does not fail the job (warrants, units and
  rights Yahoo cannot serve keep stocks at 10).
  - **Retry.** A first attempt that fails, such as one the daily 08:00 Asia/Jerusalem VM reboot cancels, is re-run
    once by `market-data-daily-tail-retry.yml`; see
    [deploy-and-infra.md](deploy-and-infra.md#daily-tail-retry).
  - **Why SIP.** It is the only source of unviewed stocks' daily bars, and so of the scanner's.
    From about 00:00Z until Yahoo restates the day (00:30Z-02:00Z, varying by night) Yahoo has
    no valid row for the session that just closed, and `recoverFormingDailyCandle` stops once SIP
    settles the session (close plus 15 minutes). A Yahoo-only sweep therefore left most of the universe one session behind every night,
    and a Friday miss lasted the weekend. `backfill.ts` fetches through
    `fetchStockCandlesForPersistence`: at the live edge it takes the settled SIP bar (from close
    plus 15 minutes) beside Yahoo's rows and keeps Yahoo's row where SIP has none. Tail-cursor
    comparisons use the provider that fetch reports (Yahoo at the live edge), not the credentialed
    mode.
  - **Alpaca budget.** About one Data API bars request per stock, paced by `SLEEP_MS` to roughly
    85 a minute so the live lake and data-quality keep room under the Basic plan's 200 historical
    calls a minute. Each stock also makes one Trading API calendar request, expected (not
    confirmed) to count against a separate limit.
  - **Audit.** It then runs `services/market-data/scripts/audit-tail-freshness.sh` with
    `AUDIT_MAX_SESSIONS_BEHIND=1`: after the close every bellwether must hold the settled session.
    It also fails when the newest bar is older than five days. The script's default of 2 is for a
    run while a session is open, when an unviewed symbol lacks the forming bar.
  - Otherwise freshness is request-driven plus the data-quality auditor's cadence. The session
    census cannot see a session fewer than half the venue holds, so it does not catch a sweep that
    missed the day for most symbols.

## Listing inception marker

Stored history is not listing history. A series starts at its first writer's depth (the
data-quality tail audit about 8 days, the SSE relay 16, a chart cold read about 480 bars, the
nightly bootstrap 500), and only data-quality history mode or a manual backfill deepens it. Nor is
`oldest_time` the first stored candle: it is the contiguous anchor, and 655 of 3,559 stock `1d`
series under A-B hold older candles below it (2026-11-14). Migration 053 adds three nullable
`market_ingestion_state` columns, outside the `market_fetch_windows` cooldown cache:

- `first_trade_time`: Yahoo's `meta.firstTradeDate` (epoch ms, negative before 1970) from a daily
  response, carried through the SIP merges that keep Yahoo as the reference. `backfill.ts` (so the
  nightly sweep, for stocks) and the audit's coverage receipt (stocks and indices) write it after
  the candles of that response, only when it changed. Gap-fill does not: it is the live path, and
  those two reach every series.
- `history_start_time` and `history_start_verified_at`: the first stored candle, written by history
  mode when a `1d` window is empty at the provider and in storage and that candle lies in the window
  the walk verified on its previous step. A first candle below the empty window is a cluster the
  provider does not serve. One above the window above was stored after the walk passed its dates,
  perhaps from a later depth than the listing. Daily only, because intraday windows are too short to
  tell a listing's start from a pause. Even an empty 819-day window proves only that Yahoo's daily
  endpoint has nothing older, not that no price is older: a run of null daily bars can be longer
  (SGTSF: 2,021 days, 2019-02-13 to 2024-08-26), and below a thin listing's late daily coverage
  Yahoo's monthly endpoint still serves trades (IHRPF: monthly bars from 2022-11, daily from
  2026-01-02). The reader contract below checks for those. Each boundary pass rewrites it, so it
  follows the current first candle. Since #727 each history step records the candle its window
  vouches for (`details.markableFirstTime`): the provider's first valid row there, when nothing is
  stored before it and no invalid row with a price precedes it. A stock's window reaching below
  SIP's first daily session vouches for a SIP-era first row only when Yahoo serves rows in it (Yahoo
  serves LEG only from 2026-07-17). The next step, if its window is empty at the provider and in
  storage (or holds only no-trade placeholders, volume 0 and a zero price), marks exactly that
  candle, and only while it is still the series' first stored one. A window the provider answers
  empty over stored rows is stepped past unverified and vouches for nothing.
- Both are UPDATEs of an existing row. An insert would create a state row with null bounds, which
  discovery and the scanner inventory read as a series.

Yahoo's claim is not the first bar Yahoo serves. In a random sample of 60 stock `1d` series
(2026-11-14), 50 first stored candles equal `firstTradeDate` and STXK is 24 hours earlier. ELMES
claims 1972, yet Yahoo serves no bar from 2019 to 2024-08-20. DBCCD and PIIIW claim dates after
candles the lake stores. Six are stored shallower than their listing: their walk is in progress or
stuck.

**Reader contract.** A series' stored history *reaches inception* when its first stored candle
equals `history_start_time`, or lies within one day of `first_trade_time` on either side, and no
`1w` or `1M` bar with volume that the lake holds traded before that candle. Read the
first stored candle with a primary-key probe (`order by time limit 1`), never `oldest_time`, and
the period bars with probes bounded by it (`selectFirstTradedPeriodBars`, `listing-inception.ts`).

- Older weekly or monthly trades outrank both markers. Yahoo serves them below the first daily bar
  it serves and below the first trade it claims (EMETD and SPQS have a first trade that agrees with
  their daily start, and earlier weekly or monthly trades). A bar with no volume is a placeholder
  and counts for nothing.
- Traded before it (`periodBarsPredateDaily`) means a weekly bar keyed seven days or more before the
  candle, or a monthly bar from an earlier month. A weekly bar's trades lie before its key plus
  seven days, whatever weekday the key is: the lake keys weeks at local Monday midnight (Sunday in
  New York for an exchange east of it), weeks on Yahoo's 1 January grid at the year's first weekday
  (#655; the stored rows still await repair), and a thin name's anchorless rows at its last trade
  (AIIOW). An ISO-week comparison would misread the grid. Months differ in length, and a thin
  listing's monthly bar is keyed at its lone print (HYPAF, 2026-08-17 20:00Z), so months compare as
  calendar months, in New York's calendar after moving the bar's key one day on and the candle's key
  12 hours on. Bars are keyed at local midnight on the month's first day (^KS11's December 1996 bar
  at 30 November 15:00Z) and daily candles at the session's local open, so the moved keys land on
  the month's first day (or the day after) and on the session's own date, for every exchange from
  UTC-6 to UTC+13.
- Other forms counted on the same rows: a 31-day margin for months misses SHLFF (one print on
  2026-08-25, daily bars from 2026-09-22), and a plain New York calendar flags ^KS11 and BTC-USD
  (keyed at 00:00Z). Known misses: a monthly print keyed on a month's last day when the daily
  history starts in the next month, a non-US daily candle keyed at local midnight on a month's first
  day, and a weekly row keyed at its last trade (an anchorless thin name's) less than seven days
  before the candle, unless that trade falls in an earlier month.
- On 2026-11-17 the check flagged 169 of the 14,510 daily rows at `FROMLISTING` 1 (read-only), all
  with a verified start: 163 whose Yahoo first trade is years earlier (SGTSF, PXSTF, MBAY, IHRPF)
  and 6 whose first trade agrees (EMETD, SPQS, PNXPF, HYPAF, JXADF, SHLFF). No index.
- A series that reaches inception and has no stored candle at or before a window's opening instant
  is younger than the window: ineligible, excluded and disclosed.
- Any other series without such a candle is *incomplete*: never deepened, stale, without either
  marker, with a stale `history_start_time` (it no longer equals the first stored candle), or with
  weekly or monthly trades older than its daily history.
- `All`, and a VWAP period that opens at or before the first stored candle, are complete only for
  a series that reaches inception. A listing older than the lake's first storable candle
  (`time > 0`; ^GSPC lists in 1928) never reaches it.

**Scanner.** The scanner applies the contract to price windows (New high, New low, Price range) and
All-time levels ([scanner-engine.md](scanner-engine.md#price-extremes-and-performance-columns)) and
to anchored VWAP ([indicators.md](indicators.md#scanner-vwap-filter)). Each daily snapshot row
stores the answer as `FROMLISTING`: 1 when its history reaches inception, 0 when the lake has not
proven it yet, -1 when it never can (negative `first_trade_time`). A row whose weekly or monthly
bars trade earlier than its daily history stays at 0, for good once the walk verified its start,
because Yahoo's daily endpoint has nothing older. Scans count it incomplete, so a strict All-time
scan refuses while it is a candidate; whether to disclose it instead, as a -1 row is, is open in
todo.md. The snapshot reads the period bars of the series a marker proves when it computes a daily,
weekly or monthly row. A `1w` or `1M` candle write queues only that row, so a daily row sees older
period bars at its next refresh (a new daily candle or a marker change). A marker write changes no
candle, so the `market_candles` triggers (021) do not fire for it. Migration 054's trigger on
`market_ingestion_state` queues only the symbol's `1d` snapshot when a stock or index `1d` marker
value changes: one row, so it cannot wait on the scanner's batch delete in a lock cycle. The
snapshot worker queues the `1w` and `1M` rows. Before a daily recompute it reads each symbol's
stored `FROMLISTING` and whether that row's VWAP waits on lake history (`selectStoredFromListing`).
When either differs from the new row, or the old row lacks the key, it queues that symbol's weekly
and monthly series that have a `market_ingestion_state` row (`enqueueListingDependents`). That also
covers a daily history deepened by candle writes, which changes no marker, and a walk that verifies
a start older period bars disprove, which moves only the wait marks: the answer stays 0, and the
daily endpoint will add nothing.

**Population.** No backfill script. `first_trade_time` fills on the first nightly sweep (stocks) and
the tail audits (indices). On 2026-11-14 the `1d` history walks of 4,332 of the 4,435 stock series
whose first stored candle is under 600 days old were already below that candle, and no walk had
finished a cycle (most cursors were at 1995-1997). They get `history_start_time` on their next
cycle's boundary pass. Until then `first_trade_time` covers the series whose first candle matches
Yahoo's claim. Walks that are stuck (2,093) or never started (196) verify nothing until they move.
#727 unstuck them (`docs/runbooks/data-quality.md`, "Stuck or never-started history walks") and
`docs/runbooks/2026-11-15-history-walk-restart.sql` restarts, with priority, the walk of every
stock whose scanner row has no stored candle at the 52W opening, so step 1 deepens a shallow
series and step 2 marks a young one.

Yahoo's own claim is wrong for a cluster of long-listed symbols: on 2026-11-15 it listed LEG, AVB,
EQR, QRVO, WBD, PSKY, DBRG, BBBY, CCO, LXP and BZH from 2026-07-17 and served none of their earlier
bars, so `first_trade_time` holds 2026-07-17 for them (40 of the first 1,731 values).

## Data-quality service (`services/data-quality`)

Private worker on port 8095 (`/status`, issue history, Prometheus metrics), deployed by both the
VM and Kubernetes release paths. The whole-table counts behind `/status` and the `/metrics` open
issue gauge are read at most every 5 minutes and reused in between (`/status.readAt` gives the
read time); worker state is always live. Config and rollback: `services/data-quality/README.md`. Diagnosing
a gap or scanner readiness message: `docs/runbooks/data-quality.md`. Scanner audits (Auto Trend
Lines and S/R Vol completion, source revisions, missing snapshots, algorithms, fundamentals) run
where the revision moved, plus a whole-inventory pass that alone can prove recovery; see
[scanner-engine.md](scanner-engine.md).

### Candle audits

- Discovery (`discoverAuditJobs`) admits only the venues `data_quality_jobs` allows (037, and
  `stocks_extended` from 050): a row of any other venue in a discovery batch would fail the jobs
  CHECK and stop discovery for every later symbol. An extended-hours series gets intraday jobs
  only. Each pass (every 5 minutes, `worker.ts`) reads the five-table instrument union once and
  inserts jobs 100 instruments at a time, pacing after each batch that inserted rows; an instrument
  that appears mid-pass is picked up by the next pass. Paging the union with a cursor re-sorted all
  of it for each of ~255 pages per pass (28,598 s of database time in 2.8 days, 2026-12-08). Its audit fetches extended hours, counts a Yahoo row as forming until SIP's delay has
  passed, and applies the Yahoo-over-Yahoo volume rule as for `stocks`.
  A pass reads only the instruments that lack a job (`INCOMPLETE_INSTRUMENTS_SQL`: the series the
  insert would want, anti-joined to the job count per series), so a seeded universe costs one read
  instead of ~255 inserts that added 276 rows in 204k calls. Once per
  `DATA_QUALITY_DISCOVERY_FULL_PASS_MS` (default a day, `discovery-full` lease) a pass inserts for
  every instrument and logs `discovery_probe_missed` when it adds rows; `1` makes every pass a full
  pass, except while an interrupted one still holds the lease (up to an hour).
- Migration 037 adds series revisions, scanner `source_revision`, token-owned jobs, incidents and
  leases; its triggers precede the inventory bootstrap. The scanner reads the revision before the
  candles, so a racing write leaves its snapshot detectably stale. The bootstrap seeds revision 0
  (what an absent row reads as); seeding 1 would restate every snapshot.
- Jobs cover `1d`, `1w`, `1M` for the five venues, shorter intervals only where the series exists
  (unless `DATA_QUALITY_ALLOW_LARGE_BACKFILL=1`). Crypto is not covered, and the worker does not
  derive the scanner's two-hour snapshots.
- Provider windows compare OHLCV exactly under `SET LOCAL extra_float_digits = 3` (otherwise
  Supabase may return 15 digits and an exact match reads as a discrepancy). Fixes go through
  canonical persistence with revision fencing; forming-bar changes are not incidents; provider
  absence is not proof of completeness. The one exception is the [listing inception
  marker](#listing-inception-marker): an empty `1d` history window right below the window that holds
  the first stored candle marks that candle as the provider's first bar.
- A `stocks` `1d` row for a session that has not settled (`settledCandleBatchEndTime`: 16:15 New
  York, the close plus the SIP delay) is neither compared nor written, in tail and history mode;
  `details.unsettledSkipped` counts it. Stored, Yahoo's forming row kept the audit's moment until
  the nightly sweep, and /scanner folds its session bar only onto a series without that session
  ([scanner-engine.md](scanner-engine.md#session-bars)). The `market_fetch_windows` receipt ends
  1 ms before the skipped row, so a non-tail gap-fill that needs the session still fetches it, and
  `market_ingestion_state.newest_time` stays on the last settled session. A response holding only
  unsettled rows (a listing's first day, a thin name served as one row) is `healthy` with reason
  `only-unsettled-candles` and records no receipt. Indices keep persisting the row: they take no
  session bar, and the New York cutoff would hold back an eastern index's settled day. A charted
  stock's forming row is kept current by the live path alone.
- History walks (#727): a settled history row the provider serves invalid is reported
  (`provider-invalid-candles`, issue kind `provider_invalid_candles`) and passed, unless invalid
  rows are over half the window or the lake stores a row at that time; the tail keeps retrying
  it. A window the provider answers empty over stored rows is asked again twice within the
  step, then stepped past unverified. A serialization failure is retried twice before the step
  is deferred. The history turn claims prioritized walks first and fills the batch from the
  ordinary queue: discovery gives a new daily walk a day of `priority_until`, an operator can
  restart chosen walks with it, and it ends when a step passes below the series' stored history
  or the cycle ends.
- **SIP bars beside Yahoo's answer** (`isKeptSipBar`). The answer can hold Yahoo's row for a day, week or
  month the lake has from SIP: SIP does not serve the day in that range, or the period is not built from
  SIP's days today. The upsert keeps SIP's bar. Where both open and close on one price basis, the audit
  takes it as settled, in tail and history mode, writes nothing and names the number (`keptSipBars` in the
  `candle_audit` line, also of a healthy audit). It does not judge the high, the low or the volume: the lake
  consistency sweep compares a period's range with its days. A bar on another price still holds the window,
  because Yahoo's can be the wrong one: CAPS's week of 2025-03-10 is at 117 in the lake and at 3.90 on
  Yahoo, which has not applied the 1:30 split to it.
  - Until 2026-12-25 one such bar held a walk at its window for good, and nothing older was compared.
    FLD's `1d` stood over 2024-10-14, one share off Yahoo's, above 525 days at a 25th of their price. The
    `1w` walks of CRIS, KNDI, SGLY, NUWE and IPDN stood above 2,021 weeks at a 9th to a 30th.
  - Of 94 walks that stood over settled bars that day, 77 stood over bars that are the same as Yahoo's. 46
    of these can go on at their next step. The last answer of the other 31 was incomplete
    (`providerDegraded`), and they need a complete one. 17 hold a bar on another price (LAB, OBAI, SAFE, BINI).
  - *A later split.* It moves Yahoo's row and leaves such a SIP bar on the old price. The bar then holds the
    walk again, as LAB's 428 days from before 2022-04-06 do.
- **Windows of an intraday walk** (`planCandleAuditWindow`). A step passes only when the fetch covers
  its whole window, so the window is no longer than one request can answer.
  - *What Yahoo keeps.* Where Yahoo's bars are used, the fetch reports no more than Yahoo keeps of the
    bars it reads: 60 days of half-hour ones (`30m`, and `30m` to `12h` with extended hours) and of 5m ones
    (the hours of [some indices](#overlapping-index-hours)), 730 of hourly ones. So a window lies inside
    that, or before it, where SIP answers. It is planned an hour
    inside that edge, because the edge moves on until the request goes out. For a stock SIP has no bars
    for, a window that ends within that hour is asked again until Yahoo has dropped its bars.
  - *200 days* at most where Alpaca serves the series. `1h` to `12h` bars are built from half-hour ones,
    and 200 days of a busy stock are 12 or 13 pages. A request may take 12 seconds.
  - Until 2026-12-23 the windows were 64 days (`30m`) to 1,536 (`12h`). 629 of the 631 `30m`, `8h` and
    `12h` walks of stocks asked for their first one again and again: the coverage ended where Yahoo's did, or
    the request ran into its timeout. The merged result still reports Yahoo's coverage
    (`fetchStockCandlesForPersistence`): chart reads and `backfill` record it per provider, and Yahoo has
    not served the rest.
  - *Pace.* The queue all history walks share gives each one window in about four and a half days, so
    nothing else slows them down. A whole `30m` walk is 37 windows, five and a half months; a `4h` to `12h`
    one 12 or 13, two months. They store about 2.6 million rows on the way, 2.4 million of them `30m`:
    16,000 a day, estimated on 2026-12-23.
- Recent `market_fetch_windows` claims promote tail jobs until attempts exceed
  `PRIORITY_MAX_ATTEMPTS` (3). `/status` sweep ages are measured (null while any series is
  unreached); recheck intervals are floors, not freshness guarantees. An optional secret enables
  grouped GitHub issues; tokens never reach the browser.
- `/status` coverage rows also carry `oldest_check_age_seconds` (over checked series, null only
  when none was checked) and `unchecked_wait_seconds` (the longest-due never-checked series, from
  its `next_check_at`, null when none waits), so new series waiting in the shared queue read apart
  from a stuck sweep. `verification.sweepWithinMs` (`DATA_QUALITY_TAIL_SWEEP_SLO_MS` 96 h,
  `DATA_QUALITY_HISTORY_SWEEP_SLO_MS` 7 days) is the target the health page compares sweeps with;
  `verification.guaranteedWithinMs` stays the deferral ceiling. Basis, production 2026-12-09
  13:54 UTC, oldest check per mode and interval: tail 75.9 h on `1d` (the queue's 52 h head plus
  up to the 24 h floor), 52-58 h elsewhere; history 121 h on `1w`/`1M`, 97 h on `1d`, 88-119 h
  intraday; never-checked waits up to 47.4 h (tail) and 53.0 h (history); 160,518 jobs, about
  3,350 audits an hour, provider calls shared under Alpaca's 200 a minute. The defaults sit about
  25% and 40% above that baseline, so the page reports a slowdown; they do not promise daily
  verification. `verification.quotes.sentinelBatch`/`sentinelCompletedAt` hold the
  sentinel quote batch apart from `latestBatch`, which the one-symbol audit after each daily tail
  job overwrites.
- **Session census** (migration 038, `market_sessions`): a series missing a recent daily time its
  venue shares, or whose coverage stopped while the venue traded, joins the priority lane. It sees
  missing bars, not wrong values; complete series defer their next check, capped by
  `DATA_QUALITY_UNSUSPECTED_FLOOR_MS`. A deferral row is rewritten only when it moves: by more than
  an hour (at most half the deferral) while it rolls with the clock, by any amount once the floor
  caps it, so the next check stays at least the deferral minus that slack away. Its `(venue, interval, time desc)` index is built out of
  band (a concurrent build outlasts a deploy and a cancelled one stays invalid; 038 drops an
  invalid leftover) per `docs/runbooks/data-quality.md` "Building the census index"; the production
  build is open in todo.md, and the census refuses to run without a valid index.
- **Lake consistency sweep** (`services/data-quality/src/lake-consistency.ts`): a provider-free
  comparison, daily over every stock series: `period_extreme_mismatch`, `period_close_mismatch`
  (an adjustment-basis step or a missing last session), `period_volume_mismatch`,
  `duplicate_daily_session`. A period is
  compared only when daily history covers it from day one and has a later session. A daily
  extreme beyond its period on a SIP row (`selectSipDailyOutliers`) is audited again as a
  one-session window, so `verifySipDailyCandles` repairs a refutable bad print within one pass;
  a session the provider now serves on another price basis (close more than 1% off the stored
  one, after a split the lake never rebased) is not written. A SIP week that holds over 5% more volume
  than its SIP days was built after Alpaca had [completed one](#days-alpaca-completed-later): its days are
  audited again as one window, under the same rule. Of 72,494 ordinary weeks of 266 stocks one was that far
  off, and it lacked days. The rest is reported only. A pass resumes after the last symbol it finished
  (`data_quality_leases.cursor`, migration 048) and reads a timed-out batch up to three times.
  Other repairs: audit windows or `repair-adjustments --symbols=... --intervals=1d`.
- **Stored-basis probe** (`services/data-quality/src/stored-basis.ts`): whether a stock's stored
  daily history is still what the providers serve. A split, a spin-off adjustment or a ticker
  passing to another company restates the provider's whole history; the live tail and the tail
  audit rewrite eight days, and the rest keeps the old prices until a history walk reaches it. A
  daily walk steps one 819-day window about every 3.4 days (7,821 of 26,407 stepped in a day,
  2026-12-21) and starts over only after its cycle ends. On that day the stored averages of 675
  of 25,521 stock series disagreed with Yahoo's series (SNDK stored at 8x before its 2026-11-20
  split). Of the first 174 asked of SIP, 82 held SIP rows on an older basis, 69 held no SIP rows
  and 23 matched SIP.
  - **Reach.** A pass over every audited daily stock series, in ticker order, one probe per
    `DATA_QUALITY_BASIS_PROBE_SPACING_MS` (6 s): 26,421 stocks take about two days. The lease row
    `stored-basis` in `data_quality_leases` paces it across workers and holds its position, saved
    after each probe, so the daily reboot resumes it. Every other turn goes first to a stock a chart
    asked for in the last two minutes (`market_fetch_windows` claims), at most once per
    `DATA_QUALITY_BASIS_PROBE_MS` (24 h; an hour after a dispute or a failed probe) per process, so a
    charted stock is probed within seconds. Until 2026-12-22 the probe followed each stock's tail audit
    and dropped the stocks that came inside the spacing: 54% of those audited that morning (SOXX, QUAL
    and ITA among them).
  - **Check.** Two stored sessions older than 10 days, one in each half of the stored history
    (`selectCandleTimesAtSpanShares`), and an open issue's recorded ones beside them, each audited as a
    one-session window with `storedBasisOnly`. Only traded sessions are drawn: FGL holds 1,068 flat
    rows from before its listing, which nothing can confirm. A close more than 1% off the stored one is
    a mismatch, and that audit writes nothing. The price
    compared is the one the [basis check](#sip-daily-price-basis-upstreamsip-basists) trusts, so SIP's
    word alone rewrites nothing. The check is on state, not on an event: a chart read rebases the tail
    before any audit sees it. A session answered by a fallback provider (Yahoo for a rate-limited SIP)
    is not counted either way, and a probe that could read none of its sessions counts as `failed`; the
    next pass takes the stock again.
  - **Repair.** A mismatch opens `stored_basis_mismatch` (key `stored-basis:stocks:<symbol>`, with
    both closes of each session) and restarts every history walk of the symbol, `stocks` and
    `stocks_extended`, that no worker holds (`requestHistoryRebase`); `1d`, `1w` and `1M` take the
    history lane's priority for two days, `1w` and `1M` an hour after `1d` because unproven weeks and
    months follow the stored days. The ordinary audit then rewrites the series. The issue keeps up to
    three sessions, the wrong ones first, and closes when every one the lake still stores matches. The
    weekly and monthly walks then start once more (`requestPeriodWalks`): the first ones may have come
    before the days were right.
  - **Weeks and months left behind** (`services/data-quality/src/period-basis.ts`). A history audit of
    a stock's `1w` or `1M` also looks for settled SIP bars since 2020-07-27 that the ordinary write
    cannot move and that are off the lake's own days (`details.leftBehind` counts them). Two kinds used to
    stay on the old price beside days that had moved:
    - A bar of a disputed period, because the provider's is Yahoo's there and ranks below it. A reverse
      split makes such periods: it multiplies Yahoo's whole-cent rounding until its extremes disagree
      with SIP's. AEMD held 24 weeks and 6 months at ten times their days, AIFC 15 weeks at a fortieth.
      Yahoo's bar replaces it.
    - A bar of a period Yahoo no longer serves (409 stocks start on 2026-07-17). PASG and MSGS kept 311
      weeks each on the old price. It is rebuilt from the lake's days.

    The lake's days can be the ones left behind (OGEN, SGLY and TOVX before a walk reached them), so
    the providers are asked for those days again. A bar gives way only where their answer and the lake's
    days agree with each other and not with it. Days they contradict each other on are no answer. Days
    only SIP serves are its word twice, so a bar rebuilt from them also has to pass the upsert's check
    against the stored weeks: PASG's stored weeks jump where the split was, BSFC's do not. Without an
    answer the window stays `unresolved` and is asked again. A Yahoo bar and the running period are never
    questioned.

    Those days are proven as above, against the days up to now (`selectProvenDays`), and left out where they are
    not: Yahoo's by themselves, and SIP's as well where a split since them is not borne out. The lake's days can
    be wrong in the same way as the providers', beside right weeks: Yahoo late with a split, or both providers
    applying one that did not happen. Where Yahoo lists no such split, the prices still show it: a bar stays if
    the market moved back, in one step, by the factor between it and its days (`isRefutedByMarket`). The bar
    that is written must also have its high and low on the days' price. Where SIP serves no day of a stock, its weeks stay and are reported.

    A third kind is on the right price and lacks trades. Alpaca completed five NYSE sessions of 2021-22
    in late 2026. The daily walk corrects such a day, but only Yahoo's bar starts the ordinary rebuild of
    its week, and for AES, LEG, AVB and ATKR Yahoo serves one to a few recent rows. The bar is rebuilt from
    the lake's days, under its stored key, where all of this holds:
    - Yahoo does not serve the period, and the stored bar and every day of it are SIP's.
    - Open and close are the stored ones within 0.1%, so the price basis did not move. The days reach at
      least as high and as low, and hold more volume.
    - Both SIP requests must match each stored day on time, open, high, low, close and volume. One request
      ends with the periods under review. The other runs through today for the split check. Alpaca can
      return different rows for those ranges. A missing, disputed or different day leaves its period alone.
    - They are every session of Alpaca's calendar in the period. A listing week, a halt and a day SIP has
      lost leave the bar as it is.
    - The stored volume is not that of the period's last days alone: such a bar was made without the first
      ones, which can be from before the listing or another issuer's.

    A bar whose open or close was itself short stays. That can be the week of a short Monday: three of the
    five sessions are. The calendar costs one more request, for a window
    with a bar that passes the other checks.

    Cost, measured on 651 stocks: a question is 3 requests, or 6 where Yahoo does not confirm every
    session, and since 2026-12-26 3 more for the days up to now. In 147 ordinary stocks 10% of the audits read the days and 2% asked. That is about 1,000
    reads and 170 questions a day at first. The days are read only since 2020-07-27: all 46 years of
    SENEB's took production's disk 9.5 s.
  - **Disputed.** Where the providers disagree, neither is proven and the stored price is one of
    theirs, the probe opens `stored_basis_disputed` with the stored, SIP and Yahoo closes and restarts
    nothing. A stored price that is neither's is a mismatch, whoever is right: a later split moved both.
    A session only Yahoo serves is disputed where the stored price is off Yahoo's and Yahoo's own prices
    refute the split behind that (`hasInventedYahooSplit`, one more request, asked only then). The two
    fresh sessions keep a disputed stock's later splits visible. A stored price SIP agrees with and Yahoo
    has no row for is not reported.
  - **Limit.** A session the restarted daily walk has passed and left off, or not reached within
    `DATA_QUALITY_BASIS_REBASE_GRACE_MS` (7 days), gets one more restart: a walk can pass while nothing
    is proven, before a split day opens. Still off after that, the issue turns into
    `stored_basis_unrepaired`, stays so and is walked once more every
    `DATA_QUALITY_BASIS_REBASE_REPEAT_MS` (7 days), because a later split leaves days a walk can fix. A
    closed or disputed issue counts its restarts afresh after the same time. A restart counts only under
    the rule that made it (`BASIS_RULE_VERSION`, `details.rule`): the ones up to 2026-12-22 took SIP's
    price alone, so what they wrote wrongly (FGL, ENVX) is walked again. Version 2 took SIP's spin-offs, and
    version 3 passed over the days only Yahoo has.
    The recorded sessions are asked again under any rule. Unrepaired is a
    [reused ticker](#reused-tickers) (a Yahoo row cannot replace a stored SIP row SIP no longer serves,
    and no audit deletes a row without a replacement), days behind a data gap, a contested stock Yahoo has
    cut, or a walk that cannot move. The owner decides (`docs/runbooks/data-quality.md`, "Stored
    basis"); the issue closes on the next probe after the series matches.
  - **Reporting.** `/status.verification.storedBasis` carries the probe's counts since the worker
    started and `passSymbol`, where the pass is; the `quality-stored-basis` check
    ([observability.md](observability.md)) is degraded while any `stored_basis_unrepaired` issue is
    open, or when the probe has completed no stock for 6 hours.
  - **Cost.** Two one-session audits per probed stock, asked together. Each is a calendar and a bars
    request to Alpaca and a chart request to Yahoo, as many again when the two disagree, and intraday
    bars when Yahoo disputes SIP's extreme: 20 to 40 of the 200 bars requests a minute the key allows.
  - Intraday walks restart without priority. The [level pass](#intraday-price-level-intraday-levelts)
    rewrites their stored bars once the days have moved.
  - Measured locally on 2026-12-22 with the real worker, Yahoo's live API and Alpaca's production rows
    from a stand-in (`.agents/skills/verify-procharting/features/data-quality.md`): on a correct lake
    the previous build rewrote FGL and ENVX onto Alpaca's false basis (421 of 437 and 1,472 of 1,498
    days) and this one changed none; on the damaged lake it restored both, and rewrote SNDK, ITA, CAN,
    EMBJ and ITUB.

### Daily quote baseline and integrity

- `/api/stocks/snapshots` takes the regular price and explicit `meta.previousClose` from one hourly
  response; `chartPreviousClose` belongs to the history window and must not supply a daily return.
  A missing official baseline fails the symbol; a failed daily-provenance fetch only drops
  provenance, and empty candle arrays with valid metadata are usable. `previousCloseTime` is set
  when the preceding raw row closes at `meta.previousClose`, or when it closes elsewhere but is the
  session immediately before the quote's (named by the hourly bars), the instrument is an `EQUITY`
  or `ETF`, and no dividend or split falls on the quote's session; then that row's close replaces `meta.previousClose` as the baseline (see
  [quotes-and-symbols.md](quotes-and-symbols.md#snapshots-apistockssnapshots)). On a dividend's
  ex-date Yahoo's previous close is the prior close less the dividend (HON on 2026-11-13: 223.45 −
  0.70 = 222.75), so the time stays null until the next session trades. The snapshot cache is versioned.
  Watchlist and details share this return; extended-hours moves stay relative to the regular close.
- A symbol fails for one of three reasons (`app/procharts/app/api/stocks/snapshot-failures.ts`). `not_found` is
  Yahoo's `Not Found` on every spelling: delisted names, and dash keys such as `FTRA-U` that Yahoo
  spells `-UN`, `-WT` or `-RI`. `no_quote_baseline` is a missing regular price or a missing or
  non-positive official previous close. Yahoo serves many OTC listings it types `MUTUALFUND` only at
  daily granularity, without `previousClose`, and rounds sub-penny quotes to `0`. Both repeat on
  every retry. Anything else is `upstream_error` (timeout, network, another HTTP status, an
  unreadable body). When every requested symbol fails and no in-process answer exists, the route
  answers 404 `NOT_FOUND` with `unavailable: [{symbol, reason}]` if every failure is one of the
  first two, and 502 otherwise, so only a provider that may answer on a retry reads as an outage.
  Failed symbols are counted into one `stock_snapshot_failures` warn line per 15-minute window
  (see [observability.md](observability.md)).
- For US equities and ETFs the monitor checks the real snapshot response against the unadjusted
  Yahoo close of the prior session (named by Alpaca's calendar); missing evidence or an unresolved
  split basis is unavailable, never healthy. A leased five-minute pass covers the
  `DATA_QUALITY_QUOTE_SYMBOLS` sentinels; other stocks follow their daily tail audit, at most once
  per `DATA_QUALITY_RECHECK_MS` per symbol, counted between candle audit starts (`auditSeriesQuote`,
  `worker.ts`). A healthy series' ordinary recheck and a census promotion start its candle audits at
  least `DATA_QUALITY_RECHECK_MS` apart and always reach the quote; sooner turns skip it: the live
  lane's (a charted series every 15 to 25 seconds), a failing audit's backoff retries and a forced
  re-queue. Mismatches and
  unavailable evidence share `service/quote_consistency/stocks`; only a verified healthy result
  resolves it, and worker failures use separate keys. When the route's 404 names the audited
  symbol as `not_found` or `no_quote_baseline`, the outcome is unavailable with reason
  `snapshot_not_quoted`. A per-series audit then writes a `quote-hold:stocks:<SYM>` lease row for
  24 hours (`QUOTE_NOT_QUOTED_COOLDOWN_MS`, `worker.ts`). This is a separate row, because a refused
  `quote:stocks:<SYM>` claim also means another audit is in flight. While the hold is live, the
  worker skips the symbol's quote audit, so the session census, which re-promotes some series every
  20 minutes, cannot re-ask it on every candle audit. Reading the hold also resolves the symbol's
  `service:quote-worker:<SYM>` issue, because it proves the worker reaches its database again.
  Any other 404 or 502 stays `snapshot_unavailable` with no hold, and the sentinel pass is never
  held. Until 2026-11-15 these
  symbols answered 502 and produced about 200 `api_response_failed` lines an hour. Evidence:
  `docs/verification/watchlist-percentage-audit.md`,
  `docs/verification/watchlist-percentage-browser-proof.md`. Limit: Yahoo and TradingView can
  differ in observation time, and rounded FX metadata can differ slightly.

## Deployment, migrations and host

Release steps: [deploy-and-infra.md](deploy-and-infra.md#release-sequence); host disks:
[VM 102 storage topology](deploy-and-infra.md#vm-102-storage-topology).

- `services/market-data/docker-compose.yml` joins `supabase_default`, publishes
  `127.0.0.1:${MARKET_DATA_PORT:-8080}` and points `DATABASE_URL` at `supabase-db:5432`; the app
  gets `MARKET_DATA_URL=http://market-data:8080` (loopback in a container is the container). Local
  dev (`services/market-data/scripts/local-env.sh`) uses Supavisor pooler port 54320 and user
  `postgres.procharting-local`.
- The image copies the root `package.json` so NodeNext compiles ProScript as ESM, then imports it
  to verify `compileProScript`; CI's market-data job runs tests, build, the release-gate harness
  and the production Docker build.
- `infra/supabase/scripts/supabase.sh` records each applied migration file's SHA-256 in
  `procharting_internal.applied_migrations`, so a deploy runs a phase from its first new or edited
  file, each statement with a 5 s `lock_timeout` ([deploy-and-infra.md](deploy-and-infra.md#migrations)). Rows are written only
  after every step is checked explicitly, not via `set -e`: a missed failure would mean "never
  applied again", and a failed ledger read must not look like an empty ledger. Editing
  `supabase.sh` no longer runs any migration.
- A replay of pre-market-data files (an edited file with every later file of its phase, a failed
  attempt, or a forced deploy) reads no `market_candles` rows (026 re-adds its venue constraint only
  when it lacks the widened venues: re-adding holds ACCESS EXCLUSIVE through a whole-lake
  validation). The post-market-data phase is different: 025 sweeps and deletes from the whole lake on
  every run, under a 10-minute statement timeout. New migrations on that table must keep
  `infra/supabase/tests/market_candles_replay.test.sql` (via
  `scripts/tests/supabase-migrations.test.sh`) green: zero scans, unchanged rows and OIDs, no
  reseeding.
- `run_supabase_migrations` (`scripts/deploy-vm.sh`) retries a phase on `deadlock detected` or
  `canceling statement due to lock timeout`: three attempts, 10 s apart
  (`PROCHARTS_MIGRATION_RETRY_SECONDS`), safe because every file is replayable. 025's statement
  timeout is not retried.
- Vacuum of the lake is owner-run, never part of a deploy or a migration
  ([infra/supabase/README.md](../../infra/supabase/README.md#operate)).
  `infra/supabase/scripts/lake-vacuum.sql` vacuums one table per run (`market_candles`,
  `market_fetch_windows`, `market_breadth_sessions`, `scanner_fundamentals_runs`,
  `data_quality_leases` only), throttled by `vacuum_cost_delay` 1–100 ms with
  `maintenance_work_mem = 256MB`. `infra/supabase/scripts/lake-autovacuum.sql` gives
  `market_candles` fixed autovacuum thresholds (500k dead, 1M inserted rows, cost limit 20 at
  20 ms) and leaves 056's analyze options; it is applied once a vacuum of the table has completed.
  State on 2026-12-08: after 056's first autoanalyze (10:16 UTC) restored the dead-row counter
  (about 39M), autovacuum started the table's first recorded vacuum at 10:17 UTC. At 64 MB of
  `maintenance_work_mem` it needs about ten index passes of about two hours each, and the daily
  06:00 UTC reboot interrupts it; autovacuum restarts it and skips pages already all-visible.
  Regression: `scripts/tests/lake-vacuum.test.sh`.
- `market_fetch_windows` retention. Every reader bounds `fetched_at` (10 s and 30 s for live
  identities, 1 h for a receipt with bars, 30 days for an empty one in the backfill CLI), yet every
  receipt was kept: 5.2M rows, 504 MB heap, 894 MB of indexes, about 100k new rows a day.
  `pruneFetchWindows` (`services/market-data/src/db.ts`) deletes, by `ctid`, at most a given number
  of rows that hold no claim and whose `fetched_at` is older than the retention for their kind; a
  claim or receipt that updates a selected row first gives it a new `ctid`, so the delete skips
  it. The data-quality worker runs it once a day under the `fetch-window-retention` lease, 50,000
  rows per run, only when `DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS` is above `0` (default `0`:
  not started). `DATA_QUALITY_FETCH_WINDOW_EMPTY_RETENTION_DAYS` (default 31) must be at least 31
  while it is on, or the service refuses to start. A pruned identity row is recreated by the next
  claim or receipt. This supersedes the no-DELETE stance in 016's comment: the services connect as
  `postgres`, which owns the table, so no grant is involved. The backlog is removed once by the
  owner with `infra/supabase/scripts/market-fetch-windows-purge.sql` (the same rule in 2000-page
  ranges, one transaction each) followed by `vacuum (full)`
  ([infra/supabase/README.md](../../infra/supabase/README.md#operate)). Old receipts read by the
  `docs/runbooks/yahoo-1wk-year-start-*.sql` queries go with them. Regressions:
  `services/market-data/tests/fetch-window-retention-postgres.test.mts`,
  `services/data-quality/tests/fetch-window-retention.test.mts`,
  `scripts/tests/market-fetch-windows-purge.test.sh`.

## Known gaps and open items

- 20 series of 14 stocks hold `legacy` bars at times no provider has a bar for (every stock series of `30m` to
  `12h` searched on 2026-12-25). No audit takes them out, because a provider's missing bar never deletes a stored one.
  Nothing has written such a row since 2026-08-22.
  - `1h`, 49,575 bars on the full hour between SIP's on the half hour: AAPL, FN, GWRE, LMT, PLTR and VSH. A chart draws
    both sets, and 42 to 45% of the newest 4,004 hourly bars the scanner reads are these. By their volume (1.5 to 6% of
    SIP's) they are one exchange's trades, and they are adjusted for dividends: LMT's are 16% low in 2020, VSH's 8% in 2022, AAPL's 1% in 2024, so
    LMT closes at 339.13, 288.71, 336.58 and 288.04 in turn on 2021-03-05. FN, GWRE and PLTR are at the right price.
  - `30m`, 1,436 bars (SMCI 605, AAPL 384, GOOGL 172, SPCX 150, SKHY 69, VSH 23, LMT 14, VST 12, ISRG 5, PG 2) and `4h`,
    26 (CRDO, VST, LMT, VSH), before 09:30 or after 16:00 New York.
  - `docs/runbooks/2026-12-25-off-grid-legacy-bars-quarantine.sql`, which the owner runs, moves the 49,883 that SIP covers
    to `market_candles_quarantine`. The other 1,154, all `30m`, stand on days whose regular bars are old ones too, and
    become ready as the history walks pass them. Open in todo.md.
- The `1h` to `12h` bars of `^VIX` and the Treasury yields from more than 60 days before the release that makes them of
  5m rows also hold the last prices before their key ([Overlapping index hours](#overlapping-index-hours)). `^VIX`'s `30m`
  bars of the night session from before those 60 days are right, but start at 03:00 and 03:30, not at 03:15 and 03:45.
- data-quality's own `db.connect()` checkouts have no `'error'` listener while they are held:
  the `persistAuditedCandles` transaction (`candle-audit.ts`) and the advisory-lock session in
  `syncGitHubIssues` (`github-issues.ts`). A session terminated while one is held exits data-quality the way market-data
  exited before `logHeldClientErrors`. Its writes through `upsertCandlesDetailed` are covered. Open
  in todo.md.

- Stuck (2,093) and unstarted (196) `1d` history walks cannot verify inception until they move
  ([listing inception marker](#listing-inception-marker)). Until then a long-listed series the lake
  has not deepened, or a young one whose first stored candle does not match `first_trade_time`, is
  incomplete for any price window that opens before that candle; for any anchored VWAP period that
  opens at or before the first bar of its daily row, or of a weekly or monthly row whose tail is
  everything stored and starts in the daily series' first week or month (Earnings: only a latest
  release on or before that bar); and, unless `first_trade_time` dates it before 1970, for the
  scanner's All-time levels. A strict scan (export, MCP) refuses while it is a candidate. Open in
  todo.md.
- A listing from before 1970 (IBM, KO, ^GSPC) never reaches inception, even with a verified
  `history_start_time`. Once its negative `first_trade_time` is stored, its daily row carries
  `FROMLISTING` -1 and no All-time levels, so an All-time chip (New high All, for one) leaves it
  out of the coverage count and discloses it once instead of refusing a strict scan: "N of M
  candidates listed before 1970, earlier than the lake stores, so these conditions cannot match
  them." Price windows and anchored VWAP treat it like any other series. Whether pre-1970 listings
  should instead get All-time levels from the lake's history since 1970 is an open question with
  the owner.
- The contract accepts a first stored candle up to a day after `first_trade_time`; no measured case
  backs that side of the tolerance.

- History fills run in the request path: `prioritizeActiveSeries`
  (`services/data-quality/src/db.ts`) promotes only `mode = 'tail'` jobs, so a cold `/api/stocks`
  page with `endTime` fetches and upserts synchronously (~12 s, or a 502 at the app's 14 s), and a
  timed-out fill can be lost before `upsertCandles`. See
  `docs/reviews/candle-loading-performance.md` and [chart-data-loading.md](chart-data-loading.md).
- AMC's 1d and 1W series step at 2020-07-27 (Yahoo 40.00 on 2020-07-24, SIP 24.63 on 2020-07-27;
  Yahoo is 1.632x SIP, which adjusts for the 2022 APE distribution). Open in todo.md.
- New York futures daily keying awaits captured weekday-evening and Sunday payloads, and
  production runs of `repair-weekend-daily` and `repair-evening-daily` are pending (todo.md).
- SIP bad opens and closes cannot be refused by `resolveSipDailyExtremeClaims`.
- Thin stocks' anchorless Yahoo 1wk/1mo rows (AIIOW) are not keyed at the New York period start.
- ~214 US warrant and right keys have no 1w/1M series.
- The Alpaca request rate of the 1W/1M SIP rebuild is unmeasured.
- Mixed split bases (MNST) need a cold-rollout-safe reconciliation; a symbol-wide gate is ruled out
  (see Stored-data caveats).
- A [reused ticker](#reused-tickers) is reported by the stored-basis probe as
  `stored_basis_unrepaired`; the reset runbook stays manual, because it deletes rows and a
  provider's first-trade date is wrong often enough (566 of 983 series whose Yahoo first trade is
  later than their first stored bar agree with Yahoo on price). The probe cannot see stored rows
  from before the new holder's first trade: the provider serves nothing there, which is also how a
  provider gap looks. It samples daily rows only; a weekly or monthly series is covered by its own
  restarted walk and by the consistency sweep.
- Related review: `docs/reviews/2026-09-16-candle-pipeline-performance.md`.
