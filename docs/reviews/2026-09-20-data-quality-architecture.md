# Architecture review — continuous data quality service (#468, #469)

Reviewed: `services/data-quality`, `infra/supabase/migrations/037_data_quality.sql`, the
`services/scanner` changes riding along, and the scanner path that produces the reported
user-facing message. Review only; no code changed.

## Summary

The service is well-built for the problem it states, and the concurrency design is correct in
ways that are commonly got wrong. But the brief and the problem in the screenshot are not the
same problem, and three changes shipping alongside it carry more blast radius than the service
itself.

Findings are ordered by blast radius.

**Implementation status (2026-09-21).** Findings 1, 2, 4, 5, 6 and 7 are fixed on
`claude/stock-data-gap-detection-7af2f5`. Finding 3 and one recommendation under finding 2 are
withdrawn as wrong and marked inline. The only outstanding item is the `market_sessions` calendar
under "How I would build it", which needs a decision on where session data comes from before it
can be built — see the note at the end of that section.

An adversarial pass over the fix itself caught four further defects, all corrected: a migration
repair that re-staled converged snapshots (see finding 1), job retirement that stranded
unresolvable incidents, a retirement lease guard that `EvalPlanQual` never re-checked, and a
full-sweep lease booked before the sweep ran.

---

## 1. The migration marks the entire scanner universe stale

This one fires on deploy, deterministically. Three lines combine:

```sql
-- 037_data_quality.sql
alter table public.scanner_metrics add column if not exists source_revision bigint not null default 0;
create table ... public.market_series_revisions (..., revision bigint not null default 1, ...);
insert into public.market_series_revisions (venue,symbol,interval,updated_at)
  select venue,symbol,interval,to_timestamp(0) from series on conflict do nothing;
```

Every pre-existing `scanner_metrics` row gets `source_revision = 0`. The bootstrap insert does
not set `revision`, so every existing series gets `revision = 1`. The audit then compares them
(`scanner-audit.ts:213`):

```js
Number(row.source_revision ?? 0) !== Number(row.snapshot_source_revision ?? 0)
```

`1 !== 0` for every row on every interval → `scanner_snapshot_stale` → `enqueueScannerRepairs`.
The whole universe enters `scanner_refresh_queue` on the first 60-second audit tick. There is no
condition to check; it follows from the defaults.

Two new markers compound it in steady state. `SCANNER_ALGO_VERSION` is still `scanner-v9` — the
commit does not touch `packages/scanner-core` — but the snapshot worker now writes values that
older rows lack: `SRVZOK = 1` (`snapshot-worker.ts:209`) and bare `ATLOK`, because the default
trend-line geometry is now always computed (`snapshot-worker.ts:121`) rather than only when
registered. The audit requires both (`scanner-audit.ts:221-229`), so rows that survive the
revision check still fail the marker check.

This reproduces a failure mode already on record: a universe-wide rebuild moves
`scanner_metrics.updated_at` on every write, the base-row cache keys off `max(updated_at)`, the
cache invalidates continuously, and scans hit the 20s timeout. The effect of a version bump is
achieved without one, and without the ramp a version bump would have prompted.

Confirm on the deployed database:

```sql
select count(*) from public.scanner_metrics s
join public.market_series_revisions r using (venue, symbol, interval)
where s.source_revision <> r.revision;
```

**Why the 264 passing scanner tests did not catch it:** a fresh test database has no
pre-existing rows carrying `source_revision = 0`. Migration-against-populated-data is not in the
suite. That is a verification gap independent of this finding — the same blind spot would hide
any future migration whose defaults disagree with live rows.

**Recommendation:** seed the bootstrap at 0 so a pre-existing snapshot's `source_revision`
matches. **Do not try to repair an already-migrated database by restating its rows.** I tried
exactly that and it is worse than doing nothing: the snapshot worker copies `revision` into
`source_revision` and a rebuild is not a candle write, so a series the first wave already repaired
sits at 1/1 with `updated_at` still at the epoch sentinel. An `update ... where updated_at =
to_timestamp(0)` matches precisely those converged rows and makes them stale again — it swaps which
half is broken rather than fixing either. An already-migrated database is converged at 1/1 or
converging toward it; leave it alone.

---

## 2. The intraday ingestion gate is bypassed

`services/market-data/scripts/backfill-us-market.sh` gates full-universe intraday stock
ingestion behind two explicit checks:

