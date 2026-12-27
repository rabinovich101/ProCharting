# Continuous data quality

> **Something is broken right now?** Go to the runbook:
> [`docs/runbooks/data-quality.md`](../../docs/runbooks/data-quality.md). This page is the
> reference for how the service works; the runbook is what to do about it.

This private service compares provider OHLCV against the persisted candle lake, repairs verified differences, and supervises scanner readiness. It runs independently of chart requests and scanner calculations.

## Daily quote consistency

The service also audits the actual stock snapshot API used by watchlists and
selected-symbol details. It independently identifies the quote's preceding US
trading session with Alpaca's calendar, fetches that exact daily close from Yahoo,
and verifies the reported baseline, dollar change, and percentage. It does not call
the app's calculation helper or infer the previous session from whichever candles
happen to be present.

The default five-minute pass checks ALAB and 18 other liquid stock/ETF sentinels.
Eligible non-sentinel `stocks/1d/tail` jobs audit their quote after completing the
existing candle audit. Those checks follow the candle queue's measured backlog and
deferral; the five-minute setting is not a universe-wide coverage guarantee. A
non-sentinel symbol's quote is audited at most once per `DATA_QUALITY_RECHECK_MS`,
counted between candle audit starts. A healthy series' ordinary recheck and a
session census promotion start its candle audits at least that far apart, so neither
loses a quote audit. Sooner turns skip the quote: the live lane's (a charted series'
candles are re-audited every 15 to 25 seconds), a failing audit's backoff retries,
and a forced re-queue. An open quote incident on a charted symbol is therefore
rechecked at most once per `DATA_QUALITY_RECHECK_MS`; once its chart closes, at the
series' next ordinary audit, which deferral can push out to
`DATA_QUALITY_UNSUSPECTED_FLOOR_MS`. The interval is kept in memory, so after a
restart a symbol audited shortly before it can be audited once more.
`/status.verification.quotes` reports the scope, configured symbols/cadence, and
latest completed batch (`latestBatch`, `lastCompletedAt`). That is often the one-symbol
audit after a daily tail job, so the sentinel batch is also reported on its own:
`sentinelBatch` and `sentinelCompletedAt`, null until the first sentinel run checks a
symbol. Per-job audits never write them. US-listed `EQUITY`/`ETF` instruments in
`America/New_York` are supported. Other calendars and overnight futures are
explicitly unverified. Existing Alpaca credentials are required for the calendar.

Snapshots expose the regular quote time and selected previous-close time in epoch
milliseconds. Missing timestamps, missing exact prior closes, provider failure,
and unresolved split adjustments create unavailable outcomes. On a dividend's
ex-date Yahoo's official previous close is the prior close less the dividend, so
the snapshot leaves `previousCloseTime` null and the audit is unavailable
(`snapshot_provenance_unavailable`) until the next session trades. A symbol the snapshot
route reports as having no quote at all (its 404 lists it as `not_found` or
`no_quote_baseline`) is unavailable with reason `snapshot_not_quoted`. A per-series
audit then holds the symbol for 24 hours (a `quote-hold:stocks:<SYM>` lease row), so
it is not asked again on every candle audit. While the hold is live, the worker
resolves its own `service:quote-worker:<SYM>` failure for that symbol. The sentinel
pass is never held. Both unavailable
and mismatched outcomes keep the same `quote_consistency` incident group open;
only independently verified healthy data resolves it. Half-cent and 0.005
percentage-point tolerances allow display rounding, without comparing
dividend-adjusted closes. Per-symbol ownership fences reject expired or superseded
results, including late healthy responses. Auditing reports problems; it does not
rewrite provider quotes.

| Variable | Default |
| --- | --- |
| `DATA_QUALITY_QUOTE_AUDIT_ENABLED` | `1` |
| `DATA_QUALITY_QUOTE_SNAPSHOT_URL` | `https://tradingvoo.com/api/stocks/snapshots` |
| `DATA_QUALITY_QUOTE_AUDIT_MS` | `300000` |
| `DATA_QUALITY_QUOTE_SYMBOLS` | `ALAB,SPY,QQQ,IWM,APP,VST,STRL,NVDA,CRM,SKHY,MU,AAOI,MRNA,META,SMCI,AMZN,WDC,AAPL,MSFT` |

The symbol list is limited to 50 US-style symbols. The existing fetch timeout
bounds each request; reference calls run in pairs, and calendar windows are cached
for six hours. Configure a different snapshot URL for a non-production deployment.
No environment files are edited by the implementation.

Run the unit tests with `npm test`. The real PostgreSQL quote integration test uses
its own empty `DATA_QUALITY_QUOTE_TEST_DATABASE_URL` ending in
`/data_quality_quote_test`. Set `DATA_QUALITY_BROWSER_TEST=1` to verify incident
lifecycle through the private operations API with Chromium/DevTools. See
[`daily-quote-monitor.md`](../../docs/verification/daily-quote-monitor.md).

