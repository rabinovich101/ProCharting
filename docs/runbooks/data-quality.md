# Runbook — missing candles and scanner readiness

## When to use this

Someone reports one of these:

- a chart with a hole in it, a flat spot, or a price that stopped moving
- a scanner message about results being incomplete, rebuilding, or partial
- an alert or GitHub issue from the data-quality service
- a filter that matches nothing you expect it to match

If the complaint is about a **value being wrong** rather than **missing** — a close that disagrees
with another source, a split that looks unapplied — go to [Wrong values](#wrong-values-not-missing-ones)
directly. The census that drives most of this service only sees absent bars.

**Not this runbook:** deploy failures (`scripts/deploy-vm.sh` prints its own recovery), scanner
latency or 502s, or chart rendering. Reference for how the service works, rather than what to do
about it, is [`services/data-quality/README.md`](../../services/data-quality/README.md).

## Access you need

Port 8095 is loopback-only and there is no public ingress, so every `curl` below runs **on the VM**.

```bash
ssh-add ~/.ssh/id_ed25519
```

Connect with the key. There is an `SSH_PASSWORD` in the root `.env`; it is not for interactive use
and you should not reach for it even if something suggests you should.

For SQL, use the database container rather than a connection string:

```bash
cd "$PROCHARTING_SUPABASE_RUNTIME_DIR" && docker compose exec -T db psql -U postgres -d postgres
```

## Triage — 60 seconds

Run these four in order. Most incidents are identified before the fourth.

```bash
curl -s localhost:8095/health   # is the worker alive and progressing?
curl -s localhost:8095/metrics  # open issue count, audit and failure counters
curl -s localhost:8095/status   # sweep age, seeding coverage, grouped issues
curl -s localhost:8095/issues   # the latest 200 open issues with evidence
```

What to read:

| Field | Where | Means |
| --- | --- | --- |
| `ok: false` | `/health` | The worker is not progressing. Go to [Service is down](#service-is-down-or-stuck). |
| `data_quality_open_issues` | `/metrics` | Rising over hours = something is not self-healing. |
| `coverage[].sweepAgeSeconds` | `/status` | How long ago the **least recently checked** series was verified. `null` means no sweep has finished for that mode and interval. |
| `coverage[].unchecked` | `/status` | Series the auditor has never reached. Non-zero on a fresh deploy is expected; non-zero days later is not. |
| `seeding` | `/status` | Which intervals are seeded from the catalogue, and which only follow already-ingested series. |
| `verification` | `/status` | The deferral window and the floor — the guarantee that every series is provider-audited at least that often. |

`DATA_QUALITY_RECHECK_MS` is a floor on re-examination, **not** a cadence. Do not read it as a
freshness promise; `coverage[].sweepAgeSeconds` is the real figure.

## Symptom → cause

Start here when a user quotes a message.

| What they saw | What it means | Do |
| --- | --- | --- |
| *"These conditions were evaluated on the N most-traded of M candidates"* | Not a data gap. A request-time compute budget: the trend-line or zone geometry is not precomputed, so the scan read only the most-traded slice. | [Partial search](#partial-search) |
| *"Auto trend lines are being calculated for N of M"* / *"SNR levels are still being calculated"* | A registered geometry is mid-sweep. Self-healing. | [Waiting on a sweep](#waiting-on-a-sweep) |
| *"Price high/low data is still being calculated for N symbols"* | Some daily snapshot rows were written by a version whose price extremes are withheld (`SCANNER_ACCURATE_EXTREME_VERSIONS`, before `scanner-v5`), and the rebuild has not reached them. A bump to a later version does not show it, because rows from accurate versions keep serving their extremes. Self-healing. | Nothing, unless it persists: then check that the snapshot worker drains the queue. |
| *"The scanner is rebuilding: N available, M awaiting snapshots"* | Snapshot rows are missing or on an older algorithm version. | [Scanner rebuilding](#scanner-rebuilding) |
| *"The candle lake does not cover the X timeframe"* / *"The scanner snapshot does not maintain X"* | That interval is genuinely not maintained. Not a fault. | Tell them which timeframes are maintained; see `seeding` on `/status`. |
| *"The scanner snapshot does not maintain a 1w series for N of M candidates"* | Those candidates have daily candles but no weekly candles under the same key. On 2026-09-28, 305 rows came back. About 213 were warrants and rights Yahoo has no history for, 31 were delisted, and 60 were dot-form keys (`BRK.B`, `AAC.U`) that Yahoo only serves as `BRK-B` / `AAC-UN`, fixed in #544. | Classify them with `docs/runbooks/scanner-weekly-coverage-gap.sql` (read-only; the header explains each bucket). After #544 deploys, run `docs/runbooks/2026-09-28-dot-key-weekly-audit-reset.sql` (dry run first) so the dot keys' history restarts from now. |
| *"Fundamental data is N minutes old"* | The fundamentals worker is behind. | [`scanner_fundamentals_stale`](#issue-kinds) |
| *"N of M candidates listed after the 30D window opened, so these conditions cannot match them"* | Not a fault. Those listings are younger than the window: each is current, and its first stored `1d` candle, which comes after the window's opening, equals `market_ingestion_state.history_start_time` or lies within one day of `first_trade_time`, and no `1w` or `1M` bar with volume traded before it ([listing inception marker](../architecture/market-data-lake.md#listing-inception-marker)). They are left out; exports and MCP scans still succeed. | Nothing, unless a long-listed symbol is among them: then its marker wrongly proves inception. Compare its first stored `1d` candle with `first_trade_time` and `history_start_time`, and look for older `1w` or `1M` bars with volume. |
| *"N of M candidates listed before 1970, earlier than the lake stores, so these conditions cannot match them"* | Not a fault. Under an `All` chip, those candidates' daily snapshot rows carry `FROMLISTING` -1: their `1d` `market_ingestion_state.first_trade_time` is negative, a listing from before 1970 (IBM, KO, ^GSPC). The lake stores no candle before 1970, so their history never reaches inception and the snapshot never writes their `All` levels. They are left out; exports and MCP scans still succeed. Rows written before `scanner-v14` keep their old `All` levels until the rebuild recomputes them, so such a symbol is evaluated until its row is rebuilt. Whether such listings should instead get `All` levels from the lake's history since 1970 is an open product question for the owner. | Nothing, unless a listing from after 1970 is among them: then its `first_trade_time` is wrong. |
| *"Price high/low data (30D) is unavailable for N of M candidates because the requested daily history is missing or incomplete"* | Those candidates' newest stored daily candle is not the one their snapshot row was built from (a candle deleted or not yet written), or they have no daily candles. A row built on a session bar is not counted while the bar continues the lake's newest candle, even when that candle is before the window (a listing that has not traded since); a bar whose previous session the lake lacks keeps it here. Or no stored daily candle reaches the window's opening and the lake has not proven that their stored history reaches inception: a long-listed series the lake never deepened, a series with no marker, a stale `history_start_time` (no longer the first stored candle), a series whose `1w` or `1M` bars with volume traded before its first stored `1d` candle (HYPAF, SHLFF), or a listing from before 1970 (negative `first_trade_time`), which never reaches it. `All` has levels only for a series whose daily history reaches inception. Exports and MCP scans refuse until it clears. A listing from before 1970 never gets `All` levels, so an `All` chip discloses it instead of counting it here (the row above). | Compare `max(time)` of their `1d` candles with `scanner_metrics.as_of`; a recompute or the next ingest clears that case. Otherwise compare the first stored `1d` candle (`order by time limit 1`) with `market_ingestion_state.first_trade_time` and `history_start_time`, and read the first `1w` and `1M` bars with volume before it (a weekly bar keyed seven days or more before it, or a monthly bar from an earlier month in New York's calendar once its key is moved a day on and the candle's 12 hours on, means older trades; [reader contract](../architecture/market-data-lake.md#listing-inception-marker)). History mode deepening the series, or a marker that proves inception, clears it, except where older weekly or monthly trades disprove inception: once the walk verifies that Yahoo's daily endpoint has nothing older, nothing clears that series (open in todo.md). The scan caches its window readings without the marker in the key: a marker change reaches a cached window within 30 s, or up to 5 minutes while a pending scan holds it. Preset (1M/3M/6M/52W) and `All` levels come from the snapshot and wait for the refresh that a candle write (migration 021) or a marker change (migration 054) queues. |
| *"Anchored VWAP values need daily history the lake does not hold yet for N of M candidates"* | Those candidates' snapshot rows on the chip's timeframe are computed (`VWAPOK` 1), but the value the chip reads is missing and the snapshot marked that bar as waiting on lake history: `VWAPWAIT` plus the anchor's suffix (`VWAPWAIT@Y`; the bare `VWAPWAIT` for Session) in `values`, or, for a cross, the same key in `previous_values` for the bar before. The anchor's period opens at or before the tail's first bar, and the stored `1d` history is not proven to start at the listing, so deeper history or that proof can still supply the value. Only daily rows, and weekly or monthly rows whose tail is everything stored and starts in the daily series' first week or month, carry the marks. Exports and MCP scans refuse until it clears. | The same first-candle and marker check as the price row above. History mode deepening the series clears it, and so does a marker that proves inception, except for a listing from before 1970, or one whose `1w` or `1M` bars with volume traded before its first stored `1d` candle, which only deeper history clears. Once the walk verifies that Yahoo's daily endpoint has nothing earlier, such a listing's marks are dropped and the value stays missing for good. A candle write (migration 021) or a marker change (migration 054) queues the daily row; the snapshot worker queues the `1w` and `1M` rows when the daily `FROMLISTING` or the daily row's wait marks change. |
| A hole in a chart, or a price that stopped | A real candle gap, or ingestion stalled for that series. | [A specific symbol has a gap](#a-specific-symbol-has-a-gap) |
| The last **1W or 1M** candle disagrees with the quote, for hours, while 1D is correct | Either Yahoo's current-period row is impossible and could not be rebuilt (log `invalid provider candle omitted ... interval=1w` or `1M` for the current period; the tail reads `degraded`), or the forming period's bar stopped accepting refreshes: a live-quote-keyed row for a symbol whose Yahoo response has no period anchor (log `rejected N regressive period candle(s)`, job `result->'details'->>'rejected'`). | [A rejected forming period](#a-rejected-forming-period) |

## Procedures

### Partial search

The message is a compute budget, not missing data — every candidate has the history. It appears
when a trend-line geometry is not in the snapshot, which happens in two cases:

1. **The geometry is wider than the snapshot cap.** `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS` is
   15,100, which covers the editor's 15,000-bar maximum plus the shared 100-bar ATR warm-up. A
   lookback beyond that stays on the per-scan path by design.
2. **The registry is full.** `SCANNER_TRENDLINE_MAX_SETS` (4) per venue/interval, least-recently-used
   evicted. A fifth concurrent custom geometry falls back to the per-scan path.

Check which:

```sql
select venue, interval, signature, options, swept_at, last_used_at
from public.scanner_trendline_settings order by last_used_at desc;
```

If the geometry is absent and the user's lookback is ≤ 15,000 bars, it was evicted — the next scan
re-registers it and a sweep starts. Tell them to re-run; the message becomes *"Auto trend lines are
being calculated for N of M"*, which is progress rather than a dead end.

If the lookback is above 15,000 bars, the message is correct and the answer is to narrow the scan or
reduce the lookback. Do not raise the cap to make it go away: it exists because a 50,000-bar sweep is
about 300 ms per symbol, which is hours of worker time per interval.

### Waiting on a sweep

Confirm a sweep is actually moving rather than stuck:

```sql
select venue, interval, signature, swept_at from public.scanner_trendline_settings;
select count(*) from public.scanner_refresh_queue;
```

A queue count that falls over a few minutes is healthy — wait. A count that is flat with
`swept_at` null means the snapshot worker is not draining; check the scanner service, not this one.

### Scanner rebuilding

Expected after an algorithm version bump or a fresh deploy. Confirm scope:

```sql
select algo_version, count(*) from public.scanner_metrics group by algo_version;
select count(*) from public.scanner_refresh_queue;
```

If a single `algo_version` covers everything and the queue is draining, wait it out.

**If the whole universe is queued unexpectedly**, that is a known failure shape worth stopping for:
a universe-wide rebuild moves `scanner_metrics.updated_at` on every write, the base-row cache keys
off `max(updated_at)`, so the cache invalidates continuously and scans start timing out at 20 s.
Check whether the revision and snapshot sides disagree:

```sql
select count(*) from public.scanner_metrics s
join public.market_series_revisions r using (venue, symbol, interval)
where s.source_revision <> r.revision;
```

A large count here means something restated the universe. Do not "fix" it by restating
`market_series_revisions` — see [Wrong moves](#wrong-moves).

### A specific symbol has a gap

```sql
-- what the auditor knows about it
select * from public.data_quality_jobs
where symbol = 'AAPL' and interval = '1d';

-- what the lake holds around the reported hole
select time, to_timestamp(time/1000) at time zone 'UTC' as utc, open, high, low, close, volume
from public.market_candles
where venue='stocks' and symbol='AAPL' and interval='1d'
order by time desc limit 20;

-- any open incident for it
select issue_key, kind, status, occurrences, details
from public.data_quality_issues where symbol = 'AAPL';
```

Three outcomes:

- **A row exists with zero volume and flat OHLC.** That is a real untraded session, not an
  artifact. The provider publishes them. Nothing to do.
- **The row is absent and the auditor has an open `candle_gap`.** It is already being repaired;
  check `details` for `unresolvedTimes` and whether the provider also lacks the bar.
- **The row is absent and there is no incident.** Force an audit:

```sql
update public.data_quality_jobs
   set next_check_at = now(), attempts = 0, priority_until = now() + interval '15 minutes'
 where venue='stocks' and symbol='AAPL' and interval='1d' and mode='tail';
```

Then watch `/issues` for a minute. If the audit comes back `healthy` and the bar is still absent,
the provider does not have it either — that is not a gap this service can close.

**Resetting `attempts` does not unlatch a rejected write.** If the job returns to `unresolved`
with `details->>'rejected'` at 1 or more, the ingest guard refused the repair rather than the
provider failing, and forcing the audit only spends the round trip again. See below.

### A rejected forming period

A 1W or 1M bar whose close stops tracking while the same symbol's 1D bar stays correct is the
signature.

**An impossible provider row.** Since 2026-10-20 an impossible current-period row is rebuilt from
the lake's daily path (`rebuildRejectedFormingPeriod`, see
[market-data-lake.md](../architecture/market-data-lake.md#weekly-and-monthly-candles)). Before
that, CMI's 1W ended on the previous week from 2026-10-19 13:31Z: Yahoo's Monday row opened at
536.15 with a high of 535.495, and on a week's first session the 1wk row is that row. Still in the
logs (`invalid provider candle omitted ... interval=1w time=<current period>`) means the rebuild
failed: a settled day neither Yahoo nor SIP serves validly (no Alpaca access, or a null
placeholder SIP does not fill), or the budget. The tail then reads
`degraded` and the chart shows `Stale`. Read Yahoo's `1wk`, `1d` and `1m` for the symbol before
changing code. Before 2026-09-22 the forming-period guard in `services/market-data/src/db.ts` rejected
a whole candle when any one field looked regressive, so a provider restatement — Yahoo moving
META's forming weekly open from `680.380004882812` to `680.2999877929688` — dropped every later
refresh for the rest of the week. That guard is now a per-field merge. One refusal remains: inside
the current UTC week or month a Yahoo candle may not move the stored key later.

That remaining refusal freezes a series whose stored forming row is itself keyed at a live quote
time: every later poll carries a later key. On the chart this is two bars for the current period,
the last one frozen, and it does not self-heal — at the UTC rollover the frozen row is replaced,
but the new period's first live row is stored alone again. Until 2026-09-23 this was the state of
every exchange east of UTC — London forex under BST, continental European and Asian indices —
because Yahoo keys a 1wk/1mo bar at the exchange's own midnight (`Sun 23:00Z` for London), the lake
grouped by UTC, and the anchor landed in the previous UTC period while the live row was stored
alone (USDTRY=X 1W on 2026-09-22 held Monday 01:01Z's close). Those periods are now grouped by the
exchange's calendar, the live row merges into the anchor, and writing the anchor deletes the stale
live row in the next UTC period. Thin US symbols whose Yahoo weekly response has no anchor row at
all (AIIOW) can still reach this state. For London-zone series (forex, ^FTSE) a missing April 1M
bar, or a first BST week joined to the last GMT week, is expected: the lake's period index is UTC
and those periods share a UTC period, so they fold into one row
(`docs/architecture/market-data-lake.md`). The folded row is keyed in the earlier UTC period, so
during UTC April (1M) and the first BST week (1W) its tail audits
report `repaired` whenever the close moved. That is the fold, not a data defect.

```sql
-- the arithmetic tell: a forming weekly high below the daily highs inside the same week
select w.time, w.high as weekly_high, max(d.high) as daily_high, w.close as weekly_close
from public.market_candles w
join public.market_candles d
  on d.venue = w.venue and d.symbol = w.symbol and d.interval = '1d'
 and date_trunc('week', timezone('UTC', to_timestamp(d.time/1000.0)))
   = date_trunc('week', timezone('UTC', to_timestamp(w.time/1000.0)))
where w.venue='stocks' and w.symbol='META' and w.interval='1w'
  and date_trunc('week', timezone('UTC', to_timestamp(w.time/1000.0)))
    = date_trunc('week', timezone('UTC', now()))
group by w.time, w.high, w.close;
```

A `weekly_high` below `daily_high` cannot happen in correct data. The discriminator for *why* is
`data_quality_jobs.result->'details'->>'rejected'` — non-zero means the write was refused, not
that the provider was wrong — and the market-data log carries it every poll:
`[market-data] rejected N regressive period candle(s) for stocks:META 1w`. Compare the stored
row's key (`latestStoredTime`) with the period's open: a stored key that is neither at the
exchange's midnight nor at the UTC period open is the live-quote-keyed row above. A rejected forming period self-heals when the calendar
period rolls over, so an unexplained recovery at a week or month boundary is evidence for this
cause rather than against it.

A forming 1W/1M job that is `unresolved` with `rejected = 0` and the stored close equal to the
provider close was, until 2026-09-23, the auditor comparing exactly against a bar the lake had
merged: Yahoo's response had seen less of the period (its 1mo response omits the current week's
earlier sessions until the weekend), so the stored high or volume was larger and never matched.
The reread now accepts a stored forming bar that contains the provider's high, low and volume.
If it recurs, compare the stored bar with the provider's field by field — stored *narrower* than
the provider is a real defect. Stored wider is what the merge keeps, and it is correct unless the
stored volume is far above the sum of the period's daily bars: that is a double-counted response,
which the merge keeps until the period settles and is replaced outright.
Since 2026-12-26 a week's last day is no longer added twice where Yahoo's own days prove it
([market-data-lake.md](../architecture/market-data-lake.md#weekly-and-monthly-candles), "A quote already in the
week"). Months, weeks with a holiday before their last day, and thin stocks whose quote has another volume than the
day, still can be.

### Stuck or never-started history walks

A history walk steps back one window per turn (819 days for `1d`, 64 for `30m`, up to 200 for `4h` to
`12h` or 730 where only Yahoo serves the stock) until the window start reaches the provider's retention
start (epoch for daily, 2020-07-27 for intraday bars from Alpaca), then starts over after `DATA_QUALITY_HISTORY_RECHECK_MS`. A walk that keeps its cursor verifies nothing below it, and the
[listing inception marker](../architecture/market-data-lake.md#listing-inception-marker) is written
only when a walk passes a series' first stored candle. Count the walks by outcome (read-only):

```sql
select status, coalesce(result->'details'->>'reason',
         case when (result->'details'->>'invalid')::int > 0 then 'invalid'
              when (result->'details'->>'incompleteCoverage')::boolean then 'incompleteCoverage'
              else '-' end) as reason, count(*)
from public.data_quality_jobs
where venue = 'stocks' and interval = '1d' and mode = 'history'
group by 1, 2 order by 3 desc;
```

On 2026-11-15, 2,047 stock `1d` walks were stuck and 160 had never run. Each reason and what the
auditor does since #727:

| Reason (`result.details`) | Jobs | Cause | Since #727 |
| --- | --- | --- | --- |
| `invalid` > 0, no reason | 1,343 | Yahoo serves a settled row the lake's CHECK constraints refuse: an open outside its own high and low (SRGZ 2015-03-30 O 0.13 with H=L=C 0.19, a Yahoo-wide stale-open day for OTC names; CAGR's frozen open), or zero prices. The same rows come back on every retry. | `provider-invalid-candles`: the step passes and names the rows (`invalidTimes`, `invalidRules`, issue kind `provider_invalid_candles`). It still holds when invalid rows are over half the window or the lake stores a row at that time. The tail keeps retrying. |
| `no-provider-candles` with `invalid` | 18 | The window's only rows are invalid, mostly a listing day's zero-price placeholder (XSUN, PTAIY). | `provider-invalid-only`: empty when nothing is stored. Only a priceless placeholder (volume 0, a zero price) may mark the start. |
| `incompleteCoverage` | 327 | Windows across 2020-07-27 (SIP's daily start) whose prefix Yahoo answers with no rows: the SIP path reported SIP's coverage only. | Yahoo's empty answer covers the prefix. Such a window vouches for a SIP-era first bar only when Yahoo serves rows in it, so a stock Yahoo no longer serves earlier history for is never marked at its first SIP session. |
| `concurrent-change` | 198 | A write moved the series, or the serializable transaction failed (`40001`). 15 walks needing ~500 inserts failed on every attempt. | `details.conflict` is `revision` or `serialization`. A serialization failure is retried twice at once. |
| `audit_failed` | 89 | Database errors around the daily 06:00Z VM reboot and deploys; 71 at their first attempt. | `details.errorCode` carries the SQLSTATE. |
| `provider-empty-for-stored-history` | 69 | Yahoo serves nothing where the lake stores rows, mostly `legacy` rows. Yahoo lists LEG, AVB, EQR, QRVO, WBD, PSKY, DBRG, BBBY, CCO, LXP and BZH from 2026-07-17 and answers "Data doesn't exist" for their earlier ranges. | Asked again twice within the step, then the walk steps past the window unverified (`unavailable`, cursor moved). The window vouches for no first bar, so no history start is marked from it. |
| `provider-error` (timeout) | 3 | EAPH and SW time out in the window across 2020-07-27 on every attempt. | Not addressed; see todo.md. |
| none, `remaining` > 0 | see below | The answer holds a Yahoo row the upsert refuses, because the stored one is SIP's. | Since 2026-12-25 the step passes where both are the same bar (`keptSipBars`). |
| `pending` | 160 | Every unfinished walk is due again a second after its step, so a new job waited a whole round of the universe (about four days). | The history turn serves prioritized walks first (filling the batch from the ordinary queue), and discovery gives a new daily walk a day of priority, which ends when a step passes below its stored history. |

**Rows that do not settle.** `remaining` counts the bars that still differ after the write, and
`unresolvedTimes` names the first 20:

```sql
select symbol, interval, attempts, checked_at, result->'details'->>'providerDegraded' as degraded,
       result->'details'->'unresolvedTimes' as times
from public.data_quality_jobs
where venue = 'stocks' and interval in ('1d', '1w', '1M') and mode = 'history'
  and status = 'unresolved' and (result->>'remaining')::int > 0
order by attempts desc;
```

On 2026-12-25 it listed 283 walks. 187 stood over the running week or month alone, mostly of warrants, rights
and units: that ends with the period ([A rejected forming period](#a-rejected-forming-period)). 94 stood over
settled SIP bars, and 46 of these go on since the audit accepts a SIP bar that is the same as Yahoo's
([Candle audits](../architecture/market-data-lake.md#candle-audits)). What is left names a bar on another
price than Yahoo's. Compare it with the days before you decide which is wrong: LAB's stored days are a 35th of
their price, CAPS's stored weeks are right and Yahoo's are not. With `degraded` `true` the provider's answer
was incomplete, and the next complete one settles it.

A walk that goes on takes one window per round of the queue, about four days, unless it has priority. The `1w`
walks of CRIS, KNDI, SGLY, NUWE and IPDN need two or three until their weeks before March 2016 are right. The
statement for LMT and VSH below brings them through within the hour, with these symbols and `interval = '1w'`.
FLD's `1d` walk has priority until 2026-12-27 11:02Z; if the release comes later, put it first the same way.
Owner only, once this release is live on data-quality.

**Intraday walks.** The same query with `interval in ('30m', '8h', '12h')`. On 2026-12-23, 629 of these 631
walks of stocks were still on their first window, most after 23 tries: 575 with `incompleteCoverage` and 13
with `no-provider-candles` (a window longer than Yahoo keeps of its bars), 41 with `provider-error` and
`errorCategory` `timeout` (all but two on 1,024 or 1,536 days). Since then a window fits one request
([Candle audits](../architecture/market-data-lake.md#candle-audits)), and none of the three should be left after
one round of the queue, about four and a half days, except while a provider fails.
`incompleteCoverage` with `start` a few milliseconds before `providerCoverageStart` was a race with the
clock, and is gone too.

A `30m` walk takes five and a half months at that pace. The history lane's priority brings chosen ones
through within the hour (locally six walks in four minutes, beside 3,000 others). This does it for LMT and VSH,
whose old bars are up to 16% low. Owner only: it writes the job table. Not before this release is live on
data-quality, or the walks only repeat their timeout, and after the close: the six walks send about 900 requests to
Alpaca in 10 to 20 minutes, and live charts share its 200 a minute.

```sql
update public.data_quality_jobs
   set priority_until = now() + interval '1 day', next_check_at = now(), attempts = 0
 where venue = 'stocks' and symbol in ('LMT', 'VSH') and interval in ('30m', '8h', '12h') and mode = 'history'
   and (locked_until is null or locked_until <= now());
```

**Restart and prioritize walks** (one-time, owner-approved 2026-11-15, "Fix data first"):
`docs/runbooks/2026-11-15-history-walk-restart.sql`. Run it only after the #727 release is live on
data-quality. It restarts and prioritizes the `1d` walk of every stock whose scanner row lacks
`High.52W` (3,144 on 2026-11-15), prioritizes never-checked walks (495) and moves the other stuck
stock `1d` walks to the head of the ordinary queue (2,019); those run once the prioritized walks
no longer fill the history turns. The dry run prints the counts and rolls back; `-v apply=1`
commits. Two steps per restarted walk at 450-930 history steps an hour is about 8-16 hours. Watch
it drain:

```sql
select count(*) filter (where priority_until > now()) as prioritized,
       count(*) filter (where priority_until > now() and checked_at > now() - interval '1 hour') as stepped_1h
from public.data_quality_jobs where mode = 'history';
```

### Ingestion stalled for a symbol

A series that stopped receiving data is caught by the session census as a *behind* suspect, not an
interior gap. Confirm:

```sql
select venue, symbol, interval,
       to_timestamp(newest_time/1000) at time zone 'UTC' as newest
from public.market_ingestion_state
where venue='stocks' and interval='1d'
order by newest_time asc limit 20;
```

Series at the top with a `newest` far behind the others are stalled. If they are not being
suspected, the census may not be running — check for `session_census_failed` in the logs and see
[Census is not running](#census-is-not-running).

### Issue kinds

Everything in `/issues` has a `kind`. What each one means:

| Kind | Means | Action |
| --- | --- | --- |
| `candle_gap` | A bar the provider has and the lake does not, or a value that disagrees. | Self-repairing. Watch `details.unresolvedTimes`; persistent with `details.rejected` above 0 means the repair is being refused ([A rejected forming period](#a-rejected-forming-period)). |
| `provider_unavailable` | The provider failed or returned nothing. | Usually transient; backs off 30 s → 6 h. Persistent across many symbols = provider or credential problem. |
| `scanner_snapshot_missing` | A series with candles has no snapshot row. | The audit queues it. Check the queue drains. |
| `scanner_snapshot_stale` | Snapshot is behind its candles, algorithm, or source revision. | As above. If universe-wide, see [Scanner rebuilding](#scanner-rebuilding). |
| `scanner_snapshot_orphan` | A snapshot exists for a series with no candles. | Its worker removes it; queued automatically. |
| `scanner_indicator_pending` | A ready marker (`ATLOK`, `SRVZOK`, a registered geometry) is missing. | A sweep has not reached it. Self-healing unless flat for hours. |
| `scanner_settings_invalid` | A registry row's signature disagrees with its options. | The next scan rewrites it. Persistent = look at `scanner_trendline_settings` / `scanner_volume_zone_settings` by hand. |
| `scanner_fundamentals_stale` | No succeeded fundamentals refresh within the threshold, or a listed symbol the refreshes have left out whose last confirmation (`unconfirmed_since`) is older than it. An unchanged row's old `fetched_at` is normal: the refresh only writes changed rows. | Fundamentals worker in the scanner service, not here. `scanner_fundamentals_runs` shows the run status and `rows_fetched`. |
| `worker_failed` | A maintenance action threw. | `details.errorCode` carries the SQLSTATE. The `worker_failed` log line also carries `errorMessage`: the error's message, redacted and cut to 200 characters (log only, never the issue row). Clears only after that same action succeeds. |
| `period_extreme_mismatch` | A settled week/month and its daily bars disagree on the high or low by more than 5%. | See [Wrong values, not missing ones](#wrong-values-not-missing-ones). `details.samples` names the period and the daily bar. |
| `period_close_mismatch` | A settled period's close is more than 5% from its last daily close: two adjustment bases, or the last daily session is missing. | `details.samples[].sessions` below the period's trading days means a gap (see [A specific symbol has a gap](#a-specific-symbol-has-a-gap)); a steady ratio across many periods means two bases. |
| `period_volume_mismatch` | A settled week from Alpaca holds over 5% more volume than the stored days it is the sum of: Alpaca has completed one of them since the lake read it. | None: the same pass reads the days again, and the next one closes the issue. One that stays open: [Days shorter than their week](#days-shorter-than-their-week). |
| `stored_basis_mismatch` | A stock's stored daily closes are off the price the providers prove for the same sessions (a split, a spin-off adjustment, a ticker that changed hands). Key `stored-basis:stocks:<symbol>`; `details.sessions` holds both closes, `details.factor` reads `constant` for one price factor and `varying` for another instrument's prices. | Self-repairing: the symbol's history walks were restarted (`details.rebaseRequestedAt`) and the issue closes on a later probe. See [Stored basis](#stored-basis). |
| `stored_basis_disputed` | Alpaca and Yahoo serve different prices for the same old sessions, neither is proven right, and the stored price is one of the two, so it was left alone. Key as above; `details.sessions` holds the stored close, SIP's (`providerClose`) and Yahoo's (`yahooClose`). | Usually none: it settles when a provider corrects itself. See [Stored basis](#stored-basis). |
| `stored_basis_unrepaired` | A session is still off after two daily walks passed it, or could not reach it within 7 days (`details.restarts`). The auditor walks the symbol again once every 7 days and keeps the issue open until it matches. | The owner's: [Stored basis](#stored-basis). Degrades the `quality-stored-basis` health check. |
| `intraday_level_mismatch` | Stored intraday bars of a stock are off the price of their days, by one factor or outside the day's low to high, and auditing the stretch again did not change that. Key `intraday-level:stocks:<symbol>`; `details.series` names each series, how many sessions are off, and both closes of the newest one. | None at first: the stock is compared again when its days move, when it is charted, and about once a day. The days can be the ones left behind (an open `stored_basis_*` issue of the same symbol says so), and the bars match once they move. See [Intraday bars off their days](#intraday-bars-off-their-days). |
| `duplicate_daily_session` | Two daily rows for one New York session. | `repair-daily --venue=stocks`: dry run, apply, dry run again, exec'd in the running lake ([commands](../../services/market-data/README.md#repair-duplicate-daily-sessions)). |
| `financials_worker_stale` | The scanner's financials worker has not beaten for more than 10 minutes (`financials_worker_heartbeat`). Key `scanner:financials-worker`; silent when the heartbeat row or the table is missing. | Repair `financials_worker_restart`, the operator's: the scanner service, not here. Check that the scanner runs and holds leadership, and read its log for `financials worker iteration failed`; restart the scanner container if the worker is wedged ([financials.md](../architecture/financials.md#operations)). |
| `financials_source_degraded` | A financials source (`tradingview-quote`, `yahoo-dividends`, `tradingview-fund` or `tradingview-fund-series`, `financials_source_status`) needs a person. Key `scanner:financials-source:<source>`; silent when the table or row is missing or the source is `disabled`. `details.repair` names which rule fired. | `quote_protocol_review`: a 6 h protocol pause; TradingView's quote answer changed (for the fund rows: its fund session's fields, or its chart series names). Compare a live answer with the captured fields and fix the field list in code. `source_outage_review`: 3 failures in a row (`failures`), the last within 24 h and after the last success; read `last_error` and `reason` (`refused`, `timeout`, `rate-limited`, …). The source stays paused on its own circuit, and `SCANNER_FINANCIALS_QUOTE_ENABLED=0` / `SCANNER_FINANCIALS_YAHOO_ENABLED=0` / `SCANNER_FINANCIALS_FUND_ENABLED=0` switch it off. `source_status_writer`: the row is over 10 minutes old while the worker beats; an older scanner image (a rollback) or a failing status write. Check the scanner log for `financials source status write failed`. See [financials.md](../architecture/financials.md#operations). |

Issue keys are grouped by source, kind, venue and interval — one key covers many symbols, and
`details.sampleSymbol` is an example rather than the whole set.

### Service is down or stuck

```bash
docker compose -f services/data-quality/docker-compose.yml ps
docker compose -f services/data-quality/docker-compose.yml logs --tail=200 data-quality
```

`/live` answers even when the database does not, so:

- `/live` fails → the process is down. Restart the container.
- `/live` succeeds, `/health` fails → schema or database problem. Check `database_connection_failed`
  and `startup_failed` in the logs; both carry a SQLSTATE and never raw error text.
- Both succeed but `lastProgressAt` is not advancing → the worker is wedged on a long statement.
  Check for `lease_lost` in the logs, then restart.

### Building the census index

The census needs `market_candles_venue_interval_time_idx`. It is **not** built by the migration:
`create index concurrently` on a 3.4 GB table outlasts the deploy job's budget, and a cancelled
build leaves an *invalid* index whose name then satisfies `if not exists` on every later run — the
deploy goes green while the planner ignores the index forever. Migration 038 drops an invalid
leftover so the name is free; building it is a deliberate, one-time operator step.

Check whether it is there and usable:

```sql
select cls.relname, idx.indisvalid, idx.indisready
from pg_index idx join pg_class cls on cls.oid = idx.indexrelid
where cls.relname = 'market_candles_venue_interval_time_idx';
```

No row, or `indisvalid = f`, means the census is not running. Build it **outside the deploy**, in a
session that will not be killed — `tmux`, `screen` or `nohup`. It takes tens of minutes on the
production lake and does not block reads or writes:

```bash
nohup psql -c "create index concurrently market_candles_venue_interval_time_idx \
  on public.market_candles (venue, interval, time desc)" > /tmp/census-index.log 2>&1 &
```

If it is interrupted, drop the invalid index before retrying — otherwise the retry skips:

```sql
drop index concurrently if exists public.market_candles_venue_interval_time_idx;
```

Until it exists, the service logs `session_census_index_missing` each tick and skips the census.
That costs the census's head start on finding gaps; audits keep their ordinary rotation, so nothing
goes unverified.

### Census is not running

The census is what lets the auditor skip provider calls, so if it stops, the system falls back to
the ordinary rotation — slower, but not wrong. Confirm:

```sql
select venue, interval, count(*), max(to_timestamp(time/1000)) as newest_session
from public.market_sessions group by venue, interval;
```

First check the index is present and valid — see [Building the census index](#building-the-census-index);
a missing one is the most likely cause and logs `session_census_index_missing`. If the index is
fine and `newest_session` is more than a few days old, the census is stale. It **fails safe**: once every
recorded time falls outside the suspect window, deferral stops on its own and every series returns
to the ordinary cadence. Nothing needs to detect it. Look for `session_census_failed` in the logs
for the cause.

### Wrong values, not missing ones

The census sees absent bars and nothing else. A restated close, an unapplied split or a wrong volume
is invisible to it, and on an unsuspected series is caught only when the deferral floor expires —
`verification.guaranteedWithinMs` on `/status`, 24 h by default. That is a deferral ceiling, not
how old a sweep gets: provider capacity sets that, and `/status` reports the owner-facing target per
mode as `verification.sweepWithinMs` (`DATA_QUALITY_TAIL_SWEEP_SLO_MS`, 96 h, and
`DATA_QUALITY_HISTORY_SWEEP_SLO_MS`, 7 days).

To check one now, force the audit as in [A specific symbol has a gap](#a-specific-symbol-has-a-gap);
the audit compares actual provider values, not just presence.

To shorten the window globally, lower the floor and redeploy:

```bash
DATA_QUALITY_UNSUSPECTED_FLOOR_MS=21600000   # 6h instead of 24h
```

That trades provider budget back for detection latency. Raising
`DATA_QUALITY_UNSUSPECTED_DEFER_MS` does the opposite.

**A candle that "does not exist on TradingView"** (a daily wick far outside the session, as SPY
2026-02-02 had at 69.005) is usually a print Alpaca's SIP daily bar kept. The audit refuses it when
Yahoo and SIP's own 30-minute bars both miss it, but only when it fetches that session. The history
walk alone takes months to come back to a window, so the daily lake consistency pass sends every
SIP daily row that sticks out of its settled week or month back through that check, one session at
a time, 5 s apart. A refused print is repaired in that pass (`sip_daily_reverify` with
`status: repaired`, and market-data's `refused SIP daily ...` line); its
`consistency:stocks:<symbol>:period_extreme_mismatch` issue closes on the next pass. A healthy
answer is logged by nobody and leaves the issue open: SIP's intraday bars carry the print too
(`confirmed`), or Yahoo lacks the session. A session whose provider close sits more than 1% from
the stored close is not written (`status: unresolved`, `reason: off-stored-basis`): after a
split the provider serves it on today's basis while its stored neighbours keep the old one, and
one session cannot rebase a series. Writing it put DHY 2026-04-30 at 17.6 between days of 1.76 on
2026-10-19. Rebase such a series with `repair-candle-adjustments` below. The pass records the last symbol it finished in
`data_quality_leases.cursor` (`name = 'lake-consistency'`), so a pass a reboot or a timeout cut
short resumes there within the hour. `lake_consistency` logs `reverified` and `resumedAfter`. To
repair named symbols now, inside the market-data container (the image holds only the compiled
`dist/`, and its environment already carries `DATABASE_URL` and the Alpaca keys):

```bash
node dist/services/market-data/src/repair-candle-adjustments.js --symbols=SPY,IVW --intervals=1d
node dist/services/market-data/src/repair-candle-adjustments.js --symbols=SPY,IVW --intervals=1d --apply --audit-file=/tmp/sip-daily-repair.jsonl
```

The first is a dry run printing the planned replacements. It compares every stored SIP daily row
of those symbols, so read it before `--apply`: a refused print is a low-only or high-only change;
anything else is an Alpaca restatement to understand first. After a split, every row of the series
scales by one factor. Only `alpaca_sip` rows are rewritten, and Yahoo dailies stored before the
split keep the old basis. So check, before and after, where the Yahoo rows meet the SIP rows
(2020-07-24/27 on 2026-10-19):

- DHY and IMMP already had a step there;
- GPMT's two segments agreed, and its split step at 2026-09-29/30 moves back there;
- BSFC got worse at both ends of its SIP segment.

Such a step needs a Yahoo daily refetch. Yahoo 1w/1M rows inside the SIP years are not rewritten
either: DHY's week of 2026-04-27 stayed at 1.76 beside rebased dailies at 17.6. The next 1w or 1M
fetch that covers such a period rewrites it from SIP's days, for example the symbol's 1w history
audit; no CLI does. The period rebuild still keeps Yahoo's bar for a disputed period, but only
while Yahoo is on SIP's price basis there: every session's Yahoo close, and the bar's own close,
within 1% and a cent of SIP's. DHY's week fails that check (1.76 against 17.6), so its next 1w
fetch rebuilds it. Before this rule, every refetch returned Yahoo's week. A period with a session
SIP has no bar for still keeps Yahoo's bar on any basis. From a source checkout the same
command is `npm run repair-adjustments -- ...`. A `period_extreme_mismatch` that survives
it is one the guard could not prove: look for `provider_disagreement` in the logs. `confirmed`
means SIP's intraday bars carry the print as well (NYSE 2023-01-24 busted opening trades, SNDL
2021-02-11), and no automatic rule prefers Yahoo there.

### Days shorter than their week

Alpaca completes old days without notice. A weekly walk brings the week up to date in about 25 days, a daily one
only in about three months, so the daily lake consistency pass compares the volume of the two and reads the days
of such a week again ([what happened in 2026](../architecture/market-data-lake.md#days-alpaca-completed-later)).
The worker logs each read as `sip_daily_reverify`, with the week's first day as `sessionTime`.

- **An issue that stays open for days:** read that log line. `off-stored-basis` means that a close is more than 1%
  from the stored one. The pass writes nothing and hands the stock to the [stored-basis probe](#stored-basis), which
  can restart its walks. Where the lake refuses Alpaca's prices (IP, since a spin-off) the issue stays open.
  `healthy` has no line: Alpaca serves the days as they are stored, and the week is the older of the two. Its own
  walk settles it.
- **When a stock is read:** a pass takes about 11 hours and the next one starts 24 hours after it ends. After a
  restart it goes on where it stood.
- **A day that is short in the week as well** is not found: Alpaca has not completed it, or Yahoo has cut the
  stock's history and nothing rebuilds its weeks.
- **The five days of 2021 and 2022:** `nyse-short-days-census.sql` in this folder counts what is left (read-only).
  `2026-12-25-nyse-short-days-reread.sql` restarted the walks of the stocks concerned on 2026-12-26. It is done and
  need not run again. Its header keeps the dry run, the cost and the commands.

### Stored basis

The stored-basis probe goes through every stock in about two days and asks both providers for two of
its stored daily sessions, older than the eight days the live tail rewrites
([market-data-lake.md](../architecture/market-data-lake.md#candle-audits)). Where they disagree it
takes the one whose prices show no false jump
([rule](../architecture/market-data-lake.md#sip-daily-price-basis-upstreamsip-basists)). List what it
holds open:

```sql
select symbol, kind, last_seen_at, details->>'factor' as factor,
       details->>'rebaseRequestedAt' as restarted, details->'sessions' as sessions
  from public.data_quality_issues
 where status = 'open'
   and kind in ('stored_basis_mismatch', 'stored_basis_disputed', 'stored_basis_unrepaired')
 order by kind desc, last_seen_at;
```

- **`stored_basis_mismatch`:** nothing to do. The daily walk, and an hour later the weekly and monthly
  ones, run on the history lane's priority and the issue closes when the recorded sessions match. The
  weekly and monthly walks then run once more, so a weekly chart can keep single candles on the old
  price for up to two days after the daily one is right. A stock is probed
  again on the next pass, within about two days, or within seconds once a chart shows it and a day
  has gone by (at most 10 stocks a minute, `DATA_QUALITY_BASIS_PROBE_SPACING_MS`).
- **`stored_basis_disputed`:** nothing to do. The stored price is one provider's, nothing rewrites it,
  and it settles when a provider corrects itself, or on the day of a split once its first session has
  opened. A later split of the stock moves its disputed days too. To know which provider is right,
  compare the closes with TradingView; neither may be (COSM before 2025-10-20: SIP 20x too high, Yahoo
  20x too low). A spin-off only Alpaca applied is always disputed (SKYD, where Alpaca is wrong; APTV,
  where it is right). Where the provider's and Yahoo's close of a session are the same, only Yahoo serves
  it, and its own prices refute the split it was restated for (BFLR, 100 times higher).
- **`stored_basis_unrepaired`:** decide which case it is from `details.sessions`.
  1. One factor on every session (`factor: constant`, say 0.125 on both): a split the walk could
     not finish. Read the daily walk
     (`select status, attempts, result from public.data_quality_jobs where venue = 'stocks' and
     symbol = '<symbol>' and interval = '1d' and mode = 'history'`); for stored SIP rows,
     `repair-adjustments --symbols=<symbol> --intervals=1d` rewrites them in place
     ([commands](../../services/market-data/README.md)). Run one symbol at a time: it refetches
     every stored SIP session, and a list of symbols with disputed extremes exhausted Alpaca's 200
     requests a minute on 2026-12-21. It reports a price neither provider proves as `unavailable` and
     leaves it. Such days behind a data gap of years (AVZO, FIEE, GORO, AOMC after their next split) stay
     on the old price: no command moves them, and the reset is not for a split.
  2. Different factors, or a provider close with no relation to the stored one (`varying`): check
     the name and first trade the providers give the ticker now. If it changed hands, run
     `docs/runbooks/reused-ticker-series-reset.sql` (dry run, then `-v apply=1`, then the
     backfill in its header). It deletes the stored series, so it stays a decision.
  3. Yahoo's first row is later than the recorded sessions (it cuts a stock that leaves its exchange),
     and Alpaca's prices jump where the stored ones do not: Alpaca has a wrong split, and the stored
     prices are the right ones. Nothing rewrites them. Leave it. The same goes for one factor between
     0.55 and 0.92 where Alpaca's prices run on and the stored ones fall (SKYD, once Yahoo cuts it), if
     TradingView has the stored price. A reset would write Alpaca's.
  In the first two cases the issue closes by itself on the next probe after the sessions match.
- **The check stopped** (`quality-stored-basis` says the probe completed no stock for hours):
  `/status.verification.storedBasis` shows `completed`, `failed` and `lastCompletedAt` since the
  worker started, and `passSymbol` where the pass is. Read the worker log for
  `stored_basis_probe_failed`: a probe no provider answered counts there, so an outage stops it too.
  The pass's position and pace are the row `stored-basis` in `public.data_quality_leases`.
- **Off switch:** `DATA_QUALITY_BASIS_PROBE_ENABLED=0`. Open issues stay as they are.

### Intraday bars off their days

The auditor compares a stock's stored intraday sessions with its daily bars and audits the stretches that
are off again: after an audit has moved the days, when the stock is charted (at most once an hour), and in
a pass over all stocks that takes about a day
([rule](../architecture/market-data-lake.md#intraday-price-level-intraday-levelts)). To have one stock
compared within 5 minutes, open its chart. List what stays off:

```sql
select symbol, last_seen_at, details->'series' as series
  from public.data_quality_issues
 where status = 'open' and kind = 'intraday_level_mismatch' order by last_seen_at;
```

- **The same symbol has an open `stored_basis_*` issue:** the days are being moved, or are contested. The
  bars match after the days do. Nothing to do.
- **None, and it stays for days:** read the worker log for `intraday_level`. `unrepaired` counts the windows
  that changed nothing, by outcome: `healthy` (the audit finds the bars right, so look at the days),
  `unavailable` or `unresolved`, which end the series until the next check. Alpaca may no longer serve the
  stock's bars, and then nothing moves them. `intraday_level_failed` names a series whose comparison or
  audit threw, with the error's code: `57014` is a statement that ran out of its 15 seconds on the busy disk.
- **Compare with TradingView by hand** before changing anything: the issue shows the day's close and the
  last bar's for the newest session.
- **A bar is missing after a split:** it can be one no provider served on the new price. It is kept:

  ```sql
  select * from public.market_candles_quarantine
   where symbol = '<symbol>' and quarantine_reason like 'left behind by a split%' order by time;
  ```
- **Position of the pass:** `select cursor, locked_until from public.data_quality_leases where name =
  'intraday-level'`. It goes through the alphabet, one stock every 5 minutes.
- **Slower, or off:** `DATA_QUALITY_INTRADAY_LEVEL_MS` up to 7 days. Open issues stay as they are.

### Bars after an early close

Yahoo lists a bar at 13:00 New York on a short day, and releases up to #836 stored it in a stock's regular
intraday series ([rule](../architecture/market-data-lake.md#yahoo-intraday-live-quotes)). Where a stock had not traded
for hours, that row alone also became a `4h`, `8h` or `12h` bar, keyed 07:00 to 12:00.
`2026-12-23-early-close-bars-quarantine.sql` in this folder counts both kinds, and with `apply=1` moves
them to the quarantine table. Its header has the commands and the undo. Run it after the release with the rule
is live, and outside US market hours. What it moved:

```sql
select * from public.market_candles_quarantine
 where symbol = '<symbol>' and quarantine_reason like 'after an early close%' order by time;
```

A new bar there after a later short day means that Yahoo did not declare the early close in time. Compare
`meta.tradingPeriods` of its chart with the exchange's calendar before running the script again with that day.

The `1h` series of `^GSPC` and `^DJI` had a 13:00 bar on short days, alone or beside a 12:30 bar.
`2026-12-24-early-close-index-hour-rekey.sql` made one 12:30 bar of each on 2026-12-25. It is needed again only if a
release before #841 has run since. The copies have the reason `index hour keyed at an early close, source ...` (the
13:00 bars) or `index hour cut at an early close, source ...` (the 12:30 bars; some were complete). Their 13:00 bar
on `1m` to `30m` is right. `^VIX`'s on `1h` is one of its old bars (next section).

After either script the table is right at once, and a chart may still show the old bars from the app's own copy.
Request each changed series from `/api/stocks` until that copy is new
([how](../architecture/chart-data-loading.md#stock-current-tail-route-apistocks)).

### Overlapping index hours

Releases up to #853 stored `1h` to `12h` bars of `^VIX` and the Treasury yields that also hold the last 20 to 50 minutes
before their key ([rule](../architecture/market-data-lake.md#overlapping-index-hours)). Under the release after it a `1h`
chart of `^VIX` shows old and new bars side by side until this has been done once. On production it was, on 2026-12-26 at
15:16 UTC: 20 walks in 82 s, 611 bars moved. The steps, for another database:

1. Check that market-data and data-quality run that release: the images carry its commit. Under an older one the old bars
   come back.

   ```bash
   ssh procharts 'docker ps --format "{{.Image}}" | grep -E "procharting-(market-data|data-quality):"'
   ```

2. Dry run, then apply `2026-12-26-overlapping-index-hours.sql`; its header has both commands. This first run queues the
   history walks of 20 series and moves nothing. The auditor then reads the last 60 days of each from Yahoo, in a few
   minutes.
3. When the dry run shows no walk waiting, apply again. That moves the old bars, about 610, to the
   quarantine table. An old bar without its new one stays, so do it until the dry run finds nothing. A series the dry
   run lists as held has a bar at a new time that Yahoo did not serve, so an old one. Nothing of it is moved: find that
   bar and decide about it first. A walk that still
   waits after half an hour did not get through: its status says how the last try ended, and another apply queues it
   again.
4. Renew the app's own copy of every series:

   ```bash
   for symbol in VIX TNX TYX FVX IRX; do for interval in 1h 4h 8h 12h; do
     until curl -s -o /dev/null -D - "https://tradingvoo.com/api/stocks?symbol=%5E$symbol&interval=$interval&limit=5000&confirm=true" |
       grep -qiE '^x-market-data-tail-state: fresh[[:space:]]*$'; do sleep 3; done
     echo "^$symbol $interval is new"
   done; done
   ```

   It takes under a minute. A read that says `deferred` is not enough: another one was at the series, and the app goes on
   serving the old bars from its copy, as confirmed. If the loop hangs at a series, Yahoo does not answer.
5. `^VIX` on `1h` now has bars at 09:30, 10:30 and so on, as on TradingView.

What it moved:

```sql
select * from public.market_candles_quarantine
 where symbol = '^VIX' and quarantine_reason like 'overlapping hour%' order by interval, time;
```

Bars older than 60 days stay as they were stored. From 2026-07-16 to 2026-10-27 those are two kinds of `^VIX`'s hours, at
the full hour and at half past. The undo in the header is for going back to a release before this one;
the header also says which new bars have to go then.

### Index bars at old times

Releases without `findBarOpenClocks` (`services/market-data/src/upstream/stocks.ts`) stored the `30m` bars of `^VIX`'s night
session at 03:00, 03:30 and so on, and the `15m` and `30m` bars of the Treasury yields' short days from 10:30. The first
release with it has them at TradingView's times ([rule](../architecture/market-data-lake.md#overlapping-index-hours),
"Below an hour"), and a chart shows old and new bars side by side until this has been done once:

1. Check that market-data and data-quality run that release: the images carry its commit. Under an older one the old bars
   come back.

   ```bash
   ssh procharts 'docker ps --format "{{.Image}}" | grep -E "procharting-(market-data|data-quality):"'
   ```

2. Queue the history walks of the nine series. Without the list of step 3 the script moves nothing:

   ```bash
   ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-26-index-bars-at-old-times.sql
   ```

   The auditor then reads the last 60 days of each from Yahoo, in a few minutes. Wait until the dry run, the same command
   without `-v apply=1`, shows no walk waiting. Look at a walk that still waits after half an hour:
   - `unresolved` or `unavailable`: it did not get through. Queue it again.
   - `healthy` or `repaired`, and checked since: it is through, but Yahoo has no 5m rows for a half hour beside an old bar. Go on.
3. **Verify every old bar.** The script takes out only what is on this list, so there is no way around this step:

   ```bash
   node scripts/verify-index-bars-at-old-times.mjs > /tmp/verified-index-bars.sql
   ```

   The check reads the nine series from production, read-only, and Yahoo's 5m rows anew, and looks for each old bar in the
   rows of its own time. New bars at both of its times are not enough. Where Yahoo lacks the rows from 04:00 to 04:25, the
   bars of 03:45 and 04:15 are there all the same, and a low of 04:00 is in neither. Read what it prints:
   - Expected are about 720 verified bars, and seven of the yields, all of 14:00 on 2026-11-27 and 2026-12-24, that are `not
     covered`: they have later prints than Yahoo's 5m rows. They stay.
   - `has no new bar at ... yet`: the walk has not been there. Back to step 2. That does not help on the first night of the
     60 days. The walk reaches back seven hours less than Yahoo, so between 00:15 and 07:15 UTC it starts in the middle of
     that night. The old bars before its start stay, like those of the nights before.
   - `is not covered` at another time, or `which Yahoo's 5m rows make otherwise`: Yahoo lacks rows now, or did when the new
     bar was stored. The old bar stays. Verify again on another day.
4. Look at the dry run with the list, then apply:

   ```bash
   cat /tmp/verified-index-bars.sql docs/runbooks/2026-12-26-index-bars-at-old-times.sql | ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q'
   ```

   ```bash
   cat /tmp/verified-index-bars.sql docs/runbooks/2026-12-26-index-bars-at-old-times.sql | ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1'
   ```

   `old bar to move` adds up to the number the check gave. A bar that has changed since stays, and needs a new list.
   `stays: another backup is in its place` means that the quarantine table holds a copy of another repair for that time. The
   script never overwrites one: look at that copy first.
5. Renew the app's own copy of every series:

   ```bash
   for series in VIX:30m TNX:30m TNX:15m TYX:30m TYX:15m FVX:30m FVX:15m IRX:30m IRX:15m; do
     until curl -s -o /dev/null -D - "https://tradingvoo.com/api/stocks?symbol=%5E${series%:*}&interval=${series#*:}&limit=5000&confirm=true" |
       grep -qiE '^x-market-data-tail-state: fresh[[:space:]]*$'; do sleep 3; done
     echo "^${series%:*} ${series#*:} is new"
   done
   ```

   It takes under a minute. Until then the app goes on serving the old bars from its copy, as confirmed.
6. Restart the alerts service. It loads the bar times of a series with an alert on a drawn line once and never drops one, so
   it would go on counting the old bars:

   ```bash
   ssh procharts 'docker restart alerts-alerts-1'
   ```

7. `^VIX` on `30m` now has bars at 03:15, 03:45 and so on to 09:15, then 09:30, as on TradingView.

About 900 bars of `^VIX` on `30m` remain in the dry run for good, as `stays: has no new bars beside it`: its night bars from
before the 60 days, at 03:00 and 03:30. They hold the right prices. Each trading day until the script runs leaves 13 more,
and from 2027-01-26 on the yields' old bars of 2026-11-27 stay as well.

What it moved:

```sql
select * from public.market_candles_quarantine
 where symbol = '^VIX' and interval = '30m' and quarantine_reason like 'bar at an old time%' order by time;
```

The header has the undo (3), which puts the old bars back beside the new ones, and the SQL for going back to a release before
this one (4). Run 4 only then, and as it stands there. It takes out the new bars of these nine series alone. By their
minutes alone `^VIX`'s quotes of 16:15 and the hourly bars of the yields would go as well.

### Old bars off the regular grid

20 series of 14 stocks held bars from before migration 017 at times no provider has a bar for: on the full hour
between the `1h` bars, and before 09:30 or after 16:00 New York on `30m` and `4h`
([known gap](../architecture/market-data-lake.md#known-gaps-and-open-items)).
`2026-12-25-off-grid-legacy-bars-quarantine.sql` in this folder counts them, and with `apply=1` moves the ones Alpaca
has the time or the day of to the quarantine table. Its header has the commands and the undo.

**After `apply=1`, refresh the app's snapshots.** They still hold the bars, and only a reply with the tail state `fresh`
replaces one ([stock route](../architecture/chart-data-loading.md#stock-current-tail-route-apistocks)). This asks up to
eight times for each series, and prints the ones that never got it and a count. Repeat it until all are refreshed:

```sh
site=https://tradingvoo.com
series=$(ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -qAtF" "' <<'SQL'
select distinct symbol, interval from public.market_candles_quarantine where quarantine_reason like 'off the regular grid%';
SQL
)
while read -r symbol interval; do
  for try in 1 2 3 4 5 6 7 8; do
    state=$(curl -sG -o /dev/null -D - "$site/api/stocks" -d "symbol=$symbol" -d "interval=$interval" \
      -d limit=5000 -d confirm=true | tr -d '\r' | awk 'tolower($1) == "x-market-data-tail-state:" {print $2}')
    [ "$state" = fresh ] && break
    sleep 3
  done
  echo "$symbol $interval ${state:-unanswered}"
  sleep 1
done <<< "${series:?no moved bars, nothing to refresh}" |
  awk '$3 == "fresh" {fresh++; next} {print} END {print fresh + 0, "of", NR, "refreshed"}'
curl -s "$site/api/stocks?symbol=LMT&interval=1h&limit=5000" |
  python3 -c 'import json, sys; print(sum(bar[0] % 3600000 == 0 for bar in json.load(sys.stdin)), "bars on the full hour left")'
```

The alerts service counts the bars under a drawn line and keeps them in memory. No alert was set on an intraday interval
of a stock on 2026-12-25. If one is on a drawn line in one of these series, restart the service after the refresh
(`docker restart $(docker ps -q --filter label=com.docker.compose.service=alerts)` on the VM).

**What stays** (`stays` in the output) were 1,154 `30m` bars of AAPL, GOOGL, ISRG, SKHY, SMCI, SPCX and VST on 2026-12-25.
On their days the regular bars are old ones too. The stock's `30m` history walk replaces those, 64 days in four and a half,
and then the script takes the rest. From where the walks were that day this takes two weeks for GOOGL, SKHY and
SPCX, a month for AAPL and ISRG, six weeks for VST and five months for SMCI. The statement under "Intraday walks" above,
with these seven symbols and `30m`, brings them through sooner. A dry run shows what has become ready.

### Flat days before a listing

A daily chart that begins with a flat line at one price and volume 0, up to the day the stock was listed,
holds days Alpaca served from before the listing
([rule](../architecture/market-data-lake.md#days-from-before-a-listing-upstreamsip-listingts-pre-listingts)).
New ones are left out. Stored ones stay until a script takes them out.

- DV, 185 days: `2026-12-26-dv-pre-listing-days.sql`. Without a variable it is a dry run, and only `-v apply=1`
  commits. It stops unless DV is in exactly the state it was written for. Run it after market-data and
  data-quality run a release with `omitPreListingDays`; under an older one the days come back.
- **#854 has to be deployed first.** Before it, `repair-quarantined` asks Alpaca for the moved days and stores them again.
- Afterwards the first `1d` bar is 2021-04-21, open 35, and April 2021 opens at 35 on `1M`. Reload an open chart.
- Undo: `2026-12-26-dv-pre-listing-days-undo.sql`, with the same dry run and `apply=1`.
- Do not write a rule on the shape alone for other stocks. Yahoo's flat days without volume are real sessions.

## Turning things off

In increasing order of blast radius. Prefer the narrowest that resolves the incident.

```bash
# 1. Stop deferring: every series returns to the ordinary recheck cadence.
DATA_QUALITY_UNSUSPECTED_DEFER_MS=60000

# 2. Stop the census entirely (suspicion and deferral both stop; audits continue).
DATA_QUALITY_SESSION_CENSUS_MS=86400000

# 3. Stop the worker but keep the operations API answering.
DATA_QUALITY_ENABLED=0

# 4. Do not deploy the service at all.
PROCHARTS_DATA_QUALITY_DEPLOY=false
```

None of these lose data. The audit jobs, cursors and incident history are durable, so the worker
resumes where it left off.

## Rollback

To return to a release before this service existed: stop data-quality, set
`PROCHARTS_DATA_QUALITY_DEPLOY=false`, and restore that release.

**Do not run the new worker against an older scanner.** The scanner captures a source revision
before reading candles and stores it with its result; an older scanner does not, and the audit will
read every snapshot as stale and requeue the universe.

Migrations are replayable by design: `infra/supabase/scripts/supabase.sh` runs an edited migration
again together with every later file of its phase, and a forced deploy runs all of them. Migration
037 and 038 are both idempotent.
Rolling the schema back is not normally necessary and is not the first thing to reach for.

## Wrong moves

Things that look like fixes and are not:

- **Restating `market_series_revisions` to "resynchronise" it with `scanner_metrics`.** The snapshot
  worker copies `revision` into `source_revision`, and a rebuild is not a candle write, so a series
  the last wave already repaired sits at matching values with its original timestamp. Restating it
  makes converged rows stale again — it swaps which half is broken rather than fixing either.
- **Raising `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS` to silence a partial search.** It puts an
  hours-long sweep into the refresh queue.
- **Reading `DATA_QUALITY_RECHECK_MS` as a freshness figure.** Use `coverage[].sweepAgeSeconds`.
- **Setting `DATA_QUALITY_ALLOW_LARGE_BACKFILL=1` casually.** It seeds every interval from the full
  catalogue, which is the full-universe intraday ingestion that
  `services/market-data/scripts/backfill-us-market.sh` refuses without an explicit acknowledgement
  and a 200 GB / 1 TB free-disk floor. Check the disk first.
- **Treating a flat zero-volume daily row as corruption.** Those are real untraded sessions.

## Escalation

1. **A single symbol, provider also lacks the data** — not actionable here. Record it and move on.
2. **Many symbols across one venue or interval** — likely ingestion or provider credentials, not
   this service. Check `market-data` logs and Alpaca/Yahoo credentials.
3. **Scans timing out while the universe is queued** — the base-row cache brownout. Stop the
   requeue source before anything else; it will not drain faster on its own.
4. **Anything touching `market_candles` values by hand** — get a second pair of eyes. Every repair
   path in this service is designed so the provider decides, and manual writes bypass the fencing
   that keeps a concurrent write from being clobbered.

With `DATA_QUALITY_GITHUB_TOKEN` set, unresolved incidents are grouped and filed automatically, with
recovery closing them and recurrence reopening them. The service cannot alert while it is itself
down, which is why `/health` and `/metrics` should be monitored externally as well.
