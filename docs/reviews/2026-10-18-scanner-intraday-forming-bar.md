# Scanner: today's forming bar for stocks nobody charts

Design comparison, 2026-10-18. Follows rabinovich101/ProCharting#644, which makes the nightly
sweep store the session that just closed from Alpaca SIP. That fix covers the scanner after the
close. This document covers the trading day.

## Problem

`services/scanner` computes every `scanner_metrics` row from the lake's daily bars
(`market_candles`). The lake holds a forming daily bar only for symbols someone charts
(`/api/stocks` with `refreshTail`, Yahoo, near real time). During the US session every other
stock scans on the previous close: price, change, gap, volume, and every indicator built on them.
The universe is about 13,000 daily rows on the `stocks` venue.

## Constraints

- One filter evaluator: `applyScannerQuery` in `packages/scanner-core`. No SQL filter compiler.
- Alpaca Basic plan: assume 200 historical calls a minute, shared with the live lake,
  data-quality and the nightly sweep.
- A new `scanner_metrics.values` key needs a `SCANNER_ALGO_VERSION` bump and browns the scanner
  out during the rebuild.
- `services/data-quality/src/scanner-audit.ts` re-enqueues any snapshot whose `as_of` or OHLCV
  differs from the lake's newest candle for that series.

## Sources (measured 2026-10-18, market closed)

| Source | Requests per cycle (universe) | Delay | Fields | Verdict |
|---|---|---|---|---|
| TradingView scanner REST (`scanner.tradingview.com/america/scan`), anonymous | **1** (20,302 stocks, funds and DRs; 2.47 MB; 1.6-1.8 s, three runs) | 15 min: every row reports `update_mode = delayed_streaming_900` | `time`, `open`, `high`, `low`, `close`, `volume`, `current_session` | Use |
| Alpaca `GET /v2/stocks/snapshots`, Basic | about 13 (URL length bounds a batch near 1,000 symbols) | real time, IEX only | latest trade, minute bar, daily bar | Reject: the docs say the latest and snapshot endpoints serve SIP only with a subscription. IEX is about 2.5% of volume, so its daily volume and range are wrong. `feed=delayed_sip` appears only in a forum answer and could not be tested here (the Alpaca pair cannot be used from a dev machine). |
| Alpaca `GET /v2/stocks/bars` (multi-symbol, `1Day`, `feed=sip`, `end` = now - 15 min) | about 13 of the 200/min budget | 15 min | OHLCV | Possible, unverified: whether a mid-session `end` returns a partial day bar was not tested, for the same credential reason. |
| Yahoo `v7/finance/quote` | - | - | - | Reject: HTTP 401 without a crumb. |
| Yahoo `v8/finance/spark` | about 1,000 (20 symbols per request) | near real time | close only | Reject: no open, high, low or volume. |

TradingView facts that matter for a forming bar:

- `time` is the session-open key the lake already uses. For AAPL, NVDA, UTMD and BRK.B on
  Friday 2026-10-16 it is `1792157400` (13:30Z), the same key as Yahoo's daily row.
- Its OHLC matched Yahoo's daily row on all four symbols. Volume was within 0.3% (NVDA
  121,246,671 against Yahoo's 120,855,100).
- 16,186 of the 20,302 rows carried Friday's key. The rest carry their last traded session, so a
  symbol that did not trade cannot appear to have a bar it lacks.
- The totalCount (20,302) exceeds the 20,000 range the fundamentals request uses, so a session-bar
  request needs a wider range and its own completeness check.

`FUNDAMENTAL_COLUMNS` (`services/scanner/src/tradingview.ts`) says TradingView prices were removed
to avoid a second answer to the same question. The session bar is a narrow exception: TradingView
never supplies settled history, a lake row at the same or a later key always wins, and the bar is
dropped once the lake holds that session.

## Cost of recomputing a row

- CPU, measured: `calculateSnapshotMetrics` on a synthetic daily series with the default
  trend-line set takes 10.8 ms at 500 bars, 14.5 ms at 2,500 and 22.1 ms at 8,000. The universe
  is about 3-5 minutes of one CPU worker.
- Whole pass, from production history: the scanner-v8 rebuild took about 36 minutes and v9 about
  54 for about 13,000 rows. That is about 240-360 rows a minute with the worker saturated, ten
  times slower than the CPU alone. Every daily recompute reads the whole stored history, so the
  database read dominates.
