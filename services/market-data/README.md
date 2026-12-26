# ProCharting Market Data Lake

A self-hosted candle archive for stocks and indices. It stores every OHLCV bar
it has ever fetched in the self-hosted Supabase Postgres and serves them to the
ProCharting app. The app asks the lake **first**; the lake fetches **only the
missing or inclusive rolling-correction ranges** from Yahoo and consolidated
Alpaca SIP, persists every changed row, and then re-reads Postgres, so the
archive grows and self-corrects with every request. Crypto venues are out of
scope for now — they keep flowing through the existing proxy routes.

## Flow

```text
browser ──► Next /api/stocks + SSE ──► market-data lake ──► Supabase Postgres
                                             │
                                             └─► Alpaca SIP / Yahoo (missing + live tail)
MCP stock candles/backtests ───────── same persisted-lake contract
NASDAQ Trader ─► normalized symbol file ─► backfill CLI ─► Supabase Postgres
```

The lake answers with the exact contract the app's candle routes already use:
`GET ?symbol&interval&limit&endTime` → oldest-first `[ms, open, high, low, close, volume]`
tuples. App integration is a few lines in `app/api/stocks/route.ts` and
`lib/mcp/candles.ts` (`app/procharts/lib/market-data.ts`).
HTTP, SSE, and MCP candle reads fail closed if the lake is unavailable or
`MARKET_DATA_URL` is missing; they never serve an unpersisted provider row.

## API

- `GET /health` → `{ "ok": true, "db": "up" }`
- `GET /candles?venue=stocks|indices&symbol=AAPL&interval=1d&limit=1000&endTime=<ms>&startTime=<ms>&refreshTail=true`
  → tuple array + `X-Market-Data-Source: db|mixed|upstream`,
  `X-Market-Data-Refresh: not-requested|fresh|degraded`, and `X-Market-Data-Bars` headers.
  `startTime` and `refreshTail` are optional; without `startTime` you get the latest `limit` bars
  at or before `endTime`. Live callers set `refreshTail=true` to refresh the inclusive correction
  window before the final database read.
- `POST /ingest` — `{ "venue", "symbol", "interval", "candles": [[ms,o,h,l,c,v], ...] }`
  bulk upsert (max 50k rows) for external/future producers. A successful
  nonempty ingest clears a stale unsupported-series retry marker, but external
  candle extrema are not provider-certified and therefore never initialize or
  widen the resumable ingestion anchor. The backfill CLI writes directly to
  Postgres in the same bulk shape.
- `POST /breadth?universe=<id>` — `{ "symbols"?, "period", "interval": "1d|1w|1M", "limit", "endTime" }`
  → `{ candles, requested, counted }`, the share of a universe's members above their N-day SMA
  (see "Market breadth" below). `symbols` may be left out when `universe` is given; without
  `universe` it is required (1 to 3,000) and the read is computed live. 400 for an unknown
  universe or invalid body, 413 over 128 KB (64 KB without a universe), 429 when two live reads
  are already running, 503 with `retry-after: 60` while `us-stocks`, or an unbuilt list whose live
  read would take over 200,000 daily rows (names x lookback), is being prepared. A live read runs
  in its own transaction under a 20 s `statement_timeout` and answers 502 when it is cancelled.
- `GET /breadth/status` → per stored universe: member and pending counts, algorithm, last build
  and tail write, unapplied change times, whether a night rebuild is due and the newest 50-day
  session; plus untaken change marks and the worker lease.

## Market breadth

The app sends each breadth universe's constituent list with its reads; the lake keeps it in
`market_breadth_universes` (migration 040), and `BreadthWorker` (`src/breadth-worker.ts`) keeps
`market_breadth_sessions` equal to the kernel in `src/breadth.ts` over that list and the stored
daily candles. It runs where `BACKTEST_WORKER_ENABLED` is on unless `BREADTH_WORKER_ENABLED` says
otherwise, and only the holder of the `breadth` row in `market_breadth_leases` writes. Candle
writes mark the earliest changed `stocks`/`1d` time in `market_series_revisions.changed_from`
(migration 037); the worker takes those marks and recomputes the affected range of each universe.

- **Check stored rows:** `npm run verify-breadth -- --universe=all --sessions=300` (in the runtime
  image: `node dist/services/market-data/src/verify-breadth.js --universe=all`). Exit 1 means a
  stored session differs from a fresh computation; differences after an unapplied change are
  reported as pending, and an unbuilt universe prints `not built`.
- **Force a rebuild** without interrupting reads:
  `update public.market_breadth_universes set algorithm = null where universe = 'sp500';`
- **Reset a universe:** `delete from public.market_breadth_universes where universe = 'sp500';`
  (its sessions cascade). The next chart request stores the list again and the worker rebuilds.

## Stock serving and cache contract

- Every stock OHLCV row is stored in Postgres before it is returned through the
  lake API, Next HTTP route, ten-second SSE relay, or MCP. A newly requested
  ticker reads covered history locally and imports only missing/correction
  ranges.
- Yahoo owns forming whole candles. Consolidated Alpaca SIP (`feed=sip`,
  `adjustment=split`) may replace a complete whole row only after the actual
  interval/session close plus the account's 15-minute delay. IEX is never
  canonical, and fields from different providers are never spliced.