## Coverage and repair

- The instrument catalogue, existing ingestion state, scanner snapshots, and per-series candle revisions seed durable audit jobs for `1d`, `1w` and `1M`. A symbol with no daily history is included.
- Shorter intervals are seeded only for series that already exist in `market_ingestion_state` or `market_series_revisions`: seeding them from the catalogue is the full-universe intraday ingestion `services/market-data/scripts/backfill-us-market.sh` refuses without `ALLOW_LARGE_BACKFILL=1`. `DATA_QUALITY_ALLOW_LARGE_BACKFILL=1` restores catalogue-wide seeding; jobs an earlier catalogue-wide pass left behind for series that do not exist are retired. `/status` reports both interval sets under `seeding`, so the bounded coverage is visible.
- All eleven stored intervals are audited by default: `1m,5m,15m,30m,1h,4h,8h,12h,1d,1w,1M`. The supported lake venues are stocks, indices, forex, commodities, and bonds, plus `stocks_extended` (a US stock's extended-hours series, migration 050), which is audited at its stored intraday intervals only. Direct Binance spot/futures feeds and the scanner's derived two-hour interval are outside this lake service.
- Tail checks compare recent actual provider bars, including their current close. History checks walk backward in bounded windows through provider retention. An intraday window lies wholly inside what Yahoo keeps of its bars or wholly before it, and is at most 200 days long where Alpaca serves the series: a longer one is never covered by one request, and its walk would ask for it for ever (`docs/architecture/market-data-lake.md` § Candle audits). Weekends, holidays, and certified empty historical windows are not invented gaps.
- A settled history row the provider serves invalid can never be stored (the lake's CHECK constraints refuse it), so a history step reports it (`provider-invalid-candles`, issue kind `provider_invalid_candles`, `details.invalidTimes` and `invalidRules`) and moves on, unless invalid rows are over half the window or the lake stores a row at that time. The tail keeps retrying such a row. A window the provider answers empty over stored history is asked again twice within the step, then stepped past unverified; it vouches for no first bar, so the inception marker is never drawn from it. Serialization failures are retried twice before a step is deferred, and `details.conflict` tells them from a concurrent write. The runbook's "Stuck or never-started history walks" lists every reason.
- Repairs use the same provider priority, validation, settlement, and period rules as ordinary ingestion. A source revision captured before the provider request fences the transaction: a newer concurrent write forces a retry. Each repair is checked by rereading storage. Sharing those rules means a rule that refuses a write refuses the repair too: a 1w/1M forming period whose guard rejected the candle reread unchanged and reported `unresolved` on every attempt until the period rolled over, with `details.rejected` the only signal. That guard is now a per-field merge rather than an all-or-nothing rejection (see `docs/architecture/market-data-lake.md` § Persistence rules), so only a key move is refused. The reread follows the merge too: a forming Yahoo 1w/1M bar whose stored high, low and volume already contain the provider's is verified, because the lake keeps the wider value and exact equality reported every such repair as `unresolved` with `details.rejected` at 0.
- Ordinary forming-candle updates are persisted without opening incidents. The exception is a US stock's daily row for a session that has not settled (before 16:15 New York): the live path owns it, so the audit neither compares nor writes it (`details.unsettledSkipped`), and its coverage receipt ends before that row. Stored, it held /scanner at the audit's moment, because a stored session wins over the scanner's session bar (`docs/architecture/market-data-lake.md` § Candle audits). Missing bars, settled revisions, invalid rows, unavailable providers, rejected repairs, and incomplete provider coverage remain distinct in recorded results.
- Two of every four scheduling turns prefer series recently requested by live charts; another serves the ordinary tail queue and another serves history. Live request claims identify activity; the auditor cannot promote itself through its own writes. Failed checks retain their cursor and use bounded exponential retry.
- The history turn serves prioritized walks first (`priority_until` on a `history` job). Discovery gives every new daily history walk a day of priority, so a new listing's first steps do not wait a round of the universe; a batch the prioritized walks do not fill takes ordinary jobs. A walk keeps it until a step finds a window empty at the provider and in storage (`verified-empty-history`, the step that writes the [inception marker](../../docs/architecture/market-data-lake.md#listing-inception-marker)) or its cycle ends. An operator restarts and prioritizes chosen walks with `docs/runbooks/2026-11-15-history-walk-restart.sql`. While prioritized walks are due, the ordinary history queue waits.

`DATA_QUALITY_RECHECK_MS` is a floor on how soon a series may be re-examined, **not a universe-wide freshness guarantee**, and at full scale the two are orders of magnitude apart. Do not read it as a cadence: `/status` reports `coverage`, one row per mode and interval with three ages. `sweep_age_seconds` is how long ago the least recently checked series was verified, and is null while any series in that group has never been reached. `oldest_check_age_seconds` is the same age over the checked series only, null only when none was ever checked. `unchecked_wait_seconds` is how long the longest-waiting never-checked series has been due (a never-checked job's `next_check_at` is its creation time or earlier), null when none is waiting. A newly seeded series waits in the same queue as every other, so these two tell a two-day wait for new series from a stuck queue. The target the health page compares these ages with is `verification.sweepWithinMs` (`tail`, `history`), from `DATA_QUALITY_TAIL_SWEEP_SLO_MS` and `DATA_QUALITY_HISTORY_SWEEP_SLO_MS`. `verification.guaranteedWithinMs` is the deferral ceiling (`DATA_QUALITY_UNSUSPECTED_FLOOR_MS`), not a sweep promise. The defaults, 96 hours for tail and 7 days for history, come from production, read-only, on 2026-12-09 at 13:54 UTC (`now() - min(checked_at)` per mode and interval). Tail: 75.9 hours on `1d`, 57.0 to 57.9 on `1w`/`1M`, 52.1 to 52.4 on the eight intraday intervals; the tail queue's head `next_check_at` was 52 hours old, so a series is re-verified about 52 hours after it falls due and `1d` adds up to the 24-hour deferral floor. History: 121.0 hours on `1w`/`1M`, 97.0 on `1d`, 88 to 119 on intraday intervals; the history queue's head was 97 hours old. Never-checked series had waited at most 47.4 hours (tail) and 53.0 hours (history). 160,518 jobs, about 3,350 completed audits an hour, with provider calls shared with the lake and the nightly job under Alpaca Basic's 200 a minute. The defaults sit about 25% (tail) and 40% (history) above the measured oldest check, so the page reports a slowdown from this baseline; they are not a claim that every series is verified daily. Provider latency, rate limits, catalogue size, and concurrency determine sweep time. At 13,012 symbols and eleven intervals, two workers with a one-second batch delay need at least 26.5 hours for an ordinary tail sweep even with instant provider calls and no active-series demand. Initial history coverage takes longer. Active series receive priority; `/status` reports due and unchecked jobs so backlog is visible. Repairs start within an audit when a confirmed difference is found. Increase capacity only within provider and database limits.

## Suspecting a gap without a provider

Every audit costs a provider round trip, so the sweep's cost follows the size of the market rather
than the number of defects. `market_sessions` is a census of the bar times the lake already holds:
how many distinct symbols share each of the most recent times on a venue. A time most symbols share
was a trading session, and a series absent from one is worth asking about first.

This is a candidate filter, never a verdict. It cannot prove a gap and never records one — a
suspect series is pulled into the same `priority_until` lane live charts use, and the ordinary
audit and the provider still decide. That is what keeps a derived calendar from inventing gaps on
holidays, halts and untraded sessions: nothing here writes an outcome. A series the census says
nothing about keeps its ordinary turn; it is never deferred, because the census cannot see a gap
the whole venue shares.

Daily bars only. The reasoning needs an untraded period to still produce a row, which holds for
daily stock bars and not intraday, where a minute nobody traded has no bar at all and every thin
symbol would look gappy. Weekly and monthly bars are excluded for a different reason: their stored
timestamp is the provider's own rather than a canonical period key, so one calendar week can sit
under different times for different symbols.

Four bounds keep it honest, and each has a test that fails without it. A time needs three symbols
*and* half the window's busiest time before it counts as a session — the floor is what carries a
small venue like `indices`, where half the peak is below three, and the fraction is what carries a
large one. A series is only measured against the `market_ingestion_state` coverage it actually has,
so a late listing, a delisting and a partly-held symbol are absences rather than gaps. Nothing
older than the tail lane's eight-day reach is suspected, because a promotion that lane cannot act
on is a wasted round trip. And a series the audit has already checked within `DATA_QUALITY_RECHECK_MS`
is not re-promoted: a permanent absence the provider agrees with would otherwise re-arm itself every
census tick, since a healthy audit resets the attempt counter.

Two things are suspected, not one. A series missing a bar at a time its venue clearly traded is
the obvious case. The second matters as much and is easy to miss: a series whose coverage stopped
while the venue kept going has no expected time left *inside* its own range, so an interior-gap
test alone could never see it — the failure most worth catching. It is bounded to series still
reaching into the window, so a symbol that stopped months ago is inactive rather than permanently
suspect.

## Skipping the provider for a series the lake trusts

A series the census looked at and found complete has its next tail check pushed out by
`DATA_QUALITY_UNSUSPECTED_DEFER_MS`, so the sweep stops paying a provider round trip per symbol per
recheck interval and starts paying one per suspect. This is the only place local evidence changes
what the auditor *does* rather than only what it does first, so it is fenced:

- `DATA_QUALITY_UNSUSPECTED_FLOOR_MS` is a hard ceiling on the deferral, not just an eligibility
  test. Every series is still provider-audited on that cadence however clean it looks, because the
  census sees *missing bars* and nothing else — a restated close, an unapplied split and a wrong
  value are all invisible to it, and only the provider comparison catches them. Deferral trades
  detection latency for provider budget; it must never trade away detection. `/status` reports both
  figures under `verification`.
- A series is never deferred before its first audit, while it is failing, or while a chart is
  watching it. History keeps its own cadence entirely.
- Deferral only ever moves a check later, so it cannot pull work in front of a promotion the
  live-chart lane just made.
- A deferral row is rewritten only when it moves. While the target `now + DEFER_MS` rolls with the
  clock, the row is written once it lags the target by more than an hour (or half of `DEFER_MS`,
  if that is shorter), so the next check is never nearer than `DEFER_MS` minus that slack and a
  deferred series cannot come due between census ticks. Once `checked_at + FLOOR_MS` caps the
  target, any move is written, so the audit comes due at the floor exactly as before. A healthy
  series is written about 19 times a day instead of on every 5-minute tick. The `deferred` count
  in the `session_gap_candidates` log event is the number of rows written this tick, not the
  number of healthy series.
- It runs only when the window holds enough session times to mean something, which an empty census
  — every fresh deployment's starting state — does not. This also fails safe on its own: if the
  worker stops censusing, the window moves past every recorded time, the count falls to zero and
  deferral stops without anything having to notice the worker is behind.

The census needs `market_candles_venue_interval_time_idx`; every existing index leads with
`(venue, symbol)` or `(symbol)`, so without it the census reads the whole lake. Migration 038
deliberately does **not** build it: `create index concurrently` on a 3.4 GB table outlasts the
deploy job's budget, and a cancelled build leaves an invalid index whose name then satisfies
`if not exists` on every later run, so the deploy goes green while the planner ignores it
forever. The migration drops an invalid leftover, the census refuses to run until a valid index
exists (logging `session_census_index_missing`), and the runbook has the one-time build command. Every existing index leads with
`(venue, symbol)` or `(symbol)`, so without it the census reads the whole lake sequentially. The
census is pruned to its window on every refresh, so the table stays small and one oversized
generation cannot pin the peak.

## Checks that do not trust the audited provider

The candle audit asks the provider that wrote a row and compares, so a defect in that provider's
own data passes it. SPY 2026-02-02 carried Alpaca's SIP daily low of 69.005 (the session traded
above 689; Yahoo and TradingView show 689.42) and every audit of it reported `healthy`. Two checks
now look past the audited provider.

**SIP daily extremes against two references.** Every settled SIP daily row the lake fetches, audits
included, is checked in `services/market-data/src/upstream/stocks.ts`: a high or low that Yahoo
(rescaled by the ratio of the closes) and SIP's own regular-session 30-minute bars (with the bar's
open and close) both miss by more than 1% is refused and clamped to SIP's intraday reach. The audit
then sees a revision and repairs the stored row like any other (`status: repaired`,
`details.sipDailyDisputes.refuted`). When a reference cannot be read the batch is degraded, so the
audit reads `unresolved` and retries; the repaired row stands, because the upsert does not widen a
clamped SIP daily row back and the audit counts it as holding the provider's bar. Where Yahoo
disagrees but SIP's intraday bars carry
the print too (SNDL 2021-02-11, the NYSE 2023-01-24 opening trades later busted), no second
independent source settles it: the row is kept, counted as `confirmed` and logged as
`provider_disagreement`.

**The lake against itself** (`src/lake-consistency.ts`). Once per
`DATA_QUALITY_CONSISTENCY_AUDIT_MS` the worker reads every stock series that has a daily audit job,
100 at a time with the discovery pause in between, and compares its stored daily rows with its
stored 1w/1M rows. The comparison calls no provider; which row is wrong takes one. Two cases are
provable. The first is a daily high or low beyond its settled period on a row SIP supplied. Each such session is
audited again on its own (`stockDailySessionAudit`), so the extreme check above clamps a bad print
the history walk would reach only months later. SPY's 2026-02-02 row, stored on 2026-08-07 before
that check existed, sat in this report from 2026-10-04 until a chart page happened to refetch it.
The second is a SIP week with over 5% more volume than its SIP days. It is the sum of those days, so Alpaca has
[completed one](../../docs/architecture/market-data-lake.md#days-alpaca-completed-later) since they were stored,
and all of them are audited again as one window.
Re-verifies run one at a time, 5 s apart (a session is up to three Alpaca requests on the key live
charts share), and only an outcome other than `healthy` is logged (`sip_daily_reverify`). A
session whose provider close is more than 1% off the stored close is left alone
(`off-stored-basis`): the series is stored on an older price basis, and writing that one session
put it 2x to 1600x off its neighbours (9 sessions on 2026-10-18/19, DHY 2026-04-30 among them).
That answer is handed to the stored-basis probe below, which restarts the series' walks.

**Stored intraday bars against their days** (`src/intraday-level.ts`). The worker compares every stored
intraday session of a stock with its daily bar, in regular and extended hours, without a provider. A
session was left behind when the days moved if its first and last SIP bar are off the day's open and close
by one factor over 9%, or if one of them reaches over 9% outside the day's low to high. Only those
stretches are audited again,
`DATA_QUALITY_INTRADAY_LEVEL_SPACING_MS` apart. The audit puts them on the price the daily check trusts
(`services/market-data/src/intraday-level.ts`). A turn every `DATA_QUALITY_INTRADAY_LEVEL_MS` takes the
stocks whose days an audit has just moved (10 changed rows or more), those a chart is asking for (at most
once an hour), and the next one of a pass over all stocks with intraday bars. The pass keeps its
position in `data_quality_leases` (`intraday-level`). One comparison reads about 190 blocks from disk. The
worker logs `intraday_level` with the sessions found and left per series, and a stock that stays off is
an open `intraday_level_mismatch`. An audit that throws, for example when a statement runs out of time on
the busy disk, is tried three times, and each failure is logged as `intraday_level_failed` with its SQLSTATE.
An intraday bar of Yahoo's that a split left behind, and that no provider serves on the new price, goes
to `market_candles_quarantine` (`details.strayBars` of the audit).

**The stored series against the providers' price basis** (`src/stored-basis.ts`). A pass over every
audited daily stock series takes one stock per `DATA_QUALITY_BASIS_PROBE_SPACING_MS` and keeps its
position in `data_quality_leases` (`stored-basis`), so a restart resumes it; every other turn goes
first to a stock a chart is asking for, at most once per `DATA_QUALITY_BASIS_PROBE_MS`. The worker
audits two traded sessions older than 10 days as one-session windows, one from each half of the
stored history, drawn afresh each time, and the recorded sessions of an open issue beside them. The
price it compares is the one both providers agree on, or the provider's whose prices show no false
jump (`services/market-data/src/upstream/sip-basis.ts`). More than 1% off the stored close means the
provider restated the history (a split, a spin-off adjustment, a ticker that changed hands) and
the lake kept the old one beyond the eight days the live tail rewrites. The worker opens
`stored_basis_mismatch` and restarts the symbol's history walks, with the history lane's priority
for `1d` and, an hour later, `1w` and `1M`; the ordinary audit rewrites the series, and the issue
closes when its recorded sessions match. The weekly and monthly walks then run once more, because
weeks and months follow the days. A settled SIP week or month since 2020-07-27 that is off its days
gives way to Yahoo's bar, or is rebuilt from the days where Yahoo no longer serves the period, once the
providers confirm those days (`src/period-basis.ts`, logged as `leftBehind`). To add missing trades, the audit
requires every session in the calendar. The stored days must match both SIP responses, one ending with the
periods under review and the other running through today. Where the
providers disagree, neither is proven and the stored price is one of theirs, it opens `stored_basis_disputed` and rewrites nothing. A session the
walk has passed and left off, or not reached within `DATA_QUALITY_BASIS_REBASE_GRACE_MS`, gets a
second restart. Still off after that, the series becomes `stored_basis_unrepaired` and is walked once
every `DATA_QUALITY_BASIS_REBASE_REPEAT_MS` only: a rewrite cannot replace a stored SIP row SIP no longer serves with a Yahoo row, or
delete a row no provider serves, which is what a ticker that changed hands needs
(`docs/runbooks/reused-ticker-series-reset.sql`). `/status.verification.storedBasis` reports the
probe's counts since the process started and where its pass is. Procedure: `docs/runbooks/data-quality.md`, "Stored
basis".

| Kind | Means | Seen on 2026-09-28 |
| --- | --- | --- |
| `period_extreme_mismatch` | A settled week/month's high or low and its daily bars' extremes differ by more than 5%, either way. | SPY/IVW/VZ/UBS/NVDA daily bad prints; T, WMT, XOM, UNH, LLY, PLTR, NIO on 2023-01-24; XLE and UVXY weekly bars around 2024-09-02 |
| `period_close_mismatch` | A settled period's close and its last daily close differ by more than 5%: the intervals sit on different adjustment bases, or the period's last daily session is missing (`sessions`, `lastDailyTime`). Those periods are left out of the extreme check. | AMC 2020, a steady 1.63x |
| `period_volume_mismatch` | A settled SIP week holds over 5% more volume than its SIP days, so Alpaca has completed one of them since they were stored. The pass reads those days again as one window; a close over 1% off the stored one stops the write. | On 2026-12-25: 1,726 NYSE stocks in the week of 2021-04-19, 1,413 in that of 2022-01-24, 1,495 in that of 2022-03-07. After the repair of 2026-12-26: 1, 1 and 2 |
| `duplicate_daily_session` | Two daily rows for one New York session. market-data's `repair-daily --venue=stocks` folds them ([commands](../market-data/README.md#repair-duplicate-daily-sessions)). | 33 of 53 sampled symbols on 2026-09-08 (13:30Z and ~20:00Z) |

A period is compared only when the daily history covers it from its first day and has a later
session, so a listing, the forming period and a lagging daily tail are left alone. A pass holds a
one-hour lease and books the daily cadence only when it finishes, so one killed by a deploy, the
daily reboot or a timeout is retried within the hour. It resumes after the last symbol it finished
(`data_quality_leases.cursor`, migration 048) instead of starting over: restarting from `A` left
W-Z unchecked from 2026-10-13 to 10-18. A batch read the 45 s statement timeout cuts short is read
up to three times, since each attempt leaves more of it cached (production batches measured over
120 s cold, then 16.6 s, then 3 s). Issues are per series and kind (`consistency:stocks:<symbol>:<kind>`) with
up to 20 samples; a series that comes back clean closes them. 5% sits above the seams between the two providers
measured on 55 symbols (spin-off and dividend adjustments, opening-print definitions: all under
2%). Stocks only: the grouping uses New York calendar weeks and months. A full pass is about 11 ms
of database time per series.

## Scanner readiness

Every turn reads the series whose candles changed in the last three turns; a whole-inventory pass runs on its own `DATA_QUALITY_SCANNER_FULL_AUDIT_MS` lease. A candle write is the only staleness a partial pass can observe, so only the full pass resolves an issue: an algorithm version change, a deleted snapshot, a newly registered settings set and a missing ready marker leave the revision untouched, and absent issues in a partial pass mean unexamined, not recovered. The full pass reads the complete maintained inventory in bounded pages. It checks missing snapshots, algorithm versions, candle values, captured source revisions, default and registered trend-line completion markers, default and registered S/R Vol markers, malformed settings, and stale fundamentals. It inserts missing refresh-queue entries without changing pending work, generations, attempts, or active leases. A queued calculation stays an open issue until a later audit verifies its result. A valid calculation that found no line or zone is ready.

The scanner captures source revision **before** reading candles and stores it with its result. A historical rewrite or a write racing calculation therefore remains observable even if the latest candle time and price did not move. Defaults now cover all eleven canonical intervals. The trend-line snapshot cap is 15,100 bars, including warm-up, so a 15,000-bar setting uses durable precomputation. A new setting still has to finish its initial sweep; pending coverage is disclosed. Wider custom settings and other request-only conditions retain their existing limits.

## Operations

Port 8095 is private: loopback in Compose and no public Kubernetes ingress.

| Endpoint                      | Purpose                                                                |
| ----------------------------- | ---------------------------------------------------------------------- |
| `GET /live`                   | Process liveness, independent of database availability                 |
| `GET /health`                 | Required schema and worker progress                                    |
| `GET /status`                 | Job states, measured sweep, oldest-check and unchecked-wait ages per mode/interval, sweep targets, seeding coverage, grouped issues |
| `GET /issues`                 | Latest 200 open issues with evidence and occurrence counts             |
| `GET /issues?status=resolved` | Latest 200 recovered issues                                            |
| `GET /metrics`                | Open issue count, audit/failure counters, last progress time           |

The database part of `/status` (`jobs`, `coverage`, `issues`) and the open-issue count in
`/metrics` are whole-table aggregates, so each is read at most once every 5 minutes
(`QUALITY_STATUS_TTL_MS` in `src/server.ts`) and reused in between; `/status.readAt` says when that
read happened. Concurrent polls share one read, and a failed read is not kept, so the next poll
reads again and a database error still answers 503. `worker`, `seeding`, `verification` and the
`/metrics` counters are in memory and always current.

Retiring a job also resolves its incident: nothing else can ever close one once its job is gone. The whole-inventory sweep claims its lease for a single turn and records the full cadence only after it completes, so a sweep killed mid-flight costs one turn rather than the whole interval. A partial pass still recovers the settings-registry and fundamentals incidents, because those checks run in full on every pass. Discovery commits pages of 100 instruments so completed batches survive a timeout or restart. Maintenance incidents are scoped to active-series priority, discovery, notifications, and retention; each clears only after its own successful check. PostgreSQL failures include their SQLSTATE code in logs and incident details without raw error messages.

`data_quality_jobs` stores cursors, outcomes, retries and token-owned leases. `data_quality_issues` holds current incident state and recurrence counts; `data_quality_events` retains transitions and diagnostic details for 30 days by default. JSON logs carry the service, event, severity, series, counts, duration, and safe error category. Raw provider bodies, credentials, and URLs are not included in audit errors.

## GitHub issues

Set `DATA_QUALITY_GITHUB_TOKEN` as a deployment secret with **Issues: read/write** access to the target repository. A fine-grained token or GitHub App installation token is suitable; installation tokens need an external refresh mechanism. Set `DATA_QUALITY_GITHUB_REPOSITORY=owner/repository` (default `rabinovich101/ProCharting`). No token means GitHub notifications are disabled; local logging and issue history still run. Never put the token in source control or public Next.js variables.

The service groups unresolved checks by source, problem kind, and venue. Each group gets one issue with bounded symbol/timeframe examples. It updates changed incidents, closes them after verified recovery, and reopens them on recurrence. Durable issue numbers and a searchable body marker recover from restarts or an uncertain create response. GitHub writes are bounded to three changed groups and three recoveries per notification pass. It cannot send an alert while the service itself is down; monitor `/health` and `/metrics` externally as well.

The existing environment files are not changed by this implementation. Supply the token through your deployment secret manager. Kubernetes uses the optional `procharting-data-quality-secrets` secret; see the Kubernetes runbook. The optional `DATA_QUALITY_ALERT_WEBHOOK_URL` sends the same issue transitions as a JSON POST, with retries and reminder suppression.

## Configuration

| Variable                          | Default                                       |
| --------------------------------- | --------------------------------------------- |
| `DATABASE_URL`                    | Required                                      |
| `PORT`                            | `8095`                                        |
| `DATA_QUALITY_ENABLED`            | `1`                                           |
| `DATA_QUALITY_INTERVALS`          | All eleven lake intervals                     |
| `DATA_QUALITY_ALLOW_LARGE_BACKFILL` | `0`; `1` seeds every interval from the catalogue |
| `SCANNER_SNAPSHOT_INTERVALS`      | All eleven lake intervals; must match scanner |
| `DATA_QUALITY_CONCURRENCY`        | `2` (maximum 16)                              |
| `DATA_QUALITY_POLL_MS`            | `1000`                                        |
| `DATA_QUALITY_RECHECK_MS`         | `900000`                                      |
| `DATA_QUALITY_HISTORY_RECHECK_MS` | `86400000` after a complete historical pass   |
| `DATA_QUALITY_FETCH_TIMEOUT_MS`   | `12000`                                       |
| `DATA_QUALITY_SCANNER_AUDIT_MS`   | `60000`                                       |
| `DATA_QUALITY_SESSION_CENSUS_MS`  | `300000`; cadence of the provider-free gap census |
| `DATA_QUALITY_SESSION_PRIORITY_MS` | `900000`; how long a suspect holds the priority lane |
| `DATA_QUALITY_UNSUSPECTED_DEFER_MS` | `21600000`; how long a trusted series skips the provider |
| `DATA_QUALITY_UNSUSPECTED_FLOOR_MS` | `86400000`; every series is provider-audited at least this often |
| `DATA_QUALITY_TAIL_SWEEP_SLO_MS` | `345600000` (96 h, maximum 30 days); age the oldest tail check may reach before the health page calls the sweep overdue; `/status.verification.sweepWithinMs.tail` |
| `DATA_QUALITY_HISTORY_SWEEP_SLO_MS` | `604800000` (7 days, maximum 30 days); the same for history; `/status.verification.sweepWithinMs.history` |
| `DATA_QUALITY_SCANNER_FULL_AUDIT_MS` | `3600000`; cadence of the whole-inventory pass |
| `DATA_QUALITY_CONSISTENCY_AUDIT_MS` | `86400000`; cadence of the provider-free cross-interval check |
| `DATA_QUALITY_INTRADAY_LEVEL_MS` | `300000` (maximum 7 days); the time between two turns of the check of stored intraday bars against their days, and so the pace of its pass over every stock (about a day for 294) |
| `DATA_QUALITY_INTRADAY_LEVEL_SPACING_MS` | `3000` (maximum 1 minute); the wait after each window that check audits again |
| `DATA_QUALITY_BASIS_PROBE_ENABLED` | `1`; `0` turns the stored-basis probe off |
| `DATA_QUALITY_BASIS_PROBE_MS` | `86400000` (maximum 30 days); how soon a stock that stays charted is probed again ahead of the pass |
| `DATA_QUALITY_BASIS_PROBE_SPACING_MS` | `6000` (maximum 1 hour); the least time between two probes, and so the pace of the pass over every stock (about two days) |
| `DATA_QUALITY_BASIS_REBASE_GRACE_MS` | `604800000` (7 days, maximum 30); a restarted walk that never finishes its cycle is reported as `stored_basis_unrepaired` after this long |
| `DATA_QUALITY_BASIS_REBASE_REPEAT_MS` | `604800000` (7 days, maximum 90); a stock flagged again sooner after a restart is reported, not restarted |
| `DATA_QUALITY_DISCOVERY_FULL_PASS_MS` | `86400000`; cadence of the discovery pass over every instrument; `1` makes every pass a full pass |
| `DATA_QUALITY_ALERT_REPEAT_MS`    | `3600000`                                     |
| `DATA_QUALITY_RETENTION_DAYS`     | `30`                                          |
| `DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS` | `0` (off); days a `market_fetch_windows` receipt with bars is kept; above `0`, a daily `fetch-window-retention` lease deletes at most 50,000 older receipts |
| `DATA_QUALITY_FETCH_WINDOW_EMPTY_RETENTION_DAYS` | `31`; days an empty receipt is kept; the service refuses to start below `31` while retention is on |

The existing Alpaca credential variables are forwarded by deployment. Without them the canonical provider layer reports its actual fallback/degraded coverage. Leases expire after five minutes; completion requires the matching unexpired token. A series a chart is requesting keeps its priority through three failed attempts, overriding at most four minutes of backoff, and its recheck floor grows with each attempt so a failing provider is not polled every fifteen seconds. Provider failures back off from 30 seconds to six hours. Shutdown cancels network work and drains workers under the shared service deadline.

## Deployment and verification

Apply migrations `037_data_quality.sql` and `038_market_sessions.sql` before deploying scanner or data-quality. It adds source revisions, scanner source-version storage, audit jobs, issues, events, and notification mappings with RLS restricted to service roles. Trigger installation precedes indexed inventory bootstrap inside one transaction, so concurrent ingest cannot escape discovery.

VM releases build/start the service, check readiness, and include it in failure recovery and image retention. Kubernetes publishes and verifies its fifth release image. To roll back manually to a release predating this service, stop data-quality and set `PROCHARTS_DATA_QUALITY_DEPLOY=false` while restoring that release; do not run the new worker with the old scanner.

Run `npm test` and `npm run build` in this directory. Real PostgreSQL tests use isolated disposable databases supplied by `DATA_QUALITY_TEST_DATABASE_URL`, `DATA_QUALITY_SCANNER_TEST_DATABASE_URL`, `DATA_QUALITY_CANDLE_TEST_DATABASE_URL`, and `DATA_QUALITY_SESSION_TEST_DATABASE_URL`. Each needs its own database: the suites create real candle tables and the migrations they apply commit, so sharing one races. Set `DATA_QUALITY_BROWSER_TEST=1` to drive the operations API in Chromium with DevTools network/runtime diagnostics using the web app's installed Playwright. Fixtures never send real GitHub requests. See the project verification feature map for scanner browser checks.


### Numeric comparison

Audits request round-trip float8 text output inside their database transaction. This avoids false gaps when the database session uses 15-significant-digit output for a more precise stored value. Comparisons remain exact; genuine small price or volume corrections are still detected. The setting does not change stored data or global database/session configuration.

### Discovery load

After a batch adds jobs, discovery pauses for at least five seconds and four times that batch’s database work duration, leaving time for foreground candle requests. Pages that add no jobs continue immediately. Shutdown cancels the pause without undoing committed jobs. This pacing is per process; the shipped deployment uses one replica. Multiple replicas can overlap an expired discovery lease, so size their combined database load explicitly; inserts remain idempotent.

A discovery pass first asks the database which instruments lack a job (`INCOMPLETE_INSTRUMENTS_SQL` in `src/db.ts`) and inserts only for those, so a fully seeded universe costs one read and no insert. Once per `DATA_QUALITY_DISCOVERY_FULL_PASS_MS` a pass inserts for every instrument instead, as the check on the probe. It holds the `discovery-full` lease for one hour up front and books the full cadence only after it completes, so a pass cut short is retried at the next turn. A full pass that adds rows logs `discovery_probe_missed` with the count: an instrument that appeared since the last pass lands there too, so one count is a signal to look at, and a count on every full pass is the probe's defect signature. Setting the variable to `1` makes every pass that holds the `discovery-full` lease a full pass, which is the pre-probe behaviour; while an interrupted full pass still holds that lease (up to an hour), passes use the probe.