- A steady stream of snapshot writes no longer forces full base-row reloads: `patchBaseRows`
  (`services/scanner/src/scan.ts`) merges the delta through `scanner_metrics_watermark_idx`. The
  v8/v9 brownout came from full reloads. During the session the fundamentals stamp already moves
  most minutes (market cap follows price), which already costs a full reload per minute.

## Approaches

### A. Scan-time price overlay

A leader-only worker keeps the latest session bar per symbol. At scan time `rows.ts` replaces
close, open, high, low, volume, change, change_abs, gap and change_from_open on rows whose lake bar
is older.

- Requests: 1 TradingView request per 60 s cycle. Alpaca: 0.
- Freshness: 15 min delay plus up to 60 s.
- Cost: no recompute.
- Correctness: indicators stay on yesterday's bar while price is today's. "Price above SMA 50"
  compares today's price with yesterday's average. Cross filters read `previous_values`, which then
  sit two bars behind the overlaid close, so "crosses above" spans two sessions. It breaks the
  scanner rule that a hit is the event the chart draws.
- Does not meet "the indicators built on it".

### B. Universal forming bar in the lake (`external` rank)

A producer writes the session bar into `market_candles` at its session key as `external` (rank 0,
the `POST /ingest` provenance). Yahoo (rank 2) and SIP (rank 3) overwrite it. The existing trigger
enqueues the scanner row.

- Requests: 1 TradingView request per cycle. Alpaca: 0.
- Freshness: 15 min plus the time to recompute the universe (below).
- Correctness: consistent. The scanner keeps mirroring the lake.
- Couplings, each a behaviour change outside the scanner:
  - The data-quality session census (`services/data-quality/src/session-coverage.ts`) treats a time
    held by at least half the venue as an expected session. A universal forming bar makes today an
    expected session, so every series TradingView does not list (warrants, rights, units) joins the
    priority lane and costs provider audits all day.
  - Every write bumps `market_series_revisions`, which wakes the breadth worker's change marks
    for `stocks/1d` and the scanner audit. Breadth would start serving the forming session (its
    95% coverage gate passes).
  - `external` cannot overwrite a Yahoo row, so a symbol charted earlier today keeps the row from
    when its chart closed. The scanner has the same gap today.
  - A row a provider never replaces stays `external` as settled history.
  - Unpaced, every write re-raises the series to the back of `scanner_refresh_queue`. Charted
    symbols' updates, which now finish in seconds, would wait a whole universe pass.
- It changes the lake's rule that Yahoo owns forming rows. The owner should decide that
  separately.

### C. Session-bar fold in the scanner (recommended)

The bar never enters the lake. The scanner stores the latest session bar per symbol and appends
it to a daily history read when the stored series holds the provider's previous session (`time[1]`)
and nothing from the bar's own.

- Requests: 1 TradingView request per 60 s cycle (2.47 MB). Alpaca: 0. Yahoo: 0.
- Database: one upsert of the changed bars per cycle, limited to symbols that have a daily
  `stocks` row. That is about the write rate the fundamentals refresh already has in a session.
- Recompute: paced. Each cycle enqueues at most `K` daily rows whose session bar moved, stalest
  `updated_at` first, only rows not already queued (so the producer never moves an existing
  `enqueued_at`), and only while the daily `stocks` queue is shorter than `K`. Charted symbols keep
  their seconds-long path.
- Freshness: 15 min delay plus one pass of `N / K` minutes. With N about 13,000:

  | K (rows/min) | Pass | Worst age of an indicator | Database load |
  |---|---|---|---|
  | 120 | 108 min | about 2 h | about half the rebuild rate |
  | 200 | 65 min | about 80 min | |
  | 300 | 43 min | about 1 h | the rebuild rate, worker saturated |

- Correctness: every value in a row comes from one bar set, as for a charted symbol. No new
  `values` key, so no version bump.
