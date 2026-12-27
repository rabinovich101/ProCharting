# Data-quality operations

## Scanner availability alerts

- Run `rtk proxy node --test scripts/tests/scanner-availability-monitor.test.mjs`.
  Cover HTTP failures, malformed/empty rows, latency and body-read deadlines,
  repeated failure, healthy recovery, incident reuse/reopening, and uncertain
  GitHub create responses. These tests use isolated HTTP/GitHub fixtures.
- `.github/workflows/scanner-availability.yml` probes the public stock scan from
  VM 104. A VM 104 timer dispatches it every five minutes; GitHub's own schedule is a
  sparse fallback (github-actions.md, "Scanner monitor dispatch timer"). It does not
  replace the database audits below.
  Three failed probes open an issue assigned to the repository owner; two healthy
  probes close it. Email delivery follows the owner's GitHub preferences.
  A scheduled run that finds no dispatched run from the last 20 minutes opens a
  second issue for the stopped timer (github-actions.md, step 2).
- After merge, dispatch the workflow and inspect its status, elapsed time, and
  incident action. Do not manufacture a production outage to test notifications.
  A healthy run does not prove real GitHub issue delivery during an outage.
- For the existing app warning, run the scanner suite cases for failure text,
  malformed successful responses, incomplete versus completed empty results, and
  normal empty results. Inspect CDP Runtime/Console/Network evidence. Fixtures
  prove the warning and retry control, not live market-provider coverage.
- Record production observations separately from fixtures. VM 104 or shared-host
  failure can delay checks, and a dispatched run waits behind any CI job on the one
  runner, so five minutes is not a strict SLA.

The private service monitors persisted OHLCV, daily quote consistency, and scanner readiness. Its operations API is not a public account endpoint.

## Daily quote consistency

- Run `rtk proxy node --experimental-strip-types --test services/data-quality/tests/quote-audit.test.mts services/data-quality/tests/quote-config.test.mts services/data-quality/tests/quote-worker.test.mts`.
- The regression must flag ALAB's $363.46 / +19.85% response using September 18's
  $303.25 baseline and accept +6.67% against the calendar-verified September 21
  close of $340.74. Missing the exact prior close is unavailable evidence.
- The snapshot route's own 404 for a symbol with no quote is unavailable with reason
  `snapshot_not_quoted`, and a per-series audit holds the symbol for 24 hours in its own
  `quote-hold:stocks:<SYM>` row. An HTML
  or bodyless 404, another symbol's entry, a transient reason and any 502 stay
  `snapshot_unavailable` with no hold (`quote-audit.test.mts`); the sentinel batch is never held
  (`quote-worker.test.mts`). The worker skips a held symbol, and reading the hold recovers its
  `service:quote-worker:<SYM>` issue even after a database fault (`quote-worker.test.mts`).
  `quote-operations.test.mts` proves the hold in PostgreSQL: one issue row, the audit claim
  released at once, a hold row about 1 h out.
- A non-sentinel symbol's per-series quote is audited at most once per `DATA_QUALITY_RECHECK_MS`,
  counted between candle audit starts, though the live lane re-audits a charted series' candles
  every 15 to 25 s. A failed or refused audit, or a failed recovery write, starts no interval; the
  interval is measured from the candle audit's start and is checked before the hold read
  (`quote-worker.test.mts`). In production, count data-quality's `ProCharting/1.0` snapshot
  requests per symbol in the Caddy log: a non-sentinel symbol whose daily chart is open should
  show about 2 per 30 minutes, not about 70.
- Run `quote-operations.test.mts` with an owned empty
  `DATA_QUALITY_QUOTE_TEST_DATABASE_URL` named `data_quality_quote_test` and
  `DATA_QUALITY_BROWSER_TEST=1`. It uses real loopback snapshot/operations HTTP
  and PostgreSQL; only Yahoo, Alpaca, and GitHub responses are fixtures.
- Verify mismatch, provider outage, missing prior close, and healthy recovery.
  Unavailable evidence must preserve the same open GitHub incident. A delayed
  healthy result with an expired lease must not resolve a newer mismatch.
- Inspect `/status.verification.quotes`, open `/issues`, reload after recovery,
  and `/issues?status=resolved` with clean CDP Runtime/Network evidence. The
  status describes configured sentinels and the latest batch, not every stock's
  freshness. Unsupported calendars remain unverified.
- Stop only the test-owned database and remove any generated artifacts. Textual
  evidence belongs in `docs/verification/daily-quote-monitor.md`.

## Verification

`services/data-quality/tests/status-schema.test.mts` runs the real loopback `/status` handler
against an isolated database stub and requires `verification.scannerCadenceMs` to match the
configured cadence. The health collector allows the larger of 15 minutes and three scanner
audit cadences before reporting that auditor stale; a supported hourly cadence must not alert
at 15 minutes. This schema test does not establish production audit progress.

1. Run service unit tests and build from `services/data-quality`.
2. Provision isolated PostgreSQL databases. Set `DATA_QUALITY_TEST_DATABASE_URL` to an empty database named `data_quality_test`, and the scanner/candle test URLs to separate empty disposable databases. Never use production. The operations test creates minimal source fixtures, applies migrations 037 and 048 twice each, and removes its fixtures; the scanner integration uses a rollback transaction.
3. Set `DATA_QUALITY_BROWSER_TEST=1` and run the service tests with the web app's Playwright/Chromium installed. The operations test starts its own loopback HTTP server on a random port. It opens `/status` and `/issues` in Chromium, confirms an incident, resolves it through the real database, reloads the issue list, and checks `/issues?status=resolved`. CDP Runtime and Network diagnostics must have no exceptions or failed requests.
4. Run scanner UI regressions for Auto Trend Line, S/R Vol, partial coverage and complete coverage. Inspect their trace actions, requests and screenshots. These use mocked account/scan data and do not establish provider availability.
5. Verify deployment shell tests, service Docker build, and Kubernetes manifest validation. Clean owned browser output and stop only test-owned processes/containers.

## Required assertions

