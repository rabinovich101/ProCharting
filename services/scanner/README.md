# `@procharting/scanner`

The scanner engine. It precomputes every metric that can be derived from the market-data lake into a
durable snapshot, and answers full-universe scans from that snapshot plus a locally cached
fundamentals table.

Before this service existed, every scan made two live `POST scanner.tradingview.com/america/scan`
calls on the user request path — one for the 82-column universe, one for the query's technical
columns. Both are gone. What remains of that dependency is a set of leader-only background workers:
fundamentals, the symbol directory and its classification on fixed cadences, and company financials
on demand (TradingView's scanner REST, quote websocket and symbol description, SEC EDGAR, and
Yahoo's dividend events as the payout fallback). No user request ever waits on a third party.

## What computes where

| Data | Source |
|---|---|
| Price, volume, and every technical indicator | `market_candles` → `scanner_metrics` |
| Sector, industry, country, market cap, valuation, margins, dividends, earnings dates, analyst rating, index membership | `scanner_fundamentals`, refreshed in the background |
| Extended-hours quotes | `scanner_fundamentals` — the candle series deliberately excludes pre/post-market rows, so they have no canonical home in the lake |
| Fund NAV total returns (1M, 3M, YTD, 1Y, 3Y, 5Y) | `symbol_directory.nav_total_return`, refreshed by the 6h directory pass — NAV based with distributions reinvested, so no candle series can produce them |
| Company financials: SEC statements, TradingView statement history and quarterly estimates | `financials_documents`, filled by the opt-in financials worker from SEC and TradingView's scanner REST ([financials.md](../../docs/architecture/financials.md)) |
| Annual estimates with forecast years, per-period report dates, forward ratio history and NTM estimates, payout history; the company profile (Founded, CEO, Website, About) and segment revenue by source and by country | `financials_documents` (`tradingview-quote`, content revision 2), filled by the same worker from TradingView's quote websocket, one paced socket per pass. The profile's About is TradingView's symbol description (`GET www.tradingview.com/api/v1/symbol-ast-description/`), one call per document the quote step writes, 250 ms apart, 5 s timeout, at most 60 s a pass; it follows the quote's switch and budget and has none of its own |
| Payout history (ex-date and amount) for a payer the quote does not cover, never a depositary receipt | `financials_documents` (`yahoo-dividends`), filled by the same worker from Yahoo's v8 chart dividend events |

## Endpoints

- `GET /health` — readiness plus the running `algoVersion` and the intervals the snapshot maintains.
- `GET /coverage?venue=stocks` — per-interval symbol counts, the most-covered settled candle, how
  many series are actually at it, how many rows are on a stale algorithm version, and the oldest and
  newest `updated_at` (`oldestUpdate`, `newestUpdate`). Per registered trend-line set, S/R Vol zone
  geometry and ProScript study it reports `symbols` and `missing` from a ready-marker tally the
  process keeps (`src/ready-marker-tally.ts`): an interval whose row count and `newestUpdate` have not
  moved is answered without a statement, otherwise only rows written since the tally's stamp are read.
- `GET /symbols?q=&limit=` — ranked symbol search over `symbol_directory`, for the chart's Symbol
  search dialog. One indexed query per keystroke, so it sits outside `/scan`'s in-flight admission
  control. Relevance tiers mirror the browser's ranking module; ties break on market cap.
- `GET /symbols/classification?symbols=A,B` — instrument type, TradingView typespecs, sector,
  industry and fund NAV total returns (`navTotalReturn`) for a bounded batch of exact symbols, for
  the chart's details pane. Every symbol the directory lists is returned, classified or not; one it
  does not list is absent. `typespecs` is `null` for a row no v2 identity pass has written yet.
- `POST /scan` — `{ venue, query, offset, limit, strict? }`, where `query` is the app's own
  `ScannerFilterState`. Returns `{ algoVersion, rows, total, offset, limit, updatedAt, warnings,
  coverage }`. Responses are `private, no-store`. Beyond the in-flight bound the boundary returns a
  retryable 429; an empty snapshot or a refused strict scan returns 503 with `Retry-After`.
- `GET /financials?symbol=BRK.B` — the stored SEC and TradingView financials for one directory
  symbol, in the app's `FinancialsResponse` shape: 200 ready or unavailable, 202 while the worker
  fetches it, 503 when nothing is stored and no worker has beaten for 2 minutes, 400 for anything
  but a directory key. A view raises the worker's refresh request; the endpoint itself never calls
  a provider. A company's ready answer also carries `prices`: the lake's 1d close on or before each
  period end (the SEC document's, else the TradingView document's) and the latest settled close,
  read after the view is written, in a savepoint whose statement timeout is what is left of a 3 s
  budget (at most 1.5 s; `sections.prices` is `pending` when it runs out). With migration 045 a
  ready answer also carries `sections.quote` / `quote` and `sections.yahooDividends` /
  `yahooDividends`, decided by the worker's own due rules and never part of the ready, `no-data`,
  503 or 202 decision; a 202 body has neither. Outside `/scan` admission.

## One filter evaluator, not two

Filtering, sorting and pagination are `applyScannerQuery` from `packages/scanner-core` — the exact
function the Next app has always used. The service's job is to supply rows in the shape the app
already understands, not to re-express the filter semantics in SQL.

This is a deliberate choice. A SQL filter compiler would be a second evaluator of the same
conditions, and the two would have to be kept in agreement forever across ~96 fields, 16 operators,
comparison targets, cross conditions and percentage bands. Instead the SQL layer does only what it
cannot get wrong: select the venue's rows, join the fundamentals, and project the named metric keys.

The cost that design would have saved is paid by a cache instead. The base row set does not depend
on the query, so it is held whole and re-read only when its watermark moves — and the watermark
covers every source a row reads (the snapshot, the fundamentals, the symbol directory's exchange),
because a fundamentals refresh changes what a scan should return even when no candle moved. The
fundamentals stamp moves only when content does (the refresh writes changed rows only), the
directory stamp moves on its 6-hourly refresh, and the queue contributes its missing-snapshot count
rather than its newest enqueue. Snapshot upserts run one at a time, so the metrics stamp follows
commit order. A moved value is served from the held rows
for up to 60 s while one re-read runs behind them; a change in which rows exist or in what still
awaits a snapshot is always re-read first. This matters more than it looks: the scanner UI pages a
hundred rows at a time and re-runs the entire query for every page.

## The snapshot

`scanner_metrics` holds one row per venue/symbol/interval at the latest settled candle. Metrics live
in a `values` jsonb keyed by the scanner's own canonical column names (`SMA50`, `RSI`, `BB.upper`)
with no timeframe suffix — the row's `interval` already carries that. Those keys are generated
through the shared `scannerIndicatorColumn()` rather than written as literals, so the snapshot's key
space cannot drift from the one the app's matchers read. `previous_values` carries the same keys one
bar back, which is all the `crosses up`/`crosses down` operators read.

Indicator settings are the chart's shipped defaults. That is the point of the shared core: a scanner
hit describes the same event the chart draws, so changing one is a `SCANNER_ALGO_VERSION` bump, and
a row stamped with a different version is refused rather than silently re-interpreted.

Two values deliberately have no stored key. `atrPercent` shares the `ATR` column upstream and is
derived as `ATR / price * 100` on both sides. Ichimoku's `spanA`/`spanB` run past the last candle
because they are displaced forward; they are trimmed so `Lead1`/`Lead2` report the cloud at the
current bar rather than the projected tip.

## The refresh worker

Statement-level triggers on `market_candles` (migration 021) enqueue the exact series a candle write
touched. The worker drains that queue with `FOR UPDATE SKIP LOCKED`, so more than one worker or
replica can run without coordinating. The data-quality service also audits readiness and requeues missing work.
A change to a stock's or index's daily listing-inception marker changes no candle, so a row-level
trigger on `market_ingestion_state` (migration 054) queues that symbol's `1d` series. It queues
that one row only, so it cannot wait on the scanner's batch delete in a lock cycle. Weekly and
monthly VWAP completeness follows the daily answer, so before a daily recompute the worker reads
each symbol's stored `FROMLISTING` (`selectStoredFromListing`). Where the new value differs, or the
old row lacks the key, it queues that symbol's `1w` and `1M` series that have a
`market_ingestion_state` row (`enqueueListingDependents`). That also covers a deeper daily history
from candle writes, which changes no marker.

The queue coalesces on the series primary key, and inherits a useful property of `upsertCandles`'
`is distinct from` guard: a byte-identical rewrite of the forming candle appears in no transition
table and enqueues nothing, so the ten-second live-tail poll cannot spin the worker.

A dirty series is recomputed from its stored tail rather than advanced from persisted recursive
state, which removes the possibility of a persisted EMA drifting from the candles behind it.
Migration 021 records the reasoning and the condition — 1m/5m ingestion — that would make an
incremental path worth its complexity. The recomputation is not a few milliseconds any more: a
daily row reads the whole history for VWAP, levels and zones, and a registered 15,000-bar trend
line takes about a second. It runs on a worker-thread pool (`SCANNER_SNAPSHOT_CPU_WORKERS`), not on
the event loop that serves scans, `/health` and the leadership heartbeat. Candle reads, row writes
and queue bookkeeping stay on the main thread.

A series with no stored candle has its snapshot row deleted. A series that stopped trading keeps its
row at its last bar; scans leave out any row whose last bar is more than 14 days before the
snapshot's session (`SCANNER_INACTIVE_AFTER_MS` in `src/scan.ts`), unless 100 rows share that
bar (a stalled refresh), so a delisted symbol stops answering.

## Intervals

`SCANNER_SNAPSHOT_INTERVALS` defaults to all eleven canonical lake intervals:
`1m,5m,15m,30m,1h,4h,8h,12h,1d,1w,1M`. Provider capacity, historical availability,
and the data-quality queue determine initial source coverage. A filter on an
unmaintained timeframe is reported as unavailable — as a warning to an interactive scan, as a
refusal to a strict one — rather than quietly matching nothing.

`120` (two-hour) reads a derived `2h` snapshot row. The lake stores no two-hour candles. The `1h`
job of a verified US listing (a `symbol_directory` exchange in the US list) regroups the same
hourly tail into bars anchored at the 09:30 New York open: 09:30, 11:30, 13:30 and a short 15:30
bar, or 09:30 and a 90-minute 11:30 bar on a 13:00 close. This is TradingView's grid. The job
writes the `2h` row beside the `1h` row, in one upsert with the same revision stamps, or deletes
it when the listing has no bar on that grid.

`2h` is never configured. It is maintained exactly when `1h` is (`scannerMaintainedIntervals`).
It stays out of `SCANNER_SNAPSHOT_INTERVALS`, which the data-quality service also parses as lake
intervals, and out of the refresh queue. Rules:

- Indices carry no session listing, so a 2h condition on them warns, and strict scans refuse it.
- These stocks have no 2h value: one with no hourly series, a non-US listing, and one whose
  hourly bars sit off the 09:30 grid. A plain value chip does not disclose such a stock, as on
  1h. Trend-line, VWAP and S/R Breaks conditions report it as unable to match.
- S/R Breaks, and trend lines past the snapshot cap or the registry, do not read the `2h` rows.
  `refine.ts` regroups hourly lake bars for them per scan, by the same rule.
- Leader activation runs `enqueuePendingTwoHourRows` ahead of the lake walk. On a closed market
  nothing else would queue these. It queues:
  - the hourly series whose `2h` row is missing or stamped apart from the `1h` row;
  - the source of any `2h` row whose `1h` row is gone or unmarked, which a rollback leaves
    behind. That job deletes the `2h` row.
- Until those rows are written, a scan that read the `2h` rows warns that they are still being
  calculated, and strict scans refuse.

## Failure behaviour

A fundamentals refresh that fails is recorded in `scanner_fundamentals_runs` and swallowed: the
previous snapshot keeps serving, and the scan boundary reports its age. Clearing the table or
letting the error reach the scan would turn a provider blip into an empty scanner, which is a far
worse answer than slightly older fundamentals.

A refresh writes only the rows whose content changed; an unchanged row keeps its tuple and its
`fetched_at`. Freshness is therefore confirmed per run: every row the newest succeeded
`scanner_fundamentals_runs` row returned is current as of that run's `started_at`, and the scan
reports the snapshot's age from it. `rows_fetched` is what the provider returned and
`rows_written` what changed, so a quiet refresh records about 11.4k fetched and a few hundred or
zero written.

A symbol the provider stops returning (delisted, renamed, or an inactive OTC name the screener scan
omits) is deleted by the next complete refresh, so its last extended-hours quote or valuation cannot
keep matching filters. The delete runs only after a successful upsert whose payload held the
provider's whole `totalCount` and at least `SCANNER_FUNDAMENTALS_MIN_PRUNE_ROWS` returned rows; it
removes every stored symbol the payload did not contain. A refresh that cannot prove completeness
deletes nothing and stamps those symbols' `unconfirmed_since` with their last confirmation
instead, so they are never counted as confirmed by a run that left them out. The mark clears when
the symbol returns.

`strict: true` — the export and MCP paths — refuses anything an interactive scan reports as
incomplete. An export that quietly dropped a condition would look complete and be wrong. Permanent
gaps are not incomplete and are disclosed in both modes: old fundamentals, an interval a symbol has
no series for, a price window that opens before a symbol's listing, All-time levels for a listing
from before 1970, and a VWAP value no lake history can supply (a zero-volume period, a read limit,
provider retention, no earnings date).

A price window counts as opening before the listing only when the series is current and the lake's
listing-inception marker proves that its stored daily history reaches the listing, with no weekly
or monthly bar with volume traded before its first daily candle
([market-data-lake.md](../../docs/architecture/market-data-lake.md#listing-inception-marker)).
Without that proof these are incomplete, and strict scans refuse them: a price window that opens
before the first stored daily candle, All-time levels (the snapshot writes them only for a series
whose history reaches the listing), and a missing VWAP value whose bar the snapshot marked as
waiting on lake history (`VWAPWAIT`: the anchor period opens at or before the tail's first bar,
and the tail is everything stored). For a listing from before 1970 the marker never gives that
proof: its daily row's `FROMLISTING` is -1, and an All-time chip discloses it rather than waiting.
Its VWAP waits remain, because deeper history can still close them. A listing whose weekly or
monthly bars traded before its daily history is a permanent gap that strict scans still refuse,
for All-time levels and for a price window opening before its first daily candle: its
`FROMLISTING` stays 0. Once the walk verifies its start, Yahoo's daily endpoint adds nothing and
its VWAP waits are dropped, so a VWAP chip reads the value as missing rather than waiting. Whether
to disclose it for prices too is open in todo.md.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | — | required; the Supabase Postgres holding the lake |
| `PORT` | `8090` | |
| `DB_POOL_MAX` | `7` | |
| `SCANNER_SNAPSHOT_INTERVALS` | `1m,5m,15m,30m,1h,4h,8h,12h,1d,1w,1M` | intervals the snapshot maintains |
| `SCANNER_SNAPSHOT_BARS` | `1000` | bars each recomputation reads |
| `SCANNER_SNAPSHOT_WORKER_ENABLED` | `1` | `0` disables the refresh loop |
| `SCANNER_SNAPSHOT_BATCH_SIZE` | `200` | series claimed per drain |
| `SCANNER_SNAPSHOT_CONCURRENCY` | `4` | parallel candle reads per drain; the upserts run one at a time |
| `SCANNER_SNAPSHOT_CPU_WORKERS` | `1` | worker threads for the per-symbol snapshot calculation; clamped to 1..`SCANNER_SNAPSHOT_CONCURRENCY` |
| `SCANNER_SNAPSHOT_IDLE_POLL_MS` | `5000` | backoff when the queue is empty |
| `SCANNER_SNAPSHOT_LEASE_MS` | `120000` | claim lease; a dead worker's rows expire |
| `SCANNER_FUNDAMENTALS_WORKER_ENABLED` | `1` | `0` disables the fundamentals refresh |
| `SCANNER_FUNDAMENTALS_REFRESH_MS` | `60000` | matches the app's previous 60-second cache |
| `SCANNER_FUNDAMENTALS_TIMEOUT_MS` | `15000` | |
| `SCANNER_FUNDAMENTALS_STALE_MS` | `900000` | age at which a scan warns |
| `SCANNER_FUNDAMENTALS_MIN_PRUNE_ROWS` | `5000` | below this a refresh does not delete symbols the provider stopped returning |
| `SCANNER_SESSION_BARS_WORKER_ENABLED` | `1` | `0` stops storing today's delayed bar for stocks nobody charts (`docs/architecture/scanner-engine.md#session-bars`) |
| `SCANNER_SESSION_BARS_REFRESH_MS` | `60000` | |
| `SCANNER_SESSION_BARS_TIMEOUT_MS` | `15000` | |
| `SCANNER_SESSION_BARS_REFRESH_PER_CYCLE` | `100` | daily rows recomputed per cycle for a moved bar, including what the queue holds; `0` queues none |
| `SCANNER_SYMBOL_DIRECTORY_WORKER_ENABLED` | `1` | `0` stops refreshing the searchable symbol directory |
| `SCANNER_SYMBOL_DIRECTORY_REFRESH_MS` | `21600000` | a listing directory changes by the hour at most |
| `SCANNER_SYMBOL_DIRECTORY_TIMEOUT_MS` | `15000` | |
| `SCANNER_SYMBOL_DIRECTORY_MIN_PRUNE_ROWS` | `5000` | below this a refresh is treated as truncated and does not delete |
| `SCANNER_SYMBOL_DIRECTORY_MAX_LIMIT` | `50` | ceiling on `GET /symbols?limit=` |
| `SCANNER_SYMBOL_CLASSIFICATION_WORKER_ENABLED` | `1` | `0` stops refreshing sector and industry |
| `SCANNER_SYMBOL_CLASSIFICATION_REFRESH_MS` | `172800000` | a company's sector does not change |
| `SCANNER_SYMBOL_CLASSIFICATION_TIMEOUT_MS` | `30000` | |
| `SCANNER_SYMBOL_CLASSIFICATION_MAX_SYMBOLS` | `50` | ceiling on `GET /symbols/classification?symbols=` |
| `SCANNER_FINANCIALS_WORKER_ENABLED` | off | only `1` turns the financials worker on; the VM's compose file sets `1` |
| `SEC_EDGAR_USER_AGENT` | — | a contact for SEC, such as `ProCharting ops@example.com`; without an email address or URL in it, SEC statements are skipped and TradingView financials still refresh |
| `SCANNER_FINANCIALS_SEC_SPACING_MS` | `400` | least time between two SEC requests in the process |
| `SCANNER_FINANCIALS_SEC_TIMEOUT_MS` | `20000` | per SEC request |
| `SCANNER_FINANCIALS_TRADINGVIEW_TIMEOUT_MS` | `20000` | per TradingView request |
| `SCANNER_FINANCIALS_BATCH_SIZE` | `10` | symbols per claim, clamped to 1–50; one TradingView request covers the batch |
| `SCANNER_FINANCIALS_IDLE_POLL_MS` | `15000` | sleep when nothing is claimable |
| `SCANNER_FINANCIALS_PREWARM_COUNT` | `500` | largest directory stocks fetched before anyone opens them; `0` turns prewarming off |
| `SCANNER_FINANCIALS_PRICES_ENABLED` | `1` | `0` stops `GET /financials` reading lake closes: `sections.prices` answers `unavailable` and the ratio tabs show their price rows empty |
| `SCANNER_FINANCIALS_QUOTE_ENABLED` | on | on unless exactly `0`; `0` stops the worker's TradingView quote websocket and its symbol description calls (stored quote documents are still served; the `financials_source_status` row reads `disabled`). Pacing, budget and circuit are constants in `src/tradingview-quote.ts` and `src/tradingview-symbol-description.ts` |
| `SCANNER_FINANCIALS_YAHOO_ENABLED` | on | on unless exactly `0`; `0` stops the worker's Yahoo dividend requests, the payout fallback. Limits are constants in `src/yahoo-dividends.ts` |
| `SCANNER_FINANCIALS_FUND_ENABLED` | on | on unless exactly `0`; `0` stops a fund's two websocket sources: the quote websocket's fund session (`tradingview-fund`: fund info, classification, exposure, up to 1,000 holdings, payouts) and the chart websocket's AUM and flow series (`tradingview-fund-series`). Stored fund documents are still served; both status rows read `disabled`. Needs migration 046. Pacing and the fund session's 1,000,000-character cap are constants in `src/tradingview-quote.ts` and `src/tradingview-fund-series.ts` |
| `SCANNER_READY_MARKER_TALLY_ENABLED` | on | on unless exactly `0`; `0` makes `/coverage` run the full ready-marker count statements on every call. Read once at start: on the VM set it in `app.env` and recreate the scanner container |
| `SCANNER_READY_MARKER_TALLY_SHADOW_EVERY` | `40` | every Nth tally call per registry and interval also runs the full count statement; on a difference it logs `[scanner] ready-marker tally mismatch`, returns the statement's answer and drops that tally. `0` turns the comparison off |
| `SCANNER_SOURCE_REVISIONS_ENABLED` | on | on unless exactly `0`; `0` makes the scan's cache identity read `count(*)` and `max(fetched_at)` of `scanner_fundamentals` and `symbol_directory` instead of the revision rows of migration 061. Read once at start: on the VM set it in `app.env` and recreate the scanner container |
| `SCANNER_SOURCE_REVISION_SHADOW_EVERY` | `50` | every Nth identity read with the revisions on also reads the tables in the same statement and logs `[scanner] source revision missed a change` when the tables moved and the revisions did not. `0` turns the comparison off |
| `SCANNER_BASE_ROWS_BY_SOURCE` | on | on unless exactly `0`; the scan's base rows are held per source and joined in process, so a fundamentals or directory move re-reads only that table and a metrics move is patched from its delta. `0` returns to one joined read of every snapshot row whenever any of the three moves. Read once at start: on the VM set it in `app.env` and recreate the scanner container |
| `SCANNER_BASE_ROWS_SHADOW_EVERY` | `100` | every Nth by-source refresh that re-read fundamentals also runs the joined read in the background and logs `[scanner] base-row source shadow: <n> of <m> rows differ`. A scan never waits on it. `0` turns the comparison off |
| `SCANNER_SCAN_MAX_LIMIT` | `500` | |
| `SCANNER_SCAN_MAX_IN_FLIGHT` | `16` | beyond this, 429 |
| `SCANNER_SCAN_MAX_BODY_BYTES` | `131072` | beyond this, 413 |

## Local development

```sh
eval "$(sh services/scanner/scripts/local-env.sh)"
cd services/scanner && npm install && npm run dev
```

```sh
cd services/scanner && npm test
```

The container joins the Supabase stack's network, exactly as `services/market-data` does:

```sh
export POSTGRES_PASSWORD=$(grep '^POSTGRES_PASSWORD=' infra/supabase/runtime/.env | cut -d= -f2)
docker compose -f services/scanner/docker-compose.yml up -d --build
```


## Continuous readiness

Migration 037 and `services/data-quality` add periodic source-version and completion-marker audits. The worker captures per-series source revisions before reading candles and persists them with its snapshot. The auditor requeues stale or missing work without changing an existing queue lease. Default trend lines and the S/R Vol completion marker are computed proactively, including a valid result with no line/zone. The default 15,100-bar trend-line snapshot budget includes 15,000-bar custom lookbacks plus warm-up; a new geometry must finish its first sweep before coverage is complete. See `../data-quality/README.md` for incident history, GitHub alerts, deployment order and capacity limits.


### API and background database capacity

`DB_POOL_MAX` remains the total connection budget for one scanner process. `/health` always gets one connection of its own, so a long scan or `/coverage` read cannot make readiness wait for a request connection. Worker-enabled processes reserve up to two connections for HTTP requests and leave at least two for leadership and background work; the default seven becomes one health, two API and four background connections. Worker-enabled values below four fail startup. API-only replicas give requests the entire budget except the health connection, and need at least two. A saturated snapshot queue therefore cannot consume HTTP connection slots, while readiness still checks the database schema and worker leadership. `/coverage` runs each read in its own read-only transaction with an 8 s `set local statement_timeout` and stops reading when its client disconnects. All pools drain on shutdown.