- Couplings, all inside the scanner plus one audit rule:
  - Fold points: `selectCandleTails` (snapshot worker and `refine.ts`), `selectCandleExtremes`
    (All-time) and `selectDailyExtremeWindows` (custom New high / New low, which binds its window
    to the row's `as_of` and would otherwise report folded rows incomplete).
  - `scanner-audit.ts` must accept a row whose `as_of` equals a session bar newer than the lake's
    newest candle, without comparing OHLCV. Otherwise every audit pass re-enqueues every folded row
    and bypasses the pacing.
  - Custom SNR levels on 1W/1M (`selectSupportResistanceCandleTails`) aggregate lake dailies and
    cache by candle revision. They stay on the lake until the session settles. Disclosed, not
    fixed here.
  - "The scanner mirrors the lake" becomes "the scanner mirrors the lake plus at most one newer
    session bar", visible in `scanner_session_bars`.
- After the close the bar holds the final delayed close until the nightly sweep stores the
  settled SIP row. That also covers the evening window #644 leaves open until its sweep reaches a
  symbol.

## Comparison

| | A. Overlay | B. Lake `external` | C. Scanner fold |
|---|---|---|---|
| Requests per cycle | 1 TradingView | 1 TradingView | 1 TradingView |
| Alpaca budget used | 0 | 0 | 0 |
| Price freshness | about 16 min | 15 min + pass | 15 min + pass |
| Indicator freshness | previous close | 15 min + pass | 15 min + pass |
| Consistent row | no | yes | yes |
| Services touched | scanner | market-data, data-quality census, breadth, scanner | scanner, data-quality scanner audit |
| Version bump | no | no | no |

## Recommendation

C, the session-bar fold, with `K` as the operator's knob.

- It is the only option that meets the indicator requirement without changing the lake's
  provenance rules or waking the census and breadth workers.
- Its price freshness is bounded by the recompute pass, not by the source. If that is too slow
  for price columns, a later change can add A's overlay only to rows already folded for the
  current session. Their bar indices then agree, and the overlay only refreshes today's close
  between passes.
- Measure before raising `K`. `docs/architecture/scanner-engine.md` already lists production-size
  measurements of the base-row read as open. Read the worker's per-unit read time against its
  CPU time on VM 102 first.

## What shipped (this PR)

Approach C, as `docs/architecture/scanner-engine.md` "Session bars" describes it.

- One rule found only by the live run: the first build folded a bar onto any series older than
  it. The local lake held 52 series ending 2026-09-25, and Friday's bar landed on them, so their
  change compared Friday with a close three weeks old. The fold now also requires the stored series
  to hold the session of TradingView's previous daily bar (`time[1]`). A series that stopped days
  ago keeps its stored tail until the lake catches up.
- The provider is asked only on New York weekdays from 09:30 to 16:30. Around the clock the
  request would be about 3.5 GB a day to the anonymous endpoint the fundamentals and directory
  workers also use.
- Limit: a stored row for the session wins, so a forming Yahoo row written mid-session holds the
  scanner at that write. That covers charted symbols whose chart closed and every daily tail the
  data-quality candle audit fetched that day (it persists the forming row; up to about a quarter
  of daily stock tails per session from its documented 26.5-hour sweep). Not measured in
  production; a follow-up should stop that audit from persisting the unsettled session.
- Budget default 100 rows a cycle, worker on by default. Its database load is about 40% of the
  rate that saturated the worker in the v8/v9 rebuilds; the read/CPU split on VM 102 is not
  measured, so raise it only after measuring. `SCANNER_SESSION_BARS_WORKER_ENABLED=0` turns it off.

Verified on 2026-10-18 (market closed, so Friday's bar stood in for a session in progress):

- Lake backfilled through Thursday for 12 symbols. After one cycle all 12 rows carried Friday's key
  and TradingView's close; `values.change` equalled TradingView's `change` column (AAPL 0.427 vs
  0.4269, NVDA -1.427 vs -1.4271, BRK.B 1.206 vs 1.2061). Series ending 2026-09-25 or 2026-09-04
  kept their stored tail.
- Friday then backfilled for AAPL and MSFT: their rows moved to the lake's candle (Yahoo volume
  59,895,300 against TradingView's 59,946,184), and over two later cycles the daily queue stayed
  empty and no folded row was rewritten.
- The real data-quality audit over the local database found no stale row and queued no repair.
- `/scanner` in the app (fixture session, local scanner) showed NVDA at 214.13 USD, -1.43%, volume
  121.25M.

## Out of scope

- Indices (`^GSPC` and the `indices` venue): TradingView's `america` scan does not list them.
- Forming 1W and 1M rows for unviewed symbols. They need period aggregation over the daily bar.
- Intraday intervals (1h, 4h): production coverage is mostly 1D.
- Real-time prices. Every free universe-wide source is 15 minutes delayed.