- Discovery seeds daily-and-above intervals for every catalogued symbol and shorter intervals only for series that already exist; the acknowledged override restores catalogue-wide seeding, and withdrawing it retires the jobs that pass created.
- Migration 037 applied to an already populated database leaves a healthy snapshot universe ready and queues nothing; a replay does not reset a revision that has advanced.
- A series whose coverage stopped while its venue kept trading is suspected; one that stopped before the window is inactive.
- A series the census finds complete skips the provider until the deferral window, but never past the verification floor from its last audit. Unchecked, failing, charted and history jobs are never deferred, and deferral never moves a check earlier.
- The session census suspects a series absent from a daily time its venue shares, and never suspects a late listing, a delisting, a time too few symbols share on either a large or a small venue, a time older than the tail lane's reach, or a series the audit just cleared. A suspect is promoted in the tail queue and never recorded as a gap.
- A partial scanner pass reads only series whose candle revision moved, reports itself incomplete, and never resolves an issue it did not examine.
- `/status` reports a sweep age taken from the least recently checked series, and none at all for a group still holding a series the auditor has never reached.
- A missing interior provider candle and settled OHLC revision repair through canonical persistence, then match a database reread.
- Unsupported, invalid, degraded, partial and provider-failed ranges do not become healthy coverage; failed historical cursors do not advance.
- History walks (#727; `candle-audit.test.mts`, `history-walk-scheduling.test.mts`, `operations.test.mts`, `candle-audit-postgres.test.mts`, market-data `sip-daily-verification.test.mts` and `db.test.mts`):
  - A settled history row the provider serves invalid (SRGZ 2015-03-30: open 0.13 below H=L=C 0.19) no longer holds the cursor. The step is `healthy` or `repaired` with reason `provider-invalid-candles`, `invalidTimes` and `invalidRules`, and records no coverage receipt. It still holds when invalid rows are over half the window or the lake stores a row at an invalid time; the tail keeps retrying.
  - A window whose only rows are invalid (at most 5) is empty when nothing is stored (`provider-invalid-only`). It may mark the history start only when every row is a priceless placeholder (volume 0, a zero price).
  - Each advancing history step records `details.markableFirstTime`: its first valid provider row, or null when a stored row precedes it, a priced invalid row precedes it, or (stocks) it is a SIP-era row in a window reaching below 2020-07-27 where Yahoo served nothing. The next empty step marks exactly that candle while it is still the first stored one; a retry of the same window keeps it.
  - A window the provider answers empty over stored rows (`provider-empty-for-stored-history`) is asked again twice within the step, then stepped past (`unavailable`, cursor moved, `markableFirstTime` null, attempts reset, no backoff).
  - A daily window across 2020-07-27 whose prefix Yahoo answers empty is covered from its start (`providers` yahoo and alpaca).
  - A serialization failure (40001/40P01) is retried twice at once; `details.conflict` tells it from a revision change. `audit_failed` records `errorCode`.
  - The history turn claims prioritized walks first and fills the batch from the ordinary queue. Discovery gives a new daily history walk a day of priority; it ends at `verified-empty-history`, `provider-invalid-only` or the end of the cycle.
  - Production, after deploy: the stuck stocks 1d history count (2,047 on 2026-11-15) falls as the walks are claimed, and the restart of `docs/runbooks/2026-11-15-history-walk-restart.sql` marks or deepens the 52W-lacking scanner rows.
- A provider-certified empty historical window does not manufacture weekend/holiday gaps. A forming candle's expected change is not an incident.
- A US stock's daily row for a session that has not settled (before 16:15 New York) is neither compared nor written in tail or history mode, and an invalid one is not counted. The coverage receipt ends 1 ms before it, so `wasWindowFetchedRecently` does not vouch for that session. A response holding only such rows is `healthy` (`only-unsettled-candles`), not `unavailable`. From 16:15 the row is audited like any other, and indices keep persisting their forming row. Fixtures: `candle-audit.test.mts` and the `candle-audit-postgres` subtest.
- A competing source revision prevents an older audit response from overwriting it.
- A settled SIP daily extreme Yahoo and SIP's 30-minute bars both miss is clamped to SIP's reach and the stored row is repaired (SPY 2026-02-02 69.005 -> 689.425). With Yahoo down, missing the session, or the 30-minute request failing, the repaired row stays (the upsert does not widen it back): the audit reads `unresolved` when degraded and `healthy` when Yahoo just lacks the session. A failed 30-minute check serves Yahoo's row for that session, and a live deadline during the check keeps Yahoo's result. Real prints Yahoo reports (NFLX 2025-01-21, ICLN, CBOE, CTNT's closing cross) are not questioned; prints SIP's intraday bars carry too (SNDL 2021-02-11, T 2023-01-24) are kept and counted as `confirmed`. Fixtures: `services/market-data/tests/sip-daily-verification.test.mts` and the `candle-audit-postgres` subtest.
- The lake consistency sweep opens one issue per series and kind for a daily bad print inside a settled week, a weekly high no daily reached, a weekly basis split or missing last session (close off by more than 5%, with `sessions`) and two daily rows for one session, and closes the extreme issue once the daily row is repaired. It leaves alone a week the daily history has not moved past, a mid-week listing, and a thin symbol's month keyed at its last trade.
- The same pass audits each SIP daily row that sticks out of its settled week or month as a one-session window through the real provider path: SPY 2026-02-02 stored at 69.005 is written as 689.425 in that pass (`refuted`, ingestion bounds unchanged), and its issue closes on the next pass. A series stored on a tenth of the provider's basis (DHY 2026-04-30 after its 1:10 reverse split) keeps its row: `unresolved`, `off-stored-basis`, nothing written, and the issue stays open. Not re-audited, because the extreme row itself is not SIP's or the period is the outlier: a Yahoo daily row with the same low inside an otherwise SIP week, and a weekly high beyond its dailies. The pass records the last finished symbol and resumes after it. A batch read that hits the statement timeout is read up to three times; any other error ends the pass. Fixtures: `services/data-quality/tests/lake-consistency.test.mts` and the `candle-audit-postgres` sweep subtest (needs migration 048). Production, after deploy: the `lake_consistency` event carries `reverified` and `resumedAfter`, `sip_daily_reverify` lines show repairs, and the count of open `period_extreme_mismatch` samples whose daily extreme row is `alpaca_sip` falls from its 2026-10-18 baseline of 1,094 sessions on about 700 symbols.
- A daily row Yahoo keyed at `regularMarketTime` for a session before its `currentTradingPeriod` (a thin name's last-print rollup such as AFJKR `09-24T20:00:00Z` with the 09-28 period) is keyed at 09:30 New York on its own New York date for an `America/New_York` listing opening at 09:30, and dropped for anything else (an FX Sunday-evening tick, futures): no `20:00:0xZ` key reaches the lake. `repair-daily --venue=stocks` deletes the stored twins and lets a twin carrying volume replace its day's flat zero-volume Yahoo placeholder (a legacy twin never replaces a Yahoo placeholder, and a SIP placeholder is never replaced). Yahoo's own settled row for that day restates it on the next refresh (CXCQ 09-24 on 2026-09-29). `--venue=forex` deletes every forex orphan and re-keys none: the 23 in the lake were quotes stamped between Friday's close and Monday's bar, and projecting them made Friday/Saturday 23:00Z keys (London Saturday/Sunday) Yahoo never publishes. Sunday 23:00Z is the real Monday bar. Fixtures: the realign cases in `services/market-data/tests/stocks-upstream.test.mts` and the production-row cases in `repair-daily-candles.test.mts`. After the repair, `/api/stocks?symbol=QQQ&interval=1d` holds one row per session (no `1788897600000`) and the sweep's `duplicate_daily_session` issue closes; a new twin after deploy means another shape.
- A New York listing gets no `1d` row keyed on a Saturday or Sunday: a future's Sunday-evening session (Monday's, reopened at 18:00 New York) is neither stored at Sunday 04:00Z nor rebuilt there from minutes, while a Sunday-trading exchange keeps its Sunday bars (2222.SR). Fixtures: the weekend cases in `services/market-data/tests/stocks-upstream.test.mts`, including DX-Y.NYB 2026-09-20 replayed from Yahoo's own payloads, and `repair-weekend-daily-candles.test.mts`. After `repair-weekend-daily --apply`, `/api/stocks?symbol=GC%3DF&interval=1d` has no `1790481600000` (2026-09-27T04:00Z) and a rerun reports `planned=0`; a Sunday row that reappears after deploy means another writer.
- A settled US stock week or month since 2020-07-27 is rebuilt from its SIP daily bars and stored as `alpaca_sip`, which replaces the stored Yahoo bar and refuses a later Yahoo row for that period (`rejected: 1`); a thin symbol's Yahoo week keyed at its last trade moves to the New York midnight key. After deploy, the sweep's `period_extreme_mismatch` and `period_close_mismatch` issues for SIP-era periods close as the audit's history mode re-walks each 1w/1M series. The ones that stay are July 2020 (AMC's month straddles the Yahoo/SIP basis step) and periods holding a session the SIP check disputes (the NYSE 2023-01-24 busted opens of T, VZ, LLY, MCD, WMT): those keep Yahoo's bar on purpose because their 1D row is the wrong one, but only while Yahoo is on SIP's price basis in that period. When one session's Yahoo and SIP closes, or the bar's close and the last SIP close, differ by more than 1% and a cent, the disputed period is rebuilt from SIP: DHY's week of 2026-04-27 (Yahoo 1.76 beside rebased 17.6 dailies, a refuted 04-30 low) and IMMP's week of 2026-09-14 (6.8 then 0.33 on Yahoo) move onto SIP's days on their next 1w fetch, and a refetch of a same-basis disputed week (LLY, WMT 2023-01-24) still returns Yahoo's bar (`settled-period-rebuild.test.mts`). So does a thin name's week with an untraded session whose Yahoo flat row the 1D keeps; a sub-dollar name's cent-rounding disputes (MSN 2025-07-15) do not block its rebuild. A slow SIP leg (it gets what is left of the caller's budget) or a failed one returns Yahoo's rows marked degraded and never loses the forming bar; the 1d request ends at 15:00 UTC on the period's last date, so periods are rebuilt from New York midnight on, not only after 06:45 UTC.
- A forming 1w/1M period accepts a provider's restated open and keeps the richer snapshot, so the stored bar's close tracks the quote instead of latching until the period rolls over. A partition that has seen less of the period cannot narrow the stored high, low or volume, except for a stock's bar past what the partition and the lake's days hold (the next item); an inflated stored volume cannot pin the close; a poorer snapshot that merges back to the stored bar is not a write (no revision bump); the auditor verifies a stored forming bar that already contains the provider's high, low and volume instead of reporting it unresolved; a live-quote-keyed row on its own is still refused; and a settled period can still be corrected downward. These are keyed to the current calendar week at run time — a fixed date leaves the forming branch untested for every week but one, which is how the rejection defect shipped.
- A closed week counts its last day once (`services/market-data/tests/repeated-quote-volume.test.mts`, Yahoo's answers of 2026-12-26). SPY is 154,793,600 and AAPL 108,991,400, Yahoo's own week volume, and the prices equal the plain merge. An open session, a week row without the last day, a missing or empty day (also Wednesday's, when equal volumes make the sums agree), a holiday before the last day, a failed `1d` request, thin stocks with another quote volume (RTON, BFCH) and the 0.000001 quotes (IPCIQ, GHGH, GSNC, NSPDF) stay as the plain merge. In the chart: outside the session, `1W`, the `Vol` legend row reads the week's volume. A week stored doubled before keeps it until it settles, so start from an empty store.
- A split inside the running week or month (`candle-audit-postgres.test.mts`, FLD and GLTR). A stored bar that reaches over 9% past both the answer and the lake's days is cut back to them, also when its open and close are still on the old price; the audit of a stock nobody opens repairs it and reads `healthy` with `changed: 1`. What the days bear out survives an answer that holds Monday alone, and a session neither holds comes back with the next answer that does. The days add no price of their own: days still on the old price change nothing, and one without a trade bears nothing out (SBDS, where Alpaca repeats the last exchange price). An answer that changes nothing is not written. The days in these tests hang on the current week, like the merge's. A monthly answer loses a last quote over a week old if the month has another row (`stocks-upstream.test.mts`, FOTB), unless the month is impossible with it: then it is rebuilt from the lake's days (`forming-period-rejected.test.mts`, NXTC). Production, after deploy: the December candle of FLD, VIVS, OPTT, GLTR and SITM fits its days on open, high, low and close once its chart is opened, and without a chart after the next tail audit. NXTC's still opens near 20.8 and not 7.06, and SBDS's reaches up to 1.975 and not 3.61. Compare all four prices: closing prices alone hid this fault.
- Days only Yahoo has, beside SIP's (`sip-basis.test.mts`, `sip-basis-fetch.test.mts`, `candle-audit.test.mts`, `candle-audit-postgres.test.mts`): the audit of a settled window follows a split on the ones the lake stores and adds none, and leaves stored SIP rows and invalid Yahoo rows alone. A split of 2:1 or more that Yahoo invents, or applies to some days only, moves none of them, whether or not a real one follows it on Yahoo's list. Production, 2026-12-25: GPUS's days from 2022-06-30 to 2022-12-30 match Yahoo's; FLD's waited for the next item.
- A stored SIP day, week or month beside a Yahoo row (`candle-audit.test.mts`, `candle-audit-postgres.test.mts`): where both open and close on one price basis the window is settled, nothing is written, the `candle_audit` line counts it in `keptSipBars` although the audit is healthy (`history-walk-scheduling.test.mts`), and the walk goes on to the older windows. FLD's stood at its first one over 2024-10-14 and repairs the 525 days before 2024-08-02 in its second. A bar on another price still holds the walk (LAB, OBAI, PCSA), and an intraday bar is compared exactly. A local rehearsal needs a stand-in for Alpaca that answers by the end of the range: up to today FLD starts on 2025-02-19, and a range that ends in September 2024 holds 2024-08-02 to 2024-09-26. One that served every stored SIP day hid the fault on 2026-12-24. Production, after deploy: FLD `1d` from 2022-06-30 to 2024-08-01 closes between 244 and 275 and not near 10, and the weeks before March 2016 of CRIS, KNDI, SGLY, NUWE and IPDN are 9 to 30 times higher. Each step waits in the history queue, which was up to four days late on 2026-12-25, so read `cursor` and `checked_at` of the job before you call it failed.
- A forming week keyed at its first session open (the daily rebuild when Yahoo's response has no anchor) yields to Yahoo's earlier anchor-keyed row. A zero-volume Yahoo restatement of a US stock's 1m/5m row keeps the stored volume while its prices update; SIP still replaces the whole row, and daily bars and other venues keep the provider's latest volume. The auditor accepts that stored Yahoo volume (healthy, no candle_gap issue) and still reports a stored SIP row of an intraday interval that disagrees.
- Concurrent claims select different work; expired/replaced tokens cannot complete a newer claim. Recent live requests can promote an active tail series without bypassing error backoff.
- Historical source changes and default/custom completion-marker gaps queue scanner repairs without resetting another worker's lease, generation or attempts. A valid no-line/no-zone result is complete.
- GitHub fixtures create one incident per group, skip unchanged updates, recover uncertain create responses, close after verified recovery, and preserve recovery notifications when an older delivery finishes late.

Real provider coverage, GitHub credential authorization and production capacity require production observations after deployment. Fixture success does not establish those claims.

The PostgreSQL operations test injects a later discovery-batch failure, confirms earlier jobs remain committed, retries to complete every seeded interval/mode pair, and verifies idempotency. Worker supervision tests keep discovery failure open across unrelated maintenance success and skipped leases, then resolve it only after discovery succeeds.

The candle PostgreSQL regression also uses a session with `extra_float_digits=0` to reproduce production wire-format rounding. An unchanged binary float must audit healthy, while genuine small price and volume revisions remain detectable. Audit-local settings must not leak after the transaction.

Discovery pacing tests hold the pause after a productive commit and prove another page cannot begin early. Conflict-only pages must skip the pause, and cancellation must stop before the next page while preserving the earlier commit.


## Dot-form class shares and units on 1w/1M

A lake key such as `BRK.B` or `AAC.U` (catalogue and Alpaca spelling) gets 1d from Alpaca, but
1w/1M only from Yahoo, which spells them `BRK-B` and `AAC-UN`. The upstream retries a
single-letter dot suffix once in Yahoo's spelling after a symbol-level `Not Found`.

- **Run:** `rtk proxy node --experimental-strip-types --test services/market-data/tests/stocks-upstream.test.mts`.
  It covers BRK.B weekly with the remembered spelling, AAC.U monthly, MOG.B forming-daily
  recovery under `MOG-B`, LI.V and F5SIE.DE served as given, and VOD.L's pre-listing
  `Bad Request` not being retried. It also covers an unknown dot key, which asks both
  spellings and stays empty.
- **Live provider:** call `fetchStockCandlesForPersistence` from `services/market-data`
  without Alpaca credentials. BRK.B 1w should return bars after asking `BRK.B` then `BRK-B`,
  and LI.V should ask only `LI.V`.
- **Browser:** sign in with `signInAsTestUser` and use no market mocks, with `MARKET_DATA_URL`
  pointing at a market-data service on the local dev database. Open `/?symbol=STOCK:BRK.B` and
  choose Timeframe → `1 week`. Require a 200 `/api/stocks` weekly response with bars and weekly
  candles on the canvas. `/api/stocks/snapshots` and `/api/asset-details` read the app's own
  Yahoo builder, not the lake; it applies the same retry (see the watchlists map, "Dot-form class
  shares and units").
- **Production, after deploy:**
  1. Run `docs/runbooks/2026-09-28-dot-key-weekly-audit-reset.sql` as a dry run, then with
     `-v apply=1` (a user-approved write). The dot keys' history cursors were mid-cycle past an
     already certified window.
  2. Re-run `docs/runbooks/scanner-weekly-coverage-gap.sql` (read-only) and the recorded weekly
     near-support scan (see [the scanner map](scanner.md#support-snapshot-recovery-under-write-pressure)).
  3. Expect the roughly 60 dot keys to leave the gap once their tail and history jobs run, with
     full weekly history, not only the last 4 weeks.
- **Expected to remain:** warrants and rights (Yahoo returns one invalid snapshot row and no
  history, and Alpaca has no 1w), delisted symbols, and queue backlog.

## Yahoo 1wk year-start grid

Yahoo keys every row of a 1wk response at Jan 1's weekday when its grid starts between Jan 1 and
the day before the year's first Monday (UTC). The grid starts at the later of `period1` and the
listing's first trade. The lake asks 1wk from the UTC Monday on or before the window start, never
before 1970-01-05 (#654). For a listing whose first trade is in such a week, it asks again from
the year's first Monday and takes the listing week from its daily bars.

- **Run:** `rtk proxy node --experimental-strip-types --test services/market-data/tests/stocks-upstream.test.mts`.
  - WMT from 2016-01-01 and IBM from 1 ms store Monday weeks; the `period1` table pins 1wk on the
    UTC Monday (#654).
  - ABBV makes three requests (1wk, 1wk from 2013-01-07, 1d) and gets its listing week at
    2012-12-31: 34.92/35.40/34.10/34.39, volume 51,879,300.
  - ABBV from 2013-01-07 makes one request. A forming listing week makes two (1wk, 1d).
  - `tests/server.test.mts` "1970 inception" pins `1d 0`, `1wk 345600`, `1mo 0`.
- **Live provider:** call Yahoo's chart API with `interval=1wk`:
  - DHY from `period1` 2016-01-01, then 2015-12-28: Friday rows, then Monday rows.
  - ABBV from 2012-12-31, then 2013-01-07: Tuesday rows, then Monday rows.
- **Production, after deploy:**
  1. Run `docs/runbooks/yahoo-1wk-year-start-census.sql` (read-only) for the baseline.
  2. Repair with `docs/runbooks/2026-10-19-yahoo-1wk-year-start-repair.sql`: a dry run, then
     `-v apply=1` (a user-approved write). The user chose it on 2026-10-19 over the direct
     refetch script, which must not run beside it.
     - Pass A points the 1w history jobs of 13,538 series (stocks, indices, bonds, commodities,
       forex) at a first window of 2015-12-27..2026-10-13. It deletes 32 rows keyed 1970-01-01
       at 05:00Z or 06:00Z. Its first windows take about 2 days, up to 4-5 at the slow rate.
     - Pass B (`-v deep=1`) then moves the 1970 class and pre-2016 year-start listings to the
       window holding their damage, once their pass-A window has run. Rerun it until it moves
       0 jobs.
  3. Re-run the census once the repair has run (with the runbook, once pass A's first windows
     and pass B's windows have run).
     - Query 2 should find no off-grid row, the stuck TSLA, UBS, VZ and WMT included.
     - Queries 3 and 4 should come back empty, and query 5 should stay empty.
     - On the chart, CVX 1W for 2016–2020 and TSLA's week of 2021-03-01
       (230.04/240.37/179.83/199.32) should be Monday bars.
- **Expected to remain:** thin names keyed at their last trade (todo.md, AIIOW). Off-grid rows a
  stuck (`unresolved`) job holds in a window it never reaches: pass A's window and pass B's
  window are each audited even when stuck, but nothing between them is.

## Reused tickers and chart history pages

A ticker that passes to another company keeps its lake key, and the providers serve the new
holder's history under it (SUPN since 2026-10-27: Indivior's, 2024-12-20 close 11.66 where the
lake held 35.x). A chart history page (`endTime`, 120 bars) must not replace its newest stored
bar with the provider's: that left one bar of the new holder per page among the previous
company's.

- **Run:** `rtk proxy node --experimental-strip-types --test services/market-data/tests/gapfill.test.mts`.
  - "a history page keeps its newest stored session when the provider serves another price
    basis": nothing is written.
  - "a history page still stores a session the lake lacks after its newest row": only the missing
    session is written.
  - "a stale series tail is still restated from its stored maximum": a series with nothing stored
    after the page keeps the old rule.
  - With `CANDLE_READ_PLANS_TEST_DATABASE_URL` (an empty `candle_read_plans_test` database),
    `tests/candle-read-plans-postgres.test.mts` plans `hasCandleAfter` on `market_candles_pk`.
- **Local lake and browser** (no production read; a production `endTime` read is a write):
  1. Start `postgres:15-alpine` with its data directory on `--tmpfs`, create the roles `anon`,
     `authenticated`, `service_role` and a `public.scanner_metrics` table, and apply the
     migrations `candle-audit-postgres.test.mts` lists.
  2. Seed `market_candles` with the stored series as `yahoo` rows. A lake without SIP credentials
     fetches Yahoo, and a Yahoo row never replaces a stored SIP row.
  3. From `services/market-data`: `DATABASE_URL=... PORT=18097 BACKTEST_WORKER_ENABLED=0 node
     --experimental-strip-types src/index.ts`, with no Alpaca variables.
  4. A throwaway spec with no market mocks, run as `MARKET_DATA_URL=http://127.0.0.1:18097 npx
     playwright test <spec>`: open `/?symbol=STOCK:SUPN`, turn the wheel over the price pane
     until `canvas[data-price-scale-min]` reports about 1,100 `loadedCandles`, and log each
     `/api/stocks` request that carries `endTime`.
  5. Compare the stored rows with the seed. Rows older than the eight-day live tail must be
     unchanged; rows before the seed's first bar are the head fill and are new.
  - Measured 2026-12-21 on SUPN's 1,000 production daily rows, 7 pages of 120: the code before
    the fix rewrote 6 rows, each a page's newest bar (2025-10-10 49.00 to 23.78); the fix rewrote
    none. Only this daily run tells the two apart: weekly, monthly and hourly pages were read on
    the refilled series, where the provider equals storage, and show full pages and no error.
- **Series reset:** `docs/runbooks/reused-ticker-series-reset.sql` on the same database.
  - It refuses `^GSPC`, a symbol with no daily rows, and a series whose newest daily bar is older
    than 10 days.
  - The dry run reports the counts and leaves the rows; `-v apply=1` copies them to
    `procharting_internal.reused_ticker_candles` and deletes the candles, fetch windows and
    ingestion state.
  - `node --experimental-strip-types src/backfill.ts --symbols=SUPN --intervals=1d,1w,1M` then
    stores the providers' series (3,013 daily rows from 2014-12-29; 2024-12-20 at
    11.31/11.78/11.285/11.66, 2026-10-26 closing 34.56, as TradingView shows them).
- **Production, after deploy:**
  1. Before any reset, with the lake on the merged build: read one `endTime` page of a series
     whose stored bars differ from the provider's, then check with read-only SQL that the page's
     newest row is unchanged and its `market_fetch_windows` receipt reads `bars = 0`. After a
     reset the provider equals storage and the read proves nothing.
  2. The owner runs the reset runbook for the symbol (a user-approved write), then checks a
     session before the change through `/api/stocks` without `endTime`.
- **Expected to remain:** a series nobody reset keeps the previous company's rows and a step at
  the change. In the thin years Yahoo lists untraded sessions as flat rows TradingView omits
  (SUPN: 2,155 rows against 1,463 through 2023-07-21).

## Stored-basis probe (splits and reused tickers)

A pass over every stock asks both providers for two stored sessions older than the eight days the
live tail rewrites. Where Alpaca and Yahoo disagree, the one whose prices show no false jump counts
(`services/market-data/src/upstream/sip-basis.ts`). A close more than 1% off restarts the symbol's
history walks (`stored_basis_mismatch`); a stored price that is one provider's, where neither is
proven, is kept and reported (`stored_basis_disputed`); a series still off after two walks stays open
as `stored_basis_unrepaired` and degrades the `quality-stored-basis` health check
(`services/data-quality/src/stored-basis.ts`).

- **Run:** `rtk proxy node --experimental-strip-types --test services/market-data/tests/sip-basis.test.mts services/market-data/tests/sip-basis-fetch.test.mts services/data-quality/tests/stored-basis.test.mts services/data-quality/tests/stored-basis-worker.test.mts services/data-quality/tests/candle-audit.test.mts services/market-data/tests/settled-period-rebuild.test.mts services/market-data/tests/db.test.mts`
  and `(cd services/observability && npm test)`.
  - The rule, on prices the providers served on 2026-12-22: FGL and ENVX (Alpaca wrong), ITUB
    (Alpaca lacks an adjustment), CAN (Yahoo behind), COSM (both wrong), CBSH (unclear), FRGT on the
    day of its split, before the open and with a day only Alpaca has, IDWM (Yahoo went on for years alone), AOMC (a gap
    of 814 days), SSBI (an 11:10 stock dividend), CETX (volumes rounded to 0), one bad close, one or two
    sessions where the rows end, zero-volume rows; SKYD, APTV and VIVS (a spin-off only Alpaca applied
    proves nothing, with Yahoo's history cut or its prices rounded either) beside SAFE (another company's
    prices) and DSX (one only Yahoo applied), where the smoother provider is right.
  - The fetch: a refused session served from Yahoo, no second request where the providers agree or for
    the newest session Yahoo lacks, that session once Yahoo has a later one, a restatement minutes after
    a kept verdict, a Yahoo that is unreadable or empty, the live tail with one session before the
    split, weeks built from Yahoo's days on Yahoo's or an unproven basis; `hasInventedYahooSplit` on
    BFLR, real splits, one Yahoo is late with, one whose day has not traded, and two in a row.
  - The shared upsert (`db.test.mts`): unproven prices move the stored days a split left behind, in an
    older window too, and not for a split only Alpaca applied; a new session waits for another one, and
    for the proof where Yahoo contradicts it; gaps; weeks. SKYD: Alpaca's spin-off lowers no stored day,
    week or month, whatever window asks, with a day missing or Yahoo's history cut; a later event of both
    providers does, and so does Alpaca's word on a warrant. BFLR: Yahoo's restated days, weeks and months
    stay out where only they would jump; a real split still moves them, beside a day Yahoo has dropped
    too (ACCH), and a running month follows the market.
  - The decision table: a wrong session restarts the walks, a passed one once more and then reads
    unrepaired, an unrepaired one is walked weekly, an open issue closes only when every recorded
    session matches, a dispute restarts nothing and hides nothing.
  - The worker with a fake database: every stock in turn, the position kept across a restart and a
    cut-short probe, charted stocks on every other turn, a failing one that must not hold the others,
    the spacing, unanswered probes counted as failed, the weekly and monthly walks once more when an
    issue closes (not for a dispute).
  - Weeks and months left behind (`services/data-quality/tests/period-basis.test.mts`,
    `candle-audit.test.mts`): CIGL (Yahoo's bar over a SIP one on the old price), PASG (rebuilt from
    the days where Yahoo serves nothing), HKIT and BSFC (SIP alone serves the days: the stored weeks
    decide), TOVX, VRME, INM and HENI (the lake's days are the wrong ones: kept), a Yahoo bar, the
    running week and a week with a day missing in the lake (kept). The days are read, and the providers
    asked, only for a bar that cannot be told right without them; no answer leaves the window unresolved.
  - SIP days a split left behind where SIP serves them no more (`candle-audit-postgres.test.mts`, LAB from
    `yahoo-lab-daily-2026-12-26.json`): 428 days and then 89 weeks move, in the three kinds of window a walk can
    have them in. FLD's single bar moves after a later split. Twenty cases that do not prove the split
    (Yahoo late, another company, a split invented or not traded yet, no answer, two answers of Yahoo that
    differ) change no row and leave the window `unresolved`, in all three. So do ten for weeks and months
    each, among them an invented split Yahoo lists, one it does not, a 2:3 and one not traded yet. `sessionsOf` gives a request its own rows. `withProviders` takes `isServedBySip`, because what SIP serves
    depends on the end of the range asked for.
  - Weeks and months short of a day SIP completed later (same files and `candle-audit-postgres.test.mts`):
    Seed LEG, AES, AVB and ATKR with weekly and monthly bars. The audit never inserts a missing period.
    **Must hold:** the week and month take the volume and range
    of their days, and a second audit changes nothing. **Must not change:** a bar whose days are not SIP's,
    not served alike today, disputed, or not every session of the calendar; one on another open or close,
    with more volume or a wider range; a Yahoo bar; a listing week beside days from before the listing.
    In the PostgreSQL fixture, change only SIP's answer through today for 2021-04-19. A different volume,
    a different price or a missing day must leave the week at 4,100 shares and the month at 20,100.
    When both answers agree again, the next audits should restore 5,000 and 21,000 shares respectively.
    To see it on a chart, seed a local lake with short days and the bars made of them, let stand-ins serve
    the whole days and one recent Yahoo row, run the `1d`, `1w` and `1M` history audits, and read the week
    of 2021-04-19 on `/?symbol=STOCK%3AAES`, `1w`.
  - The shared rule for a stock Yahoo has cut (`sip-basis-fetch.test.mts`: AIIO's case) and for weeks
    Yahoo contradicts SIP on (`db.test.mts`: FIEE, CBSH after a later split, VRME).
  - With `DATA_QUALITY_CANDLE_TEST_DATABASE_URL` (an empty `candle_audit_test` database),
    `candle-audit-postgres.test.mts` rewrites a damaged FGL from Yahoo's rows, leaves a correct one,
    holds unproven rows back in the shared upsert, moves a stock Yahoo does not hold after its split,
    and lets Alpaca's rows back once they agree; walks and probes a right SKYD and a right BFLR, which
    must change nothing and read as disputed, and moves ACCH beside a dropped day once Yahoo's own prices
    bear its split out; it also runs the pass's two selections, the restart and
    the state read on real tables. With `CANDLE_READ_PLANS_TEST_DATABASE_URL`,
    `services/market-data/tests/candle-read-plans-postgres.test.mts` plans the session pick
    (`selectCandleTimesAtSpanShares`) on `market_candles_pk`.
- **Local end to end** (Yahoo for real, no production write):
  1. Database as in "Reused tickers and chart history pages" above, step 1, one per run.
  2. Read a few stocks' `1d`, `1w` and `1M` rows from production with read-only SQL, source included.
     Seed them, and their `tail` and `history` rows in `data_quality_jobs`. Rows Alpaca serves on
     another basis than the lake stores (a stock not rewritten yet) are scaled by the split.
  3. The production Alpaca pair may not be used on a workstation. Preload a module
     (`node --import ./alpaca.mjs`) that replaces `fetch` for `api.alpaca.markets` (the calendar, from
     SPY's sessions) and `data.alpaca.markets` (`1Day` bars, from the production `alpaca_sip` rows by
     `start`, `end` and `limit`, newest first) and passes everything else on. Set any
     `ALPACA_API_KEY` and `ALPACA_SECRET_KEY`.
  4. From `services/data-quality`: `DATABASE_URL=... PORT=18103 DATA_QUALITY_INTERVALS=1d,1w,1M
     DATA_QUALITY_QUOTE_AUDIT_ENABLED=0 DATA_QUALITY_CONCURRENCY=4 DATA_QUALITY_POLL_MS=50
     DATA_QUALITY_RECHECK_MS=4000 DATA_QUALITY_HISTORY_RECHECK_MS=15000
     DATA_QUALITY_BASIS_PROBE_MS=1000 DATA_QUALITY_BASIS_PROBE_SPACING_MS=700 node
     --experimental-strip-types --import ./alpaca.mjs src/index.ts`. The scanner and discovery loops
     log `worker_failed` on this schema; the candle and probe loops run. 45 seconds are enough.
  5. Compare the stored closes with Yahoo's chart API and with the stand-in's rows, and read
     `/status` (`verification.storedBasis`) and the issues.
  6. The chart: `services/market-data` on the same database with the same preload, and a throwaway
     spec run as `MARKET_DATA_URL=... npx playwright test <spec>` that opens `/?symbol=STOCK:FGL` and
     reads `data-price-scale-max`.
  - Measured 2026-12-22. A correct lake: the build of #831 left 16 of FGL's 437 and 26 of ENVX's
    1,498 days on the right price, this one all of them. A copy of production's damaged rows: FGL 542
    of 542, ENVX 1,498, ITUB 1,610, SNDK 466, ITA 1,610, CAN 1,608 and EMBJ 1,609 right, COSM
    disputed, no probe failed. The chart's scale read 3,434 before and 343 after for FGL, 2,537 and
    312 for SNDK.
  - Weeks and months, measured 2026-12-22 with the real worker on production's rows of 19 stocks after 130
    seconds. The build of #832 leaves PASG and MSGS 311 weeks each off their days, RYET 87, AEMD 24 (and
    6 months), AIFC 15, HKIT 40 months, CIGL 2 weeks and 16 months; this one none. OGEN, SGLY and TOVX,
    whose days were wrong and weeks right, end with both right. FIEE and BSFC keep their right weeks
    beside contested days, INM and HENI theirs beside wrong ones. VRME's Yahoo weeks stay on the old
    price: SIP alone does not overrule them.
  - Every stock of a sample, audits only, first with Yahoo whole and then with Yahoo cut to 2026-07-17
    (637 stocks): no stock ends with fewer right days, weeks or months than on the build of #832. That one
    loses 3,139 right days after the cut, this one none.
  - SKYD and BFLR, measured 2026-12-23 on production's rows with both prices restored, Yahoo's live
    answers and Alpaca's stored ones: every walk, tail audit and chart page, some with Yahoo down or its
    history cut to 2026-11-16. The build of #833 writes the wrong prices again (298 and 1,110 days, with
    their weeks and months; the real worker within 40 seconds), this one moves none, and all 64 sampled
    contested days read as disputed.
  - The other side, the same day: a rule that holds prices back can keep wrong ones. So replay the real
    splits too (196 since June 2026, on production's rows put back to the day of the split): every bar
    has to end where the build of #833 leaves it, or better. The stand-in for Yahoo must serve its split
    records (`events.splits`) for the requested range.
  - The unrepaired path: seed SUPN's rows as `alpaca_sip` with no Alpaca keys (a Yahoo row never
    replaces one) and add `DATA_QUALITY_BASIS_REBASE_GRACE_MS=40000`. Measured 2026-12-21:
    `stored_basis_mismatch` with `factor: varying`, then `stored_basis_unrepaired` 94 s later with no
    second restart; `collectDiagnostics({ qualityOrigin: 'http://127.0.0.1:18095' })` reported
    `quality-stored-basis` degraded. After `docs/runbooks/reused-ticker-series-reset.sql` and
    `backfill --symbols=SUPN --intervals=1d` the series held 3,013 rows from 2014-12-29 and the
    issue closed on the next probe.
- **Production, after deploy** (read-only):
  1. `/status.verification.storedBasis`: `completed` rises by at most 10 a minute, `failed` stays near
     zero and `passSymbol` moves through the alphabet. `select cursor from
     public.data_quality_leases where name = 'stored-basis'` is the same position and goes on after
     the 08:00 reboot. The pass ends after about two days.
  2. `select kind, status, count(*) from public.data_quality_issues where kind like
     'stored_basis%' group by 1, 2`: mismatches open and resolve.
  3. A stock the 2026-12-21 scan flagged (SNDK, SOXX, QUAL, ITA) reads continuous through
     `/api/stocks?symbol=...&interval=1d&limit=1000` without `endTime`. That read is a chart claim, so
     the stock is probed within seconds.
- **Expected to remain:** `stored_basis_unrepaired` for tickers that changed hands, until the
  owner resets them; `stored_basis_disputed` where both providers are wrong or a move is unclear;
  a step on 2020-07-27 where Yahoo has not applied a split (EMBJ, CAN); stocks Yahoo and SIP both
  stopped serving are never flagged.

## Intraday bars on the price of their days

Alpaca adjusts intraday bars by the same split and spin-off records as the daily ones, wrong ones included.
The fetch sets the bars of a session aside whose daily price is refused or not proven, and every writer puts
them on the price of the lake's daily bar (`services/market-data/src/intraday-level.ts`). The auditor finds
stored bars that are off their days and audits those stretches again
(`services/data-quality/src/intraday-level.ts`): after an audit has moved the days, for charted stocks, and in
a pass that takes one stock every 5 minutes.

- **Run:** `rtk proxy node --experimental-strip-types --test services/market-data/tests/intraday-level.test.mts services/market-data/tests/backfill.test.mts services/data-quality/tests/intraday-level.test.mts`.
  - The fetch and the level, on prices the providers served on 2026-12-22 and 23: FGL, ENVX and ITUB (SIP
    refused) in six intervals, SKYD (not proven; its days right, and as SIP's), CAN and an ordinary 1:20 (a
    real split asks the lake nothing), the evening before a split and its morning, a stock Yahoo does not hold
    in both orders of a split and with a smaller step, a missing day, a day without a trade, Yahoo refusing and
    Yahoo hanging (SIP's bars must survive both), SIP's days unreadable, one pair of daily requests in ten
    minutes, a live read, extended hours.
  - The windows of the pass, its issue, and the worker with a fake database: repaired, still off, a window
    that changes nothing, a stock that fails.
  - With `DATA_QUALITY_CANDLE_TEST_DATABASE_URL`, `candle-audit-postgres.test.mts` stores SKYD's four series
    as Alpaca serves them, repairs them, and walks, charts and audits them again with Yahoo down; moves a
    1:50 split with the bars first and with the days first; quarantines the bars it leaves behind, after a 2:1
    split on a wide day too; and checks what counts as off (extended `8h` and `12h` bars, which start at 04:00)
    and what does not (a day without a trade, a far closing auction, Yahoo's and `legacy` bars).
  - `services/market-data/tests/daily-history-stub.mts` answers the daily requests of a test about
    something else with no days.
- **Local end to end** (as in "Stored-basis probe" above, with bars):
  1. Seed the stocks' `1d`, `1w`, `1M` and intraday rows from production, source included, and their
     `data_quality_jobs`. For SKYD run `docs/runbooks/2026-12-23-skyd-bflr-price-restore.sql` with `-v apply=1`
     on the copy (it needs BFLR's rows too). On rows from before the restore the days and the bars are both
     24% low, and a test passes without testing anything.
  2. The stand-in also serves `1Min`, `5Min`, `15Min` and `30Min` bars, by `start`, `end`, `limit` and `sort`.
     `1h` to `12h` are built from `30Min`: where no `30m` rows are stored, serve the hourly rows as `30Min` bars
     at the same time, and the `4h` ones half an hour after their key (the first at the open). Serve bars from
     before a split on the price after it, as Alpaca does.
  3. Of FGL, ENVX and ITUB production has `1h` bars only, and those are on the right price. Derive Alpaca's from
     the days: its bars carry the factor of its daily bar (checked on 2026-12-23 for all three).
  4. The worker as above with all intervals, `DATA_QUALITY_INTRADAY_LEVEL_MS=1000` (a turn, one stock of the
     pass) and `DATA_QUALITY_INTRADAY_LEVEL_SPACING_MS=50`. It logs `intraday_level` per stock.
  5. The chart: `services/market-data` on the same database with the same preload, and a throwaway spec that signs
     in, opens `/?symbol=STOCK:FGL`, switches to `1h`, zooms out past the event and reads the `/api/stocks`
     responses and `data-price-scale-max`.
  - Measured 2026-12-23. The worker brought all 21 series of AAOG, AAOX, ABTS and SKYD onto their days in 50
    seconds, and WDC's `4h` bars after each part of its days; the build of #834 left SKYD at 7.07 beside a day of 9.27 after
    109 audits. FGL's hourly chart read up to 56 before and 5.6 after, and the last bars of the days around each
    event equal the day's close to the closing auction for all four stocks.
- **Replays.** A rule that holds prices back can keep wrong ones, so replay real splits as well: put the lake
  back to the day of each split Yahoo lists for the stocks with intraday bars, on time and with a late Yahoo,
  and compare with the build before. Include stocks Yahoo holds no history of: they caught two wrong versions
  of the rule (one took a spin-off SIP invents on a warrant, one held real splits back until the days moved).
- **Check the result apart from the check.** Export the stock's rows and compare every bar with its day's low
  to high. On 2026-12-23 the worker called AAOG's `5m` and `1h` bars done while two sessions still had bars 50
  times too low: the rule then compared whole sessions by their two ends, and the replays above had only
  ever moved whole ones.
- **Production, after deploy** (read-only):
  1. `select cursor, locked_until from public.data_quality_leases where name = 'intraday-level'`: the cursor moves
     through the alphabet, one stock every 5 minutes, and goes on after the 08:00 reboot.
  2. The worker log's `intraday_level` lines: `found` per series, `repairedWindows`, `unrepaired` and `remaining`
     empty. An `intraday_level_failed` before them is a try that threw; the third one leaves the window as it
     was. To have a stock compared at once, open its chart.
     Do not run the comparison over many stocks by hand in market hours: it reads from a slow disk.
  3. SKYD: the last `1h` bar of 2026-10-13 closes at 9.27 beside the day. FGL, ENVX and ITUB: the hours run through
     2026-11-30, 2026-11-13 and 2021-10-04 without a step. TradingView, by hand, shows the same but for SKYD, 2.1%
     lower before 2026-10-14 in days and hours. The site shows `1h` only to a signed-in user; `/api/stocks` returns
     the same bars to anyone.
  4. `select symbol, details from public.data_quality_issues where kind = 'intraday_level_mismatch' and status =
     'open'`: none for more than two days without an open `stored_basis_*` issue of the same stock.
- **Expected to remain:** Yahoo bars beside Alpaca's repeated prices after a stock has left its exchange
  (AATC, TAIT); LMT's and VSH's `legacy` bars until their history walks have passed them (next section).

## Intraday history walks

A history walk moves on only when the fetch covers its whole window. An intraday window lies wholly inside
what Yahoo keeps of its bars or wholly before it, and is at most 200 days long where Alpaca serves the series
(`planCandleAuditWindow` in `services/data-quality/src/candle-audit.ts`).

- **Run:** `rtk proxy node --experimental-strip-types --test services/data-quality/tests/candle-audit.test.mts services/data-quality/tests/intraday-level.test.mts services/market-data/tests/stocks-upstream.test.mts`.
  - Whole walks through the real fetch with both providers stubbed: `30m` to `12h`, regular and extended hours,
    down to 2020-07-27; a stock Alpaca has no bars for, whose stored bars must all be whole ones; series only
    Yahoo serves (BRK-B, ^GSPC). Every receipt lies inside what its provider was asked for.
  - Time has to pass in such a test: four days between two steps, and none; 0.6 s between the audit's clock and
    the fetch's; sessions on every weekday where Yahoo's history ends, and an hour of day at which it ends inside
    one. With one session a month and a standing clock the tests passed on a build that stored a `12h` bar of
    one hour.
  - Every clock in a test has to be the same one, because the windows depend on it. Two tests of the level pass
    planned with a fixed time against a worker on the real clock, and failed on 2026-12-24 only. After a change
    to the planner run both suites at other dates too: `NODE_OPTIONS="--import <file>"` with a file that
    shifts `Date.now()` and `new Date()`.
  - With `DATA_QUALITY_CANDLE_TEST_DATABASE_URL`, `candle-audit-postgres.test.mts` walks LMT's `legacy` bars in
    `30m`, `8h` and `12h`: SIP's replace them, one after the close stays.
- **Local end to end** (as in "Stored-basis probe" above). The stand-in has to be able to fail the way Alpaca
  does, or the walks pass on any build:
  1. Serve `30Min` bars in pages of 366 with `next_page_token`, 320 ms apart: a year of AAPL took 22 pages and
     7 seconds. Fill each day up to the 32 half hours from 04:00 to 20:00. Without the pages no `8h` or `12h`
     walk runs into its 12 seconds.
  2. Seed history jobs only, one of each kind: a busy stock (ABTS, WDC), a young one (AAOG), an extended-hours
     series, one the stand-in has no bars for (TCEHY), BRK-B and ^GSPC. Yahoo is real.
  3. Run the build before and this one side by side, each on its own database, with
     `DATA_QUALITY_CONCURRENCY=12`, `DATA_QUALITY_POLL_MS=50`, `DATA_QUALITY_HISTORY_RECHECK_MS=604800000` and
     `DATA_QUALITY_INTRADAY_LEVEL_MS=604800000`. The build before has to stay on its first windows.
  4. Compare the stored bars with the stand-in's, and every `market_fetch_windows` row with a log of the
     requests that went out. WDC's bars before 2025-02-24 are 1.1096 times Alpaca's: they follow Yahoo's days.
  5. The chart: `services/market-data` on both databases with the same preload, and a throwaway spec that signs
     in, opens `/?symbol=STOCK:LMT` on `12h`, zooms out and compares the `/api/stocks` bars with the days. A
     chart holds 1,500 bars, so `8h` does not reach the old ones.
  - Measured 2026-12-23. #836: 19 of 23 walks still on their first window after 4 minutes, ABTS's and WDC's `8h`
    and `12h` timed out each time after about 34 pages. This build: these and six of LMT and VSH at their start
    within 4 minutes, the longest audit 5 seconds, every bar as served, 380 receipts each inside a request (Alpaca's
    newest ends 15 minutes after what it was asked for: Yahoo answers for those). Started on the database #836
    left behind, it finishes the stuck walks too. LMT's and VSH's `30m`, `8h` and `12h` bars of 2020 went from
    15.7% and 10.6% below their days to none. LMT's `12h` chart: 392 of 392 bars from before 2022-07-27 more than
    2% off their day before, 1 after.
- **Production, after deploy** (read-only, after the close):
  1. The query in `docs/runbooks/data-quality.md`, "Intraday walks": `incompleteCoverage`, `no-provider-candles` and
     `timeout` fall from 629 of 631 to none within one round of the queue, about four and a half days.
  2. `select max(jsonb_extract_path_text(result, 'details', 'end')::numeric - jsonb_extract_path_text(result,
     'details', 'start')::numeric) / 86400000 from public.data_quality_jobs where venue = 'stocks' and mode =
     'history' and interval in ('30m', '4h', '8h', '12h') and result->'details'->>'providers' like '%alpaca%' and
     checked_at > '<deploy>'`: 200 at most. Without Alpaca it is up to 730, where Yahoo alone is asked (BRK-B, 005935.KS).
  3. LMT's `12h` bars from before 2022-07-27 match their days once the walk is through: 12 rounds, or within the
     hour after the owner has put it first (same place in the runbook).
- **Expected to remain:** the `legacy` bars at times Alpaca has none for: `30m` bars from outside trading hours
  (SMCI 605, VSH 23, LMT 14) and the second set of `1h` bars on the full hour (AAPL, FN, GWRE, LMT, PLTR, VSH).

## Early closes

Yahoo ends every intraday chart of a US stock's short day with a row keyed at the close, 13:00 New York.
`omitYahooEarlyCloseRows` (`services/market-data/src/upstream/stocks.ts`) drops it from the regular series.
Short days: the day after Thanksgiving, and July 3 and December 24 when they fall Monday to Thursday.

- **Run:** `rtk proxy node --experimental-strip-types --test services/market-data/tests/early-close.test.mts services/market-data/tests/extended-hours.test.mts services/market-data/tests/stocks-upstream.test.mts`.
  `tests/fixtures/yahoo-early-close-2026-11-27.json` holds Yahoo's answers of 2026-12-23 with their metadata:
  the four shapes of the row (flat or with a range, with or without volume), a 60m chart with the short day
  between two full ones, a summer day (17:00Z), GC=F and `^GSPC` `5m`, which keep theirs, and since 2026-12-24 the `60m` charts of
  `^GSPC`, `^DJI` and DX-Y.NYB, `^GSPC`'s also on the evening of a short day and the next morning. Also covered: all eight
  intervals two minutes and an hour after the close beside SIP, `4h` to `12h` from Yahoo alone, a fund
  without a trade that day (AADR, 2025-12-24: no bar at all), a full day,
  weeks and months read that evening, and extended hours, which keep the 13:00 bar. A test chart without
  `instrumentType` or `tradingPeriods` tests nothing: the rule leaves it alone.
- **Local end to end.** Two lakes on two databases, the build before and this one, both with a preload that
  answers Yahoo from saved charts and Alpaca from their regular rows, and refuses any other host. A
  throwaway signed-in spec (`MARKET_DATA_URL` on the lake, `/api/stocks` real, the other routes mocked) opens
  `/?symbol=STOCK:AAPL` on `30m` and `1h`, pans to 2026-11-27 and reads the rows of that day. Start the app
  anew for each lake: its snapshot cache answers for the other one otherwise. With the preload's clock at
  13:05 and 13:40 that day, `refreshTail=true` reads show the minutes before and after SIP settles it.
  - Measured 2026-12-23: `30m` ends with 13:00 at 358.75 and volume 0 before, and with 12:30 at 358.70 after;
    `1h` the same.
- **Indices.** `^GSPC` and `^DJI` end 2026-11-27 with a 13:00 bar on `1m` to `30m` and with a 12:30 bar on `1h`, as
  TradingView does (`SP:SPX`, `DJ:DJI`; its bars after those are not Yahoo's, and on `1m` two of them move, so the last `1m`
  close differs from the day's by up to 2.73 points). `^SOX` and `^MID` have the same rows and
  the same rule. DX-Y.NYB keeps its 13:00 bar on `1h`. Compare the build before and this one
  on two local lakes over two years of `1h`: only the short days' last bar differs (2026-12-24: four per index).
  - Read the day twice on the same lake, first with Yahoo's evening form (rows at 12:30 and 13:00) and then with the
    later one (12:30 null). Each time the `1h` series must end with one bar at 12:30, and `4h` to `12h` must stay equal.
  - Measured 2026-12-25 for `^DJI`, 2026-12-24: before, 12:30 closing at 50536.18 and 13:00 at 50539.15, and the 13:00
    bar stays after the second read; after, one bar closing at 50539.15. The chart's legend shows the same.
- **Script** `docs/runbooks/2026-12-24-early-close-index-hour-rekey.sql`: on a local Postgres with the migrations, check
  the dry run, the apply, a second run and the undo with a `1h` bar at 13:00 alone and beside a 12:30 bar, where
  the 13:00 one, the 12:30 one or neither holds the whole half hour, and with rows it must leave (`30m`, `4h`, a
  12:30 bar alone, a bar at 12:00, a full day, DX-Y.NYB, GC=F, AAPL). Compare the new bars with Yahoo's 60m chart of
  the day. In `EXPLAIN` on production every bar must be a lookup of its own.
  - After the apply, compare all `1h` bars of the short days with a read from before it, and what `/api/stocks` serves
    with the table. Measured on production 2026-12-25: of 59 bars 13 at 13:00 went, 11 at 12:30 are new or changed,
    45 are untouched. All 16 copies are exact, and the app serves the same prices.
  - Compare prices, not volumes: an index's volume depends on the window Yahoo was asked for.
- **Script** `docs/runbooks/2026-12-23-early-close-bars-quarantine.sql`: run it with `psql` against a local
  Postgres with the migrations, production's rows and rows it must leave (a full day, 005935.KS on the
  Friday after a short Thursday, extended hours, `^GSPC`, GC=F, the September `4h` bars at 16:00). Check the
  dry run, the apply, a second run, the undo, and that a SIP bar after 13:00 stops it.
  - Its rule for `4h` to `12h` must leave a bar with a volume (HPQ `12h`), with a shorter bar in it (ACLZ `12h`
    has a `1m` one at 09:46), and of a stock SIP does not serve (AAPJ). It must take AAPG's `4h` bar of
    2025-11-28 11:00, though a `15m` bar starts at 11:00: that one belongs to the hour from 10:30. Yahoo's 60m
    chart of the day is the check: nothing but the 13:00 row may lie in the bar.
  - A local copy is too small to show a bad plan: `EXPLAIN` a changed read on production before anyone runs
    it. The first version joined the candles with a list of days, which there means a full scan of about
    100 million rows.
- **Production, after a short day** (read-only, outside market hours): for each of the eight intervals
  `select count(*) from public.market_candles where venue = 'stocks' and interval = '30m' and time =
  1798135200000` (2026-12-24 13:00 New York) reads 0. The script's dry run also counts the `4h` to `12h`
  bars. Look on the evening after the short day, not on the same one: of the 456 bars of 2026-11-27 the first was
  stored 3.4 hours after the close, 60% within 26 hours, 92% within 48. For the indices of the rule count `1h`
  with `venue = 'indices'` and `symbol in ('^GSPC', '^DJI', ...)`: 0. Not for the whole venue: `^VIX`'s old bars have
  one at 13:00 (next section).
  - Measured 2026-12-25, 18:00Z, for 2026-12-24: 0 in every interval, while 59 to 120 stocks per interval from `1m`
    to `1h` had the last regular bar. The dry run found nothing.

## Overlapping index hours

Yahoo's 60m rows of `^VIX`, the Treasury yields and ten more indices also hold the last 20 to 50 minutes before their key.
The lake makes their `1h` to `12h` bars of 5m rows (`OVERLAPPING_HOUR_OPEN_CLOCKS`, `services/market-data/src/upstream/stocks.ts`).

- **Run:** `rtk proxy node --experimental-strip-types --test services/market-data/tests/overlapping-hours.test.mts services/data-quality/tests/candle-audit.test.mts`
  and `rtk proxy bash scripts/tests/runbook-apply-gate.test.sh`. `tests/fixtures/yahoo-overlapping-hours-2026-12-24.json`
  holds Yahoo's charts of a full and a short day: 5m rows, and the 15m, 30m and 60m rows as witnesses. Also covered: a
  summer morning, a window whose last row is the quote of a later day, the start of the 60 days inside an hour, a
  window from before them (empty, and Yahoo is not asked), and the history walk, which must be one window.
- **Times.** `^VIX` on `1h`: 03:15 to 09:15, then 09:30 to 15:30 New York, on a short day to 12:30. `^TNX`: 08:20 to 14:20.
  Each bar opens within a print of where the one before closed. In the old bars it does not: 2026-12-23 11:00 opens at
  16.99 after a close of 16.84.
- **A new symbol for the list:** fetch its 60m and 5m charts of 20 days. Each 60m row must equal the twelve 5m rows from
  its key on. Rows that equal them only together with the 20, 30 or 50 minutes before are the defect.
- **Local end to end.** Two lakes on two databases, the build before and this one, both seeded with what the build before
  makes of Yahoo's two years. Take ports of your own: another session's requests went to a lake on 18097 on 2026-12-26.
  1. Read `^VIX` `1h` on the new one: old and new bars stand side by side at the end. That is the state between deploy
     and script.
  2. Give `data_quality_jobs` a history and a tail job per series, as the release before leaves them (`retentionStart` 730
     days back, due in days). Start the audit worker with `DATA_QUALITY_QUOTE_AUDIT_ENABLED=0`, so that it asks no
     production address, and let another client poll `^VIX` `1h` all the time.
  3. Run `docs/runbooks/2026-12-26-overlapping-index-hours.sql` in its two runs, the second when no walk waits. Compare
     the table with an export from before: nothing older than the first changed bar differs, `^GSPC` neither, every bar
     since equals its 5m rows, no gap is longer than a long weekend, and the undo gives back every moved bar. A third run
     finds nothing.
  4. Run the audits of the 20 series, tail and history: all `healthy`, nothing written. With the build before, they put
     old bars back: both services have to run the release first.
  5. Do the runbook's step 4 through the app. Then `/api/stocks` must serve no old bar with `limit=1000` and without
     `confirm`. After a read that said `deferred` it served all 577 as confirmed.
  - Measured 2026-12-26: 20 walks in 18 s, 614 bars moved, 2,830 new ones checked, none wrong, 40 of 40 audits healthy.
    With production's own bars and jobs of the 20 series: 27 s, 610 bars, none of 2,862 wrong.
  - Rehearse on an export of production, not only on bars you made yourself. Production had `^VIX` bars at half past that
    no seeded lake had. The script would have moved 173 bars before the new ones were stored, and seven on the day before
    the walk's window, where no new ones come. Ask for every bar that left whether a right one took its place.
  - An hour without 5m rows: blank 09:30 to 10:25 in the fixture's `^VIX 5m`, store old bars at 09:30 and 10:00 and run the
    walk. It is `repaired` and complete with 24 bars, 25 are stored at the new times, and the script lists `^VIX` as held.
  - Explain a runbook script in its own form, with its settings and with its temporary tables as they are
    (`explain create temporary table ... as`). The count of held series had the right plan in a rewritten query. In the
    script it read every `1h` row on production: `enable_seqscan = off` put such a penalty on the small tables that the
    planner no longer saw the difference.
  - The first version of the script took the 60 days out and left it to the next read to fill them. With a client polling,
    a read that was under way put the newest bars back after the commit, the next one started there, and 58 days were
    missing while it said `fresh`. A repair that takes bars out must not count on a read to bring them back.
- **Chart.** Signed in, `/?symbol=INDEX:%5EVIX` and `/?symbol=BOND:%5ETNX` on `1h`, `INDEX:%5EVIX` also on `4h`: hover the
  last bars and compare the legend with TradingView (`TVC:VIX`, `TVC:TNX`) by hand. 2026-12-23 10:30: 16.99, 16.99, 16.41,
  16.41 here and a cent lower in the first two there. Before, the bar of 11:00 had a low of 16.30.
- **Production, after the script** (read-only): its dry run finds nothing, and `/api/stocks?symbol=%5EVIX&interval=1h&limit=300`
  has no bar on the full hour. On the first trading day after the deploy look at the running hour of `^VIX` and `^TNX`: that
  has not been seen, because the fix was made on a weekend.

## Index bars at old times

Yahoo starts the `30m` rows of `^VIX`'s night session at 03:00, though the first price is from 03:15, and the `15m` and `30m`
rows of a yield's short day at 10:30, though all other days count from 08:20. The lake makes these bars of 5m rows, at
TradingView's times (`findBarOpenClocks`, `services/market-data/src/upstream/stocks.ts`).

- **Run:** `rtk proxy node --experimental-strip-types --test services/market-data/tests/overlapping-hours.test.mts services/market-data/tests/verify-index-bars.test.mts`
  and `rtk proxy bash scripts/tests/runbook-apply-gate.test.sh`. The fixture is that of the hours, with Yahoo's 30m rows of
  `^VIX` and 15m rows of `^TNX` as witnesses.
- **Times.** `^VIX` on `30m`: 03:15 to 09:15, then 09:30 to 16:00 New York, on a short day to 13:00. The bar of 09:15 is a
  quarter of an hour. `^TNX`: 08:20 to 14:50, on a short day 10:20 to 13:50. The chart shows UTC: 03:15 is 08:15 in winter.
- **Another symbol:** compare the first key of each session in its 30m chart with its first 5m row. Where the row comes later on
  every day, compare the times with TradingView. Seen on 2026-12-26: `CC=F` and `^ATX` differ, `DX-Y.NYB` does not.
- **Local end to end.** As for the hours above, with these differences.
  - Rehearse on an export of production's nine series (`30m` of `^VIX`, `15m` and `30m` of the yields) and their jobs. Set the jobs
    due in days, or the worker walks them before the script does.
  - `docs/runbooks/2026-12-26-index-bars-at-old-times.sql` moves only what `scripts/verify-index-bars-at-old-times.mjs` has
    listed. The check takes saved data as well: `--bars=<csv>` (venue, symbol, interval, time, open, high, low, close, volume)
    and `--charts=<json>` (Yahoo's 5m answers by symbol). Run the commands of the runbook as they stand there, with an `ssh`
    of your own first in `PATH` that leads to the local lake.
  - Wait for all walks to end (`priority_until` empty) before comparing the `15m` series: they have two windows, and only the
    first holds the short days.
  - **A hole in Yahoo's rows.** Blank 04:00 to 04:25 of 2026-12-23 in the `^VIX 5m` chart and store what the lake makes of the
    rest. Both new bars beside 04:00 are there and agree with the chart, and the low of 17.15 is in neither. The check must
    refuse 04:00 and the script leave it. The first version of both let it go (found in a review, 2026-12-26).
  - Run the script beside a writer that is busy on the same venue and interval. A `repeatable read` transaction fails there
    with `could not serialize access`: every write to them updates one row of `market_candle_revisions`.
  - Explain it on a table of some million rows, with the real list in front. Then every scan of `market_candles`,
    `data_quality_jobs` and the quarantine table has to use the primary key.
  - Run only the audits on one copy, without the script, and read `^VIX` `30m`: bars of 16:15 appear on 2026-09-18 and
    2026-09-23. They are closing quotes that were hidden until the series had real bars at a quarter past. Look for such rows
    (flat, no volume) before new bars start at a minute that had none.
  - Two series of one symbol that are written at the same moment end one audit as `unresolved` with `concurrent-change`. The
    worker tries again within seconds.
  - Measured 2026-12-26 on production's 9,683 bars: no walk waiting after 7 s, all at their end after 40 s, 721 bars moved, 7,693
    new ones checked against their 5m rows, none wrong. The undo gave back all 721. The SQL for going back took out the 730
    new bars and left both quotes of 16:15 and 9,382 hourly and longer bars. 22 of 22 audits after it healthy. The release
    before puts the old bars back, and under it the script moves only the two quotes.
  - Through the app with Redis: right after the script it served 328 old bars among the last 1,000 of `^VIX` from its copy, as
    confirmed. After the runbook's loop none, 24 s with another client polling.
- **A running session** can be replayed on a weekend: cut the fixture's 5m rows off at a time of 2026-12-23, append a flat
  quote keyed at that time, set it as `regularMarketTime` and mock `Date.now`. 316 reads five minutes apart had the
  running bar at the right time with the prices so far.
- **Chart.** Signed in, `/?symbol=INDEX:%5EVIX` on `30m`: hover the bars of 2026-12-24. The first is 03:15 (15.68, 15.69, 15.59,
  15.60), and the next after 09:15 is 09:30. `/?symbol=BOND:%5ETNX` on `15m` and `30m`: that day starts at 10:20.
- **Production, after the script** (read-only): its dry run lists about 900 bars of `^VIX` without new ones beside them and
  seven of the yields at 14:00, and `/api/stocks?symbol=%5EVIX&interval=30m&limit=300` has no bar at 03:00.

## Days from before a listing

- **Rule:** `services/market-data/tests/pre-listing.test.mts`. DV's 185 days are left out where Yahoo dates the
  listing or the lake does; they stay for an older listing, a reused ticker, a session Yahoo lists, a flat day
  with volume, an untraded run after a trade, and providers that name different days. Without Yahoo's
  answer they wait and the result is degraded.
- **Alpaca's two answers differ:** the stub's `changeSip` changes the window or the whole history alone. One day
  missing, an empty reply, the untraded days missing: none is stored, the result is degraded, and the next request reads
  the history again. A trade in the window alone is stored.
- **Writers:** the subtest "days from before a listing do not enter the lake, through no writer" in
  `candle-audit-postgres.test.mts`: audit, chart request and backfill on Postgres.
- **Scripts:** `bash scripts/tests/runbook-apply-gate.test.sh`: dry run, `apply=1` alone commits, undo, other states refused.
- **Chart:** a local lake seeded with `tests/fixtures/dv-pre-listing-2026-12-26.json` and started with a `node --import`
  preload that keeps `withListing` of `tests/pre-listing-stub.mts` open. `/?symbol=STOCK:DV` on `1D`, zoomed out, has to
  begin at O 35.00 H 38.28 L 33.04 C 36.00. The build before shows a flat line at 36.90 left of it.

## `4h` bars at the close of a full summer day

Before `omitYahooIntradayLiveQuote` was fixed on 2026-09-25, Yahoo's quote at the close was stored as a `4h` bar
at 16:00 New York (20:00Z): flat, volume 0. `repair-terminal-quotes` removes the stored ones.

- **Run:** `rtk proxy node --experimental-strip-types --test services/market-data/tests/repair-terminal-quotes.test.mts`
  with `TERMINAL_QUOTE_REPAIR_TEST_DATABASE_URL` on a local `postgres:17-alpine`; without it the database test is
  skipped. These must stay: the 12:00 bar of the day, a bar with a range or a volume, an `alpaca_sip` bar, the
  15:00 bar of a winter day, every `4h` bar of a short day, and `8h` and `12h`.
- **CLI end to end:** build, seed a local database, and start the compiled file with a `node --import` preload that
  answers `https://api.alpaca.markets/v2/calendar` and refuses other hosts. Dry run, apply, dry run again: the
  row count changes only on apply, and the last run plans 0.
  After a change to the owner's steps, paste them into an interactive `bash` against that database: with index scans
  switched off, with the calendar answering 503 and with an empty list each step must stop, and a repeat must leave
  the audit files as they were.
### Production, after deploy

The owner runs these steps on the VM in one `bash`, outside US market hours and while no deploy is in flight. A step
that cannot go on says so and does nothing more: an empty list, a plan that is not bounded, a failed command, a
statement over five minutes. Then start again at step 1. Audit files carry the start time and are only appended to,
so repeating the steps leaves earlier files as they are.

**1. List the stocks and check the plan** (173 bars on 2026-12-23). `--explain` plans the statement the repair sends, with
the same values, and fails unless an index narrows it by interval. For 114 stocks and all six intervals PostgreSQL 15
read the whole candle table (2026-12-25, 3.4 million local rows). The list needs the exchange: one futures symbol
(`ZC=F`) in it and the tool refuses all.

```sh
set -o pipefail
started=$(date -u +%Y%m%dT%H%M%SZ)
lake=$(docker ps -q --filter label=com.docker.compose.service=market-data \
  --filter label=com.docker.compose.oneoff=False --filter status=running)
symbols=$(docker exec -e PGOPTIONS='-c statement_timeout=60s' supabase-db psql -U postgres -d postgres -Atc "
  select string_agg(distinct symbol, ',')
    from public.market_candles join public.symbol_directory using (symbol)
   where venue = 'stocks' and interval = '4h'
     and time in (1786132800000, 1787342400000, 1788552000000, 1789156800000, 1789761600000,
         1790020800000, 1790107200000, 1790193600000, 1790280000000)
     and volume = 0 and open = high and open = low and open = close
     and source_provider in ('yahoo', 'legacy')
     and upper(btrim(exchange)) in ('NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'NYSEARCA', 'BATS', 'CBOE')")
repair() {
  docker exec -e PGOPTIONS='-c statement_timeout=300s' "${lake:?no running market-data container}" \
    node dist/services/market-data/src/repair-terminal-quotes.js \
    --intervals=4h --symbols="${symbols:?empty list, stop here}" "$@"
}
repair --explain
```

**2. Dry run.** It should say `planned` 173, or fewer where the exchange is not a confirmed US one.

```sh
preview=terminal-4h-$started-preview.jsonl
repair --explain && repair --audit-file="/tmp/$preview" | tee -a ~/"$preview" | tail -n 1 || echo STOP
```

**3. Apply.** `applied` must equal `planned`, with 0 conflicts. Keep the file in the home folder: it holds the original
rows, and the container's `/tmp` goes with the next deploy.

```sh
applied=terminal-4h-$started-applied.jsonl
repair --explain && repair --apply --audit-file="/tmp/$applied" | tee -a ~/"$applied" | tail -n 1 || echo STOP
```

**4. Refresh the app's snapshots,** which still hold the bars. Only a reply with the tail state `fresh` replaces one
([stock route](../../../../docs/architecture/chart-data-loading.md#stock-current-tail-route-apistocks)), so this asks
up to eight times for each series in the applied files, and prints the ones that never got it and a count. Run it
again until all are refreshed.

```sh
site=https://tradingvoo.com
deleted=$(cat ~/terminal-4h-*applied.jsonl | grep '"type":"applied"' |
  grep -o '"symbol":"[^"]*","interval":"[^"]*"' | cut -d'"' -f4,8 | tr '"' ' ' | sort -u)
while read -r symbol interval; do
  for try in 1 2 3 4 5 6 7 8; do
    state=$(curl -sG -o /dev/null -D - "$site/api/stocks" -d "symbol=$symbol" -d "interval=$interval" \
      -d limit=5000 -d confirm=true | tr -d '\r' | awk 'tolower($1) == "x-market-data-tail-state:" {print $2}')
    [ "$state" = fresh ] && break
    sleep 3
  done
  echo "$symbol $interval ${state:-unanswered}"
  sleep 1
done <<< "${deleted:?no applied rows, nothing to refresh}" |
  awk '$3 == "fresh" {fresh++; next} {print} END {print fresh + 0, "of", NR, "refreshed"}'
```

**5. Check the alerts.** This lists the refreshed series that have an alert on a drawn line. Unless it says `none`, restart
the alerts service: `docker restart $(docker ps -q --filter label=com.docker.compose.service=alerts)`.

```sh
docker exec -i supabase-db psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 \
  -v deleted="${deleted:?no applied rows, nothing to check}" <<'SQL'
select coalesce(string_agg(distinct series, ', '), 'none')
  from (select replace(definition ->> 'symbol', 'STOCK:', '') || ' ' || (definition ->> 'interval') as series
          from public.chart_alerts
         where deleted_at is null and not paused
           and definition @? '$.conditions[*].** ? (@.kind == "drawing")') as line_alerts
 where series = any(string_to_array(:'deleted', E'\n'));
SQL
```

## Days shorter than their week

Alpaca completes old days without notice. Weekly walks see it in about 25 days, daily ones in about three months. The
lake consistency pass compares the two and reads the days again.

- **Run:** `lake-consistency.test.mts`, `worker-recovery.test.mts` and `candle-audit-postgres.test.mts` in
  `services/data-quality/tests`, the last with `DATA_QUALITY_CANDLE_TEST_DATABASE_URL` on an empty
  `candle_audit_test` in a local `postgres:17-alpine`; without it the database test is skipped.
- **Must hold.** KO's week of 2022-03-07 (134,862,982 shares) beside stored days of 107,442,093: one pass asks for
  its five days once, three requests, Tuesday goes from the closing print to 29,600,586 shares, and the next
  pass closes the issue. Left alone: a quiet Tuesday whose week agrees, a week up to 5% above its days, a week or
  a day from Yahoo, a month, and a week a split has moved before its days (that one is a close mismatch).
- **Refused:** a session whose close is over 1% off the stored one. The price-basis check gets that session, not
  the first of the week.
- **The real worker, locally** (2026-12-25): production's `1d`, `1w` and `1M` rows of 13 stocks, Yahoo live, a
  stand-in for `fetch` to Alpaca that serves the five days whole. The first pass read 26 weeks of 10 stocks again,
  three requests each, and repaired all; the days of 2021-10-25 followed after the weekly walks. No other
  daily row changed, and AAPL, CKX and ITUB were not asked for. On `/?symbol=STOCK%3AKO`, `1D`, dragged back to
  2022-03-08, the legend reads O 58.66 H 58.66 L 58.66 C 58.66 on the lake before and O 61.45 H 61.54 L 58.59
  C 58.66 on the lake after.
- **`docs/runbooks/2026-12-25-nyse-short-days-reread.sql`,** on the same lake with the release live that day
  (`efd758f6`): the dry run changes nothing, and after `apply=1` the five days of the 10 affected stocks, their weeks
  and their months are as Alpaca serves them within 40 seconds. Only the value 1 may commit:
  `bash scripts/tests/nyse-short-days-reread.test.sh` (Docker, 3 seconds, also in CI) runs the script without `apply`
  and with nine other values, which must leave the jobs alone, and then with `apply=1`.
- **`docs/runbooks/nyse-short-days-census.sql`,** read-only, on production: the counts of 2026-12-25, before the script,
  and of 2026-12-26, after it, are in its header.
- **Production, after such a run** (2026-12-26). Compare every bar around the days with a copy from before, not only
  the short ones. 7,100 of 7,665 hold more volume, and 1,716 bars of the five days that had not been counted as short
  changed as well. On the days around them bars changed only in stocks with a spin-off or stock dividend. More volume
  does not make a bar whole: about 70 of 2022-03-08 are completed only in part. Compare weeks and months with their
  days too, in volume and in all four prices. Where the bar and its days are Alpaca's, 86 of 7,900 weeks hold over 5%
  less than their days and 80 of 7,920 months over 1% less, nearly all of stocks whose older history Yahoo no longer
  serves. On the live site, signed out, KO on 2022-03-08 reads O 61.45 H 61.54 L 58.59 C 58.66.
- **Production, after the deploy.** The log line `lake_consistency` has `findings.period_volume_mismatch`, and
  `sip_daily_reverify` appears for each week read again unless the answer is `healthy`. It also logs single sessions.
  A pass under way goes on after its cursor (`data_quality_leases`, `lake-consistency`). The stocks before it come
  with the next pass, which starts 24 hours after this one ends and takes about 11 hours. Expect the week of
  2021-04-19 of ACB, CCEP, EVGO, HON, LCID, PANW, SOFI and XRX, and weeks of ATTOF, CNDA, MSGK and IP. IP's price is
  refused, so its issue stays open. Without the script it would have been about 4,900 weeks of 1,900 stocks, nine
  hours with the pause of 5 seconds after each.

## Old bars off the regular grid

20 stock series hold `legacy` bars between the regular ones (`1h`) or outside the session (`30m`, `4h`). The owner's
script `docs/runbooks/2026-12-25-off-grid-legacy-bars-quarantine.sql` moves the ones SIP covers to quarantine.

- **Script,** on a local Postgres 15 with the migrations and production's rows of the 20 series: compare every row, not
  counts, after the dry run, after `apply=0` and `apply=true`, the apply, a second apply, the undo of the header and a
  third apply. The bars that go must equal a count made apart from the SQL. Measured 2026-12-25: 49,883 go and 1,154 stay
  among 383,633 rows, in 0.6 s.
  - Made-up bars for the rule: a day with all of SIP's bars, with its first bar only, with half of them, with none; a short
    day; a weekend; before 2020-07-27; a `4h` bar at 20:00Z in summer (off the grid) and in winter (on it). These must stay:
    a Yahoo or SIP bar off the grid, a `legacy` bar on it, a flat bar without volume, `stocks_extended`, a stock not listed.
  - `EXPLAIN` on production, read-only: every read of the candles and the delete go through `market_candles_pk`. For the
    delete, rows from `generate_series` stand in for the temporary table.
  - The gate: `rtk proxy bash scripts/tests/runbook-apply-gate.test.sh`.
- **Nothing brings them back.** On the cleaned copy, with SIP answered from production's own `30m` bars:
  `repair-quarantined --limit=60000 --sleep-ms=0` selects none of them and still repairs a broken row quarantined later
  (the release before asked for the 18,575 of LMT and VSH and restored none), and the history walks of `1h` and `4h` write none.
- **Chart.** The lake service on the database and a throwaway signed-in spec (`MARKET_DATA_URL` on the lake, `/api/stocks`
  real, the other routes mocked): `/?symbol=STOCK:LMT` on `1h`, zoom out, pan to 2021-03-05, zoom in, read the legend on each
  bar. Start the app anew for each database.
  - Measured 2026-12-25: 21,768 bars loaded and 10,532 of them on the full hour before, 11,236 and none after. The day
    has 14 bars with closes from 287.62 to 340.43 before, and seven from 336.58 to 340.43 after.
- **The owner's steps** in `docs/runbooks/data-quality.md`, "Old bars off the regular grid": run the block against the local
  app with `site` and `ssh` replaced. After the script alone a read of 5,000 `1h` bars of LMT still had 2,161 deleted ones,
  marked confirmed; after the block none.
- **After the owner's run,** on production, read-only and outside US market hours: the dry run prints 0 under `goes`, or the
  few a walk has made ready since, and this gives seven rows, all `alpaca_sip`:

  ```sql
  select to_timestamp(time / 1000) at time zone 'America/New_York' as new_york, close, source_provider
    from public.market_candles
   where venue = 'stocks' and symbol = 'LMT' and interval = '1h' and time >= 1614952800000 and time < 1614981600000
   order by time;
  ```

## Nightly daily sweep and scanner freshness

The `Maintain Daily Market Data` workflow is the only writer of the settled daily bar for stocks
nobody charts, and `/scanner` computes every column from that bar. From about 00:00Z until
Yahoo restates the day, Yahoo has no valid row for the session that just closed, so the sweep
takes it from SIP (`USE_ALPACA=1`, `fetchStockCandlesForPersistence`).

- **Run:** `rtk proxy node --experimental-strip-types --test services/market-data/tests/backfill.test.mts services/market-data/tests/audit-tail-freshness.test.mts`.
  It covers the 2026-10-16 00:40Z state (Yahoo's Friday row null, SIP has it: Friday persisted
  as `alpaca_sip`), SIP lacking a session Yahoo has (Yahoo's row kept), the tail cursor resumed
  and an unavailable marker honoured with credentials loaded, a live-edge window not ending the
  catch-up, and the audit failing at one session behind.
- **Live provider:** local runs with the production Alpaca pair are not allowed; the tests above
  use mocked providers with that night's values.
- **Production, after a scheduled run:**
  1. The run's `Audit bellwether freshness` step passes with every bellwether `current` (it now
     fails at one session behind). The log shows `provider depth: Alpaca`.
  2. The next morning, `/api/scanner?venue=stocks&limit=100&sort=quoteVolume` paged over the
     top 1,000 shows the last session's `asOf` for unprobed liquid names (QQQ, MSFT, IWM, TLT,
     HYG). Do not call `/api/stocks` for them first: that refreshes the series itself.
  3. Expected, not yet observed: data-quality `candle_audit` lines for `1d:tail` stop reporting
     `revised` rows for the last session, because the sweep already stored the SIP bar.
  4. Stocks-leg pace from the per-symbol timestamps is about 85 a minute. Multi-second stalls
     are Alpaca 429 retry waits: raise `SLEEP_MS`.
- **Expected to remain:** symbols outside Alpaca's pattern or listing (warrants, rights, OTC and
  foreign keys) keep Yahoo's timing; indices are not in the sweep.

## WAL storage recovery

VM 102 keeps WAL on an 8 GiB NVMe logical volume while table/index data remains on
the capacity disk. Verify the recorded cluster identity, host and container
filesystem devices, UUID mount persistence, Docker mount dependencies, durability
settings, and WAL free space. Then measure real candle and exact custom
support-distance scans, including coverage and snapshot progress. See
[the storage runbook](../../../../docs/runbooks/postgres-wal-storage.md).
The September 21 migration checked startup and persistent configuration; it did
not include a host reboot. A fast health response does not establish scan coverage.

## Shared database write pressure

When repairs and scanner snapshots stop advancing together, inspect PostgreSQL
WAL/IO wait events and disk write/flush latency alongside worker errors. Process
health does not establish freshness. `scripts/tests/market-data-wal.test.sh` runs
against its own PostgreSQL container: it compares refresh WAL volume, applies the
instance settings twice, verifies durability flags, and checks rows/settings after
a restart. Production configuration reload needs a fresh-connection settings check
and real chart/scanner requests; never issue a production CHECKPOINT as a benchmark.