- A settled SIP daily high or low that Yahoo (on the SIP close's price basis)
  and SIP's own regular-session 30Min bars both miss by more than 1% is a print
  the daily bar kept and should not have (SPY 2026-02-02 low 69.005 against
  689.42). It is clamped to SIP's intraday reach. The check is best effort:
  with Yahoo unreadable SIP passes unchecked (degraded), and a session whose
  30Min request fails is served from Yahoo's row. A clamped row stays clamped
  because the upsert skips a same-source SIP daily update that only widens the
  extremes with the same open, close and volume.
- A settled 1w/1M bar of a New York stock is the aggregate of the same verified
  SIP daily bars (first open, extremes, last close, summed volume), keyed at New
  York midnight and ranked `alpaca_sip`. Yahoo's own period bars disagreed with
  them (SPY's week of 2024-09-02 opened at the previous Thursday's close, XLE's
  reached a split-unadjusted 90.94). Periods before 2020-07-27, July 2020, the
  forming period, a period with a session SIP has no bar for (Yahoo's untraded
  flat row) and any period holding a disputed SIP session (beyond Yahoo's cent
  rounding) keep Yahoo's bar. The SIP leg gets what is left of the caller's
  `timeoutMs`; a slow or failed one returns Yahoo's rows marked degraded.
- Every tuple retains its whole-row provenance through validation, dedupe,
  quarantine repair, and upsert. PostgreSQL atomically ranks `alpaca_sip` above
  `yahoo`, `legacy`, and `external`, while allowing same-source revisions. A
  Yahoo fallback therefore cannot downgrade an already settled SIP row.
- A key is stored as the caller spelled it, so a US class share or unit can also
  live under the catalogue and Alpaca dot form (`BRK.B`, `AAC.U`) next to the
  Yahoo form (`BRK-B`). Alpaca serves the dot form only up to 1d, and 1w/1M
  come only from Yahoo, which answers the dot form with `Not Found`. A Yahoo
  request therefore tries the key as given and, only on that symbol-level
  `Not Found` for a single-letter dot suffix, retries once as `BRK-B` (`AAC-UN`
  for a `.U` unit). The resolved spelling is kept per process; the stored key
  and provenance do not change. Exchange suffixes Yahoo serves as given
  (`LI.V`, `VOD.L`) are never respelled.
- Alpaca's trading calendar removes pre/post-market source rows and supplies
  actual opens/closes, including early closes. Hourly and larger intraday
  requests use 30-minute SIP source bars; regular-session 1h rows start at
  09:30 New York, then 4h/8h/12h retain the existing Yahoo-compatible UTC-floor
  keys. Daily Alpaca midnight labels normalize to the 09:30 session key. A
  partial final bucket is not eligible until 15 minutes after its actual close.
  Yahoo's rows of a US stock end at the close its chart declares: the one Yahoo
  lists at an early close is dropped whatever its shape. A US stock index keeps
  it, and on `1h` it goes into the bar of 12:30, the day's last.
- The `1h` to `12h` bars of `^VIX`, the Treasury yields and ten more indices are
  made of Yahoo's 5m rows, because their 60m rows also hold prices from before
  the hour. They reach back 60 days (`OVERLAPPING_HOUR_OPEN_CLOCKS`). So are
  `^VIX`'s `30m` bars and the yields' `15m` and `30m` ones, because Yahoo starts
  those of the night session and of a short day at other times (`findBarOpenClocks`).
- One token-owned PostgreSQL lease serializes each series/ten-second bucket, and
  one live operation timeout is clamped to at most eight seconds. A bounded
  process-local map shares only concurrent promises and deletes them on
  settlement. The lake itself has no Redis client. The app keeps a bounded
  7-day envelope of parsed lake output in its Redis cache
  (`app/procharts/lib/stock-candle-snapshot-cache.ts`). That cache is never response
  authority: only a proven refresh re-dates its confirmation, and confirmed
  latest-N results replace their suffix, so Redis cannot resurrect a quarantine or
  deletion
  ([chart-data-loading.md](../../docs/architecture/chart-data-loading.md)). App
  instances sharing it write last-writer-wins, so one instance can briefly
  replace a fresher envelope with an older one. The lake stays authoritative,
  and the relay corrects the tail within one poll. Zustand remains a
  low-frequency control store, while chart pane state owns candle arrays.

## Durable advanced backtests

The `/backtests/*` API and worker accept selected or full-universe runs on every
lake interval: `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `8h`, `12h`, `1d`, `1w`,
and `1M`. Runs freeze the strategy, interval, bar count, UTC `asOf`, optional UTC
date window, universe version, and target order before execution. A window is
stored as paired inclusive `start_time` and exclusive `end_before` midnights while
`as_of` independently freezes real completion time. Both boundaries are null for
legacy/latest-N runs. The worker reads cached completed
candles directly and never fans out to Yahoo or Alpaca during a run.

Native ProScript remains the default. Selected-symbol runs may instead submit
`strategyLanguage: "python"`; full-universe Python is rejected by both request
validation and a PostgreSQL constraint. The isolated `python-runner` does not
execute user Python. It validates a bounded `procharting` AST subset and lowers it to
ProScript, which this service recompiles and executes through the existing v2
engine. The compiler has no database, candles, credentials, host paths, or
published port or network interface in Compose. It serves a Unix-domain socket
from a dedicated volume mounted read-only by market-data and runs as a non-root,
read-only, capability-free, resource- and concurrency-bounded container. The
volume directory is `0770` and the socket is `0660`, both owned by compiler GID
`10001`; Compose grants the non-root market-data process only that supplemental
group, matching the Kubernetes pod's `fsGroup` boundary without making the
socket world-accessible. The client pins `python-ast-v1`, rejects invalid or
oversized HTTP responses, and has
a short timeout. New jobs fail with a retryable 503 while the compiler is busy,
down, incompatible, or returns invalid lowered output. Successful admission
atomically persists the original Python and exact accepted ProScript lowering;
workers and cancellation recovery use only that frozen lowering and never call
the compiler. Migration `014_strategy_backtest_python.sql` adds the durable
language/lowering identity and database constraints, repairs nullable/default
column drift, and readiness verifies both column metadata and canonical validated
checks. Python runs are identified by `python-ast-v1+proscript-v2`; portfolio
allocation, candle selection, metrics, trades, exports, and recovery remain the
ProScript v2 implementation. `/health` performs a real pinned compile when the
runner is configured and reports `python: "up" | "down" | "disabled"`; a dead or
incompatible runner therefore makes the service unready. Corrupt frozen metadata
on one cancelled row is recorded as a bounded integrity error without preventing
later cancellation rows from being finalized.

The public app proxy accepts create requests only after server-side Supabase
bearer verification. It bounds active creates and rolling attempts per account,
IP, process, and global window, and never forwards the bearer token internally.
The app proxy and this service each stream-cap a create body at 128 KiB before
Python compilation or durable admission. MCP callers using a public
`PROCHARTING_API_URL` can provide `PROCHARTING_ACCESS_TOKEN`; callers on the
private service network may use `MARKET_DATA_URL` directly.

Full-universe legacy runs require at least 90% of the requested bars independently
for each symbol. A dated run instead uses 90% of the smaller requested cap and a
deterministic scheduled US regular-session estimate to set a minimum total cached-row
count. The heuristic covers ordinary holidays, early closes, Eastern DST,
partial-today completion, and derived hourly bucket alignment, but not exceptional
exchange closures. Insufficient rows are explicit symbol errors and are excluded
from aggregate metrics. Execution deliberately retains every completed cached
provider candle, including off-session rows: the estimate neither filters or
normalizes sessions nor proves regular-session completeness. Provider/session
composition can therefore differ across symbols, especially intraday; actual row
counts and history bounds expose but cannot remove that comparison limitation.
Intraday provider retention and cache depth can also be shorter than daily history.
Bars remains the trailing per-symbol maximum inside a date window; no pre-window
candles are passed to ProScript. The absolute bar ceiling is 100,000, matching the
existing ProScript runtime guard; actual history can be shorter when the lake has
less completed cached data. The single active full-universe job, lease recovery,
and cancellation are unchanged. Each successful result now persists
its normalized metrics and closed trades atomically; `GET /backtests/:id/trades`
serves that ledger in target/trade order with bounded paging and optional symbol
search. Migration
`009_strategy_backtests_all_timeframes.sql` removes the original daily-only
database constraint. Migration `010_strategy_backtest_date_windows.sql` adds the
paired nullable boundaries. Migration `011_strategy_backtest_trades.sql` adds the
cascading per-trade ledger, and `/health` fails until the durable relation/columns
exist and the daily-only constraint is absent.

The UI starts each interval with a practical recommendation instead of assuming
the maximum is equally available everywhere: 500 for `30m`/`12h`, 900 for `8h`,
520 for `1w`, 120 for `1M`, and 1,000 for the remaining intervals. A trader-entered
bar count is preserved when the interval changes. These are defaults, not limits;
the UI accepts 100–100,000 bars and the durable service contract accepts
2–100,000. Migration `015_strategy_backtest_large_bar_windows.sql` replaces the
original database check with that same ceiling, and readiness fails until its
versioned constraint is present.

Because `4h`/`8h`/`12h` stock rows can be derived from epoch-bucketed hourly
constituents, advanced backtests wait one additional hour before treating those
aggregates as complete. The worker filters all unsafe rows at the frozen `asOf`
and reads two guard rows so this conservative cutoff does not reduce the requested
completed-bar window.

For dated runs, daily candle completion is conservatively the next UTC midnight
after the candle's calendar date, weekly completion is Saturday 00:00 UTC, and
monthly completion is the first UTC midnight of the next month. Weekly/monthly rows
are canonicalized and deduplicated by period before execution. This keeps a
historical Through date inclusive for Yahoo's session-open timestamps while `as_of`
still excludes unfinished current-period candles; legacy null-window runs retain
their prior completion rules. Historical All runs continue to use today's versioned
universe snapshot, so date selection does not remove survivorship bias or restore
delisted constituents.

### Performance Overview contract

The Overview pools closed trades from successful symbols only. ProScript
`initial_capital` is one total USD portfolio budget: the worker divides it equally
by the frozen requested-symbol count before running each symbol, and then applies
`position_size` to that slice. Failed, cancelled, or unprocessed slices remain idle
cash. Net Profit is summed net trade P&L and its percentage is therefore
`sum(netPnl) / initial_capital * 100`, even for partial runs. This is a static
equal-allocation model, not a synchronized combined equity curve. The cross-symbol
`Profitable symbols`, exact `Median symbol return`, and worst symbol drawdown remain
separate from the trade-level scorecard; failed symbols do not enter those or other
symbol/trade denominators.

Trade metrics use the following definitions:

| Metric                            | Formula / rule                                                                                                                                              |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total, winning, losing            | Every closed trade is counted; `netPnl > 0` wins, `< 0` loses, and `= 0` is flat.                                                                           |
| Win rate                          | `winningTrades / totalTrades * 100`; flats remain in Total trades and the denominator.                                                                      |
| Average winner / loser            | Mean positive / negative net P&L. Their percentage details are mean trade returns over the same subsets.                                                    |
| Largest winner / loser            | Greatest positive / most negative net P&L, paired with that same trade's return percentage.                                                                 |
| Average / median return per trade | Arithmetic mean and pooled median of net trade-return percentages. The median is not a median of symbol medians.                                            |
| Profit factor                     | Summed positive net P&L divided by the absolute sum of negative net P&L; no losses with positive profit is `∞`, while no profit and no loss is unavailable. |
| Expectancy                        | `sum(netPnl) / totalTrades`, in account currency.                                                                                                           |
| Average R                         | Mean `netPnl / initialRiskAmount` across only trades with finite, positive initial risk; the eligible count accompanies the value.                          |
| Consecutive wins / losses         | Greatest streak within any one symbol. Flat trades reset both streaks; symbol timelines are never joined.                                                   |
| Average holding period            | Trade-weighted mean `exitIndex - entryIndex` in bars, plus mean `exitTime - entryTime` as wall-clock context.                                               |
| Long vs short                     | Disjoint ledger partitions showing trades, net P&L, win rate, mean return, and profit factor; their counts and P&L reconcile to the overall totals.         |

Initial risk is frozen at entry as quantity times the adverse distance to the
tightest effective protective stop available then. Stop and trailing-stop units
use the closed signal bar under the engine's existing no-lookahead rule; later
trail movement cannot change R. Missing, non-finite, zero, or non-adverse initial
risk excludes that trade from Average R rather than treating it as zero.

The pooled trade median is carried through a deterministic mergeable quantile
sketch capped at 33 centroids. It is exact before compression; after any
per-symbol or aggregate compression, the summary preserves an estimate flag and
the UI marks the value with `≈`. Sketch centroids are internal only: result APIs
always strip them, resumable rows may retain them until aggregation, and run
finalization removes them from per-symbol metrics while persisting only the
median and estimate flag in the summary.

These additions are version 2 of the metrics/summary JSONB documents. Existing
tables require no SQL migration. The total-USD allocation changes durable
execution semantics, so new runs use `BACKTEST_ENGINE_VERSION = proscript-v2`.
The worker can still resume `proscript-v1` jobs with their original independent
per-symbol capital and successful-row denominator, preventing a partially stored
run from mixing capital models; completed historical summaries remain unchanged.
Queued cancellations persist a zero terminal summary immediately. If a worker dies
after cancellation, stale-run recovery rebuilds the summary from stored rows before
removing internal sketches, retaining the full v2 USD denominator. Missing
metrics-version markers identify legacy v1 JSONB rows. If any successful
result in a run lacks the full v2 sufficient statistics, v2-dependent return
distribution, extrema, R, streak, holding-period, and directional fields are
`null` (shown as `—`) instead of zero or a partial aggregate. Net Profit,
trade/win/loss counts, win rate, Profit Factor, average winner/loser money, and
Expectancy remain derivable from v1 rows, alongside the older symbol-distribution
fields. The UI also keeps progress/status counters in their existing strip and
presents each performance metric once, so old capital-weighted, combined win-rate,
and combined profit-factor cards are not duplicated.

## How gap-filling works

For each request the lake reads its cache window, plans missing ranges
(boundary-based: stale **tail** older than `min(interval, TAIL_STALE_CAP_MS)`,
short **head** vs. `limit`/`startTime`), fetches those ranges upstream, upserts
them, and re-reads. Interior gaps (weekends, holidays) never trigger refetches.
`market_fetch_windows` records the actual provider plus only its certified
effective coverage. A requested range already covered by a recent row for the
configured provider is not refetched inside `FETCH_WINDOW_COOLDOWN_MS`, so
closed sessions and known-empty ranges cannot cause request loops or suppress a
different provider. An empty live bootstrap uses `TAIL_REFRESH_BUCKET_MS`
instead, allowing a following live cycle to recover when a temporary zero-candle
provider response clears. Successful on-demand writes merge their candle bounds
into `market_ingestion_state` only when the provider-certified coverage connects to
the existing certified contiguous anchor (or initializes an empty anchor).
Disjoint candle clusters remain cached without widening resumable progress;
restated/forming tail bars self-repair via `ON CONFLICT DO UPDATE`.

Active `refreshTail=true` reads use a rolling correction window covering at
least the SIP delay, one complete candle duration, and polling jitter (eight
calendar days for `1d`) and one atomic PostgreSQL lease per series/ten-second
bucket. Empty bootstraps use a stable negative claim identity derived from the
explicit start or implicit limit, so moving request ends reuse one evidence row
without letting a narrow request suppress a wider one. Each claim has a unique
ownership token; only that owner can complete or release it, while the bounded
stale lease lets a later bucket recover from a dead worker. One live provider
operation uses `LIVE_TAIL_FETCH_TIMEOUT_MS`, clamped to at most eight seconds.
Yahoo owns forming whole candles. Consolidated Alpaca SIP
(`feed=sip`, `adjustment=split`) replaces a complete whole row only after its
calendar-aware interval/session close and the account's 15-minute delay; IEX is
never canonical. The Alpaca calendar filters all intraday source rows to the
regular session, including early closes. `1h` is built from 30-minute bars at the
09:30 New York open; `4h`/`8h`/`12h` reuse those clean hourly rows and retain the
existing Yahoo UTC-floor keys. Alpaca daily New-York-midnight keys normalize to
the 09:30 New York session open before upsert. The final response is always
re-read from Postgres. App/MCP candle reads fail closed if this service is
unavailable or unconfigured; the route never bypasses persistence.
One failed provider leg in an otherwise usable live hybrid marks the refresh
`degraded`; the ten-second SSE relay serves the persisted rows but never labels
that poll `live`. It requests 32 rows for `1m` (ten for other timeframes) so the
15-minute SIP correction horizon is present, and supports both old `symbols`
and new `series=symbol|timeframe` clients during a rolling deployment.

## Database

Schema lives with the other app migrations:
`infra/supabase/migrations/006_market_data_candles.sql` and
`infra/supabase/migrations/007_market_data_backfill_progress.sql`, with candle
integrity checks in `013_market_candles_integrity.sql`, token-owned live leases
in `016_market_fetch_window_claims.sql`, and provider priority/provenance in
`017_market_candle_provenance.sql`. Weekly/monthly legacy duplicates are audited
and removed by `023_market_candles_period_dedupe.sql`; successful provider
restatements mark each audit group complete, while `024_market_candles_period_unique.sql`
enforces one row per calendar period. Yahoo intraday live-quote artifacts are
audited and removed by the candidate-scoped post-service migration
`025_market_candles_intraday_live_quote_cleanup.post-market-data.sql`, after the
canonicalizing provider build is healthy. Compact scanner invalidation uses the
statement-level revision watermark in `018_market_candle_revisions.sql`
(`market_candles`, `market_fetch_windows`, `market_ingestion_state`,
`market_candle_revisions`; RLS on, anon/authenticated revoked). Apply it with the
existing tooling:

```sh
sh infra/supabase/scripts/supabase.sh migrate
```

The all-phase command above is intended for local setup. VM deployment keeps
ordinary, non-deferred migrations before market-data and runs `.post-market-data.sql`
repairs only after the replacement service passes readiness.

The production runtime image contains compiled JavaScript rather than `src/`.
After 023, run bounded repair batches inside the deployed container. Every
attempt gets a timestamp, so later batches rotate past an empty or failed
provider period instead of starving the rest of the queue:

```sh
docker compose --env-file /home/ooo/procharts-supabase/runtime/.env \
  -f services/market-data/docker-compose.yml exec -T market-data \
  node dist/services/market-data/src/repair-period-candles.js --limit=1000 --sleep-ms=250
```

First compare the pending and never-attempted counts with the migration's
post-condition query. Repeat until every pending group has an attempt timestamp,
then explicitly retry or accept each reported empty/failed period. Empty and
failed runs exit nonzero and remain pending; a byte-identical provider candle
still counts as a successful repair and is marked complete.

### Repair session-end quote observations

After deploying the provider fix, `repair-terminal-quotes` removes stored flat,
zero-volume Yahoo/legacy observations exactly at an authoritative Alpaca regular-session
close. It checks only `stocks` rows at `1m`, `5m`, `15m`, `30m`, `1h`, and `4h` for symbols
whose directory exchange is NASDAQ, NYSE, AMEX, ARCA, NYSEARCA, BATS, or CBOE.
Session-open and in-session rows, other providers, and unverified exchanges are preserved.
The calendar accounts for early closes and DST; a missing session is not deletion proof.
A `4h` bar starts at a close only on a full day in summer time (16:00 New York, 20:00Z). `8h` and `12h` bars
never do and are not read. A bar at an early close that has a range or a volume is not such an observation:
`docs/runbooks/2026-12-23-early-close-bars-quarantine.sql` takes those out on short days, and the `4h` to `12h`
bars that hold nothing but the row at the close.

`DATABASE_URL` and the existing Alpaca credential pair are required. `--symbols` and `--intervals` are optional.
On production name both and run it outside US market hours: for a hundred symbols and all six intervals PostgreSQL
can read the whole candle table. `--explain` plans the statement that reads the candidates, with the same symbols
and intervals, and reads no row. It exits nonzero unless an index narrows the read by interval. Run it first, then
a dry-run. Every audit path must be new:

```sh
pnpm --filter @procharting/market-data repair-terminal-quotes --symbols=AAPL --intervals=4h --explain
pnpm --filter @procharting/market-data repair-terminal-quotes \
  --symbols=AAPL --intervals=4h --audit-file=/durable/repairs/terminal-preview.jsonl
pnpm --filter @procharting/market-data repair-terminal-quotes \
  --symbols=AAPL --intervals=4h --apply --audit-file=/durable/repairs/terminal-applied.jsonl
```

In the runtime container, use `node dist/services/market-data/src/repair-terminal-quotes.js`
with the same arguments and an audit path on a durable mounted directory. The JSONL file
backs up every planned original tuple, provider, exact ingestion timestamp, and calendar
proof. OHLCV values are read from stored float bits so low-precision PostgreSQL text
settings cannot change the audited tuple. The file is created exclusively with mode
`0600` and flushed before each delete batch;
keep it after the repair. Deletes compare the original tuple and ingestion timestamp so
concurrent replacements survive. Batches contain at most 200 rows, and normal delete
triggers update source revisions and queue scanner refreshes.

Without `--apply`, the command only reads and reports. Apply requires `--audit-file`.
The final record reports checked, planned, applied, and conflict counts. Configuration,
calendar, audit, or database errors exit nonzero, as do concurrent-write conflicts.
Completed batches remain committed if a later batch fails; rerun with a new audit path
to inspect remaining rows. Repeating the repair does not delete already-removed rows.

Charts and alerts can still get the deleted bars from the app's snapshots until those are refreshed:
[stock route](../../docs/architecture/chart-data-loading.md#stock-current-tail-route-apistocks).

### Repair duplicate daily sessions

`repair-daily` removes `1d` rows Yahoo keyed at its quote clock (`regularMarketTime`, the last
print: usually `20:00:0xZ`, anywhere in the session for a thin name) beside the session's real
bar, the `duplicate_daily_session` issue in data-quality. The runtime image has
no `src/`, so `npm run repair-daily` does not work there; exec the compiled file in the running
lake from the VM. Pick the container by its compose labels, excluding `oneoff` containers: the
nightly sweep (21:30Z until as late as about 04:00Z) runs a `compose run --rm` container with the
same service label. Run it while no deploy is in flight: a deploy replaces the container and
kills the exec. Each series commits on its own, so a rerun is safe.

```sh
c=$(docker ps -q --filter label=com.docker.compose.service=market-data \
  --filter label=com.docker.compose.oneoff=False --filter status=running)
docker exec "$c" node dist/services/market-data/src/repair-daily-candles.js --venue=stocks --dry-run
docker exec "$c" node dist/services/market-data/src/repair-daily-candles.js --venue=stocks
docker exec "$c" node dist/services/market-data/src/repair-daily-candles.js --venue=stocks --dry-run
```

Review the preview first: stock work should be deletes, plus re-keys only where a twin with
volume replaces its day's flat zero-volume placeholder. The last run should report
`deleted=0`. The full-lake key query takes several minutes.

Forex runs the same way with `--venue=forex`. Yahoo keys FX bars only at London midnight Monday
to Friday, and the forex orphans are quotes stamped between Friday's close and Monday's bar, so a
forex orphan is deleted, never re-keyed; its preview should show deletes only (23 on 2026-09-28).

```sh
c=$(docker ps -q --filter label=com.docker.compose.service=market-data \
  --filter label=com.docker.compose.oneoff=False --filter status=running)
docker exec "$c" node dist/services/market-data/src/repair-daily-candles.js --venue=forex --dry-run
docker exec "$c" node dist/services/market-data/src/repair-daily-candles.js --venue=forex
docker exec "$c" node dist/services/market-data/src/repair-daily-candles.js --venue=forex --dry-run
```

`repair-daily` changes nothing for commodities and bonds: Yahoo keys their special days
off-phase for real, and the planner leaves every one of those series untouched.

### Remove New York weekend daily rows

`repair-weekend-daily` deletes `1d` rows keyed at New York midnight on a Saturday or Sunday that
Yahoo never published. Before the ingest stopped minting them, a future's Sunday-evening session
(Monday's, reopened at 18:00 New York) was stored at Sunday 04:00Z: GC=F, CL=F, ZN=F and 13 more
on 2026-09-20 and 09-27. `repair-daily` cannot see them because they sit on the canonical 04:00Z
phase. For every candidate the command re-reads Yahoo's daily response for that series and deletes
the row only when the listing is on New York time, Yahoo has no valued row at the key (absent or a
null placeholder), and Yahoo has valued rows on both sides of it. Each row is printed with that
proof. Everything else is kept and printed with the reason.

Deploy the ingest fix first, or the next Sunday evening mints the rows again. The default venues
are indices, forex, commodities and bonds. A future outside the seed catalogue is stored under
`stocks` (ES=F, without weekend rows on 2026-09-29); `--venue=stocks` checks those too, one query
per stock series (about 22,600).
Without `--apply` the command only reads. With it, all planned rows go in one transaction.

```sh
c=$(docker ps -q --filter label=com.docker.compose.service=market-data \
  --filter label=com.docker.compose.oneoff=False --filter status=running)
docker exec "$c" node dist/services/market-data/src/repair-weekend-daily-candles.js
docker exec "$c" node dist/services/market-data/src/repair-weekend-daily-candles.js --apply
docker exec "$c" node dist/services/market-data/src/repair-weekend-daily-candles.js
```

On 2026-09-29 production held 19 such rows in 16 series, so the first run should list at least
those as `delete` lines, with no `keep` lines. The last run should report `planned=0`.

### Restore weekday daily rows the next session overwrote

`repair-evening-daily` restores `1d` rows keyed at New York midnight on a weekday that hold the
next session's evening instead of their own day. Before the ingest stopped it, every evening poll
after the 18:00 New York reopen wrote the next session's first hours onto the current day's key.
Yahoo restates the day after midnight and the next poll heals the row. When Yahoo serves that day
as a null placeholder instead, the overwrite stays: GC=F 2026-09-28 held Tuesday's open 4150.1.

For every weekday row that Yahoo's continuous series leaves unvalued, the command re-reads Yahoo
and replaces the row only when all of these hold:

- the listing is on New York time;
- the stored row is a prefix of the next valued session (same open, range inside it, no more
  volume);
- that next session has settled;
- one futures contract (`GCZ26.CMX` for GC=F) has a valid row at the key and equals the continuous
  series exactly on the sessions before and after it.

The replacement is that contract's own daily row. A 1h or 1m fold would not match Yahoo's daily
bar, whose close is the settlement price. Everything else is kept and printed with the reason. The
command reads every Yahoo venue; under `stocks` it reads only `=F` symbols (ES=F). Without
`--apply` it only reads. With it, all planned rows are updated in one transaction, each only while
it still holds the stored values the plan proved.

Deploy the ingest fix first, or the next weekday evening overwrites a row again. Run it after New
York midnight, once the session after the damaged day has settled; before that, the row is kept as
`still forming`.

```sh
c=$(docker ps -q --filter label=com.docker.compose.service=market-data \
  --filter label=com.docker.compose.oneoff=False --filter status=running)
docker exec "$c" node dist/services/market-data/src/repair-evening-daily-candles.js
docker exec "$c" node dist/services/market-data/src/repair-evening-daily-candles.js --apply
docker exec "$c" node dist/services/market-data/src/repair-evening-daily-candles.js
```

On 2026-09-29 production held one such row, GC=F 2026-09-28, which becomes GCZ26.CMX's Monday
(O 4315, H 4315.6, L 4143.1, C 4168.4, V 140092). The last run should report `planned=0`.

## Run locally

Prereqs: the Supabase stack is installed and running
(`sh infra/supabase/scripts/supabase.sh start`).

```sh
eval "$(sh services/market-data/scripts/local-env.sh)"   # exports POSTGRES_PASSWORD + DATABASE_URL

# Option A — Docker (joins the supabase_default network):
docker compose -f services/market-data/docker-compose.yml up -d --build

# Option B — bare metal dev loop (no build step, Node ≥ 22.7):
cd services/market-data && npm install && npm run dev
```

The service listens on `127.0.0.1:8080`. Point the app at it:

```sh
# app/procharts/.env.local
MARKET_DATA_URL=http://127.0.0.1:8080
```

The root `docker-compose.yml` `include:`s this service, so the full stack
(app + redis + market-data) also comes up with `docker compose up` from the
repo root (app gets `MARKET_DATA_URL=http://market-data:8080` automatically).

## Backfill (collect as much history as possible)

```sh
eval "$(sh services/market-data/scripts/local-env.sh)"
cd services/market-data

# bare metal:
npm run backfill -- --symbols=AAPL,MSFT,^GSPC --intervals=1d,1w
npm run backfill -- --symbols=AAPL --intervals=1h --from=2022-01-01
npm run backfill -- --symbols-file=symbols/us-stocks.txt --intervals=1d,1w,1M

# or in the container:
docker compose -f docker-compose.yml run --rm market-data \
  node dist/backfill.js --symbols=AAPL,MSFT --intervals=1d
```

Walks backwards from `--to` (now) until upstream is exhausted or `--from` is
reached; resumable via `market_ingestion_state`. On reruns it first refreshes
the recent tail forward from the stored newest candle in provider-safe windows,
so interrupted runs cannot strand an interior gap, then resumes older history.
Known-empty Yahoo terminal coverage is cached for 30 days in the provider-keyed
`market_fetch_windows` table. A retention-clamped empty suffix certifies only
the range Yahoo actually served, so backfill resumes immediately before that
suffix; Alpaca mode uses separate cache evidence. Wall-clock tail cursors record
the provider actually used and advance only across that fetch's effective
coverage, including valid no-trade windows, without inventing candle bounds. A
retention-clamped Yahoo fallback is marked non-contiguous so later Alpaca depth
can revisit the gap. A non-contiguous cursor is provenance only: the next run
retries from `newest_time` (the newest certified candle), never from that cursor.
Conversely, a cursor marked contiguous is part of the certified frontier, so a
later nonempty page can advance candle bounds through preceding no-trade pages.
Only a canonical default full-history probe (no explicit `--from` or `--to`)
that exhausts with no candles gets a provider-tagged 24-hour unsupported retry
marker; a bounded probe fails without poisoning future full history, and a
different configured provider bypasses the marker. Before processing symbols,
the CLI validates the database connection, permissions, and all three required
tables.
A symbols file is one symbol per line, supports full-line/inline `#` comments,
normalizes to uppercase, validates Yahoo syntax, and deduplicates in file order.

Yahoo retains 1m for about 30 days but only accepts seven-day request pages;
the CLI pages through the full retention window. It caps 5m/15m/30m at 60 days
and 1h/4h/8h/12h at about 730 days; daily/weekly/monthly go back decades. Caps
are evaluated against the current time with a six-hour safety margin, and a
wholly expired page is treated as exhausted rather than sent upstream as a
known 422. Only canonical provider no-data shapes count as exhausted; a nonempty
Yahoo/Alpaca payload with no usable bars throws. Transient connection,
response-body, 429, and 5xx failures make up to three attempts.
When Alpaca pagination or the result limit drops an older prefix, coverage
starts at the earliest retained candle rather than certifying discarded bars.
`--sleep-ms` (default 250) throttles between windows; `--max-windows` (default 50) bounds each tail/history phase (up to twice that many windows on a resumed
series).

Backfill exit contract:

| Status                                        | Meaning                               | Full-US runner behavior                            |
| --------------------------------------------- | ------------------------------------- | -------------------------------------------------- |
| `0`                                           | Every series completed                | Continues/finishes successfully                    |
| `10`                                          | One or more individual series failed  | Records the interval, continues, then returns `10` |
| Any other nonzero (`2` for a fatal CLI error) | Database/schema/CLI/container failure | Aborts immediately and propagates the status       |

Status `10` is the steady state for the `stocks` venue and does not fail the scheduled
workflow. The universe carries thousands of warrants, units and rights Yahoo has no data
for, so a clean `0` is unreachable; treating `10` as failure kept the nightly run red on
every single execution and hid two real defects underneath it. Fatal statuses still fail,
and the freshness audit below turns a stale bellwether into a red run. Note what that does
not cover: a dozen mega-caps say nothing about the other 12,800 symbols, so a sweep that
fails across half the universe still passes if those twelve happen to succeed. The workflow
prints the per-series failure count per venue for exactly that reason -- the absolute number
is noise, a jump in it is not.

With `BUILD_IMAGE=0` the runner no longer trusts Compose's `image:` default. The deploy
starts the lake with `MARKET_DATA_IMAGE` set to the released GHCR tag, so a scheduled run
that left the variable unset silently executed `procharting-market-data:local` — an older
build that rejected `--venue=forex|commodities|bonds` while the running lake accepted them.
The runner now reads the reference off the running container, logs it, and fails with status
`2` when no lake container is running rather than falling back to a stale tag. Pin it
explicitly with `MARKET_DATA_IMAGE` to override.

### Is the stored tail actually current?

```sh
bash services/market-data/scripts/audit-tail-freshness.sh
```

The sweep's exit status cannot answer this: it reports `done, N rows written` for symbols
whose stored tail never moved. The audit ranks a set of mega-cap bellwethers against the
newest session any of them holds, so it needs no trading calendar — one session of spread is
normal, because a symbol nobody has viewed lacks the forming bar a viewed one already has,
while two means the sweep did not do its job. A separate absolute floor
(`AUDIT_MAX_AGE_DAYS`, default 5) catches the case where every symbol is equally stale and
the ranking therefore sees nothing. It runs through `docker compose exec` against the
deployed lake, so it needs no image resolution of its own. Exit `0` current, `1` stale,
`2` could not run. Knobs: `AUDIT_VENUE`, `AUDIT_INTERVAL`, `AUDIT_SYMBOLS`,
`AUDIT_MAX_SESSIONS_BEHIND`, `AUDIT_MAX_AGE_DAYS`.

### Full US exchange-listed universe

`scripts/fetch-us-symbols.mjs` downloads NASDAQ Trader's cross-exchange
`nasdaqtraded.txt`, removes test issues and symbol forms Yahoo cannot address,
normalizes class-share dots (`BRK.B` → `BRK-B`), then deduplicates and sorts.
The download uses a 30-second timeout, structural/count validation, transient
retries, and atomic replacement; failed writes or renames clean their temporary
file. The 2026-08-07 snapshot contains 12,690 common stocks, ETFs, and other
accepted exchange-listed securities; unsupported upstream instruments are
reported rather than silently counted as complete.

Run the host-side orchestrator from the repository checkout on the VM:

```sh
ALLOW_LARGE_BACKFILL=1 \
  bash services/market-data/scripts/backfill-us-market.sh
```

It refreshes its runtime symbol file, builds the current image once, and runs
all intervals sequentially in deepest-first order:
`1d 1w 1M 1h 4h 8h 12h 30m 15m 5m 1m`. Each interval continues after
individual-series errors reported with status `10`; the runner returns `10` at
the end if any interval had partial failures. Every other nonzero status aborts
immediately. Re-running is safe and resumes from stored bounds.
The runner requires `flock` and keeps its exclusive job lock in the selected
Supabase runtime, so changing the symbols work directory cannot bypass it.
Avoid rebuilding the production market-data image while the runner is active:
the current one-off interval container keeps its image, but a later interval
could otherwise resolve a newly replaced `procharting-market-data:local` tag.
`REFRESH` accepts only `0` or `1`. With `USE_ALPACA=1`, the app env is sourced in
an isolated subshell and only the four supported Alpaca credential variables
are imported. The image build is fatal before any interval starts; a Docker
build status `10` is remapped to `2` so `10` remains reserved for partial
backfill results.

Operational knobs:

| Var                                | Default                                      | Purpose                                                               |
| ---------------------------------- | -------------------------------------------- | --------------------------------------------------------------------- |
| `INTERVALS`                        | all 11 above                                 | Space-separated interval order/subset                                 |
| `SLEEP_MS`                         | `300`                                        | Delay between upstream windows                                        |
| `MAX_WINDOWS`                      | `1000000`                                    | Per-phase cap; a resumed series can use up to 2×                      |
| `SYMBOLS`                          | `/tmp/procharting-market-data/us-stocks.txt` | Runtime symbol-file path                                              |
| `REFRESH`                          | `1`                                          | `0` reuses an existing nonempty file; accepts only `0` or `1`         |
| `PROCHARTING_SUPABASE_RUNTIME_DIR` | `/home/ooo/procharts-supabase/runtime`       | Supabase runtime containing `.env`                                    |
| `PROCHARTING_MARKET_DATA_WORK_DIR` | `/tmp/procharting-market-data`               | Runtime symbol-list directory                                         |
| `PROCHARTS_ENV_FILE`               | `/etc/procharts/app.env`                     | Optional Alpaca credential file                                       |
| `USE_ALPACA`                       | `0`                                          | Set `1` to load deeper intraday credentials from `PROCHARTS_ENV_FILE` |
| `ALLOW_LARGE_BACKFILL`             | —                                            | Required whenever intraday intervals are selected                     |
| `MIN_FREE_GB`                      | `200` Yahoo / `1000` Alpaca                  | Host disk preflight (`0` bypasses; maximum `1000000`)                 |

Capacity matters: the 2026-08-07 snapshot is 12,690 × 11 = 139,590 logical
series before multi-window history. Yahoo-capped ingestion can still produce
hundreds of millions of rows; Alpaca depth back to 2020 can produce billions.
The runner therefore requires explicit intraday acknowledgement, checks host
free space, defaults to bounded Yahoo retention, and only enables Alpaca when
explicitly requested.
Request-time gap-fill keeps actively viewed symbols current between bulk runs.

The service test suite covers upstream parsing/retries and actual-provider
coverage, tail resume/provenance, CLI failure classification, runner
build/lock/exit safeguards, gap planning, database provenance, and
symbol-universe parsing/downloading/atomic writes (193 tests: 192 pass plus one
expected real-`flock` skip on this macOS host).

## Configuration

| Var                                           | Default               | Purpose                                                                                 |
| --------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                | — (required)          | Postgres connection (Supabase `postgres` db)                                            |
| `PORT`                                        | `8080`                | HTTP listen port                                                                        |
| `DB_POOL_MAX`                                 | `4`                   | pg pool size                                                                            |
| `FETCH_TIMEOUT_MS`                            | `12000`               | upstream fetch timeout                                                                  |
| `LIVE_TAIL_FETCH_TIMEOUT_MS`                  | `8000` (max `8000`)   | live-tail upstream timeout, bounded below the 10-second refresh cadence                 |
| `TAIL_STALE_CAP_MS`                           | `14400000` (4h)       | tail staleness cap: `min(interval, cap)`                                                |
| `TAIL_REFRESH_BUCKET_MS`                      | `10000` (max `10000`) | shared wall-clock bucket for one live-tail refresh                                      |
| `TAIL_REFRESH_LEASE_MS`                       | `20000`               | database-clock expiry for a stalled live-tail owner                                     |
| `FETCH_WINDOW_COOLDOWN_MS`                    | `3600000` (1h)        | provider-keyed covering-window refetch cooldown                                         |
| `MAX_LIMIT`                                   | `5000`                | `limit` ceiling (mirrors the app route)                                                 |
| `ALPACA_API_KEY` / `ALPACA_API_KEY_ID`        | —                     | optional SIP key id; either alias enables consolidated US stock history                 |
| `ALPACA_SECRET_KEY` / `ALPACA_API_SECRET_KEY` | —                     | matching SIP secret-key aliases                                                         |
| `PYTHON_RUNNER_SOCKET_PATH`                   | empty outside Compose | absolute AST compiler Unix-socket path; Compose uses `/run/python-runner/compiler.sock` |
| `PYTHON_RUNNER_URL`                           | empty                 | optional HTTP compiler origin for local development; mutually exclusive with the socket |
| `PYTHON_RUNNER_TIMEOUT_MS`                    | `2000`                | compiler request timeout, clamped to 100–10,000 ms                                      |
| `BREADTH_WORKER_ENABLED`                      | as backtest worker    | run the market-breadth worker here (`0` off); follows `BACKTEST_WORKER_ENABLED`         |
| `BREADTH_POLL_MS`                             | `30000`               | worker tick                                                                             |
| `BREADTH_TAIL_INTERVAL_MS`                    | `300000` (5 min)      | minimum spacing of one universe's tail passes                                           |
| `BREADTH_TAIL_HORIZON_DAYS`                   | `45`                  | oldest change a tail pass applies; older ones wait for a night rebuild                  |
| `BREADTH_LEASE_MS`                            | `180000` (min 150000) | worker lease length                                                                     |
| `BREADTH_BUILD_CHUNK_MEMBERS`                 | `10`                  | members per full-build read; one read over 60 s discards the build                      |
| `BREADTH_TAIL_CHUNK_MEMBERS`                  | `250`                 | members per tail-pass read                                                              |
| `BREADTH_MEMBERSHIP_SETTLE_MS`                | `900000` (15 min)     | how long a changed list must stay unchanged before a build adopts it                    |
| `BREADTH_NIGHT_START_HOUR_UTC` / `_END_`      | `2` / `12`            | window for night rebuilds and `us-stocks` list changes                                  |
| `BREADTH_MAX_BUILD_AGE_DAYS`                  | `7`                   | rebuild a universe whose last full build is older                                       |

App-side candle routing uses `MARKET_DATA_URL` to enable the mandatory lake
boundary and `MARKET_DATA_TIMEOUT_MS` (default `14000`) for ordinary lake calls.
The ten-second relay supplies its own shorter request bound, while the
lake's live operation remains capped at eight seconds. `REDIS_URL` enables the app's
shared caches, including the guarded 7-day candle envelope described above. The stream cadence itself is
the fixed `STOCK_STREAM_POLL_MS = 10000` contract, not a deployment variable.

## VM deployment

Automatic: merging to `main` triggers the `Deploy VM` workflow
(`.github/workflows/deploy-vm.yml` → `scripts/deploy-vm.sh`), which runs the
Supabase migrations, then builds/starts the lake container next to the Supabase
runtime (`docker compose --env-file <runtime>/.env up -d --build`), exports
`MARKET_DATA_URL=http://127.0.0.1:8080` into the app process environment on
every deploy (persisted across reboots via `pm2 save`; also appended to
`/etc/procharts/app.env` when that file is writable — an admin-set value
always wins), and rebuilds/restarts the app. Once that lake URL is configured,
stock candle HTTP/SSE/MCP reads and the durable advanced backtester all fail
closed rather than bypassing persistence through a direct upstream. With lake
deployments enabled, the release therefore requires a healthy database/schema
and a nonempty
`/backtests/universe` whose total, SHA-256 hash, and derived version match the
repository snapshot, and the same exact snapshot through the rebuilt app proxy.
Missing Supabase/Docker prerequisites and truncated or substituted catalogs fail
as well. Deployment readiness also runs a real Python-to-ProScript compilation
from the market-data container over the shared Unix socket, proving the same
networkless transport used by admission. A service failure prints Compose status
plus the last 120 market-data and Python-compiler log lines and fails the workflow
instead of reporting a healthy production release.
Set `PROCHARTS_MARKET_DATA_DEPLOY=off` on the runner to bypass both lake and proxy
gates explicitly; `PROCHARTS_MARKET_DATA_PORT` changes the port on both sides.

The image build copies the repository-root `package.json` before compiling the
shared ProScript source. That manifest is the NodeNext ESM boundary; omitting it
causes Docker-only CommonJS output even though local builds remain ESM. The build
imports the emitted module and requires `compileProScript`, preventing that
module-format mismatch from reaching runtime again.

Manual equivalent on the VM, in the repo checkout:

```sh
docker compose --env-file /home/ooo/procharts-supabase/runtime/.env \
  -f services/market-data/docker-compose.yml up -d --build
```

The port is bound to localhost only; the app reaches it over the loopback
interface. No auth token is needed as long as the port stays unpublished —
keep it that way.

## Tests

```sh
cd services/market-data
npm test          # unit: gap-fill planning, yahoo/alpaca parsing, aggregation
npm run build     # typecheck + emit dist/
cd ../..
bash scripts/tests/deploy-vm.test.sh
docker build -f services/market-data/Dockerfile .
```

The unit suite also covers symbols-file parsing, NASDAQ universe parsing and
download retry, forward tail-resume planning, Yahoo retention/request-span
separation, expected no-data exhaustion, and Alpaca failure preservation.