```
line 25:  ALLOW_LARGE_BACKFILL=1 acknowledges full-universe intraday storage scale
line 26:  MIN_FREE_GB minimum free host disk (default 200 Yahoo / 1000 Alpaca; 0 skips)
line 140: if HAS_INTRADAY && VENUE == stocks && ALLOW_LARGE_BACKFILL != 1 -> refuse
```

`services/data-quality` has no equivalent check. `discoverAuditJobs` (`db.ts:10`) seeds

```
symbol_directory  ×  all 11 intervals  ×  {tail, history}
```

and both modes persist what they fetch through `upsertCandlesInTransactionDetailed`. Tail is
bounded (~7 days of 1m, Yahoo's request cap), but **history mode walks backward to
`clampStockHistoryStart`** — full provider retention. Rough scale across ~13,000 symbols:

| interval | retention | bars/symbol | rows      |
| -------- | --------- | ----------- | --------- |
| 1m       | ~7 days   | ~2,700      | ~36M      |
| 5m       | ~60 days  | ~4,700      | ~61M      |
| 1h       | ~730 days | ~5,100      | ~66M      |
| 15m/30m/4h/8h/12h | — | —         | remainder |

That is on the order of 200M rows of intraday history, which is why the Alpaca floor in the
script is 1,000 GB. The commit also deleted the comment in `scanner/src/config.ts` that
documented the reasoning, and expanded `DEFAULT_SNAPSHOT_INTERVALS` from 5 intervals to 11. The
constraint was removed rather than answered.

This also feeds finding 1: every 1m bar the auditor writes fires the new `market_candles`
trigger, which enqueues a scanner refresh. The unguarded backfill and the requeue storm
compound.

**Recommendation** — the fix is about what seeds jobs, not which intervals are legal:

- Seed from `symbol_directory` only for intervals the backfill gate has been acknowledged for
  (1d/1w/1M by default). This keeps "a symbol with no daily history is a finding" intact.
- Seed sub-daily intervals only from series that already exist in `market_ingestion_state` /
  `market_series_revisions` — audit what is ingested, do not create it.
- ~~Revert `DEFAULT_SNAPSHOT_INTERVALS` to the prior five.~~ **Withdrawn (2026-09-21).**
  `enqueueStaleSeries` selects `from public.market_candles`, so an interval with no candles
  produces no queue entries and no work. Listing eleven intervals therefore costs nothing when the
  intraday rows do not exist, and reverting would remove the ability to scan intraday timeframes
  for the symbols that do have them. The scanner and the auditor do not disagree: the auditor still
  audits all eleven, it simply stops *creating* sub-daily series for symbols that have none. Fixing
  the seeding source is the whole fix.

---

## 3. The screenshot is not a data gap

The message

> Partial search — These conditions were evaluated on the 200 most-traded of 13,012 candidates.

comes from `refine.ts:320`, reached from `interactiveBudget` at `refine.ts:182`. It is a
**request-time compute budget**, not missing data. Those 13,012 candidates all have the daily
history the filter needs. The scan declines to read 12,812 of them because trend-line geometry
costs roughly `COST_PER_SYMBOL_MS.trendline` each (`refine.ts:295`) and the interactive budget
is a fixed wall-clock allowance.

The two filters named in the brief are the two most expensive in the product: "Distance to the
resistance trend line" and "Distance to the support zone (S/R Vol)". Both are request-only
whenever their geometry is not precomputed in `scanner_metrics`. The chip in the screenshot
reads `Custom settings` with `P8 • 15000 bars • 3 touches • 3 lines • 0.4 ATR`, so it was a
geometry the snapshot did not hold.

The single change in this work that addresses that screenshot is one constant:

```
services/scanner/src/config.ts
- trendlineSnapshotMaxBars: 2_000
+ trendlineSnapshotMaxBars: 15_100
```

A 15,000-bar geometry is now eligible for snapshot precomputation instead of being refused and
pushed onto the capped per-request path. That is the correct fix and the right direction.

The ~4,500-line OHLC audit service does not touch this path. It answers a different question —
"is the lake complete?" — which is worth answering, but it was not the cause of the symptom that
motivated the work.

**Correction (2026-09-21).** This finding originally said the message would still appear unchanged.
That was wrong. `requiredTrendlineBars` is `lookbackBars + TRENDLINE_WARMUP_BARS(100)`, so the
screenshot's 15,000-bar geometry needs exactly 15,100 — which the new cap admits. It is therefore
registered by `registerScanTrendlineSettings`, and the scan reports *"Auto trend lines are being
calculated for N of M candidates"* instead of the truncation text. That is the progress disclosure
this finding asked for, and 15,100 was evidently chosen to make 15,000 fit. Two narrower paths still
truncate: a geometry wider than 15,000 bars (the chart allows 50,000), and a fifth concurrent custom
geometry once `SCANNER_TRENDLINE_MAX_SETS` (4) evicts one.

---

## 4. `DATA_QUALITY_RECHECK_MS` is off by two orders of magnitude

The README states this plainly, which is why it should be fixed rather than documented:

- 13,012 symbols × 11 intervals ≈ 143,000 tail jobs (~286,000 with history)
- Default `recheckMs` is 15 minutes → ~159 provider requests/second, sustained
- README's own figure for one tail sweep at concurrency 2: **≥26.5 hours**

A knob whose stated value is ~100× off its achievable value is not a tuning parameter.
`/status` exposes backlog, which is good, but the primary metric should be **measured sweep age
per interval**, and `recheckMs` should be described as a floor on re-examination, not a
freshness target.

The deeper issue is that the design is a **full-universe pull**. Every check costs a provider
round trip, so cost scales with the size of the market rather than with the number of defects.
See "How I would build it".

---

## 5. The scanner audit walks the whole inventory every 60 seconds

`auditScannerReadiness` pages ~143,000 `(venue, symbol, interval)` rows — a three-way `UNION`
plus a `LATERAL ... order by time desc limit 1` against `market_candles` per row — on every tick
of `DATA_QUALITY_SCANNER_AUDIT_MS` (default 60s). At `batchSize` 500 that is ~286 round trips
per minute of heavy SQL.

The migration already adds the column that makes this unnecessary:

```sql
create table public.market_series_revisions (..., revision bigint, updated_at timestamptz);
```

The audit should be `where updated_at > $last_audit_at`. Only series whose candles changed can
have become stale. This turns an O(universe) sweep into O(changes).

---

## 6. Smaller items

**Missing index.** `claimAuditJobs` with `activeOnly = true` filters on `priority_until > now()`
(`db.ts:61`), but migration 037 only indexes `(mode, next_check_at)`. Because the backlog is
permanently large (finding 4), nearly every job is due, so this query scans the due prefix
looking for the few prioritized rows — twice every four turns, every second. Add:

```sql
create index on public.data_quality_jobs (mode, priority_until)
  where priority_until is not null;
```

**Priority excludes the symbols users complain about.** `prioritizeActiveSeries` (`db.ts:76`)
requires `job.attempts = 0`. A series that has failed even once can never be promoted by live
chart activity, so the symbols most likely to be broken — and most likely to be on screen — fall
to exponential backoff of up to six hours. There is a defensible reason (do not hammer a failing
provider), but it should be a bounded fast retry for user-visible series, not exclusion.

**Trigger on the hottest write path.** Migration 037 adds three statement-level triggers with
transition tables to `market_candles`, which the 10-second relay poll writes to for every charted
symbol. Statement-level with `referencing ... table` is the right choice over row-level, but the
transition table still materializes: a 15,000-bar backfill statement materializes 15,000 rows to
derive one `(venue, symbol, interval)` key. Worth measuring against a backfill before this meets
a large ingest.

**The 7.5× snapshot cap raise needs a stated budget.** `trendlineSnapshotMaxBars` 2,000 → 15,100
moves geometries that were explicitly refused as "hours per sweep" into the queue. At the
~300ms/symbol figure the old comment cites for 50,000 bars, 15,000 bars is ~90ms/symbol, so one
geometry over ~13,000 symbols is ~20 minutes of worker time — times `SCANNER_TRENDLINE_MAX_SETS`
(4), times the number of maintained intervals. The change is right; the capacity number it
implies is written down nowhere.

---

## What is correct and should be kept

- **Optimistic concurrency via revision fence.** Capturing `market_series_revisions.revision`
  before the provider call (`candle-audit.ts:87`) and re-checking it inside a `serializable`
  transaction is the right way to stop a slow provider response from overwriting newer
  ingestion. Handling `40001`/`40P01` as `concurrent-change` rather than as an error
  (`candle-audit.ts:161`) is correct.
- **No lock is held across provider IO.** Explicitly noted and respected.
- **Lease tokens verified on completion.** `completeAuditJob` requires the matching unexpired
  token, so a crashed worker cannot finish a newer owner's job.
- **Refusing to invent gaps from a calendar grid.** Absence in the provider response never
  deletes rows, and `verified-empty-history` requires explicit provider coverage. This avoids the
  halt and untraded-session false positives this class of tool usually produces.
- **Forming bars are not defects.** `expectedLiveUpdates` (`candle-audit.ts:424`) separates an
  ordinary live tail update from a real revision. Without it the alert stream would be noise.
- **`SRVZOK` distinguishes "computed, found nothing" from "not computed."** Absent vs. unknown is
  the same distinction behind earlier confirmed-fresh bugs.
- **Repairs go through the canonical path.** Same provider priority, validation, settlement and
  period rules as ordinary ingestion, then reread to prove the write. No second ingestion path.
- **Non-destructive scanner repair.** `on conflict do nothing` into the refresh queue, never
  touching leases, generations or attempts.
- **RLS restricted to `service_role`; port 8095 private, no public ingress.**

---

## How I would build it

Keep the fencing, lease tokens, revision triggers and provider-diff repair. The change is in
**what gets checked**, not how. The current design conflates three concerns with different SLOs,
cost profiles and audiences into one job table, one scheduler and one knob.

### Separate the three concerns

**(a) Freshness — seconds to minutes, small hot set, event-driven.**
Not a sweep. The set that matters is what is on screen, in a watchlist, or in a scan result.
`market_fetch_windows.claim_bucket_start` already identifies it and `prioritizeActiveSeries`
already reads it. Make this its own worker with its own budget, no history mode, no backoff
exclusion, and a hard cap on set size. Its SLO is "a charted series is verified within N
seconds" and it can meet it.

**(b) Completeness — hours to days, full universe, batch.**
Stop paying a provider round trip per check. Three signals already in the database find
candidates for free:

1. **Staleness** — `market_ingestion_state.coverage_end` vs. the expected settled close for that
   interval. One SQL predicate over ~143k rows.
2. **Interior holes** — a `lag(time) over (partition by venue, symbol, interval order by time)`
   pass finds spacing anomalies without touching a provider.
3. **Silence** — `market_series_revisions.updated_at` older than the interval implies nothing has
   been written.

Run those first; fetch only what they flag. That turns "26.5 hours per sweep" into "minutes for
the defects, plus slow background re-verification," which is what closing gaps immediately
requires.

The code is right to refuse a calendar grid as a *verdict*. But a calendar is the right thing as
a *candidate filter*. Promote it to a first-class `market_sessions` table (per exchange: session
open/close, holidays, half-days) and compute expected bar counts locally. A mismatch means "ask
the provider about this series"; it never means "there is a gap." That is the highest-leverage
change available, because it makes detection free at the point of detection and pays for a
provider call only when one is warranted.

**The open decision (2026-09-21).** Everything else in this review is implemented; this is not,
because it needs a source of truth chosen first. Two options, and they lead to different systems:

1. **Seeded calendar** — a `market_sessions` table loaded per exchange from published holiday
   schedules. Exact and auditable, but it is a data dependency somebody has to maintain, and a
   wrong or stale row invents gaps across the whole universe at once.
2. **Derived calendar** — infer sessions from the lake itself: a timestamp where a large majority
   of liquid symbols on an exchange hold a bar was a trading session. Self-maintaining, no
   external feed, and it degrades toward "ask the provider" rather than toward a false gap. It
   cannot bootstrap an exchange the lake barely covers, and a market-wide outage looks like a
   holiday.

Option 2 fits this codebase better — the existing design consistently refuses to assert a gap it
cannot prove, and a derived calendar preserves that. But it is a real subsystem, not a patch, and
the choice is the user's.

**(c) Readiness — incremental, and surfaced to the user.**
Drive the scanner audit off `market_series_revisions.updated_at > last_audit_at` (finding 5).
Then rank the rebuild by user exposure rather than round-robin: watchlist membership, index
membership, recent scan results, recent chart requests. The scanner truncates to the ~200
most-traded — precompute those first and the message disappears for most real queries long
before the full sweep completes.

### Close the loop to the user

This is the part of the brief not yet built. The incident stream goes to GitHub, a webhook and
`/status`. `runScan` reads none of it, so the user still sees "Narrow the other filters to cover
the rest" — advice to do something that will not help, with no sign the system knows.

`scan.ts` already has the machinery: `snapshotConditionCoverage` computes `pending` and
`candidates` per condition, and warnings already carry messages like *"The scanner is rebuilding:
N symbols are available and M are awaiting snapshots."* Extend that to the trend-line and zone
conditions and replace the truncation text:

> Precomputing this trend-line geometry: 8,400 of 13,012 symbols ready. Results will be complete
> in roughly 12 minutes.

Same underlying state, but it reports a bounded process instead of implying the query is the
user's fault. Small change in `scan.ts`, and the part that most directly answers *"this type of
message user do not need to experience."*

### Cross-provider agreement for history

Comparing against the one provider you asked is weaker than it looks — you learn that you match
Yahoo, not that you are right. Store a rolling per-series per-month digest over ordered
`(time, o, h, l, c, v)` as a materialized column, and reconcile Yahoo against Alpaca where both
cover a series. A divergence between two independent sources is a stronger signal, costs one
comparison rather than a full refetch, and catches what a single-provider diff cannot: an
unapplied split, a duplicated forming week, a 200× volume inflation.

---

## Vector database for comparing data gaps

No. It is the wrong primitive.

Gap detection is an **exact set difference over a totally ordered integer key**: `expected
timestamps − stored timestamps`. Vector databases do approximate nearest-neighbour search over
embeddings. There is no meaningful embedding of "the bar at 14:35 is absent," and approximate
recall is the wrong guarantee when the requirement is knowing exactly which bar is missing. An
index that finds 99.9% of gaps is worse than none, because it produces confident silence about
the rest.

1. **Embeddings are lossy where you need exactness.** OHLCV comparison is to the cent —
   `hasSameCandleValues` compares five fields for equality. Any embedding discards that
   precision, so you would fetch the row to compare anyway and the vector lookup bought nothing.
2. **The correct index already exists.** `market_candles` is keyed
   `(venue, symbol, interval, time)`. A `lag()` window function, or `generate_series` / `EXCEPT`
   against a calendar, answers this exactly in milliseconds with no new infrastructure.
3. **The cost is real and recurring.** You would embed ~143,000 series and re-embed on every
   revision — the revision trigger fires on every ingest — to answer a question SQL answers
   exactly and faster.

**What to use instead for the adjacent problem.** There is a real problem next door: data that is
*present but wrong* — an unapplied split, a 100× price spike, a repeated stale bar, an inflated
weekly volume. That is anomaly detection, not gap detection, and still not a vector problem. Use:

- **Cross-provider reconciliation** (Yahoo vs. Alpaca) — the strongest signal, above.
- **Statistical rules** — return z-score, volume z-score, `high < low`, close outside
  `[low, high]`, gap vs. a corporate-actions feed. Cheap, explainable, and they name the defect.
- **Digest comparison** to detect silent historical rewrites.

The one place clustering could help is **grouping the incident stream** so one root cause does
not open 400 GitHub issues. But the existing deterministic grouping by `(source, kind, venue)` is
explainable and auditable, which matters more in an alerting system than similarity does. If it
proves insufficient, cluster on structured error fields, not embeddings.

---

## Suggested order of work

1. **Done.** Finding 1 — the bootstrap seeds `revision` 0 instead of 1, so a pre-existing series
   matches a pre-037 snapshot's `source_revision`. The migration stays replayable.
2. **Done.** Finding 2 — the catalogue seeds `1d`/`1w`/`1M`; sub-daily intervals are seeded only
   from series that already exist, `DATA_QUALITY_ALLOW_LARGE_BACKFILL=1` restores the old
   behavior, jobs an earlier catalogue-wide pass created are retired, and `/status` discloses
   both interval sets. `DEFAULT_SNAPSHOT_INTERVALS` stays at eleven.
3. **Withdrawn.** Finding 3 — the constant raise already produces the progress message.
4. **Done.** Finding 5 — partial passes read only series whose candle revision moved and report
   `complete: false`, so they never resolve an unexamined group; a whole-inventory pass runs on
   its own `DATA_QUALITY_SCANNER_FULL_AUDIT_MS` lease.
5. **Done.** Finding 6 — the partial `priority_until` index is in migration 037, and priority
   survives three failed attempts with a recheck floor that grows per attempt.
6. **Not done.** Finding 4 and the `market_sessions` calendar. The calendar is a new subsystem
   and the recheck interval should become a measured sweep-age metric rather than a knob; both
   want a decision before a patch.
7. **Done.** A migration-against-populated-data test now applies the real 037 to a populated
   database. Verified to fail against the unfixed migration (`expected 0, actual 1`).
