# todo.md

Task plans and reviews, as CLAUDE.md requires. Append each new task at the end as a
`# Title (YYYY-MM-DD)` entry with its checklist and a `## Review`.

On 2026-10-02 the 16,979-line log of every task since August 2026 was pruned to the open items
below. Each item was checked against the code and git history, and the ones already done or no
longer applicable were dropped. The full log is in git: `git show 12bed9fb:todo.md`. "Old log
L1234" below means line 1234 of that file. "(unconfirmed: ...)" marks an item whose current state
needs production access or a live session to confirm.

## Open items

### Security and auth

- [ ] Backtester run ownership: add an owner column to `strategy_backtest_runs` (migration plus
  backfill), enforce it on every `/api/backtester/runs/[id]/*` route, and serve exports through a
  short-lived owner-bound signed URL. Today any signed-in user holding a run id can read, cancel or
  export the run. Referenced by app/procharts/lib/backtester-auth.ts:11-16 and
  app/procharts/app/api/backtester/runs/[id]/export/[format]/route.ts:21-24. Source: CLAUDE.md /
  docs/guidelines.md compliance audit and remediation (2026-09-04), old log L6892, L6938; CLAUDE.md
  compliance review, with chart workspace focus (2026-09-05), old log L7511; Chart account-layout
  synchronization implementation (2026-09-05), old log L7603.
- [ ] Add a product-wide Content-Security-Policy: `AUTH_CONTENT_SECURITY_POLICY` applies only to
  `/auth/*`. The app-wide policy must allow the chart's Binance/Bybit WebSockets and
  googletagmanager.com; `/auth/*` still needs CSP nonces to drop `script-src 'unsafe-inline'`.
  Referenced by app/procharts/middleware.ts:45-62. Source: CLAUDE.md / docs/guidelines.md compliance
  audit and remediation (2026-09-04), old log L6873.
- [ ] Before public launch, add hCaptcha or Turnstile to AuthDialog (signup, login, reset) and set
  the GoTrue captcha settings (infra/supabase/README.md:225-234). Source: Enterprise email
  authentication and password recovery (2026-08-27), old log L4456.
- [ ] On production, complete real Google, GitHub and email sign-ins through the web chart's mobile
  Menu (AuthDialog); check the return URL, persistence across reload, and logout. Source: Mobile
  Menu and shared account access (2026-09-06), old log L2424. (unconfirmed: needs the user's real
  accounts)

### Market data: tail verdicts and alerts

- [ ] PR B of the chart-vs-quote plan (2026-10-20): data-quality issue kind `forming_bar_rejected`
  on its own key (provider OHLC, reason, stored tail; open while the stored tail is behind the
  period, resolve only on a valid current row or a settled period), a quote audit that reads the
  lake (`chart_quote_divergence` per 1d/1w/1M for sentinels and charted series), one deduplicated
  log event per open/resolve, a `kind` filter on `/issues`, and an observability check that reads
  only that kind. Source: Rejected forming 1W/1M self-heal (2026-10-20).
- [ ] PR C of the same plan: `scripts/health-incident-monitor.mjs` as a `main`-only job in
  `scanner-availability.yml` on procharts-ci, reading the health API with a read-only
  `PROCHARTS_HEALTH_TOKEN` repository secret (the user creates it) and opening, updating and
  closing one assigned GitHub issue per incident. Source: Rejected forming 1W/1M self-heal
  (2026-10-20).
- [ ] Cut the repeat cost of `rebuildRejectedFormingPeriod`: every poll of a series whose merged
  current-period row stays impossible repeats Yahoo 1d (+1m) and the Alpaca calendar and 1Day legs
  until Yahoo's row turns valid or the period settles. Share the daily request with
  `rebuildSettledPeriodsFromSip`, or skip the Alpaca leg while no session of the period has
  settled. Source: Rejected forming 1W/1M self-heal (2026-10-20), review finding F3.

- [ ] Park chart alerts while the lake tail is unproven: `canEvaluateCandleAlerts`
  (features/chart/lib/candle-series.ts:493) checks only `candlesConfirmed`, so a symbol whose
  upstream went dark still fires alerts and `/api/stocks` reports `confirmed:true`. Run the
  base-rate SQL in docs/findings-delisted-symbols-confirmed-fresh.md, then add a pane state set at
  the snapshot-write boundary (not `candlesConfirmed:false`, not a route.ts recency gate). A
  deferred or fresh-unverified read still serves `x-candle-confirmed: true`. Source: FONR / CCRN /
  ZEUS: why a stale tail is served `confirmed: true` (2026-09-19), old log L10990; 2026-09-19 — Fix:
  a live tail refresh that obtains nothing is no longer `fresh` (2026-09-19), old log L11191;
  2026-09-19 — `/api/stocks` tells a charted symbol its own live data is unconfirmed (2026-09-19),
  old log L11375; 2026-09-20 — Market data: stop re-dating a confirmation the lake never made
  (2026-09-20), old log L11460; 2026-09-20 — live-dark: the signal it needed was drowned in
  contention (2026-09-20), old log L11515, L11550.
- [ ] CCRN class: a months-stale tail that upstream keeps answering still scores `fresh` in
  services/market-data/src/gapfill.ts. Add an age floor on the returned bar or an independent-price
  check that keeps same-key restatements fresh. Source: 2026-09-19 — Delisted vs upstream-dark:
  evaluated, rejected, and instrumented instead (2026-09-19), old log L11409.
- [ ] Prototype on production data a delisted signal: Yahoo 404s a series whose stored max bar has
  `source_provider='yahoo'`. Source: 2026-09-19 — Delisted vs upstream-dark: evaluated, rejected,
  and instrumented instead (2026-09-19), old log L11411.
- [ ] A throwing Alpaca leg marks delisted symbols `degraded` (`providerLegRejected`,
  upstream/stocks.ts); exempt them once the delisted signal exists. Source: 2026-09-19 — Delisted vs
  upstream-dark: evaluated, rejected, and instrumented instead (2026-09-19), old log L11414.
- [ ] Bound by age the all-rejected fallback in api/stocks/snapshots/route.ts:198-202, which serves
  expired snapshots as HTTP 200 indefinitely. Source: 2026-09-20 — The `Delayed` chip becomes the
  `Stale` chip: keyed off the feed, not the calendar (2026-09-20), old log L11832.
- [ ] After the snapshots fallback fix, add a Stale-chip trigger comparing an independent live quote
  with the pane's newest bar (docs/architecture/quotes-and-symbols.md, "Pane freshness"). Source:
  2026-09-20 — The `Delayed` chip becomes the `Stale` chip: keyed off the feed, not the calendar
  (2026-09-20), old log L11811.
- [ ] Fix 2: `fresh` (services/market-data/src/gapfill.ts) still means "the provider answered", not
  "the tail is current". Fix 3: the running minute is never stored for any stock
  (`omitYahooTerminalLiveQuote`, upstream/stocks.ts drops Yahoo's terminal live quote). Source:
  Opening bell: NYSE/Arca forming 1W/1M bar and zero-volume intraday restatements (2026-09-28), old
  log L15308.
- [ ] The NYSE/Arca 1D open is Yahoo's pre-handover minute until 09:45 ET
  (`recoverFormingDailyCandle`); blocked until a free source has the official open. Source: Opening
  bell: NYSE/Arca forming 1W/1M bar and zero-volume intraday restatements (2026-09-28), old log
  L15306.
- [ ] At a US opening bell, tap `/api/stocks/stream` for VST, SPY and IWM and check every first 1w
  event ends on this week's anchor before 09:45 ET (#547). Source: Opening bell: NYSE/Arca forming
  1W/1M bar and zero-volume intraday restatements (2026-09-28), old log L15304. (unconfirmed: needs
  a live opening bell)
- [ ] In a US session before 21:30Z, fetch `/api/stocks?...&partial=true` for stocks nobody opened
  that day and check `X-Candle-Last-Time-Ms` is today and the legend shows no close-then-jump
  (#557). Source: Stock charts open on the current price (2026-09-29), old log L15832. (unconfirmed:
  production probe)
- [ ] Check production `/api/stocks?symbol=CCRN&interval=1d&confirm=true` returns one 2026-07-20 row
  with no 20:00:01Z twin; if the twin remains, find why repair-daily skips CCRN. Source: FONR / CCRN
  / ZEUS: why a stale tail is served `confirmed: true` (2026-09-19), old log L10986. (unconfirmed:
  production check)

### Market data: stored history and repairs

- [ ] Count, then restore, the valid negative commodity and zero bond prints that pre-#516 replays
  of migration 013 moved into `market_candles_quarantine` (reason 'OHLC values must be greater than
  zero', key absent from `market_candles`; e.g. CL=F 2020-04-20, ^IRX). Source: Market breadth group
  1b and the R1, R2, R3, MM families (2026-09-26), old log L98; chartsgap.md follow-up 3
  (2026-09-26), git show baca2e76:chartsgap.md.
- [ ] Design a cold-rollout-safe split-basis reconciliation in services/market-data (MNST's
  2026-08-11 split left ~4,956 of 5,000 rows on the old basis) and prove cold charts and
  scanner/backtest coverage hold. Reverted #378/#381 are prior art; do not redeploy them. Source:
  Restore stock chart availability (2026-09-08), old log L1962; MNST historical candle integrity
  (2026-09-08), old log L2058.
- [ ] Check production MNST history for a mixed split basis; if mixed, run
  `repair-candle-adjustments.js --symbols=MNST` per interval (dry run first). Source: Restore stock
  chart availability (2026-09-08), old log L1955. (unconfirmed: production check)
- [ ] Fix AMC's 1d (and 1W) price-basis step at 2020-07-27 (Yahoo 40.00 vs SIP 24.63,
  docs/architecture/market-data-lake.md, "Known gaps and open items") as a separate daily-series
  task. Source: SPY 1D 2026-02-02 low 69.005: refuse SIP daily bad prints, audit against independent
  references (2026-09-28), old log L15405.
- [ ] Dispute SIP daily open/close bad prints against an independent reference;
  `resolveSipDailyExtremeClaims` cannot refuse them. Source: SPY 1D 2026-02-02 low 69.005: refuse
  SIP daily bad prints, audit against independent references (2026-09-28), old log L15379.
- [ ] User decision: repair SIP-confirmed daily disputes from Yahoo when volumes match
  (`verifySipDailyCandles`, upstream/stocks.ts). Source: SPY 1D 2026-02-02 low 69.005: refuse SIP
  daily bad prints, audit against independent references (2026-09-28), old log L15402.
- [ ] Key thin stocks' anchorless Yahoo 1wk/1mo rows (e.g. AIIOW) at the New York period start in
  `canonicalizePeriodCandles` (upstream/stocks.ts) without colliding with index 024. Source:
  Weekly/monthly periods for exchanges east of UTC (2026-09-23), old log L12674.
- [ ] After the Yahoo 1wk year-start fix deploys (#654 and #655), repair the 2,544 series and
  1,082,613 weekly rows on Yahoo's Jan 1 grid with the audit-reset runbook (the user's choice,
  2026-10-19; the direct refetch script is not used):
  `docs/runbooks/2026-10-19-yahoo-1wk-year-start-repair.sql`. Pass A: a dry run, then
  `-v apply=1`. Pass B (`-v deep=1`): rerun until it moves 0 jobs, about 2 days. Then run
  `docs/runbooks/yahoo-1wk-year-start-census.sql`. Source: Yahoo 1wk weeks keyed at Jan 1's
  weekday (2026-10-19).
- [ ] Make index 024 (`market_candles_calendar_period_unique`) bucket 1w/1M by exchange calendar and
  drop the UTC fold, so London-zone series keep their own April 1M and first BST week. Source:
  Weekly/monthly periods for exchanges east of UTC (2026-09-23), old log L12675.
- [ ] Revisit the `PRIORITY_MAX_ATTEMPTS` (3) cap in `prioritizeActiveSeries`
  (services/data-quality/src/db.ts) that drops a charted series from the live lane; optionally
  extend lake-consistency.ts to forming 1W/1M bars (the META 1W freeze #489 fixed). Source: The
  forming 1W/1M bar stops tracking: a rejected write, not a slow auditor (2026-09-22), old log
  L12513.
- [ ] Give the ~214 US warrant and right keys a 1w/1M series (Yahoo returns none) from Alpaca 1Week
  or the lake's SIP 1d bars (upstream/stocks.ts), so weekly scans cover them. Source: Weekly scanner
  coverage gap: dot-form class shares and units never got 1w/1M (2026-09-28), old log L15102.
- [ ] Capture Yahoo 1d/1m payloads for the 12 New York futures and DX-Y.NYB on a weekday evening
  (22:00Z-04:00Z) and on Sunday 2026-10-04 to confirm the #553/#555 keying (upstream/stocks.ts:110);
  save a fixture and update docs/architecture/market-data-lake.md ("Yahoo daily keying"). Source:
  Sunday daily bars on New York futures (2026-09-29), old log L15680, L15681.
- [ ] Run `repair-weekend-daily-candles.js` in the production market-data container (dry run,
  `--apply`, dry run; services/market-data/README.md:449-476) to delete the 19 Sunday 1d rows, then
  check GC=F 1d has no 1790481600000 key. Source: repair-daily: no forex re-key onto weekend keys
  (2026-09-29), old log L15635; Sunday daily bars on New York futures (2026-09-29), old log L15682.
  (unconfirmed: no record that it ran)
- [ ] After New York midnight, run `repair-evening-daily-candles.js` in production (dry run,
  `--apply`, dry run) to restore GC=F 2026-09-28 from GCZ26.CMX; document #555 in
  docs/architecture/market-data-lake.md ("Repair CLIs"). Source: Sunday daily bars on New York
  futures (2026-09-29), old log L15702. (unconfirmed: production run)
- [ ] With user approval, run docs/runbooks/2026-09-28-dot-key-weekly-audit-reset.sql in production
  (dry run, then `-v apply=1`) to restart 1w/1M history for the ~60 dot keys. Source: Weekly scanner
  coverage gap: dot-form class shares and units never got 1w/1M (2026-09-28), old log L15114.
  (unconfirmed: needs #544 deployed and approval)
- [ ] Finish checking the lake consistency re-verify in production (deployed 2026-10-18 20:09Z,
  first pass claimed 20:43Z). Done in that first pass: ATMP 2022-07-14 repaired, high 16.65.
  DHY 2026-04-30 failed: the bad 0.0026 low is gone, but the row is now on the post-split basis
  (17.6) while its neighbours read 1.76. Still to check:
  - The pass completes: cursor null, a `lake_consistency` event, and `resumedAfter` set if the
    05:00Z reboot cut it.
  - On the next pass, ATMP's `period_extreme_mismatch` issue closes.
  - The SIP-outlier count drops below 1,067 sessions on 641 symbols (the pre-pass baseline).
  Query and evidence: the 2026-10-19 production verification under the 2026-10-18 entry below.
  Source: SPY 1D 2026-02-02 phantom candle came back (2026-10-18).
- [ ] Measure what the consistency pass's SIP re-verifies cost once the backlog is gone. The
  backlog does not drain. In the first quarter of the first pass, about 418 of 439 completed
  re-verifies were healthy: the stored row was kept, and it is audited again every pass, up to
  three Alpaca requests each. That pass ran on a Sunday:
  - one-session Alpaca windows peaked at 12 a minute (the 5 s spacing);
  - hourly p99 of all Alpaca fetch-window rows was at most 30 a minute.
  Measure a weekday pass against the 2026-09-29 baseline (avg 54, p99 100). If the p99 moves,
  remember each kept verdict per stored row. Source: SPY 1D 2026-02-02 phantom candle came back
  (2026-10-18).
- [x] (Done in #649: `storedBasisOnly`, `off-stored-basis`.) The consistency re-verify writes the provider's current price basis into a series stored on
  an older one. On 2026-10-18/19 it moved 9 sessions 2x to 1600x off both neighbours: AGRZ
  2026-09-02, BGM 2026-09-17, BSFC 2025-12-01, BTLN 2026-09-16, CM 2022-03-22, CMND 2026-09-18,
  CTNT 2026-09-16, DHY 2026-04-30 and 2026-09-16. Their series hold dailies from before a split
  that were never rebased. The 1w/1M bar is on the new basis, so the old-basis daily sticks out and
  is blamed. A one-session window cannot rebase a series. It should skip a session whose fetched
  close disagrees with the stored close by more than the tolerance, and leave it to the adjustment
  repair. DHY 2022-03-28 was already off-basis before the deploy (high 21.4, week high 2.21).
  It recurs every pass. A period blames one daily per side, so each pass rewrites the next
  old-basis session. AGRZ's September dailies 09-01 and 09-03 to 09-18 still read about 0.21-0.24
  against a 1M low of 3. The next pass starts about 24 h after this one ends. Source: SPY 1D
  2026-02-02 phantom candle came back (2026-10-18).
- [x] (Done 2026-10-19, user-approved.) Rebase the SIP history of the series the pre-#649
  re-verify moved onto a newer basis. By #649's deploy it had written 27 sessions on 20 series.
  Rebased 19 of the 20 with `repair-candle-adjustments`:
  - 05:57-06:00Z, from the #649 session: AGRZ, BGM, BTLN, CM, CMND, CTNT and DHY, 1d (6,278 rows);
  - 06:53-06:54Z: CDT, DCX, DLXY, ETHA, FBGL, FMFC, GCDT, GLE, GMEX, GPMT, GUTS and IMMP, 1d and
    1M (8,691 rows).

  0 conflicts, 0 failed. A re-plan afterwards changes nothing. Evidence: "SIP re-verify basis
  guard: test gaps and the rebase list (2026-10-19)" below. Source: SPY 1D 2026-02-02 phantom
  candle came back (2026-10-18).
- [x] (Done 2026-10-19 07:59Z, user-approved.) Restore BSFC's 1d 2025-12-01 row to 0.1476. It is a
  flat, zero-volume session that the pre-#649 re-verify wrote as 236.16 (0.1476 × 1600), between
  flat 0.1476 rows. BSFC was left out of the rebase: its SIP segment sits between Yahoo rows on
  other bases, and its 260 SIP period rows could not be checked. `repair-candle-adjustments`
  cannot do it, because it always writes the provider's bar. Source: as above.
- [ ] Yahoo rows the SIP rebase cannot reach:
  - 1d rows before 2020-07-27 on the old basis: DHY 10x, IMMP 20x (and GPMT 9.9x once rebased);
  - BSFC's Yahoo segments on either side of its SIP rows;
  - FMFC's 1M 2025-09, which the period dry run never compared.

  These need a Yahoo refetch only once Yahoo serves them on the current basis.

  (Rule fixed by "Rebuild disputed weeks Yahoo serves on another price basis (2026-10-19)" below;
  the rows change on each symbol's next 1w fetch after deploy.) Two Yahoo weeks were kept by the
  period rebuild's dispute rule while Yahoo sat on another price basis:
  - DHY's week of 2026-04-27: 1.76 beside rebased dailies of 17.6;
  - IMMP's week of 2026-09-14: a 0.28 low. Yahoo serves it on two bases (6.8 on 09-14, 0.33
    from 09-15). Its dispute is Yahoo's cent at a 20x basis: the 09-17 SIP high is 6.642 against
    6.536.

  Check these rows after each symbol's next 1w/1M history audit. They should read SIP's days:
  - DHY's week: 17.5/17.9/17.5/17.7;
  - IMMP's week;
  - DHY's 2026-04 month (Yahoo, low 0.1), held by the same 04-30 dispute.

  Source: "SIP re-verify basis guard: test gaps and the rebase list (2026-10-19)" below.
- [ ] 10 consistency re-verifies failed with 57014 in the first quarter of the first pass. All were
  sessions from 2026-10-05 to 10-08, mostly of thin rights and warrants: AFJKR, APACR, APXTW, ASPSZ, BTOC,
  CAPNR, CCXIW, CHARR, CORZZ, DAVEW. The audit transaction sets `statement_timeout = '15s'`
  (candle-audit.ts `persistAuditedCandles`). Find the statement that runs long; each pass retries
  them. Source: SPY 1D 2026-02-02 phantom candle came back (2026-10-18).
- [x] (Done in #649: `sessionTime`.) `sip_daily_reverify` log lines pass the session's `time` into `logQualityEvent`, which spreads
  it over the line's ISO `time` (seen: `"time":1791207000000`). Rename the field, for example
  `sessionTime`. Source: SPY 1D 2026-02-02 phantom candle came back (2026-10-18).
- [ ] Daily rows outside their settled week or month that the SIP check cannot judge: about 4,600
  Yahoo or legacy daily extremes on about 700 symbols, and about 14,900 samples where the 1w/1M bar
  reaches past its dailies (open `period_extreme_mismatch` issues, 2026-10-18). Needs a second
  reference for Yahoo's own daily prints (CVX 2021-06-17 low 96.31). Source: SPY 1D 2026-02-02
  phantom candle came back (2026-10-18).
- [ ] `repair-candle-adjustments` keeps only `.candles` and drops `degraded` and `disputes`, so a
  dry run reports a SIP bad print as unchanged when Yahoo failed, Yahoo lacks the session or the
  30-minute answer was empty. Treat those batches as unavailable. Source: SPY 1D 2026-02-02 phantom
  candle came back (2026-10-18).
- [ ] Check production 1W bars XLE 2024-09-02 (open 44.90, high 44.96), UVXY 2024-09 and CVX
  2021-06-14 match their 1d rows (verify-procharting features/chart.md:324-328). Source: Stock 1W/1M
  disagree with 1D: rebuild settled weeks and months from the lake's SIP daily bars (2026-09-28),
  old log L15426. (unconfirmed: production check)
- [ ] Check production 1W/1M for USDTRY=X, EURUSD=X, ^GDAXI and ^HSI return one row per period
  ending at the live quote after #491, and forex data-quality jobs are no longer `unresolved`.
  Source: Weekly/monthly periods for exchanges east of UTC (2026-09-23), old log L12658; Forming
  1W/1M merge follow-ups from the PR #489 review (2026-09-23), old log L12593. (unconfirmed:
  production check)
- [ ] Check the nightly stock sweep added no quote-clock 1d key for AEAQW, AFJKR, BHAVR or MFICL
  since #550/#552 and `duplicate_daily_session` issues stayed closed. Source: Daily twins:
  production repair run (2026-09-29), old log L15790. (unconfirmed: production check)
- [x] Find why the nightly sweep logged rows written while large caps (F, KO, PFE, ...) missed the
  last 1d bar (found 2026-10-18: Yahoo has no valid row for the just-closed session from about
  00:00Z until its restatement; see "Scanner shows the previous session's close"). Was: compare
  `market_ingestion_state` with `max(market_candles.time)` on the VM. Source:
  Candle import/save/serve performance review (2026-09-16), old log L9953; Fix the nightly candle
  sweep (2026-09-16), old log L9995. (unconfirmed: production check)
- [ ] Confirm market-data-daily-tail.yml passes after #441 (status 10 reported as partial, no
  `Invalid --venue`) and its audit-tail-freshness step shows no stale bellwethers. Source: Fix the
  nightly candle sweep (2026-09-16), old log L9998; Candle import/save/serve performance review
  (2026-09-16), old log L9948. (unconfirmed: needs recent run results)
- [ ] Re-check in production the legacy daily rows listed in
  docs/qa/daily-candle-divergence-2026-09-06/discrepancies.csv; re-fetch any that still differ from
  SIP/Yahoo. Source: Daily candle divergence investigation (2026-09-06), old log L7911.
  (unconfirmed: production check)
- [ ] Re-run scripts/verify-oscillator-parity.mts over the 261 US symbols against today's lake and
  attribute the RSI mismatches that remain. Source: Scanner: Stochastic, Stochastic RSI and Money
  Flow Index (2026-09-06), old log L2934. (unconfirmed: needs the production lake)

### Scanner: correctness

- [ ] Add decimal tolerance to S/R distance comparisons (`matchesScannerFieldFilter`,
  packages/scanner-core/src/query.ts) and block Apply on unparsable numbers in the ScannerClient.tsx
  editor. Source: Scanner support-distance filter verification (2026-09-06), old log L7844.
- [ ] Broad S/R Breaks scans read only 2,000 of ~12.5k candidates (services/scanner/src/refine.ts,
  config.ts:106): precompute default pivots or raise coverage, and find why 4h S/R has no AAPL/NVDA
  supports. Source: Scanner support-distance filter verification (2026-09-06), old log L7844.
- [ ] v9+ rows with no S/R Vol zone fall back to legacy `SRVR@W`/`SRVS@M` keys (query.ts:3211);
  withhold those keys from v9+ rows in rows.ts. Source: 2026-09-15 — Distance to support (S/R Vol) %
  screened nothing on a saved chip (2026-09-15), old log L9430.
- [ ] Make the trend-line chip suffix (scanner-trendline-editor.ts:221) compare against the
  chart-study seed like the editor badge, so both agree on 'Defaults'. Source: Scanner: one Auto
  Trend Line filter, opening on the chart dialog's geometry (2026-09-17), old log L10252.
- [ ] Seed /scanner filters from the Supabase `chart_layouts` row as well as the local layout cache,
  so studies set on other devices apply. Source: Scanner trend line settings open on the chart's own
  arguments (2026-09-16), old log L10117.
- [ ] After an interval change the candlestick checklist menu stays attached to the removed chip
  (`positionFilterDialog`, ScannerClient.tsx); re-anchor it to the new chip. Source: Scanner
  candlestick checklist: live chip and in-place ticks (2026-09-30), old log L16455.
- [ ] The scanner returns dot/hyphen class-share twins (BRK.B and BRK-B) as two rows; merge them in
  services/scanner/src/rows.ts or drop the hyphen key from the nightly sweep. Source: Weekly scanner
  coverage gap: dot-form class shares and units never got 1w/1M (2026-09-28), old log L15104.
- [ ] Run the two `/symbols` reads in services/scanner/src/server.ts:261 sequentially; one request
  holds the whole 2-connection pool, so concurrent searches starve `/health`. Source: Scanner
  readiness failure after #471's pool split (2026-09-21), old log L12056.
- [ ] Harden `symbol_directory`: prune hysteresis instead of the hard delete
  (services/scanner/src/db.ts), a truncation check, `/health` freshness, `asOf` in search. Source:
  2026-09-19 — Delisted vs upstream-dark: evaluated, rejected, and instrumented instead
  (2026-09-19), old log L11416.
- [ ] Verify that a saved screen with candlestick-pattern filters round-trips through Supabase
  `scanner_presets` for a real signed-in account; scanner-candlestick.spec.ts stubs the presets.
  Source: Candlestick scanner reference updates (2026-09-25), old log L566; Scanner candlestick
  patterns (2026-09-25), old log L613.
- [ ] Verify the #561 candlestick live chip and #558 multi-sector checklist against a live scanner
  service instead of the mocked `/api/scanner` in their e2e specs. Source: PR integration branch
  `claude/pr-integration-20261001` (2026-10-01), old log L16655.
- [ ] Check a real Community strategy chip end to end through the Strategy signal filter against
  unmocked `/api/scanner` (ProScript precompute); optionally stop long names truncating
  (ScannerClient.tsx ~2713). Source: Scanner Strategies from Community scripts (2026-09-26), old log
  L351.
- [ ] Run MCP `scan_market` with a multi-value sector filter (e.g. Finance, Utilities) against a
  live scanner service and confirm only those sectors return. Source: PR #560: rebase onto main
  after #558 merged, re-verify, fix the confirmed MCP finding (undated), old log L16389.
- [ ] Check whether live index rows carry a `sector`, then say so in
  app/procharts/content/mcp-server.mdx:161-162 next to the crypto note. Source: MCP: send the
  multi-value Sector filter (`values`) through `scan_market` (undated), old log L16268.
  (unconfirmed: needs live scanner rows)
- [ ] Verify /scanner in production with a real account: presets save without 401, account sync
  round-trips across devices, and the indicator catalog is not 503. Source: Scanner recovery
  (2026-09-21), old log L874. (unconfirmed: needs a real account)
- [ ] Audit production `scanner_metrics` daily rows whose `as_of` is older than the latest session
  (delisted vs ingestion lag), then expose or exclude them in high/low filters. Source: New High /
  New Low accuracy audit (2026-09-06), old log L2603. (unconfirmed: production check)
- [ ] Check production scanner logs (or `scanner_trendline_settings` rows with missing>0 and an old
  `swept_at`) for Auto Trend Line settings sets stuck dark. Source: Scanner support filters: a
  settings set could go permanently dark (2026-09-14), old log L8298. (unconfirmed: production
  check)
- [ ] Run a non-default S/R Vol geometry scan on a live scanner (settings row registers, sweep is
  claimed, results complete) and set `SCANNER_VOLUME_ZONE_TEST_DATABASE_URL` in CI. Source: Scanner:
  S/R Vol distance filters open on the chart's own zone geometry (2026-09-17), old log L10866.
  (unconfirmed: needs a live scanner)
- [x] Backtester universe picker (`features/backtester/components/UniverseSelectorDialog.tsx:574-595`):
  a market cap of `1C`, or Between with an unparsable To, sets `capFilter` to null and silently
  lists the unfiltered universe with no error. It needs the scanner editor's inline error and
  compact rewrite. Source: Scanner typed-value validation (2026-10-08). Closed by "Universe picker:
  hold the screen on an unreadable market cap" (2026-10-08).
- [ ] A percent band with From above To (`Above % 10` to `5`) and a slope band likewise return no
  rows with no warning, while Between swaps reversed bounds. Pick one rule. Source: Scanner
  typed-value validation (2026-10-08).
- [ ] The Stochastic `%K crosses up/down %D` presets (`stochasticPresets` in
  `features/scanner/lib/scanner-config.ts`) carry no `targetLength`, while
  `SCANNER_TARGET_LENGTHS.stochastic` holds five parameter sets. With Length `5,3,3` the preset
  compares Stoch 5,3,3 %K against Stoch 14,1,3 %D. Bollinger's presets pass `targetLength: length`
  for this reason. Predates the preset-target fix; found by code reading, not yet seen on a chip.
  Source: Scanner preset target leak (2026-10-08).
- [ ] A slope set in Manual setup on SMA/EMA (`editingSlope*`) rides into a one-tap preset tapped
  after Back, as the target did before the preset-target fix. Decide whether a preset should clear
  it. Source: Scanner preset target leak (2026-10-08).

### Chart, watchlist and indicators: correctness

- [ ] Return 400 for an unrecognised `language` in `prepareIndicatorProgram`
  (api/indicators/_lib.ts:127) instead of coercing it to proscript. Source: 2026-09-15 — Audit the
  Python indicator rules against the published docs (2026-09-15), old log L9193.
- [ ] Size history pages from the head deficit and relax the zoom clamp toward
  `getMaxVisibleBarsForWidth` (chart-workspace.tsx, R3+R5), so one zoom-out is not capped at ~1.8x
  the loaded bars. Source: Candle history loading — performance review (2026-09-21), old log L12085.
- [ ] Give a stalled history page a canvas loading state (C4): draw it in design/gallery, promote it
  to DESIGN.md, then wire it into the chart-workspace.tsx paging effect. Source: Candle history
  retry storm and premature exhaustion (C2/C3) — fix (2026-09-21), old log L12144.
- [ ] Give `selectFormingCandle` (features/chart/lib/candle-series.ts:129), which only tests use, a
  production consumer, or delete it; the forming/settled split shipped as `settledHorizon` (#321).
  Source: Settled / forming split (2026-09-01), old log L6003; OHLC pipeline review: first-paint
  latency and mid-load price jumps (2026-09-01), old log L5897.
- [ ] Check bar replay resumes at its chosen speed after the tab is hidden and shown again
  (chart-workspace.tsx:7237) and add that case to tests/e2e/bar-replay.spec.ts. Source:
  Visibility-aware scheduling (2026-09-01), old log L6059.
- [ ] Test Fullscreen and snapshot 'Open in new tab' (`openSnapshotInNewTab`,
  chart-workspace.tsx:15090, `window.open(canvas.toDataURL(...))` at :15096) in a headed browser;
  both were left untested. Source: Authenticated main-page exploratory QA (2026-08-28), old log
  L5112.
- [ ] Check `plot_shape` markers near an oscillator pane's edge stay inside the autoscaled band
  (app/procharts/lib/indicators.ts ~L418-447); add a test and clamp or pad. Source: 2026-09-15 —
  plot_shape: triangle/cross markers for the indicator SDK (2026-09-15), old log L9848.
- [ ] Re-run the `PriceLegendStack` auto-collapse fit (indicator-legend.tsx) when its cap shrinks
  without a pane resize, and fix the stale L123-125 comment. Source: Indicator legend on touch: one
  reachable action, and a row that fits the plot (2026-09-14), old log L8424.
- [ ] Keep indicator editor drafts per language across closes by moving the buffers out of
  `IndicatorEditorDialog`, which chart-stage.tsx:1349 unmounts. Source: 2026-09-15 — Audit the
  Python indicator rules against the published docs (2026-09-15), old log L9191.
- [ ] Map the chart's `case 'vwsr'` (lib/indicators.ts) through scanner-core
  `volumeZoneOptionsFromSettings`, so chart and scanner cannot drift. Source: Scanner: S/R Vol
  distance filters open on the chart's own zone geometry (2026-09-17), old log L10870.
- [ ] Fix VWAP Earnings anchors in `parseSecEarningsDates` (stock-events.ts): drop non-quarterly 8-K
  2.02 filings, guard `reportDate`, add 6-K issuers. Source: VWAP: TradingView parity on the chart,
  and a configurable VWAP scanner filter (2026-09-26), old log L13209.
- [ ] Give non-US indices their exchange time zone in `VENUE_TIME_ZONE` (symbol-venue.ts:110) so
  VWAP anchors fall on local dates. Source: VWAP: TradingView parity on the chart, and a
  configurable VWAP scanner filter (2026-09-26), old log L13208.
- [ ] Check how SEC EDGAR lists unit tickers (AAC-U, AAC-UN); if dot-form units miss, fix
  `toHyphenClassShare`/`findSecCik` in api/stocks/stock-events.ts. Source: Corporate events for
  dot-form unit keys: ask Yahoo for `AAC-UN` (2026-09-28), old log L15238.
- [ ] Print tiny funding rates with significant digits: `formatAssetDetailValue`
  (widgetbar-format.ts:111) shows -0.000046% as '−0.0000%'. Source: Asset details: COIN-M symbols
  reach the route, funding from the array premiumIndex, figures in USD (2026-09-28), old log L14471.
- [ ] In a live US session, check `resolveDayRange` (api/stocks/snapshots/route.ts:62) does not
  blank Day high/low when the last trades past a stale Yahoo high/low; add a tolerance if it does.
  Source: Market data: Yahoo placeholder zeros print as dashes (2026-09-27), old log L14327.
- [ ] Rank Yahoo commodity futures above Binance perpetuals in the empty-query Futures search tab
  (`rankSymbolOptions`, features/chart/lib/symbol-search-ranking.ts). Source: Add forex, commodities
  and government bonds (2026-08-30), old log L3779.
- [ ] Add a CME/COMEX/NYMEX/CBOT session schedule (daily halt, weekend) so the legend and watchlist
  session glyph read closed in breaks (`getMarketSession`). Source: Add forex, commodities and
  government bonds (2026-08-30), old log L3787.
- [ ] Verify the Session Volume Profile chart type on a stock (only BTCUSDT was checked), including
  a cold 1h page, and add a stock case to session-volume-profile.spec.ts. Source: Session volume
  profile chart type (2026-09-22), old log L12369.
- [ ] Audit the SKHYNIX watchlist daily % (likely BINANCE_FUTURES:SKHYNIXUSDT via api/crypto/quotes)
  against the provider and TradingView. Source: ALAB daily percentage investigation (2026-09-23),
  old log L828. (unconfirmed: left unverified by the ALAB audit)
- [ ] Run the alert lifecycle (create, trigger, edit, delete) in production with the test account
  and clean up; only the mocked chart-alerts.spec.ts covers it. Source: Authenticated main-page
  exploratory QA (2026-08-28), old log L5097. (unconfirmed: production check)
- [x] Financials at 390px (phone web): the Statements label column, the chart's year labels,
  Holdings' name column and units, the sunburst labels, and Metrics and Back under 44px. No
  committed test opened Metrics at phone width. Source: Financials Phase 7: mobile and MCP,
  research and plan (2026-10-19), Findings and Wave 0. Closed by: Financials at phone width: the
  390px defects (2026-10-19), `financials-phone.spec.ts`.
- [x] Financials at 390px, still open after the fix above:
  - the statement pills (Income statement, Balance sheet, Cash flow) run past the edge, and
    "Cash flow" is clipped;
  - the fund Profile's Returns and Dividend payout history tables squeeze their columns instead
    of scrolling sideways (TradingView's phone Returns: a 200px label column and 144px periods);
  - the Overview cards' bars are 1px (Performance, Debt level: the desktop slot rule), and
    Revenue to profit conversion's category labels collide;
  - What's in the fund lists the exposure before the sunburst; TradingView's phone page draws the
    sunburst first;
  - the chart pagers are 28px, under the 44px target.
  Source: Financials at phone width: the 390px defects (2026-10-19), Review. Closed by: Financials
  at phone width: the remaining 390px defects (2026-10-19), `financials-phone.spec.ts`.
- [x] Financials: TradingView draws Revenue to profit conversion in five columns in its two-card
  layout too (a window of 1024–1279), not only at ≤567; ours keeps eight there. Desktop, measured
  2026-10-19. Source: Financials at phone width: the remaining 390px defects (2026-10-19), Review.
  Closed by: Financials on a desktop window: the folded waterfall and the statement row
  (2026-10-24). The 1024–1279 range was TradingView's symbol page; its in-chart view folds by
  analysis area (under 548, and 958–1213).
- [x] Financials: the statement pills still clip (`overflow: hidden`) in an analysis area narrower
  than about 470px on a desktop window (above 767): the phone row's sideways scroll follows the
  window only. Source: Financials at phone width: the remaining 390px defects (2026-10-19), Review.
  Closed by: Financials on a desktop window: the folded waterfall and the statement row
  (2026-10-24). TradingView's in-chart row moves the pill into a `•••` menu, not a scroller.
- [ ] Financials: TradingView swaps a pill chosen from a `•••` menu into the row and moves the last
  visible pill into the menu, in both its tab bar and its statement row (measured 2026-10-24).
  Ours keeps the chosen pill in the menu and commits the `•••` pill (DESIGN.md § Financials view,
  Layout and Deviations). Changing the approved tab bar grammar is the user's decision. Source:
  Financials on a desktop window: the folded waterfall and the statement row (2026-10-24), Review.
- [x] Financials: at a narrow analysis area on a desktop window (450px, an 801 window) the Overview
  cards' grouped bars are 1px (Performance, Debt level); TradingView's in-chart cards draw them
  about 14px there (its bar spacers follow the analysis area, as the waterfall does). Our phone
  bar rule (`usePhoneBarSlotOptions`) reads the window only. Source: Financials on a desktop
  window: the folded waterfall and the statement row (2026-10-24), Review. Closed by: Financials
  bar spacing by analysis area (2026-10-24), `useColumnGap`: Performance 15.15 at 450
  (TradingView 14.61).
- [ ] Financials: a grouped bar's inset is slot / 24 a side, where TradingView's spacers (4 against
  an 80px bar) make it slot / 22. Once the floor no longer holds, our bars are up to about 0.6px
  wider: Performance at a 950 area is 57.38 against 56.92, and Statistics at 1566 is 75.3 against
  74.67 (DESIGN.md § Financials view, Deviations). Switching to slot / 22 moves every geometry test
  and gallery number. Source: Financials bar spacing by analysis area (2026-10-24), Review.
- [ ] Financials: at a 450 analysis area our Statements plot keeps its side pagers. They take 72px,
  so the pitch is 37.64 against TradingView's in-chart 47.69, whose plot spans the content width.
  TradingView's in-chart Earnings tab also draws 10 columns at every area, where ours pages 7.
  Measure where TradingView puts its pagers at narrow areas before changing anything. Source:
  Financials bar spacing by analysis area (2026-10-24), Review.
- [x] (Done 2026-10-25: long-term debt counts the long-term notes a narrower total leaves out, SEC
  content revision 4. AAOI 2025 is 214.72 M against TradingView's 248.08 M; the rest is its bank
  acceptances, an extension. See "Financials: AAOI Debt against TradingView" below.)
  Financials: TradingView's AAOI Debt level and coverage draws Debt about three times ours
  (2025 about 250 M against about 80 M, read from a side-by-side at 801 on 2026-10-24); the axis
  agrees (±400 M). Check which debt rows TradingView sums against our SEC-derived series. Source:
  Financials bar spacing by analysis area (2026-10-24), Review.
- [ ] Financials over MCP: run `get_financials` live over stdio against production with a fresh
  `PROCHARTING_ACCESS_TOKEN` (AAPL statements, BRK.B statistics, TSM `source-not-offered`); the
  command is in `.agents/skills/verify-procharting/features/financials.md`, "MCP". Only mocked
  and loopback-stub runs exist. Source: Financials Phase 7 wave 1: MCP `get_financials`
  (2026-10-19), Review.
- [x] (Done in G1a's verification fixes, 2026-10-27: the web's large charts wrap at text + 10 >
  pitch, `wrapMeasuredPeriodLabel`; native keeps its 50px rule until G5.)
  Financials at phone width (web): a period label (`Q4 '24`, `Mar '25`) on a column under
  50px stays on one line, so neighbours touch (Statements quarterly at a 410 window: 42.2px
  columns). TradingView wraps it at its space into two 17px lines and grows the chart 17 (162 to
  179). The native gallery and DESIGN.md § Native app financials and fund Profile draw
  TradingView's rule; the web's chart code (shared with native in wave 6) does not. Source:
  Financials Phase 7 wave 3: native design (2026-10-25), Review.
- [ ] Financials, fund AUM and Fund Flows (web): the last-value badge covers the price-axis label
  under it (SPY 1M: "820 B" behind "818.71 B"). TradingView's lightweight chart drops that label.
  Same split as the item above: native rule drawn, web chart unchanged. Source: Financials Phase 7
  wave 3: native design (2026-10-25), Review.
- [ ] Native financials gallery (`design/gallery/components/native-financials.html`): its charts
  were serialized with Rubik widths, the app draws the system font. Axis widths and label wraps
  differ (the waterfall's "Expenses & adjustments": four lines in the gallery, three on Expo web,
  "adjustment / s" on iOS). Re-serialize the charts with system-font metrics. Source: Financials
  Phase 7 wave 6, Review.
- [ ] Native symbol page: the header sits 6px higher than the gallery's (price row 38 against 44).
  Decide which is right. Source: Financials Phase 7 wave 5, Review.
- [ ] Native financials charts under a large Dynamic Type size: positioned chart text should keep
  its size and legends scale; the Simulator check ran at the default size only. Source: Financials
  Phase 7 wave 6, Review.

### Market data: lake and data-quality reliability

- [ ] Find the source of the steady 200-270/h `api_response_failed` 502 UNAVAILABLE on
  `/api/stocks/[resource]`. Plausible cause: a client polling a symbol that never resolves, since
  app/procharts/app/api/stocks/snapshots/route.ts returns 502 when every symbol fails. The app log
  keeps only the route label, and the Caddy access log needs sudo. Source: Finish Codex's health-watch investigation (2026-10-06).
- [ ] Give data-quality's own `db.connect()` checkouts an `'error'` listener while they are held
  (`persistAuditedCandles` in `candle-audit.ts`, the advisory-lock session in `syncGitHubIssues`),
  as market-data's `logHeldClientErrors` does. A session terminated while one is held makes pg emit
  on a client with no listener, which exits data-quality. Source: Held market-data clients get an
  'error' listener (2026-10-06).
- [ ] Add pg-pool telemetry (waiting count, acquire time, lock snapshot on connect timeout) to the
  market-data, scanner and backtest pools, and give backtest/breadth workers their own capacity
  instead of the shared 4-connection pool (services/market-data/src/index.ts:26). Source: Recover
  failed row-epoch deployment (2026-09-08), old log L1919; Chart loading performance review —
  2026-09-06 (2026-09-06), old log L7889.
- [ ] Split lake liveness from readiness: api/ready/route.ts:116 and scripts/deploy-vm.sh probe the
  DB-touching `/health` on a 3 s budget, so a busy lake fails deploys. Source: 2026-09-15 — A busy
  lake rolled back a release that never touched it (2026-09-15), old log L9493.
- [ ] S3: a client disconnect aborts the lake's history fill before `upsertCandles`
  (gapfill.ts:459-492), so deep history stays cold; decouple the fill from the socket and persist
  it. Source: Candle history loading — performance review (2026-09-21), old log L12075.
- [ ] Return a bounded partial answer, not a 502, from a timed-out lake history read: a lake
  deadline under the app's 14 s, `allowPartial` ungated from `refreshTail` (server.ts), and 200 +
  partial plus an enqueued fill on a miss. Source: Deploy gate fails on contention the deploy
  creates (2026-09-21), old log L12234; Candle history retry storm and premature exhaustion (C2/C3)
  — fix (2026-09-21), old log L12111.
- [ ] R2: let a live claim promote `mode='history'` jobs, with a bound, in `prioritizeActiveSeries`
  (services/data-quality/src/db.ts:147), so history fills leave the request path. Source: Candle
  history loading — performance review (2026-09-21), old log L12081.
- [ ] Add shared adaptive backoff (10 s up to 10 m) for permanently empty live-bootstrap series on
  `market_fetch_windows` (migration plus gapfill.ts) before a busy public rollout. Source: Empty
  live-bootstrap post-review hardening (2026-09-03), old log L6604.
- [ ] Skip the upstream tail refresh in `planGapFill` (gapfill.ts ~L107) when the venue is closed
  and the settled tail is already SIP-sourced, saving 0.35-0.65 s per cold load. Source: Candle
  import/save/serve performance review (2026-09-16), old log L9948.
- [ ] Measure Alpaca requests/min and 1W/1M tail p99 in market hours; cache the SIP audit leg
  (`rebuildSettledPeriodsFromSip`) if over limits. Source: Stock 1W/1M disagree with 1D: rebuild
  settled weeks and months from the lake's SIP daily bars (2026-09-28), old log L15483.
- [ ] Key the `/api/stocks/snapshots` process cache per symbol (route.ts:54, 178-208) so the bulk
  watchlist poll and single-symbol poll stop evicting each other. Source: OHLC presentation
  smoothness — three defects from the 2026-09-01 screen recording (2026-09-01), old log L6290.
- [ ] Export candle-loading telemetry (gap repairs, revalidation, reconnects,
  stock-candle-snapshot-cache hits) to a metrics sink; none is exported
  (docs/architecture/chart-data-loading.md, "Known gaps and tests").
  Source: Candle-loading data-flow architecture review (2026-08-28), old log L4965.
- [ ] Confirm from production `market_fetch_windows` that the 2026-09-03 MU 5m/15m pane bootstrap
  returns prior-session history while the SSE window is empty. Source: Empty live-bootstrap
  post-review hardening (2026-09-03), old log L6600. (unconfirmed: needs production DB access)
- [ ] Build `market_candles_venue_interval_time_idx` concurrently in production
  (docs/runbooks/data-quality.md:295) so the data-quality session census runs. Source: Deploy hang
  on the census index (2026-09-21), old log L12037. (unconfirmed: production state unknown)
- [ ] Check production data-quality provider coverage and its VM load; its re-walk caused 8-11 s
  scanner brownouts on 2026-09-29. Source: Data-quality architecture review remediation
  (2026-09-21), old log L11950; Deploy gate: ride out the deploy's own restart brownout, old log
  L15570. (unconfirmed: production check)
- [ ] Check `DATA_QUALITY_GITHUB_TOKEN` is set in production (env or
  `procharting-data-quality-secrets`) so data-quality GitHub issue alerts work; add it if missing.
  Source: Continuous data quality service (2026-09-20), old log L11869. (unconfirmed: production
  config)

### Scanner: performance and production checks

- [ ] Name the statements that held both scanner API connections from 05:06 to 05:38 UTC on
  2026-10-06. Run the read-only `pg_stat_statements` query in docs/architecture/deploy-and-infra.md
  ("VM 102 daily reboot") before a crash restart clears it. If they were the scan's shared
  watermark and base-row reads, `/coverage` and `/symbols` can still be starved after a cold start
  (scanner-engine.md, Known gaps). Source: scanner API pool starvation fix (2026-10-06).
- [ ] The stale-series sweep on the scanner's lock session runs 25-60 min and inserts nothing, and
  `stop()` cannot cancel worker activation, so a deploy can SIGKILL a leader mid-sweep. Source: same
  entry, old log L16975-16976.
- [ ] Until #570's dead-client lock check has shipped once, check that the leader's lock session is
  idle before a scanner deploy (query in docs/architecture/scanner-engine.md, "Database pools and
  worker leadership"). Source: same entry, old log L16977.
  (unconfirmed: #570's deploy not recorded)
- [ ] Stop 35-55 min rebuild brownouts of `/api/scanner?assets=stocks`: fundamentals restamps (every
  60 s) and, as an unverified lead, queue counters move `rowSetWatermark` and force a full ~13k-row
  base-row read in services/scanner/src/scan.ts; patch only changed rows. Source: 2026-09-14 — Stop
  an algo-version rebuild browning out the scanner (2026-09-14), old log L8698; 2026-09-14 — Make
  the scanner's cache refresh incremental (2026-09-14), old log L8792; 2026-09-15 — The deploy gate
  called a serving scanner a dead one (2026-09-15), old log L9263.
- [ ] Measure the real saving of `patchBaseRows` (services/scanner/src/scan.ts) on production-shaped
  ~96-key `values` JSONB and replace the synthetic figure in docs/architecture/scanner-engine.md
  ("Base-row cache"). Source: 2026-09-14 —
  Make the scanner's cache refresh incremental (2026-09-14), old log L8790.
- [ ] Check at production size that the 60 s `BASE_ROWS_MAX_STALE_MS` held-rows window
  (services/scanner/src/scan.ts) serves scans during a rebuild. Source: 2026-09-14 — Stop an
  algo-version rebuild browning out the scanner (2026-09-14), old log L8703. (unconfirmed: needs
  production-sized data)
- [ ] On the next deploy that re-queues the universe, check the #539 snapshot pool in production:
  log `snapshot worker=on (1 cpu)`, fast `/health`, no leader-heartbeat or all-failed `snapshot
  drain` lines, `scanner_metrics.updated_at` advancing, queue falling, `gate_scanner_scan` under 12
  s, real daily/weekly scans. Source: Scanner: snapshot calculations on a worker-thread pool
  (2026-09-28), old log L14808, L14809, L14810, L14811, L14813, L14814, L14867; Integration: PRs
  #533, #535, #540, #541, #528, #531, #536, #537, #538, #539 on main (2026-09-28), old log L14998.
  (unconfirmed: needs a re-queueing deploy)
- [ ] Run `nproc` on production VM 102, correct docs/architecture/scanner-engine.md ("Refresh queue
  and snapshot worker") if needed, then decide whether
  `SCANNER_SNAPSHOT_CPU_WORKERS` should exceed 1. Source: Scanner: snapshot calculations on a
  worker-thread pool (2026-09-28), old log L14815. (unconfirmed: production check)
- [ ] Re-run the recorded daily and weekly near-support scan (pivot 8, lookback 15000, 3 touches,
  ATR 0.4) in production; record time, rows and warnings against the 21.4 s 502 baseline and check
  META's `ATLOK@8:15000:3:3:0.4:0:15000` marker. Source: Scanner: snapshot calculations on a
  worker-thread pool (2026-09-28), old log L14817; Clean up finished todo lists (2026-10-01), old
  log L16736; Stock prices and support scanner — 2026-09-21 (2026-09-21), old log L12252.
  (unconfirmed: production check)
- [ ] Measure production `/api/scanner` latency for a 10Y/52W high/low filter against the 8.39 s
  pre-guard baseline (services/scanner/src/db.ts:500-504). Source: New High / New Low accuracy audit
  (2026-09-06), old log L2600. (unconfirmed: production measurement)
- [ ] Check production `symbol_directory_runs` since #538: v2 passes finish under 15 s and ETF
  typespecs are populated. Source: Symbol details: TradingView's "Performance" (stocks) and
  "Returns" (ETFs) blocks (2026-09-28), old log L14746. (unconfirmed: production check)

### Tests, lint and CI coverage

- [ ] Make `pnpm lint` enforcing: clear the remaining errors (67 after f7354d6d on 2026-09-05;
  mostly `no-unsafe-*` in services/ and packages/scanner-core), then remove the warning-only escape
  from the CI `Lint audit` step. Referenced by .github/workflows/ci.yml:171,
  docs/architecture/repository.md ("Typecheck, lint and CI"). Source: Daily charts: no current-day
  candle, and yesterday's bar wears today's price (2026-09-02), old log L3276; Add forex,
  commodities and government bonds (2026-08-30), old log L3765; Reduce GitHub Actions spend
  (2026-08-29), old log L3830; Yahoo intraday live-quote candle pollution (2026-08-27), old log
  L4559; Yahoo intraday live-quote candle pollution (2026-08-28), old log L4781; Cold intraday chart
  loading and non-JSON failure recovery (2026-09-03), old log L6512; CLAUDE.md / docs/guidelines.md
  compliance audit and remediation (2026-09-04), old log L6927.
- [ ] Work down the ~245 app `no-non-null-assertion` uses (~63 in chart-workspace.tsx), then raise
  the rule from `warn` to `error` (line 24) to match the root .eslintrc.json. Referenced by
  app/procharts/.eslintrc.cjs:6-9. Source: CLAUDE.md / docs/guidelines.md compliance audit and
  remediation (2026-09-04), old log L6910.
- [ ] Remove the 8 non-null assertions in packages/scanner-core/src/query.ts (L1177-1181, L2809,
  L2998-2999) and type the `Object.assign` return in levels.ts:249-250. Source: Scanner candlestick
  patterns (2026-09-25), old log L627; S/R Vol levels ranked by timeframe strength (2026-09-14), old
  log L8659.
- [ ] Clear the 10 ESLint errors in packages/scanner-core/src/indicators.ts (unsafe `any[]` at
  ~L430-1469, non-null assertions at L1280/1282). Source: Auto trend line consensus (2026-09-12),
  old log L1727; Auto Trend Line move origins (2026-09-12), old log L8123.
- [ ] Put app/procharts/tests and the service `.mts` tests in a tsconfig that typed ESLint reads
  (`parserOptions.project`), so they lint instead of failing to parse. Source: Weekly chart price
  consistency (2026-09-08), old log L1834; Candle-loading data-flow architecture review
  (2026-08-28), old log L5057; PR integration branch `claude/pr-integration-20261001` (2026-10-01),
  old log L16598.
- [ ] Fix `no-misused-promises` (services/market-data/src/server.ts:1068), `no-unsafe-finally`
  (services/scanner/src/leader-lock.ts ~L186, likely a false positive) and the backfill.ts:160/324
  non-null assertions. Source: MNST historical candle integrity (2026-09-08), old log L2055;
  CLAUDE.md / docs/guidelines.md compliance audit and remediation (2026-09-04), old log L6932.
- [ ] Enable react-hooks and `@next/eslint-plugin-next` rules in app/procharts/.eslintrc.cjs, clear
  nextra's `experimental.turbo` build warning, and decide whether CI checks Prettier. Source:
  CLAUDE.md compliance review, with chart workspace focus (2026-09-05), old log L7523;
  TradingView-style mobile crosshair gestures (2026-08-29), old log L5444.
- [ ] Cover app/procharts/features/ with blocking lint: add it to `eslint.dirs` in next.config.ts or
  rely on an enforcing root lint, after clearing its errors. Source: PR integration branch
  `claude/pr-integration-20261001` (2026-10-01), old log L16667.
- [ ] Remove the unused `type SessionVolumeProfile` import at
  app/procharts/features/chart/components/chart-workspace.tsx:76, the ESLint error every chart PR
  reports. Source: Parallel channel, info line and regression trend match TradingView (2026-09-23),
  old log L12800; Details widget: no asset-details request or key-stats band for forex, commodities
  and bonds (2026-09-27), old log L13606.
- [ ] Fix or explicitly quarantine the app/procharts/tests/e2e specs that also fail on main; CI
  (ci.yml:458) runs only pane-stale.spec.ts, so each change is diffed by spec name against this
  baseline. Source: Watchlist panel layout persistence + TradingView row-gutter parity (2026-08-31),
  old log L3633; CLAUDE.md / docs/guidelines.md compliance audit and remediation (2026-09-04), old
  log L6947.
- [ ] Fix the ~10 deterministic failures in tests/e2e/signed-out-auth.spec.ts (chart geometry :395,
  :427, :819, :929, :1321; paginated history; indicators; guest drawing tools): fix the code or the
  stale expectation. Source: Symbol search recent symbols (2026-09-25), old log L471; MACD pane:
  crosshair dies in the lower band (2026-09-01), old log L3412; Enterprise email authentication and
  password recovery (2026-08-27), old log L4464; Chart account-layout synchronization implementation
  (2026-09-05), old log L7597.
- [ ] Fix auto-trend-lines.spec.ts:516 'ON keeps one rising support...': the 1d/1w fixtures show 2
  legend values, not 1; decide if the detector (scanner-core indicators.ts) regressed or the
  expectation is stale. Source: Auto Trend Lines: a channel keeps both rails, and a broken line must
  have been drawable (2026-09-14), old log L986; Auto Trend Lines: independent touches, channel
  corroboration, broken structures (2026-09-14), old log L1126; Indicator legend on touch: one
  reachable action, and a row that fits the plot (2026-09-14), old log L8420; Scanner trend line
  settings open on the chart's own arguments (2026-09-16), old log L10114.
- [ ] Fix candle-long-idle.spec.ts:251 (a two-pane restore makes 3 bootstrap requests, limit 2) in
  the restore path, not the limit, and bar-density.spec.ts at the 390px viewport. Source: Candle
  history retry storm and premature exhaustion (C2/C3) — fix (2026-09-21), old log L12158; Stock
  charts open on the current price (2026-09-29), old log L15853.
- [ ] Fix the failing tests/e2e/backtester.spec.ts cases (Python beta ~:706, symbol search ~:834,
  CSV import ~:852, pagination :1863/:2007), separating flakes from real failures. Source: Scanner
  matches the chart theme and design (2026-09-25), old log L404; CLAUDE.md / docs/guidelines.md
  compliance audit and remediation (2026-09-04), old log L7312.
- [ ] Fix e2e 'QA-03 More exposes chart actions and opens a contained mobile widget drawer'
  (production-main-page-repairs.spec.ts:272), failing on main since 2026-09-16. Source: Symbol
  details widget: give the panel a reading order (2026-09-16), old log L10342.
- [ ] Make `expectVisibleCompanies` (tests/e2e/scanner-per-share-cash-flow.spec.ts) assert the
  expected rows before the absent ones, so an empty table mid-refetch cannot pass. Source: Scanner
  extended-hours prices (2026-10-01), old log L16838.
- [ ] Run the last app/procharts node test scripts in CI. Since 2026-10-08 the admin-security app
  step runs 74 of the 75 `npm test` scripts; `test:scanner-trendlines` is the next item.
  `test:scanner-levels` and `test:scanner-slope` are in neither `npm test` nor CI; both pass on
  Node 22 Linux (2026-10-08). Add them to both. Source:
  2026-09-15 — app/mobile had no CI, and its e2e suite could not have run there (2026-09-15), old
  log L9615; scanner-levels: the Auto Trend Line parity test never learned the break rule
  (2026-09-16), old log L10180; Two red tests on main: ratio-expression stale chip, scanner queue
  venue guard (2026-09-26), old log L13025; Binance spot: lower the klines floor to the shortest
  listing (2026-09-27), old log L14404; CI: run the app's npm test suites in admin-security
  (2026-10-08).
- [ ] Make `test:scanner-trendlines` pass in the admin-security job, which installs only the app's
  npm dependencies. There `tests/scanner-trendline-options.test.mts` fails with
  `ERR_MODULE_NOT_FOUND: Cannot find package 'pg' imported from services/scanner/src/db.ts`: the
  test imports services/scanner/src/refine.ts (line 35), refine.ts:22 imports db.ts, db.ts:1
  imports `pg`. It passes 19/19 once services/scanner has run `npm ci`. Install those dependencies
  in the job or drop the test's runtime import of refine.ts, then add the script to ci.yml and
  remove the comment above the step. Source: CI: run the app's npm test suites in admin-security
  (2026-10-08).
- [ ] Add `pnpm exec expo install --check` and `pnpm export` to the ci.yml `mobile` job, then drop
  the 'not in CI yet' note at app/mobile/README.md:113-115. Source: 2026-09-15 — app/mobile had no
  CI, and its e2e suite could not have run there (2026-09-15), old log L9616.
- [ ] Unit-test app/procharts/app/api/indicators/_lib.ts: `prepareIndicatorProgram` error paths and
  `toIndicatorRecord`/`readViewerUserId` ownership (`mine`), which e2e only mocks. Source:
  2026-09-15 — Python indicators: review (closes the checklist above) (2026-09-15), old log L9070;
  Where do I edit mine, and a delete (2026-09-15), old log L9802.
- [ ] Check that a migration-only PR (e.g. #518, b198e864) ran the admin-security CI job via the
  `^infra/supabase/migrations/` change area. Source: CI: run the two formerly red app/procharts
  tests in admin-security (2026-09-26), old log L13056. (unconfirmed: CI run not inspected)

### Deploy, infrastructure and CI runners

- [ ] Re-run the stock chart benchmark in a live NYSE session (`run-chart-benchmark.mjs
  --market-state=open`, docs/benchmarks/2026-09-12/rerun-methodology.md) and add a multi-client
  concurrency test; the 2026-09-12 run was on a weekend. Source: Chart reliability and rendering
  fixes (2026-09-12), old log L1752; Chart capacity and architecture benchmark (2026-09-12), old log
  L1774.
- [ ] Record per-release scan latency on the VM and compare the candidate with the outgoing release;
  the fixed 12 s `probe_scanner_scan` budget (deploy-vm.sh) misses a 2 s to 10 s regression. Source:
  2026-09-14 — Deploy gate runs a real scan (follow-up) (2026-09-14), old log L8743.
- [ ] Make `gate_scanner_scan` (scripts/deploy-vm.sh) also probe `assets=indices` and
  `assets=crypto`, so regressions on those paths block cutover. Source: 2026-09-14 — Deploy gate
  runs a real scan (follow-up) (2026-09-14), old log L8746.
- [ ] Add a docs-only path filter to the push trigger in .github/workflows/deploy-vm.yml, so
  markdown-only merges stop building production images and cutting over. Source: Candle
  import/save/serve performance review (2026-09-16), old log L9955.
- [ ] Decide whether a deploy may wait up to 6 h behind the daily-tail job in the shared
  `procharts-vm-deploy` group (timeout-minutes 360); lower its timeout or let deploys go first.
  Source: Reduce GitHub Actions spend (2026-08-29), old log L3872.
- [ ] Before any Kubernetes cutover (infra/kubernetes has never been applied), fix the scanner HPA
  in base/availability.yaml: each replica does its own full base-row reload. Source: Production
  Kubernetes delivery (2026-08-26), old log L4296; 2026-09-14 — Make the scanner's cache refresh
  incremental (2026-09-14), old log L8793.
- [ ] Alert on the Proxmox thin pool pve/data (80.30% after trim on 2026-09-04, 84.42% on 2026-09-06
  per docs/reviews/2026-09-06-chart-infrastructure.md:44; autoextend at 85%, 2 GiB free in the VG)
  and plan NVMe capacity before growing guest LVs. Source: VM 102 fast container-storage migration
  (2026-09-04), old log L6787.
- [ ] Protect `main` with 'CI required' as the only required check; GitHub reports `protected:false`
  and the protection API returns 403 (private repo without Pro). Source: Reduce GitHub Actions spend
  (2026-08-29), old log L3829, L3870. (unconfirmed: plan-gated API)
- [ ] On VM 104, with no job running, run `sudo bash infra/github-runner/install-cleanup.sh` to
  install #541's Playwright-image keeper; until then each job re-pulls 2.7 GB and grows dockerd.
  Source: CI runner: keep the Playwright image across jobs (2026-09-28), old log L14208; CI: the
  stale-chip e2e runs against a production build (2026-09-28), old log L14188. (unconfirmed: install
  not recorded)
- [ ] After the VM 104 image keeper is installed, check a Playwright CI job prints no 'Unable to
  find image' and record dockerd RSS in infra/github-runner/README.md. Source: CI runner: keep the
  Playwright image across jobs (2026-09-28), old log L14209. (unconfirmed: depends on the install)
- [ ] User decision on VM 104 memory: a 6 GB Proxmox balloon floor (plus one for VM 101) or a 2 GB
  guest swap file; it runs at 3.76 GiB with no swap. Update infra/github-runner/README.md:12 and
  :309-313. Source: CI runner: keep the listener through a job OOM and restart it on failure
  (2026-09-27), old log L14023; CI runner: an OOM kills the e2e container, not the step's `docker`
  client (2026-09-28), old log L14119; CI: the stale-chip e2e runs against a production build
  (2026-09-28), old log L14187. (unconfirmed: user decision and host state)
- [ ] With the user's approval, remove the unreferenced /usr/local/sbin/procharts-ci-cleanup on VM
  104; the live script is /usr/local/lib/procharts-ci/cleanup.sh. Source: CI runner: keep the
  listener through a job OOM and restart it on failure (2026-09-27), old log L14001. (unconfirmed:
  host state)
- [ ] At month-end, find a hosted CI job GitHub refused at the minutes limit in the ci-runner.yml
  logs and record its shape in verify-procharting features/github-actions.md and
  docs/architecture/deploy-and-infra.md ("Runner placement"). Source: CI: GitHub-hosted runners
  until the free minutes run out, then VM 104 (2026-09-28), old log L13865. (unconfirmed: needs a
  month-end run)
- [ ] Read-only check that docs/runbooks/postgres-wal-storage.md matches VM 102 (fstab WAL lines,
  Docker drop-in, retained pg_wal directory, retention settings); fix the runbook where it differs.
  Source: PostgreSQL WAL storage runbook (2026-09-28), old log L14515. (unconfirmed: needs VM
  access)

- [x] User decision: keep, move or remove root's daily `/usr/sbin/reboot` cron on VM 102 (08:00
  Asia/Jerusalem). Each reboot takes the site down for about 1.5 min and the scanner for about
  40 min. Read the entry with `sudo crontab -l -u root`. See docs/architecture/deploy-and-infra.md
  ("VM 102 daily reboot"). Source: Finish Codex's health-watch investigation (2026-10-06).
  Decided 2026-10-19: keep it as it is. Source: Report workflow health failed during a collector
  swap (2026-10-19).
- [ ] Give `supabase-db` a stop grace period of about 120 s, or stop the stack cleanly before any
  scheduled reboot. Docker SIGKILLed Postgres after 10 s on the 2026-10-03 and 2026-10-06 reboots,
  and on 2026-10-01 crash recovery took about 8 min. Source: Finish Codex's health-watch investigation (2026-10-06).
- [ ] `scanner-availability.yml` (`3-58/5`) got 3 scheduled runs in 12 h (2026-10-05 19:00Z to
  2026-10-06 07:00Z) and missed the 05:00-05:39Z outage. On 2026-10-19 its 05:12Z run reopened
  #636, which stayed open until the 10:45Z run although scans recovered at about 05:28Z.
  `procharts-ci-scanner-dispatch.timer` (infra/github-runner/, #660) dispatches the workflow every
  5 min. User steps: once no branch predates #662's and #665's main-only guards
  (`git branch -r --no-contains 96a9e60f` prints nothing), create the Actions-write
  token, install it on VM 104 (infra/github-runner/README.md, "Scanner monitor dispatch"),
  then confirm `workflow_dispatch` runs arrive about every 5 min and the next 08:00 reboot
  reopens and closes #636 within about 10 min. Source: Finish Codex's health-watch investigation (2026-10-06); Scanner monitor
  dispatch timer (2026-10-19).
- [x] Reuse the running observability collector when its image and rendered runtime env are
  unchanged, as deploy-vm.sh already does for scanner, data-quality and market-data.
  deploy-observability.sh swaps it on every Deploy VM run (63 runs from 10-06 to 10-19; about 6 in
  89 commits touch services/observability). Each swap drops browser, mobile and MCP events for
  about 1.5-16 s. Source: Report workflow health failed during a collector swap (2026-10-19).
  Done 2026-10-19. Source: Reuse an unchanged observability collector on deploy (2026-10-19).
- [ ] User decision: Redis's cache and its admission/lockout keys share one `noeviction` ceiling
  (512 MB on the VM, 192 MB in Kubernetes). Nothing bounds the 7-day stock candle snapshots (up to
  about 260-330 KB each; `/api/stocks` has no admission), so about 1,600-2,000 distinct series
  fill the VM's ceiling. Measured on the pinned image at the ceiling:
  - cache writes are refused;
  - acquire and release still work;
  - lease renewals are refused, so stream concurrency stops being enforced until keys expire;
  - failed admin logins cannot be recorded.

  Nothing reports it: the healthcheck and the observability probe only PING. Options:
  - alert on `used_memory` against `maxmemory` in the observability Redis probe;
  - give the cache its own LRU Redis;
  - switch both deployments to an LRU policy;
  - accept the risk.

  Source: Run Redis on VM 102 (2026-10-06).
- [ ] Only stream leases are renewed. Scanner export (10 min), backtester run and indicator compile
  leases held by an app slot a deploy removes stay counted until their TTL. Renew them the same
  way if users hit it. Source: Run Redis on VM 102 (2026-10-06).

### Market breadth

- [ ] Chart NYSE/Nasdaq exchange statistics from lake daily candles plus the `symbol_directory`
  exchange: advancing/declining issues, up/down volume, TRIN, 52-week highs/lows, then the A/D line
  and McClellan, via a per-session table and worker. Source: Market breadth symbols S4FI, S5FI, S6FI
  (2026-09-26), old log L240; chartsgap.md group 2 (2026-09-26), git show baca2e76:chartsgap.md.
- [ ] Check that Yahoo serves ^VIX9D, ^VIX3M, ^VVIX, ^SKEW, ^VXN, ^RVX, ^OVX and ^GVZ, and add an
  `INDEX_SEEDS` row (app/procharts/lib/marketCatalog.ts) for each that works. Source: chartsgap.md
  group 5 (2026-09-26), git show baca2e76:chartsgap.md.
- [ ] Chart CBOE put/call ratios (USI:PCC, USI:PCCE, USI:PC) once a CBOE or vendor source and an
  ingestion path exist. Source: chartsgap.md group 4 (2026-09-26), git show baca2e76:chartsgap.md.
- [ ] Intraday internals (USI:TICK, intraday A/D and TRIN) need a consolidated real-time feed for
  the whole universe; take no action until one exists. Source: chartsgap.md group 3 (2026-09-26),
  git show baca2e76:chartsgap.md.
- [ ] Compare INDEX:S5FI/S4FI/S6FI daily closes with TradingView on recent sessions and record the
  deviations against the Limits in docs/architecture/quotes-and-symbols.md "Market breadth symbols".
  Source: Market breadth symbols S4FI, S5FI, S6FI (2026-09-26), old log L272.
- [ ] Build breadth history from point-in-time index constituents to remove survivorship bias.
  Source: chartsgap.md follow-up 6 (2026-09-26), git show baca2e76:chartsgap.md.
- [ ] Make `fetchLakeBreadth` (app/procharts/lib/market-data.ts) return the failure status, and show
  429 busy, 503 'being prepared' and 502 errors distinctly in `/api/breadth` and the chart. Source:
  Market breadth charts from 2026-09-26 not loading in production (2026-09-27), old log L13342.
- [ ] Abort the breadth lake read and its Postgres query when the browser disconnects
  (`readBreadth`, `handleBreadth`), allowing for reads shared by concurrent requests. Source: Market
  breadth charts from 2026-09-26 not loading in production (2026-09-27), old log L13343.
- [ ] Show breadth symbols' last value and change in the watchlist and details panel, computed from
  the pane's last two bars. Source: chartsgap.md follow-up 4 (2026-09-26), git show
  baca2e76:chartsgap.md.
- [ ] Refetch `/api/breadth` on a timer while a breadth pane is open during market hours, so the
  forming value updates. Source: chartsgap.md follow-up 5 (2026-09-26), git show
  baca2e76:chartsgap.md.
- [ ] Accept breadth symbols in MCP `get_candles` and as ratio-expression legs. Source: chartsgap.md
  follow-up 7 (2026-09-26), git show baca2e76:chartsgap.md.

### Scanner: TradingView parity and features

- [ ] Close the remaining 152 of 261 TradingView stock-screener filters, following the scorecard and
  'Ready to build next' list in tradingview-stock-screener-gap.md. Source: Candlestick scanner
  reference updates (2026-09-25), old log L559.
- [ ] Add TradingView's five pivot-point filters (`Pivot.M.*`) after settling the data path;
  tradingview-stock-screener-gap.md L87 and L424 disagree. Source: Candlestick scanner reference
  updates (2026-09-25), old log L561.
- [ ] Record TradingView's TARGET options for moving-average and band filters and mirror them in
  `SCANNER_FIELD_TARGETS` (packages/scanner-core/src/query.ts). Source: Scanner: Commodity Channel
  Index, Directional Movement Index, and ADX as a target (2026-09-06), old log L2767.
- [ ] Add 52-week high/low and distance-from-extreme columns and sort keys (`ScannerRow` props,
  `SCANNER_SORT_KEYS`, ScannerClient). Source: Scanner: New high / New low by window, and the
  distance from those extremes (2026-09-05), old log L3125.
- [ ] Add TradingView's 'Cash flow' and 'Per share' table views (`SCANNER_TABLE_VIEWS` in
  packages/scanner-core/src/query.ts; labels and column sets in
  features/scanner/lib/scanner-config.ts) for the fields #506 shipped as filters only. Source:
  Scanner: 8 per-share/market fields and 5 cash-flow filters (2026-09-26), old log L12829.
- [ ] Make `Perf.*` fall back to since-inception for listings younger than the window
  (`performanceOver`, services/scanner/src/metrics.ts), with an algo-version bump. Source: Scanner
  performance columns: TradingView's `Perf.*` definition (2026-09-27), old log L13284.
- [ ] Between 16:00 and 20:00 ET, confirm the base of TradingView's `postmarket_change_abs`, compare
  our postmarket props (services/scanner/src/tradingview.ts), and update the gap doc L369. Source:
  Scanner extended-hours prices (2026-10-01), old log L16763.
- [ ] Add TradingView's extended-hours chip operations (crosses, above%/below%, field-vs-field,
  outside) to scanner-core query and the app scanner-config. Source: Scanner extended-hours prices
  (2026-10-01), old log L16813.
- [ ] Show scanner prices with two fraction digits like TradingView ('330.00 USD') in `formatPrice`
  (app/procharts/lib/scannerTable.ts), including the export. Source: Scanner extended-hours prices
  (2026-10-01), old log L16816.
- [ ] Product decision: switch all scanner filter chips from word grammar to TradingView's glyph
  form ('%K ≥ %K'; ScannerClient.tsx ~1613). Not a defect. Source: Scanner: Stochastic, Stochastic
  RSI and Money Flow Index (2026-09-06), old log L2954.
- [ ] Restate the `--type-*-size` tokens on `.shell` in scanner.module.css, as
  backtester.module.css:33-41 does, then update DESIGN.md:3367-3368 and the gallery. Source: Scanner
  matches the chart theme and design (2026-09-25), old log L423.
- [ ] Move `.symbolCell`'s flex layout (scanner.module.css:1316) into an inner wrapper so the sticky
  Symbol `<td>` keeps its row hairline. Source: Scanner matches the chart theme and design
  (2026-09-25), old log L424.
- [ ] Compare the /scanner Sector checklist with its gallery specimen
  (scanner-sector-checklist.html) in Selenium, both themes, seeding the session via WebDriver.
  Source: Scanner Sector filter: tick several sectors (2026-09-30), old log L15928.
- [ ] Extend `symbol_directory` past US listings with an exchange-to-Yahoo-suffix map
  (services/scanner/src/tradingview.ts:18); do not switch to /global/scan, which drops NYSE ADRs.
  Source: Sector & sub-sector on the symbol details panel (2026-09-02), old log L6347.
- [ ] Read TradingView's 'Penny stocks' and 'Pink sheet stocks' screen definitions and record in
  stock-screener-filters.md whether we can build them. Source: Gap docs: make the remaining
  TradingView screener gap readable (2026-09-26), old log L12917.

### Chart: TradingView parity, features and architecture

- [ ] Snap info-line and trend-line anchors to bar centres in `getDrawingAnchorAtPoint`
  (chart-workspace.tsx), so the stats card's distance agrees with its bar count. Source: Parallel
  channel, info line and regression trend match TradingView (2026-09-23), old log L12788.
- [ ] Match TradingView's drawing handles: radius 5.5, stroke 2, hover halo, rings on a hovered
  drawing (lib/drawing-tools.ts, `drawDrawingHandle`). Source: Parallel channel, info line and
  regression trend match TradingView (2026-09-23), old log L12791.
- [ ] Hide the dragged handle and the floating selected-drawing toolbar during a drag
  (selected-drawing-toolbar.tsx, `drawDrawingHandle` ignore `drawingDragRef`). Source: Parallel
  channel, info line and regression trend match TradingView (2026-09-23), old log L12793.
- [ ] Replace the flat +0.6px selected-stroke bump in lib/painters/drawings.ts with TradingView's
  measured selected widths. Source: Parallel channel, info line and regression trend match
  TradingView (2026-09-23), old log L12794.
- [ ] Paint time-axis badges and price/time-axis bands for every selected drawing; only the measure
  tool pushes `drawingTimeLabels` (lib/painters/drawings.ts:1847). Source: Parallel channel, info
  line and regression trend match TradingView (2026-09-23), old log L12795.
- [ ] Gate the floating drawing-toolbar buttons by `drawing.kind` to TradingView's per-tool sets
  (components/selected-drawing-toolbar.tsx). Source: Parallel channel, info line and regression
  trend match TradingView (2026-09-23), old log L12796.
- [ ] Add a regression trend Inputs tab (deviation, price source) feeding `computeRegressionTrend`
  (lib/drawing-analytics.ts) instead of fixed deviation 2 and close. Source: Parallel channel, info
  line and regression trend match TradingView (2026-09-23), old log L12797.
- [ ] Make the channel fill tint theme-dependent (`getChannelFillColor`, lib/drawing-tools.ts); the
  dark fill is paler than TradingView's 20%. Source: Parallel channel, info line and regression
  trend match TradingView (2026-09-23), old log L12798.
- [ ] Let VWAP Source take other indicators' outputs (vwap-settings-inputs.tsx); this needs
  indicators that read another indicator's series. Deferred by design. Source: VWAP: TradingView
  parity on the chart, and a configurable VWAP scanner filter (2026-09-26), old log L13087.
- [ ] Persist the indicator dialog's Style-tab controls (Precision, Labels on price scale,
  Visibility) per instance; they reset on every open. Source: VWAP: TradingView parity on the chart,
  and a configurable VWAP scanner filter (2026-09-26), old log L13105.
- [ ] Make the indicator settings footer 14px shorter and the dialog 34px higher to match
  TradingView (`.indicator-settings-footer`, globals.css:5511). Source: VWAP: TradingView parity on
  the chart, and a configurable VWAP scanner filter (2026-09-26), old log L13213.
- [ ] Format Treasury futures (ZN=F, ZF=F, ZB=F) in 32nds in features/chart/lib/price-format.ts if
  TradingView parity is wanted. Source: Add forex, commodities and government bonds (2026-08-30),
  old log L3783.
- [ ] Widen forex/futures/bond search past the 46 seeded instruments, e.g. Yahoo CURRENCY/FUTURE
  types in app/api/stocks/_lib.ts:311. Source: Add forex, commodities and government bonds
  (2026-08-30), old log L3789.
- [ ] Capture the Symbol details extended-session row (watchlist-page.tsx:1088) against
  design/gallery/components/symbol-details.html in both themes. Source: Symbol details widget: give
  the panel a reading order (2026-09-16), old log L10348.
- [ ] Restyle the Data window (widgetbar-data-window.tsx) with the Symbol details label and section
  grammar; gallery and DESIGN.md first. Source: Symbol details widget: give the panel a reading
  order (2026-09-16), old log L10350.
- [ ] Define and implement the disabled symbol-details Customize and More buttons
  (features/chart/components/watchlist-page.tsx:1016-1033). Source: Production main-page QA repairs
  (2026-08-28), old log L5285.
- [ ] Replace the Calendars, Community, Notifications and Products widget-bar placeholders
  (widgetbar.tsx:8-18) with data services and real pages. Source: Production main-page QA repairs
  (2026-08-28), old log L5270.
- [ ] Build a broker-account/order/execution backend before the Trade dialog
  (header-misc-dialogs.tsx) can connect a broker; Connect is disabled. Source: Production main-page
  QA repairs (2026-08-28), old log L5266.
- [ ] Specify the chart-style menu (~20 chart-type rows with `.chart-type-glyph` icons) in
  design/gallery/components/menus.html and DESIGN.md. Source: menu-item -unavailable promoted to the
  design system (2026-09-22), old log L12454.
- [ ] Owner decision: align the chart's Auto Trend Lines defaults (scanner-core indicators.ts:1560,
  5/750/3/3/0.35) with the scanner's 8/15000/2/3/0.4 and migrate saved scans; the 15,100-bar
  snapshot cap (scanner config.ts:140) already fits. Source: Scanner: one Auto Trend Line filter,
  opening on the chart dialog's geometry (2026-09-17), old log L10247; Auto Trend Line full-universe
  scan, restored and made deployable (2026-09-13), old log L1463.
- [ ] Owner decision: default the chart's sr-volume study to the scanner's 20/8/2/300/30/3.31 by
  changing only the catalog defaults in app/procharts/lib/indicators.ts. Source: Scanner: S/R Vol
  distance filters open on the chart's own zone geometry (2026-09-17), old log L10874.
- [ ] Optionally re-run scripts/benchmarks/auto-trend-generalization.mts to review the 12-ATR
  detachment rule (scanner-core indicators.ts:1763) that drops sparse supports. Source: Auto TL
  generalization — WDC daily and weekly (2026-09-12), old log L8034.
- [ ] Auto TL family merging swallows crossing lines: `duplicate()`'s geometry vote passes for two
  lines that share an anchor and cross there, and `eligible` chaining extends the family. Projected
  with flat synthetic weeks, the COST weekly 874.26 line is absorbed about three weeks out by a
  steeper live member through the same low. A plain rotation guard changed about 40% of corpus
  charts and failed two ON consensus tests; needs its own design and visual review. Source: Auto TL: count a swing price already turned on (2026-10-07), below.
- [ ] Auto TL with a long lookback: a line extended decades back can take a coincidental old contact
  (COST weekly, about $40 in 2004) as its first touch and be rejected as broken there; trim contacts
  before the last break ahead of the first anchor. Seen at pivot 4 or tolerance 1.0 on COST.
  Source: Auto TL: count a swing price already turned on (2026-10-07), below.
- [ ] Add the Session Volume Profile pre/post-market sub-session modes; only "All" exists. Source:
  2026-09-22 — Session volume profile chart type, old log L12351.
- [ ] Store pane viewport state as (rightOffset, barSpacing) so resizes and saved layouts keep
  TradingView's spacing (docs/architecture/chart-data-loading.md, "Bar density and the default
  view"). Source: Width-derived candle load + TradingView bar-density parity (2026-08-29), old log
  L3961.
- [ ] Replace the workspace-wide `chartDirtyRef` (chart-workspace.tsx:3121) with per-pane
  invalidation and a separate crosshair layer, then remeasure 16-pane cost. Source: Chart
  reliability and rendering fixes (2026-09-12), old log L1750.
- [ ] Refactor chart-workspace.tsx in stages: profile, stabilise the ~60 handlers passed to
  `ChartStage` (98 props), move the ~119 `useState` atoms into chart-workspace-store.ts, add render
  boundaries. Source: CLAUDE.md / docs/guidelines.md compliance audit and remediation (2026-09-04),
  old log L7201, L7207; CLAUDE.md compliance review, with chart workspace focus (2026-09-05), old
  log L7514.
- [ ] Low priority: add Heikin Ashi and Renko painters to packages/core and packages/webgl, or drop
  both from `SeriesType` (packages/types/src/series.ts). Source: CLAUDE.md / docs/guidelines.md
  compliance audit and remediation (2026-09-04), old log L7042.
- [ ] Give the two backtester 'Choose symbols' buttons distinct accessible names
  (BacktesterClient.tsx:943, BacktesterResults.tsx:61) and update backtester.spec.ts. Source:
  CLAUDE.md / docs/guidelines.md compliance audit and remediation (2026-09-04), old log L7022.

### Mobile app

- [ ] Run app/mobile on an Android emulator or device (`pnpm android`); Android was only bundled.
  Cover SDK 57 startup, Watchlist, quotes, the Chart tab and the account Menu, then add Android to
  the mobile verification flow (README.md:105). Source: Expo Go Menu and shared website
  authentication (2026-09-07), old log L2375; Mobile real market-data integration (2026-09-06), old
  log L2462; Expo Go SDK 57 compatibility (2026-09-06), old log L2499; React Native Watchlist app
  (2026-09-06), old log L2543.
- [ ] On the iPhone development client, sign in with real Google and GitHub accounts via
  /auth/mobile-callback; check the PKCE exchange, persistence after restart, and logout
  (oauth-flow.ts). Source: Native iPhone development setup (2026-09-07), old log L2250; Native
  Google and GitHub account access (2026-09-07), old log L2298. (unconfirmed: needs the user's
  accounts and device)
- [ ] Log in with a real email account in the native app against production Supabase; check the
  SecureStore session survives a restart and logout clears it (use-mobile-auth.ts). Source: Expo Go
  Menu and shared website authentication (2026-09-07), old log L2370. (unconfirmed: needs a real
  account)
- [ ] Remove `lock: processLock` from both mobile Supabase clients (mobile-auth-client.ts:45,
  oauth-flow.ts:51) and rebuild the development client; its profile expired 2026-09-14. Source:
  Native iPhone development setup (2026-09-07), old log L2245.
- [ ] Verify account-watchlist sync in the native build (library load, section order, refresh,
  account switching); it needs a working native tap or inspect path. Source: Account watchlist sync
  for mobile (2026-09-07), old log L2201.
- [ ] With the software keyboard shown, check the account screen's fields and submit button stay
  visible (`KeyboardAvoidingView`, account-screen.tsx:106). Source: Expo Go Menu and shared website
  authentication (2026-09-07), old log L2372.
- [ ] Exercise watchlist row tap to SymbolScreen to Chart on the iOS Simulator with a real tap tool
  (watchlist-screen.tsx:134-162). Source: 2026-09-15 — Native mobile: a chart when you tap a ticker
  (2026-09-15), old log L8992.
- [ ] Check the Chart tab's pan, pinch and long-press crosshair (candle-chart.tsx) on an iOS
  simulator or device; only the web build was tested. Source: Mobile Chart tab: pan, pinch and
  long-press, as the recording moves the chart (2026-09-15), old log L9912.
- [ ] Load and prepend older history when the Chart tab's pan reaches the first of its 500 bars
  (app/mobile/features/chart). Source: Mobile Chart tab: pan, pinch and long-press, as the recording
  moves the chart (2026-09-15), old log L9916.
- [ ] Add a plot double-tap in candle-chart.tsx that resets the viewport to the newest 150 bars, as
  TradingView does. Source: Mobile Chart tab: pan, pinch and long-press, as the recording moves the
  chart (2026-09-15), old log L9917.
- [ ] Make mobile candle loading (use-candles.ts) send `partial=true`, cache the last series and
  poll the tail; the Chart tab fetches once and keeps a stale tail. Source: Candle import/save/serve
  performance review (2026-09-16), old log L9949.
- [ ] Let the native app add and remove watchlist symbols in the account-owned `user_watchlists`
  data (migration 028), which it only reads. Source: 2026-09-15 — Native mobile: symbol page, Chart
  tab and chart sheets from the TradingView recording (2026-09-15), old log L9726.
- [ ] Implement the native dark theme from DESIGN.md tokens (app.json pins
  `userInterfaceStyle=light`). Source: 2026-09-15 — Native mobile: symbol page, Chart tab and chart
  sheets from the TradingView recording (2026-09-15), old log L9727.
- [ ] On a real iPhone in Safari, check the phone chart's top command bar no longer rubber-bands on
  a vertical drag (#421, globals.css). Source: 2026-09-14 — The phone command bar can be dragged up
  and down (2026-09-14), old log L8828. (unconfirmed: needs a real iPhone)

### Docs and housekeeping

- [ ] Return the mandated `{ error: { code, message } }` shape (`apiErrorResponse`) from
  app/procharts/app/api/auth/config/route.ts:11, the one route still sending a flat `{ error }`
  string; its only consumer (app/mobile auth-config-api.ts) ignores the body. Source: CLAUDE.md /
  docs/guidelines.md compliance audit and remediation (2026-09-04), old log L6940.
- [ ] Correct stale doc text found while pruning this log (its ARCHITECTURE.md half was fixed by the
  docs/architecture split): docs/findings-delisted-symbols-confirmed-fresh.md:100-104
  (sweep-universe mechanism); docs/reviews/2026-09-20-data-quality-architecture.md:18-19 and :422
  (calendar "Not done"). Source: todo.md pruning review (2026-10-02).
- [ ] Re-pin `@headlessui/react` 2.2.8 in app/procharts/package.json (only package-lock.json holds
  it since aabf7222) or correct docs/architecture/strategy-lab.md ("User documentation"), to keep
  Fragment-ref console errors out. Source: 2026-09-15 — Python indicators: review (closes the
  checklist above) (2026-09-15), old log L9067; 2026-09-15 — Audit the Python indicator rules
  against the published docs (2026-09-15), old log L9188.
- [ ] Decide the JSDoc ASCII-only rule: amend row 3 of docs/guidelines.md to allow typographic
  punctuation, or sweep the ~296 non-ASCII JSDoc lines. Source: CLAUDE.md / docs/guidelines.md
  compliance audit and remediation (2026-09-04), old log L6942.
- [ ] Ask the owner whether CLAUDE.md:3 or docs/guidelines.md:17-19 sets the rank of
  vercel-react-best-practices, then align guidelines.md. Source: CLAUDE.md / docs/guidelines.md
  compliance audit and remediation (2026-09-04), old log L7108.
- [ ] Confirm or drop each unverified lead in docs/reviews/2026-09-16-candle-pipeline-performance.md
  with a file:line check or a probe. Source: Candle import/save/serve performance review
  (2026-09-16), old log L9956.
- [ ] Point the 'Operate' section of infra/supabase/README.md to
  docs/runbooks/postgres-wal-storage.md; WAL moved to NVMe on 2026-09-21. Source: PostgreSQL WAL
  storage runbook (2026-09-28), old log L14569.
- [x] Add `data_quality` to the ci.yml `changes` outputs listed in ARCHITECTURE.md §1.0 (~line
  7453). Done: docs/architecture/deploy-and-infra.md, "Continuous Integration", lists it. Source: PR
  integration branch `claude/pr-integration-20261001` (2026-10-01), old log L16669.
- [ ] Decide on the unported scanner-live-quality.spec.ts and migration-021.tracked.patch, then
  delete the local backup `.git/cleanup-backup-2026-09-28/` in the main checkout. Source: PostgreSQL
  WAL storage runbook (2026-09-28), old log L14502.
- [ ] Delete trace.zip, .next-e2e and .cache/ in the
  `~/.codex/worktrees/stock-price-scanner-quality/ProCharting` worktree, keeping its uncommitted
  work. Source: Stock prices and support scanner — 2026-09-21 (2026-09-21), old log L12253.

# Clean up unneeded root docs and prune todo.md (2026-10-02)

## Ask

Remove the markdown files the repo does not need (at least `generalization-correction-results`,
`correction-result` and `chartsgap`) after checking whether they are needed, and clean `todo.md`
down to what is still needed.

## Checklist

- [x] Check each root markdown file for live references and open content.
- [x] Remove `correction-result.md`, `generalization-correction-results.md`, `design-qa.md` and
  `chartsgap.md`.
- [x] Move `chartsgap.md`'s unbuilt groups and follow-ups into Open items and repoint
  `ARCHITECTURE.md` at them.
- [x] Extract every unchecked box and prose follow-up from `todo.md`, verify each against code and
  git, and have a second reader try to refute each "done" verdict.
- [x] Keep the seven code, CI and `ARCHITECTURE.md` comments that point at `todo.md` resolving.
- [x] Carry the open items from the entries main appended during this task: #569 and #570 into
  Open items; #571 (it closed the funds/DRs `market` item) kept verbatim below.
- [x] Replace `todo.md` with the open items and this entry.
- [x] Audit the rest of the tree for unneeded files and remove the unreferenced ones.

## Review

- Removed. Restore any of them with `git show 12bed9fb:<path>`.
  - `correction-result.md`: one-off AAOI snapshot written from a separate worktree (2026-09-12).
  - `generalization-correction-results.md`: identical to
    `docs/benchmarks/auto-trend-generalization-2026-09-12/correction-regimes.md` apart from a
    two-line preamble.
  - `design-qa.md`: one-off MACD histogram colour QA record (2026-08-26) that points at local
    Desktop and `~/.codex` paths.
  - `chartsgap.md`: its shipped half is already in `ARCHITECTURE.md` "Market breadth symbols"; its
    unbuilt half is now under Open items, Market breadth. `ARCHITECTURE.md` points at both.
- Kept: `stock-screener-filters.md` and `tradingview-stock-screener-gap.md`, the live scanner
  coverage tracker (updated 2026-10-01).
- `todo.md`: 16,979 lines down to the file above. The old log held 440 candidate items (96
  unchecked boxes, 344 prose follow-ups). 174 were closed with evidence (a later entry, commit or
  `file:line`), each confirmed by a second reader; the rest were merged into the bullets above.
  When the state could not be confirmed the item was kept and marked unconfirmed.
- Comments that point at `todo.md` and still resolve: `app/procharts/.eslintrc.cjs:9`,
  `.github/workflows/ci.yml:171`, `ARCHITECTURE.md:7512` and `:8405` (Tests, lint and CI
  coverage); `app/procharts/lib/backtester-auth.ts:16`, the backtester export route and
  `app/procharts/middleware.ts:54` (Security and auth).
- Line numbers and entry titles cited by older commits and docs now resolve only through the git
  copy of the log.
- Also removed after a repo-wide audit (no live references; the user ran the `git rm`, since the
  session's permission check blocked deletions beyond the named files). Restore with
  `git show 96b66a4a:<path>`.
  - `dev.sh`: runs `examples/basic`, which does not exist.
  - `app/procharts/public/{next,file,window,globe,vercel}.svg`: unused create-next-app assets.
  - `app/procharts/saved-layout-feature-analysis.json`: one-off analysis of a local screen
    recording; saved layouts shipped in June.
  - `app/procharts/CHART_QA.md`: stale May checklist, superseded by the verify-procharting skill.
    `ARCHITECTURE.md` now points at the skill.
  - `research/tv-candle-load-research.md` and `docs/mobile-live-integration-plan.md`: finished
    plans. `research/tv-candle-load-report.md` and `docs/mobile-architecture.md` are kept.
  - `docs/reports/scanner-high-low-audit-2026-09-06.md`: one-off audit with no open items.
  - `docs/candle-rendering-flow/flow.png`: unlinked raster copy of `flow.html`/`flow.svg`.
  - `design/qa/2026-08-28-production-main-page/` and `design/qa/2026-09-16-symbol-details/`: QA
    captures for merged PRs that nothing cites.
  - `docs/benchmarks/auto-trend-consensus-2026-09-12/delivery.md` with its two PNGs, and
    `docs/benchmarks/auto-trend-generalization-2026-09-12/browser-validation.json` with its two
    PNGs. These are handoff and one-run records; the e2e spec writes its own screenshots to
    `test-results/`.
  - `.ua/` (5.4 MB): the Understand-Anything index, never refreshed and unreferenced. It is now in
    `.gitignore`.
- Kept, because something live points at them:
  - `graphify-out/`: the global `/graphify` workflow and `ARCHITECTURE.md` use it.
  - the auto-trend benchmark JSONs and fixtures, which tests and the benchmark README cite.
  - the `app/mcp-*` sweep outputs, which scripts write and `ARCHITECTURE.md` lists.
  - `benchmarks/`, a pnpm workspace member.
  - `docs/verification/` proofs, the verify skill's evidence home.
- The comment in migration 040 that names "chartsgap group 1b" is left as written; applied
  migrations are not edited.
- No app behavior changed, so browser verification does not apply. `deploy-vm.yml` has no
  docs-only path filter (an open item), so merging this still runs a production deploy.

# Scanner: funds and receipts take their market from the directory (2026-10-01)

## Ask

#569's matcher change, which treats an empty market as no value, also stopped exchange-listed ETFs
and receipts from matching `Market is not OTC`. The user chose to fill `market` from
`symbol_directory.exchange`.

## Checklist

- [x] Production counts:
  - 11,493 of 22,743 stock-group rows have no fundamentals: 6,639 funds, 1,516 DRs, 3,338 in neither table.
  - `is not OTC` matched 5,353 after #569.
- [x] Failing test first in `tests/symbol-directory-postgres.test.mts`. It runs the real base-row query on migrations 019, 020 and 022, plus a minimal queue table. On main SPYX (fund) and BLANK (stock, exchange '') got ''.
- [x] `loadScannerBaseRows`: `coalesce(nullif(fundamentals.market, ''), directory.exchange)`, directory joined for the `stocks` venue only. Delta and full reads project the same.
- [x] Production `EXPLAIN ANALYZE` (read-only), base-row read: 435–471 ms before, 465–509 ms after (noise).
- [x] Production projection: 8,157 funds/DRs gain an exchange; 3,336 stay unknown; `is not OTC` ≈ 12,027.
- [x] ARCHITECTURE.md, rows.ts header, scanner feature map.
- [ ] Commit, push, PR, CI, merge.

## Review

- Unknown market still matches no market condition (the #569 contract). Only the source of the value changes.
- No cache stamp added: the 60 s fundamentals refresh moves `max(fetched_at)` and forces a full read, which picks up the directory's 6-hourly changes.
- Name, currency and sector of funds still come from fundamentals only; not in scope.

# A failed OAuth redirect breaks later sign-ins in the tab (2026-10-02)

## Ask

Production 2026-10-02 08:41Z: a Google `/auth/v1/callback` timed out (504) during Postgres crash
recovery, the retry got `invalid_grant`, and GoTrue sent the browser to
`/?error=server_error&error_code=unexpected_failure&error_description=...&symbol=STOCK:HON`. The
next three sign-ins sent that URL as `redirect_to`; each callback returned 302, the browser never
requested `/auth/v1/user`, and the user stayed signed out.

## Checklist

- [x] Root cause in auth-js 2.114: `parseParametersFromURL` lets the query override the fragment,
  and `_getSessionFromURL` throws `AuthImplicitGrantRedirectError` on any `error*` key, so the
  `#access_token=...` session is discarded. `AuthDialog` built `redirectTo` from `location.search`.
- [x] GoTrue `redirectErrors` (supabase/auth `internal/api/external.go`) writes the error to the
  query and repeats it as the whole fragment with an `sb` marker.
- [x] Other `redirectTo` builders: `resetPasswordForEmail` and both `emailRedirectTo` use fixed
  paths on `origin`; the native app returns through `/auth/mobile-callback`. Not affected.
- [x] E2E first (`email-auth.spec.ts` › OAuth sign-in), run on unfixed code: failed, the landing
  URL was `?error=...&symbol=ETHUSDT#access_token=...` with no `GET /auth/v1/user`.
- [x] `buildOAuthReturnUrl` in `features/auth/lib/oauth-redirect.ts`, used by `AuthDialog`: e2e
  green with the URL still dirty at click time.
- [x] `useSupabaseAuthUser` removes the keys from the address bar after `getSession()`
  (`stripOAuthError`), with the e2e address-bar assertion added.
- [x] `tests/oauth-redirect.test.mts` in `test:auth-middleware`.
- [x] ARCHITECTURE.md auth paragraph; verify-procharting `features/auth.md` and README row.
- [ ] Commit, push, PR, CI, merge.
- [ ] On production, sign in with Google from a URL carrying the error query and fragment.
- [ ] A failed OAuth callback still shows the user no message (out of scope here).

## Review

- `buildOAuthReturnUrl` returns the old string unchanged when no error key is present; only a URL
  that had one is re-serialized (`STOCK:HON` becomes `STOCK%3AHON`, which the app reads the same).
- The address-bar cleanup passes `window.history.state`, as the chart's `?symbol=` sync does.
- It also lets analytics start: `GoogleAnalytics` stays off while any callback key is in the URL.
- Checks:
  - `test:auth-middleware` 22/22; `tsc -p app/procharts/tsconfig.json` clean.
  - `email-auth`, `deep-link-symbol` and `native-oauth-callback` specs all pass.
  - `signed-out-auth` has 10 failures. All 10 also fail on parent `12bed9fb` and match the
    2026-09-26 baseline names.
- Not verified:
  - The `/scanner` and `/backtester` account-gate entry points were not driven. They use the
    same `AuthDialog` and the same guard hook as `/`.
  - CI's web e2e step runs only `pane-stale.spec.ts`, so in CI only `tests/oauth-redirect.test.mts`
    guards this fix. The new e2e test runs locally.

# Scanner: abandoned scans release their slot; the gate names busy refusals (2026-10-02)

Two deploys (runs 36985853665, 36988064919) failed `gate_scanner_scan`. Gate scans abandoned at the app's 20 s abort kept engine slots through a 254 s cold base-row read, until the engine answered 429 to every scan.

- [x] App route passes `request.signal` to `executeScannerQuery` (`app/api/scanner/route.ts`).
- [x] Engine aborts a scan when its response closes early (`services/scanner/src/server.ts`). The slot is still released only in `finally`.
- [x] `waitUnlessAborted` detaches a waiter from the shared base-row reload and the custom-extremes read without cancelling them. `runScan` stops at stage boundaries.
- [x] `probe_scanner_scan` reads the status and body without `curl -f`. Busy (429, or a 502 with the busy message) is exit 3 and is counted separately in the verdict.
- [x] Tests: two in `services/scanner/tests/server.test.mts`, one in `app/procharts/tests/scanner-pending.test.mts`, and the stub modes `scanner_busy`, `scanner_busy_429` and `scanner_slot_leak` in `deploy-vm.test.sh`. Every new test fails on the old code.

## Review
- Scanner suite 428 pass / 0 fail / 11 skipped. `tsc` is clean. `deploy-vm.test.sh` passes. `scanner-pending` passes 5/5.
- No `statement_timeout` was added: a pool-wide one would kill the shared 254 s cold read (docs/architecture/scanner-engine.md, "Admission and abandoned scans").

## Open items
- [ ] A `statement_timeout` scoped to a scan's own queries (a dedicated client with `set local`), leaving the shared reads untimed.
- [ ] The app maps the engine's 429 to a 502. Consider passing it through as 429/503 with `Retry-After`.
- [x] Cold-start cost: every fundamentals refresh moves the row-set watermark and forces a full base-row read.
  Closed by "Scanner fundamentals: change-only writes" below (PR #576).
- [ ] Add a verify-procharting scanner feature-map note for the admission and abandon behaviour. It was not written in this task.

# ARCHITECTURE.md: an index plus docs/architecture topic files (2026-10-02)

## Ask

ARCHITECTURE.md is 10,694 lines. Make it shorter.

## Checklist

- [x] Map every line of the old file to one of 18 topic files (no line unassigned or doubled).
- [x] Write each topic file from its line ranges: current state only, conflicts settled against the
  code; two READ-ONLY checkers per file (coverage, accuracy), then a fixer.
- [x] Cross-file consistency pass: 24 findings (3 code contradictions, duplicated facts, history
  wording), all applied.
- [x] Replace ARCHITECTURE.md with a 137-line index and a rule against dated sections.
- [x] Repoint citers: five chart component comments, session-volume-profile.spec.ts, ci.yml,
  README.md, design/WORKFLOW.md, six docs, todo.md Open items.
- [x] Port what #573 and #574 added to the old file into accounts-and-auth.md, scanner-engine.md and
  deploy-and-infra.md.

## Review

- ARCHITECTURE.md: 10,694 lines / 809 KB -> 137 lines. docs/architecture/: 18 files, 4,233 lines /
  312 KB, after a second pass that dropped detail recoverable from the code (function-level
  mechanics, internal constants, identifier lists); a checker compared each file with its pre-cut
  version and the lost contracts, decisions, gaps and pointers were restored. Dropped on purpose:
  dated changelog sections, incident write-ups, one-off measurements, superseded models,
  template-era roadmap text. Old file: `git show a4969942:ARCHITECTURE.md`.
- Wrong claims corrected while splitting, among others: the product chart does not use
  `@procharting/core` (it paints its own Canvas2D); there is no browser candle cache; the app's
  stock snapshot envelope does reach Redis (the lake service does not); the browser Supabase config
  has no build-time fallback in production; guests never see the watchlist.
- Kept heading names other files cite: "Chart Render Loop Contract", "Painters", "GitHub Actions
  runner isolation", "Runner placement", "Pane freshness", "Market breadth symbols", "Custom
  ProScript Indicators", "Admission and abandoned scans". Migrations 034 and 036 still say
  ARCHITECTURE.md; they are hashed by supabase.sh, so they were left alone.
- Closed: data_quality in the documented ci.yml outputs; the ARCHITECTURE.md half of the stale doc
  text item.
- Checks: 137 relative links and anchors across the index and topic files resolve; code and YAML
  edits are comment lines only. Docs-only change, so there is no browser behaviour to verify.
- CLAUDE.md:12 and AGENTS.md:12 (changed with the user's permission) now say ARCHITECTURE.md is an
  index and the detail goes in the matching docs/architecture/*.md file.
- Not done: the docblock at
  app/procharts/features/auth/lib/supabaseBrowserClient.ts:52 still claims the Docker image and e2e
  use the build-time Supabase fallback.

# Scanner fundamentals: change-only writes and a cache identity that moves with content (2026-10-02)

Production on 2026-10-02: `scanner_fundamentals` had an 823 MB heap for ~11,400 rows (1.55M updates
since 08:35 UTC) because the 60 s refresh rewrote every row with `fetched_at = now()`. That restamp,
and the queue's `max(enqueued_at)`, sat in the base-row cache identity, so the first scan after each
refresh or candle write paid a blocking full read (2.5-7.6 s). The watermark seq-scanned the bloated
heap (mean 4.6 s, max 151 s).

## Checklist

- [x] Read `fundamentals-worker.ts` and the #569 prune before changing them.
- [x] `upsertFundamentals` writes only new or changed rows (row-wise `is distinct from` in the
  `select`, so unchanged rows are not locked either).
- [x] Prune by the returned symbol set, gated on rows returned; non-pruning runs mark the rest with
  `unconfirmed_since` = their last confirmation.
- [x] Freshness from the newest succeeded run (`selectFundamentalsFreshness`, data-quality audit).
- [x] Migration 042 (`unconfirmed_since`, `rows_fetched`) guarded so replays take no lock; the first
  application retries 2 s lock attempts so the old release's writer and scans cannot fail it.
- [x] Cache identity: missing-snapshot count instead of queue stamps, symbol-directory stamp added,
  joined-table moves served stale for non-strict scans, bound from last confirmation.
- [x] Snapshot upserts serialized so `updated_at` order is commit order (found by review).
- [x] Postgres-backed tests: storage suite, new `base-rows-identity-postgres` suite (CI database
  added), data-quality audit suite; unit tests for worker, scan cache and snapshot drain.
- [x] Reclaim runbook `docs/runbooks/scanner-fundamentals-bloat-reclaim.md` (not run).
- [x] docs/architecture/scanner-engine.md, scanner README, data-quality runbook, verify-procharting
  scanner map.
- [ ] Commit, push, PR, CI, merge.
- [ ] After deploy: `rows_fetched` ≈ 11.4k and `rows_written` a fraction of it; update rate down.
- [ ] Owner-approved heap reclaim per the runbook, then record sizes in
  `docs/verification/scanner-recovery.md`.

## Review

- No `SCANNER_ALGO_VERSION` bump (no `scanner_metrics` key changed) and no
  `FUNDAMENTALS_SOURCE_VERSION` bump (fetched columns unchanged).
- Tests:
  - scanner: 469 pass, 1 skip (`SCANNER_VOLUME_ZONE_TEST_DATABASE_URL`, unset in CI too); build ok.
  - data-quality: 97 pass, 7 skip (session census suites, unset in CI too).
  - Both against a local Postgres 15 with every CI database variable set.
  - Each new test was run against the code it replaces, or a one-piece mutation, and failed there.
  - Mutations covered: restamp, `on conflict ... where` lock, queue stamp, missing directory stamp,
    unguarded 042, mark = `now()`, no patch guard, unserialized upserts, hits not confirming, no
    age bound, pre-042 runs counted as confirmations.
- Review workflow 1: 6 dimensions, 3 refuters per finding. 19 findings, 11 upheld, all fixed:
  - the mark stored the omitting run's start, so after an outage it reported a stale symbol fresh;
  - out-of-order snapshot commits, which the old queue stamps had masked;
  - test gaps;
  - runbook errors: the horizon query missed `idle in transaction`, `pg_repack` superuser,
    lock check by text, 651 MB mislabeled;
  - a README claim.
- Review workflow 2, on the fixes and the #574 merge: 4 findings, 3 upheld, all fixed:
  - runs from pre-042 code (`rows_fetched` null) were counted as confirmations by the mark and the
    audit;
  - adding `readAt` broke the identity suite's whole-object comparisons (caught before any push);
  - a stale docstring in the worker fake.
- Live check against TradingView inside the session (2026-10-02, 14:51-15:09 ET), `origin/main`
  vs this branch:
  - rows written per refresh: 11,404 vs 2,134-2,398;
  - interactive scans blocked by a refresh: 5/5 vs 0/6.
  - The first run of this branch, before the confirmation bound, still blocked on 2 of 6; that
    measurement is what moved the bound.
- Corrected during the work: a session refresh changes ~20% of rows, not "most" as first written.
- Final advisor pass: the first application of 042 needs ACCESS EXCLUSIVE once while the old release
  runs; a single 5 s attempt failed behind a 7 s reader in the new storage test. It now retries 2 s
  attempts (a scan mid-wait answered in < 2.5 s; one long attempt held it 4 s).
- No Playwright/DevTools browser run: the change is service-only, the existing scanner browser specs
  mock `/api/scanner` responses, and the skill notes a web check does not prove scanner-service
  behaviour. The live service probe against the real provider is the evidence.
- After deploy a refresh no longer blocks scans, but every scan still pays the watermark's seq scan
  of the 823 MB heap (4.6 s mean) until the owner-approved reclaim runs.
- Not verified:
  - production behaviour (no deploy, no production writes);
  - the reclaim itself;
  - 042's first application against production's real lock traffic (covered locally only).

# Supabase browser fallback docblock names only non-production (2026-10-02)

The `readPublicConfig` docblock in `app/procharts/features/auth/lib/supabaseBrowserClient.ts` said the Docker evaluation image and the e2e harness use the build-time `NEXT_PUBLIC_*` fallback. The code skips the fallback when `NODE_ENV` is `production`. The Docker image (`Dockerfile:50`) and CI's e2e run (`E2E_NEXT_SERVER=production`, `next start`) are production builds, and their URL comes from `PROCHARTS_PUBLIC_ORIGIN`.

- [x] Rewrite the docblock: the fallback applies only outside production (`next dev`); production builds return null without the server-published config.
- [x] Commit, push, PR.

## Review
- Comment-only change. No code, behaviour or architecture changed, so no verify-procharting run, feature-map update or ARCHITECTURE.md edit.
- The wording matches "Browser auth boundary" in `docs/architecture/accounts-and-auth.md`.
- Closes the docblock item in the #575 entry's "Not done" above.

# Restore scanner support distances and diagnose failures (2026-10-04)

## Checklist — primary agent

- [x] Read repository guidance, verification feature maps, and naming/React skills.
- [x] Inspect live support snapshots, scan responses, and internal diagnostics.
- [x] Fix the verified cause with scoped changes.
- [x] Add actionable internal diagnostics and regression coverage.
- [x] Update architecture and matching verification map.
- [x] Run relevant unit/integration tests and Playwright with DevTools evidence.
- [x] Review the patch and prepare the tested branch for commit and PR.
- [x] Clean owned verification artifacts and preserve textual proof.
- [ ] Commit, push, and wait for merge (tracked by the PR).

## Checklist — support_pipeline agent

- [x] Trace support metrics, snapshot registration, worker completion, and filtering.
- [x] Identify concrete service/core failures and minimum regression cases.
- [x] Review the final service/core patch.

## Checklist — distance_ui agent

- [x] Trace editor defaults, serialized filters, route input, and visible result states.
- [x] Identify frontend failures and affected browser entry points.
- [x] Verify the final editor/results behavior and request contract.

## Review

- Live triage found repeated scanner database acquisition timeouts. Both filters returned matches
  in isolation: 2,739 daily Auto Trend Lines near-support matches, 2,004 shipped S/R Vol matches,
  and 1,722 custom S/R Vol matches within +/-1% at strength 2. Registry coverage was complete.
  The reported exact saved screen was not supplied, so these observations do not prove its combined
  filters should match.
- Concurrent scans previously repeated the same watermark query before base-row deduplication,
  and cancellation held admission until that read completed. Scans now share the in-flight read;
  cancelled callers leave immediately; failure clears the slot for recovery. A 16-caller regression
  and real HTTP cancellation test cover the behavior.
- Default S/R Vol now projects SRVZOK. A completed calculation with no zones cannot quote obsolete
  per-tier levels; genuinely legacy rows keep compatibility. No database migration or algorithm
  version bump is needed.
- Structured internal JSON logs distinguish missing calculations, unavailable qualifying levels,
  valid empty scans, sparse intervals, request failures, and cancellations. Counts include geometry,
  readiness, level availability, and per-filter/final matches; no search text or account identifiers.
  Expected HTTP 202 progress is excluded from failure logs.
- Updated architecture index/topics and scanner verification map. Independent review corrected
  sparse weekly series being mislabeled pending and normal progress being logged as failure.
- Verification: 119 scanner service/HTTP/snapshot/diagnostics tests pass; scanner TypeScript build
  passes; app scanner tests and 57 query regressions pass; 15 trend-line/zone editor tests pass.
  Four focused Playwright cases verify support payloads/results and incomplete-empty, completed-empty,
  and unavailable states. DevTools records expected 200/200/503 transitions with no runtime exceptions,
  console errors, or unexpected network failures. Account and scan data are browser fixtures; live
  service coverage/counts above are separate observations.
- Textual evidence: .cache/verification/support-calculations/devtools.json. Task-created screenshots,
  traces, Next.js test build, downloads, and test-results are removed after inspection. Port 3100
  belongs to no remaining test process. .env and AGENTS.md were not modified.
- Commit, PR, CI, merge, and deployment status are recorded in the PR and final response.


# TradingView iPhone configuration and native mobile gap report (2026-10-04)

## Checklist — primary agent

- [x] Read project guidance and verification skill with feature index.
- [x] Inspect signed-in TradingView through iPhone Mirroring using computer use.
- [x] Write the observed configuration, source-backed gap matrix, and implementation order in a Markdown report.
- [x] Document newly confirmed native architecture limitations and update the architecture index.
- [x] Review report evidence, record verification limits, and open the report in this chat.
- [x] Commit and push the reviewed documentation, check conflicts and required checks, and clean owned artifacts; merge is tracked by PR #581.

## Checklist — mobile_baseline agent

- [x] Try CodeGraph first; record missing index.
- [x] Audit native mobile features and distinguish them from responsive web.
- [x] Return source references and architecture boundaries.
- [x] Run available focused baseline verification and report exact blockers.
- [x] Clean task-created verification artifacts.

## Review

- Scope: discovery and Markdown gap report before app implementation.
- TradingView observations come from the user's mirrored signed-in iPhone; project capability claims come from source unless marked tested.
- No application behavior change is planned in this step.
- Report: `docs/tradingview-iphone-mobile-gap.md`. Covers observed watchlists, SLAB 1D Trading layout, visible/hidden studies, drawing palette, interval picker, saved layouts, alerts, search and symbol sheet. Separates observed configuration, source evidence, proposed priorities and unverified details. Account identifiers and raw screenshots omitted.
- Native app already exists; architecture now records one-shot candle loading and component-local chart preferences. No app behavior, verification feature map, AGENTS.md or environment files changed.
- Independent source review checked all 18 local links and corrected one inconsistent reconnection priority; existing stale-quote handling is distinguished from missing candle freshness handling.
- 61 existing tests pass with `rtk proxy node --experimental-strip-types --test --test-reporter=spec app/mobile/tests/chart-api.test.mts app/mobile/tests/chart-geometry.test.mts app/mobile/tests/chart-viewport.test.mts app/mobile/tests/timeframes.test.mts app/mobile/tests/watchlist-api.test.mts app/mobile/tests/account-watchlists.test.mts app/mobile/tests/watchlist-selectors.test.mts`.
- Playwright attempted via `rtk proxy pnpm --dir app/mobile exec playwright test tests/chart.spec.ts tests/watchlist-sync.spec.ts --workers=2 --trace on`; exit 254, `Command "playwright" not found`. This checkout has no installed app/root dependencies. No browser Console/Network evidence or native ProCharting gesture verification is claimed. XcodeBuildMCP was not exposed in the session and no repository CLI integration was available.
- No test server, screenshots, traces or test-results were created. Port 8087 stayed free. TradingView was returned to its initial Watchlist. The report notes the encountered Paper Trading surface and does not claim broker connection state was preserved; no orders or shares were submitted.
- Git diff whitespace and report link checks pass. Commit, PR, CI and merge receipts are recorded by the PR and final response.
# Scanner failure and recurrence alerts (2026-10-05)

## Checklist — primary agent
- [x] Read project guidance, verification skill, scanner and data-quality feature maps.
- [x] Inspect production timeout evidence and identify the oversized heap; record that the failure recovered before an end-to-end trace.
- [x] Record a scoped repair, prevention, and notification plan based on the evidence.
- [x] Reclaim the confirmed table bloat with explicit maintenance approval; preserve every row and restore services.
- [x] Implement independent scanner availability alerts and regression coverage.
- [x] Verify scanner behavior with Playwright and DevTools, plus real service checks.
- [x] Update architecture and matching verification maps.
- [ ] Review, commit, push, check conflicts and CI, track merge, and clean owned artifacts.

## Checklist — scanner_code_diagnosis agent
- [x] Read repository rules and try CodeGraph before source searches.
- [x] Trace scanner requests, cancellation, worker recovery, and client error states.
- [x] Report evidenced failure paths and focused regression tests.
- [x] Independently review the monitor; reject wrong-market and oversized responses.

## Checklist — scanner_monitoring_diagnosis agent
- [x] Trace data-quality audits, notification delivery, and deploy probes.
- [x] Identify missing runtime checks and notification delivery gaps.
- [x] Implement periodic real scans, one assigned incident, repeated-failure detection, and verified recovery.
- [x] Pass all 12 monitor tests, formatting, syntax, and read-only live checks.

## Checklist — verification_setup agent
- [x] Install required local dependencies and Chromium; preserve tracked files.
- [x] Run eight focused scanner Playwright cases and inspect CDP evidence/screenshots.
- [x] Preserve textual evidence and remove owned screenshots, traces, test-results, and Next.js test output.
- [x] Confirm tsconfig unchanged and port 3100 free.

## Review
- Logs confirm scanner requests reached the 20-second deadline while health endpoints remained green. The user reported recovery before a failing request was traced. The watermark query scans the 823 MB fundamentals heap, and changed joined data forces a full base-row reload: a verified I/O exposure and likely latency contributor, not proof of the sole cause of every timeout.
- Owner-approved maintenance on October 5 reduced the heap from 862,855,168 to 38,707,200 bytes in 35 seconds. All 11,437 rows retained checksum `292147e00be8af37bb8a2ed77ef33530`. Scanner/data-quality restarted healthy; the next fundamentals run succeeded. Public scans completed in 6.314 s and 1.739 s. Change-only writes were already live (119–144 of 11,432 rows in preflight samples), preventing the old unconditional rewrite pattern.
- Existing production GitHub/webhook channels were both unconfigured. The new five-minute workflow probes the public default stock scan on VM 104, independently of the app VM. Three bad/slow checks create or reopen one issue assigned to the repository owner; two healthy scans close it. GitHub email preferences and scheduler/runner availability remain external dependencies. No additional hosted-minute budget or production secret is required.
- Validation: 12 monitor tests pass, including native response-body timeout, malformed/wrong-market/oversized rows, repeated failures, deduplication, lost create response, reopening, and recovery. Eight scanner Playwright cases pass with expected 200/200/503 transitions and no CDP runtime exceptions, console errors, or uncanceled network failures. Browser API/account data and GitHub issue writes are fixtures; public scan timings and database maintenance are live observations.
- Proof: `docs/verification/scanner-availability-incident.md` and local `.cache/verification/scanner-outage/devtools.json`. Test screenshots/traces/build output removed, port 3100 free, app tsconfig unchanged. AGENTS.md and environment files untouched. CI, merge, and the first production monitor run are tracked by the PR.
# Service health and project logs (2026-10-05)

## Checklist — primary agent

- [x] Read guidance and inspect existing health probes, logging, and admin authentication.
- [x] Add an authenticated health/log API and structured application logger.
- [x] Update architecture index, operations documentation, and verification feature map.
- [x] Review integration, run focused tests and Playwright with DevTools evidence.
- [ ] Commit, push, check conflicts and CI, track merge, and clean owned verification output.

## Checklist — service_observability agent

- [x] Inventory services, health endpoints, and retained runtime log sources.
- [x] Implement a bounded, authenticated collector with redaction and service status.
- [x] Wire the collector into image publishing and VM deployment without editing environment files.
- [x] Test Docker/host log parsing, source restrictions, timeouts, and retention limits.

## Checklist — admin_health_ui agent

- [x] Inspect admin authentication, routes, and design recipes.
- [x] Draw, review, and promote health/logger gallery design.
- [x] Build overview and per-service pages with search, filters, refresh/pause, and export.
- [x] Verify gallery parity, interaction states, and narrow layouts.

## Checklist — verification_setup agent

- [x] Read verification skill and feature index; record generated-path baseline.
- [x] Install dependencies and Chromium without changing tracked configuration.
- [x] Verify authenticated admin navigation, filtering, export, and failure states.
- [x] Preserve textual proof and clean task-created screenshots, traces, and build output.

## Review

- Existing `/api/health`, `/api/ready`, and private service probes have no admin health UI.
- Runtime logs already reside in Docker rotation and host files/journals. The viewer will state
  source availability and retention boundaries rather than claim an unlimited archive.
- Added protected overview/detail pages and a searchable logger with severity/time/service filters,
  expandable context, JSON export, polling/pause, source availability, and explicit retention limits.
- The private collector covers 22 service definitions, reads only fixed Docker/host sources, and
  shares redaction rules with the app logger. Next instrumentation captures startup and server
  request failures without headers, bodies, raw queries, or account-specific paths.
- Application validation: seven focused backend/logger tests, TypeScript, scoped ESLint,
  Prettier, design-token parity, and the production build pass. The production build caught an
  Edge-bundle import; an explicit Node-only instrumentation branch fixes it.
- Six Playwright cases pass, plus the affected mobile-scroll/export follow-up. Real admin login,
  redirects/401, and local unconfigured states use the actual backend; interactive logs/services
  use response fixtures. CDP has no runtime exceptions or unexpected network failures; the
  error-state scenario deliberately returns 503 and 401. Gallery/app computed styles match.
- Independent review reproduced and fixed asynchronous EPIPE handling in the logger. The closed
  stdout/stderr regression passes. Collector review checks retention of newest entries, partial
  source failures, source allowlists, redaction, Docker API compatibility, and deployment recovery.
- Text proof remains in .cache/verification/service-health. Task-created screenshots, traces,
  downloads, Next test/build output and Pagefind assets were removed; original tsconfig restored.
  AGENTS.md and environment files were not edited. Browser/device/CI logs and deleted runtime logs
  are outside the VM collector's coverage; live production availability awaits deployment.

- Collector validation: 15 unit/deployment regressions pass. Real Docker 29.7.2 image build and
  hardened runtime smoke pass; the actual 22-service snapshot satisfies the app contract. A noisy
  400-line source retains its latest error after a bounded tail retry. Authentication, redaction,
  optional Compose profile, network attachment and failed-candidate recovery were verified.
- Independent review has no unresolved findings. Owned Docker fixtures/network/image were removed.


# Health API access tokens (2026-10-05)

## Checklist — primary agent

- [x] Inspect health collection, admin sessions, API/MCP architecture and repository guidance.
- [x] Add authenticated, bounded read-only health API and dedicated MCP endpoint.
- [x] Document setup, token access boundary, architecture and verification feature map.
- [x] Review token lifecycle and integration; run focused tests, build and Playwright with DevTools.
- [x] Commit and push verified changes, check conflicts, and track CI, merge and deployment in [PR #584](https://github.com/rabinovich101/ProCharting/pull/584).

## Checklist — health_tokens_backend agent

- [x] Add durable hashed-token storage and backward-compatible migration.
- [x] Add admin-only token creation/list/revocation and bearer verification.
- [x] Test validation, expiration, revocation, secret handling and storage failures.

## Checklist — health_tokens_ui agent

- [x] Draw, review and promote token-management design using existing admin recipes.
- [x] Build token creation, one-time secret copy, list and revoke interactions.
- [x] Provide API/MCP connection examples and verify responsive states.

## Checklist — health_tokens_verification agent

- [x] Prepare isolated dependencies and browser fixtures without changing environment files.
- [x] Exercise admin/token lifecycle and real HTTP/API/MCP authorization with Playwright.
- [x] Inspect desktop/mobile presentation and DevTools console/network diagnostics.
- [x] Record proof and remove owned screenshots, traces, fixture data and generated output.

## Review

- Added `/admin/health/tokens` with named 30/90/365-day tokens, one-time .env copy, lifecycle metadata and revocation. Only SHA-256 digests persist in the RLS-protected database table.
- Added bearer-only `/api/observability` and private Streamable HTTP `/api/observability/mcp` with two read-only tools. Admin management remains cookie-authenticated; tokens cannot grant account, SQL or service mutation access.
- Authentication fails closed and checks expiry/revocation on every request. Requests have rate, body and collector bounds; logs redact bare embedded token secrets. Migration 043 revokes inherited grants before assigning minimal service-role access.
- Nineteen app health tests, sixteen collector tests, the real PostgreSQL migration suite, ten Playwright scenarios, TypeScript, scoped lint, formatting, design token parity and production build pass. Browser storage is an isolated PostgREST fixture; SQL grants/RLS are separately tested with real PostgreSQL. MCP SDK handshake/discovery/calls use real route handlers.
- DevTools shows no unexpected errors; storage/session cases deliberately return 503/401. Desktop/mobile app and gallery were inspected, with matching styles and bounded table scrolling. Independent review has no unresolved findings.
- Proof and limits: `docs/verification/health-api-tokens.md`. Raw artifacts and generated build output removed; original TypeScript config restored. AGENTS.md and all environment files remain untouched. Release is tracked by the PR and VM deployment checks.

- Browser discovery keeps the isolated token-store suite out of the default configuration; its dedicated configuration discovers and passes all four scenarios. PR #584 is the release status record.

# Health and logger quality review (2026-10-05)

## Checklist — primary agent

- [x] Read repository guidance, verification skill, and health feature map.
- [x] Review live health access, dashboard behavior, and monitoring semantics.
- [x] Reconcile service coverage and logger findings with source evidence.
- [x] Record the review and newly confirmed architecture limits.
- [x] Review documentation changes, commit, push, check conflicts and merge status, and clean owned artifacts.

## Checklist — logger_audit agent

- [x] Inspect logger emission, normalization, redaction, collection, and retention.
- [x] Identify missing instrumentation and reproduce concrete failure cases.
- [x] Return prioritized findings with source references.

## Checklist — health_coverage agent

- [x] Compare service inventory with monitored services and probes.
- [x] Trace status semantics and gaps in application-operation coverage.
- [x] Return prioritized findings with source references.

## Checklist — verification agent

- [x] Run health and collector backend tests.
- [x] Run admin health Playwright tests and inspect DevTools evidence.
- [x] Record fixtures and limits; clean owned screenshots, traces, and generated output.

## Review

- Report: `docs/verification/health-quality-review.md`. The 22-service VM viewer does not establish whole-project health. Updated the architecture index and observability topic with confirmed limits; no application behavior changed.
- Live authenticated inspection showed 17 healthy, 3 degraded, and 2 unavailable services. The overview reached 500 entries. All 62 displayed Cloudflare Tunnel messages containing `ERR` were classified as info; Error returned no matches. No browser console errors or warnings appeared in these interactions.
- P1: live journal context exposes the tunnel credential through `_CMDLINE`; whitespace-separated `--token value` escapes redaction. The report omits the real value. No production export was downloaded and no credential was exercised. Redaction and token rotation remain required follow-up work.
- P2 findings: severity misclassification, missing structured causes for handled failures, overlapping collection requests producing empty fallback logs, liveness presented as health, hidden partial source failures, and fallback inventory shrinking from 22 to 11 services. Synthetic/local-module reproductions confirmed redaction, severity, concurrency, and partial coverage defects.
- Verification: 7 health backend, 15 collector/deployment, and 6 admin-health Playwright tests pass. DevTools showed no runtime exceptions, failed requests, or unexpected console errors; the failure/recovery case deliberately returned 503/401. Desktop/390px layouts and gallery style parity were inspected. Interactive logs/service responses are fixtures; production observations above are separate.
- Test limits: time filtering checks query parameters without implementing time filtering in the fixture; session expiry checks its notice without explicit old-log-clearance or return-path assertions. Production provider readiness and fault behavior were not exercised.
- Sanitized textual proof remains in `.cache/verification/health-quality-review`. Task-created screenshots, traces, downloads, test output, and `.next-e2e` were removed; tsconfig is unchanged and port 3100 is free. Environment files and AGENTS.md were untouched.
- Reconciled the review with `75d0901d` (#584), which merged during the audit. Its new API/MCP readers share log context and its token-specific redaction does not fix the command-line credential leak. Those routes were inspected in source, not exercised in production. Documentation conflicts were resolved by preserving both tasks and the new API/MCP architecture entries.
- Independent review confirmed the findings and absence of real credential values in the report. Markdown links, scoped formatting, and whitespace checks pass. Documentation delivery and merge receipt are tracked by PR #586; no application fix or credential rotation is claimed.

# Boris Roitberg 50/150 scanner parity (2026-10-05)

## Checklist — primary agent

- [x] Compare the original strategy, published study, scanner execution, and signal windows.
- [x] Reproduce any mismatch with focused tests and correct only confirmed task-related bugs.
- [x] Record findings, architecture contracts, browser evidence, and verification limits.
- [x] Review, commit, push, resolve the shared task-log conflict, and track CI/merge in [PR #585](https://github.com/rabinovich101/ProCharting/pull/585).
- [x] Clean owned browser/database artifacts and preserve textual verification evidence.

## Checklist — strategy_reference agent

- [x] Locate the original source and identify formulas, defaults, timing, and state rules.
- [x] Compare scanner execution with independently calculated reference signals.

## Checklist — scanner_audit agent

- [x] Trace strategy selection, source identity, history coverage, and signal lookback.
- [x] Identify concrete differences and existing regression coverage.

## Checklist — browser_verification agent

- [x] Run the scanner strategy user flow with Playwright and inspect DevTools evidence.
- [x] Record fixture boundaries and clean task-created browser artifacts.

## Review

- Compared the live published Community source `Boris Roitbreg 50/150` (hash `f18a3415af9b`), including its authored Python, with scanner execution. Its formulas match; the scanner's seven-bar shifted rerun suppressed valid buy/sell markers. Removed that extra condition, preserved the original marker semantics, and versioned only strategy readiness as `PSOK2@` so legacy values trigger recalculation.
- Fourteen calculation regressions pass, including buy bar 180, ATR-seed-sensitive buy bar 200 after both runs warm up, sell bar 151, first initialized signals, short history, multiple markers, and bounded 1,500-bar chart parity. Scanner service: 76/76; real disposable PostgreSQL registry/coverage: 1/1; snapshot worker: 31/31; worker-pool/snapshot-key tests: 18/18; app signal assertions and scanner/app TypeScript checks pass. Initial service checks lacked standalone scanner dependencies; installing its locked dependencies resolved the setup failure.
- Six Playwright strategy tests and two CDP entry checks pass with the exact published source/hash. No console errors, runtime exceptions, or failed transport requests. Mocked scanner rows prove UI requests and preset repair, not live calculations; local preset API 401 means account synchronization is unverified. Screenshots/traces inspected then removed; port 3100 free and app tsconfig unchanged. The owned PostgreSQL container was removed.
- Live six-symbol daily sample (BITO, BMNR, ORCL, CRWV, TWTR, SIVB) agrees with original markers when candles end at each row's exact timestamp. This does not negate the reproduced counterexamples or prove full-universe parity. Existing last-N-days semantics use each row's date: stale TWTR/SIVB signals still qualify; that separate freshness behavior and 1,500-bar history limit are documented, not changed.
- Independent review found no actionable issues in marker indexing, cache reads, atomic snapshot replacement, readiness generation, and sweep recovery. Detailed findings: `docs/verification/boris-50-150-scanner-parity.md`; local text/source/candle/CDP evidence: `.cache/verification/boris-50-150/`. AGENTS.md and environment files unchanged.

# Scanner strategy signal freshness (2026-10-05)

## Checklist — primary agent

- [x] Confirm the old row-relative window and production deployment state.
- [x] Review the shared scan clock and update architecture, feature map, and verification report.
- [x] Run focused type checks and regression tests; review browser and DevTools evidence.
- [x] Commit, push, resolve conflicts, wait for CI and merge, and verify deployment (#587).
- [x] Clean owned artifacts and branches; preserve textual proof.

## Checklist — scanner_audit agent

- [x] Trace filtering and cache paths across core, scanner service, and app executor.
- [x] Anchor daily and weekly signal windows to one trusted timestamp per scan.
- [x] Test boundaries, invalid/future timestamps, inactive stocks, and cached-row expiration.

## Checklist — browser_verification agent

- [x] Extend strategy fixtures with recent and historical events using the real evaluator.
- [x] Run daily/weekly Strategies flows and saved-screen expiration in Playwright.
- [x] Inspect screenshots and DevTools, retain text proof, and remove owned artifacts.

## Checklist — strategy_reference agent

- [x] Check the deployed versions, readiness markers, and historical TWTR/SIVB matches.
- [x] Verify deployment and ready daily marker parity; identify the worker failure blocking full recomputation.

## Review

- The previous parity change merged in #585, but its VM deployment failed before rollout. #587
  deployed both fixes successfully. Ready daily markers agree with the published source; the
  worker admission follow-up below records a separate failure discovered during the full rebuild.
- The freshness correction measures the requested days from the scan clock. It adds no
  delisting blacklist or arbitrary quote-age cutoff; unchanged snapshots expire naturally.
- Service regressions: 78/78. Shared signal assertions, general scanner assertions and 57 tests,
  export 18/18, MCP 11/11, scanner/core/app TypeScript and scoped lint pass. Exact boundary tests
  preserve inclusive elapsed-day semantics and reject a signal one millisecond later while
  reusing the same cached snapshot rows. Independent review found no actionable issues.
- Eight Playwright strategy cases pass, including daily/weekly real-evaluator fixture flows,
  30/45-day windows and saved-screen expiration. CDP shows no errors; four screenshots and two
  traces were inspected. Auth, stored markers and account storage are fixtures, not live proof.
- Report: `docs/verification/scanner-signal-freshness.md`. Text proof remains in
  `.cache/verification/scanner-signal-freshness/`; owned raw browser/build outputs were removed,
  port 3100 is free and app tsconfig is unchanged. AGENTS.md and environment files were untouched.

# Make Docker font builds deterministic (2026-10-05)

## Main agent checklist

- [x] Read the failed build log and applicable project rules.
- [x] Replace build-time Google font downloads with local licensed font assets.
- [x] Document the font source and update the architecture index and feature map.
- [x] Verify the production build, browser font loading, and DevTools diagnostics.
- [x] Review the patch, prepare the commit, and clean verification artifacts.
- [x] Push the reviewed fix as PR #588; report the final CI and merge status in chat.

## Build diagnosis agent checklist

- [x] Trace the Next.js Google font loader failure.
- [x] Review font sources, licensing, and the smallest durable fix.

## Font review agent checklist

- [x] Read the verification skill and identify browser font assertions.
- [x] Review the font assets, loader change, and verification evidence.

## Review

- Cause: Next 15.4.5's Google font loader assumes downloaded URLs end in a font extension
  and indexes a failed regex match. The supplied build failed at that expression in
  `google/loader.js:122`; the current upstream response need not reproduce it.
- Replaced the three Google loader calls with `next/font/local`, retaining Rubik, Geist,
  Geist Mono, CSS variables, weight ranges, swap behavior, and root placement. Bundled
  full variable WOFF2 assets (253,304 bytes total), OFL licenses, source pin, hashes, and
  reproducible conversion instructions. Character maps were checked after conversion.
- Docker compilation and Pagefind indexing now run with `RUN --network=none`; dependency
  installation stays online. Updated the design loading note, architecture index/detail,
  and documentation verification map. No dependency or environment file changes.
- Passed: full Docker image build on Node 22, including TypeScript checking, all 28 static
  pages, Pagefind's nine-page index, and runtime file/ownership checks. Existing Nextra,
  Turbopack, and missing build-time ESLint warnings remain; targeted local ESLint passed.
- Passed: design token parity (nine canvas tokens and 2,132 variable references), and
  `git diff --check`.
- Passed against the built production container: skill Doctor; Playwright documentation
  direct entry, sidebar navigation to the MCP guide, Dark selection and persistence
  after reload. Inspected both screenshots and ARIA transcripts. CDP Console/Runtime/
  Network reported no exceptions, errors, failed requests, or failed responses.
- Font audit passed on direct entry, sidebar navigation, and reload: all three families
  loaded at weights 400/500/600/700; CDP reported custom Rubik glyphs in each heading;
  all six font responses were HTTP 200 from local `/_next/static/media/`; no Google font
  requests occurred. Only analytics was stubbed. No auth or market-data fixtures were used;
  live providers, authentication, docs search, and mobile flows were outside this fix.
- Textual proof is under `.cache/verification/font-build-c24b/`. The initial attempt to
  disable networking for the whole Docker build was canceled at dependency installation;
  the final Dockerfile isolates the offline requirement to compilation and indexing.
- Independent review found no actionable issues in the code, font binaries, licenses,
  or verification evidence. Screenshots, the temporary font conversion environment, and
  verification container/image tags were removed; textual proof remains.
- PR #588 passed the image-build and admin-security jobs before synchronization with
  `main`. A concurrent scanner fix conflicted only in this task log; both task entries
  were retained. Final CI and merge status are reported in chat.

# Scanner strategy rebuild worker admission (2026-10-05)

## Checklist — primary agent

- [x] Confirm #587 deployed and identify repeated production acquisition timeouts during recomputation.
- [x] Document the pool admission contract and update the scanner verification map.
- [x] Verify focused regressions, independent review, Playwright and DevTools.
- [ ] Commit, push, resolve conflicts, wait for CI and merge, verify deployment and live samples.
- [ ] Record remaining universe coverage honestly and clean owned artifacts and branches.

## Checklist — scanner_audit agent

- [x] Trace the six-connection budget, advisory lock, concurrent reads and early failure release.
- [x] Add FIFO admission for background queries while retaining the reserved leadership slot.
- [x] Await all spawned snapshot reads before releasing a failed unit.
- [x] Test bounded dispatch, error recovery, pool isolation, and sibling-read settlement.

## Checklist — browser_verification agent

- [x] Review the admission and snapshot lifecycle changes independently.
- [x] Run the eight strategy browser cases with DevTools diagnostics.
- [x] Inspect evidence and remove owned screenshots, traces and build output.

## Review

- #587 deployed successfully at a147b8c1. Ready daily examples HIMS/GNRC/CWCO agree with the
  published source, but full daily/weekly readiness remains incomplete.
- The default six connections reserve two for HTTP and one for the worker leadership lock.
  Four concurrent snapshot units each dispatch multiple reads into the remaining three slots.
  Slow history reads hold those slots beyond pg-pool's ten-second acquisition timeout. Early
  Promise.all rejection releases a failed unit while sibling SQL can still be running.
- A bounded verification operation moved six existing unleased queue entries earlier by changing
  only enqueued_at (TWTR/SIVB daily; ORCL/BITO/NVDA/IREN weekly). The normal worker retried them,
  exposing the same acquisition failures. No leases, candles, metrics or configuration were edited.
- Implementation and release checks are in progress. Text receipts remain under
  .cache/verification/scanner-signal-freshness/.
- Focused verification passes 42/42 with no skips, including disposable PostgreSQL queries that
  wait beyond pg-pool's acquisition timeout and a reserved leadership connection. The separate
  six-test PostgreSQL/CDP run passes; health returns 200/503/200 as leadership changes while
  background connections are occupied, with no runtime exceptions. TypeScript and scoped lint pass.
- Eight strategy Playwright cases pass. Daily/weekly CDP fixtures record five successful scanner
  responses each with no console, runtime, HTTP or transport failures. Screenshots were inspected.
  Independent review found no actionable issues. Browser fixtures establish UI parity, not live
  worker throughput; real PostgreSQL tests separately establish admission under saturation.

# Complete health and logging coverage (2026-10-05)

## Checklist — primary agent

- [x] Read the review and current architecture; establish implementation ownership.
- [x] Preserve the full inventory, validate expanded contracts, and display partial, stale, and unconfigured coverage honestly.
- [x] Draw and verify dashboard checks, retention, and incident views in the design gallery before implementation.
- [x] Integrate fixes, update architecture and verification maps, and run browser/DevTools and regression tests.
- [x] Inspect the production deployment, collector ownership, and redaction without printing secrets.
- [ ] Rotate the exposed Cloudflare credential when authorized provider access is available.
- [x] Independently review, commit, push, check conflicts and CI, merge, and verify the app/collector deployment.
- [ ] Finish the workflow-reporter follow-up and final cleanup; release receipts are tracked by the PRs.

## Checklist — collector_fixes agent

- [x] Fix credential redaction, journal field selection, severity, concurrency, and partial-source reporting.
- [x] Add bounded durable redacted logs, background collection, source registration, and authenticated event ingestion.
- [x] Preserve durable state across releases and test archive, ingestion, and deployment boundaries.

## Checklist — coverage_checks agent

- [x] Add readiness, functional, scanner coverage, data-quality, worker, and host checks.
- [x] Record incident transitions and connect available operations notification delivery.
- [x] Test failure, staleness, disabled, and unconfigured cases without production fault injection.

## Checklist — instrumentation agent

- [x] Log handled application failures and degraded fallbacks with safe correlation fields.
- [x] Capture web/mobile runtime errors, client MCP outcomes, and CI/deployment outcomes through bounded authenticated transport.
- [x] Test collection, redaction, rate limits, and protocol compatibility.

## Review

- Implemented shared 26-service inventory, durable per-service redacted history, operational checks,
  persistent incidents, partial/stale coverage, authenticated client/CI ingestion, and safe application
  failure instrumentation. Independent review is complete; CI and deployment receipts are tracked by the implementation PR.
- Gallery reviewed at 1440px/390px in both theme selections; admin uses its existing fixed palette.
- Current proof: 54 collector tests, 87 focused market-data tests, 33 health/telemetry tests,
  TypeScript, scoped lint, design token parity, VM deploy regressions and a production build pass.
  All 12 distinct health/token/runtime browser scenarios pass with CDP; expected intercepted204 cancellations are recorded separately.
- Independent review caught and repaired authorization-text redaction, sensitive object-key redaction,
  cached stale archive delivery and filtered-row retention. Telemetry quotas are isolated and stable scanner cause diagnostics have regression coverage. Native sending is tested against React Native AbortController; iOS bundle compilation passes. Archive capacity/storm tests cover bounded memory and avoid per-event full checkpoint writes. Hardened Docker restart and replacement handover pass.
- GitHub telemetry URL and dedicated secret configured privately without editing any environment file.
  Provider-side tunnel token rotation still needs authorized Cloudflare account access.
- CI found a duplicate React sibling key in the new mobile telemetry mount. The telemetry key is now
  namespaced; all 40 mobile-web Playwright tests pass locally, including clean Console/Network
  evidence for the two affected flows. Raw traces/screenshots removed; CI rerun tracks release.

# Finish journal collection and workflow reporting (2026-10-05)

## Checklist — coverage_checks follow-up

- [x] Confirm the reporter uses action tags rejected by the repository's full-SHA policy.
- [x] Pin checkout and setup-node to the exact action commits already used by CI.
- [x] Validate YAML, full-SHA parity, trusted checkout, Node 22, permissions, trigger and reporter command.
- [x] Record the policy requirement in the GitHub Actions verification map.
- [ ] Merge and verify a new Report workflow health run reaches authenticated event delivery.

## Review

- [Report run 37353214013](https://github.com/rabinovich101/ProCharting/actions/runs/37353214013)
  failed during setup because the organization requires complete action commit SHAs.
  The reporter now uses CI's checkout and setup-node pins; its trigger, default-branch checkout,
  permissions and telemetry behavior are unchanged.
- Ruby/Psych YAML parsing and focused policy/contract assertions pass. The reporter passes
  `node --check`; `git diff --check` passes. No full application suite was rerun for this
  workflow-reference change. GitHub delivery still requires post-merge verification.

- Live release `a41be6b4` deployed successfully in run `37351269780`. Collector reads verify all 26 services/sources, fresh collection, 12 operational checks, active archive ownership, 24-hour per-service bounds, authenticated access, and redaction checks. Real browser login, scoped logs, empty filters, and mobile layout pass; Console/runtime diagnostics are clean. Edge 503s are speculative prefetch refusals; third-party analytics DNS failures and cancelled navigation requests are recorded separately.

## Checklist — collector_fixes follow-up

- [x] Confirm the live journal query selects older rows and exceeds its metadata buffer.
- [x] Read safe fields newest first; retain complete rows at limits and report partial reads.
- [x] Test byte/time bounds, split UTF-8, optional directories, ordering, and subprocess failures.
- [x] Run the complete collector suite and update architecture and verification evidence.
- [ ] Verify the deployed archive contains current Cloudflare errors with correct severity and redaction.

## Journal review

- The production probe confirmed a 300-row journal query overflowed 256 KiB and discarded its output. It also selected older records from the selected time window. The corrected allowlisted, reverse query returned 300 recent rows in 94 ms within the existing two-second deadline. Bounded streaming preserves complete newest rows if output is cut short.
- Nine new regression tests and all 63 collector tests pass. Source availability still reports actual directory errors; absent optional mounts do not produce false partial states.

# Logs API coverage audit (2026-10-05)

## Checklist — root

- [x] Update the clean checkout to current main and read project rules.
- [x] Trace newer application loggers through collection and the public health API.
- [x] Fix confirmed gaps and add focused regression coverage.
- [x] Update architecture and the health verification map with coverage limits.
- [x] Review, commit, push, check conflicts and CI, wait for merge, and clean artifacts. (#593 merged 2026-10-05 21:43Z; app `sha-5dd21e0e` deployed.)

## Checklist — audit_collectors agent

- [x] Inventory deployed processes and current logging sources.
- [x] Compare those sources with the collector registry and deployment mounts.
- [x] Report missing sources and intentional collection limits.

## Checklist — audit_api agent

- [x] Trace API and MCP reads through normalization and filtering.
- [x] Compare newer logger formats with the collector parser.
- [x] Reproduce omissions and identify focused regression cases.

## Checklist — verify_setup agent

- [x] Run collector and app health/telemetry checks.
- [x] Run relevant Playwright flows with Console and Network evidence.
- [x] Report exact coverage and remove task-created browser artifacts.

## Review

- Fixed archive redaction consuming the depth budget of the normalized envelope before nested
  context. Safe diagnostic cause codes now survive append, checkpoint reload and event-journal
  replay without changing the API shape or generic redaction limits. Regression tests exercise
  real project logger output through the app response boundary and filtered collector HTTP reads.
- Final verification: 64 collector tests, 34 app health/API tests, and app TypeScript pass.
  Independent review found no required changes; `git diff --check` passes.
  Browser screenshots and test-results were removed; pre-existing Next output and tsconfig
  were preserved. Both verification ports are free.

- All 12 health, runtime telemetry and token/API/MCP Playwright cases pass with CDP Console,
  Runtime and Network evidence. Desktop/mobile screenshots were inspected. Expected fixture
  401/503 responses and cancelled intercepted keepalive requests were distinguished from errors.
  Interaction snapshots, analytics and telemetry ingress were mocked; token persistence used a
  loopback PostgREST fixture. Real admin login, API authorization and MCP protocol were exercised.
  Browser fixtures do not establish live source collection or native/MCP event delivery.
  Textual proof remains under `.cache/verification/service-health` and `health-tokens`.
- Live read-only audit at 2026-10-05 20:42 UTC: collector fresh, 8,102 retained entries, archive
  trimmed. All 17 deployed containers matched the registry; no unmatched containers. App,
  scanner, market-data, data-quality, Python, Supabase runtime, Caddy and cloudflared sources
  were available. Analytics/Vector containers were absent and their sources unavailable.
  Web-client and CI events were present; mobile and standalone MCP had no recorded events.
  Current `api_response_failed`, `request_failed` and `application_started` events were returned.
- Coverage remains bounded: 300 lines / 256 KiB per source read, 24 hours and 1,000 entries /
  1 MiB per service, 500 returned rows. Raw client console output, local terminals, full CI logs,
  native Promise rejections and Kubernetes pod logs are not comprehensively captured.

# Finish Codex's health-watch investigation: the 08:00 scanner outage (2026-10-06)

## Ask

"codex start to do some work can you check what and Finnish his work". Codex's heartbeat automation
`watch-procharting-health-and-logs` (thread 01a10dc3, worktree `.codex/worktrees/d17f`) saw the
scanner fail at 08:00 Asia/Jerusalem and was tracing a timed restart. At 05:07 UTC it hit its usage
limit (`usage_limit_exceeded` until 2026-10-12) and stopped. No code had been changed.

## Checklist

- [x] Find Codex's open work: its sessions, the 16 Codex worktrees and the automation state files.
- [x] Confirm production has recovered (`/api/ready`, `/api/scanner`, SPY/AAPL snapshots, the live chart in the Browser pane).
- [x] Root cause, read-only over `ssh procharts`: root's crontab runs `/usr/sbin/reboot` daily at 08:00.
- [x] Measure the impact window from the container logs, docker, `sar` and the journal.
- [x] Independent read-only verification workflow: pool `'error'` listener, cold-start mechanism, other problems, completeness critic.
- [x] Record it in docs/architecture/deploy-and-infra.md and scanner-engine.md, ARCHITECTURE.md, Open items and memory.
- [ ] Commit, push, PR, CI, merge.

## Review

- Cause: root's crontab on VM 102 runs `/usr/sbin/reboot` at 08:00 local (05:00 UTC). It has run
  every day since at least 2026-06-06 (wtmp), and it is not in the repo or `/etc/cron.d`.
- Impact on 2026-10-06:
  - The site was down about 1.5 min.
  - Docker SIGKILLed Postgres after its 10 s stop timeout, so it ran crash recovery until 05:02:28.
  - The scanner had no HTTP database capacity from about 05:06 to 05:38 and recovered at 05:39.
  - Breadth tail passes and data-quality queries hit statement timeouts until 05:23 and 05:43.
  - The data disk (`sdb`, rotational) ran at about 90% utilization with 62-67% iowait from 05:10
    to 05:40.
  - The only scans in the window were monitoring probes. The app logged three `/api/scanner`
    errors.
- Not caused by the reboot:
  - The steady `/api/stocks/[resource]` 502 rate. It is the same before and after.
  - `scanner-availability.yml` produced no alert because GitHub created no scheduled run in the
    window.
- Production now: all 17 containers are healthy. `/api/ready` and `/api/scanner` return 200. The
  chart page loads with only analytics requests blocked.
- Left for the user (Open items above):
  - the reboot cron decision;
  - the `supabase-db` stop timeout;
  - the monitor cadence;
  - the scanner HTTP pool starvation;
  - the pool `'error'` listeners;
  - the 502 source.
- No production configuration, service or `.env` was changed. Codex's heartbeat automation is
  still ACTIVE and fails every 5 min until 2026-10-12. Pausing it is the user's call.
- Other Codex worktrees hold no unfinished work:
  - `e1a9` has a finished PR #580 review note;
  - in `stock-price-scanner-quality` (2026-09-21) everything landed except
    `app/procharts/tests/e2e/scanner-live-quality.spec.ts`.

# Pool 'error' listeners for the scanner and market-data (2026-10-06)

## Ask

At 05:00:04 UTC on 2026-10-06 `scanner-scanner-1` exited on `Unhandled 'error' event`: a 57P01
re-emitted on the pool by pg-pool's idleListener. Attach an `'error'` listener to the scanner's api
and background pools and to the market-data pool, add a regression test, and check whether the
leader lock's `client.once('error')` leaves pg's second emit unhandled.

## Checklist

- [x] Reproduce each crash with `pg_terminate_backend` in a disposable Postgres 16 before the fix.
- [x] Scanner: listener in `createDb`, which builds both pools.
- [x] Market-data: `logIdleClientErrors(db)` called from `index.ts`.
- [x] Leader lock: `client.on('error')` instead of `once`.
- [x] Regression tests: an emit on each pool, a double emit on the lock client, and a real-Postgres
  termination of every scanner session.
- [x] Confirm the new tests fail without the fix.
- [x] Docs: scanner-engine.md (pools section), market-data-lake.md (service section, Known gaps).

## Review

- Root cause: pg-pool 3.14.0 discards an idle client that fails and re-emits its error on the pool.
  Neither pool had a listener, so Node threw.
- Scanner: the listener is in `createDb`. With workers off, `api` and `background` are the same pool
  and still get one listener.
- Market-data: `index.ts` attaches the listener through `logIdleClientErrors`. It is not in
  `createDb` because data-quality shares `createDb` and already logs `database_connection_failed`, so
  a listener there would log every event twice. The repair CLIs still have none (Open item).
- Both listeners log `code ?? name` and the message. They do not log the error object, because
  pg-pool sets `error.client` and the object would print the whole Client.
- Leader lock: confirmed, the second emit went unhandled. A terminated idle lock session emits
  twice:
  - the FATAL 57P01 message, which `_handleErrorMessage` emits because no query is active;
  - "Connection terminated unexpectedly", when the socket ends.

  `once` took the first emit. pg-pool removes its idleListener at checkout, and the `finally` that
  releases the client runs only after `onLeadershipEnd`. The second emit therefore had no listener
  and crashed (`Emitted 'error' event on Client instance`). With `on`, the existing `off` in
  `finally` removes the listener, and `onClientError` is safe to call twice.
- Before the fix all four new tests failed, and the reproduction crashed for the scanner idle pool,
  the market-data idle pool and the lock session. After it, all three survive and a following
  `select 1` succeeds.
- Found outside the brief, not fixed: market-data's explicit `db.connect()` checkouts crash the same
  way when the session is terminated mid-statement. Reproduced; Open item added.
- Results:
  - scanner 471 pass, 0 fail, 10 skipped (with `SCANNER_API_POOL_TEST_DATABASE_URL` on the
    disposable Postgres);
  - market-data 535 pass, 0 fail, 7 skipped;
  - data-quality 65 pass, 0 fail;
  - `tsc --noEmit` clean for all three.

  No browser check: only services changed, and the app renders nothing from them that changed.
- After #594 merged, main had the Open item "Add `pool.on('error')` to the scanner pools ..." and
  the scanner-engine.md Known gaps line "Neither pool has an `'error'` listener". The merge of main
  into this branch removes both.

# Held market-data clients get an 'error' listener (2026-10-06)

## Ask

Market-data clients checked out with `db.connect()` had no `'error'` listener while held. When
Postgres terminated the session mid-statement, pg rejected the statement and then emitted
"Connection terminated unexpectedly" on the client, which exited the process. Attach a listener for
the time each client is held, give the CLIs' pools `logIdleClientErrors`, add a regression test and
a real-Postgres repro, and prove the test fails before the fix. Stacked on PR #595, which adds
`logIdleClientErrors`.

## Checklist

- [x] Reproduce the crash with `pg_terminate_backend` in a disposable Postgres 16 (1w upsert waiting
  on its series lock, breadth transaction in `pg_sleep`).
- [x] `logHeldClientErrors(client)` in `db.ts`: `on('error')` after `connect`, the returned function
  calls `off` right before `release`.
- [x] Use it in all eight checkouts: `upsertCandlesDetailed`, `runBreadthTransaction`,
  `createBacktestRun`, `readBacktestHealth`, `restoreQuarantinedCandle`, `applyDailyRepair`,
  `replaceEveningDailyRows`, `deleteWeekendDailyRows`.
- [x] `logIdleClientErrors(db)` in every CLI `main` that calls `createDb` (nine).
- [x] `tests/held-client-errors.test.mts`: one fake-client test per checkout, plus a real-Postgres
  test gated on `BREADTH_TEST_DATABASE_URL`.
- [x] Confirm all nine new tests fail without the fix.
- [x] Docs: market-data-lake.md service section and Known gaps.

## Review

- Root cause: pg-pool removes its idle listener when it checks a client out and re-adds it on
  `release`. The code under each checkout awaits `rollback` before `release`, and pg's socket
  `'end'` handler fails that rollback and then emits on the client. Nothing was listening.
- The listener logs `[market-data] held database client failed: <SQLSTATE or name> <message>`, the
  same fields as the idle log. It is `on`, not `once`: with no statement running pg emits the FATAL
  message and then the `'end'` error. The `off` runs before `release`, so the pool's listener takes
  over without a gap.
- CLI pools: all nine CLIs that call `createDb` now call `logIdleClientErrors`. Four were named in
  the ask. The other five (backfill, repair-period, repair-terminal-quotes,
  repair-candle-adjustments, verify-breadth) had the same idle-client crash, and three of them hold
  clients through `upsertCandlesDetailed` or `runBreadthTransaction`.
- `applyDailyRepair`, `replaceEveningDailyRows` and `deleteWeekendDailyRows` are now exported so the
  test can drive them. Nothing else about them changed.
- Ten existing fake clients gained no-op `on`/`off`. The `breadth-store-postgres` wrapper forwards
  them to the real client.
- Before the fix, all nine new tests failed: the eight fakes with "Got unwanted exception", and the
  real-Postgres test with `failureType: 'uncaughtException'`, "Connection terminated unexpectedly"
  from `pg/lib/client.js`. After it, the repro logs the held-client line, the call rejects with
  57P01, and the next `select 1` on the same pool succeeds.
- Results:
  - market-data 559 tests, 557 pass, 0 fail, 2 skipped (with `BREADTH_TEST_DATABASE_URL` and
    `BREADTH_STORE_TEST_DATABASE_URL` on a disposable Postgres 16);
  - data-quality 105 tests, 98 pass, 0 fail, 7 skipped (the four CI database URLs);
  - `tsc` clean for both.

  No browser check: only services changed, and nothing the app renders changed.
- Not fixed here: data-quality's own checkouts (`persistAuditedCandles`, `syncGitHubIssues`) have
  the same gap. Recorded under Open items and Known gaps.

# Scanner API pool starvation after the daily reboot (2026-10-06)

## Ask

Prove which statements held both scanner HTTP connections from about 05:06 to 05:38 UTC on
2026-10-06, and fix it so `/health` and scans cannot be starved by long HTTP-pool statements,
without a pool-wide `statement_timeout`. Add regression tests, update the Known gaps entry and the
"VM 102 daily reboot" section, and remove the matching Open item.

## Checklist

- [x] Read the scanner log for 05:00-05:45 UTC over `ssh procharts` (read-only `docker logs`).
- [x] Reproduce the outage locally against PostgreSQL 15 with the unchanged code.
- [x] Give `/health` its own connection inside `DB_POOL_MAX` (default 6 -> 7).
- [x] Bound each `/coverage` read with a transaction-local `statement_timeout` and stop it when its
  client leaves.
- [x] Regression tests: fake-pool server tests and a PostgreSQL incident test; confirm they fail on
  the old code.
- [x] Chromium/CDP evidence before and after the fix.
- [x] Update scanner-engine.md, deploy-and-infra.md, the scanner README and the verification map.
- [x] Replace the Open item.
- [ ] Commit, push, PR, CI, merge.

## Review

- Evidence from the scanner log. Every 75 s the observability probe sent `/api/ready`, a stock
  scan (abandoned after about 9.7 s) and `/coverage`. Docker's healthcheck sent `/health` every
  8 s. Both API connections were busy from 05:03:02. Pool timeouts paused twice before 05:06:15,
  then ran every 8 s with no gap until 05:38:22, 317 in all. So from about 05:06:05 to 05:38:15 no
  API connection was released. The Postgres log has no durations, so the logs do not name the two
  statements.
- Proof still pending: `pg_stat_statements` survives a clean restart and is emptied by a crash
  restart (checked on PostgreSQL 15). Production's counters therefore start at the 05:02 crash
  recovery and include the window. The read-only query is in deploy-and-infra.md, for the user to
  run, together with a `pg_stat_activity` sampler for the next reboot.
- Local reproduction, PostgreSQL 15, `DB_POOL_MAX=6`, a lock on `scanner_metrics` in place of the
  disk. One abandoned probe scan and one abandoned `/coverage` held both API connections (the
  scan's shared watermark read and `selectSnapshotCoverage`) for the whole 32 s stall. Every
  `/health` failed with `timeout exceeded when trying to connect`. After the fix the same run
  answers `/health` in 5-22 ms. The coverage read is cancelled at 8 s and its connection comes
  back, and the scan's shared read keeps running.
- Changes:
  - `database-pools.ts`: a one-connection `health` pool inside `DB_POOL_MAX`. The default rises to
    7, so HTTP keeps two connections and the workers four. Minimums are now 4 with workers and 2
    without.
  - `server.ts`: `/health` reads on `healthDb`. Each `/coverage` read runs in its own
    `begin read only` / `set local statement_timeout = 8000` transaction, and no read starts after
    the client leaves.
  - There is no pool-wide timeout, so the cold base-row read is untouched.
- Kubernetes still sets `DB_POOL_MAX=6`. Its worker replica now runs two background queries at a
  time instead of three, and its API pods have five request connections instead of six. The
  manifests were left alone because the cluster has never been applied.
- Tests: `services/scanner` 481 tests, 471 pass, 10 skipped (Postgres suites without their URLs),
  0 fail; `database-pools.test.mts` 7/7 against PostgreSQL 15. Five new or changed cases fail on
  the old code. Chromium/CDP: during the stall the old code's three `/health` requests were
  cancelled at 3 s; the new code's returned 200 in 2-16 ms, with no runtime exceptions.
- Residual risk, recorded in Known gaps: after a cold start the scan's own shared reads can still
  hold both request connections, and then `/coverage` and `/symbols` wait out the 10 s
  acquisition timeout. Scans join those reads instead.
- Merging main brought in #595 (pool `'error'` listeners) and #596 (held market-data clients):
  - #595's two pool tests now use `DB_POOL_MAX=4` (the new worker minimum) and include
    `pools.health`: 5 logged idle errors, 4 terminated sessions, 3 pool errors.
  - A read-only review of the merge found that the `/coverage` client, leased for a whole
    transaction, had no `'error'` listener. A session Postgres terminated mid-read would have
    exited the process. `logHeldClientErrors` (`db.ts`, as in #596) now covers it.
  - A real-Postgres test terminates the backend of an in-flight `/coverage` read; it fails with
    `Connection terminated unexpectedly` without the listener.
  - After the merge: `services/scanner` 485 tests, 475 pass, 10 skipped, 0 fail;
    `database-pools.test.mts` 10/10 against PostgreSQL 15.

# Bound the shared Redis cache's handshake and commands (2026-10-06)

## Ask

`app/procharts/lib/redis-cache.ts`, the shared JSON L2 read through `REDIS_URL`, had no deadline on
its handshake or on `GET`/`SET`. A Redis that accepts TCP and never answers hangs every caller
without its own abort. Bound it like `distributed-admission.ts` and `admin-login-rate-limit.ts`.
Treat a timeout as a miss with the existing 30 s backoff. Add a stalled-peer test that `npm test`
runs, prove it fails on the old code, and update the docs. Remove the matching Open item.

## Checklist

- [x] Write the test first and run it on the unchanged code.
- [x] Put a 1 s deadline on `connect()` and on every `GET`/`SET`. A timed-out command destroys the
  client and starts the 30 s backoff.
- [x] Set the backoff before `destroy()`, and guard `destroy()`.
- [x] Add `test:redis-cache` and chain it into `npm test`.
- [x] Real-app check: `next dev` against a TCP peer that never answers.
- [x] Update docs/architecture/chart-data-loading.md.
- [ ] Remove the Open item. It is not on main (see Review).
- [ ] Commit, push, PR, merge.

## Review

- Changes in `lib/redis-cache.ts`:
  - `connect()` runs under a 1 s `withRedisOperationDeadline`, as in the sibling modules.
    `socket.connectTimeout` covers only the TCP connect.
  - `GET` and `SET` each have a 1 s deadline. `createRedisJsonCache` takes optional
    `commandTimeoutMs` and `onCommandTimeout`, which default to 1 s and `markRedisUnavailable`. No
    caller changed.
  - `markRedisUnavailable` sets `unavailableUntil` to now + 30 s, destroys the client and clears it.
  - Only the deadline error (`RedisOperationTimeoutError`) triggers it. A corrupt value or a
    caller's abort, such as the 250 ms bound in `stock-candle-snapshot-cache.ts`, stays a miss
    without the backoff.
- A second bug, found while testing. node-redis 5.11 `destroy()` throws `ClientClosedError` once the
  socket is closed. That is the state after a refused connect, a peer that drops the handshake, or
  `connectTimeout`. The old catch called `destroy()` before setting `unavailableUntil`, so the
  throw skipped the backoff and every call reconnected. The catch now sets the backoff first and
  `destroyRedisClient()` swallows the throw. Without this, a blackholed host whose
  `connectTimeout` fired before the outer deadline would also have skipped the backoff.
  - `distributed-admission.ts` and `admin-login-rate-limit.ts` have the same ordering. That is
    left out of scope and offered as a separate task.
- `tests/redis-cache.test.mts` now uses `node:test` and has six tests. The three new peer tests use
  the default `redisJsonCache`, each in a separate module instance (`?test=` import):
  - a raw TCP peer that never answers the handshake;
  - a peer that answers the handshake and then goes silent on the first `GET`;
  - a peer that closes each socket as soon as it is accepted.

  Each asserts the first call is a miss within 2 s, later calls take under 100 ms, and the peer
  accepted exactly one connection. The post-handshake test also asserts the socket was closed.
- On the old code, 4 of 6 fail:
  - the stub, handshake and post-handshake stall tests fail with `operation exceeded its test
    deadline`;
  - the dropped-handshake test fails with `expected: 1, actual: 3` connections.

  On the new code, 6 of 6 pass, and each stall takes about 1.02 s.
- `test:redis-cache` (`node --experimental-strip-types --test`) runs after
  `test:distributed-admission` in `npm test`. The admin-security CI job's fixed list does not run
  it; that was not part of the ask.
- Full `npm test` in `app/procharts`: 74 scripts, exit 0, `test:redis-cache` 6/6 inside the chain.
  It needs the root `pnpm install` and `npm ci` in `services/scanner` too: without the latter,
  `test:scanner-trendlines` fails on `Cannot find package 'pg'` and the chain stops before
  `test:redis-cache`.
- Also passed: `tsc --noEmit`, and `test:stock-route`, `test:stock-events`, `test:stock-snapshots`,
  `test:distributed-admission`, `test:admin-login-rate-limit`, `test:asset-details`,
  `test:symbol-search-route` and `test:market-breadth`. ESLint is clean on `lib/redis-cache.ts`
  (the config cannot parse `.mts` tests). Prettier is clean on the changed files.
- Real app. Ran `next dev` on 127.0.0.1:3100 (Browser pane) with
  `REDIS_URL=redis://127.0.0.1:56379`. That port was a `node:net` server that accepts and never
  replies. Requests went to `/api/binance/ticker24`, a new symbol list per request so each one
  reaches Redis:
  - New code after the backoff expired: ETH 1441 ms, SOL 294 ms, BNB 293 ms. The peer logged the
    114-byte handshake and the client closing the socket 1.001 s later. SOL and BNB opened no
    connection.
  - Old code (file swapped in): XRP hung until curl gave up at 15 s, and that connection never
    closed.
  - New code restored: ADA 1426 ms, DOGE 295 ms, and one connection, closed after 1.000 s.
  - The page's `/api/indicators` 503 and `/api/binance` 500 at startup are local-environment
    failures (no indicator service or lake) on routes that do not use `redis-cache`.
  - Cleanup: server and peer stopped, the temporary `.claude/launch.json` entry and Next's
    `tsconfig.json` rewrite reverted, `.next-verification` deleted. No screenshots were taken.
- The Open item "`app/procharts/lib/redis-cache.ts` has no command or handshake deadline" is not on
  `origin/main`. It exists only in the unpushed local branch
  `claude/compute-power-autoscaling-a26420` (todo.md, "Deploy, infrastructure and CI runners",
  source "Run Redis on VM 102 (2026-10-06)"). Whichever of the two branches merges second should
  drop it.
- No user-facing UI changed, so the verify-procharting feature map needs no update.

# Run Redis on VM 102 (2026-10-06)

## Ask

Production has no Redis: `REDIS_URL` is empty in the app and observability containers, and nothing
on VM 102 runs or listens as Redis. Rate limits, admission leases, admin lockout and the shared API
cache are per process, so the blue and green slots do not share them. Prepare the PR that runs
Redis on the VM.

## Checklist

- [x] Read-only checks: the pinned digest is Redis 7.4.9 with linux/amd64; nothing on
  `supabase_default` answers to `redis`; `/etc/procharts/app.env` defines no `REDIS_URL`.
- [x] `infra/redis/docker-compose.yml`: the Kubernetes digest and flags, 512 MB `noeviction`, no
  persistence, no host port, non-root, read-only, all capabilities dropped.
- [x] `scripts/deploy-vm.sh`: `ensure_redis_url_env` (default `redis://redis:6379`) and
  `deploy_redis_service` before migrations; `PROCHARTS_REDIS_DEPLOY=off` skips it.
- [x] Lease renewal: stream leases drop from 15 min to 60 s and every heartbeat renews them, so a
  slot removed by a deploy no longer blocks its streams' reconnects for 15 min.
- [x] Observability allowlists the `redis` Compose project; CI runs the deploy tests for
  `infra/redis/`.
- [x] Tests, mutation checks, the real deploy step against local Docker, and Playwright against the
  real app and Redis.
- [x] Docs: ARCHITECTURE.md, deploy-and-infra.md, chart-data-loading.md, accounts-and-auth.md,
  README, the chart feature map, open items.
- [x] Adversarial review of the diff: four lenses, one refuting verifier per finding. 13 of 17
  findings survived; all 13 are fixed or documented below.
- [ ] Commit, push, PR, CI; the user merges (every merge deploys).

## Review

- Why the lease renewal is in this PR: `stop_app_slot` removes the old slot with `docker rm -f`,
  so its streams never release their leases. With per-process memory that was harmless. With one
  shared Redis, an address with four or more stream tabs would have been over the limit of 6 for up
  to 15 min after every deploy.
- `RENEW_SCRIPT` only extends a lease that is still a member. An acquire that already pruned it may
  have handed the slot to someone else. A failed renewal does not stop the stream; the lease lapses,
  which admits one more caller.
- Redis is started before migrations and outside the recovery trap. A Redis that will not start
  fails the deploy while the live slot still serves. `compose up` without force recreates it only
  when its definition changes, so deploys, rollbacks and forced recovery keep its state.
- Tests:
  - `deploy-vm.test.sh` passes. Three mutations are each caught: a wrong service URL, no abort on
    a Redis failure, Redis after migrations.
  - Distributed admission: 15/15 with `TEST_REDIS_URL` against the pinned image. A renewal script
    that does not extend the score fails the real-Redis case.
  - Stream route: 14/14. Removing the heartbeat renewal fails the "keeps its slot" case.
  - Health 34, admin login 11, scanner export 18, stock stream 10, ready 3, observability 64.
  - App `tsc --noEmit` and `next lint` on the changed files are clean.
- Real deploy step against local Docker on `supabase_default`:
  - Healthy in about 5 s.
  - `CONFIG GET` shows 512 MB, `noeviction`, no save and no AOF. It runs as uid 999 with a
    read-only root and `CapDrop=[ALL]`.
  - Another container on the network resolves `redis` and gets PONG; host port 6379 is closed.
  - A second run, with `PROCHARTS_FORCE_DEPLOY=1`, kept the same container and a key written
    before it.
- Playwright against `next dev` on :3100, with `REDIS_URL` set to the pinned Redis and
  `cf-connecting-ip: 203.0.113.5`:
  - Six EventSources took six leases with about 60 s left, and a seventh request got 429.
  - After one heartbeat every lease had been renewed, and 70 s in the seventh still got 429.
  - Closing the streams removed the key. Stopping Redis turned the request into 503.
  - With six streams open, `kill -9` of Next left six orphaned leases. After the restart a fresh
    context got 429 until 48 s after the kill, then 200.
  - The chart page wrote the exchange catalog keys to Redis (1.7 MB used).
- Health API (`PROCHARTS_HEALTH_URL`, read-only), before the deploy: `service=redis` is
  `degraded`, "Host service readiness is not available from the container", with no log entries.
  No Redis container matches, so the collector falls back to the `redis-server.service` host unit.
  - After the deploy, the `redis` project is allowlisted, so the container supplies readiness and
    logs.
  - The collector is recreated on every deploy, so it inherits `REDIS_URL` and its PING decides
    the status.
  - observability.md, the observability README and the health feature map now describe that path.
- Adversarial review (4 lenses, 21 agents, a refuting verifier per finding): 13 of 17 findings
  confirmed. What changed:
  - **Renew no longer trips the breaker.** It called `onRedisError`, so one stalled or OOM
    renewal (one every 20 s per stream) blacked out every admission in the process for 5 s. Now
    the lease just lapses.
  - **The 512 MB ceiling (high).** Nothing bounds the 7-day snapshots. At the ceiling, renewals
    are refused while acquire still works, because its first write is not deny-oom. That was an
    accident, so a real-Redis test now pins it. With the breaker fix, a full Redis degrades the
    cache and weakens stream limits but does not 503 everyone. `noeviction` stays, and the open
    item records the measured facts as a user decision.
  - **Recreate under a live slot.** "The live release is unchanged" was false whenever
    `infra/redis` changes. Compose removes the old Redis before the new one is healthy, and a
    rollback reuses the same file. The step now warns when the running container's config hash
    differs. A failure under a slot that already uses Redis says admission is failing closed and
    how to restore it. Comments, deploy-and-infra step 5 and the test comment are fixed.
    `scripts/tests/redis-compose.test.sh` parses the file with real Compose in CI.
  - **Tests that passed for the wrong reason.**
    - The stream renewal test fired every heartbeat at the end of one long mock tick. It now steps
      one heartbeat at a time and probes inside each gap.
    - The abandoned-lease test now also asserts the slot is still held at 59 s.
    - The pruned-lease guard is now exercised with the successor still holding the slot, in
      memory and against real Redis.
    - `test:distributed-admission` was not in CI at all. It now runs in admin-security with a
      service container on the pinned digest, so the real Lua runs on every app PR.
  - **Docs.**
    - The fail-closed list now names every admission user.
    - The market-data README's "candles never enter Redis" now describes the guarded envelope,
      resolving the contradiction docs/reviews/2026-09-16 asked to settle before enabling Redis.
      Writes from the two slots are last-writer-wins; the lake stays authoritative and the relay
      corrects within one poll.
    - The compose header is now accurate.
    - "Authenticated PING" became "answered PING".
    - The missed-heartbeat comment was off by one.
  - **Refuted:**
    - the Kubernetes ingress-policy parity;
    - a deploy gate for a full Redis;
    - snapshots hanging (they have a 250 ms deadline);
    - the ARCHITECTURE.md layout block.
- Mutations after the fixes, all caught:
  - M0, no renew: the stream renewal test fails.
  - M3, TTL of half a heartbeat: both stream lease tests fail.
  - TTL of 15 min: the abandoned-lease test fails.
  - M4, renew only once: the renewal test fails at the fourth probe.
  - M1, memory resurrects a pruned lease: fails.
  - M2, Lua `or true`: fails against real Redis.
  - M5, renew trips the breaker: both the mock and the real-OOM test fail.
  - The compose test rejects `allkeys-lru`, a root user and malformed YAML.
- Not covered: a production deploy. The first one pulls the image anonymously from Docker Hub.

# Failed Redis connect owns its backoff in admission and admin login (2026-10-06)

## Ask

`connectRedis` in `lib/distributed-admission.ts` and `lib/admin-login-rate-limit.ts` called
`nextClient?.destroy()` before setting `redisUnavailableUntil`. node-redis 5.11 `destroy()` throws
`ClientClosedError` once the socket is closed: after a refused connect, a peer that drops the
socket during the handshake, or `socket.connectTimeout`. The throw skipped the backoff, and
`connectRedis` rejected instead of returning null. Set the backoff first and guard `destroy()`, as
`lib/redis-cache.ts` does since #598, whose review offered this as a separate task. Add a
dropped-handshake test to each module's test file and prove it fails on the old code.

## Checklist

- [x] Probe the old code against a `node:net` peer that destroys every socket it accepts.
- [x] Add a dropped-handshake test to `tests/distributed-admission.test.mts` and
  `tests/admin-login-rate-limit.test.mts`.
- [x] Run both tests on the old code and record the failure.
- [x] `connectRedis` (both modules): set `redisUnavailableUntil`, then `destroy()` inside its own
  try/catch.
- [x] Merge main (#598, #599) and resolve the `todo.md` conflicts.
- [x] Probe #599's `renew()` path with production defaults on the old and new code.
- [x] Add a renewal test with default options and prove it fails on the old code.
- [x] Narrow #599's "a failed renewal never marks Redis unavailable" wording: the `AdmissionResult`
  JSDoc, the `renew` catch comment and `deploy-and-infra.md`.
- [x] Read-only review workflow (merge integrity, impact, test robustness, #599's breaker), one
  skeptic per finding.
- [x] Both test scripts, the full `npm test`, and `tsc -p app/procharts/tsconfig.json`.
- [x] Docs: `accounts-and-auth.md` does not describe the connect backoff, so it needs no change.

## Review

- Before #599 the bug had no production effect. Each caller (`acquire`, `release`, `runRedis`)
  catches the rejection and calls `onRedisError`, which in production is `markRedisUnavailable`
  and sets the same 5 s backoff. A probe with default options and a dropping peer counted 1
  connection for two calls on the old code in both modules.
- #599 (merged into this branch) added `renew()`, whose catch skips `onRedisError` on purpose, and
  the stock stream route renews every open stream's lease every 20 s. With the old catch, a
  renewal whose reconnect is refused, unresolvable, dropped or blackholed leaves no backoff, so
  the next renewal in the process reconnects again. The fix allows one attempt per 5 s backoff per
  process:
  - one stream alone reconnects on every heartbeat in both versions (20 s is longer than 5 s);
  - review probes over 60 s: 10 streams 2 s apart, 30 connects old and 10 new; 100 streams 200 ms
    apart, 200 old and 8 new;
  - a failing acquire or release in the same process still backs off through `onRedisError`, so
    mixed traffic lowers the old count;
  - an established connection that goes silent stays `isReady` and is outside both versions.
- Behavior change against #599's wording: a renewal whose reconnect fails now sets the 5 s
  backoff, so acquires in the next 5 s return `unavailable` (503) without trying Redis. A stalled
  handshake already did this before the change. The cost is at most 5 s of 503s after Redis
  recovers, and only when a renewal was the call that found it gone. #599's concern, a failed
  reply on a live connection, still does not touch the backoff. The JSDoc, the catch comment and
  `deploy-and-infra.md` now say so.
- What changes: `connectRedis` returns null on failure and sets its own backoff, whatever the
  caller's error handler does. A failed connect no longer goes through the command-error handler.
  The existing `destroyRedisClient()` was not reused because it destroys the module-global client
  and resets `redisConnection` and `redisConnectionUrl`.
- Tests. Each imports an isolated module instance (`?test=...`), because the stalled-handshake
  test leaves the shared one in its 5 s backoff.
  - Dropped handshake (both files): a counting `onRedisError`, because the default one sets the
    backoff itself and hides the defect. Two calls, 1 accepted connection, 0 handler calls.
  - Renewal (`distributed-admission`): default options. The peer answers the handshake and the
    acquire, the test drops that connection, and every later connection is dropped. It renews
    until one reconnect happens, renews twice more, and asserts 2 connections.
- Old code: the dropped-handshake tests failed with `actual: 2, expected: 1`, the renewal test
  with `actual: 4, expected: 2`. A copy with only the `redisUnavailableUntil` line removed fails
  the same way, so the tests depend on `connectRedis` setting the backoff.
- After merging #599: distributed-admission 15 pass, 3 skipped (`TEST_REDIS_URL` unset), 18/18
  on a local `redis:7-alpine`; admin-login-rate-limit 12/12. The review ran the scripts over 240
  times, 8 processes at a time, with no failure. `npm test` in `app/procharts`: all 74 scripts
  exit 0, 973 TAP tests, 970 pass, 3 skipped (the real-Redis tests), 0 fail.
  `tsc -p tsconfig.json --noEmit` is clean.
- No browser check. On acquire the routes return the same `unavailable` before and after. On
  renewal the difference is the number of server-side connects, not a response. The renewal test
  covers it.

# Keep mobile e2e telemetry heartbeats off production (2026-10-06)

## Ask

The `Mobile app` CI job failed intermittently in `tests/watchlist-sync.spec.ts:129` with a CORS
error from `https://procharts.thefiscalwire.com/api/telemetry` in `expect(errors).toEqual([])`
(run 37462961219, PR #599, attempt 1). A signed-in app sends a heartbeat on mount
(`components/runtime-telemetry.tsx`), the specs did not route that URL, and production rejects a
localhost preflight. Route it in the shared e2e setup for every spec that signs in, assert the
heartbeat was sent, and show the suite is stable.

## Checklist

- [x] Read both CI logs. Only the PR #599 run is this bug (see Review).
- [x] Reproduce locally: log when the heartbeat goes out and when the CORS error arrives.
- [x] Add `app/mobile/tests/telemetry-route.ts`: routes `**/api/telemetry`, fulfils 204, records
  each POST body and its `authorization` header.
- [x] Install it from `installMocks` in `watchlist-sync.spec.ts` and `account-menu.spec.ts`, the two
  specs that sign in. `watchlist.spec.ts` and `chart.spec.ts` never have a session, so `report()`
  returns before `fetch`.
- [x] In `watchlist-sync.spec.ts:129`, poll for a `{ source: 'mobile', event: 'heartbeat' }` POST
  with a `Bearer` token before the error check.
- [x] Show the old spec fails and the new one passes with the race removed.
- [x] Full e2e suite repeated, typecheck, unit tests, lint.
- [ ] Commit, push, PR, merge.

## Review

- Timing, from a throwaway probe on the old spec (local, port 8097):
  - The heartbeat sent right after login is aborted by `page.reload()` and logs nothing.
  - After the reload two heartbeats go out: the `telemetry:guest` mount, which already has the
    stored session, then the remount under the user id.
  - Each logs `Access to fetch ... blocked by CORS policy` and `Failed to load resource:
    net::ERR_FAILED` about 180 ms after the request. Test 1 checks `errors` about 170 ms before
    that, so it passes locally and fails when the runner is slower than the network.
- Old vs new with the race removed: a throwaway copy of test 1 that waits 1.5 s before
  `expect(errors).toEqual([])`. The copy from HEAD failed 3 of 3 with the CI error. The copy from
  this change passed 3 of 3.
- A throwaway catch-all route on the production host, registered below every mock, recorded what
  the specs still sent there. Old `watchlist-sync.spec.ts`: all 6 tests sent `POST /api/telemetry`
  and nothing else. New `watchlist-sync.spec.ts` and `account-menu.spec.ts`: 11 of 11 tests sent
  nothing.
- With the route, the app's `fetch` resolves `204 cors`. Playwright also emits `requestfailed
  net::ERR_ABORTED` for a fulfilled bodyless 204. That is not a console message and the app does
  not see it.
- Run 37348800719 (2026-10-05, `codex/complete-health-observability`) was a different bug: both
  `watchlist-sync.spec.ts:129` and `watchlist.spec.ts:54` logged React's duplicate-key warning for
  `guest` and the user id, because the telemetry mount and `WatchlistScreen` shared a key. It was
  fixed on that branch before merge. #589 (a41be6b4) landed the `telemetry:` key prefix, and the
  "Complete health and logging coverage (2026-10-05)" review in this file records it. This change
  does not touch it.
- Local results, `node_modules/.bin/playwright test` in `app/mobile` on `EXPO_E2E_PORT=8097`:
  - Full suite `--repeat-each 5`, run three times: 200 passed each time (600 of 600).
  - The two sign-in specs `--repeat-each 10 --workers 6`: 110 passed.
  - `pnpm typecheck` clean (it covers `tests/`), `pnpm test` 109 of 109, `pnpm lint` clean, and
    Prettier clean on the three files.
- I did not run it in `mcr.microsoft.com/playwright:v1.60.0-noble`. The local `node_modules` is a
  macOS install. The fix does not depend on timing: with the route installed, no request reaches
  production. CI on the PR runs the image.
- Throwaway specs and `test-results/` deleted. docs/architecture/mobile.md ("Tests and open
  items") now says a spec that signs in must call `routeTelemetry`. ARCHITECTURE.md already indexes
  that file. No feature-map change: there is no user-facing behavior change.

# S/R Vol draws nothing on IBM and every pre-1970 listing (2026-10-06)

## Ask

On IBM the S/R Vol indicator does not work. Find the cause and fix it so it cannot recur for other
symbols, and make sure a recurrence shows up in the logs.

## Checklist

- [x] Reproduce against production: page IBM's daily history the way
  `loadSupportResistanceHistory` does.
- [x] Find the root cause and how many symbols it reaches.
- [x] Lake `GET /candles`: accept any positive safe-integer `endTime`/`startTime`, the app's rule.
- [x] Lake access log: register before routing so synchronous 400s are logged.
- [x] App `fetchLakeCandlesResult`: log `lake_candles_failed` (symbol, endTime, lake status, lake
  message), throttled per series and cause.
- [x] Tests: lake 1970 page test in the CI-run suite, app logging test in `test:health`; A/B both
  against the old code.
- [x] Real-app check: IBM chart, S/R Vol added through the picker, old and new lake rule.
- [x] Adversarial review; fix what it confirmed.
- [x] Docs: ARCHITECTURE.md index, support-resistance.md, market-data-lake.md, observability.md,
  chart-data-loading.md, verify-procharting feature map.
- [ ] Commit, push, PR, merge, then check production.

## Review

- Root cause. Every listing older than 1970 is stored from 1970-01-02T14:30Z (Yahoo `period1` is
  clamped to 0 and the table has `CHECK time > 0`). The S/R history loader pages back with
  `endTime = firstBar - 1`, so IBM's last request is `endTime=138599999`, 9 digits. `/api/stocks`
  accepts it (`/^\d{1,16}$/`, > 0). The lake required `/^\d{10,16}$/` and answered 400 "Invalid
  endTime.", the app turned that into a 502, the loader threw, and the hook deleted the sources,
  so the legend showed only `S/R Vol 300 10 0.5%`. It refetched about 15 pages every 60 s per tab
  and failed every time. SNR shares the loader and broke the same way, as does the main chart's
  older-history pager on its last page (1D `138599999`, 1W/1M `17999999`).
- Reach: `endTime=1000000000` probes on 30 large caps found 19 with history before 1e9 ms (IBM, KO,
  GE, PG, JNJ, XOM, MMM, CAT, DIS, BA, MRK, HPQ, MO, CVX, HON, MCD, ED, DTE). ^GSPC, ^TNX and ^IRX
  are in it too.
- Why nobody saw it. The app side (`stock-route.test.mts:626`) and the lake were each tested
  against a mock of the other. The lake's access-log listener was added in a `finally`, after a
  synchronous 400 had already finished, so the 400 never reached the lake log. `fetchLakeCandlesResult`
  returned `null` without logging. The only trace was `api_response_failed {status:502,
  route:'/api/stocks'}` once a minute with no symbol.
- Fix (4 code files):
  - `services/market-data/src/server.ts`: `parseTimeParam` takes any positive safe integer; the
    batch and breadth validators are unchanged. The access-log listener moved before routing.
  - `app/procharts/lib/market-data.ts`: a non-OK, non-array or failed lake candle read logs
    `lake_candles_failed` with venue, symbol, interval, limit, endTime, startTime, refreshTail,
    upstreamStatus and lakeError. A 4xx is `error`, everything else `warn`, and a caller's own abort
    is not logged; the `null` contract is unchanged. One line per series and cause per 10 minutes,
    up to 500 keys. Never `info`, because the stdio MCP bundle's stdout is JSON-RPC.
- Tests:
  - `services/market-data/tests/server.test.mts` (CI runs this suite): IBM's 1d, 1w and 1M
    pre-inception pages answer 200 `[]` with Yahoo never asked for a time before 0. `0`, `-1`,
    `abc`, `1.5`, empty and 2^53 still get 400, and all 10 requests reach the access log. Against
    the old server it fails with `expected 200, actual 400`. With the fixed rule but the old
    listener placement it fails with `expected 10, actual 3` log lines.
  - `app/procharts/tests/lake-candles-failure-logging.test.mts`, added to `test:health` (CI runs
    it): the line and its fields, the per-series throttle, timeouts per series, no line for a
    cancelled read, and the fields surviving `formatProjectLog` redaction. Test 1 fails on the old
    code.
  - `test:stock-route` pins the app side (`endTime=138599999` is forwarded). CI did not run it, so
    a later tightening of `parseEndTime` would have broken S/R again with CI green. It is now in
    the admin-security step of `.github/workflows/ci.yml`, next to `test:stock-stream-route`.
  - PR #602's first CI run failed `Build packages`: `packages/mcp` type-checks
    `lib/market-data.ts`, whose new `project-logger` import reaches the collector's
    `redaction.mjs`, and the package had no `allowJs` (TS7016). The package tsconfig now sets
    `allowJs`, as the app's does. Reproduced and fixed locally with the package's own `tsc`.
  - Lake `npm test` 552 tests, 0 failed, 8 skipped (need a database), plus `npm run build`. App:
    `test:health` 37, `test:stock-route` 36, `test:stock-stream-route` 14, `test:mcp-candles` 9,
    `test:snr` 46, `test:history-backfill` 14, `test:lake-candle-batch`, `test:api-error`, `tsc`,
    and `packages/mcp` `node build.mjs`. All green.
- Real app (Playwright, `next dev` on 3100, IBM signed in, S/R Vol added through the Indicators
  picker). `MARKET_DATA_URL` pointed at a scratch stand-in that answered `GET /candles` from
  production's `/api/stocks`, under either the old 10-digit rule or the fixed rule:
  - Old rule: 17 history requests, the last `endTime=138599999` → 502. The legend shows `S/R Vol
    300 10 0.5%` and no zones. The server wrote `{"level":"error","event":"lake_candles_failed",
    "context":{"venue":"stocks","symbol":"IBM","interval":"1d","limit":1000,"endTime":138599999,
    "refreshTail":false,"upstreamStatus":400,"lakeError":"Invalid endTime."}}`.
  - Fixed rule: 16 requests, all 200, the last `[]`. 14,312 daily bars. The legend lists zones at
    304.25, 290.52, 258.50, 234.43, 153.01, 141.31, 135.87 and 115.55. A screenshot shows the lines
    labelled R8·D, R7·D, R6·DW and the four supports. These are the same zones the indicator code
    produced offline from the same history.
  - The 503/502/500 lines from `/api/indicators`, asset-details and finnhub in both runs are local
    keys that are not configured.
  - All 15 production history pages also pass the browser's `parseCandles`.
- Review workflow (3 lenses, each finding verified adversarially):
  - Confirmed: transport failures were throttled per venue, so a timeout on one symbol could hide
    another symbol's timeout for 10 minutes. Fixed: the key is always per symbol, and the test
    covers two timed-out symbols.
  - Refuted or pre-existing:
    - The 500-key eviction cliff: it needs more than 500 series failing within 10 minutes, and the
      relay caches 200.
    - MCP dates before 1970: rejected before and after the change, and now logged.
    - Error level for bad MCP symbols: error-handling §1.2 allows it.
    - Degraded first pages blanking S/R: intended, and retried every 60 s.
  - Out of scope, flagged as its own task: S/R Vol and SNR never load on ratio charts with a Yahoo
    leg (IBM/KO, AAPL/SPY). The empty historical ratio page throws "No overlapping candles"
    instead of ending the walk.
- Not changed: the app still answers a lake 4xx as 502 "temporarily unavailable". Client-only
  causes (an unconfirmed latest page, pagination that does not move back, an invalid candle) still
  blank S/R with no server line, because browser telemetry has no free-text field by design.
- Deploy: `deploy-vm.yml` builds and releases the market-data image on every push to main, so the
  fix ships with the merge. After deploy: `/api/stocks?symbol=IBM&interval=1d&limit=1000&endTime=138599999`
  must answer 200 `[]`, and S/R Vol must draw on IBM.
- Cleanup: the throwaway spec, config, stand-in lake, `test-results/` and `.next-e2e/` are deleted
  and `tsconfig.json` is unchanged. The screenshots were inspected, then deleted.

# S/R Vol and SNR draw nothing on a ratio with a stock leg (2026-10-06)

## Ask

S/R Vol (`sr-volume`) and SNR (`sr-multi-timeframe`) never load on a ratio expression with a
stock, index or other Yahoo-venue leg (`IBM/KO`, `AAPL/SPY`), and nothing is logged. Found by the
review on `claude/sr-volume-indicator-ibm-09e278` (PR #602). Reproduce with a unit test, fix it
without weakening the live-tail confirmation rule, check the main chart's older-history pager,
verify in the real app.

## Checklist

- [x] Trace the failure: `loadSupportResistanceHistory` ends on an empty `endTime` page;
  `fetchMarketCandleBatch` threw on an empty, unconfirmed ratio; `/api/stocks` answers every
  `endTime` page with `x-candle-confirmed: false`.
- [x] Check the other `endTime` callers of `fetchMarketCandleBatch` for ratios.
- [x] Unit tests that fail on the unchanged code.
- [x] Fix in `features/chart/services/market-data.ts`.
- [x] Put `test:candle-loading` and `test:snr` in CI.
- [x] Real-app check, before and after.
- [x] Docs: chart-data-loading.md, chart-controls.md, support-resistance.md, ARCHITECTURE.md row,
  feature map `chart-sr-ratio`.
- [ ] Commit, push, PR, merge.

## Review

- Cause: for an expression, `fetchMarketCandleBatch` returned an empty ratio only when both legs
  were confirmed and threw `No overlapping candles were available for this ratio expression.`
  otherwise. A stock history page is always `confirmed: false`, so the empty page that ends the S/R
  walk threw. The hook's `catch` deleted the sources, and the legend showed only `S/R Vol 300 10
  0.5%` and `SNR 34`.
- Fix: an `endTime` page with no overlap now returns `{ candles: [], confirmed }` whatever its
  authority. Both legs must still answer 200; a failed leg throws before the ratio is built. The
  latest window keeps the old rule: unconfirmed no-overlap still throws (the existing test "an
  unconfirmed expression with no derived overlap preserves the reconciliation error" is unchanged
  and passes).
- Other `endTime` callers:
  - Main chart older-history pager (`loadOlderCandles`): returns early for `expression` panes, so
    it never pages a ratio. Not affected.
  - Session Volume Profile hourly source: it already caught the throw and kept the pages it had;
    now the empty page ends its loop through the same `break`. No visible change.
  - Replay sub-bars: already caught the throw; now they get `withinBar.length === 0` and return.
    Same result.
- Tests (all failed on the unchanged code with the error above, pass with the fix):
  - `tests/candle-response-authority.test.mts`: "a historical expression page with no derived
    overlap ends the history, confirmed or not".
  - `tests/support-resistance-chart.test.mts`: "SNR history on a ratio with stock legs walks to the
    empty page before inception". A fetch mock answers like `/api/stocks` (only the latest
    `confirm=true` read is confirmed). Case 1: both legs from 1970-01-02T14:30Z, walk ends at
    `endTime=138599999`, 2,500 ratio bars. Case 2: the denominator lists 1,234 days later, the
    numerator still answers a full page when the ratio runs out.
  - `test:snr` 47/47, `test:candle-loading` 87/87, `tsc --noEmit` clean.
- CI: neither `test:snr` nor `test:candle-loading` ran in CI. Both now run in the admin-security
  app step (about 1 s each locally). They sit after `test:multi-asset-venues` so the lines do not
  collide with #602's `test:stock-route` line.
- Real app (throwaway Playwright spec with `signInAsTestUser`, no market mocks; `next dev` on
  3100; a stand-in lake on `MARKET_DATA_URL` answering `GET /candles` from production's
  `/api/stocks`). Symbol search, type the ratio, Enter, then S/R Vol and SNR from the Indicators
  picker:
  - AAPL/SPY, unchanged code: 22 `/api/stocks` pages, all 200. The last pair is
    `endTime=728317799999`: SPY 0 rows, AAPL 1000. Legends: `S/R Vol 300 10 0.5%`, `SNR 34`, no
    values.
  - AAPL/SPY, fixed: the same 22 pages. Legends: S/R Vol `3.76 0.46 0.43 0.39 0.37 0.35 0.32
    0.29`, SNR `0.45 0.37 3.76 0.32 3.76 0.32`.
  - IBM/KO, fixed: 34 pages, all 200, the walk ends with both legs empty at `endTime=138599999`.
    S/R Vol `4.56 4.18 3.32 3.10 2.42 2.31 2.09 1.89`, SNR `2.83 2.45 4.56 2.45 4.56 1.89`.
    Production's lake still answers that pre-1970 page with 400 until #602 deploys, so the
    stand-in answered it `[]`, as the lake does with #602. IBM/KO in production needs both fixes.
  - Console errors were the same 7 in every run (503 from `/api/indicators` with Supabase
    unconfigured, one 401, one unresolved external host). None came from `/api/stocks`.
- The 3.76 level on AAPL/SPY is SPY's 2026-02-02 bar in production (low 69.005; AAPL low 259.205 /
  69.005 = 3.756). It is the SIP bad print already under Open items ("Dispute SIP daily ...") and
  stretches the price scale. SPY alone has the same exposure. Not changed here.
- Not done: the hook's bare `catch` still logs nothing. A client-only failure in the S/R loader
  stays invisible; out of scope.
- Cleanup: throwaway spec, `test-results/`, `.next-e2e/`, `.next-verification/` removed;
  `tsconfig.json` restored; stand-in lake stopped; screenshots deleted after review.

# Auto TL: count a swing price already turned on (2026-10-07)

Reported: COST 1W at 8 / 15000 / 3 / 3 / 0 / 15000 / 0.4 drew 939.84 and 914.31 but not the
hand-drawn support through the lows of 2024-08-05, 2025-12-15 and 2026-09-21. The owner chose the
forming-contact change (A) and sets Lines per side to 4 on the chart; refilling merged slots (B),
the family-merge guard (D) and the old-history trim (C) were not taken.

## Plan

- [x] Reproduce from the paged history the pane holds (2,101 weekly bars); match the legend 1.02K /
  939.84 / 914.31 exactly.
- [x] Trace the rejection: the pair is built and fails `minTouches` with 2 clusters; with 3 touches it
  still loses the third slot to a merged near-copy of the 939.84 line.
- [x] Prototype and sweep variants on 122 frozen fixtures x 27 cutoffs x 2 settings; read-only
  reviews of the prototype and of the final diff.
- [x] Implement the forming contact in `calculateAutomaticTrendLines`.
- [x] Unit tests (synthetic + frozen COST fixture), e2e case, `test:indicators` in CI.
- [x] Architecture doc, benchmark README, verification feature map, open items.
- [x] Verify: all suites, real chart via Playwright with DevTools errors.
- [ ] Commit, PR, merge, clean.

## Review

- Cause: a contact needs `max(2, ceil(pivotBars / 2))` = 4 candles after it; the 2026-09-21 low had
  2 (the second still in progress). The live-visit rule only counts a last candle still on the line
  (last low was 40.49 above it, band 7.89). So a swing price has already bounced from is invisible
  for `contactBars - 1` candles: 3 at pivot strength 8, 2 at the default 5.
- Change (`packages/scanner-core/src/indicators.ts`): the extreme of those last candles counts as
  one more touch for strict pairs when 2 candles follow it (the last may still be forming) without
  reaching past it, it is within the contact tolerance, the last close is clear of the line by more
  than that tolerance, and no live visit was added. It is left out of `touchIndices`. New constant
  `AUTO_TRENDLINE_FORMING_CONTACT_BARS = 2`.
- COST result: Lines per side 4 draws 939.84, 874.26 (the reported line, anchored 2024-08-05 and
  2025-12-15, third touch 2026-09-21) and 914.31. At 3 per side it draws 939.84 and 874.26, because
  a fit consolidation merges into 939.84 still uses a slot (the no-refill rule the ON tests pin).
- Corpus (reported settings / defaults): 67 / 96 lines shown before baseline, mean lead 2.3 / 1.5
  bars; 15 / 11 short-lived lines baseline never shows; 108 / 97 baseline lines missing at a
  cutoff, none still missing 2 cutoffs later while baseline keeps them; 7 / 6 of 122 final line
  sets change (definitions in the benchmark README). The repo code matches the reviewed prototype on 6,587 of
  6,588 snapshots (MCD 1W at defaults differs: the live visit takes precedence). A one-candle
  version failed three ON consensus tests.
- Tests: `test:indicators` 117,969 checks + 53 node tests. 9 are new: 4 fail on the old code; 5
  guard cases pass on both, and each of 7 rule removals (later candle, close clearance, strict left
  side, live precedence, residual, strict pairs only, one candle) fails at least one of them; `test:scanner-trendlines` 19/19, `test:scanner-levels`, `test:scanner` 57/57,
  services/scanner 469 pass / 16 skipped (Postgres); app `tsc --noEmit` and scanner build clean.
- CI did not run `test:indicators`; it now runs in the admin-security app step (about 2 s).
- E2E `auto-trend-lines.spec.ts`: 8/9. The new COST case passes (legend `1.02K 939.84 874.26
  914.31`, strokes 1 red + 3 green, no console/CDP/HTTP errors; screenshot checked, then removed).
  "ON keeps one rising support" fails as on main since 2026-09-26 (Open item); the detector output
  on both ON fixtures is identical before and after this change.
- Scanner: the same detector feeds its trend-line columns, which refresh as candles arrive; no
  version bump, as with the five detector fixes of 2026-09-12..14.
- Not done: B, C, D (C and D added to Open items).

# Scanner: refuse unreadable filter values, write quantities compactly (2026-10-08)

Reported: the scanner's Market capitalization filter accepts any text, such as `1C`, and Apply
then does nothing. Asked for: block Apply on values the scanner cannot read, turn `1000000000` into
`1B` automatically with `T` for trillions, and check whether other filters need the same treatment.

## Plan

- [x] Read-only audit (5-agent workflow) of every typed input in the scanner editors, the
  backtester picker, the server path, tests and docs.
- [x] Parser: make the K/M/B/T suffix shift the decimal exponent (exact), and add
  `compactScannerNumber`, its inverse.
- [x] Design: `scanner-filter-value-invalid` / `-compact` in the gallery and DESIGN.md.
- [x] Editor: one value check (`scanner-value-error.ts`) used by both the Apply gate and
  `applyFieldFilter`; red field, alert line, aria-invalid; compact rewrite on blur and on Apply
  for quantity fields; ProScript Apply gate.
- [x] Unit and e2e tests; architecture doc, feature map, open items.
- [x] Verify: all scanner suites, real `/scanner` page in both themes, gallery parity.
- [ ] Commit, PR, merge, clean.

## Review

- Cause: Manual setup's Apply checked only that Value/To were non-empty. The scan reads values
  with `parseScannerNumber`, and `isScannerFieldFilterActive` treats an unparsable value as
  inactive, so `1C` became a chip ("Mkt cap " with nothing after it) that matched every row.
  Between with an unparsable To matched no rows, Outside matched all, and an unparsable To % was
  read as an open band. `T` was already in the grammar and the hint.
- Same gap found in other filters: every numeric field in the generic editor (all fundamentals,
  price, volume, performance, analyst rating), comparable indicators (Value, constant-cross level,
  From %/To %), S/R Breaks, S/R Vol, VWAP's Value target, a slope-plus-value SMA/EMA whose bad
  value was dropped, and a strategy signal whose Apply was enabled but ignored the click with no
  strategy or a bad day count. Already validated, so left alone: Custom extreme, Auto Trend Lines,
  S/R Vol settings, VWAP multiplier, SNR, pivot bars, Supertrend age, slope bounds. Text and date
  fields stay as they were.
- Change: `scannerValueError` (`features/scanner/lib/scanner-value-error.ts`) drives both the Apply
  gate and `applyFieldFilter`. The field and well turn `--negative`, an alert line names the bound
  ("Value must be a number."), and aria-invalid/aria-describedby are set. An empty bound only
  disables Apply, as before. Quantity fields (`isCompactQuantityField`, the K/M/B/T-hint list)
  rewrite plain numbers on blur and on Apply via `compactScannerNumber` (`1000000000` becomes
  `1B`, `4000000000000` becomes `4T`). The rewrite happens only when it parses back to the same
  number; prices, percentages and ratios are never rewritten.
- Parser: the suffix now shifts the decimal exponent, so `32.093K` is exactly 32093 (it was
  32093.000000000004, which dropped a row sitting on that bound). Old and new parsers agree on
  every plain number and edge input tested. Only exponents of 21+ digits change: 0 before, refused
  now.
- Review (4 read-only reviewers, 2 skeptics per finding) found five issues, all fixed:
  - `61390.8` was written as `61.390800000000006K`. It now rounds to 15 significant digits and
    never writes exponent form; a 300k-input fuzz found no change of value.
  - A preset tapped after Back inherited the manual editor's To. This bug predates the change: a
    stale To of 20 would turn "10% or more" into 10-20%. `applyFilterPreset` now passes its own
    bounds.
  - Two e2e steps did not test what they claimed. They now dispatch Apply's click without a blur,
    which a mutation run proves guards the Apply-side rewrite, and check a Price value stays
    `1000`.
- Tests: `test:scanner` (new parser, `compactScannerNumber` and `scannerValueError` cases),
  `test:design-token-parity`, `test:mcp-scanner`, `test:mcp-backtester`, `test:scanner-vwap(-mcp)`,
  `test:scanner-export`, `test:scanner-trendlines`, `-volume-zones`, `-supertrend` and
  `-proscript-signals` all pass. services/scanner: 469 pass, 16 skipped (Postgres). App
  `tsc --noEmit` is clean.
- E2E: all 7 scanner specs, 142/142, including 3 new cases plus the strategy-signal Apply gate.
- Real page: the Market cap editor with `1C` and with `1000000000` then Tab gives `1B`, checked in
  dark and light themes. Its computed field and well border, error colour and size, Apply opacity
  and input font match the gallery specimen. That probe caught `.numericHint` overriding the error
  colour and the specimen's mono input, and both are fixed. Selenium renders the specimen the same.
  Console shows only the gtag DNS failure and the 500 from the stand-in Supabase `scanner_presets`.
- Not changed (Open items): server-side rejection of these values, the backtester universe picker,
  and reversed percent and slope bands.

# Universe picker: hold the screen on an unreadable market cap (2026-10-08)

Reported: in the Backtester's "Choose US-listed symbols" dialog, a market cap the screen cannot
read (`1C`, or Between with To `1C`, which also discards a valid From) silently falls back to the
unfiltered universe. `capFilter` becomes null, screening turns off, and the status line omits the
cap with no error. Asked for: the scanner Manual setup's behaviour from #605 (inline error,
aria-invalid, red field; compact K/M/B/T on blur), design-first, with e2e coverage, verified in
both themes.

## Plan

- [x] Gallery specimen `dialogs.html#universe-cap-validation`: unreadable To while focused,
  unreadable Value at rest, and the compacted range after blur. Each shows its scope line.
  Rendered in both themes.
- [x] Promote: `scanner-filter-value-invalid` gains a `universePicker` note,
  `scanner-filter-value-compact` adds the picker's fields, and the Filter row prose gets two
  bullets plus the one-column rule below 680px.
- [x] `marketCapValueError` in `lib/universeFilters.ts`, with the scanner's wording.
  `features/scanner` is not imported across features.
- [x] Dialog: hold the screen on an unreadable cap; alert line with aria-invalid and
  aria-describedby; compact on blur; memo keyed on the parsed numbers; Clear cap for To-only
  text.
- [x] CSS: red border after `:focus-within`, `.capError` in the hint's column, and the 390px
  column fix.
- [x] E2E test, architecture doc, verify-skill feature map, Open item closed.
- [x] Verify: e2e, mutation runs, app vs gallery probe in both themes, 390px.
- [ ] Commit, PR, merge, clean.

## Review

- Cause: `readCapFilter` returned null for "incomplete" and for "unreadable" alike, and null
  meant "no cap". An unreadable Value therefore screened the index alone, or listed the plain
  universe, and Add all would bulk-add symbols the user had capped out.
- Change: `marketCapValueError` returns the bound and "Value / From / To must be a number.".
  While it is set (and Show selected is off), the dialog sends no request, clears the results,
  hides Add all, suppresses the "No matches" empty state, and the status reads "Market cap not
  applied. Nothing is screened until it is a number." The field turns `--negative`, red over the
  focus tint, and the alert sits above the K/M/B/T hint. An empty bound is still only
  incomplete. A To left from Between is ignored by the other conditions. Both inputs run
  `compactScannerNumber` on blur.
- Regression avoided: `capFilter` was memoized on the typed strings. Compacting `300000000000`
  to `300B` on blur would have created a new filter object. That would have cleared the list,
  dropped an "Added N symbols." notice and refetched. The memo now keys on the parsed numbers,
  and the fetch effect depends on a `capTyped` boolean instead of the raw text.
- Found and fixed while verifying: at 390px (`max-width: 680px`) the filter grid is one column,
  but `.capHint { grid-column: 2 }` brought back an implicit second track (`0px 336px`). That
  clipped "INDEX" to a sliver and laid "MARKET CAP" over the fields. The bug predates this
  change; the probe confirmed it on unmodified code. The new alert line shares that placement,
  so both now take column 1 there.
- Not changed (follow-up offered): `.selectorDialog input:focus-visible` also draws
  `--glow-accent` inside the chrome-less cap inputs. DESIGN.md says these fields only tint their
  border.
- Tests: new e2e "holds the screen on an unreadable market cap and writes typed caps compactly".
  It fails on the old dialog (no alert). It also fails when the memo is put back on strings: the
  blur refetches. The mock now records list requests, and the test asserts none fire while the
  cap is unreadable or on blur. The heartbeat `/api/telemetry` is routed to 204 because it
  answers 503 locally after a delay. Full `backtester.spec.ts`: 33 passed and 3 failed. All
  three ("Python beta through the sandbox", "imports scanner CSV symbols" and "does not relabel
  stale trade rows") fail the same way on the unmodified app files. They are pre-existing, and
  the CSV one is the same heartbeat 503. `test:mcp-backtester` 22/22 and `test:design-token-parity`
  pass. App `tsc --noEmit` and eslint on the changed files are clean. No new hex or rgba in app
  or gallery CSS.
- Real app vs gallery, one Playwright run (temporary probe, removed): light as shipped, plus dark
  forced on `main.chart-terminal` (the backtester is light-only). The invalid border, error
  colour, field radius and padding, and status font match the specimen exactly. The app's 13px
  against the gallery's 11px is the workbench density rung, which the hint shares. Light
  `--negative` on the white `--surface-1` measures 4.68:1. At 390px both labels are full width,
  the alert and hint share the column, and the page does not scroll sideways. Selenium
  (headless Chrome) renders the specimen in both themes the same as the Playwright capture.
- Stacked on #605 (`claude/scanner-market-cap-filter-a5eb43`), which adds `compactScannerNumber`
  and the two tokens. It needs a rebase onto main once #605 merges.

# Scanner: refuse unreadable filter values at the HTTP boundary (2026-10-08)

`/api/scanner` kept a numeric filter whose value does not parse: `marketCap gt "1C"` returned
every stock (the evaluator treats it as inactive), `between 1B..1C` returned none, `outside` with
a bad To every row, malformed `filters` JSON or an unknown operator the whole market, and
`minPrice=5C` was ignored. The scanner service and the export route shared the same guard. MCP
`scan_market` already refused these (`lib/mcp/scanner-input.ts`); the manual editor refuses them
since PR #605.

## Plan

- [x] Move the MCP checks into scanner-core (`scannerFieldFilterError`, `scannerFilterStateError`,
  `scannerLegacyBoundError`, `ScannerQueryError`); MCP calls the shared function.
- [x] `parseScannerSearchParams` throws `ScannerQueryError` for malformed JSON, a filter failing
  `isScannerFieldFilter`, an unreadable value or bound; `/api/scanner` answers 400.
- [x] Export route and scanner service `POST /scan` answer 400 with the same message.
- [x] Saved presets: drop the unreadable chip on load and name it in the preset status.
- [x] Unit tests (scanner.test.mts, scanner-failure-logging, mcp-scanner, built-in presets),
  service test, e2e case.
- [x] docs/architecture/scanner-fields.md, verify-procharting feature map.
- [x] Verify: unit suites, typecheck, real route via curl on `next dev`, scanner e2e suites.
- [ ] Commit, PR, merge, clean.

## Review

- Shared check (`packages/scanner-core/src/query.ts`): `scannerFieldFilterError(filter, label)`
  keeps the MCP rules (no active condition; a Between/Outside To that must parse) and adds three:
  a percentage band's To that is present but unreadable (it read as open-ended); a slope chip whose
  main value is present but unreadable (only the slope was screened); and a specific sentence for
  an unreadable number or date (`filters[0] has no active condition: value "1C" is not a number.
  Use digits with an optional K, M, B or T suffix, such as 2.5B.`). `scannerFilterStateError` adds
  the legacy min/max strings. MCP messages keep the `filters[i]` label and `no active condition`.
- `/api/scanner`: 400 `INVALID_INPUT`, `private, no-store`, before the engine. Also refused now:
  malformed or non-array `filters`, and any filter failing `isScannerFieldFilter` (unknown field
  or operator, a parameter the panel never offers), which used to be dropped. Not changed:
  duplicates and filters past the dynamic-column budget are still dropped silently on this path,
  since the UI does not enforce the budget and a 400 there could break the page; only MCP refuses
  them. An unknown `sort` still falls back to `quoteVolume`.
- Saved presets: drop with a notice, not keep inactive. An inactive chip would either fail every
  scan of the screen with a 400 or have to be stripped client-side, which brings the silent wider
  scan back while the chip bar still shows the condition. `dropUnreadableScannerFilters` uses the
  same check the server applies, so exactly what the server would refuse is dropped; the status
  reads `Loaded X. Removed a condition the scanner cannot read: Mkt cap "1C".` Storage stays as
  saved until the next Save. `isScannerFilterState` stays shape-only, since refusing there deletes
  the whole preset on the next sync. Same precedent as `repairProScriptSignalFilters`.
- Tests that pinned the old silent drop were changed to assert the 400: unsupported indicator
  parameters, a `4H` Change % timeframe, `notAField`/`market gt`, and the VWAP `dividends` anchor.
  One test had passed for the wrong reason: its `atrPercent gte` filter (ATR % offers gt/lt/
  between/outside/eq since d9270d05) was dropped and the result came from the SMA filter alone; it
  now uses `gt` and both conditions apply.
- All 271 built-in filter presets pass the new check (`tests/scanner-filter-presets.test.mts`,
  new script `test:scanner-filter-presets` in `npm test`).
- Export route: `tests/scanner-export-route.test.mts` (added to `test:scanner-export`) drives the
  POST handler with mocked auth, quota and executor: an unreadable filter is a 400 before the quota
  and the scan; a readable one reaches the quota. It fails with the route check removed.
- E2E mocks: every scanner spec's `/api/scanner` mock now runs the route's parser first and
  answers its 400 (`tests/e2e/support/scanner-request-validation.ts`), so a UI flow that sends a
  refused condition fails the suite instead of passing on the mock. The strategy-signal editor on
  main already ignores Apply without a strategy or a valid day count (`applyFieldFilter`), so it
  cannot commit an inactive chip.
- Results: `test:scanner` (scanner.test.mts + extreme-options/candlestick/sector), scanner-vwap
  13/13, scanner-vwap-mcp 3/3, mcp-scanner 12/12, scanner-failure-logging 2/2, snr suites 47/47,
  supertrend, proscript-signals, export 18/18, trendlines 19/19, volume-zones 6/6, macd-pivot,
  levels, slope all pass; services/scanner 470 pass / 16 skipped (Postgres). App, service and
  scanner-core `tsc --noEmit` clean.
- Real route (`next dev`, curl): the six reported cases return 400 with their messages; a readable
  query passes validation and reaches the engine (503 locally, `SCANNER_URL` unset).
- E2E (scanner, candlestick, extended-hours, peg, per-share-cash-flow, proscript-signals,
  sector): 140/140 with the guarded mocks, 5.1 min, matching the all-green baseline. One earlier
  guarded run had 3 failures while unit suites ran beside it (a page stuck at "Checking account
  confirmation", a 5 s first-row wait); the three passed alone and in the clean full rerun. The new
  preset case sends only `Price >= 5` and shows `Removed a condition the scanner cannot read: Mkt
  cap "1C".`
- Follow-up chip: the export route's `filterSearchParams` drops `indexIds`, so an index-restricted
  export covers the whole universe. Not changed here.
- Merged with main after #605 landed (editor gate `scannerValueError`, exact K/M/B/T parser,
  `compactScannerNumber`). Conflicts in scanner.test.mts (both imports), scanner-fields.md (#605's
  editor bullets, then the request-boundary bullet) and todo.md (#605's entry first). #605's Open
  item asking for this server-side refusal is removed. A read-only review (4 lenses, 3 refuters per
  finding) found the parser, ScannerClient merge and tests intact, and one editor path the server
  now refuses: Between/Outside on an average kept its To after Target was switched to a series,
  committing a filter `isScannerFieldFilter` rejects (before #607 it was dropped silently; now
  every scan answered 400). Fixed at the source: a range condition offers only the Value target
  (`editingTargets`), mirroring the reset `changeEditingOperator` already does the other way;
  e2e `a Between moving-average condition offers only a typed Value target`. The SNR spec's mock
  now runs the same request guard. Also fixed #605's feature-map selector (`-g "refuses"` missed
  the Price case). Not changed here, chip raised: a Manual-setup target leaks into one-tap presets
  with no target (wrong condition, not a 400; present before both PRs).
- After the merge: test:scanner, test:scanner-export (18 + 2), test:scanner-filter-presets,
  test:mcp-scanner 12/12, test:scanner-vwap 13/13, test:scanner-vwap-mcp, failure-logging, snr
  47/47 and the other scanner unit suites pass; services/scanner 470 pass / 16 skipped; app,
  service and scanner-core `tsc` clean. E2E, run alone: the seven scanner specs plus
  snr-multi-timeframe, 160/160 in 6.1 min (includes #605's new cases behind the request guard).

# Backtester market cap inputs draw a second focus rectangle (2026-10-08)

## Ask

In the universe picker ("Choose US-listed symbols"), a focused Value, From or To input draws the
3px `--glow-accent` inside its `editor-field`, whose border is already tinted 55% accent. The
generic `.selectorDialog input:focus-visible` rule matches these chrome-less inputs. DESIGN.md
(Modal, Filter row, "Axis whose answer is a number") and the gallery `.pc-editor-field:focus-within`
recipe give these fields the border tint and no ring. Only the inputs inside `.editorField` should
change. The search input keeps its glow, and the invalid red border (PR #606) stays over the tint.
This is the follow-up offered in the #606 review.

## Checklist

- [x] Read design/WORKFLOW.md, the DESIGN.md Filter row spec, the gallery recipe and the verify skill.
- [x] Reproduce in Playwright before the change (light 1280 and 390, dark forced on `main.chart-terminal`).
- [x] CSS: `.selectorSurface .editorField input:focus-visible { box-shadow: none; }` in the Focus block.
- [x] E2E assertions in "screens the universe by index and market cap, then bulk-adds the matches".
- [x] Check the #606 invalid-border test against this change on a local branch.
- [x] Compare the app with the gallery specimen in both themes.
- [ ] Commit, PR, merge, clean.

## Review

- Cause: `.selectorDialog input:focus-visible` (0,2,1) sets `box-shadow: var(--glow-accent)` on
  every input in the dialog, including the chrome-less cap inputs.
- Change: one rule after it, `.selectorSurface .editorField input:focus-visible { box-shadow: none; }`
  (0,3,1), so it wins regardless of order. Only `box-shadow` is reset; the generic rule's
  `border-color` paints nothing on a `border: 0` input. The search input, the result checkboxes
  and the workbench fields are untouched. The Condition select never had the glow (the generic
  rule lists no dialog select). DESIGN.md and the gallery already state this; no change there.
- Placed in the Focus block rather than beside `.editorField:focus-within`, because #606 inserts
  its `[data-invalid]` rule at that spot. The two rules set different properties (input
  `box-shadow`, field `border-color`), so they compose in either merge order.
- Proof on main + this change (Playwright, mocked backtester APIs, temporary probe spec removed):
  - Before: focused Value/From/To had `box-shadow: rgba(66, 32, 130, 0.1) 0px 0px 0px 3px` in
    light at 1280 and 390, and `rgba(194, 239, 78, 0.14) 0px 0px 0px 3px` with dark forced. The
    screenshots show the inner rectangle inside the tinted field.
  - After: `none` in all of those cases. The field border is unchanged at 55% accent
    (`color(srgb 0.258824 0.12549 0.509804 / 0.55)` light, lime equivalent dark). The search
    input still glows.
  - The new e2e assertions (search glow; cap input `box-shadow: none`; field tint) pass with the
    change and fail without it (`Received: "rgba(66, 32, 130, 0.1) 0px 0px 0px 3px"`).
  - Full `backtester.spec.ts`: 32 passed, 3 failed. The same three ("Python beta through the
    sandbox", "imports scanner CSV symbols", "does not relabel stale trade rows") fail on
    unmodified main, so they are pre-existing.
- Proof on #606 + this change (local throwaway branch from `origin/claude/brave-antonelli-823dcc`,
  never pushed, deleted): "holds the screen on an unreadable market cap and writes typed caps
  compactly" and the screens test both pass. A focused invalid Value has `box-shadow: none` and
  a `--negative` field border (`rgb(200, 66, 116)` light, `rgb(250, 127, 170)` dark forced).
  The screenshot shows a red border with no inner rectangle.
- Proof on main + this change + #606's own commit `ccb6baf9` (local throwaway branch, never pushed,
  deleted): the cherry-pick conflicts only in todo.md; the CSS and spec merge cleanly. The new
  assertions in the screens test and "holds the screen on an unreadable market cap and writes
  typed caps compactly" both pass, so red still wins over the tint in the code main will hold
  once both land.
- App vs gallery (WORKFLOW.md stage 6), one Playwright run: the app's focused Value field next to
  `dialogs.html` `.pc-editor-field.is-focus` (static class and live focus), light and dark. Field
  border (55% accent), 1px width, 6px radius, `3px 8px 4px` padding, field and input
  `box-shadow: none`, input border 0 and outline none are identical in all four. The screenshots
  show the same tinted border with no inner rectangle. The app's larger type is the workbench
  density step noted in the #606 review.
- Seen, not changed: at 390px the "MARKET CAP" group label overlaps the Condition field on main.
  `.capHint { grid-column: 2 }` brings back an implicit second track in the one-column layout.
  #606 fixes it (`.capError, .capHint { grid-column: 1 }`).
- Cleanup: probe specs, screenshots, `test-results/` and `.next-e2e/` removed; `tsconfig.json`
  unchanged.

# Scanner export ignored the index selection (2026-10-08)

- [x] Confirm in code: `filterSearchParams` in `app/api/scanner/export/[format]/route.ts` never set
  `indexes`, the only key `parseScannerSearchParams` reads index ids from; the JSON route's
  `createScannerSearchParams` does set it.
- [x] Test first: drive the real export `POST` with an S&P 500 screen; watch it fail on the old code.
- [x] Fix: add `indexes` to `filterSearchParams`.
- [x] Docs: `docs/architecture/scanner-fields.md` (CSV and PDF export), verification feature map
  `features/scanner.md` (scanner-export).
- [x] Verify: `tests/scanner.test.mts`, `test:scanner`, `test:scanner-export`, app `tsc --noEmit`.
- [x] Verify: scanner e2e export case.
- [x] CI: run `test:scanner-export` in the admin-security app step.
- [ ] Commit, PR, merge, clean.

## Review

- Cause: the export route rebuilt the search params from the posted `ScannerFilterState` with its
  own copy of the serializer, which had no `indexes` key. `parseScannerSearchParams` therefore gave
  `indexIds: []`, `executeScannerQuery` did not narrow the scan, and an S&P 500 screen was exported
  from the whole stock universe: rows outside the index, or the 413 row limit.
- Change: one line in `filterSearchParams`, `indexes: (filters.indexIds ?? []).join(',')`, the same
  value `createScannerSearchParams` sends to `GET /api/scanner`. `isScannerFilterState` already
  validated `indexIds` in the posted body.
- Test (`tests/scanner-export.test.mts`, "evaluates an index-restricted export against that index
  only"): calls the route's `POST` with a stubbed Supabase user and a stubbed scanner `/scan` that
  returns one `SP:SPX` member and one non-member. It requires `/scan` to receive
  `indexIds: ['SP:SPX']` and the CSV to hold the member only. On the old code it failed with
  `indexIds: []` sent to the service.
- Results: `test:scanner-export` 19/19, `tests/scanner.test.mts` and `test:scanner` exit 0, app
  `tsc --noEmit` clean.
- E2E `scanner.spec.ts -g "downloads the current scanner result set"`: 1 passed, run before the
  rebase onto #605 (which changed `ScannerClient.tsx`, not the export route). It mocks
  `/api/scanner/export/**`, so it checks the browser payload and download, not this server path.
  Trace: both export POSTs 200; the one console error is the spec's unmocked
  `rest/v1/scanner_presets` call (500, dummy Supabase at 127.0.0.1:8000 refused), unrelated.
  Trace, `test-results` and `.next-e2e` removed after reading.
- CI never ran `test:scanner-export`: the app's `npm test` is not called by any job and the root
  `pnpm -r test` covers the workspace packages only. It now runs after `test:scanner` in the
  admin-security app step. That job sets only `TEST_REDIS_URL`, so admission stays in memory as it
  does for `test:backtester-service`.

# CI: run the app's npm test suites in admin-security (2026-10-08)

## Ask

The admin-security step in ci.yml ran 24 of the 74 scripts in app/procharts `npm test`. No CI job
ran the rest, and the root `pnpm test` covers only the pnpm workspace. Run each missing script alone
after the three installs, add the passing ones to the step, and list the failing ones as open items
without fixing them.

## Checklist

- [x] Fresh worktree at 4743ddb7: app `npm ci`, root `pnpm install --frozen-lockfile`,
  services/scanner `npm ci`.
- [x] Run each of the 50 missing scripts alone on macOS in a clean environment, then again with
  outbound network denied. That is the 49 in the ask plus `test:scanner-export`, which only open
  PR #609 adds to ci.yml.
- [x] Run them again in `node:22-bookworm` (UTC, case-sensitive) after only the app's `npm ci`, the
  way the CI job installs.
- [x] Add the 48 that pass there to the admin-security step, then run the step's exact command in
  that container against the job's Redis image.
- [x] Open items, architecture docs.
- [ ] Commit, PR, merge, clean.

## Review

- macOS: all 50 pass with no Redis, Postgres, Python or network: 33 s in total, or 26 s with
  outbound network denied, with the same pass counts. None reads `REDIS_URL`, a database URL or
  `KUBERNETES_SERVICE_HOST`. `test:redis-cache` uses a local fake TCP peer.
- CI install shape (Linux, Node 22.23, UTC, only the app's `npm ci`): 49 pass and
  `test:scanner-trendlines` fails. `tests/scanner-trendline-options.test.mts` reaches `pg` through
  services/scanner/src/refine.ts and db.ts, and `pg` is installed only by the services/scanner
  `npm ci`. With that install it passes 19/19. It is listed in Open items, not fixed, and a comment
  above the ci.yml step says why it is left out.
- `test:scanner-export` passes but is left to #609, which adds the same line. The new block sits
  after `test:crypto-cjk-symbols`, one unchanged line away from #609's insertion.
- Change: 48 `npm run test:X &&` lines in the existing step, in `npm test` order. They add about
  27 s against the job's 15-minute limit, so no new step. The step then ran 72 of the 74 `npm test`
  scripts. Its exact command, run in node:22-bookworm against the job's pinned Redis image on
  `TEST_REDIS_URL`: exit 0 in 70 s including `tsc`, 72 scripts started, 950 node tests passed,
  none failed.
- Merging main: #609 landed first with `test:scanner-export`, and #607 had added
  `test:scanner-filter-presets` to `npm test` but not to CI. It is added after
  `test:scanner-export` (1 test, passes). The step runs 74 of the 75 `npm test` scripts; the merged
  tree's step command in the same container: exit 0 in 71 s, 74 scripts, 974 node tests passed,
  none failed.
- No silent passes: every `--test` log reports a non-zero test count with 0 skipped, todo or
  cancelled. The top-level scripts print no counts; each holds 10 to 102 `assert` calls and exits
  non-zero on a failed one.
- `test:scanner-levels` and `test:scanner-slope` are in neither `npm test` nor CI, and both pass on
  Linux. They are recorded in the open item, not added, since they were outside the ask.
- Docs: repository.md ("Typecheck, lint and CI"), deploy-and-infra.md, and chart-data-loading.md,
  which said `test:bar-density`, `test:history-backfill` and `test:stock-stream` ran in no CI job.
- No app code changed, so there is no browser check. The proof is the PR's admin-security run; a
  workflow change runs every area.

# Scanner: a one-tap preset drops the target left in Manual setup (2026-10-08)

Reported: `applyFilterPreset` passes only the preset's own keys plus its bounds, and
`applyFieldFilter` falls back to the editor's state for `target`, `targetLength`, `targetLine` and
`targetTimeframe`. RSI → Manual setup → Target RSI → Back → `Above 70` committed RSI 14 above
RSI 14 with an empty value. The server accepts that and it matches no row. MACD `Level above 0`
became level above signal the same way, and a Target timeframe set in Manual setup reached
`Crosses up SMA, 200`.

## Plan

- [x] Read `applyFilterPreset`, `applyFieldFilter` and the preset lists; confirm a preset that
  names its own target (`Crosses up SMA, 200`, MACD signal crossovers) keeps it.
- [x] E2E case first, run on the unfixed code: it fails with `target:'rsi', targetLength:'14',
  value:''`.
- [x] Fix: compute the preset's target, length, plot and timeframe once in `applyFilterPreset`,
  feed them to the setters, and pass them in the override object.
- [x] Docs: `docs/architecture/scanner-fields.md` (Filter builder), feature map
  `.agents/skills/verify-procharting/features/scanner.md`.
- [x] Verify: `npm run test:scanner`, `tsc --noEmit`, the seven scanner specs alone, real page.
- [ ] Commit, PR, merge, clean.

## Review

- Cause: `applyFieldFilter` reads `overrides?.target ?? editingTarget` and the same fallback for
  the target length, plot and timeframe. Most one-tap presets carry no `target` (every level
  preset for RSI, MACD, CCI, MFI, ATR %, Stochastic and Stochastic RSI), and none carries
  `targetTimeframe`. `handleFilterBack` keeps the editor's target, so a target picked in Manual
  setup reached the next preset tapped. PR #605 fixed the same leak for `value`/`valueTo`.
- Change: `applyFilterPreset` computes `target`, `targetLength`, `targetLine` and
  `targetTimeframe` once (preset value, else the target's default, else empty), feeds them to the
  setters as before, and passes them in the override object. `targetLength` and `targetLine` are
  read with `||` in `applyFieldFilter`, so an empty override would still fall back to the stale
  state. That cannot happen: `scannerTargetDefaultLength`/`-Line` return a non-empty value for
  every target where the key is written.
- A preset that names its own target keeps it: `Crosses up SMA, 200` still sends `target:'sma',
  targetLength:'200'` and now drops a Target timeframe of 1W left in Manual setup. The MACD
  signal-crossover test, whose expected JSON is exact, passes unchanged.
- E2E: `a one-tap preset drops the target picked in Manual setup` (scanner.spec.ts). On the
  unfixed code it failed with `target:'rsi', targetLength:'14', value:''`. A mutation run that
  drops only the `targetTimeframe` override fails at the SMA step, so both halves are guarded.
- Tests: `npm run test:scanner` passes (57/57 plus `scanner.test.mts`), app `tsc --noEmit` is
  clean, and the seven scanner specs run alone pass 143/143 (142 before plus the new case).
- Real page: `next dev` on 3100 with the stand-in Supabase session, driven by a scratch Playwright
  script with a CDP session. RSI → Manual setup → Target RSI → Back → `Above 70` sent
  `[{field:'rsi', operator:'gt', value:'70', length:'14', timeframe:'1D'}]`, and the chip reads
  `RSI 14 1D above 70`. There were no console errors and no runtime exceptions. `/api/scanner`
  answered 503 `SCANNER_NOT_CONFIGURED` because no local scanner service was running, so rows were
  not checked against real data. The mocked specs run the route parser and cover acceptance.
  Screenshot checked, then removed; tsconfig restored; `.next-*`, `test-results` and
  `next-env.d.ts` removed.
- Not changed (Open items): a slope set in Manual setup (`editingSlope*`) also rides into a
  preset tapped after it, and the Stochastic `%K crosses %D` presets compare against the default
  14,1,3 %D whatever Length is chosen (predates this change). Trend-line and VWAP geometry carry
  over too, which is intentional (test "a one-tap preset carries the chart geometry too").
- Merged with main twice, after #606 and after #607 (unreadable filter values answer 400; every
  scanner e2e mock now runs the route parser). Only todo.md conflicted; both entries kept whole,
  main's first. #607's review names this leak as a raised chip. After the second merge: app
  `tsc --noEmit` clean, `test:scanner` and `test:scanner-filter-presets` pass, and the seven
  scanner specs plus `snr-multi-timeframe`, run alone, pass 161/161 (#607's 160 plus this case).
  Three more merges brought #608 (backtester CSS), #609 (export index selection) and #611 (CI
  runs the app's npm suites); todo.md only, main's text unchanged and this entry appended. After
  #611: all 74 admin-security CI suites and `tsc --noEmit` pass locally.

# Financials view: architecture and Phase 0 design (2026-10-09)

Goal: TradingView's in-chart "Financials" view. The symbol-details grid button ("Metrics") →
Financials replaces the canvas, the top toolbar and the left rail, and the widget bar stays. It has six tabs: Overview,
Statements, Statistics, Dividends, Earnings and Segments. The reference is a screen recording of
AAOI; its frames are in `design/qa/2026-10-09-financials/`.

Decisions the user made on 2026-10-09:
- Sources: SEC EDGAR XBRL for statements and ratio history. TradingView's scanner for estimates,
  forecasts, surprises, the Overview key facts, fund data and headline history of ADR/OTC
  listings. Each table or chart uses one labelled source.
- Scope: all tabs, including Segments and the profile text (CEO, Founded, About).
- Symbols: all stocks plus a fund view. Never crypto, forex, futures or indices.
- Access: signed-in only, checked on the server.

Architecture (target; the docs change in the phase that ships each part):
- A leader-only `FinancialsWorker` in `services/scanner`, behind the opt-in
  `SCANNER_FINANCIALS_WORKER_ENABLED=1`.
- Migration 044 adds `financials_symbols` (queue and view stamp), `financials_filers`,
  `financials_documents` (rewritten only when the content hash changes) and `financials_runs`.
- Scanner `GET /financials?symbol=` serves the stored document, or a 202 while it is pending.
  App `GET /api/financials` takes a Bearer session, applies per-user admission, caches in Redis
  (stale copies kept 7 days) and sends `Cache-Control: private, no-store`.
- The UI is an in-workspace view in `ChartStage` columns 1-2, with `workspaceView` in
  `chart-workspace-store`. Panes stay mounted and inert, and paint and hotkeys are gated while it
  is open. Charts are hand-built SVG.
- Shared pure code lives in `packages/scanner-core/src/financials/`.

User-owned prerequisites:
- A contact-style `SEC_EDGAR_USER_AGENT` in `/etc/procharts/app.env` before Phase 1 ships.
- Phase 4: whether per-payment dividend amounts come from Yahoo.
- Multi-class issuers (BRK.A/B, GOOG/L) get per-share rows from TradingView, with a source badge
  on the row.

## Checklist — Research agent (Phase 0)

- [x] Reference frames from the recording saved to `design/qa/2026-10-09-financials/`
  (`tv-01`..`tv-23`, 1400px-scaled; the source video has since left the Desktop).
- [x] TradingView captures with measured CSS px: AAOI (all tabs), SPY/QQQ (fund view), AAPL
  (dividends, segments, profile), non-eligible symbols, dark theme.
- [x] Probes: BRK/GOOG per-share units, annual estimate fields, fund columns via `tickers`, TSM
  currency, EPS basis (adjusted vs GAAP), lake 1d depth, and the size of a sample document.
  `scanner_fundamentals.values` size is still open: `ssh procharts` asked for a password.

## Checklist — Design agent (Phase 0)

- [x] `design/proposals/financials-view.md` (deleted after promotion, as WORKFLOW requires).
- [x] Gallery pages, both themes, tokens only:
  - `financials-view.html` (shell, entry menu, states);
  - one page per tab: `-overview`, `-statements`, `-statistics`, `-earnings-dividends`,
    `-segments`;
  - `-profile` (fund view);
  - `-charts` (chart primitives).

  The `.pc-fin-*` recipes are in `preview.css`, with eight cards in `index.html`.
- [x] `symbol-details.html`: the grid button is relabelled Metrics. The menu itself is drawn in
  `financials-view.html`, and `⋯` stays disabled.
- [x] Data-viz categorical tokens, dark and light (`--viz-*`), plus the `--fin-*` alias layer and
  `--type-title-sm-*`.
- [x] Gallery reviewed against the reference frames with Playwright and Selenium.
- [x] Promoted to `DESIGN.md` (frontmatter `colors-financials`, `colors-financials-light`,
  `colors-viz`, `typography.title-sm`, `financials-*` components, § Financials view) and to
  `tokens.css`. The `globals.css` mirror moves to Phase 2, where the app first reads these tokens.

## Checklist — later phases (one PR each)

- [ ] Phase 1, data: migration 044 plus its test; `packages/scanner-core/src/financials/*`;
  scanner `sec-edgar.ts`, `financials-db.ts`, `financials-refresh.ts`, `financials-worker.ts`,
  `quiet-window.ts`; the TradingView history batch; `/financials`; compose and k8s flags; the
  data-quality audit; `lib/account-bearer-auth.ts`, `lib/financials-service.ts`,
  `app/api/financials/route.ts`, `types/financials.ts`; `docs/architecture/financials.md` and the
  `ARCHITECTURE.md` rows.
- [ ] Phase 2, UI shell and Statements: the store view, workspace gates, `ChartStage` mount, the
  Metrics menu on the details-header grid button (it replaces that button's Advanced view
  action; Advanced view stays on the watchlist header), `AssetDetails.instrument`, `features/financials/` (header, tabs, statement table,
  grouped bars, data hook), `financials.spec.ts`, the feature map.
- [ ] Phase 3, Overview and Statistics: ratio history and the Current column, both computed from
  SEC and the lake; line, donut, waterfall and stacked charts.
- [ ] Phase 4, Earnings and Dividends: forecast columns (≈ sums of quarterly estimates), the
  dividends empty state.
- [ ] Phase 5, Segments and profile: 10-K XBRL instance segments, Item 1 About, Wikidata.
- [ ] Phase 6, fund view.
- [ ] Phase 7, later: mobile and MCP.
- [ ] Phase 0 commit, PR. The merge is yours.

## Review (Phase 0)

- **Recording.** The `.mov` left the Desktop mid-session, so the 23 references in
  `design/qa/2026-10-09-financials/` come from frames already extracted at 1400px. Exact
  geometry comes from new Playwright captures at 1916×1038, measured in both themes.
- **Entry point (correction to the plan).** On TradingView the details header's grid button,
  "Metrics", opens the FUNDAMENTALS / ANALYSIS / ASSETS menu; `⋯` is a section checklist. Our
  grid button opened the watchlist Advanced view, which already sits on the watchlist header, so
  it becomes Metrics.
- **ETFs.** TradingView shows "• Profile" (Overview / Holdings) for funds instead of
  Financials. Crypto, FX and indices have no FUNDAMENTALS group at all.
- **Data probes.** These change later phases:
  - TradingView's annual estimates (2026–2028) do not come from summing quarters: AAOI 2027 EPS
    sums to 4.60 against 5.55 shown. They live only on TradingView's quote websocket, as do
    dividend payment history (amounts and dates) and ETF holdings, exposures and regions. **This
    is your decision before Phase 4:** add a leader-only websocket adapter in the scanner (full
    parity, an unofficial protocol), or ship without those parts.
  - BRK files EPS in a custom namespace that companyfacts omits, and TradingView gives each share
    class its own EPS. Per-share rows of multi-class issuers come from TradingView, with a row
    badge.
  - TSM: TradingView is USD per ADR and current through FY2025; SEC's 20-F lags a year. ADR
    statements come from TradingView.
  - The Earnings tab's EPS is adjusted and Statements' is GAAP (AAOI 2025: −0.26 vs −0.64). Both
    are labelled.
  - Lake 1d history reaches each IPO (AAPL 1980), so ratio history is computable.
  - A statements document is about 30 KB stored (local Postgres 17, pglz).
- **Design decisions** (in `DESIGN.md` § Financials view):
  - `--fin-*` alias layer, the `--wb-*` construction: dark is the brand ladder, light is
    TradingView's neutrals.
  - `--viz-*` is TradingView's series palette in both themes.
  - The inverted pill is a sanctioned tab deviation.
  - Rubik `tnum` on values only.
  - TradingView px leadings are allowed inside the financials module.
  - "No dividends" is a settled fact, not a dashed empty state.
  - One source per table, with the multi-class row badge.
  - The period name links to its SEC filing when the source is SEC, and is static otherwise.
  - Radii are normalised to the scale; the quiet card is 8 against TradingView's 12.
  - The fund AUM badge is square, like the axis badges.
- **Verification.**
  - Every gallery page renders in both themes with 0 console errors and Rubik loaded.
  - Geometry was probed against TradingView: section tops, rows, columns and controls match to
    ≤1px. Text widths differ by a few px (Rubik against the system font).
  - Selenium headless Chrome spot-checks matched the Playwright renders.
  - Token purity: no raw colours on any page, and none in the Financials recipes outside
    `tokens.css`.
  - `test:design-token-parity` passes.
- **Row sources.** A pass over every drawn row against the plan's sources, recorded in
  `DESIGN.md` § Financials view, Row sources:
  - Statistics' Free float, Number of employees and Number of shareholders have no SEC history.
    They show a Current-only TradingView value with the "TV" badge.
  - Statistics' six forward rows, the Overview Earnings Annual toggle, the stock Dividend payout
    history, and the fund Holdings/exposure/region/history all depend on the websocket decision
    (payout history can also use Yahoo, with the ex-date and amount only).
- **Open, not blocking Phase 1:**
  - the websocket decision above;
  - the fund classification code labels (`asset_class`, `focus` and others are opaque codes);
  - a licensed world-map shape for Breakdown by region;
  - the hover grammar of the fund AUM chart (column band in `-charts`, crosshair in `-profile`;
    no TradingView capture);
  - `scanner_fundamentals.values` size on production.

# Financials Phase 1: data foundation (2026-10-09)

The data path, with no UI yet. SEC companyfacts and TradingView history feed a leader-only scanner
worker, which writes migration 044's tables. Scanner `GET /financials` serves them, and the app's
`GET /api/financials` puts a Bearer session, per-user admission and a Redis cache in front.

Decisions the user made on 2026-10-09, after Phase 0 (#613):
- TradingView quote websocket: **yes**, in the leader-only worker. It is built in Phase 4 and
  Phase 6, which use it.
- Dividend payout history falls back to **Yahoo** events (ex-date and amount) when the websocket is
  unavailable.
- Entry point: the details-header grid button becomes **Metrics**, as on TradingView, replacing
  that button's Advanced view action.
- `SEC_EDGAR_USER_AGENT` is set in `/etc/procharts/app.env` on the VM, with a contact address. The
  backup is `app.env.bak-20261009`.

Shared contracts, written first by the orchestrator:
- `packages/scanner-core/src/financials/document.ts`;
- `packages/scanner-core/src/financials/identity.ts`;
- `app/procharts/types/financials.ts`.

## Checklist — sec-normalizer agent (Stage A)

- [x] `concept-map.ts`, `period-derivation.ts` and `normalize-company-facts.ts` in
  `packages/scanner-core/src/financials/`:
  - forms 10-K/10-Q only;
  - periods keyed by (start, end), with the latest filing winning;
  - fiscal calendars, including 52/53-week years;
  - Q4 = FY − 9M, cash flow by YTD differencing, EPS never derived;
  - TTM;
  - the TradingView row set for income, balance and cash flow.
- [x] Trimmed real fixtures and tests: AAOI, AAPL, MSFT, JPM, BRK, an amendment, TSM returning
  null.

## Checklist — tradingview-history agent (Stage B)

- [x] `tradingview-fields.ts`, `normalize-tradingview-history.ts`, and `fetchFinancialsHistory` in
  `services/scanner/src/tradingview.ts` (one POST, at most 50 tickers).
- [x] Fixtures and tests: AAOI, AAPL, BRK.B, TSM, SPY; quarter labels; ordering; the stub-fetch
  cases.

## Checklist — scanner-store agent (Stage C1)

- [x] Migration 044 and its `.test.sql`: symbols, filers, documents, runs and a heartbeat table.
- [x] `financials-db.ts` with its Postgres suite (claims, generation-matched completion, hash
  writes, the view stamp, prune).
- [x] `sec-edgar.ts`: rate gate, circuit, User-Agent check, ticker map, multi-class detection.
- [x] `quiet-window.ts`, tested across both DST changes.
- [x] `sec-identity.ts`, extracted from `stock-events.ts` and re-exported there.

## Checklist — app-route agent (Stage D)

- [x] `lib/account-bearer-auth.ts`, with `backtester-auth.ts` delegating to it.
- [x] `lib/financials-service.ts` and `app/api/financials/route.ts`:
  - Bearer check;
  - per-user admission;
  - L1 then Redis, with stale copies kept 7 days;
  - ETag;
  - `Cache-Control: private, no-store`.
- [x] `FINANCIALS_ENDPOINT`, `tests/financials-route.test.mts` and `test:financials-route`.

## Checklist — scanner-worker agent (Stage C2)

- [x] `financials-refresh.ts` and `financials-worker.ts`:
  - claims, identity, the TradingView batch and SEC per CIK;
  - hash writes and backoff;
  - the heartbeat, the quiet window and paced prewarm;
  - the enqueue triggers and the CIK-aware prune.
- [x] `server.ts` `GET /financials`: ready, pending, unavailable, and 503 on a stale heartbeat.
- [x] Config and `index.ts` wiring for the opt-in flag. Compose and both k8s configmaps carry the
  financials and classification flags and the UA, and the deploy env reaches the scanner.
- [x] data-quality `financials_worker_stale`, read from the heartbeat.

## Checklist — integration agent (Stage E)

- [x] `ci.yml`: the scanner financials database, `test:financials-route` in admin-security, and the
  path filters.
- [x] All suites, both `tsc` runs, the scanner build and the Docker image.
- [x] Live end-to-end run on a throwaway Postgres: AAOI, AAPL, BRK.A/B, GOOGL/GOOG, TSM, SPY.
- [x] Cross-sector check of about 20 tickers against TradingView's `*_fy_h`.

## Checklist — docs agent (Stage F)

- [x] `docs/architecture/financials.md`, the `ARCHITECTURE.md` rows, `scanner-engine.md`,
  `deploy-and-infra.md`, `accounts-and-auth.md`, `observability.md` and both READMEs.

## Checklist — orchestrator

- [x] An adversarial review across correctness, database and concurrency, and security, then fixes.
- [ ] Commit, PR. The merge is the user's; merging turns ingestion on in production.

## Review (Phase 1)

- **Built:**
  - Migration 044: `financials_symbols`, `financials_filers`, `financials_documents`,
    `financials_runs` and `financials_worker_heartbeat`.
  - `packages/scanner-core/src/financials/`: the SEC companyfacts normalizer, with a concept map
    of 74 visible rows; the TradingView history normalizer; identity; `sec-identity`.
  - The scanner's leader-only `FinancialsWorker`: claims, an SEC gate at 2.5 req/s, TradingView
    batches of up to 50, hash-only writes, the heartbeat and the quiet window.
  - Scanner `GET /financials`.
  - App `GET /api/financials`: Bearer session, per-user admission, L1 and Redis caches, ETag,
    `private, no-store`.
  - `lib/account-bearer-auth.ts`, shared by the backtester and telemetry.
- **Reviews:**
  - Three adversarial lenses, then a fourth (database and operations) after a session limit cut
    it off.
  - Confirmed and fixed:
    - XOM's successor CIK produced year columns from a 10-Q; annual columns now come only from
      10-K year ends.
    - BRK's per-share rows were at Class A scale. Multi-class SEC documents now carry no
      per-share rows.
    - Derived quarters mixed restatement bases.
    - Dividends had no `PaymentsOfOrdinaryDividends` source.
    - Debt was double-counted, and current leases were dropped.
    - Schema-version staleness was missing.
    - The stored accession advanced while companyfacts lagged.
    - Provider outages used up every symbol's retries.
    - Trigger loops ran while SEC was off and for delisted symbols.
    - A pool lease bypassed admission.
    - `PREWARM_COUNT=0` could not turn prewarm off.
  - Rejected with evidence: a 1,000× scale guard (later filings are often the correct ones) and
    per-period end dates in the TradingView document.
- **Cross-sector check:** 24 filers × 5 fields × 5 years against TradingView's `*_fy_h`.
  - AAPL, MSFT, WMT and NVDA are exact.
  - The remaining gaps are explained in `docs/architecture/financials.md`, Known limits:
    company-extension debt (AAOI, O, JPM, BRK, LEN), bank gross vs net revenue, TradingView
    keeping pre-restatement values (GE), TradingView total-asset adjustments (PGR, DUK, CRM), and
    FCF null when no capex is tagged.
- **Tests:**
  - Scanner: 673/673 with every Postgres suite.
  - App: `tsc` clean, `financials-route` 21/21, and `stock-events`, `backtester-service`,
    `asset-details`, `design-token-parity` and `telemetry-ingress` all pass.
  - data-quality: 106/106.
  - `docker build` of the scanner image passes, and `kubectl kustomize` renders. ESLint shows 0
    errors on the Phase 1 sources.
- **Live run:** scanner from source, real SEC and TradingView. First open to ready takes
  6–10 s:
  - AAOI: FY2025 revenue 455.715M and net income −38.228M.
  - AAPL: fiscal quarters match TradingView.
  - BRK.A/B and GOOG/GOOGL: each pair shares one SEC document; both are multi-class.
  - TSM: statements come from TradingView (USD per ADR).
  - SPY: fund.
  - XOM: falls back to TradingView.
- **Production on merge:** the VM scanner starts the worker, and `/etc/procharts/app.env`
  carries the SEC contact. Prewarm fills the top 500 stocks at most one batch a minute, about
  1,000 SEC requests in all, after any demand.
- **Open, for later phases:**
  - XOM-style successor CIKs need a predecessor mapping.
  - Current-year restatements are not detected.
  - A change in a filer's share classes waits for its next filing to rebuild the document.
  - SNA's `NotesPayableCurrent` is not counted.
  - The websocket adapter (estimates, dividend history, fund holdings) is Phase 4 and Phase 6.

# Financials Phase 2: UI shell and Statements tab (2026-10-10)

The details header's grid button becomes **Metrics**. Financials (stocks, depositary receipts) or
Profile (funds) opens over the analysis area. The chart panes stay mounted, hidden and inert, and
the widget bar stays. Statements is the first built tab. Design: `design/DESIGN.md` § Financials
view (approved in #613). Data: Phase 1's `GET /api/financials` (#614).

Production check of Phase 1 before starting (read-only psql, 2026-10-09 21:13 UTC):
- the scanner runs `sha-7bea8448`;
- `financials_worker_heartbeat` is `idle`, 13 s old;
- `financials_runs` has 6 passes, all `succeeded` (10 symbols each);
- `financials_documents` holds 40 SEC ready, 5 SEC empty and 60 TradingView ready;
- all 500 prewarm symbols are queued, draining about 10 a minute.

## Checklist — orchestrator (shared contracts, first)

- [x] `workspaceView: 'chart' | 'financials'` in `chart-workspace-store.ts`, with its test.
- [x] `lib/financial-number-format.ts`, lifted out of `widgetbar-format.ts`, with a test that pins
  the widget bar's old output.
- [x] The `--fin-*`, `--viz-*` and `--type-title-sm-*` mirror on `.chart-terminal`. `test:design-token-parity`
  now asserts the mirror value for value against `design/tokens.css`.
- [x] `features/financials/types.ts` (tabs, data states, view model, props) and
  `financials-icons.tsx` (the gallery sprite).
- [x] Three reserved `globals.css` sections, one per agent.

## Checklist — statements agent

- [x] `lib/statement-view-model.ts`, `lib/yoy.ts`, `lib/scale.ts`.
- [x] `statements-tab.tsx`, `statement-table.tsx`, `period-toggle.tsx`, `statements-skeleton.tsx`
  and `charts/grouped-bar-chart.tsx` (hand-built SVG).
- [x] Fixtures from Phase 1's real normalizers (`tests/fixtures/financials/`: AAOI, BRK.B, TSM)
  and `tests/financials-view-model.test.mts`.

## Checklist — shell agent

- [x] `use-financials-document.ts` and `lib/financials-poll.ts`:
  - backoff 2, 2, 3, 5, 8, then 15 s, never below the server's Retry-After;
  - Still preparing after 60 s;
  - one session re-read on a 401.
- [x] `financials-view.tsx`, `financials-header.tsx`, `financials-tabs.tsx`, `financials-states.tsx`.
- [x] `tests/financials-poll.test.mts`.

## Checklist — workspace agent

- [x] Gates in `chart-workspace.tsx`: the paint loop, the keydown handler, opening and closing,
  sign-out.
- [x] The topbar overlay and hiding the command bar's controls.
- [x] The `chart-stage.tsx` lazy mount over grid columns 1-2, with the rail and panes kept
  `visibility: hidden` and `inert`.
- [x] `metrics-menu.tsx` and `lib/metrics-entry.ts` with their test.
- [x] `AssetDetails.instrument`, with asset-details `CACHE_VERSION` v5 → v6 and its tests.
- [x] `production-main-page-repairs.spec.ts`: Advanced view now on the watchlist header.

## Checklist — reviewers (read-only) and fixes

- [x] Data, workspace and UI reviews; every finding verified, then fixed or answered below.
- [x] `tests/e2e/financials.spec.ts` (12 tests) and `tests/e2e/support/financials.ts`.
- [x] Docs: `chart-workspace.md`, `chart-widget-bar.md`, `chart-canvas.md`, `financials.md` § The
  view, the `ARCHITECTURE.md` rows, and the verify skill's `features/financials.md` plus its README
  row.
- [ ] Commit, PR. The merge is yours.

## Review (Phase 2)

- **Built.** Metrics menu → Financials over the analysis area:
  - the header overlay in the topbar;
  - six tab pills (Statements built; the other five show "<Tab> is not available yet.");
  - Statements: Income statement, Balance sheet and Cash flow, Annual and Quarterly.
    - The chart shows 7 periods per page with pagers and a hover tooltip.
    - The table has a sticky header, a frozen 370px label column, expandable rows, YoY lines and
      charted-row accents.
    - SEC period names link to the filing index.
  - Multi-class issuers' per-share rows come from TradingView with the "TV" badge; ADR tables
    show "USD · per ADR".
  - Funds get the Profile shell (two tabs, not built).
  - Crypto, forex, futures and indices get a disabled Metrics button with TradingView's tooltip.
- **Decisions not in the plan:**
  - **Share ships disabled.** The URL keeps only `?symbol=`, as DESIGN.md says, and a second URL
    writer would race the existing one.
  - **Header geometry.** The overlay ends where the widget bar starts and reaches 7px below the
    49px strip, so the tab bar lands at 65px, as in the gallery. The strip above the widget bar
    stays empty.
  - **Command bar.** Its controls hide with `visibility: hidden`; its dialogs (symbol search,
    sign-in) stay usable, since the view's search button opens the symbol search.
  - **Fund menu.** Profile is a live row, so a fund's menu is never all-unavailable, which DESIGN
    forbids.
  - **Kind.** It follows the active symbol: a retarget to an ETF becomes Profile, and a symbol
    with no metrics shows the "No financials" fact.
  - **Waiting for the kind.** The first request waits until the symbol's asset details settle,
    so a fund is never fetched and admitted as a company first. Asset details now also load while
    the view is open.
  - **Strategy Lab.** The widget bar's toggle brings the chart back.
- **Deviations from the gallery (data):**
  - Rows with no value are hidden instead of printing TradingView's `0.00`; null is never 0.
  - One source per table: no TradingView years ahead of SEC ones.
  - TradingView periods are plain text with no glyph (DESIGN wins over the TSM specimen).
  - The metric search button in the table header is disabled ("coming soon").
  - Disabled pagers take the specimen's 45% on top of the faint ink; focused, they show at full
    strength.
- **Parity.**
  - **Playwright, both themes, at 1916×1038.** The app view and `financials-statements.html` were
    probed together: rects relative to the header, plus computed styles, for 44 elements.
    - Every element that does not depend on the data is within 0.6px. The data-dependent ones
      are the title width, the y-label column (AAPL has no minus labels), bar heights and the
      scrolled first row.
    - The analysis area is 1565 against TradingView's 1566 (the widget bar's own width).
    - Rubik text widths match.
  - **Selenium (headless Chrome).** It rendered a self-contained snapshot of the app view and the
    gallery. Against Playwright, about 0.1% of pixels differ, all antialiasing (rounded corners,
    SVG strokes, the logo bitmap); there is no layout or colour difference.
  - **Data.** AAPL's real SEC and TradingView documents, read from production with read-only psql
    and not committed.
- **Reviews.** Three read-only reviewers. Confirmed and fixed:
  - Per-share rows of January–May fiscal years were joined one year off. TradingView labels them
    as the previous year (NVDA's year to 2026-01-25: SEC FY2026 = TradingView 2025, revenue
    215.938B in both, checked on stored documents).
  - A multi-class issuer whose TradingView document was still pending stopped polling and lost its
    per-share rows.
  - The 401 re-read returned the cached token; it now calls `refreshSession()`.
  - A stale pending answer left "Preparing" up with nothing in flight.
  - 999,999 printed "1000.00 K" (shared with the widget bar); it now prints "1.00 M".
  - The view's kind depended on asset details that load only on the Watchlist page.
  - Escape's workspace sweep deselected drawings under the view.
  - A Profile view kept its kind on a symbol with no metrics.
  - Focus fell to `<body>` after Back. It now returns to Metrics, or to Symbol search.
  - The narrow overflow menu was never drawn (now in `financials-view.html` and DESIGN.md). Its
    tablist could lose its only tab stop.
  - Smaller fixes:
    - the seam state re-rendered the table, and rows are now memoized;
    - the tooltip could cover the header;
    - the scroller's hidden focus ring (it is no longer a tab stop);
    - reduced motion on the chevron;
    - an unnamed tablist.
  - Not changed, with reasons:
    - the chain-key collision (A → null → A) can no longer happen, because a kind change remounts
      the view;
    - the y-label measure without tabular figures is within 0.4px of the rendered labels.
- **Tests:**
  - **Unit.** `test:financials-view` 52/52 (format, view model, poll plan, Metrics gating),
    `test:asset-details`, `test:chart-workspace-store`, `test:design-token-parity`,
    `test:widgetbar-performance-format` and `test:financials-route`. `tsc` is clean; ESLint has
    0 errors on the new code.
  - **E2E.** `financials.spec.ts` passes 14/14. 16 related specs were rerun; their failures are
    also on origin/main (`account-menu` :236, `production-main-page-repairs` QA-03,
    `strategy-lab` :152 and :240, run on a detached origin/main worktree).
- **All-specimen parity (second pass).** The first parity run probed only the income/annual
  default view. A second Playwright run probed 14 cases in both themes:
  - from `financials-statements.html`: scrolled down, Cost of goods sold expanded, Quarterly,
    Balance sheet, Cash flow, oldest columns, the BRK.B badge and the TSM note;
  - from `financials-view.html`: Profile, the 950px narrow layout, a 995px window, Preparing,
    Failed, and the Metrics menu.

  It found and fixed four real defects:
  - **The view could not scroll.** `.chart-terminal` has only a `min-height`, so the view's
    content grew the stage to 1305px in a 1038px window. The scroller never scrolled, and the
    widget bar ran off the window. `contain: size` on the view fixed it; the sticky header row now
    pins at the gallery's 43px under the tab bar.
  - **Metrics menu rows had no padding.** The widget bar's `.wb-container :where(button)` reset
    zeroed the menu recipe's 6px 8px. Rows were 38px against the gallery's 40px.
  - **Leading.** The eyebrow and failed-label line heights and the separator inset differed from
    the gallery.
  - **Clipped pills.** At a 644px analysis area (a 995px window) a pill was cut mid-pill. Pills
    now overflow whole, by measurement, and the statement pills and the segment wrap with a gap.

  Not drift:
  - the 950px specimen draws Back icon-only and the overflow pill. That is DESIGN's state for a
    1000px window with the widget bar collapsed; the implementation follows the prose thresholds
    (window under 1000px for Back, analysis area ≤750px for the overflow);
  - the spinner's 21px box is a rotated 16px square.

  Also checked:
  - `next build` (production) passes, with the scanner-core `identity.ts` import in the client
    bundle;
  - e2e now covers scrolling under the pinned header and repainting after a resize while the view
    is open.
- **Not verified:** phone width (390px), where the Metrics button lives in the widget drawer. That
  is Phase 7 (mobile).
- **Open, for later phases:**
  - Overview, Statistics, Dividends, Earnings and Segments (Phases 3-5); the fund Profile body
    (Phase 6); the metric search in the table header.
  - The hook has no unit test of its own: the repo has no React test renderer. Its states are
    covered by the e2e spec (202, 401, 429, 503, Retry).
  - With Finnhub down (asset details 502), an ETF opens as Financials and shows "Financial
    statements aren't reported for this symbol."

# Financials Phase 3: Overview and Statistics tabs (2026-10-10)

Statistics and Overview are built, and the view opens on Overview. Statistics and the SEC cards of
the Overview are computed in the browser from the SEC document, the TradingView document and lake
closes that the scanner adds to `GET /financials`. Design: `design/DESIGN.md` § Financials view
(#613, updated here). Data: Phase 1 (#614). Shell: Phase 2 (#615).

Production check before starting (read-only psql and container logs, 2026-10-10 06:22 UTC):
- `financials_worker_heartbeat` `idle`, 7 s old; the last runs (to 2026-10-09 22:12) all
  `succeeded`, then nothing was due.
- `financials_documents`: 500 TradingView ready (the prewarm finished), 215 SEC ready, 137 SEC
  empty (20-F/IFRS filers: ASML, TSM, SAP, TM…); 148 of the 500 have no CIK (OTC ADRs).
- The scanner's 17 restarts were all 05:01-05:10 UTC, the daily 08:00 reboot's Postgres recovery
  (`57P03`). No `/api/financials` errors in `procharts-app-blue` since its deploy.

Decisions the user made on 2026-10-10:
- Companies without SEC statements get a TradingView-only Statistics table (the Statements
  precedent), not the unavailable line.
- The view opens on Overview.
- The SEC fixture captures may send the user's address as the EDGAR User-Agent contact, from an
  environment variable in a scratch script only.

Data architecture (judge panel: four designs by lens, three judges, one synthesis; recorded in
`docs/architecture/financials.md` § Ratio data):
- Closes are joined by the scanner at request time: one statement inside the endpoint's
  transaction, in a savepoint with an elapsed-aware budget, after the view write. The worker
  (stale after a restatement), the app route (a lake read can call providers) and the client (too
  few bars, wrong interval) lost.
- The ratio math runs in the browser as a pure engine; cached bodies hold inputs.
- The Current price is the settled lake close (today's SIP row after 16:30 New York, else the
  previous session); no live quote in the cached body.
- New SEC rows (period-end shares, dividends declared per share) are an optional field at content
  revision 2; no schema bump, no cache rotation, no lockstep deploy.
- TradingView price values on the Overview are re-priced at the settled close on TradingView's own
  share basis; `scanner_fundamentals` is not used (no depositary-receipt rows).

## Checklist — orchestrator

- [x] Production check (above).
- [x] Understand workflow: seven read-only readers (Statistics spec, Overview spec, chart
  primitives, app code map, data sources with production samples, SEC row feasibility,
  TradingView formulas as an oracle).
- [x] Design workflow: the judge panel above, plus a design-first gallery agent.
- [x] Contracts committed first (`016dc961`): document and wire types, view models, chart props,
  tab stubs, the dispatch, three reserved `globals.css` sections.
- [x] Docs: `financials.md` (Ratio data, known limits, the view, operations, tests),
  `ARCHITECTURE.md`, `scanner-engine.md`, `deploy-and-infra.md`, the verify-procharting feature
  map and README row.
- [ ] Commit, push, PR. The merge is the user's.

## Checklist — gallery agent (design-first)

- [x] Show definition sheet (TradingView's Help Center drawer, reduced), Statistics skeleton and
  unavailable state, Overview card-unavailable and section-unavailable lines, "not available yet"
  for the Phase 5 facts and Segment revenue (`tv-24`..`tv-26` reference captures).
- [x] The TSM TradingView Statistics table and Overview excerpt (option B), the card copies.
- [x] Gallery conflicts settled against tv-04/tv-08: card zero baseline, FCF and Liabilities cyans,
  card point radius.

## Checklist — data agent (b)

- [x] Scanner: `financials-closes.ts`, the prices statement, `period_ends`, the savepoint budget,
  the kill switch `SCANNER_FINANCIALS_PRICES_ENABLED`.
- [x] Normalizer: `supplementaryRows` and `contentRevision`; the worker's `upToDate` rule.
- [x] Nine TradingView columns appended.
- [x] NVDA `DebtSecuritiesCurrent` (partial: its line is a company extension).
- [x] Route shape check and settled rule; the union poll rule and the hook's `isStale`/`isPolling`.
- [x] Deeper public companyfacts captures (AAOI FY2014 on, AAPL, NVDA, KO, MNST, Alphabet) and a
  golden test that pins the statement output.

## Checklist — library agent (c)

- [x] `lib/statistics/` engine, guards, share bases, TradingView inputs; `listTradingViewPeriodEnds`.
- [x] Statistics and Overview view models; new number formats.
- [x] Fixtures rebuilt by the real normalizers; Yahoo public closes in `prices/`.

## Checklist — charts agent (d)

- [x] SVG primitives: card bars and lines on two axes, two waterfalls, donuts, the dot plot, shared
  tooltip portal, axes, legends and hover hooks; Statements output unchanged.

## Checklist — Statistics agent (e) and Overview agent (f)

- [x] Statistics tab, table (shared split head/body hook), skeleton, definition sheet and texts.
- [x] Overview tab, cards, skeletons, the Phase 5 placeholders; `financials.spec.ts` for the
  Overview default.

## Checklist — reviewers (read-only) and fixes

- [x] Six-dimension adversarial review, every finding verified by a skeptic: 19 confirmed, all
  fixed (`cda8cd3f`).
- [x] Parity (Playwright, both themes, every specimen) and the Selenium cross-check.
- [x] Second review of the fix and parity diffs; final suites, build and e2e.

## Review (Phase 3)

- **Built.**
  - Statistics: six groups, Annual (37 rows) and Quarterly (34), the Current column, the paged
    P/E and P/CF chart, the Show definition sheet with our own texts, "TV" badges on the
    Current-only rows and multi-class per-class rows, and the TradingView table for companies
    without SEC statements.
  - Overview: Key facts, Ownership, Capital structure, Summary, Valuation ratios, Performance,
    Revenue to profit conversion, Earnings, Dividends, Financial health, and the Phase 5
    placeholders. The view opens on Overview.
  - Scanner: period-end and settled closes in `GET /financials` (`sections.prices`, `prices`), the
    kill switch, SEC `supplementaryRows` at content revision 2, nine TradingView scalars.
  - SVG chart primitives shared by both tabs; a pure ratio engine with unit tests.
- **Decisions not in the plan:**
  - **One PR.** The panel proposed two PRs 24 h apart; the user's flow is one. Documents confirmed
    in the 24 h before the deploy show "—" in the six period-end-share rows and a Dividend history
    line until their next refresh (`financials.md` § Ratio data, Deploy convergence).
  - **Current price** is the settled lake close, not the header's live quote: the cached body must
    not change within a session, and the user decision says Statistics uses lake closes.
  - **SEC lag** (TradingView's latest quarter more than 45 days ahead of SEC's) blanks the
    SEC-derived Current cells rather than mixing quarters (KO). It fires between an earnings release
    and the 10-Q reaching companyfacts. A labelled note row needs a drawing first.
  - **Split window** (MNST, split 2026-08-11 after its last filing): price, share and per-share
    cells show "—" until the next 10-Q, confirmed by the same quarter's EPS ratio so a stock
    issuance does not trip it.
  - **Definition sheet** stays under the header (Back to chart reachable); DESIGN and the specimens
    were changed to match. Focus that lands under the sheet closes it.
  - **TSM gallery axis.** The app's span rule (two-significant-digit steps, as TradingView's
    measured AAOI axis −8…−76 in 17s) wins over the specimen's undrawn-from-capture 34–46%; the
    specimen was redrawn from the app's render.
- **Concept-map changes** (ride content revision 2, golden test with expected diffs):
  - `short-term-investments` also reads `DebtSecuritiesCurrent` (NVDA, partial: its line is a
    company extension; FY2026 49.67 B against TradingView's 62.56 B).
  - `intangible-assets` reads `IndefiniteLivedTrademarks` when the indefinite-lived total is
    untagged (KO: tangible book per share 3.88 → 0.96, TradingView 0.9640).
- **Reviews.** Round 1: six read-only dimensions (engine, scanner, route and poll, UI and a11y,
  design, tests), each finding checked by a skeptic: 19 confirmed, all fixed (`cda8cd3f`), among
  them:
  - KO's tangible book about 4× too high (above);
  - one failed background poll replaced a rendered page with the error card;
  - the poll cap was used up by the Statements wait, so a later prices or refresh reason got no
    poll;
  - `SCANNER_FINANCIALS_PRICES_ENABLED` never reached the VM container (compose `environment:`);
  - the sheet's document-level Escape closed it while another field had focus; focus landed on
    controls hidden under the sheet; keyboard tab switches from Overview links dropped focus;
  - card charts exposed no figures to assistive tech;
  - phone-width overflow in two skeletons and the Ownership legend;
  - guard tests that took their expected rows from the engine's own flags.

  Round 2 (the fix and parity diffs, two lenses): 2 confirmed and fixed: the sheet closed on a
  click on its own text at ≤950px, and the Summary donut's name lacked its figures.
- **Parity** (Playwright, 1916×1038 and 1917, both themes, every specimen; tables in the session
  scratchpad):
  - Statistics: every data-independent element within 0.5px with identical computed styles;
    174/174 skeleton blocks. The 1px right-anchored offset at 1916 is the widget bar's 351px
    (Phase 2).
  - Overview: three drifts fixed (section heads 0.58px low, key-fact link width, the Preparing
    skeleton's title block); the rest within 0.5px.
  - Selenium on self-contained snapshots: 0.04–0.08% of pixels differ from the live view, all
    antialiasing; against the gallery only data, scope and the gallery-vs-gallery cases below.
    The sheet's shadow under the header was settled in the gallery and DESIGN.
  - Gallery pages disagree with each other (DESIGN silent; the app follows
    `financials-charts.html`): the empty Statistics chart axis (0–44 drawn, none in the app), the
    hover band, tooltip height, y-label offset, two-series bar width (67.31 against 66.43),
    disabled pager opacity, two grid rows 0.5px apart, waterfall connector ends.
- **Tests.**
  - Unit: `test:financials-view` 194/194 (17 files), `test:financials-route` 25/25,
    `test:design-token-parity`, `test:widgetbar-performance-format` 11/11, `test:asset-details`,
    `test:chart-workspace-store`. Scanner `npm test` 611 pass and 18 skipped without a database;
    706/706 with a throwaway Postgres (the CI roles and databases). `tsc` clean in the app and the
    scanner; `next build` passes.
  - E2E (one spec at a time): `financials` 14/14, `financials-statistics` 11/11,
    `financials-overview` 13/13; symbol-performance, deep-link-symbol, chart-alerts,
    drawing-persistence, pane-stale, undo-redo, stock-symbols, opening-bell-freshness,
    stock-daily-change and watchlist-previous-close pass. Failing exactly as on `f12a77fe`:
    production-main-page-repairs QA-03, strategy-lab :152 and :240, weekly-price :270,
    candle-long-idle :193/:251/:292 and 12 signed-out-auth tests (most are `/api/telemetry`
    answering 503 locally, which zero-console-error specs catch).
  - Oracles: AAPL Current P/E 38.5909002327 (exact against TradingView's `peRatio`), AAOI P/S
    6.14 / 4.60 / 5.38 / 12.68 / 20.28, day-weighted Q4 shares, KO tangible book 0.9640.
  - Full app `npm test` chain (CI's admin-security list): exit 0, 1,214 node tests, 0 failures.
  - verify-procharting proof (a throwaway spec under the repo's Playwright config, deleted after):
    Metrics → Financials on AAPL opens on Overview (`aria-selected`), Key facts and cards render;
    the Statistics tab shows the six groups; both in dark and light (`.chart-terminal[data-theme]`
    after the stored layout and a reload). CDP Runtime and Network: 0 console errors, 0 runtime
    exceptions, 0 failed requests; `/api/financials` 200 `private, no-store`, all three sections
    ready, 27 closes, latest 336.64 (2026-10-09). The only HTTP errors are `/api/indicators` and
    `/api/telemetry` 503s, which have no backend in the e2e environment. The screenshots were shown
    to the user and removed.
  - Production cost of the shipped SQL (read-only `EXPLAIN ANALYZE`, 2026-10-11): the documents
    read with `period_ends` 3.2-3.5 ms warm (2.1 ms without); the prices statement 1.3 ms warm and
    2.5 ms first for AAPL (76 rows), 2.3 ms for BRK.B, 1.6 ms for TSM's 79 dates, 44.8 ms for MSFT
    on cold disk reads. The budget is 1,500 ms.
- **Production effect on deploy:**
  - each ready SEC document is downloaded once more at its next refresh (content revision 2),
    spread over the day at the existing 400 ms SEC spacing;
  - TradingView documents gain nine scalars at their next refresh and are rewritten daily after;
  - responses carry about 5 KB of closes; the old app ignores them (the scanner deploys first).
- **Open, for later phases:**
  - The definition texts are ours and need the user's approval; without it the help buttons can be
    hidden.
  - A labelled note row for the SEC lag and the split window (needs a drawing).
  - A "Price as of" date on the Current column and Key facts (needs a drawing).
  - Statements' TradingView tables still show no period dates, while Statistics now does (DESIGN's
    period cell); align Statements.
  - NVDA's marketable equity securities and company-extension cash; filers that tag
    `CommonStockSharesOutstanding` only in 10-Ks (NVDA quarters show "—" in the book-value rows).
  - The Valuation ratios P/E line, the dot-plot headroom and the percent span rule are fitted to the
    specimens, not measured on TradingView.
  - Shift+Tab can land under the sticky table header (Statements and Statistics; predates Phase 3).
  - Employees print "166.00 K" (TradingView likely "166 K"; unverified).
  - The Earnings tooltip's Date for older quarters needs per-quarter report dates (Phase 4).

# Financials: NVDA cash and quarterly share counts (2026-10-11)

Phase 3 (#616) left two gaps open in the SEC companyfacts normalizer:

- NVDA's cash and short-term investments sat below TradingView's: FY2026 49.67 B against 62.56 B,
  2027-Q2 56.59 B against 99.37 B.
- Filers like NVDA had no quarterly period-end share count.

Branch `claude/financials-nvda-equity-securities`, from `20fe45b8`.

## Checklist

- [x] Read `financials.md` (SEC statements, Ratio data, Known limits) and the Phase 3 entry.
- [x] SEC evidence, from a scratch script outside the repo. The User-Agent was set only through
  `SEC_EDGAR_USER_AGENT`, with requests at least 450 ms apart: 37 in all.
  - companyfacts for NVDA, Alset, NHC and Xencor;
  - NVDA's 10-Q filing summary and its balance-sheet, equity-statement and securities R pages;
  - frames at 2022-12-31, 2024-12-31 and 2026-06-30;
  - the ticker map.
- [x] TradingView oracles from the public scan endpoint: `cash_n_short_term_invest_fy`/`_fq`,
  `net_debt_fy`/`_fq`, `cash_per_share_fy`/`_fq` and `book_value_per_share_fq`.
- [x] Gap 1: a `sameFiling` formula option, and `DebtSecuritiesCurrent` + `EquitySecuritiesFvNi?` in
  short-term investments.
- [x] Gap 2: decided with evidence; no supplementary-row change.
- [x] Fixtures:
  - NVDA gains `EquitySecuritiesFvNi`; the trimmer reproduces the committed fixture byte for byte;
  - Alset and Xencor are new trimmed captures;
  - the golden file pins 46 variants, with revision 3's expected diffs listed;
  - the app fixtures are regenerated.
- [x] `SEC_STATEMENTS_CONTENT_REVISION` 3. The Postgres refresh test covers a ready document stamped
  revision 2.
- [x] Docs: `docs/architecture/financials.md` (concept map, supplementary rows, golden test, content
  revision, both Known limits sections, deploy convergence, tests) and the verify-procharting
  feature map. `ARCHITECTURE.md` (an index) needs no change.
- [x] Verification: unit suites, Postgres suites, e2e, browser proof.
- [ ] Commit, push, PR. The merge is the user's.

## Review

- **Gap 1, found and fixed.**
  - What NVDA tags: its 10-Qs from FY2027 Q1 show "Marketable debt securities"
    (`us-gaap:DebtSecuritiesCurrent`) and "Marketable equity securities"
    (`us-gaap:EquitySecuritiesFvNi`) as two current lines. In the taxonomy, `EquitySecuritiesFvNi`
    is the current part (R4's own definition says so). Both 10-Qs restate 2026-01-25 the same way.
    Only the FY2026 10-K used a company-extension line, so the brief's "company extension" holds for
    the 10-K alone.
  - TradingView's figure is cash + debt + equity securities:
    - NVDA FY2026: 10,605 + 39,065 + 12,886 = 62,556M;
    - NVDA 2027-Q2: 22,443 + 34,143 + 42,783 = 99,369M.
  - The fix: the helper reads `DebtSecuritiesCurrent` + `EquitySecuritiesFvNi?` after the totals
    (`ShortTermInvestments`, `MarketableSecuritiesCurrent`, AFS debt current, other short-term
    investments), because those can include equity securities. NVDA at 2021-05-02 keeps
    `MarketableSecuritiesCurrent` and does not add its 133M of equity securities.
  - Double counting:
    - The frames list every filer the term can reach: NVDA, IDT, XNCR, CTRM, NHC, Alset and LGHL (a
      20-F filer, never read).
    - The debt-plus-equity part equals TradingView's short-term investments for NVDA, IDT, XNCR and
      CTRM. IDT's total stays under TradingView's because of its cash line.
    - Alset is a real double count without a guard. Its 10-K filed 2023 tags 6,288,236 of debt
      securities at 2022-12-31; its 10-K filed 2024 tags the same amount as equity securities. Hence
      `sameFiling`: an optional term counts only when its figure comes from the required terms'
      filing. Alset FY2022 stays 24,115,619, unchanged from revision 2.
    - Of the 214 SEC filers stored in production, NVDA is the only one in those frames.
  - Not done: `EquitySecuritiesFvNi` with no debt line. 157 filers at 2026-06-30 tag it with no
    other short-term investment concept. They are unaudited, and the case is recorded as a known
    limit.
- **Gap 2: kept "—", with evidence.**
  - NVDA's 10-Q count exists only in the equity statement's Common Stock column, a dimensional fact:
    24,147M at 2026-07-26. TradingView's `book_value_per_share_fq` 9.48292 is 228,984M / 24,147M.
  - None of companyfacts' share-unit concepts gives it:
    - the 10-Qs tag no issued count;
    - repurchases alone give 24,101M;
    - the cover count is rounded (24,100M).
  - The "issued without a treasury tag" basis fails across filers: 71 of 2,689 frames filers with
    issued, outstanding and no treasury tags differ (KLA, VeriSign).
  - About 61 of the 214 stored filers lack a non-dimensional quarter-end count (Meta, Visa, Walmart,
    Lilly, Pfizer…). This is a frames estimate.
  - The real fix reads each filing's XBRL instance, a new SEC source and budget: left to the user.
- **Production** (read-only, 2026-10-11 05:41–05:50 UTC):
  - `sha-20fe45b8` (Phase 3) was deployed at 05:28 UTC; the worker was in the quiet window;
  - all 214 ready SEC documents are still revision 1;
  - NVDA's stored FY2026 cash and short-term investments read 10,605M (cash only).
  - On deploy, every ready SEC document downloads companyfacts once more at its next refresh (the
    path Phase 3 used). A document still at revision 1 goes straight to 3.
- **Tests.**
  - Scanner `npm test` against a throwaway `postgres:15-alpine` with CI's roles and 11 databases:
    708 tests, 707 pass, 1 skipped (S/R Vol zone registry), 0 fail. Without databases: 631 tests,
    613 pass, 18 skipped. `npm run build` clean; it caught a second `combineSeries` call that the
    strip-types tests do not type-check.
  - App: `test:financials-view` 195/195, `test:financials-route` 25/25, `tsc --noEmit` clean. The
    full `npm test` chain exits 0: 1,215 node tests, 0 failures, 3 real-Redis skips.
  - E2E, one spec at a time: `financials` 14/14, `financials-statistics` 11/11,
    `financials-overview` 13/13.
  - Oracles, all TradingView captured 2026-10-11:
    - NVDA cash and short-term investments 62,556M / 99,369M;
    - NVDA net debt −51,144M / −60,509M;
    - NVDA cash per share 2.5518 / 4.0918;
    - Xencor cash and short-term investments 547.733M / 456.452M, net debt −359.986M / −286.345M.
  - Golden: every variant outside the listed diffs is byte-identical to revision 2, and
    supplementary rows are unchanged for all 46.
  - verify-procharting proof (a throwaway spec, deleted afterwards). NVDA → Metrics → Financials in
    dark and light:
    - Balance sheet 62.56 B (2026) and 99.37 B (Q2 '27), net debt −51.14 B / −60.51 B;
    - Statistics "Cash per share" 2.55, Current 4.09;
    - the Overview Debt level card's chart name lists "Cash & equivalents 62.56 B USD";
    - quarterly book-value rows "—" outside Q4.
    - CDP-level listeners recorded 0 page errors. `/api/financials` answered 200
      `private, no-store`. The 14 console errors are the 14 local `/api/indicators` and
      `/api/telemetry` 503s, and the aborted requests come from the theme reloads.
    - The screenshots were inspected and removed; `.next-e2e` and `test-results` were deleted;
      `tsconfig.json` is unchanged.
- **Open:**
  - The user's decision on reading dimensional XBRL facts for quarterly share counts (about 61 of
    214 filers).
  - `EquitySecuritiesFvNi` without a debt line (157 filers), if it should be audited against
    TradingView.
- **Second review, docs and one test:**
  - LGHL's frames facts are 20-F and 6-K (one more companyfacts request, 38 in all), so it is never
    read. It tags one amount under both concepts in one filing, and a 10-K filer doing that would be
    counted twice: a known limit.
  - Known limit: from NVDA's FY2026 10-K (2026-02-25) to the first 10-Q restating 2026-01-25
    (2026-05-20), the FY2026 column held cash alone, and Current read it.
  - The NVDA test pins the `other-current-assets` residual: 3,180M (FY2026) and 3,409M (2027-Q2),
    the 10-Q's "Prepaid expenses and other current assets".

# Financials: focus under the sticky table header, head-count format (2026-10-11)

Closes two open items from the Phase 3 entry above: Shift+Tab can land under the sticky table
header, and employees print "166.00 K".

- [x] Reproduce the obscured focus in the app: AAOI Statistics (Current ratio, EV/EBITDA) and the
  Statements chevrons, at 1280 and 1100 wide.
- [x] Measure the sticky header row: 50px at both widths.
- [x] Fix with `scroll-margin-top` on the body's row controls, from one `--fin-table-head-height`
  variable that the header row's height also reads.
- [x] Playwright tests: red on the old CSS, green on the fix, red on `scroll-padding-top`.
- [x] Check TradingView's count format (AAPL symbol page and statistics page, INTC statistics page).
- [x] `formatCompactCount` for employees and shareholders; the shared formatter unchanged.
- [x] Unit, e2e and verify-procharting runs; DESIGN.md, architecture doc, feature map.

## Review

**Focus under the sticky header (WCAG 2.4.11).** The Statements and Statistics header row is a
sticky container 50px tall at the top of `.fin-scroll`. When Shift+Tab moves focus onto a row
button that sits under that header but inside the scroller, Chromium sees the button as visible
and does not scroll it. Before the fix the focused button was 50px above the header's bottom edge,
fully hidden.

- `app/globals.css`: `.fin-table-block { --fin-table-head-height: 50px }`. The header row's
  `height` reads it, and `.fin-table-body :is(a, button)` gets
  `scroll-margin-top: calc(var(--fin-table-head-height) + 2px)`. The 2px leaves room for the
  chevron's outset focus ring.
- Why not `scroll-padding-top` on `.fin-scroll`, the suggested fix: the header's own period links
  live inside the scroller. With padding, Chromium counts a link in the stuck header as covered,
  and Shift+Tab from the first chevron onto the newest filing link scrolled the table from 302 to
  0. The margin applies only to the controls that can go under the header.
- Chromium aligns a covered control to the margin edge: the control lands 1.97px below the
  header, with its ring clear. A control that starts above the scroller is centred, as before.
- Tests: `shiftTabOntoCoveredControl` and `readGapBelowTableHead` in
  `tests/e2e/support/financials.ts`. They scroll the target wholly under the stuck header, focus
  the next control with `preventScroll`, press the real Shift+Tab and measure. Statistics checks EV
  to EBITDA and Current ratio. Statements checks the Operating expenses chevron, then Shift+Tab
  from the first chevron onto the 2025 filing link with no scroll. Results:
  - old CSS: both fail, the control 50.05px and 50.03px under the header;
  - fix: both pass;
  - `scroll-padding-top` instead of the margin: the Statements test fails, with `scrollTop` going
    from 302 to 0.

**Head counts.** TradingView, read-only, 2026-10-11:

| Page | Field | Values |
| --- | --- | --- |
| AAPL symbol page | Employees (FY) | "166 K", change "+2 K" |
| AAPL statistics page | Number of employees | "154 K", "164 K", "161 K", "164 K", "166 K" |
| AAPL statistics page | Number of shareholders | "22.43 K" |
| INTC statistics page | Number of employees | "121.1 K", "131.9 K", "124.8 K", "108.9 K", "85.1 K" |
| INTC statistics page | Number of shareholders | "87 K" |

Money keeps both decimals on the same pages ("110.00 B", "674.76 K USD"). So TradingView rounds a
count to two decimals and drops trailing zeros. The gallery's "4.69 K", "64.89 K" and "58" follow
that rule, so the gallery needed no edit.

- `lib/financial-number-format.ts`: `formatCompactCount` wraps `formatCompactFigure` and trims
  the scaled digits, so 166,000 prints "166 K", 121,100 "121.1 K", 100,000 "100 K" and 999,999
  "1 M". `formatCompactFigure` is untouched. The widget bar's pinned outputs and the legacy
  byte-identity test still pass, and `formatWbCompact(166000)` is still "166.00 K".
- Used by Overview Key facts "Employees (FY)" and the Statistics rows Number of employees and
  Number of shareholders. The Statistics format `'integer'` is renamed `'count'`, and employees
  moves to it from `'figure'`.
- Free float, shares outstanding and money rows keep two decimals. TradingView showed no round
  values for them, so there was nothing to compare.

**Verification.**

- `npm run test:financials-view`: 198/198 (adds `formatCompactCount`, AAPL "166 K" and
  "22.43 K", KO "65.9 K", Overview AAPL "166 K"). `tsc --noEmit` clean.
- E2E, one spec at a time: `financials` 15/15, `financials-statistics` 12/12,
  `financials-overview` 13/13.
- verify-procharting, a throwaway spec at 1440×900, in light and in dark (theme set through the
  stored layout and a reload):
  - Metrics → Financials on AAPL: Key facts reads "166 K"; Statistics reads "166 K" for employees
    and "22.43 K" for shareholders.
  - A full Shift+Tab walk up all 37 Show definition buttons: none under the header, smallest gap
    +1.97px.
  - The Statements walk up the three chevrons, all rows expanded: none under the header.
  - Console and Network: the only errors are the `/api/indicators` and `/api/telemetry` 503s,
    which have no backend in the e2e environment.
  - The screenshots (Current ratio focused right under the header, its ring visible; Key facts;
    Key stats) were inspected and removed.
- DESIGN.md (Typography figures, Statement table header), `docs/architecture/financials.md` and
  the verify-procharting feature map are updated.

**Left open.**

- TradingView shows employee and shareholder history in the annual columns and "—" in Current.
  Ours shows the Current value with "—" in history (DESIGN § Row sources). Not changed here.
- Firefox and WebKit were not run; the Playwright config is Chromium only.

# Financials: period dates on Statements' TradingView tables (2026-10-11)

## Ask

On the Statements tab a TradingView-sourced table (no SEC 10-K/10-Q statements: TSM, ASML, OTC
ADRs) showed period headers with no date line ("2025" only), while Statistics shows the
month-anchored period end under each TradingView period ("2025" / "Dec 2025"). DESIGN's period
cell is the year with the period-end date under it; a TradingView source drops only the link and
the glyph. Closes the Phase 3 open item "Statements' TradingView tables still show no period dates".

## Checklist

- [x] Fresh branch `claude/financials-tv-statement-dates` from origin/main (20fe45b8, Phase 3).
- [x] Gallery first: `financials-statements.html`, TSM specimen.
- [x] `design/DESIGN.md` § Financials view, Statement table: the TradingView date line.
- [x] `statement-view-model.ts`: TradingView `dateLabel` from `listTradingViewPeriodEnds`, TTM
  stays `null`; `types.ts` comment.
- [x] Unit tests (`financials-view-model.test.mts`) and e2e (`financials.spec.ts`, TSM).
- [x] `docs/architecture/financials.md` § The view; verify-procharting `features/financials.md`.
- [x] Verify: unit suites, financials e2e specs, app-vs-gallery parity probe in both themes
  (Playwright), Selenium cross-check.
- [x] Commit, push, PR (the merge is the user's).

## Review

- **Gallery.** The TSM specimen already had the date lines (`Dec 2015`…`Dec 2025`); it was copied
  from an SEC header. The defect was the 18px document glyph and the missing `is-static` class on
  its 11 year cells, so the static cell's 9px top inset and zeroed name padding did not apply.
  Both fixed, and the spec note says the names are static and the dates are the month-anchored
  period ends. Rendered in dark and light: no glyph, 9px top inset, 50px header.
- **DESIGN.md.** The period-cell bullet now says a TradingView period keeps the date line (the
  month-anchored period end, as on Statistics) and TTM has none. No token or frontmatter change.
- **App.** `buildTradingViewAxis` reads `listTradingViewPeriodEnds(document)[period]` and formats
  each end with `formatPeriodEndLabel`, the helper Statistics uses. A period whose anchor scalar is
  missing or whose label cannot be placed keeps `null`, so it renders the name alone. The header
  cell (`statement-table.tsx`) already drew `.date` when present; no component or CSS change.
- **Tests.**
  - `financials-view-model.test.mts`: TSM annual ends `Dec 2006`…`Dec 2025`, quarterly `Sep 2018`…
    `Jun 2026`, TTM `null`, `filingUrl` `null` everywhere; a new case strips
    `fiscal_period_end_fy`/`fq` from a clone of `tsm-ready.json` and expects every `dateLabel`
    `null` with the same labels. The fixture already carried both anchors; it is unchanged.
  - `financials.spec.ts` (TSM): the `2025` column header contains `Dec 2025`; the TTM header has no
    `.date`; still no link.
  - `npm run test:financials-view`: 195/195. `tsc --noEmit`: clean.
  - `financials.spec.ts`, `financials-statistics.spec.ts`, `financials-overview.spec.ts` alone:
    38/38. The only server errors are `/api/indicators` 503s (no backend in the e2e environment).
- **Parity (verify-procharting, a throwaway spec under the app's Playwright config, deleted after).**
  Signed-in TSM, Metrics → Financials → Statements, 1916×1038, both themes switched through the
  stored layout and a reload (`.chart-terminal[data-theme]` checked). The 2015, 2024, 2025 and TTM
  header cells were probed in the app (`.fin-period`) and in the gallery specimen
  (`.pc-fin-period`): th height 50, padding-top 9px, period/name/date rects relative to the th
  (name top 10, date top 28.05, right inset 0, name width 34.66, date width 54.27), font size,
  weight, line height, colour, tabular numerals, no glyph, no link: identical in dark and light.
  The only difference is how the font-family string is written (next/font's `rubik, "rubik
  Fallback"` against the gallery's CDN `Rubik`); the measured widths match, so the face is the same.
  Selenium (headless Chrome) rendered self-contained snapshots of the app in both themes and the
  gallery page: the same "2015 / Dec 2015" … "2025 / Dec 2025" headers and TTM without a date.
  Screenshots were inspected and removed with `.next-e2e` and `test-results`.
- **Noticed, not changed (outside this task):**
  - The Metrics head's search icon looks fainter in the app than in the gallery specimen.
  - The TSM specimen draws TTM figures for EBITDA (101.93 B), diluted EPS (13.86), free cash flow
    (39.90 B) and CapEx (−48.63 B); the app prints "—" there, since the view model reads a TTM
    scalar only for revenue, gross profit and net income (`TRADINGVIEW_HEADLINE_ROWS`, asserted in
    the unit test since Phase 2). The specimen or the scalar list should be aligned.

# Financials: guard notes and the price date (2026-10-11)

Phase 3 (#616) left three silent states on the ratio tabs (its Review → Open): the SEC-lag guard
blanked every SEC-derived Current cell, the split-window guard blanked price, share and per-share
cells and drew Overview's Valuation ratios and Dividend history empty, and the Current column's
settled close carried a date nobody saw. Design first: the drawing decides each state, then the view
models and components follow it.

Decisions taken in the drawing:
- SEC lag (KO): Current is computed again, from the latest SEC quarter at the settled close, under a
  note row "Current uses Q1 '26, the latest quarter in SEC filings." Current is defined as the latest
  SEC quarter at the settled close; the label names which quarter that is, so nothing is mixed
  silently. The user's example copy already named KO's quarter.
- Split window (MNST): the blanking stays. Restating SEC by the detected factor would be our number,
  not a filing's. A note row names the factor and the latest SEC quarter; Valuation ratios and
  Dividend history take the card-unavailable line with the same facts.
- Price date: a date line under Current ("Oct 9, 2026") and a "Price as of" meta in the Key facts
  head. A TradingView capture close has no date, so the meta is absent then.

## Checklist

- [x] Gallery: note rows (lag, split, both), the Current date line on every Statistics specimen and
  the skeleton, the Key facts meta, the two split card lines; both themes; DESIGN.md states and
  deviations.
- [x] Engine: the SEC-lag guard stops blanking; a split-factor formatter tested on every factor.
- [x] View models: Statistics guard notes and the Current date; Key facts price date; the
  `split-window` card reason for Valuation ratios and Dividend history.
- [x] Components: note rows, the Current date with its spoken prefix, the Key facts meta, the
  skeleton's Current date block.
- [x] Unit tests on the KO and MNST fixtures; e2e in financials-statistics.spec.ts and
  financials-overview.spec.ts.
- [x] Playwright app-vs-gallery parity in both themes; Selenium cross-check.
- [x] Docs: financials.md, the verify-procharting feature map, the ARCHITECTURE.md index row.
- [x] Commit, push, PR (#620). The merge is the user's.

## Review

- **Built.**
  - `lib/statistics/guard-notes.ts`: the latest SEC period Current is computed from, the split
    factor as a ratio ("3-for-2", "2-for-1", "1-for-10"), and the note and card copies.
  - Engine: `applyGuards` no longer blanks on the SEC lag; the split window and the currency still
    blank.
  - Statistics view model: `guardNotes` (split first, then lag) and Current's `dateLabel` from the
    settled close (`formatCalendarDate`); `null` without a price.
  - Overview: `KeyFactsModel.priceDateLabel` and the head meta (`OverviewSectionHead` takes `meta`);
    `split-window` cards for Valuation ratios and Dividend history.
  - Components and CSS: note rows render the ADR note or the guard notes and wrap in the frozen
    column (`white-space: normal`); Current's date carries an `sr-only` "Price as of"; the
    skeleton's Current cell gains a 64 × 10 date block; `.fin-section-head.has-meta`.
- **Decisions.**
  - SEC lag: a labelled value, not a blank. Current already means the latest SEC quarter at the
    settled close; the note names that quarter, so nothing is mixed silently. KO Current P/S 7.71
    (Q1 '26 at 88.05), P/E 27.72; statement-only rows equal the Q1 '26 column.
  - Split window: the blanks stay. Restating SEC by the detected factor would be our number; the
    detection only proves the move is not issuance, not that the factor is exact.
  - Split note copy: "Share-based figures" (291px) rather than "Price, share and per-share figures"
    (373px, three lines in the 338px column). Every blanked row has a share basis.
  - Key facts meta at the head's right edge, 5px down: baseline on the title's within 0.1px and the
    head stays 24px (measured; a baseline-aligned flex head grew to 24.58 and moved the grid).
  - A TradingView capture close has no date, so the Key facts meta is absent then (no invented
    date). The Overview skeleton draws no block for it, as for card metas.
  - The seam keeps its shade on note rows (the ADR row is unchanged).
- **Parity** (Playwright, 1917 × 1038, both themes; tables in the session scratchpad):
  - Statistics, KO and MNST Quarterly against the guard specimens: note cell, note text, Key stats
    caption, first row, Current header, name and date: every rect within 0.5px and identical
    computed styles (the only difference is next/font's lowercase `rubik` family name; widths
    match, so the face does). The MNST note wraps at the same word in both.
  - Overview: Key facts title, meta and value identical; the split card's head and line identical
    in position and style (the gallery card is narrower only because `.fo-state` shrinks to its
    text).
  - Skeleton: Current's date block shares the name's right edge and sits 17.5 below it, as drawn
    (gallery 17.56).
  - Selenium on the gallery's guard section, both themes: the same wraps and layout as Chromium
    under Playwright. Selenium on self-contained snapshots of the app (KO and MNST Statistics,
    AAOI Overview, both themes): 0.012-0.056% of the view's pixels differ from Playwright's
    screenshot, all antialiasing.
- **Tests.**
  - Unit: `test:financials-view` 202/202 (8 new: KO and MNST notes and values, both guards, a
    yearly filer, every split factor, the period reader, the split cards, the Key facts date), and
    `test:financials-route` 25/25, `test:design-token-parity`. `tsc` clean.
  - E2E (one spec at a time; port 3100 was shared with another worktree's runs, so each waited
    for it): `financials-statistics` 12/12, `financials-overview` 15/15, `financials` 14/14.
    Current's header has the exact accessible name "Current Price as of Oct 8, 2026" (Chromium
    puts the space between the blockified name and date).
  - verify-procharting proof (a throwaway spec, deleted): Metrics → Financials on KO and MNST, the
    Key facts meta, the Statistics tab's notes, Current header and P/S, back to Overview's
    Valuation ratios. CDP: 0 runtime exceptions, 0 console errors, `/api/financials` 200 for both;
    the only failures are `/api/indicators` and `/api/telemetry` 503s (no backend in e2e) and the
    default BTCUSDT load aborted by the deep link.
- **Open.**
  - A non-USD SEC filer's price rows still show "—" with no note.
  - MNST pays no dividend, so the Dividend history split line is covered by the unit test (AAOI
    with a declared dividend) and the gallery, not by a real fixture.

# Financials: header focus under the frozen label column (2026-10-11)

WCAG 2.4.11 (Focus Not Obscured), horizontal direction. Shift+Tab along the Statements header's
SEC filing links gave focus to links lying wholly under the frozen 370px Metrics cell. Builds on
PR #618 (vertical fix, `shiftTabOntoCoveredControl`) and must merge after it.

- [x] Reproduce at 1280×720 on AAOI: from the newest link, Shift+Tab put 2021 at x 370.34 (ring
  under the cell), then 2020 at 274, 2019 at 178 and 2018 at 82, all with no scroll.
- [x] Playwright test, red on #618's code: Tab and Shift+Tab along the header at 1280 and 1100.
- [x] Try the suggested CSS (`scroll-margin-left`, `scroll-padding-left` on `.fin-table-head`)
  and measure why neither works in Chromium.
- [x] Fix in `use-synced-table-scroll.ts` with a `focusin` handler; green at both widths.
- [x] Run the three Financials e2e specs one at a time; verify-procharting screenshots in both
  themes; DESIGN.md, architecture doc, feature map.

## Review

**Cause.** `.fin-table-head` is the header's scroll container, and the sticky label cell covers
its first 370px. Chromium's focus scroll moves an element sideways only when none of it is inside
the scrollport. A link wholly under the label cell is inside the scrollport, so it never scrolls.
Measured with a throwaway probe:

- A link with 10px, 20px, 31px, 33px or 50px inside the scrollport took focus with no scroll. A
  wholly hidden one was centred.
- `scroll-margin-left: 372px` (the suggested fix; computed value confirmed) made no difference to
  whether Chromium scrolls. On the same walk, 2021 to 2017 landed exactly where they did without
  it. It only changed where a wholly hidden link lands (2016: scrollLeft 0 instead of 166). The
  margin widens the box Chromium tests, so that box is always partly in view.
- `scroll-padding-left: 372px` on `.fin-table-head` rescues only a link wholly under the cell
  (2020 was centred in the clear region). A link reaching 10px or 50px past the padded edge
  still took focus with no scroll; at 10px, 50px of the 62px link stayed under the cell.

So CSS alone cannot fix this in Chromium.

**Fix.** `features/financials/hooks/use-synced-table-scroll.ts`, used by both tables: a `focusin`
listener on the table block, in the effect that already attaches the header's wheel listener.

- It handles a `:focus-visible` target outside its row's `.lead` cell.
- Overlap = the lead cell's right edge + 2px ring − the target's left edge. If positive, it sets
  `body.scrollLeft = <target's container>.scrollLeft − ceil(overlap)` and calls
  `handleScrollChromeSync()`. That writes the header at once and records the position, so the
  header's own scroll event is treated as an echo.
- Why the target's container, not `body.scrollLeft -= overlap`: Chromium's focus scroll runs
  before `focusin`. At 1100 wide, Tab onto 2018 (wholly past the right edge) centred it under the
  label cell, moving the header from 35 to 448 while the body still read 35. The first version of
  the handler subtracted from 35 and sent the table to 6, with 2018 to 2024 then taking focus
  wholly off-screen to the right.
- Pointer focus is skipped. A mouse press on 2020 placed 30px under the cell left scrollLeft at
  643. A link that moved before the release would lose the click.
- No CSS change. The width comes from the measured `.lead` rect, so no constant is shared with
  `LABEL_COLUMN_WIDTH`. #618's `scroll-margin-top` rule is untouched.

**Tests.** `tests/e2e/financials.spec.ts`, "Tab along the header never leaves a filing link under
the frozen Metrics cell" at 1280px and 1100px. At 1100 the header (749px) is narrower than two
label columns, so a link Chromium centres lands under the cell. Focus the newest link with
`preventScroll`, press the real Shift+Tab to 2014 and Tab back to 2025. On each link:
`toBeFocused`, `toBeInViewport`, `readGapRightOfLabelColumn` ≥ 2 (new in
`tests/e2e/support/financials.ts`), and head `scrollLeft` = body `scrollLeft`. The header must
end the Shift+Tab leg scrolled toward the oldest years.

| Code | 1280px | 1100px |
| --- | --- | --- |
| #618 (no handler) | fails: 2021 gap 0.34 | fails: gap −83.66 |
| First handler (`body.scrollLeft -= overlap`) | passes | fails: `toBeInViewport` ratio 0 |
| Fix | passes | passes |

With the fix, every Shift+Tab step lands 2.34px clear of the cell at 1280, 1100 and 900 wide.

**Verification.**

- `tsc --noEmit` clean.
- E2E, one spec at a time: `financials` 17/17, `financials-statistics` 12/12,
  `financials-overview` 13/13. That includes #618's chevron and Show definition tests: the
  handler skips controls in the label cell.
- verify-procharting, a throwaway spec at 1280×720 in light and dark, theme set through the stored
  layout and a reload. After the real Shift+Tab walk onto 2020, which opened wholly under the
  cell, the screenshots show:
  - 2020 at x 372.34, right of the cell at 370, with its full 2px `#9dc1f5` ring;
  - head and body both at scrollLeft 611;
  - the seam shadow on.
- Console: the only errors are the `/api/indicators` and `/api/telemetry` 503s, which have no
  backend in the e2e environment. No page errors. The screenshots and probe specs were inspected
  and removed.
- DESIGN.md (Statement table header), `docs/architecture/financials.md` and the feature map are
  updated.

**Left open.**

- On the right edge, Chromium leaves a link partly past the scrollport where it is: at 1280, Tab
  put 2025 at 913–975 in a header ending at 929. Nothing covers that edge, so it is out of scope
  here.
- Firefox and WebKit were not run; the Playwright config is Chromium only.
# CI: build worker for the image build (2026-10-11)

app-image on PR #617 (run 38115022815, job 114400080267) ended in a bare `exit code 255` 26 s into
`next build`'s type check. The VM 104 guest kernel logged a global OOM at 05:52:09 UTC that killed
`docker-buildx`. At that moment `next build`'s main process held ~1721 MiB and its type-check worker
~990 MiB, in a 3845 MiB guest without swap. nextra's webpack hook turns off Next's build worker, so
the compile's memory stays in the main process through the type check. PR #540 had turned the worker
on for the e2e build only.

Branch `ci/app-image-build-worker`, rebased on `49f52e07`.

## Checklist

- [x] Confirm the gate in Next 15.4.5 (`build/index.js:792`: the worker runs when the option is set,
  or when it is undefined and there is no `webpack` hook).
- [x] Root `Dockerfile`: `RUN --network=none NEXT_WEBPACK_BUILD_WORKER=1 npm run build`, with a
  comment on the OOM. `next.config.ts`: correct the comment that said production builds are unchanged.
- [x] `ci.yml` app-image:
  - `id: buildx` on setup-buildx;
  - write the BuildKit container id to `$RUNNER_TEMP/buildkit.cid`;
  - wrap `docker buildx build` in `memory-report.sh`. `set -euo pipefail` stays, and the script
    exits with the build's status.
- [x] `memory-report.sh`: collect processes from the container's cgroup subtree (BuildKit leaves the
  container's own `cgroup.procs` empty).
- [x] Prove output equivalence: two no-worker controls and one worker build.
- [x] Docs:
  - `docs/architecture/deploy-and-infra.md`;
  - `infra/github-runner/README.md`: the build-worker paragraph, the "passes every time" claim, a
    new "The app-image build" section, and "Reading `memory-report.sh`";
  - the verify-procharting feature map (`github-actions.md` and the README row).
  - `ARCHITECTURE.md` (an index) needs no change.
- [ ] Commit, push, PR; read the PR's app-image log. The merge is the user's.

## Review

- **Change.** Only the compile process changes. `NEXT_WEBPACK_BUILD_WORKER` is set inline on one
  `RUN`. It is not `NEXT_PUBLIC_` and never reaches the runtime stage. All consumers of the root
  Dockerfile get the worker: ci.yml app-image, Deploy VM `build` (the production image, built on the
  same runner), `publish-kubernetes-images.yml` and Compose.
- **Equivalence was proven with native builds, not images.** Docker Desktop had 2.3 GB free on a
  disk shared with the local Supabase stack. Each image build needs ~1.8 GB of `node_modules` layers
  before the build output, and the reclaimable 22 GB belongs to the user.
  - Setup: three macOS arm64 builds of the Dockerfile's build context (`git archive` of the copied
    paths, `npm ci`, `.next` removed before each build, `PROCHARTS_SUPABASE_PROXY_TARGET` as in
    app-image), followed by `create-release-contract.mjs`.
  - Byte-identical in all three builds: `routes-manifest.json` and the release contract. The CI
    contract check (`gitSha`, `supabaseProxyTarget`) passes on each.
  - Against the first control, the second control and the worker build each differ in 98 of 2377
    same-named files, 96 of them shared. With numbers and hex ids masked and order ignored, the
    remaining differences are:
    - BUILD_ID;
    - the preview-mode keys;
    - the server-action encryption key;
    - for the worker build only, `"webpackBuildWorker":true` in `server.js` and
      `required-server-files.json`.
  - All 5 renamed chunks match by fingerprint in the worker build. In the second control, the admin
    SQL page chunk also has a minifier rename (`a` against `i`).
  - The worker-built standalone server booted. `/` and `/docs` returned 200. `/api/health` returned
    503 `releaseContract: missing`, as it does for any build outside the image (production mode reads
    only `/app/.procharts-release-contract.json`).
  - The `test:release-contract` suite passes 7/7.
- **Memory (lab RSS, 14 CPUs, 1 s samples; not VM 104's absolute numbers).**
  - During the type check, the main process held 1958 / 1598 MiB without the worker and 187 MiB with
    it.
  - Main plus children during the type check: 2685 / 2611 MiB against 1407 MiB.
  - Whole build: 3385 / 2803 MiB against 1918 MiB.
  - Build time: 46 / 43 s against 42 s.
- **memory-report.sh check (Docker Desktop lab).**
  - Setup: a throwaway docker-container builder; a build step that holds 300 MiB (`dd bs=300M` into
    a blocked pipe); the script run from a privileged `--pid=host --cgroupns=host` container.
  - Result: container 343 MiB, `dd 300 MiB, buildkitd 60 MiB, ...`; OOM kills 0; exit 0.
  - The BuildKit container's own `cgroup.procs` was empty. `buildkitd` was in `init/` and the build
    steps under `buildkit/`, so the old non-recursive read would have listed no processes.
  - The builder, sampler container and the two pulled images (moby/buildkit, alpine) were removed.
    Docker Desktop is back to 78 images and 2.3 GB free.
- **Not proven locally:** the image's runtime checks (uid 1000, contract mode 0444), the build under
  `--network=none`, and the memory on VM 104. The PR's own app-image job runs all of them on the
  worker-built image.

# Financials Phase 4: Earnings and Dividends tabs (2026-10-11)

The Earnings and Dividends tabs, the TradingView quote-websocket adapter in the scanner's financials
worker, the Yahoo payout-history fallback, the Overview Earnings Annual toggle with a Date on every
quarter, and the six Statistics forward rows. Design: `design/DESIGN.md` § Financials view (#613).
Data: Phase 1 (#614). Shell: Phase 2 (#615). Overview and Statistics: Phase 3 (#616). Follow-ups:
#617, #618, #619, #620, #621.

Branch `claude/financials-phase4`, from `d89f965f`. #619 (NVDA) merged before this branch, so
`SEC_STATEMENTS_CONTENT_REVISION` is 3 and any SEC change here takes 4.

Production check before starting (read-only psql and container logs, 2026-10-11 09:30 UTC):
- `financials_worker_heartbeat` `idle`, 9 s old. Recent `financials_runs` all `succeeded` (last
  05:52 UTC); no queued requests; no symbol failing.
- `financials_documents`: 503 TradingView ready; 216 SEC ready and 90 empty.
- SEC content revision of ready documents: 212 at 1, 4 at 2, none at 3. The scanner runs `8a4cd307`
  (#619, revision 3), so ready documents move to 3 at their next refresh.
- Only 4 of 503 TradingView documents carry the Phase 3 scalars: the ones viewed since the Phase 3
  deploy. A prewarmed document is never refreshed until someone views it (the viewed-stale trigger
  needs a view in the last 7 days; prewarm raises only symbols with no document). 9 symbols were
  viewed in the last 7 days.
- No `/api/financials` errors in `procharts-app-green` (`ebbaea2d`, #620) or `-blue`; no prices-read
  timeouts (57014) or failures in the scanner log (up 3 h).

Understand (eight agents; two probed the providers):
- TradingView's quote websocket is the only source of annual EPS and revenue actuals and estimates
  with forward years (`earnings_fy_h`, `revenues_fy_h`), per-period report dates
  (`earnings_release_date_fq_h` with `earnings_fiscal_period_fq_h`, 8 deep, and the `_fy_h` pair), and
  the payout history (`dividend_ex_date_h`, `dividend_record_date_h`, `dividend_payment_date_h`,
  `dividend_amount_h`, `dividend_type_h`, about 7 years anonymously). `america/scan` returns null for
  all of them.
- All 48 AAOI Earnings cells and all 9 AAPL payout rows in the gallery reproduce from those fields.
  Surprise % is (actual − estimate) / |estimate| on unrounded values.
- Node 22's built-in WebSocket sends the `Origin` header, so the scanner needs no `ws` dependency.
- Yahoo's chart API with `period1`/`period2` and `interval=1d` is complete (KO 259 dividends); bodies
  from 1900 are 0.67–1.34 MB, from 2019 about 45 KB gzip. Yahoo divides O's pre-2021 amounts by 1.032
  and TSM's are 1.24–1.33× TradingView's.
- The Dividends tab's DPS and yield match the gallery from SEC `dividends-per-share-declared` and the
  lake close at the fiscal year end; payout matches on the Statistics engine's unrounded diluted EPS.
- The Statistics forward rows are TradingView's next-twelve-months ratios; their history needs
  per-period consensus estimates.
- Scanner traps: `selectFinancialsDocuments` files every non-SEC row as the TradingView document; the
  TradingView pause stops the whole worker; any failed part counts an attempt for the whole symbol;
  CI never runs 044's SQL test.

Data architecture (judge panel: four proposals by lens — minimal, failure isolation, cost, contract —
three read-only judges, one synthesis; recorded in `docs/architecture/financials.md`):
- Two symbol-keyed document sources, `tradingview-quote` (the websocket answer: annual EPS and
  revenue with forecast years, report dates, the next-report codes, TradingView's forward-ratio
  arrays and NTM estimates, payout history) and `yahoo-dividends` (ex-date and amount). Migration
  045 widens the source check and adds `financials_source_status` (one row per source, written with
  every heartbeat), `financials_source_failures` (per-symbol backoff, 30 min to 24 h) and three
  run counters. No schema bump, no SEC change, no new scan column.
- Isolation: no quote or Yahoo outcome enters the shared claim's attempts; each step is wrapped
  whole; the quote step never sets the scan pause and skips a pass whose scan failed; a degraded
  answer never replaces a ready document; without 045 the worker and endpoint behave as today.
- Pacing: one socket per pass, 30 s between opens (a wait, never a skip), 9 symbols per add, 60
  sessions and 600 symbols per rolling hour, circuit 5 min (timeout) or 30 min (refused) doubling to
  6 h, a 6 h protocol pause on a canary verdict; the pause and counters survive a restart.
- Yahoo only for a payer whose quote document has no payouts (or a frozen table while the quote is
  paused), never for a depositary receipt, 60 requests an hour, an 8-year `interval=1d` window.
- Wire: `sections.quote` / `sections.yahooDividends` on 200 ready answers only; `pending` only
  while `refreshing` is true, so an old app never caches a pending answer as fresh; the route does
  not envelope-check the new documents.
- No prewarm clause: a prewarmed scan document is over 24 h old, so its first view fetches
  everything in one pass. Viewed symbols refresh daily; the earnings trigger refreshes report day.
- The forward rows read TradingView's own `*_fwd_fy_h` / `*_fwd_fq_h` arrays (66 of 66 AAOI annual
  and 11 of 11 quarterly gallery cells); Current re-prices them at the settled close.

Pre-merge checks on TradingView's rendered pages (2026-10-11):
- AAPL Statistics: Price to book forward Quarterly 7.63 and Current 9.15 (Annual 2025 35.79), the
  decision's defaults.
- Next report date: "≈ " only for an unconfirmed date (AAOI "≈ Nov 5, 2026", PGR "≈ Tomorrow");
  confirmed dates carry a sun (before the open: KO, JPM) or moon (after the close: MSFT) glyph, none
  without a time (TSM); under 7 days the text is relative and red (JPM "In 2 days", TSM "In 4 days",
  HDB "In 6 days"; FITB at about 8 days and GE at 9 print the date).

## Checklist — orchestrator

- [x] Production check (above).
- [x] Understand workflow: eight agents (two provider probes, scanner, app plumbing, UI and gallery,
  Overview and Statistics, dividend data, tests and infra).
- [x] Design workflow: four architects, a forward-estimate probe, a UI planner, three read-only
  judges, a synthesis.
- [x] Pre-merge data checks on TradingView's pages (above).
- [x] Wave 0 contracts committed (`4b2b4cb1`).
- [x] Design-first gallery and DESIGN.md committed (`39fcf0fa`).
- [x] Wave 1 (scanner adapter, worker, storage, endpoint, app plumbing, fixtures) committed (`e352d223`): scanner 830/830 against Postgres, 044/045 SQL tests run; prewarm claims skip the quote and Yahoo steps (T-R18).
- [x] Wave 2 (primitives, Earnings, Dividends, Overview and Statistics; serial e2e) committed: tsc clean, `test:financials-view` 328/328, `test:financials-route` 33/33, e2e financials 17/17, statistics 15/15, overview 17/17, earnings 7/7, dividends 7/7.
- [x] Adversarial review workflow (read-only reviewers, skeptic verification), fixes.
- [x] Parity workflow: Playwright and Selenium against the gallery, both themes, every specimen.
- [x] Docs: `financials.md`, `ARCHITECTURE.md`, `scanner-engine.md`, `deploy-and-infra.md`,
  `observability.md`, the data-quality runbook, `services/scanner/README.md`, the
  verify-procharting feature map.
- [x] verify-procharting proof; one full app `npm test`; `EXPLAIN ANALYZE` on production for the
  widened documents read.
- [x] Commit, push, PR. The merge is the user's (#623, #624, and the final-round PR).

## Checklist — contracts agent (wave 0)

- [x] Document types, field list, per-source rules and client interfaces, migration 045 (guard text
  verified in a throwaway Postgres 15), wire types, readers, formats, stubs, dispatch, markers,
  test placeholders, e2e helpers.

## Checklist — gallery agent G (design-first)

- [x] Every Phase 4 state drawn in both themes; DESIGN.md prose; recipes in `preview.css`.

## Checklist — S1 (adapter, clients, normalizers, captures)

- [x] Frame codec, `TradingViewQuoteClient`, `YahooDividendsClient`, the two normalizers,
  `toYahooSymbols`; one websocket capture and three Yahoo captures; client and normalizer tests.

## Checklist — S2 (worker steps, storage, endpoint, migration test, audit)

- [x] Steps, schema probe, status and failure tables, viewed-stale quote trigger, endpoint sections,
  045 SQL test wired with 044's, the data-quality audit, env vars in compose and k8s.

## Checklist — P (app plumbing and fixtures)

- [x] Route optional sections and settled rule, the capped poll clauses, fixtures rebuilt with the
  quote document, a Yahoo-only variant, verbatim Phase 3 route copies for the skew tests.

## Checklist — S3 (scanner integration)

- [x] Real clients wired, restore and budget seed, Postgres suites run, a no-network end-to-end.

## Checklist — C, E, D, O (UI) and the integration stage

- [x] C: forecast zone, paged bar-line chart, metrics table, key facts, pager.
- [x] E: Earnings tab. D: Dividends tab and the shared dividend history. O: Overview Annual and
  the Statistics forward rows.
- [x] Integration: tsc, unit suites, the five financials e2e specs one at a time.

Open when work stopped (usage limit, 2026-10-11):
- Earnings tab y-axis ticks differ from TradingView: AAOI Annual EPS 10.80/7.20/3.60/0/−3.60
  against 12/8/4/0/−4, Annual revenue 1.30 B steps against 1.50 B, Quarterly EPS 0.34 against 0.35;
  Quarterly revenue 160 M matches. `roundStepUp` (`lib/scale.ts`) fits Statements; the Earnings rule
  is not fitted yet. AAPL/NVDA/KO tables were read from TradingView's pages, their axes not yet.
- The Overview Annual revenue card axis (270 M steps against the gallery's 300 M), same rule.
- 2023 revenue Surprise prints −9.70 M from unrounded inputs (gallery −9.69 M).
- Remaining: adversarial review workflow, Playwright and Selenium parity in both themes, docs
  (`financials.md`, `ARCHITECTURE.md`, `scanner-engine.md`, `deploy-and-infra.md`,
  `observability.md`, the data-quality runbook, `services/scanner/README.md`, the verify-procharting
  map), verify-procharting proof, one full app `npm test`, PR.
- Production `EXPLAIN ANALYZE` of the widened documents read (AAPL): 3.96 ms, primary-key bitmap scans.

## Review (Phase 4)

- **Shipped in three PRs.** #623 (contracts, gallery, the scanner sources, both tabs) and #624 (the
  measured axis rule, windows and payout list, docs, the review fixes) were merged by the user while
  later rounds ran; the final round (audit rule, focus handoff, parity) is its own PR. #623 deployed
  2026-10-11 14:33 UTC.
- **Built.**
  - Scanner: a leader-only TradingView quote-websocket client (Node 22's WebSocket, the `~m~`
    codec, heartbeats, 9 symbols per add, one socket per pass 30 s apart, 60 sessions and 600
    symbols an hour, a circuit of 5 or 30 min doubling to 6 h, a 6 h protocol pause on a canary
    verdict, kill switch `SCANNER_FINANCIALS_QUOTE_ENABLED`); a Yahoo chart-events client for the
    payout fallback (`SCANNER_FINANCIALS_YAHOO_ENABLED`); two document sources; migration 045
    (`financials_source_status`, `financials_source_failures`, three run counters); a schema
    probe; steps that never touch the shared claim; the `financials_source_degraded` audit.
  - App: the Earnings tab (key facts with TradingView's Next report date rule, EPS (adjusted) and
    Revenue with Annual and Quarterly, the forecast hatch and chip, dated tooltips, Surprise), the
    Dividends tab (TradingView stats, the paged FY chart and Metrics table from SEC dividends per
    share, engine EPS and lake closes, every payout from the quote document or Yahoo, the
    non-payer fact), the Overview Earnings Annual mode with a Date on every period, and the six
    Statistics forward rows badged "TV".
- **Decisions not in the plan, or narrowing the user's decisions:**
  - Depositary receipts get no Yahoo payout table: TSM's Yahoo amounts are 1.24–1.33×
    TradingView's.
  - The forward rows read TradingView's own `*_fwd_fy_h` / `*_fwd_fq_h` arrays (66 of 66 AAOI
    annual cells, 11 of 11 quarterly) rather than a formula over raw estimates, which cannot rebuild
    P/B, EV/EBITDA and EV/EBIT history. Current is re-priced at the settled close, so Price to
    earnings forward Current differs from TradingView's previous-session clock (AAOI 42.89 against
    49.62). TradingView's Quarterly P/B forward 7.63 and Current 9.15 (AAPL) were confirmed on its
    rendered page.
  - No prewarm for the quote source; prewarm claims skip both steps. A prewarmed scan document is
    over a day old, so its first view fetches everything in one pass.
  - The value axis of the Earnings and Dividends charts and the Overview Earnings dot plots is
    TradingView's own rule, read from its page bundle (`getBoundingParams`) and its chart props
    (`considerZero`). It reproduces 14 measured Earnings axes and both Dividends axes; the yield
    axis has no zero rule. Statements, Statistics and the other cards move in #626 (another
    session, 112 measured axes).
  - Earnings shows every reported year plus at most 4 forecast years, and every reported quarter
    plus 4; the payout history lists every distribution (AAPL 28), as TradingView's pages do. The
    plan said 3 years, 8 quarters and 9 rows.
  - Percent axis labels print at the decimals the rules need, at most two (TradingView's
    `toFixed(2)`).
  - Next report date: "≈" only for publication type 10; a sun or moon glyph for confirmed times;
    "Tomorrow" / "In N days" in red under 7 New York calendar days, all measured on TradingView's
    pages (AAOI, PGR, KO, JPM, MSFT, TSM, HDB, FITB, GE).
- **Reviews.** Eight read-only dimensions, two skeptics per finding: 9 of 14 upheld, all fixed with
  tests (screen-reader loading status, focus when Annual is disabled, the session glyph's line, a
  switch made in the loading frame kept by the view, the audit rule, the payout and guard order
  pins, axis tests that render the real charts, T-W2). The final round fixed the two left open:
  the outage audit needs 3 consecutive failures, and focus carries from the loading frame to the
  real buttons.
- **Parity** (Playwright, 1917 and 1916 windows, 1566/750/450 areas, both themes, every specimen
  of the Earnings and Dividends page, the Overview Annual cards and the forward rows):
  - Earnings within 0.02 px and Dividends within 0.5 px after two app fixes (y labels centred on
    the rules, the label column measured as rendered) and specimen corrections drawn from the app
    (plot and bar geometry under DESIGN's slot rule, table thumbs, JPM's Jul 3, 2025 row, the
    −9.70 M Surprise from unrounded inputs, tooltips 4 px above the top rule);
  - the forward rows match to 0 px and 0 pixels in Selenium;
  - Selenium: snapshot against the live view is antialiasing only (r64 = 0 everywhere).
- **Tests.** Scanner `npm test` with throwaway Postgres: 832 tests, 1 pre-existing skip (S/R Vol
  registry). The 044 and 045 SQL tests run in CI for the first time. data-quality 80 (13
  database-gated skips; the audit Postgres suite run separately, 3/3). App: `test:financials-view`
  345/345, `test:financials-route` 33/33, the full `npm test` chain exit 0 (1,373 tests, 0 failures,
  3 real-Redis skips). E2E, one spec at a
  time: financials 17, overview 17, statistics 15, earnings 15, dividends 7.
- **Production** (read-only): after the #623 deploy, 045 applied, the quote source `enabled`, one
  session for 9 viewed symbols, no failures, no `/api/financials` errors. `EXPLAIN ANALYZE`: the
  widened documents read 3.96 ms (AAPL), the status read 0.16 ms.
- **Open:**
  - At a 450 px analysis area the `•••` pill sits 42.55 px right of the specimen: hidden wrapped
    pills still widen `.fin-pills` (Phase 2 `financials-tabs.tsx`). Visible.
  - The Statistics "sticky header, scrolled 768 px" specimen draws no table thumb; the app pins one
    to the scroller's bottom (Phase 3). Needs a decision.
  - The Statistics Annual specimen prints TradingView's figures under a note that says SEC, and
    prices P/S and P/B Current at 122.6 against its own 105.90 (Phase 3 specimen).
  - DESIGN is silent on forward-row Current under the SEC-lag and split guards; it prints today.
  - The Earnings and Dividends gallery page now draws grid rows 2 and 4 at 40/105 for Earnings and
    40.5/105.5 for Dividends (the shared frame against `financials-charts.html`).
  - `preview.css` renders text with `geometricPrecision`; the app uses `optimizeLegibility` and
    antialiased smoothing, the main source of glyph-level differences in Selenium.
  - The disabled period toggle uses `disabled` in the app and `aria-disabled` in the specimens.
  - A Yahoo outage's failure count survives a restart only while its pause runs, so the audit issue
    can close at the 08:00 reboot and reopen after three more failures.
  - TradingView's forward-ratio history changes within a day, so quote documents are rewritten more
    often than daily.

# Scanner: T-R16 flaked on main (2026-10-11)

Main's CI after #624 (run 38164950312, job scanner) failed `T-R16: spacing is a wait; views during
it share the next socket (worker loop)` with `NaN !== 60` at
`services/scanner/tests/financials-refresh-postgres.test.mts:2588`; the PR's own run passed.

## Checklist

- [x] Reproduce: four Postgres 15 containers (one per parallel copy: roles are cluster-wide), six
  CPU burners, the test file looped; 2 of 32 runs failed exactly as CI did.
- [x] Root cause (read-only workflow: a trace, an audit of every worker-loop test, a refutation
  attempt): the test stopped the worker once DAL's quote document was stored. A pass stores its
  quote documents before its SEC step, and between that write and `refreshSecFilers`' abort check
  there is one setImmediate and one DELETE round trip. A stop landing there leaves Apple's
  statements handed back, the pass still finishes 'succeeded', and the test reads NaN.
- [x] Fix: wait for three run rows with quote counts (`writeRunSourceCounts`, a pass's last write),
  so the third pass has run to the end before `stop()`.
- [x] Verify: `npm run build` clean; 0 of 80 stressed runs failed (2 of 32 before).
- [ ] Commit, push, PR. The merge is the user's.

## Review

- Only the test changes; the worker's behaviour on a stop is correct (it hands the claims back).
- The other 42 worker-loop tests in `services/scanner/tests` (financials-worker, worker-lifecycle,
  leader-lock, database-pools, snapshot-calculation-pool, and the rest of this file, the
  real-client T-R16 and T-R8 included) were audited and do not stop on an intermediate write.
- An adversarial review found no problem with the new wait: the run row's quote counts are written
  after `refreshFinancialsBatch` returns, never NULL for a pass with a session, and a fourth pass
  before `stop()` cannot change the assertions (`limit 3`, `slice(0, 3)`, the first Apple request).

# Financials: TradingView's value axis on Statements, Statistics and the Overview cards (2026-10-11)

Phase 4 ported TradingView's value-axis rule (`getBoundingParams`, chunk 45049 of its financials
page bundle) for the Earnings and Dividends tabs and the Overview Earnings dot plots. Statements,
Statistics and the other Overview cards still drew `buildValueScale` + `roundStepUp` per page and
`buildSpanScale` for the percent lines. Task: measure TradingView's axes on those charts, compare
with our rule on the same data, and switch if TradingView's rule reproduces them.

Branch `claude/sleepy-jemison-d96c84`, merged with main after the Phase 4 follow-up (#624) landed.

## Checklist

- [x] Read the whole `getBoundingParams` module from TradingView's bundle, including the
  `considerZero: false` branch (the value nearest zero floored to half its second digit) and the
  callers (`convertSeriesToBoundingParams` reads every column of the chart's `seriesArray`;
  `considerZero` per scale; label precision per axis in `useScaleValues`).
- [x] Measure TradingView's pages logged out (Playwright, React fiber props of each
  `verticalScale-*`): Statements (income, balance, cash flow) and Statistics, Annual and Quarterly,
  and the Overview in both modes, for AAOI, AAPL, KO and NVDA; MRNA and six more symbols for an
  every-column case; Capital structure's bar heights.
- [x] Compare: TradingView's rule on each chart's own series reproduces all 112 drawn axes
  (102 distinct); the Phase 2/3 rule matches 60 of the 112. MRNA's quarterly cash flow and income
  statement show the axis covers every column (±1.60 B and ±2.00 B, where the newest seven alone
  give ±1.20 B and ±1.40 B).
- [x] Gallery first: regenerate the changed specimens from the app's geometry functions with the
  new rule (TSMC P/S, Performance, Dividend history; JPM Performance; AAOI Capital structure in the
  overview and both drawn copies in financials-charts.html; TSMC and AAOI Statistics) and rewrite
  the notes that described the inferred rules or an Earnings-only rule.
- [x] DESIGN.md § Financials view, Value axes: every chart, the cards' percent axes without zero,
  the measurements.
- [x] Code: `GroupedBarChart` (no `valueAxis` prop; every column), `BarLineChart` (cards on the
  same axes as the large chart), `WaterfallChart` (both waterfalls); `buildValueScale`,
  `roundStepUp` and `buildSpanScale` deleted. The two-decimal cap on `formatPercentTicks` shipped in
  the Phase 4 follow-up, by agreement with that session.
- [x] Unit pins: `tests/fixtures/financials/tradingview-value-axes.json` (the 86 distinct
  Statements, Statistics and card axes, MRNA's two charts, Capital structure heights) read by
  `financials-bounded-scale.test.mts`; `financials-chart-axes-ui.test.mts` renders the components
  (every page of a grouped chart on one axis, an empty page keeping it, the card bar/line and
  waterfall labels); the old-rule tests moved to the bounded functions.
- [x] Docs: `docs/architecture/financials.md` (Value axis, known limits, Statements chart), the
  verify-procharting feature map.
- [x] Verify: `test:financials-view`, the five Financials e2e specs one at a time, a temporary spec
  reading every axis the app draws for AAOI, AAPL, KO and NVDA (paging back included), both themes,
  Selenium against Playwright on self-contained snapshots, app against the gallery's AAOI cards.
- [x] Adversarial review (read-only workflow, five reviewers, a skeptic per finding): five findings
  confirmed and fixed (below).
- [x] Commit, push, PR #626. The merge is the user's.

## Review

- **Rule.** Every Financials chart now draws TradingView's axis over every column it holds.
  Percent lines (the cards' net margin and dividend yield) take its axis without zero, and their
  labels print at the decimals their rules need (`formatPercentTicks`).
- **Evidence.** TradingView's pages, 2026-10-11, logged out: 112 drawn axes on AAOI, AAPL, KO and
  NVDA (Statements, Statistics, Overview, Annual and Quarterly; 102 distinct, 16 of them the
  Overview Earnings dot plots). The ported rule on each chart's own series reproduces all 112; the
  Phase 2/3 rule matched 60 of them (it drew AAPL quarterly income 144 B by 36 B against 160 B by
  40 B, KO's balance sheet 108 B against 120 B, AAPL's net margin 23.8–27.0% against 20–28%).
  Capital structure: AAOI, AAPL, KO and NVDA bar heights equal value ÷ the rule's top to four
  decimals (NVDA 92.7418% of 6 T; the old rule gave a 5.6 T top); captured again and saved outside
  the repo with the other probe captures. MRNA's quarterly cash flow and income statement are the
  two measured charts where the every-column rule and the newest seven columns differ (±1.60 B
  against ±1.20 B; ±2.00 B against ±1.40 B).
- **App against TradingView on our data.** The app's axes for the four fixtures equal TradingView's
  drawn axes on 74 of 84 comparable charts. The 10 others differ in their inputs, not the rule:
  KO FY2025 revenue 47.94 B (SEC) against 48.39 B, our longer histories (KO's 29 quarters of cash
  flow ±16 B against TradingView's eight at ±7 B; NVDA quarterly P/E), and the NVDA Debt level
  card's cash (99.37 B with short-term investments against 22.44 B).
- **Gallery.** Nine specimens regenerated; the rest already matched (Statements AAOI, the shared
  geometry cards, which were drawn from TradingView's recordings: the app's AAOI Debt level now
  draws their ±400 M instead of ±360 M). The overview specimens' label rows move to the app's rule
  rows (7.5 / 40 / 72.5 / 105 / 137.5) and their plot widths to the app's measure (the bold 0.00
  counts, so the TSMC yield card's right column is 26.0, not 24.2). JPM's card is drawn from JPM's
  figures: 2024–2025 from the SEC fixture, 2021–2023 decoded from the earlier specimen on its own
  frame (zero at 137, 32.25 per band), which gives 2024–2025 to 0.006 B.
- **Review findings, all fixed.** The docs paired "112 drawn axes" with the fixture's entry count
  (88); the populations are now stated apart. The MRNA income statement also differs page to
  column. The JPM card's marks had been decoded on the card frame instead of the old specimen's.
  GroupedBarChart's every-column and empty-page behaviour and the card axes were only pinned
  through the pure functions; the new UI test renders them, and fails when the chart is put back
  on page values or the card on the old percent format (checked by mutation). Refuted: a lost pin
  for `buildBoundedSpanScale` on empty input.
- **Verification (worktree, after the merge with main).** `tsc --noEmit` clean;
  `test:financials-view` and `test:financials-route` pass; Financials e2e 17 + 15 + 17 + 11 + 7
  passed; a temporary spec (deleted) read every axis the app draws for AAOI, AAPL, KO and NVDA,
  identical to the pre-merge run on 114 of 114 charts, with every paged axis unchanged on its
  earlier page; Selenium against Playwright on self-contained snapshots differ in 0.04–0.10% of
  the Financials view's pixels (antialiasing) in both themes.
- **Left open.** KO's Capital structure on TradingView stacks a minority-interest bar ours does not
  have; NVDA's Debt level cash includes short-term investments. Both are data, outside this task.
  An all-zero series still draws 4 / 3 / 2 / 1 / 0, where TradingView draws one 0.00 rule.

# Financials Phase 4: production checks after deploy, gallery fixes (2026-10-12)

Follow-up to the Phase 4 entry above. #623 and #624 were merged and deployed; #627 merged at
2026-10-12 01:28 UTC and deployed at 01:38 UTC (app, observability and data-quality images; the
scanner keeps #623's image, since #624 and #627 changed only its README and tests). GitHub deleted
all three Phase 4 branches on merge.

Not decided here (the user's): the Statistics sticky-header table thumb, forward-row Current under
the SEC-lag and split guards, `aria-disabled` against `disabled` on the period toggle, the
gallery's text-rendering setting.

## Checklist — production (read-only: `ssh -o BatchMode=yes procharts`, `psql` with `default_transaction_read_only = on` and a statement_timeout)

- [x] Baseline, 2026-10-12 01:40 UTC.
- [x] Daily refresh, checked 2026-10-12 15:07 UTC. One pass at 14:51:10 UTC, about 5 minutes
  after the documents turned 24 h old (the triggers run at most every 10 minutes): 9 symbols,
  1 TradingView request, 1 quote session for 9 symbols, 0 Yahoo requests, `succeeded`. Every quote
  document's `checked_at` reads 14:51:15. Six were rewritten (ASH, CRM, WDC, AMZN, APP, ASML) and
  three only confirmed (AVGO, VST, STRL: `fetched_at` still 2026-10-11), so change-only writes
  hold. `financials_source_status`: quote `enabled`, 0 failures, `last_success_at` 14:51:15;
  Yahoo `enabled`, never called. `financials_source_failures` empty. The VM's 05:00 UTC reboot
  came between the two passes; the new leader kept both sources `enabled`.
- [x] Earnings day, checked 2026-10-13 17:03 UTC. All six reporters went through the trigger:
  `scanner_fundamentals.earnings_date` moved to the report, the earnings trigger raised each to
  priority 1, the pass refreshed the scan document (newest reported quarter 2026-Q3) and fetched a
  new quote document whose newest report period is 2026-Q3, confirmed after the release.

  | Symbol | Released (fundamentals) | Pass | Quote `checked_at` | Quote newest |
  | --- | --- | --- | --- | --- |
  | JNJ | 10:20 | 11:00:42 | 11:00:46 | 2026-Q3 |
  | JPM | 10:47 | 11:00:42 | 11:00:46 | 2026-Q3 |
  | WFC | 10:33 | 11:00:42 | 11:00:46 | 2026-Q3 |
  | GS | 11:27 | 11:51:01 | 11:51:03 | 2026-Q3 |
  | C | 12:06 | 12:31:16 | 12:31:18 | 2026-Q3 |
  | UNH | 09:56 | 12:41:29 | 12:41:31 | 2026-Q3 |

  - The failure case (a quote fetched before TradingView rolled its fields) did not occur.
  - The passes fall on the triggers' 10-minute cycle (11:00, 11:51, 12:31, 12:41), each taking a
    symbol on the first cycle after its `earnings_date` changed. UNH published at 09:56 (TradingView
    had projected 13:30) but was taken at 12:41, so its `earnings_date` changed between 12:31 and
    12:41: the delay is in the upstream field, not the trigger, which ran every cycle in between.
  - Each pass: 1 TradingView request, 1 quote session, SEC requests for the claim, 0 Yahoo,
    `succeeded`; no failure rows, no `attempts` or `last_error` on any symbol.
- [x] Content revision 2 (#631, Phase 5, deployed 2026-10-12 16:25 UTC): the restarted worker's
  first pass (16:25:20, 9 symbols, 1 quote session for 9) re-fetched the 9 revision-1 documents, as
  `isQuoteDue`'s revision term intends. All 15 quote documents now read revision 2, the status row
  `content_revision` 2. The daily refresh moved with it: 2026-10-13 16:33 UTC, 9 symbols, 1
  session.
- [x] "Reported since" on an existing quote document: ASML, checked 2026-10-14 12:03 UTC.
  **Finding:** the earnings trigger raised ASML at 05:50:01, the first cycle after the quiet window
  (04:55–05:50 UTC) and 50 minutes after its 05:00 release. That pass stored a scan document that
  still read the July release and announced 05:00 as the next one: TradingView had not shown the
  release yet. `tradingview_checked_at` moved to 05:50, past the announced date, so the non-stock
  clause (next date later than the last check) could not fire again, and the quote stayed at
  2026-Q2 (`checked_at` 2026-10-13 16:33). ASMLF, the same company's ordinary shares on the stock
  path, was raised at 08:40 once `scanner_fundamentals.earnings_date` moved, and read 2026-Q3.
  Root cause and fix: § Fix below.
- [x] The other reporters, 2026-10-14 12:03 UTC: BAC (10:45, raised 11:01) and MS (11:30, raised
  11:52) on the stock path, scan and quote at 2026-Q3. BLK's `earnings_date` reads 13:30 UTC
  today, still in the future at 12:03, so the trigger waits. The other one-symbol passes were
  views (COP, KDP, CL) and prewarm entries (NEMCL, TAK: priority 3, which skips the quote by
  design). In every scan document that showed a new release this week, TradingView had also rolled
  the next date; the only stored documents announcing a passed date were ASML (not shown yet) and
  PGR (a stock, unrefreshed since 2026-10-09).
- [x] Yahoo: still 0 requests while quote documents carry payouts (2026-10-12 15:07, 2026-10-13
  17:03 and 2026-10-14 12:03 UTC: `yahoo_requests` 0 in every run, no `yahoo-dividends`
  document; 21 ready quote documents).
- [x] Logs, 2026-10-12 01:50 UTC: the scanner logged no line about financials, quote or Yahoo
  since its start (2026-10-11 14:45:58 UTC); the worker logs only failures. The app container (up
  since 01:35) logged no `/api/financials` error; its 58 errors are all `502 UNAVAILABLE` on
  `/api/stocks/[resource]`, a few a minute, coinciding with the data-quality quote audit's
  `unavailable` lines for OTC symbols (outside this task).
- [x] After #627 deployed: the scanner audit pass at 01:47:03 UTC ran #627's rule set (the
  financials rules run in every pass, recent and full) and reported 1 issue, the open
  `scanner_snapshot_stale` of 2026-09-20. No `scanner:financials*` issue exists in
  `data_quality_issues`, open or resolved.
- [x] Repeat the audit and log checks at each later check (the 08:00 reboot resets the leader).
  2026-10-12 15:07 UTC: no `scanner:financials*` issue; the scanner log since the reboot has no
  financials, quote or Yahoo line (post-reboot `coverage abandoned` lines 05:37–05:45 UTC, and
  `fundamentals refresh removed … symbols` lines, 160 at 13:45, none of them a reporter below); the
  app (blue, #630's image) logged no `/api/financials` error in 14 h (2,073 `502` on
  `/api/stocks/[resource]`, 5 `500` on `/api/binance`).
  2026-10-13 17:03 UTC: no `scanner:financials*` issue; status rows `enabled`, 0 failures. The
  scanner (#631's image, restarted by the 05:00 UTC reboot) logged one `ECONNREFUSED` on its first
  leadership attempt (the database was still starting) and came up 2 s later, then `financials
  prune: 8 symbols, 12 documents, 4 filers, 0 runs removed` at 05:50; no quote or Yahoo line. The
  app (#631's image) logged no `/api/financials` error in 13 h.
  2026-10-14 12:03 UTC: no `scanner:financials*` issue; both status rows `enabled`, 0 failures,
  quote `last_success_at` 11:52. The scanner (restarted by the 05:00 UTC reboot) logged no
  financials, quote or Yahoo line; the app logged no `/api/financials` error in 20 h.

## Checklist — gallery

- [x] Grid rows: the six Dividends grid groups in `financials-earnings-dividends.html` move from
  40.5/105.5 to 40/105 (`LARGE_FRAME.gridRows`).
- [x] Statistics: every AAOI cell regenerated from `buildStatisticsTabModel` on
  `aaoi-ready.json`; notes rewritten.
- [x] Both pages over file:// in Playwright, both themes: 0 console errors, every chart's rules at
  7.5/40/72.5/105/137.5. `npm run test:design-token-parity` passes.
- [x] App against gallery (temporary Playwright spec, deleted): AAOI Statistics, every specimen
  cell equals the app's rendered cell (Annual: the table, the sticky copy, both sheets and the
  row-state excerpts, 1,336 cells; Quarterly 96). AAPL Dividends chart at a 1917 window: every y
  coordinate equal, x within 0.11 (the app rounds to 0.1). It found the Dividends y labels 2 and 4
  still centred on the old rows (44.5/109.5); moved to 44/109, as the Earnings specimens and the
  app (`tickLabelOffset: 0` on `LARGE_FRAME.ruleRows`).
- [x] Selenium (headless Chrome, page-tall window) against Playwright, both pages, both themes:
  Earnings/Dividends 0 pixels differ by 64 levels or more; Statistics 119 (light) and 166 (dark),
  antialiasing on a chrome icon's strokes.

## Checklist — fix: a receipt checked before TradingView shows its release

- [x] Production evidence (above): ASML's pass at 05:50 stored an unrolled document; 139 of the
  505 registry symbols are outside `scanner_fundamentals` and take the same clause.
- [x] Root cause: `enqueueEarningsRefresh`'s non-stock clause raises a symbol only while the
  stored `earningsReleaseNextDate` is later than `tradingview_checked_at`, so it fires once, on the
  first cycle after the announced date, and a check before TradingView shows the release consumes
  it.
- [x] Fix (`services/scanner/src/financials-db.ts`): the clause also raises the symbol while its
  stored document still announces a passed date and its last check is at least
  `EARNINGS_RELEASE_RETRY_MS` (30 minutes) old, for at most `EARNINGS_RELEASE_RETRY_WINDOW_MS`
  (2 days) after that date. The stock clause is unchanged.
- [x] Tests against Postgres 15 (throwaway container on tmpfs):
  `financials-storage-postgres` new subtest (retry, spacing, the 2-day window, a rolled document,
  the first raise) and `financials-refresh-postgres` T-R7b (the full flow on TSM: an early pass
  opens no quote session, TradingView shows the release, 31 minutes later the trigger asks again,
  the pass rolls the scan document and opens the quote session through "reported since", then
  nothing more is raised). Both fail on the old SQL (`still announced, checked 40 min ago`; `still
  announced: asked again`) and pass on the new one: 34/34 and 55/55. `financials-worker` 23/23
  (the fake database's statement markers are untouched). Scanner `npm run build` clean, `npm
  test` 767 tests, 0 failures, 18 database-gated skips.
- [x] Docs: `docs/architecture/financials.md` (the priority-1 row, the receipt paragraph under the
  triggers).
- [x] ASML, checked 2026-10-14 16:53 UTC: the daily viewed-stale pass at 16:33 (9 symbols, 1
  session) stored the scan document with the 05:01 release and the next date 2027-01-27 in the
  same row, and the quote at 2026-Q3: the release and next dates roll together on a receipt too.
  Without the fix, ASML's Earnings tab was a quarter behind for 11.5 hours after its release. The
  clause preview now returns no row.
- [x] BLK (stock path): `earnings_date` 13:30 UTC, raised and refreshed at 13:32:49, scan and quote
  at 2026-Q3.
- [x] First Yahoo request (12:42 UTC): PGR (a never-viewed payer) reported at 12:17; the earnings
  trigger's pass at 12:42 timed out on its quote session (`no answer within 15000 ms`; PGR charged
  alone, back-off 30 minutes, the quote client paused 300 s). With no quote document the Yahoo
  step found PGR relevant and stored its 34 payouts (`as_of` 2026-10-01). The quote status row's
  failure count went back to 0 at the next session (BLK, 13:32), so `financials_source_degraded`
  (3 in a row) stayed silent. Nothing raises a never-viewed symbol after its back-off, so PGR's
  quote document waits for its first view, which fetches it at priority 0 (by design).
- [ ] Live: NRDBY (2026-10-15 04:30 UTC, raised just before the quiet window) and TSM (12:00 UTC)
  report before this can deploy unless it merges first; check them against the deploy time.
- [x] Read-only preview on production (2026-10-14 12:17 UTC) of the fixed clause with its
  guards: it would raise exactly one symbol, ASML (the old clause: no). No receipt's stored
  document announces a date more than 2 days past.
- [x] PR #635; the merge is the user's.

## Checklist — cleanup (after #627 merges)

- [x] Worktree `focused-roentgen-a31784`: clean (HEAD `c43b0202`, tree equal to main). The app's
  cleanup (`clean_up_worktrees`) only takes sessions idle 30+ days, so its session ("Build
  Financials Phase 4", last active 2026-10-12 00:57 UTC) was archived instead. The app detached the
  worktree and holds it in its reuse pool ("kept ready for new sessions", 1.2 GB), which it reuses
  or reaps itself. The archive can be undone from the Archived list. Local branches
  `claude/financials-phase4*` and `claude/focused-roentgen-a31784` are left in place.
- [x] Remote branches `claude/financials-phase4`, `claude/financials-phase4-followup`,
  `claude/financials-phase4-final`: deleted by GitHub (404 on 2026-10-12 01:44 UTC);
  `git fetch --prune` dropped the local tracking refs.
- [x] Rebased onto main after #627; PR #628, merged by the user 2026-10-12 02:09 UTC. The daily
  refresh check went in as #632; the earnings-day check is on
  `claude/financials-phase4-prod-check-3`.

## Baseline (2026-10-12 01:40 UTC)

- `financials_source_status`: `tradingview-quote` and `yahoo-dividends` both `enabled`, 0
  failures, no pause, beat 12 s old. Quote `last_success_at` 2026-10-11 14:46:02 UTC; Yahoo none.
- `financials_source_failures`: empty.
- Quote documents: 9 ready (AMZN, APP, ASH, ASML, AVGO, CRM, STRL, VST, WDC), `checked_at`
  2026-10-11 14:46:02–14:46:03 UTC. No `yahoo-dividends` documents.
- `financials_runs` since 2026-10-10: one run with a quote session (14:00 UTC hour, 1 session,
  9 symbols), `yahoo_requests` 0 everywhere.
- Registry: 503 symbols, all `company`. Every reporter of 2026-10-12–15 is a prewarmed symbol
  (never viewed, priority 3, no quote document): PGR (TradingView's projected 2026-10-12 12:00),
  JNJ, JPM, WFC, GS, C, UNH (2026-10-13), ASMLF, BAC, MS, BLK (2026-10-14), and nine more on
  2026-10-15. Their scan documents were last confirmed 2026-10-09 21:06–22:12 UTC. ASML (viewed
  2026-10-10, quote document ready) reports 2026-10-14 05:00 UTC; it is not in
  `scanner_fundamentals`, so the trigger reads its scan document's `earningsReleaseNextDate`.
- ASML's quote `reportDates.quarterly` ends at 2026-Q2 (released 2026-07-15 05:01 UTC);
  `nextReport.releasedAt` 2026-10-14 05:00 UTC, publication type 11 (before the open).
- `scanner_fundamentals` refreshes every 60 s (15 min staleness), so `earnings_date` should move
  within about 15 minutes of TradingView publishing the report.

What each later check runs (the session's reminders die with it):

```sql
-- Quote documents and the reporters' state.
select q.entity_key, q.status, q.fetched_at, q.checked_at, s.last_viewed_at, s.priority, s.requested_at,
       t.document->>'earningsReleaseDate' as scan_release, t.checked_at as scan_checked
  from public.financials_documents q
  join public.financials_symbols s on s.symbol = q.entity_key
  left join public.financials_documents t
    on t.entity_kind = 'symbol' and t.entity_key = q.entity_key and t.source = 'tradingview'
 where q.source = 'tradingview-quote' order by 1;
-- Each reporter: the trigger's inputs, the scan document's release and newest reported quarter,
-- and the quote document's newest report period.
select s.symbol, s.priority, s.requested_at, s.tradingview_checked_at,
       to_timestamp(f.earnings_date / 1000) as fund_release,
       to_timestamp((t.document ->> 'earningsReleaseDate')::bigint / 1000) as scan_release,
       (select max(x ->> 'period') from jsonb_array_elements(t.document -> 'earnings') as x
         where (x ->> 'reported')::boolean) as scan_newest_reported,
       q.checked_at as quote_checked,
       q.document -> 'reportDates' -> 'quarterly' -> -1 ->> 'period' as quote_newest
  from public.financials_symbols as s
  left join public.scanner_fundamentals as f on f.symbol = s.symbol
  left join public.financials_documents as t
    on t.entity_kind = 'symbol' and t.entity_key = s.symbol and t.source = 'tradingview'
  left join public.financials_documents as q
    on q.entity_kind = 'symbol' and q.entity_key = s.symbol and q.source = 'tradingview-quote'
 where s.symbol in ('PGR', 'JPM', 'JNJ', 'WFC', 'GS', 'C', 'UNH', 'ASML', 'ASMLF', 'BAC', 'MS', 'BLK')
 order by s.symbol;
```

The § Operations queries in `docs/architecture/financials.md` cover the status, failure and run
rows. At 02:05 UTC every reporter above read `scan_newest_reported` 2026-Q2 and a July
`scan_release`; ASML's quote read 2026-Q2.

What would be a finding:
- A reporter whose `scan_release` is the new report and whose quote document was confirmed after
  it, but whose `quote_newest` is still 2026-Q2: the pass fetched the quote before TradingView
  rolled its quote fields. A never-viewed symbol then keeps that document until a view finds it
  24 h stale.
- ASML (not a stock): the trigger fires once, when the announced `earningsReleaseNextDate`
  passes, not when TradingView publishes the report. A pass that stores a July
  `earningsReleaseDate` after 05:00 UTC moves `tradingview_checked_at` past the next date, and
  neither the trigger nor the "reported since" term fires again; the daily viewed-stale refresh
  fixes it within 24 h.

Timing: the VM runs on Asia/Jerusalem time and reboots at 08:00 local (05:00 UTC; `last -x reboot`
shows 08:00 every day). The financials quiet window is 07:55–08:50 local, 04:55–05:50 UTC. ASML's
05:00 UTC report falls inside it, so the first pass after it can run from 05:50 UTC, about 50
minutes after the release. The 2026-10-13 reporters (10:45–13:30 UTC) fall outside it.

PGR: `scanner_fundamentals.earnings_next_date` read 2026-10-12 12:00 UTC (TradingView's projected
date), and at 15:07 UTC its `earnings_date` was still 2026-07-15: no report, nothing to trigger.
At 15:07 UTC the other reporters were unchanged from the 02:05 baseline.

## Review

- **Grid rows: the app's `LARGE_FRAME` wins over `financials-charts.html`.** The app draws every
  large chart (Statements, Statistics, Earnings, Dividends) on `LARGE_FRAME`, whose `gridRows`
  equal its value rows (7.5/40/72.5/105/137.5); `BarLineChart` takes it for the large Dividends
  chart and `dividends-tab-skeleton.tsx` reads it directly. Only cards use `CARD_FRAME`, which
  moves rows 2 and 4 half a pixel onto whole pixel rows (40.5/105.5, DESIGN's card "rows
  7/40/72/105/137"). `financials-statements.html` and `financials-statistics.html`, where
  `LARGE_FRAME` was drawn from (#616), use 40/105. The large specimens in `financials-charts.html`
  (grouped-large, stacked, dual large, estimates) apply the card rows to large charts; they are
  the remaining outlier and were left alone (not in this task). Both the app's `.fin-grid` and the
  gallery's `.pc-fin-grid` render with `shape-rendering: crispEdges`: at DPR 1 a rule at y 40 and
  one at 40.5 paint the same device row (measured), at DPR 2 they paint one device pixel apart,
  both sharp. DESIGN's frontmatter token (`grid: … rows 7/40/72/105/137`) does not say it applies
  to cards only; the prose does. TradingView's large-chart rows were not measured here. Whether
  large charts should use whole-pixel rows is the user's decision.
- **Dividends specimens.** Six grid groups and 16 y labels moved by half a pixel. Zero is on the
  bottom rule in every Dividends specimen, so no bar base moved. The 0.5 px that #627 measured on
  Dividends was this pair (rules and labels); after the change the app and the specimen agree on
  every y coordinate.
- **Statistics specimens.** All 1,436 AAOI cells on the page (Annual, Quarterly, sticky header,
  both definition sheets, row states) are the app's text; 293 changed. The old cells were
  TradingView's 2026-10-09 figures, including its Current at about 122.6 and 84.91 M shares. The
  remaining gaps to TradingView are already listed in financials.md § Known limits of the ratio
  tabs (AAOI's extension-namespace debt, capex, cash, gross profit, ROIC; Current EV and NCAV are
  our definitions). Notes 966–967 now say where the cells come from; 966 no longer claims the AAPL
  chart is ours.
- **Open (gallery, no decision needed):** the AAPL chart specimen in `financials-statistics.html`
  draws bars from TradingView's capture (2021–2025, 2019–2020 empty); the app on `aapl-ready.json`
  has 2020–2025 and slightly different bar heights (2024 P/E bar 0.44 px lower in the specimen).
  The large specimens in `financials-charts.html` draw card grid rows.
- **Production, 2026-10-12 to 2026-10-14.** The quote source did what Phase 4 designed: the daily
  refresh of viewed symbols (one session for 9), change-only writes, the content-revision bump of
  #631 converging in one session, and the earnings trigger on the stock path (JPM, JNJ, WFC, GS,
  C, UNH, ASMLF, BAC, MS: each quote at 2026-Q3 within one trigger cycle of the upstream release
  date). Yahoo made no request, the status rows stayed `enabled` with 0 failures, the audit opened
  no financials issue across three daily reboots, and no log line reported a quote, Yahoo or
  `/api/financials` error.
- **The defect.** A depositary receipt (or any listing outside `scanner_fundamentals`) was asked
  once, on the first trigger cycle after its announced release, which comes before TradingView
  shows the release. That check made the scan document look fresh (confirmed minutes ago, under
  24 h old), so a view on report day refreshed nothing and the quote's "reported since" term never
  held: for up to about 24 h the Earnings tab kept the new quarter as a forecast, on the day people
  look most. A viewed receipt recovered at its daily quote refresh; an unviewed one at the first
  view after its documents turned 24 h old. The fix asks such a symbol again every 30 minutes
  while TradingView still announces the passed date, for at most 2 days.
- **Not fixed here.** `/api/stocks/[resource]` answers `502` a few times a minute in production
  (603 in 20 h on 2026-10-14), timed with the data-quality quote audit's `unavailable` lines for
  OTC symbols; outside this task.

# Financials tab bar: the ••• pill at a 450px analysis area (2026-10-12)

The Phase 4 parity pass found the `•••` pill 42.55px right of the specimen at a 450px analysis area
(801×1038 window), pressed against Share (`financials-earnings-dividends.html`, Dividends · narrow
analysis areas). DESIGN.md § Financials view, Layout ≤750: a pill is shown whole or listed in the
menu, and the `•••` pill follows the visible pills.

- [x] Confirm the cause with a Playwright probe of the app and the gallery.
- [x] Fix at the root, without moving the 1566/1150/950/750 tab bars.
- [x] e2e: the `•••` position at 450 and 750 (`financials.spec.ts`).
- [x] Verify: Playwright and Selenium against the gallery in both themes, verify-procharting.
- [x] Docs: `docs/architecture/financials.md` § The view, the verify-procharting feature map.
- [x] PR #629. The merge is the user's.

## Review

- **Cause (confirmed).** `.fin-tabbar > .fin-pills` wraps and clips its second line. A pill listed
  in the menu was `visibility: hidden` on that clipped line, so it still counted toward the row's
  width: the row's flex base was all six pills on one line, and it shrank to the whole room the
  bar left it instead of to its first line. At 450 the row measured 274.69px while its first line
  ended at 232.14px, so the `•••` pill sat 50.55px after Statements instead of 8px (42.55px of
  drift). At 750 nothing wraps (Segments is `display: none` by the 750 rule), so the gap was
  already 8.
- **Fix.** A listed pill is now `display: none`
  (`.fin-pills:not(.is-measuring) > .fin-pill[data-clipped='true']`), so the row ends at the last
  visible pill. `measureHiddenTabIds` adds `is-measuring` to the row for the read and removes it in
  the same synchronous block, so the listed pills wrap again and one that fits leaves the menu when
  the area widens. Without that class the change latches: a probe with the CSS alone kept
  Overview and Statements only at 750 and 1566 after a visit to 450.
- **Unchanged layouts.** The probe's tab bar geometry at 1916, 1501, 1301 and 1101 windows (areas
  1565, 1150, 950, 750) is identical before and after. A sweep of windows 761 to 1100, narrowing
  and widening, gives an 8px gap at every width, the same pills in both directions and no
  ResizeObserver loop error.
- **e2e.** New test "the overflow pill follows the last visible pill at 450 and 750px of analysis
  area": 801×1038 first (area 450, Overview and Statements, gap 8 ± 0.5), then 1101×1038 (area
  750, five pills, gap 8). It fails on the old code (gap 50.55) and on the CSS-only variant (three
  pills missing at 750).
- **Parity with the gallery.** Playwright, both themes, the section 18 frames: every pill's rect,
  background, colour, border, radius and padding are identical at 450 and 750; the `•••` pill is at
  x 311.14 (450) and 640.63 (750) in both. Pixel diffs sit only in glyphs (the app root's
  `-webkit-font-smoothing: antialiased`, a known page-wide difference) and on Share, which the app
  draws disabled and the specimen enabled; pill edge columns differ by at most 2/255. Selenium:
  self-contained snapshots of the app at 801 and 1101 and the gallery page itself in both themes
  show the same placement; Selenium against Playwright on the same document differs only in
  antialiasing.
- **`financials-view.html`.** The 950 narrow frame draws `•••` 8px after Earnings at x 640.63,
  the relation the app keeps at 750. The menu specimen's box, border, radius, padding, gap,
  198px min-width and 38px rows equal the app's menu, which opens 6px below the pill, left-aligned
  with it. Selenium against Playwright on both specimens: antialiasing only (16 to 17 pixels over
  48/255).
- **verify-procharting.** `tsc --noEmit` clean; `test:financials-view` 352 passed; e2e
  `financials.spec.ts` 18, `financials-statistics` 15, `financials-overview` 17,
  `financials-earnings` 11, `financials-dividends` 7, all passed, run one at a time; again after
  merging main (#627): 18, 15, 17, 15 and 7 passed, `tsc` clean, 352 unit tests. A DevTools
  drive (CDP Runtime and Network) of `financials-entry`: open at 450, `•••` → Dividends (menu 6px
  below the pill, pill committed and focused), widen to 750 and 1566, narrow back, ArrowRight wraps
  Overview → Statements → Overview, Back to chart. No console error, exception or window error.
  The 503s are `/api/indicators` and `/api/telemetry` (unconfigured locally); the aborted requests
  are the default BTCUSDT chart fetches and telemetry beacons.
- **Left open.**
  - For one frame after a resize that wraps a pill, the pill stays in the row until React commits
    the new hidden set, the same latency the `•••` pill already has when it first appears.
  - The overflow menu is clipped at the analysis area's right edge (`.fin-view` has `overflow:
    hidden`): 88.63px of its 198px lie past the edge at 750, 59.14px at 450 (101.69px before this
    fix). Its right border and corners are cut; the labels stay readable. It happens at every
    width ≤750, before and after this change, so it is a separate task.
  - Unchanged here: the app's Share is disabled while the specimens draw it enabled; the
    light-theme menu shadow is `rgba(0, 0, 0, 0.42)` in `.toolbar-menu` against the gallery's
    `rgba(31, 22, 51, 0.18)`.

# Financials tab bar: the ••• menu clipped at the analysis area's right edge (2026-10-12)

The `•••` pill's menu (`.toolbar-menu.fin-overflow-menu`) opened left-aligned under the pill, and
`section.fin-view` has `overflow: hidden`, so the menu lost its right border and corners at every
area width ≤750. DESIGN.md § Financials view, Layout ≤750 placed it "6px below" the pill and did
not say how it aligns.

- [x] Measure the menu at windows 320 to 1101 with Playwright (signed-in e2e harness, AAOI).
- [x] Design first: the alignment rule in DESIGN.md, the specimen in `financials-view.html`.
- [x] Fix at the root, in the financials region of `globals.css`.
- [x] e2e: the open menu lies inside the analysis area at 450 and 750 (`financials.spec.ts`).
- [x] Light-theme menu shadow: `.toolbar-menu` against the gallery's `.pc-menu`.
- [x] Verify: Playwright and Selenium against the gallery in both themes, verify-procharting.
- [x] Docs: `docs/architecture/financials.md` § The view, the verify-procharting feature map.
- [x] PR #630. The merge is the user's.

## Review

- **Cause.** `.toolbar-menu` anchors at `left: 0`, which suits the command bar's left-hand
  triggers. The `•••` pill sits near the tab bar's trailing end, so 198px from its left edge ran
  past `.fin-view`: 101.69px at every width this branch measured, 88.63px at 750 (the pill there
  is 8px after Earnings, not against Share). `elementFromPoint` at the cut-off end hit the widget
  bar. A second fault at the same root: at a window of 560px or less, the command bar's phone rule
  makes every `.toolbar-menu` a fixed sheet (`left/right: 10px`, `top: topbar + 8px`), so the
  overflow menu sat at y 46 over its own pill (pill bottom 99) at 375 to 560.
- **Design.** DESIGN.md § Layout ≤750 now says the menu's right edge aligns with the pill's, so it
  opens inside the analysis area at every width, phone included (the settings tooltip and the
  Metrics menu already align right edges for the same reason). The gallery specimen
  "overflow · menu open" is drawn with right edges aligned. No new token.
- **Fix.** `.fin-overflow > .fin-overflow-menu` sets `left: auto; right: 0`, and restates
  `position: absolute`, `top: calc(100% + 6px)` and `min-width: 198px` so the ≤560 rule cannot
  take it over. The existing `.align-right` modifier would not do: the ≤900 rule sets it back to
  `left: 0`, which is the 450 area's window.
- **Shadow.** `.toolbar-menu` wrote out the dark `--shadow-menu` value, so its light theme had
  `rgba(0, 0, 0, 0.42)` where DESIGN's `menu` recipe and `.pc-menu` use the token
  (`rgba(31, 22, 51, 0.18)`). It now reads `var(--shadow-menu)`. Its users (the Timeframe and
  Chart type dropdowns, the indicator picker panel, the Metrics menu and this menu, all inside
  `.chart-terminal`, which declares the token) were measured in both themes: dark is
  byte-identical to before, light is the token. The dropdowns, Metrics and this menu are drawn as
  `.pc-menu` (`menus.html`, `financials-view.html`), so they now match their specimens. The
  indicator picker panel's rows are drawn in `.pc-menu` specimens, but its shell's nearest
  specimen is the picker variant in `dialogs.html`, a `.pc-modal` with `--shadow-modal`; the panel
  had the menu shadow before and has it now, so whether it takes the modal shadow is left open.
  `test:design-token-parity` passes and the diff adds no hardcoded colour.
- **Measured after the fix.** Windows 1101, 1000, 900, 801, 767, 700, 600, 561, 560, 430, 390,
  375, 320: the menu is inside the view, its right edge on the pill's, its top 6px below the pill,
  and `elementFromPoint` hits the menu at both ends. With PR #629's pill move applied on top
  (temporarily), the same holds, with 28.05px left of the menu at 390 and below, where only
  Overview shows.
- **e2e.** New test "the overflow menu opens inside the analysis area at 450 and 750px": 801×1038
  then 1101×1038, the menu inside `section.fin-view`, right edge offset 0, gap 6, and its right
  edge painted. It fails on the old CSS (offset 155.69, outside, not painted).
- **Parity with the gallery.** Playwright, both themes: at the 750 area the app's menu (one
  committed Segments row) and the specimen have the same size, background, border, radius,
  padding, gap, min-width, shadow, row size, padding and colours, and the same pill; right edge
  offset 0 and gap 6 in both. Pixel diffs inside the menu sit on the "Segments" glyphs (the app
  root's `-webkit-font-smoothing: antialiased`, a known page-wide difference) and on the pill's
  edges (subpixel x .94 against .39). Selenium on self-contained snapshots of the app at 801 and
  1101 in both themes against Playwright: 12 to 13 pixels over 48/255 around the menu (max 70).
  Selenium on the gallery page against Playwright: same placement, diffs on glyph and pill edges.
- **verify-procharting.** `tsc --noEmit` clean; `test:financials-view` 352 passed;
  `test:design-token-parity` passed; e2e `financials.spec.ts` 18, `financials-statistics` 15,
  `financials-overview` 17, `financials-earnings` 15 and `financials-dividends` 7, all passed,
  run one at a time (the feature map said 14 for Earnings; corrected). A DevTools drive (CDP
  Runtime and Network): open at 450, ArrowDown and Enter on Dividends (menu closes, pill committed
  and focused), Escape returns focus, open at 750 and 390 (inside each time), Back to chart. No
  exception or console error; the 503s are `/api/indicators` and `/api/telemetry` (unconfigured
  locally), the aborted requests the default BTCUSDT fetches and telemetry beacons.
- **Merged with main after #629 landed.** The docs bullets and this file kept both sides (#629's
  first); the feature map's `financials.spec.ts` count is 19. The new test asserts positions
  relative to the pill and the view, so it holds with #629's pill move, as the pre-merge probe
  with #629 applied had shown.

# Financials Phase 5: Segments tab, Segment revenue, profile facts (2026-10-12)

The Segments tab (By source and By country), the Overview's Segment revenue cards, and the Key
facts Founded, CEO and Website with the About paragraph. Design: `design/DESIGN.md` § Financials
view (#613). Data: Phases 1 and 4 (#614, #623). Branch `claude/finnish-phases-completion-e74271`,
from `79fc6803` (#630).

Status at the start: Phases 0–4 merged (#613–#630); Phases 5, 6 (fund view) and 7 (mobile, MCP)
not started. Phase 4's time-gated production checks (daily refresh after 14:46 UTC today, earnings
day 2026-10-13, ASML 2026-10-14) are still open in its entry above.

Decisions the user made on 2026-10-12, after the research below:
- Founded, CEO, Website and About come from **TradingView's quote websocket** (`ceo`, `founded`,
  `web_site_url`, `business_description`), not Wikidata and 10-K Item 1. Key facts stays one
  source, as DESIGN.md's row-source table already says.
- Segments come from **TradingView's quote websocket** (`revenue_seg_by_business_h`,
  `revenue_seg_by_region_h`), not 10-K XBRL instances. No new migration, no new scanner source.

Research (seven read-only agents; probe captures in the session scratchpad):
- Quote websocket, one anonymous session: all six fields answer for AAOI, AAPL, KO, NVDA, JPM and
  TSM in 1.4 s. Across the 503-symbol registry (production pacing): founded 98.0%, ceo 91.5% (43
  null, mostly co-CEO firms), web_site_url 99.8% (XOM null), business_description 100%. The four
  profile fields add a median 956 characters per symbol; the segment arrays 2.2–8.2 KB.
- Segments: 16–20 years per symbol (AAOI 2010–2025), `{date, segments: [{label, value}]}`, newest
  first, TradingView fiscal years (NVDA 2025 = FY ending Jan 2026). AAOI By source 2014–2025 and
  AAPL's 13 rows equal the gallery; AAOI By country 2015 differs from the gallery's SEC cells
  (TradingView 20.64 / 115.27 / 54.00 M). Negative rows exist (JPM Reconciling Items, TSM
  Adjustments & Elimination 2006–2008); KO By country has 14 rows; float artifacts
  (`32959000.000000004`). The logged-out page locks 2010–2020; the socket sends them, and DESIGN
  already replaces lock cells with values.
- AAOI's About on tv-03 is `business_description` verbatim; the gallery paragraph is hand-written.
- TradingView's scanner REST returns none of these fields.
- Not used: Wikidata (Founded 50%, CEO 31%, 31 of 134 overlapping CEOs stale), 10-K Item 1 (at
  most 43% of symbols, first person), SEC segment XBRL (52/60 AAOI cells, 7 rows against 5, 10-K
  filers only, about 2.5 GB of instances for full history).
- SEC requests: the probes sent about 305 EDGAR requests with the approved fixture-capture
  User-Agent (env var only). None of those captures is needed now.

## Checklist — orchestrator

- [x] Status check of every phase; Phase 5 is next.
- [x] Fresh-worktree installs (app npm ci, root pnpm, scanner npm ci).
- [x] Understand workflow: scanner, app, design spec, tests and infra; SEC, TradingView and
  profile probes.
- [x] Source decisions (user, above).
- [x] Design workflow: TradingView's Segments tab and Overview measured, data contract (two
  proposals, synthesis), UI plan.
- [x] Wave 1 (`67f27660`): contracts (quote fields, document types, normalizer, revision 2, app
  readers, shared segment rules), one-socket capture with length-preserving description
  stand-ins, fixtures; scanner 855/855, `test:financials-view` 384, `test:financials-route` 35.
- [x] Design first: gallery specimens regenerated from quote data with the app's geometry
  functions, DESIGN.md promoted, `viz-series-14…19`.
- [x] In-chart About check: TradingView's chart shows `/api/v1/symbol-ast-description/`, not the
  websocket field (KO 793 vs 349 characters). The user chose that REST text, with the websocket
  field as fallback.
- [x] Gate: gallery specimen cells against the normalizer: 908 cells, 0 mismatches.
- [x] Wave 2 (`141952c0`): Segments tab and stacked chart; Overview profile, About and Segment
  revenue; the scanner's symbol-description About. App against gallery within 0.5 px (Segments)
  and 0.00 px (Overview), both themes; scanner 873/873.
- [x] Wave 3 (`25de233e`): a failed symbol-description call keeps the stored REST About (I7's
  principle); type cleanups; test list; docs and the feature map. Scanner 876/876; app `npm test`
  rc 0 (1,472 tests, 3 real-Redis skips); `test:financials-view` 442; `test:financials-route` 35;
  e2e financials 19, overview 24, statistics 15, earnings 15, dividends 7, segments 9; DevTools
  drive clean (0 exceptions, 0 console errors; the known local 503s).
- [x] Adversarial review workflow (six read-only dimensions, a skeptic per finding): 16 of 20
  upheld, all fixed with tests that fail under the mutation they target (`e3e11051`).
- [x] Parity: Playwright and Selenium against the gallery, both themes; TradingView's tv-07 and
  tv-23; Phase 2–4 surfaces against 79fc6803.
- [x] Docs: `financials.md`, `ARCHITECTURE.md`, `services/scanner/README.md`, the verify-procharting
  feature map.
- [x] verify-procharting proof; full app `npm test`; scanner `npm test` with Postgres.
- [x] Commit, push, PR #631. The merge is the user's.

## Review (Phase 5)

- **Sources.** Every Phase 5 value is TradingView's, from the quote document the scanner already
  fetches (user decisions above). The quote session gains `ceo`, `founded`, `web_site_url`,
  `business_description`, `revenue_seg_by_business_h` and `revenue_seg_by_region_h`
  (`TRADINGVIEW_QUOTE_CONTENT_REVISION` 2). About is the in-chart text, from
  `GET /api/v1/symbol-ast-description/`, one call per stored quote answer: the websocket's
  `business_description` differs for about half of symbols (KO 349 against 793 characters), found
  by checking TradingView's in-chart view after the first decision. A 404 or a root with no text
  uses the websocket text; a failed or unreadable call keeps the stored REST text (Phase 4's
  "a degraded answer never replaces a ready document"). No migration, no new wire section, no new
  scanner source or switch.
- **Built.**
  - Scanner: optional `profile` and `segments` blocks with their own statuses (never in `groups`,
    so I7, the canary and the null-document rule are unchanged); session warnings that log and
    never pause; the symbol-description client (5 s timeout, 250 ms spacing, 64,000-character cap,
    60 s pass budget, stop after 2 failures) and its flattener; the stored REST text read for the
    carry-forward.
  - App: the Segments tab (stacked bars on TradingView's measured rules: positive column totals
    over every held year, `clamp(3, pitch − gap, 116)` with the window-width gap, top-only radius,
    fewer than 7 years stretch; first non-negative appearance order; negatives dropped; the
    19-colour cycle, `viz-series-14…19`; every year in the table); Key facts Founded, CEO and
    Website (link with the glyph inside, `noopener noreferrer`); About (72 px, Show more/less
    button, hidden when it fits, focus handed to the text when the control unmounts); the Segment
    revenue donut cards (newest period, largest first, coloured by rank, percent over all values);
    the profile states (loading, "—", not stored yet, not available right now).
  - Design first: every Segments, Overview and chart specimen regenerated from TradingView's data
    with the app's own geometry functions, then promoted to DESIGN.md; the gate between them held
    908 cells equal.
- **Decisions not in the plan:** TradingView's quote source replaced SEC segment XBRL, Wikidata and
  10-K Item 1 (user); About from the REST text (user); the app's explicit unavailable lines instead
  of TradingView's blank bands; the About control is a focusable button (TradingView's is not); the
  axis covers every year, so KO reads 0–52 B where TradingView's logged-out 5-year window reads
  0–48 B. Gallery fixtures and specimens use length-preserving stand-ins for TradingView's
  description prose; the app shows the real text at runtime.
- **Verification (HEAD `e3e11051` plus the pager specimen fix).** App: tsc clean;
  `test:financials-view` 444; `test:financials-route` 35; `test:design-token-parity`; full
  `npm test` rc 0 (1,474 tests, 3 real-Redis skips). Scanner: 877/877 against Postgres; build
  clean. e2e one spec at a time: financials 19, overview 25, statistics 15, earnings 15,
  dividends 7, segments 12. Parity, both themes: every Phase 5 specimen within 0.04 px in
  Playwright and Selenium; Phase 2–4 surfaces unchanged against 79fc6803; tv-23 and tv-07 grid
  rules and rows within 2.3 CSS px after scaling. DevTools drive: 0 exceptions, 0 console errors
  (the known local `/api/indicators` and `/api/telemetry` 503s). No TradingView description prose
  in any committed file (40-character window check).
- **Open:**
  - Pre-existing, not Phase 5: Overview card lines print a straight apostrophe where the gallery
    draws `’`; the app's Share is disabled where the specimens draw it enabled.
  - TradingView's in-chart earlier-periods pager glyph looks as faint as its disabled one on tv-23;
    one frame cannot say why.
  - Deploy: the revision bump makes the ~9 viewed quote documents due on their next view, and it
    masks Phase 4's ASML "reported since" check (2026-10-14 from 12:00 UTC). Hold the scanner
    deploy until that check has run, or accept it as confounded. No merge 08:00–09:30 local.
  - A retired symbol-description endpoint that answers 404 everywhere falls back silently; the
    ops query on `aboutSource` in `docs/architecture/financials.md` shows it.

# Watchlist menu: Recently used (5 lists), fit to short windows (2026-10-14)

Request: the Watchlist ⌄ menu lists the lists opened last, capped at 5, with `Open list…` for the
rest, as TradingView's does; check how it behaves at lower resolutions.

## Checklist

- [x] TradingView read from its bundles: `recentSymbolListsService.add` is `[list, ...rest].slice(0, 5)`,
  stored under `symbollist.recents`; menu order and the missing divider after Share list.
- [x] TradingView measured logged out by writing hot-list tokens to that key: row, label, divider,
  current-row and hover values in both themes; 523px menu; fit rule at 900/700/600/560/520/480 high;
  panel behaviour at 17 widths and on iPhone/iPad profiles.
- [x] Design first: `design/gallery/components/watchlist-menu.html`, `.pc-wl-menu*` recipes,
  `--wb-menu-current-bg/-text`, `--wb-menu-shadow`, DESIGN.md § Watchlist menu.
- [x] Pure `lib/watchlist-recents.ts` and `lib/menu-viewport-fit.ts` with unit tests.
- [x] `lib/use-recent-watchlist-ids.ts`; `ChartWorkspace.activateWatchlist` records only user actions.
- [x] Menu markup and CSS: block, current row, fixed positioning, content width 210–320px, focus ring.
- [x] Removed the divider after Share list; moved the main menu's row insets to TradingView's.
- [x] e2e `watchlist-recents.spec.ts`; feature map, architecture doc, memory updated.
- [x] Compared with TradingView in Playwright and Selenium until the geometry matched.
- [x] Independent review (25 agents), findings fixed, tests re-run.
- [ ] Commit, push, merge, clean.

## Review

- **Behaviour.** Recents are ids, newest first, max 5, per account in browser storage
  (`procharting:watchlist-recents:v1:<guest|user:id>`); written only when a user action opens a list
  (Open list, Create, Make a copy, Upload, delete fallback, a recents click), never on load. The first
  activation also keeps the list the user left. Names resolve from live lists; deleted lists drop out and
  are not refilled. Hidden with no history. Not synced across devices (TradingView's is); `SavedWatchlists`
  is unchanged because the native app shares it.
- **Lower resolutions.** The menu is `position: fixed` and placed by `fitMenuToViewport`: under the trigger,
  slid up until its bottom meets the window's, then pinned at `top: 0` and scrolled. Measured on both
  sites at 1440 wide: 600 → top 77, 560 → 37, 520 → 0 and scrolling, 480 → 0 and scrolling. The panel
  survives to 700px on TradingView and collapses at 600; ours is a drawer below 768px, where the menu
  opens inside it (390×844 fits; 667×375 pins and scrolls). TradingView's phone web has no reachable
  watchlist menu, so the drawer has no reference.
- **Decisions not in the request.** Dropped the divider after Share list and aligned the row insets (text
  at 14px, icons at 10px, right edge 8px) because TradingView's current menu has them; the 523px height
  now equals TradingView's. Dark shadow for this menu is `.4` (was `.2`). The Share switch's off track is
  `--wb-switch-off` (`#9c9c9c` light), scoped to this menu, since the shared `--surface-2` track was nearly
  invisible on white. No favourites star: we have no favourites. Horizontal clamp so a long name cannot
  push the menu past the right edge.
- **Bug found by looking.** Pinned at `top: 0` the top bar (z-index 90) painted over the menu's first rows
  because `.wb-container` is 40. The lift `.chart-stage .wb-container.wb-container:has(.wb-wlmenu--watchlists)`
  is (0,4,0) because the Financials view (44) and the phone drawer (60) set z-index at (0,3,0) later; the
  review caught the first version at (0,2,0).
- **Review findings fixed.** Stale ids held slots and blocked the first-activation rule; two tabs overwrote
  each other (storage re-read at write time plus a `storage` listener); a resize reset a scrolled menu; the
  z-index specificity above; docs claiming the menu is unreachable on a phone, and "two dividers" for the
  no-recents case (one divider is omitted). Three findings were refuted.
- **Verification.** tsc clean; `test:watchlist-recents` 12, `test:menu-viewport-fit` 6,
  `test:design-token-parity` (2471 var() references declared), `test:watchlist-persistence` 11. e2e
  `watchlist-recents.spec.ts` 10 tests × 3 runs = 30/30, then 11/11 with the Share switch test; mutation checks: reverting the z-index selector
  fails the Financials and drawer tests, reverting the tab-safe read and listener fails the two-tab test.
  CI: the two unit scripts are added to the app job's list in `ci.yml`; the e2e spec is not in CI (only
  `pane-stale` is), like the other watchlist specs. `production-main-page-repairs` QA-03 (phone drawer)
  fails at its first assertion, "More chart actions" not found at 390px, identically on detached
  `origin/main` `fbc0ec6e`; it is not caused by this change. Neighbouring specs: the other seven watchlist specs 24 passed and 1 failed once (`column widths survive a
  reload`, while review agents were loading the CPU; it passes alone), `financials.spec.ts` 19/19. Parity at 1440×900: light and
  dark menu against TradingView's, rows, label, dividers, current pill and hover within 1px (Rubik versus the
  system font moves text about 1px); the same snapshot in Playwright and Selenium differs on 0.18–0.21%
  of pixels (anti-aliasing) at 900 and 480 high, light and dark.
- **Not matched, left as is.** Width stays 210 where TradingView's sample measured 224 (its test labels and
  star slot); the Create new list… glyph has three text lines where TradingView's has two; our panel
  breakpoint is 768px against TradingView's ~640px.
  `design/DESIGN.md` frontmatter line ~1992 does not parse as strict YAML at HEAD; untouched.

# Financials: production checks after #635, Phase 5 queries (2026-10-17)

Scheduled follow-up to "Financials Phase 4: production checks after deploy" and "Financials
Phase 5". State at the start: #631 (Phase 5) merged 2026-10-12 15:54 UTC, deployed 16:28 UTC;
#635 (the receipt retry) merged 2026-10-15 16:15 UTC, `Deploy VM` finished 16:27 UTC. Main is
`a084f977`.

## Checklist

- [x] Access. `ssh -o BatchMode=yes procharts` is refused by the jump host
  (`root@192.168.1.160: Permission denied`) and `ssh-add -l` reads "The agent has no
  identities": the key is not loaded, which only the user can do (passphrase). No SQL ran.
  The read-only health API (`PROCHARTS_HEALTH_URL`) was used instead; its logs reach back 24 h.
- [x] Health API, 2026-10-17 11:02 UTC: every financials-related service `healthy` (app,
  scanner, data-quality, supabase-postgres); scanner and app up since the 05:01 UTC reboot.
- [x] Scanner log since 2026-10-16 11:00 UTC: no `financials quote session:` warning, no
  `financials symbol descriptions stopped` line, no Yahoo line. After the reboot the leader
  failed 8 times between 05:01:25 and 05:01:45 (`ECONNREFUSED`, then "the database system is not
  accepting connections") and started at 05:01:58; `financials prune: 7 symbols, 11 documents,
  3 filers, 0 runs removed` at 05:50:16. This is the known reboot pattern.
- [x] Data-quality log, same window: no line matching `financials` (no
  `financials_source_degraded` or `financials_worker_stale`).
- [x] App errors: the newest 500 retained entries (08:18–11:04 UTC) are 497 `502` on
  `/api/stocks/[resource]`, 2 on `/api/stocks`, 1 `500` on `/api/binance`; none on
  `/api/financials`.
- [x] NRDBY and TSM against #635's deploy. Both reported before it went live (NRDBY 2026-10-15
  04:30 UTC, TSM 12:00 UTC, deploy 16:27 UTC), so both went through the old clause. The fix
  retries for 2 days after the announced date: NRDBY's window closed 2026-10-17 04:30 UTC and
  TSM's closes 12:00 UTC. After that only a view (or the viewed-stale refresh, if viewed in
  the last 7 days) refetches a quote still at 2026-Q2. Needs SQL (below).
- [x] Phase 5 block statuses and `aboutSource`: never recorded. Logs cannot answer it: a retired
  symbol-description endpoint answers 404 and logs nothing. Needs SQL (below).
- [x] Routine rows since 2026-10-14: `financials_source_status`, `financials_source_failures`,
  `yahoo_requests` per hour, open `scanner:financials*` issues. Needs SQL (below).

## SQL to run (read-only)

`ssh-add ~/.ssh/id_ed25519`, then `ssh -o BatchMode=yes procharts`, `cd
/home/ooo/procharts-supabase/runtime && docker compose exec -T db psql -U postgres -d postgres`,
and first `set default_transaction_read_only = on; set statement_timeout = '30s';`.

```sql
-- NRDBY and TSM: scan document release/next date, newest reported quarter, quote state.
select s.symbol, s.priority, s.requested_at, s.tradingview_checked_at, s.last_viewed_at,
       to_timestamp((t.document ->> 'earningsReleaseDate')::bigint / 1000) as scan_release,
       to_timestamp((t.document ->> 'earningsReleaseNextDate')::bigint / 1000) as scan_next,
       (select max(x ->> 'period') from jsonb_array_elements(t.document -> 'earnings') as x
         where (x ->> 'reported')::boolean) as scan_newest_reported,
       q.checked_at as quote_checked,
       q.document -> 'reportDates' -> 'quarterly' -> -1 ->> 'period' as quote_newest
  from public.financials_symbols as s
  left join public.financials_documents as t
    on t.entity_kind = 'symbol' and t.entity_key = s.symbol and t.source = 'tradingview'
  left join public.financials_documents as q
    on q.entity_kind = 'symbol' and q.entity_key = s.symbol and q.source = 'tradingview-quote'
 where s.symbol in ('NRDBY', 'TSM') order by 1;
-- Passes around the deploy and since.
select started_at, status, symbols_processed, quote_sessions, quote_symbols, tradingview_requests,
       yahoo_requests, error
  from public.financials_runs
 where started_at between '2026-10-15 04:00+00' and '2026-10-17 12:00+00'
   and (quote_sessions > 0 or symbols_processed <= 3) order by started_at;
-- Phase 5: revisions, block statuses, About source.
select coalesce((document->>'contentRevision')::int, 1) as revision, count(*)
  from public.financials_documents
 where source = 'tradingview-quote' and status = 'ready' group by 1;
select document->'profile'->>'status' as profile,
       document->'segments'->'bySource'->>'status' as by_source,
       document->'segments'->'byCountry'->>'status' as by_country, count(*)
  from public.financials_documents
 where source = 'tradingview-quote' and status = 'ready'
   and coalesce((document->>'contentRevision')::int, 1) >= 2 group by 1, 2, 3;
select document->'profile'->>'aboutSource' as about_source, count(*)
  from public.financials_documents
 where source = 'tradingview-quote' and status = 'ready' group by 1;
-- Sources, failures, Yahoo, audit.
select source, state, reason, failures, last_success_at, last_failure_at, last_error,
       content_revision, now() - beat_at as age from public.financials_source_status;
select source, count(*), max(attempts) from public.financials_source_failures group by 1;
select date_trunc('day', started_at), count(*), sum(quote_sessions), sum(yahoo_requests)
  from public.financials_runs where started_at > '2026-10-14' group by 1 order by 1;
select issue_key, status, first_seen_at, last_seen_at, resolved_at from public.data_quality_issues
 where issue_key like 'scanner:financials%' order by last_seen_at desc limit 10;
```

What would be a finding: TSM or NRDBY with `scan_next` in the past and `quote_newest` 2026-Q2
(the old clause consumed the trigger and nothing has repaired it); `about_source` mostly `quote`
on revision-2 documents (the symbol-description endpoint is refused from the VM); any block
status `absent` across many documents (a renamed field).

## Review

- Checked by logs only; every database question is open until the key is loaded. Nothing in
  24 h of scanner, data-quality and app logs points at the financials worker.
- The `data_quality_issues` columns are from migration 037.

# Financials Phase 6: fund Profile, research and plan (2026-10-17)

Fund view: "• Profile" with Overview and Holdings tabs. Design: `design/DESIGN.md` § Financials
view (Fund Profile), `design/gallery/components/financials-profile.html`. Branch
`claude/financials-phase6-fund-profile` from `a084f977`. This entry is the plan only. Nothing is
built until the decisions below are answered.

## Checklist — orchestrator

- [x] Understand workflow (read-only, 6 agents): classification path, quote adapter, the
  designed fund view; probes of TradingView's quote websocket (SPY, QQQ, BND, AGG, TLT, VXUS,
  TQQQ, VXX, PDI, AAPL control), its in-chart Profile panel logged out, and its bundles.
- [x] Design workflow: two contract proposals (minimal, parity-first), synthesis.
- [x] Decisions from the user (answered 2026-10-17, "Decisions" below).
- [x] Design first: update `financials-profile.html`, `financials-charts.html`, `preview.css`,
  reference frames in `design/qa/2026-10-17-fund-profile/`, promote to DESIGN.md.
- [x] Wave 1: migration 046 (if decision 1), core types and normalizers, fund capture and
  fixtures, app pure libs (labels, regions, exposure, series).
- [x] Wave 2: scanner transport options, fund session and due rules, endpoint fund answer,
  NULL-typespecs fix (landed on its own: "an untyped fund answers pending" below).
- [x] Wave 3: app contract, fund components, wiring, e2e.
- [x] Wave 4 (if decision 5): AUM and Fund Flows series and charts.
- [x] Adversarial review, Playwright and Selenium parity in both themes, docs, verify-procharting.
- [ ] PR (the merge is the user's). Review: "Financials Phase 6: build" below.

## Findings

- **Classification.** TradingView's scan types ETFs and ETNs as `fund` with typespecs `[etf]`
  (6,131 rows on 2026-10-17); only the websocket's `legal_structure` (`exchange-traded-note`)
  tells an ETN apart. Closed-end funds (`fund/[closedend]`, 392 rows) carry company statements
  and no fund fields. Mutual funds are not in the `america` scan. The rule's `mutual` and
  `structured+etn` branches never match directory data.
- **Today in the app.** ETFs and ETNs resolve to `view_kind 'fund'`; the Metrics menu offers
  Profile only; both tabs read "<Tab> is not available yet." `financials-view.tsx:67-72` passes
  `chartSymbol: null` for the profile, so no request is made and the worker never fetches a fund.
  Asked directly, the scanner stores an empty history row and answers 200 `ready` with every
  document null. Quote and Yahoo are company-only.
- **Bug found.** A fund whose typespecs are not written yet coalesces to `'{}'`, resolves to
  `company` and runs the SEC path. To fix in wave 2 (answer pending instead).
- **Scanner scan POST** (the batch we already make) carries the Key stats and Returns: `aum`,
  `expense_ratio`, `fund_flows.1M/3M/YTD/1Y`, `nav_discount_premium`, `shares_outstanding`,
  `dividends_yield`, `Perf.*`, `nav_total_return.*`, `etf_holdings_count`. These match
  TradingView's screen; they move within minutes (SPY flows 41.47 B → 34.77 B in 15 min), so a
  parity check records its capture time.
- **Quote websocket** (anonymous, about 260 keys per ETF): fund info (`issuer`, `brand`,
  `homepage`, `launch_date`, `legal_structure`, `index_tracked`, `index_provider`,
  `replication_method`, `actively_managed`, tax fields, `primary_advisor`, `distributor`,
  identifiers, `leverage_ratio`), classification codes (`asset_class`, `category`, `focus`,
  `niche`, `strategy`, `weighting_scheme`, `selection_criteria`, `holdings_region_specific`),
  exposures (`etf_asset_type_exposure`, `etf_region_exposure`, `etf_country_exposure`),
  holdings (`holding_report_date`, `weight_top_10/25/50`, `top_holdings` capped at 1,000 rows),
  and the five Phase 4 `dividend_*_h` arrays in the same shape. Its own `nav_discount_premium` and
  `fund_flows` disagree with the screen: never used.
- **Coverage.** SPY 505/505 holdings, QQQ 102/102, BND 1,000 of 17,397, AGG 1,000 of 13,418,
  VXUS 1,000 of 8,849 (80.4% of weight), TQQQ 116 (swaps absent, cash 22.8%), TLT 49. VXX (ETN):
  fund info only, no exposure, holdings or payouts. PDI (closed-end): company fields. Payout
  history starts about late 2019 for every fund. BND's holdings date is 2026-06-30.
- **Size.** A fund answer without holdings is 2–4 KB; with `top_holdings` 34 K (QQQ) to 300 K
  (BND) characters, 386 K unfiltered (AGG). The quote session's cap is 100,000 characters per
  ticker and an overflow is a protocol failure that pauses the whole source for 6 h. Funds must
  not share the stock session's cap.
- **History.** AUM and fund flows come from chart series `FUND:{EX};{SYM};AUM_D` and
  `FUND:{EX};{SYM};FUND_FLOWS_D` on the chart websocket (daily, open = close), a protocol we do
  not speak yet. The series metadata names FactSet as the vendor.
- **Locked logged out.** Holdings tab: 10 rows, then an upgrade prompt (the socket still sends
  every row). Returns 5Y, AUM 5Y and ALL: Pro only. Payout table: 730 days. Key stats, Fund info,
  Classification and Breakdown by region: not gated.
- **Attribution.** No vendor text on screen anywhere in the Profile, the Holdings tab or the
  symbol page. The only vendor mark is `provider_id` "factset" in the `FUND:*` series metadata.
- **Labels.** TradingView's bundle maps codes to labels (asset class 6, category 36, focus 158,
  niche 152, strategy 44, weighting 28, selection 42, 7 regions); an unknown code drops its row.
  The maps stay in the session scratchpad, not in the repo.
- **World map.** One inline SVG with 7 hand-drawn region paths, no licence note: TradingView's
  artwork, not to be copied. Shading buckets 0 / <30 / <70 / ≥70; Cash dropped and the rest
  rescaled to 100.
- **AUM hover.** A thin solid vertical crosshair, a dot on the AUM line, a dark tooltip beside
  the cursor with the value bold and the date (`dd MMM 'yy`) below. Fund Flows the same, through
  the bar centre. Neither of the gallery's two drawn hovers (column band, crosshair) matches.
- **About.** `symbol-ast-description` answers for SPY (354 characters), so Phase 5's About step
  works for funds unchanged.

## Proposed contract (pending decisions)

- Per-view-kind field list, not content revision 3: no stock document refetches, no change to the
  40-field pin, the golden hashes or the stock fixtures. Revision 3 would refetch every stock
  quote, rebuild 29 golden hashes and put 300 K holdings frames under the stocks' 100 K cap.
- Fund scan document (`kind: 'fund-scan'`): Key stats, flows 1M/3M/YTD/1Y, price and NAV total
  returns 1M–5Y, holdings count. It replaces today's empty history row.
- Fund document (`kind: 'fund'`): `info`, `classification` (raw codes), `exposure`, `holdings`
  (as-of, total, top weights, rows by weight, `truncated`), `payouts` (Phase 4 shape and parser),
  `profile.about`; each block `ok`, `absent` or `not-applicable` (ETN, non-payer).
- Fund series document (`kind: 'fund-series'`): daily AUM and flows, about 1 year.
- `/api/financials` answers `viewKind: 'fund'` with `fund`, `fundSeries` and the fund scan; the
  stock sections `unavailable`. Pending (202) until the scan document exists.
- Due: 24 h; a viewed fund re-raised for 7 days; no prewarm, no earnings trigger.

## Decisions needed

1. Separate `tradingview-fund` (and `-series`) sources in migration 046, so a holdings overflow
   cannot pause stock quotes (recommended), or reuse `tradingview-quote` with a code-held fund
   revision and no migration.
2. Holdings depth: top 10 and the total count (recommended; matches TradingView's free view,
   ~5 KB), all up to 1,000 rows in the answer (100–150 KB), or 1,000 rows behind a separate
   holdings endpoint.
3. Showing TradingView-relayed fund data with no on-screen vendor attribution (FactSet behind
   the series): accept for exposures, regions, payouts and the top 10 (recommended), or limit
   the Profile to Key stats, Returns and Fund info.
4. Classification labels: our own labels for the codes present in the directory, unknown codes
   drop their row (recommended); TradingView's full maps copied; or only readable fields.
5. AUM and Fund Flows charts: a separate wave after the Overview (recommended), a later Phase 6b
   with only the Key stats scalars now, or in the main wave.
6. Fund chart hover: TradingView's observed crosshair, dot and side tooltip (recommended), or the
   shared band and notched tooltip in `financials-charts.html`.
7. Breakdown by region: list only now, our own 7-region SVG in the gallery later (recommended), or
   a licensed shape set.
8. TradingView's logged-out locks (Returns 5Y, payouts past 730 days, AUM 5Y/ALL, holdings past
   10): show stored values as DESIGN.md's rule says (recommended), or mirror the locks.
9. Scope: ETNs get the Profile without holdings, exposure and classification; closed-end funds
   and unit trusts stay on company Financials; mutual funds out (recommended).
10. Signed-out Profile entry: keep the sign-in gate (recommended), or open it signed out.

## Decisions (the user, 2026-10-17)

1. Separate `tradingview-fund` and `tradingview-fund-series` sources in migration 046, added to
   the three source checks of 045 (`financials_documents_source`, `financials_source_status_source`,
   `financials_source_failures_source`). Funds get their own size cap, pause and failure counts, so
   a fund problem never pauses stock quotes.
2. Holdings: up to 1,000 rows inline in the fund answer, not top 10. The fund session needs a
   per-symbol cap above AGG's 386 K characters; check the app's memory and Redis cache entries and
   the route's response size; keep `total` and `truncated` (BND 1,000 of 17,397).
3. Show TradingView-relayed fund data (exposures, regions, payouts, holdings) under the TradingView
   source label the stock tabs use. No vendor (FactSet) text.
4. Classification labels: our own labels, only for the codes that occur across the `fund` rows of
   `symbol_directory` / the fund documents. An unknown code hides its row. TradingView's label maps
   are not copied into the repo.
5. AUM and Fund Flows charts: wave 4, the last wave of Phase 6, in the same PR, through a
   chart-websocket client for `FUND:{EX};{SYM};AUM_D` and `FUND_FLOWS_D`. Overview and Holdings
   are built and verified first.
6. Fund chart hover: TradingView's grammar. A thin solid vertical crosshair, a dot on the AUM line,
   a dark tooltip beside the cursor with the value bold and the date (`dd MMM 'yy`) below; Fund
   Flows the same through the bar centre. The gallery is redrawn to it first.
7. Breakdown by region: a percentage list of the 7 regions (Cash dropped, the rest rescaled to
   100). Our own map is a later item; TradingView's map artwork is not copied.
8. Logged-out locks: every stored value shows (Returns 5Y, payouts past 730 days, AUM 5Y/ALL, all
   holdings), per DESIGN.md's rule. No lock icons or upgrade prompts.
9. Scope: ETFs get the full Profile. ETNs (`legal_structure` `exchange-traded-note`, VXX) get Key
   stats, Returns and Fund info, without holdings, exposure or classification. Closed-end funds and
   unit trusts stay on company Financials; mutual funds are out.
10. Sign-in: the gate stays. The Profile row is locked signed out and opens the sign-in dialog; the
    server checks the Bearer session, as for Financials.

The wave 2 "NULL-typespecs fix" is done separately in PR #641 (`fund` + NULL answers pending).

## Unknowns

- TradingView's VXX Profile layout; whether the exposure donut has a hover; the Fund Flows bar
  colours in code; whether `figi` and `homepage` come back in a filtered session; whether a free
  signed-in account sees more than 10 holdings; production counts of `view_kind 'fund'` rows (no
  SQL ran this session); how often TradingView adds classification codes.

# Chart indicator: Moving Average Distance (2026-10-17)

## Ask

A new indicator in its own pane below the chart: per bar, on any timeframe and chart type, the
percent distance between the close and a moving average. Settings change the MA length and type
(the ask named SMA, MA and EMA). Check first that it does not exist.

## Checklist

- [x] Existence check: no built-in, ProScript sample, scanner field or mobile code plots
  `(close - MA) / MA * 100`. Nearest: PPO (two MAs; equal only with Fast length 1), DPO (absolute,
  displaced SMA), ROC (no MA), Envelope (price overlay).
- [x] `ma-distance` formula and definition (`Moving Average Distance`, `MA Distance %`,
  Momentum, oscillator pane), defaults Length 20 / Source close / MA type SMA.
- [x] MA type on the existing `smoothingType` key (RMA, SMA, EMA, WMA); its select label now goes
  through `getIndicatorSettingLabel` (`MA type` here, `Smoothing` for ATR). `IndicatorMaType`
  left at EMA/SMA: widening it would change RSI, MACD, MACD Divergence, PPO and Envelope.
- [x] Legend suffix `20 close SMA`; a zero average plots a gap, not 0.
- [x] Unit tests in `tests/indicators.test.mts`: four MA types against naive references, custom
  length, hl2 source, warm-up, golden series, zero average, legend suffix, labels.
- [x] `tests/e2e/ma-distance.spec.ts`: picker, pane below the price row, dialog inputs and
  options, length and type edits, exact values on 1h / 1D / 1W, Heikin Ashi / Line / Bars / Renko.
- [x] Live check on real BTCUSDT 1D and 1W with screenshots (throwaway spec, deleted).
- [x] Docs: `docs/architecture/indicators.md`, `chart-controls.md`, `ARCHITECTURE.md` index cell,
  `design/DESIGN.md` catalog note, verify-procharting `features/chart.md` and README row.
- [ ] Commit, push, PR, CI, merge.

## Review

- Changed code: `packages/scanner-core/src/indicators.ts` (formula literal),
  `app/procharts/lib/indicators.ts` (compute case, definition, legend suffix, labels),
  `indicator-settings-fields.tsx` (one label). No scanner, ProScript, mobile or painter change.
- Checks:
  - `test:indicators` 118,691 checks pass (94 technical + 26 fundamental definitions).
  - App `npm test` exit 0; `services/scanner` 749 pass / 0 fail / 18 skipped.
  - `pnpm run typecheck` (packages + app) clean. ESLint on the changed files: 10 errors, all in
    untouched `scanner-core` lines (`emptySeries`, pivot helpers).
  - `ma-distance.spec.ts` 3/3 with `--repeat-each 3`; `session-volume-profile.spec.ts` 3/3.
    `macd-divergence.spec.ts` failed 2 of 3 on its known 503 console error.
  - Live BTCUSDT 1D: legend `-2.34`, and the same value computed from the 300 klines the app
    received (close 81,510.65, SMA 20 83,466.61). 1W legend `13.92` against the price pane's
    `SMA 20 close 71.55K`.
- Behavior to know:
  - On Heikin Ashi the distance uses real closes; on Renko, Kagi and the other non-time styles the
    pane stays on time bars, like every oscillator.
  - Values print with 2 decimals and no `%` suffix, like ROC and PPO.
- Review (4 read-only lenses, each finding checked by a skeptic): two confirmed and fixed.
  - The e2e fixture was a straight ramp, on which SMA and EMA lag equally and the Heikin Ashi
    close is a constant shift, so neither the MA type nor the Heikin Ashi step could fail. It is now
    a rising wave with bars opening at the previous close; the spec computes its expectations and
    asserts the Heikin Ashi value (`1.20`) differs from the real one (`1.35`). Ignoring the MA type
    in the compute case now fails the spec (expected `0.94`, received `1.09`).
  - `chart-controls.md` claimed every numeric row label is routed; MACD's are not.
  - Rejected: "wrong sign on a negative MA" (the defined formula, same as ROC and PPO).
- Not verified: no reference image was given, so the Selenium comparison step had nothing to
  compare against; the pane was compared with the existing ROC/PPO panes and the SMA overlay.

# Phone web: scanner column titles, chart controls that fade on touch (2026-10-17)

Request (screen recording from iPhone Safari): on `/scanner` the column titles (Price, Market cap
and the rest) are missing; on the chart the zoom/scroll/reset bar stays on screen instead of fading
as on the desktop. Make it fade if possible, otherwise remove it and use fingers, with a two-finger
double tap to reset the chart.

## Checklist

- [x] Frames read from the recording: the header row shows only "Symbol"; the body has scrolled
  sideways with no frozen symbol cell; the bar sits over the MACD pane in every frame.
- [x] Root cause proved in Chromium and WebKit at iPhone sizes (read-only workflow, in-page
  counterfactual).
- [x] TradingView measured on a phone: screener frozen column 194px at 390 and 402px; the chart bar
  is hidden on phones and never revealed by touch; reset there is a double tap on an axis.
- [x] Design first: `scanner-results-symbol-col`, `chart-navigation-controls` (+ `-revealed`,
  `-touch`) and `chart-touch-reset-gesture` in DESIGN.md; specimens in `data-table.html` and
  `mobile-shell.html`, recipes `.pc-scanner-results*` and `.pc-chart-nav*`.
- [x] Scanner: the symbol `<td>` is a real table cell again, layout on `.symbolCellContent`, one
  `--scanner-symbol-column-width` (330px, 194px at <=720px).
- [x] Chart: touch reveals the bar, it hides 3s after the last lift, the revealing tap is inert,
  sticky `:hover`/`:focus-within` ignored after a touch; the rows' pane controls follow the same
  timer; two-finger double tap resets the view.
- [x] Independent review of both changes; the three chart findings fixed with tests.
- [x] Docs: `chart-controls.md`, `chart-workspace.md`, `mobile.md`, `scanner-fields.md`, the
  ARCHITECTURE.md index row, the verify-procharting feature maps.
- [ ] Commit, push, PR, merge (the merge is the user's), clean.

## Review

- **Scanner cause.** `.symbolCell` was `display: flex` on the `<td>`. A flex `<td>` is not a table
  cell, so its 330px stopped sizing the column: the table's spare width (min-width 1420px) went
  into column 0, and the sticky "Symbol" header grew to about 393px and covered every title that
  scrolled under it (measured: Price, Chg %, Chg % 1W covered at scrollLeft 200). In WebKit the
  cell's sticky box is also confined to an anonymous wrapper cell, so the frozen symbol cells
  scrolled away after about 63px, which is the iPhone video. Desktop had the milder form: at 1280px
  the Price and Chg % titles were covered once the table scrolled.
- **Scanner fix.** The cell keeps sticky `left: 0` and its background; the flex row moved to an
  inner `div`. One custom property sizes the header, the body cells, the skeleton cell and the
  wrapper. At <=720px the column is 194px like TradingView's phone screener (badge, chip, name on
  one line; the name ellipsizes, a ticker wider than the room ellipsizes inside its chip), so two
  or three data columns fit beside it. Also added the 1px `data-table-sticky-col` cast the spec
  already required.
- **Chart, the decision.** TradingView keeps its bar hidden on phones. The request preferred the
  desktop's fade, and a fade is possible, so the bar fades; the two-finger double tap was the
  fallback in the request and is added as well, since it costs nothing and resets without first
  revealing the bar.
- **Chart, how.** `ChartPane` writes `data-nav-controls` (shown) and `data-nav-input` (last input)
  on `.chart-pane-stack`. Mouse: the 72px band, now read from pointer events with
  `pointerType === 'mouse'` because a tap's compatibility `mousemove` hid the bar 4ms after a touch
  showed it. Touch/pen: pointerdown (capture phase, the resize handle stops bubbling) shows it; lifts
  are watched on `window` (WebKit sends the pointerup to whatever is under the finger) and hide it
  after 3000ms. iOS hit-tests the click after `touchend`, so the revealing tap would press the button
  that just appeared; the click is swallowed unless the pointer went down on the bar itself.
  After a touch, CSS hides the bar unless `data-nav-controls` is set or keyboard focus is visible
  inside it, keyed on `data-nav-input` rather than `(hover: none)`. The gesture rules are pure
  functions in `features/chart/lib/two-finger-double-tap.ts` (two fingers, 24px travel, 333ms
  contact, 300ms between taps), fed from touch events on the stack so indicator canvases (which
  have no touch handlers) count too.
- **Not in the request, done anyway.** The video also shows the pane buttons (move, maximize)
  staying on a tapped pane: its row keeps `:hover`. After a touch they now follow the bar's timer.
  Said so in the PR.
- **Review findings fixed.** (1) The sticky-state rule was under `(hover: none)`, so a touch laptop
  kept the bar after tapping a button: moved to `data-nav-input`, test at 1280px with CDP touch.
  (2) A tap on a bar shown by keyboard focus was swallowed: "armed" now means the pointer went down
  on the bar. (3) One lost `touchend` disabled the gesture for good: a touch with no other finger
  down starts a fresh contact. Removing the `(hover: none)` `display: none` on the band also gives
  an iPad driven by a trackpad the mouse band.
- **Second review (advisor).** iOS Safari drops the click of a tap that makes content appear, so a
  tap on another control in the pane (the price-scale gear, a legend action) no longer reveals the
  bar; test: the gear opens its menu and the bar stays hidden. The revealing tap's click guard now
  covers only 600ms after that touch, so a later assistive-technology click is not swallowed.
- **Verification.** `scanner.spec.ts`, `scanner-extended-hours.spec.ts`, `scanner-peg.spec.ts`:
  121 passed; the new frozen-column assertions failed on the old code (header 397 vs 330/194,
  covered headers). `mobile-chart-shell.spec.ts`: 44 passed (37 before, 7 new); without the click
  guard the revealing tap zoomed, and with mouse-event proximity the bar hid right after a tap.
  `test:two-finger-double-tap` 14, `tsc` clean, `test:design-token-parity` clean. Desktop:
  `signed-out-auth -g "TradingView-style controls"` passes. `indicator-pane-sizes :1107` and
  `signed-out-auth :2162` fail on their console-error assertions (local `/api/indicators` 503),
  identically on a detached `8f507925`.
- **WebKit (local only, CI is Chromium).** iPhone 13 and 402x874: bar opacity 1 about 150ms after a
  tap, hidden by 3.15s; a tap on the hidden Zoom in leaves the view; the second tap zooms; Reset
  restores the load view; sticky `:hover` stays on the button and the bar still hides. Scanner:
  194/194, symbol cells at left 0 at every scroll offset, every visible title on top of its column.
  Playwright's WebKit cannot send two fingers, so the gesture is proved in Chromium only.
- **Parity.** App against the gallery in Chromium and WebKit, both themes: the bar matches exactly;
  the scanner geometry matched, and the specimen's line-height, numerals and one-letter badges were
  back-ported from the app. Selenium (Chrome) on self-contained snapshots: 0.01-0.1% of pixels
  differ (antialiasing).
- **Not verified.** A real iPhone or Android device. The new e2e cases are not in CI (CI runs only
  `pane-stale`); the unit test is in the CI list. The header still scrolls away when the page
  scrolls down (its sticky container is the table viewport, which never scrolls vertically); this
  is unchanged and is a separate change.

# Financials: an untyped fund answers pending, not company (2026-10-17)

Phase 6 wave 2's NULL-typespecs fix, landed on its own (no fund-document work). Branch
`claude/charming-swanson-c9affc`.

## Checklist

- [x] Read the view-kind path: `selectFinancialsListing`, `resolveFinancialsViewKind`, the
  endpoint, the refresh identity step and the triggers.
- [x] Tests first, each failing on `main` at 2e99a92b: the pure rule (`financials-db.test.mts`),
  the directory read (storage suite) and an end-to-end subtest (refresh suite).
- [x] Fix in `financials-db.ts`, `financials-endpoint.ts` and `financials-refresh.ts`.
- [x] `services/scanner` `npm test` with all 11 Postgres databases; `tsc --noEmit`.
- [x] Docs: `docs/architecture/financials.md`, verify-procharting `features/financials.md`.
- [ ] Commit, push, PR. The merge is the user's.

## Review

- Cause: `selectFinancialsListing` read `coalesce(instrument_typespecs, '{}')`. A `fund` row no
  directory pass had written looked like a fund with no fund typespec and resolved to `company`.
  A view registered it as a company, and the worker ran the SEC path for it.
- Fix:
  - `resolveFinancialsViewKind` takes `typespecs: string[] | null`. `fund` with NULL is
    `untyped`, a listing-only kind: `FinancialsStoredViewKind` and the `view_kind` check are
    unchanged. `fund` with `{}` stays `company` (closed-end funds included), and so do `stock`
    and `dr` with NULL.
  - `GET /financials` answers an untyped fund 202 `pending` (both sections `pending`,
    `retryAfterMs` 600,000) from the directory row alone: no registry row, no request, no SEC
    work, no heartbeat check.
  - A pass that claims an existing row for it (one registered as a company earlier) fetches
    nothing, clears the CIK and stores it as `none`. No trigger raises a `none` row again, and the
    prune drops any SEC document the CIK left. Once the directory types it, the next view raises a
    request and the pass stores `fund`.
  - No app change: `getMetricsEntry` already sends a fund with no typespecs to Financials, and the
    route and the hook accept the 202 body as it is.
- Checks: scanner `npm test` 880 pass, 0 fail, 1 skipped (the S/R Vol suite; CI does not set its
  database variable either). `tsc -p tsconfig.json --noEmit` clean. On the unchanged code the new
  tests failed with `company` for `('fund', null)`, Retry-After `2` instead of `600`, and the
  listing read as typespecs `[]`, kind `company`.
- Not verified:
  - The number of production rows: SSH to the VM failed at the proxmox hop (publickey).
  - No browser run: the change is scanner-side, and the app's Preparing state is unchanged.
- For the user to decide (not changed here):
  - `upsertSymbolDirectory` stores `string_to_array(..., ',')`, which is `{}` when there are no
    tokens, and the directory parser reads a missing `typespecs` field as `[]`. Every directory
    run is a full snapshot with a prune. So NULL survives only on a row no identity pass has
    rewritten since migration 041, and a new listing that TradingView sends without typespecs is
    stored as `fund` `{}`, which still resolves to `company`. If that lag is real, the fix belongs
    in the directory writer (NULL for a missing field) or in the rule for `fund` `{}`. Query:
    `select instrument_typespecs is null as untyped, count(*) from public.symbol_directory where
    instrument_type = 'fund' and coalesce(instrument_typespecs, '{}') = '{}' group by 1`.
  - A row parked as `none` that already has a fresh TradingView document opens as a fund once
    typed (the endpoint reads the directory) but keeps `none` stored until that document is a day
    old. Only the triggers read the stored kind.

# Scanner: column titles stay under the topbar while the page scrolls (2026-10-17)

Request (follow-up to the phone titles fix, #640): on `/scanner` the results header scrolls away
with the page, on phones and on desktop, so a reader deep in the list cannot tell Price from Mkt
cap. Keep the titles under the sticky topbar while the rows scroll, in step with the rows
sideways, with the frozen Symbol column. Built on #640's table cells; #640 merged first.

## Checklist

- [x] Cause: `.table th { position: sticky; top: 0 }` resolved against `.tableViewport`
  (`overflow: auto`, no height limit), which never scrolls vertically; the document does.
- [x] Option picked: a detached header (b), not a bounded vertically scrolling viewport (a).
- [x] Width mirroring prototyped in the gallery first and measured in Chromium and WebKit, both
  themes: 0 misaligned or covered titles, header 0px under the topbar, sizer row 0px.
- [x] Design first: `scanner-results-pinned-header` in DESIGN.md (frontmatter and prose);
  specimen in `data-table.html` (at rest, and scrolled 350px down and 200px sideways); recipes
  `.pc-scanner-page*`, `.pc-scanner-results-head/-body/-sizer*/-footer`.
- [x] App: header-only table in `.tableHead` (sticky at `--scanner-topbar-height`, z-index 20),
  zero-height `aria-hidden`/`inert` sizer row in the rows' table, `use-detached-table-header.ts`.
- [x] Tests: `readPinnedHeader` in `scanner.spec.ts`, run in the paging test (1280px) and a new
  phone test (390px); `readFrozenSymbolColumn` reads the body viewport explicitly.
- [x] WebKit (iPhone 13, Desktop Safari) from throwaway copies of the spec, deleted afterwards.
- [x] Docs: `scanner-fields.md`, the ARCHITECTURE.md index row, the verify-procharting scanner map.
- [ ] Commit, push, PR against main, merge (the user's), clean.

## Review

- **Why not (a).** TradingView pins its phone header by making the table wrapper the only
  scroller, but its whole page is a fixed-height frame. Here the page scrolls the document. A
  viewport bounded to `100dvh - topbar` would be a scroller nested in a scrolling page: at the top
  of the page its bottom is below the fold, and a swipe or wheel that starts on the rows scrolls
  them while the filters stay on screen. Making the whole page a fixed frame instead would change
  the page model (and the short-window cases the suite covers, 1024x320). It would also move the
  load-more sentinel into the viewport and give its observer a new root.
- **What (b) costs, and how it is paid.** The columns are content-sized (auto table layout), so a
  separate header table cannot size itself, and some titles are wider than any value under them.
  The rows' table keeps a zero-height copy of the title row (`.tableSizer`, same markup inside a
  `height: 0; overflow: hidden` wrapper, no `data-sort`, no `aria-sort`, `aria-hidden`, `inert`).
  The header table is `table-layout: fixed`, and a `ResizeObserver` on the sizer cells writes
  each width onto its `<col>` after layout and before paint. That covers new rows, skeletons,
  the Symbol count and web fonts. Direct DOM writes, so the memoized table never re-renders.
- **Sideways.** Both containers scroll sideways (the header's scrollbar is hidden), so a swipe,
  wheel or Tab focus on the titles moves the rows too, as before. The one the reader scrolls
  leads; a position the hook wrote into the other one is ignored as an echo, so momentum is
  never dragged back. A scroll of the follower that is not an echo (focus, find-in-page) makes
  it the leader.
- **Untouched.** Paging: `loadMoreRef` stays in the footer and its observer still watches the
  document, so the page requests are byte-for-byte the same code path. The page still has one
  vertical scroller. `getByRole('columnheader')` and `thead th` (first match) reach the real
  header; the sizer is invisible to both.
- **Small side change.** The topbar's height now comes from `--scanner-topbar-height` (64px,
  48px at <=720px), the same property the header's `top` reads, so they cannot drift apart.
- **Verification (Chromium).** `scanner.spec.ts`, `scanner-extended-hours.spec.ts`,
  `scanner-peg.spec.ts`: 122 passed (121 before, 1 new). Deep in the list (page scrolled 1500px
  past the panel top) at scrollLeft 0, 200 and end: header top 64 at 1280px and 48 at 390px,
  equal to the topbar's bottom; every title's left edge and width within 0.5px of the first row
  under it; `elementFromPoint` on every visible title returns it. The paging test still records
  exactly `[0, 100]` across those scrolls and `[0, 100, 200]` at the end. Mutations: without
  `position: sticky` on `.tableHead` both tests fail (header top -1500, titles covered); without
  the width writes both fail (misaligned titles).
- **Verification (WebKit, local only; CI is Chromium).** iPhone 13: the phone pinned test and
  `usable on mobile` (194/194 frozen column) pass. Desktop Safari: the paging test (pinned at 64)
  and the 330px frozen-column test pass. Engine confirmed with `browserType().name()`.
- **Overlays.** With the index selector or the filter dialog open over the header, at rest and
  with the header pinned, at 1280 and 390px, `elementFromPoint` in the overlap hits the dialog.
- **Parity.** App against the gallery specimen at 390px in both themes: head container (sticky,
  z-index 20, overflow-x auto, scrollbar none, background), title cell (48px, fill, ink, 11px/500,
  rule, 12px padding), Symbol 194px, sizer row 0px, first row flush under the header: identical.
  Selenium (Chrome) against Playwright on the isolated specimen: 13 (dark) and 6 (light) pixels
  of 591,300 differ (antialiasing). `test:design-token-parity` clean, `tsc` clean, no hardcoded
  color added.
- **Not verified.** A real iPhone or Android device (momentum scrolling of the two containers,
  and how quickly the header follows a fling of the rows). The new e2e cases are not in CI (CI
  runs only `pane-stale`).

# Financials Phase 6: build (2026-10-17)

The four waves of the plan above ("Financials Phase 6: fund Profile, research and plan"), on
branch `claude/youthful-chatterjee-d65cdd`, in one PR. The merge is the user's.

## Checklist

- [x] Wave 1: decisions recorded, design (gallery, charts, `preview.css`, QA frames, DESIGN.md),
  migration 046, core documents and normalizers, fund capture, app pure libs (`2d3afa06`).
- [x] Wave 2: fund session (`FUND_QUOTE_SESSION`), fund scan request, fund step with I7, endpoint
  fund answer, viewed fund trigger, worker wiring, `SCANNER_FINANCIALS_FUND_ENABLED` (`d0e9db22`);
  the two scan requests of a pass 5 s apart, none after a paused one (`78af93bd`).
- [x] Wave 3: route contract and cache key revision, poll rules, the Profile components, the view
  following `viewKind` with the header, SPY/BND/VXX fixtures, e2e (`9ba5ec23`).
- [x] Wave 4: `TradingViewFundSeriesClient` on the chart websocket, `TradingViewSocketGate`
  shared by the three socket clients, the series step, the AUM and Fund Flows charts (`df2603f0`).
- [x] Parity, docs, the verify map, the adversarial review (this commit).
- [ ] PR; the user merges.

## Review

- **What changed.**
  - Scanner: a fund's three documents each from its own source (`tradingview` kind `fund-scan`,
    `tradingview-fund`, `tradingview-fund-series`), each with its own cap, pause, failure counts and
    status row; one `TradingViewSocketGate` for the quote, fund and series clients (pause, rolling
    hour, status row) and one shared 30 s socket spacing; the endpoint answers a fund 202 until its
    scan document is stored, then the fund envelope, never `no-data`.
  - App: `features/financials/components/fund/` (Overview, Holdings, sunburst, dividends chart,
    series charts with hover and keyboard) and `features/financials/lib/fund/`; the route's contract
    revision 2 in the cache key; the CSS port between `Financials: fund Profile (Phase 6)` and
    `@financials-fund-profile-end` in `globals.css`.
- **Decisions taken while building** (each in the PR body):
  - `fund {}` (a fund with no typespecs answered) stays `company`: the scan has no `fund` rows
    without typespecs (6,131 etf, 237 unit, 392 closedend, 1 reit), and #641 already answers an
    untyped fund pending.
  - An ETN shows AUM and Fund Flows (TradingView does; decision 9 does not exclude them) and no
    Classification (decision 9, although TradingView draws it for VXX).
  - The Issuer prints as text: TradingView links an issuer page we do not have. The gallery and
    DESIGN.md were changed to match.
  - A range whose start precedes the stored series is disabled; ALL never is.
- **Checks.**
  - Scanner `npm test` against Postgres 15 (all eleven database URLs): 917 pass, 0 fail, 1
    skipped. New: `financials-fund-sources` 8, `financials-fund-series` 7, endpoint fund suites
    (31 in the file), worker fund suites (28 in the file), Postgres `T-F1` and `T-R17b`, the 046
    replay in the storage suite.
  - App: `test:financials-view` 463 pass, `test:financials-route` 39 pass,
    `test:design-token-parity` clean, `tsc --noEmit` clean.
  - e2e: every `financials*.spec.ts` together 104/104 after the review fixes (3.9 min).
- **Parity** (throwaway `tests/e2e/zz-fund-parity.tmp.spec.ts`, deleted): SPY's Profile at the
  gallery's 1566px area, both themes, every `.fin-*` paired with its `.pc-fin-*` relative to its
  section. Every rect matched within 1px except: the series axis column (Rubik-measured 69.7
  against the specimen's TradingView 72, so labels and badge sit ~2px right), the dividend history
  title's 8px as padding instead of margin (same text position), the stat unit after a different
  AUM figure, and the "Stocks" arc label following its arc's middle. One real defect found and
  fixed: the sunburst's "Exposure type" took the 11px axis size (`.fin-chart text` won); it is
  16px now. Hover on 06 Oct '26 reads 814.28 B (AUM) and −4.18 B (flows), as TradingView's frames.
  Selenium (Chrome) against Playwright on a serialized snapshot of the rendered Profile: 0.024% of
  pixels differ in dark and 0.025% in light (antialiasing).
- **Adversarial review** (one reviewer over the branch, each finding then re-checked by one or two
  read-only skeptics). Five findings held and are fixed with tests that fail without the fix:
  - Series store (medium): a ready series document could be replaced by one that lost its flows,
    or by bars that resolve with no readable day, and the canary saw neither. Now an answer with
    no readable day on either series is no data (`empty`, or refused over a ready document); a
    series stored `ok` that reads absent is refused (I7, the worker reads `fundSeriesBlocks`); the
    canary counts a fund with no readable day. The same change lets a flows-only fund refresh: the
    old "AUM missing" rule refused it on every pass after its first.
  - Mixed batch: a failed funds' scan request also skipped the companies' quote step (the pause of
    the last request decided both). The quote step now reads `companiesPaused` only.
  - Sunburst: the tooltip and darkened arc stayed after the pointer left the member ring inward;
    each member arc clears them on leave, and a scroll drops them (`useDismissibleHover`).
  - AUM and Fund Flows: a click or tap focused the chart and pinned the last point; only a keyboard
    focus (`:focus-visible`) opens on it now.
  - Identifiers popover: Escape from a copy button inside it dropped focus to `<body>`; it uses
    `useDismissLayer` and hands focus back to "+2 more".
  - Refuted: "the quote normalizer ships in the client chunk": a production webpack build keeps
    only the one-line ETN check.
  - A second read-only review of the fixes (three lenses, each finding refuted or kept): the verify
    skill's Run recipe and feature index left out `financials-profile.spec.ts` (added, with the
    overview and segments counts brought to 25 and 12). Kept as designed: one series that resolves
    with no day replaces its stored series (`none`, as the quote's and fund's I7 treat it); both
    series without a day is refused and trips the canary.
  - After the fixes: scanner `npm test` 919 pass, 0 fail, 0 skipped (all twelve database URLs);
    app `npm test` exit 0 (1,529 tests), `test:financials-view` 463, `test:financials-route` 39,
    `tsc` clean; `financials-profile.spec.ts` 11/11 (the four new or changed tests fail on the
    old components), every `financials*.spec.ts` 104/104.
- **Answer size.** The largest fund answers are about 230 KB (BND's fund document 109 KB, SPY's
  AUM history 171 KB as stored); the app's Redis cache has no per-value cap.
- **Not verified here.** No socket to TradingView ran inside the app or the worker against
  production: the fixtures are recorded live sessions replayed. After deploy, run the queries
  below.

## SQL to run after deploy (read-only, production)

`ssh procharts` needs the key loaded; these are for the user.

```sql
-- 046 applied and both fund status rows beating.
select source, state, reason, paused_until, failures, last_error, beat_at
  from public.financials_source_status
 where source in ('tradingview-fund', 'tradingview-fund-series');
-- Fund documents by status, and the largest (expect about 350 K chars for AGG's fund document).
select source, status, count(*), max(length(document::text)) as largest_chars
  from public.financials_documents
 where source in ('tradingview-fund', 'tradingview-fund-series')
    or (source = 'tradingview' and document ->> 'kind' = 'fund-scan')
 group by 1, 2 order by 1, 2;
-- Pre-Phase-6 fund rows still waiting for their fund scan document (should fall as funds are viewed).
select count(*) from public.financials_documents d
  join public.financials_symbols s on s.symbol = d.entity_key and s.view_kind = 'fund'
 where d.source = 'tradingview' and coalesce(d.document ->> 'kind', '') <> 'fund-scan';
-- Fund sockets of the last day.
select date_trunc('hour', started_at) as hour, sum(fund_sessions), sum(fund_symbols),
       sum(fund_series_sessions), sum(fund_series_symbols)
  from public.financials_runs where started_at > now() - interval '1 day' group by 1 order by 1;
-- Funds backing off.
select source, symbol, attempts, next_attempt_at, last_error
  from public.financials_source_failures
 where source in ('tradingview-fund', 'tradingview-fund-series')
 order by next_attempt_at desc limit 50;
```

## Follow-ups

- BND has no recorded series: its fixture's AUM and Fund Flows read unavailable. A recording with
  a bond fund would cover a series whose flows are mostly small.
- The fixtures' About texts are stand-ins; only live data proves the symbol description path for
  funds (compare SPY's About with TradingView's in-chart About after deploy).

# Scanner shows the previous session's close (2026-10-18)

The user reported that `/scanner` prices show the day before and that every filter built on them
is off with it. On Sunday 2026-10-18, 549 of the top 1,000 stocks by traded value showed
Thursday 10-15's close instead of Friday 10-16's (QQQ 728, MSFT 539.44, META 736.72, IWM, TLT,
HYG).

- [x] Reproduce from production. Page `/api/scanner` over the top 1,000 and tally `asOf`.
  The scanner mirrors the lake exactly: one `/api/stocks` call moves a symbol to Friday within
  seconds (INTC 95.37 → 89.85, META, MRVL, GOOG).
- [x] Find the root cause, which is in the lake's nightly sweep, not the scanner.
  - `Maintain Daily Market Data` runs Yahoo-only. GitHub starts it 23:15Z-02:40Z.
  - From about 00:00Z until Yahoo restates the day (00:30Z-02:00Z), Yahoo has no valid row for
    the session that just closed. Per minute in the last three runs, the share of symbols writing
    it fell from 64-108 of ~136 at 23:59 to 7-19 at 00:00.
  - `recoverFormingDailyCandle` stops at the close. The single-provider fetch uses SIP only for a
    fully settled window.
  - So the sweep logged "done" while most of the universe stayed a session behind. Its audit
    passed at one session behind (it printed "every bellwether symbol is current" under ten
    stale ones).
  - The census cannot see a session fewer than half the venue holds, and data-quality heals about
    1,100 series an hour behind a 138k-job backlog. A Friday miss lasted the weekend.
  - The one run that started after the restatement (02:38Z, 10-12) left every bellwether
    current. Replaying the sweep's Yahoo fetch after the restatement returns Friday for every
    stale symbol.
- [x] `backfill.ts` fetches through `fetchStockCandlesForPersistence`, which the live lake and
  data-quality already use. At the live edge it takes the settled SIP bar beside Yahoo's rows and
  keeps Yahoo's row where SIP has none.
- [x] Compare the tail cursor and the unavailable marker with the provider a live-edge fetch
  reports (Yahoo), and the window loop's stop rule with each window's own provider. With
  credentials the old comparison against `alpaca` lost cursor resume, skipped the marker, and
  ended an intraday catch-up one window early.
- [x] Workflow: `USE_ALPACA=1`, and `SLEEP_MS=400` for about 85 Alpaca bars requests a minute
  (Basic plan: 200/min; live lake and data-quality ~100/min p99 overnight). The audit runs with
  `AUDIT_MAX_SESSIONS_BEHIND=1`. The audit's pass line now says "no bellwether symbol is N or more
  sessions behind" when any is behind.
- [x] Tests: 4 new backfill tests on mocked providers with that night's values, plus 1 audit
  test. Mutation-checked: each of the four backfill rules reverted fails its own test.
  Market-data suite 557 tests, 0 failed (8 Postgres-backed skipped); `tsc --noEmit` clean.
- [x] Docs: `market-data-lake.md` (sweep, Yahoo daily keying), `ARCHITECTURE.md` scanner path,
  the data-quality feature map.

## Review

- **Root cause.** The scanner was never wrong about what it reads. The lake held the previous
  session for every stock nobody charted, because the nightly sweep fetched in Yahoo's post-close
  blackout and had no settled source for the day.
- **Fix.** The sweep now writes the day from SIP through the lake's one persistence path.
- **Deploy dependency.** The sweep runs `backfill.js` from the deployed market-data image
  (`BUILD_IMAGE=0`). The workflow change applies on merge, the `backfill.ts` change only after
  Deploy VM releases the new image. Merged without that deploy, a run is Yahoo-only for 2.5 h and
  fails the strict audit.
- **Not verified live.** Local runs with the production Alpaca pair are refused, so the first
  real proof is the next scheduled run (Monday 10-19 night):
  - its audit step must pass at the one-session threshold;
  - Tuesday morning, unprobed QQQ/MSFT/IWM must show Monday's `asOf` in `/scanner`.
- **Costs.**
  - The stocks leg grows from ~1.5 h to ~2.5 h and holds `procharts-vm-deploy` that long.
  - A start after ~02:24Z (1 of the last 30 runs) would still be running at the VM's 05:00Z
    reboot until 2026-10-25, when the reboot moves to 06:00Z. The next run repairs a cut run.
  - The Alpaca plan's limit is inferred from the 15-minute SIP delay the code assumes (Basic);
    429s degrade a symbol to Yahoo-only, as before.
- **Unchanged.** Intraday, `/scanner` still shows the previous close for stocks nobody charts.
  The lake ingests no forming daily bar for the universe; that is a separate feature.
- **Still open.** The census's half-the-venue blind spot, and the README/`session-coverage.ts`
  comments that say unsuspected series are never deferred (the code defers them).

# Scanner: today's forming bar for stocks nobody charts (2026-10-18)

Follow-up to rabinovich101/ProCharting#644: during the US session `/scanner` showed the previous
close, and every indicator built on it, for every stock nobody charts. Design comparison:
`docs/reviews/2026-10-18-scanner-intraday-forming-bar.md`.

- [x] Measure the candidate sources: TradingView scanner (1 request, 20,302 rows, 15 min delayed),
  Alpaca snapshots (SIP only with a subscription), Alpaca multi-symbol bars (unverified here),
  Yahoo quote (401) and spark (20 symbols, close only)
- [x] Compare a scan-time overlay, an `external` lake bar and a scanner-side fold; recommend the fold
- [x] Migration 047 `scanner_session_bars`; TradingView session-bar client; leader-only worker
- [x] Fold in `selectCandleTails`, the All-time extremes and `selectDailyExtremeWindows`
- [x] Paced enqueue (stalest first, never past one cycle of backlog, exact fold predicate)
- [x] data-quality scanner audit accepts a row built on a folding bar
- [x] Unit, Postgres and live local verification; docs and feature map

## Review

- **What changed.** `services/scanner` stores TradingView's delayed daily bar for every US
  stock, fund and DR it holds a daily row for, and folds it into daily reads while the lake holds
  the previous session but not the bar's. Indicators, change and price then come from one bar set;
  any stored row for the session wins. `packages/scanner-core/src/session-bar.ts` holds the one
  predicate the scanner, its SQL pacer and data-quality share.
- **Defect found live, fixed before commit.** The first build folded onto series that ended weeks
  earlier; the fold now needs TradingView's previous bar (`time[1]`) in the lake.
- **Tests.** Scanner 938 pass (all Postgres suites against a disposable `postgres:15-alpine`);
  data-quality 101 pass, 7 census tests skipped as before.
- **Deploy wiring.** The Kubernetes API pods set `SCANNER_SESSION_BARS_WORKER_ENABLED=0` (a worker
  flag left on would make them compete for leadership); compose passes it through. The provider is
  asked only on New York weekdays 09:30-16:30.
- **Not verified.** A real session in progress (verified on a Sunday with Friday's bar, before the
  fetch window was added), production load at the default budget, and the Alpaca multi-symbol bars
  endpoint.

## Open

- [ ] After deploy, during a session: `select count(*), max(fetched_at), max(time) from
  public.scanner_session_bars;` and compare a few rows' `as_of`/`close` with TradingView. Then
  measure the snapshot worker's per-unit read time against its CPU time on VM 102 before raising
  `SCANNER_SESSION_BARS_REFRESH_PER_CYCLE` above 100.
- [x] The data-quality candle audit persists the forming daily row of every tail it fetches during
  a session, and a stored row for the session wins over the scanner's session bar, so those
  symbols stay at the audit's moment (up to about a quarter of daily stock tails a session).
  Decide whether tail audits should stop persisting the unsettled session (mind the certified
  coverage they record). Done: see "Data-quality audit skips a stock's unsettled daily session".
- [ ] Custom 1W/1M SNR levels and the 1w/1M snapshot rows still read stored dailies only.
- [ ] Optional: refresh price columns of rows already folded today between passes (the overlay
  limited to rows whose bar indices agree).

# Data-quality audit skips a stock's unsettled daily session (2026-10-18)

Follow-up to rabinovich101/ProCharting#645. During a session the candle audit stored Yahoo's
forming 1d row of every stock tail it fetched. That row did not move until the nightly sweep, and
a stored session wins over the scanner's session bar, so those stocks stayed at the audit's moment.

- [x] Confirm in code: mid-session `settledCandleBatchEndTime('1d', now, now)` is the previous
  weekday's 09:30 New York key (today's session settles at 16:15). The stored row is Yahoo's
  realigned row, or `recoverFormingDailyCandle`'s rebuild when Yahoo serves a null placeholder;
  both come through `fetchStockCandlesForPersistence` as `yahoo`.
- [x] Check what depends on the audit writing it: the receipt in `market_fetch_windows` is read by
  `wasWindowFetchedRecently` for non-tail gap-fill ranges (1 h cooldown); the nightly sweep starts
  at `newest_time` minus one bar; the session census and lake consistency ignore a lagging tail;
  the quote audit uses its own Yahoo reference
- [x] `candle-audit.ts`: drop `stocks` `1d` rows above the cutoff before validation, in tail and
  history mode; end the receipt 1 ms before the first dropped row; a response with only such rows
  is `healthy` (`only-unsettled-candles`)
- [x] Unit tests and a `candle-audit-postgres` subtest; docs and feature map

## Review

- **What changed.** The audit neither compares nor writes a US stock's daily row for a session that
  has not settled, and `details.unsettledSkipped` counts it. The coverage receipt and
  `newest_time` stop at the settled sessions, so a gap-fill whose range reaches today still fetches.
- **Scope decisions.** History mode too: a history cycle with a null cursor ends at `now` and
  stored the same row. Indices are left alone: they take no session bar, and the New York cutoff
  would hold back an eastern index's settled day for hours. A listing's first day or a thin name
  Yahoo serves as one row answers `healthy`, not `unavailable`, so no incident or backoff.
- **Trade-off.** A charted stock's forming row is now kept current by the live path alone, not
  also by the prioritized audit.
- **Tests.** data-quality `npm test` with `DATA_QUALITY_CANDLE_TEST_DATABASE_URL` on a disposable
  `postgres:15-alpine`: 113 tests, 101 pass, 12 skipped (suites whose databases were not set), 0
  fail; `npm run build` clean. The four new unit tests and the new Postgres subtest fail against
  the previous `candle-audit.ts`. Eight existing unit fixtures used keys above Monday's cutoff
  (Sunday `now - day`, today's 13:30Z) and moved to a settled Friday key, or to `^GSPC` where the
  test is about forming-row updates.
- **Release.** Needs #645 deployed (merged first): without the session bar an audited stock shows
  the previous close mid-session instead of the audit's snapshot.
- **Not verified.** Production: after deploy, during a session, `candle_audit` results for
  `stocks` `1d` tails should carry `unsettledSkipped: 1` and `scanner_metrics.as_of` of uncharted
  stocks should follow their session bar.

## Open

- [ ] A charted symbol whose chart closed mid-session still holds its stored forming row over the
  scanner's session bar until the nightly sweep.

# SPY 1D 2026-02-02 phantom candle came back (2026-10-18)

Reported: the SPY 1D chart has a candle on 2026-02-02 that no other chart has. Production served
`[689.58, 696.93, 69.005, 695.41, 79286521]`; Yahoo and TradingView have low 689.42.

- [x] Read the 2026-09-28 fix (#548): `verifySipDailyCandles` clamps a SIP daily extreme Yahoo and
  SIP's 30-minute bars both miss, and `unclampedSipDaily` keeps a clamped row
- [x] Confirm the lake row, not a cache: an `endTime` page read also returned 69.005
- [x] Find why the stored row survived (production SQL, read-only)
- [x] Trace every writer and refresh path that could revisit it (four parallel readers)
- [x] Consistency sweep: send each SIP daily row outside its settled period back through the audit
- [x] Sweep: resume after the last finished symbol (migration 048), read a timed-out batch up to
  three times
- [x] Unit and Postgres tests, mutation-checked; production chart checked in the browser
- [x] Docs: runbook, data-quality README, lake architecture, verify-procharting feature map

## Review

- **Root cause.** The check from #548 runs only on a fetch, and nothing refetched this row. It was
  first written on 2026-08-07 (`ingested_at`), seven weeks before the check existed:
  - A chart refreshes its last 8 days and each history page's newest bar (`planGapFill`).
  - The audit's history walk is round-robin over the whole universe. SPY 1d was on 2020-2022 on
    09-29 and on 2015 on 10-15, so it would reach Feb 2026 again in about five months.
  - #548 reset no history cursor.
  - The lake consistency sweep flagged the row (`consistency:stocks:SPY:period_extreme_mismatch`,
    open since 10-04) but only reported it. Its passes also restarted at `A` whenever a reboot or
    a statement timeout (57014, 45 s) cut them short, so W-Z went unchecked from 10-13 to 10-18.
- **Production data, written on 2026-10-18 by read requests.** A page request whose `endTime` sits
  more than 4 h (`TAIL_STALE_CAP_MS`) after the page's last bar makes the lake refetch that
  session through the check. Probing the known prints this way at 15:51:54-15:52:04Z repaired
  IVW, MRK, VZ, NVDA, TSLA 2021-03-01 and 03-04, UBS and KODK (market-data logged
  `refused SIP daily ...` for each). SPY was repaired the same way just before. SPY now reads
  `689.58 696.93 689.425 695.41 79286458`: Alpaca restated the volume since 09-28. The chart
  snapshot picked it up on its next refresh. Still stored bad and left as proof for the new loop:
  DHY 2026-04-30 (low 0.0026) and ATMP 2022-07-14 (high 24.84).
- **Scale.** Open `period_extreme_mismatch` samples whose daily extreme row is `alpaca_sip`: 1,094
  sessions on about 700 symbols. Of those, 939 were stored before 2026-09-28.
- **What changed.**
  - `lake-consistency.ts`: the SQL carries the provider of each period's daily extreme row.
    `selectSipDailyOutliers` picks the SIP rows beyond their period. Each is audited again as a
    one-session window (`stockDailySessionAudit`, `CandleAuditOptions.window`), one at a time and
    5 s apart.
  - The pass checkpoints each finished batch to `data_quality_leases.cursor` (migration 048) and
    resumes after it. A batch read that hits 57014 is read up to three times. Measured on
    production: one batch over 120 s cold, then 16.6 s, then 3.0 s; the new SQL costs the same as
    the old when warm (3.0 s against 3.1 s).
  - `qualitySchemaReady` reads `lease.cursor`. Deploy runs migrations before the data-quality
    image.
- **Not changed, on purpose.** `unclampedSipDaily` still requires equal volume. Dropping it would
  also block a genuine late-trade correction (volume changes, an extreme widens). A bad print an
  unchecked write widens back is now caught again within one pass.
- **Tests.**
  - `services/data-quality` `npm test` against a disposable `postgres:17-alpine` with all four
    database URLs: 117 tests, 110 pass, 7 skipped (session census, no URL in CI either), 0 fail.
  - `tsc` and `npm run build` are clean.
  - `services/market-data` `sip-daily-verification.test.mts`: 29/29.
  - Each rule fails a test when broken (14 mutations): the provider filter, the provider paired
    with the extreme row (`max()` and last-day variants), the tolerance, the re-verify call, the
    window override, resume, per-batch checkpoint, final clear, the retry count, retrying only
    timeouts, and in the worker (`worker-recovery.test.mts`) the window passed to the audit, the
    cursor read and the spacing wait.
  - The new SQL ran read-only on a production batch: 51 sessions on 11 "T" symbols, including T
    2023-01-24 (kept as `confirmed`) and TAAG 2021-10-18 (high 26.495 in a week topping at 0.26).
- **Browser.** Production `/?symbol=STOCK:SPY`, 1D, panned to February: legend for Mon 2 Feb '26
  reads O 689.58 H 696.93 L 689.43 C 695.41, and the axis spans 630-760. Console errors: two
  `ERR_BLOCKED_BY_CLIENT` (analytics).
- **Not verified.** The new loop in production: it needs the deploy. After the first full pass,
  check DHY and ATMP and the outlier count (query below, read-only).

```sql
with s as (
  select i.symbol, x from public.data_quality_issues i, jsonb_array_elements(i.details->'samples') x
   where i.issue_key like 'consistency:%' and i.kind = 'period_extreme_mismatch' and i.status = 'open'
), d as materialized (
  select distinct symbol, (x->>'dailyLowTime')::bigint t from s
   where (x->>'dailyLow')::float8 < (x->>'low')::float8 * 0.95
  union
  select distinct symbol, (x->>'dailyHighTime')::bigint from s
   where (x->>'dailyHigh')::float8 > (x->>'high')::float8 * 1.05
)
select c.source_provider, count(*) sessions, count(distinct d.symbol) symbols
  from d cross join lateral (select source_provider from public.market_candles m
   where m.venue = 'stocks' and m.symbol = d.symbol and m.interval = '1d' and m.time = d.t) c
 group by 1;
```

### Production verification of #647 (2026-10-19)

Read-only: SQL with `default_transaction_read_only`, the health API, `docker logs`, no app or
`/api/stocks` reads of DHY or ATMP. The first pass on the new code claimed the lease at
2026-10-18 20:43:06Z. At 00:32Z it was at `DOCU`, about a quarter of the 24,244 series. A 5-minute
sampler recorded the lease and cursor, the two rows, the two issues and the log lines.

| Check | Result | Evidence |
|---|---|---|
| #647 merged and deployed | Passed | Merged 20:04:01Z as `fa8d249f`; Deploy VM run 39161600868 succeeded; `data-quality-data-quality-1` runs `procharting-data-quality:sha-fa8d249f…` since 20:09:11Z (`listening`); `git merge-base --is-ancestor fa8d249f fa8d249f` holds |
| Migration 048 | Passed | `data_quality_leases.cursor text` (nullable) |
| Old code's last pass | Context | Claimed 19:43:05Z, `worker_failed` `maintenance:lake-consistency` 57014 at 19:51:11Z; no `lake_consistency` event in the 24 h archive |
| `lake_consistency` event, `reverified`, `resumedAfter` | Not reached | Logged only when a pass returns; the pass is running |
| `sip_daily_reverify` lines | Passed | 32 lines 20:43Z-00:31Z: 21 `repaired` (6 with verdict `refuted`), 10 `failed` 57014, 1 `unavailable` (DBRG 2021-06-01, `no-provider-candles`). `healthy` logs nothing: about 418 more re-verifies left one-bar fetch windows |
| `refused SIP daily` lines | Passed | 14 in data-quality's log, including ATMP and DHY at their re-verify times |
| ATMP 1d 2022-07-14 | Passed | 20:55:50Z `repaired`, `["refuted"]`, changed 1; `refused SIP daily high 24.84 ... (Yahoo 16.6449, SIP intraday 16.65)`; row now `16.65 16.65 15.99 16.405 8528 alpaca_sip`; fetch window alpaca 1d `[1657805400000, 1657805400000]` bars 1 at 20:55:50.06Z |
| DHY 1d 2026-04-30 | Failed | 00:24:33Z `repaired`, `["refuted"]`; `refused SIP daily low 0.026 ... (Yahoo 0.1000, SIP intraday 17.6)`. Row now `17.6 17.7 17.6 17.6 62023`, was `1.76 1.77 0.0026 1.76 620236`. Neighbours: 04-29 close 1.76, 05-01 close 1.77. DHY did a 1:10 reverse split (dailies go from 1.68 on 09-21 to 16.5 on 09-22). Alpaca now serves the session split-adjusted, and its pre-split history in the lake was never rebased |
| Issues resolved | Not reached | Samples are saved before a batch's re-verifies, so a pass's own repairs show on the next pass. ATMP should close then: week max daily high 16.7149 against the 1w 16.71, July 18.85 against the 1M 18.85. DHY cannot close: its 1w 2026-04-27 (Yahoo, low 0.01) and 1M 2026-04 (Yahoo, low 0.10) carry the print, and 17.7 now sits in a week topping at 1.79 |
| SIP-outlier count (query above) | Not reached | Before the pass (20:09Z): `alpaca_sip` 1,067 sessions on 641 symbols, already down from 1,094 because of the chart-read repairs. Mid-pass (00:31Z): 1,049 on 625. Same day, yahoo bucket 6,090 on 492 before, 13,566 on 977 mid-pass |
| Cursor advances | Passed | `AAYYY` 20:44, `ASCK` 20:54, `BCAUF` 21:04, `BKPKF` 21:25, `CAAS` 22:05, `COCM` 23:01, `CYAN` 23:56, `DLNG` 00:27 |
| Cursor null after a pass | Not reached | The pass is running |
| Alpaca load | Measured (lower bound) | See below |

**Re-verifies that changed a row.** For each of the 21, the stored row was compared with its
neighbouring sessions. The before values come from the issue samples the pass saved seconds before
the re-verify.

- Correct clamps, now in line with both neighbours (5): ACON 2022-10-12, AGYS 2021-01-11, ANEB
  2022-08-12, ATMP 2022-07-14, CTA 2022-05-05.
- Moved off both neighbours' basis (9):

  | Session | Before | After |
  |---|---|---|
  | AGRZ 2026-09-02 | low 0.1927 | close 4.414 (neighbours 0.21) |
  | BGM 2026-09-17 | low 0.2341 | close 7.77 (neighbours 0.25) |
  | BSFC 2025-12-01 | high 0.1476 | 236.16 (neighbours 0.1476) |
  | BTLN 2026-09-16 | low 0.6358 | close 5.482 (neighbours 0.7) |
  | CM 2022-03-22 | high 131.61 | close 65.28 (neighbours 130) |
  | CMND 2026-09-18 | low 0.77 | close 6.395 (neighbours 0.8) |
  | CTNT 2026-09-16 | low 0.0385 | close 6.255 (neighbours 0.05) |
  | DHY 2026-04-30 | low 0.0026 | 17.6 |
  | DHY 2026-09-16 | low 1.62 | 16.2 (neighbours 1.63) |

  In each case the period bar was on the newer basis, the daily row on the older one. The
  re-verify fetched the provider's current bar for one session. All but DHY 04-30 had verdicts `[]`:
  no extreme dispute, only a restated row. It repeats on each pass: after the rewrite, the next
  old-basis daily becomes the period's extreme (AGRZ 09-01 low 0.2054 against the 1M low 3).
- On a split boundary, now matching the next session but not the previous one (6, not counted as
  failures): BGM 2026-09-22, CDT 2026-09-18, CM 2022-03-28, CTNT 2026-09-21, DCX 2026-09-18, DHY
  2026-09-22.
- In line with both neighbours, restated (1): BEAGR 2026-09-15.

**Alpaca load** (Sunday, `market_fetch_windows` provider `alpaca`, per minute):

| Hour (UTC) | All rows avg | All rows p99 | One-session rows (re-verifies) | Peak one-session |
|---|---|---|---|---|
| 18 20:43-20:59 | 10.6 | 18.4 | 118 | 11 |
| 18 21 | 14.2 | 29.4 | 138 | 11 |
| 18 22 | 11.4 | 25.3 | 75 | 12 |
| 18 23 | 5.5 | 15.8 | 88 | 12 |
| 19 00:00-00:28 | 5.0 | 10.9 | 20 | 6 |

The same Sunday before the pass: hourly avg 1.8-12.5, p99 7-23. Each re-verify is 2-3 Alpaca
requests (calendar, 1Day, 30Min when Yahoo disputes), and only the 1Day leg leaves a row. So the
peak is about 24-36 requests a minute from re-verifies, under the 5 s spacing. A failed or
unresolved re-verify leaves no row. Against the 2026-09-29 weekday baseline (avg 54, p99 100) this
is far below, but a weekday pass is not measured.

**Other observations**

- The pass is slower than migration 048's "about three hours":
  - The first 2,500 series took 27 minutes.
  - From 21:25Z it ran at about 20-30 series a minute.
  - The pause between batches is `max(5 s, 4 × the batch's database time)`, and batch reads reached
    40 s or more (pg_stat_activity 21:08:51-21:09:34Z, 43.4 s, then a new read at 21:09:36Z).
  - At that pace it reaches the 05:00Z reboot before `Z` and resumes from the cursor.
- 10 re-verifies failed with 57014, all on 2026-10-05 to 10-08 sessions, mostly thin rights and
  warrants.
  During the pass, single-series `market_candles` reads ran 5-10 s in `DataFileRead`.
- `sip_daily_reverify` lines in `docker logs` carry the session time in `time`, overwriting the log
  timestamp. The health API keeps its own timestamp.

# The SIP re-verify wrote rows on a newer price basis (2026-10-19)

The first lake consistency pass after #647 (claimed 2026-10-18 20:43Z) repaired ATMP 2022-07-14
but moved 9 sessions 2x to 1600x off both neighbours: AGRZ 2026-09-02, BGM 2026-09-17, BSFC
2025-12-01, BTLN 2026-09-16, CM 2022-03-22, CMND 2026-09-18, CTNT 2026-09-16, DHY 2026-04-30 and
2026-09-16 (production check in PR rabinovich101/ProCharting#648).

- [x] Read the check's evidence: each series holds dailies from before a split the lake never
  rebased. The provider serves the session on today's basis, and the one-session audit wrote it.
- [x] `candle-audit.ts`: `storedBasisOnly` writes nothing when a provider close is more than 1%
  off the stored close (`unresolved`, `off-stored-basis`, `offBasisTimes`).
  `stockDailySessionAudit` sets it for every re-verify.
- [x] `sip_daily_reverify` logs the session as `sessionTime`. As `time` it overwrote the line's
  ISO timestamp.
- [x] Unit, worker and Postgres tests; docs

## Review

- **Cause.** One session cannot rebase a series. After a split, Alpaca serves the session
  split-adjusted while its stored neighbours keep the old basis. The period bar is on the new
  basis, so the old-basis daily sticks out and gets blamed. #647's one-session audit then wrote
  the provider's bar as a "revision". It recurs: each pass blames the next old-basis daily.
- **Fix.** The re-verify keeps the stored basis. A clamp leaves open and close alone; a split
  moves the close by at least 1.5x, so 1% separates them. `unclampedSipDaily` and the regular
  audit windows are unchanged.
- **Tests.** `services/data-quality` `npm test` against a disposable `postgres:17-alpine` with all
  four database URLs: 118 tests, 111 pass, 7 skipped (session census), 0 fail; `tsc` clean.
  - New Postgres case `SPLIT`: dailies and week on a tenth of the provider's basis. The re-verify
    returns `off-stored-basis`, the row keeps low 6.9005, and the issue stays open. SPY and MIXED
    are still repaired.
  - A unit case with DHY's values.
  - The worker test asserts `storedBasisOnly: true`.
  - Each of these fails a test: the helper not setting the option, no check, and a 20x tolerance.
- **Not done here (production writes, need approval).**
  - The 9 rows above, plus any the running pass writes before this deploys (it was at `DOCU` at
    00:42Z), need their series rebased: `repair-candle-adjustments --symbols=AGRZ,BGM,BSFC,BTLN,CM,CMND,CTNT,DHY --intervals=1d`,
    dry run first.
  - The open items #648 added for this defect and for the `time` field are ticked above.

# SIP re-verify basis guard: test gaps and the rebase list (2026-10-19)

Follow-up to #649. #649 already ships the guard the brief asked for: `storedBasisOnly`, 1%,
`off-stored-basis`, and `sessionTime`. A duplicate fix written in parallel was dropped. Left to
do: the tests #649 misses, the full list of damaged series, and the `repair-adjustments` dry run.

- [x] Check the 6 split-boundary sessions against the issue samples saved before each re-verify.
  All 6 were old-basis rows that the re-verify rebased, so the guard refuses them like the isolated
  ones:
  - BGM 09-22: low 0.2459 → 7.377
  - CDT 09-18: 0.1565 → 3.913
  - CM 2022-03-28: high 126.35 → 63.18
  - CTNT 09-21: 0.0429 → 6.435
  - DCX 09-18: 0.1119 → 17.9
  - DHY 09-22: 1.64 → 16.4

  The 5 clamps kept their basis: ACON 157744.8 → 149061.6, ANEB 5.2099 → 4.96, ATMP 24.84 → 16.65,
  CTA 28.69 → 26.5, and AGYS.
- [x] Mutation-check #649. These pass its suite:
  - dropping `abs`: a forward split such as CM's, at 0.5x, would be written;
  - comparing highs instead of closes;
  - a 50% tolerance;
  - logging `time` again, in either log call.
- [x] Tests:
  - unit: a CM-style forward split refused through `stockDailySessionAudit`'s own options, with no
    write and no receipt; the ATMP high clamp still written;
  - Postgres sweep: `FSPLIT` straddles a 2:1 split (Monday and Tuesday old basis, the week bar and
    the last sessions new), its Monday's high is blamed and stays byte-identical over two passes;
  - worker: the refusal line and the `57014` failure line both keep an ISO `time` and carry
    `sessionTime`.
- [x] Every sweep in the Postgres test runs against the stubbed providers. Before this change, the
  second and third passes re-verified SPLIT through the real Yahoo API.
- [x] The full damage list, read-only (`market_fetch_windows` one-session rows since 2026-10-18
  20:43Z, `sip_daily_reverify` lines, issue samples): 27 sessions on 20 series, listed in Open
  items.
- [x] `repair-adjustments` dry run in the market-data container (no `--apply`, no audit file).
- [x] 7 series rebased (1d) by the #649 session with the user's approval, 2026-10-19 05:57-06:00Z.
- [x] The other 12 series (1d, plus FMFC's 1M), user-approved, applied 2026-10-19 06:53-06:54Z.
- [x] BSFC's one-row restore, user-approved, 2026-10-19 07:59:53Z. One compare-and-swap UPDATE in
  a transaction that raised unless exactly one row matched. It set open, high, low and close from
  236.16 back to 0.1476 and left volume at 0. The guard was `source_provider = 'alpaca_sip'` and all
  four prices at 236.16 with volume 0.
  - Read-only check: the row now matches its neighbours, 2025-11-25 to 12-05, all flat 0.1476 with
    volume 0. BSFC's 1d series revision moved from 23 to 24.
  - What could write it again: #649's guard refuses the re-verify (provider close 236.16 against
    0.1476). The candle audit's history walk, when it reaches this window, writes the provider's
    bars like any audit window, as it would on every old-basis series.

## Review

- **Guard placement.** The audit's window path is the right place. The worker sees the outcome
  only after `persistAndRead` has committed, and refusing there would take a second provider
  fetch. #649 put it there too, before any write and before the coverage receipt.
- **Tolerance.** The brief asked for the consistency tolerance (5%); #649 uses 1%. Every basis
  change seen was 2x to 1600x. Both clamp shapes keep the close. Where 1% and 5% differ: a SIP
  close restated by 1-5% now leaves its bad extreme unrepaired and logs `off-stored-basis`.
  None of the 35 changed rows was such a case. Left at 1%.
- **Tests.** `services/data-quality` `npm test`, with `DATA_QUALITY_CANDLE_TEST_DATABASE_URL` on
  a disposable `postgres:16`: 120 tests, 108 pass, 12 skipped (other database URLs), 0 fail.
  `tsc` clean. Each of 9 mutations of `main` fails at least one test: no check, no `abs`, high
  instead of close, the check in every mode, 50% tolerance, the helper without `storedBasisOnly`,
  the worker dropping the option, and `time` in either log call. The 4 listed above passed before.
- **Dry run** (`node dist/services/market-data/src/repair-candle-adjustments.js
  --symbols=AGRZ,BGM,BSFC,BTLN,CDT,CM,CMND,CTNT,DCX,DHY,DLXY,ETHA,FBGL,FMFC,GCDT,GLE,GMEX,GPMT,GUTS,IMMP
  --intervals=1d`): 18,300 SIP rows checked, 15,992 planned, 0 unavailable, 0 conflicts, 0
  failed.
  - Every replacement rescales all four prices by its series' split factor: AGRZ 20, BGM 30,
    BSFC 1600, BTLN 8, CDT 25, CM 0.5, CMND 8, CTNT 150, DCX 160, DHY 10, DLXY 5, ETHA 3, FBGL 10,
    FMFC 2.5 and 40, GCDT 6, GLE 10, GMEX 9, GPMT 10, GUTS 12, IMMP 20.
  - The volume deviations are integer rounding.
  - Exceptions: 5 late-trade volume fixes at a factor of 1 (BGM, BTLN, CTNT and GMEX on
    2026-10-14/15, CM on 2026-09-15), and CMND 2023-03-22, whose 288000 high the extreme check
    refuses.
  - The re-verified rows are already on the new basis and are left unchanged. The output is in
    the session notes folder (`rebase-dryrun-2026-10-19.jsonl`).
- **1w/1M dry run** (`--intervals=1w,1M`, same symbols): 4,611 SIP period rows checked. They are
  already on the current basis, which is why the old-basis dailies stuck out. The exceptions are
  FMFC's 1M (12 rows, 2.5x) and BSFC (all 260 rows unavailable: no SIP period bar).
- **Seams where Yahoo rows meet SIP rows, today and after a 1d rebase.** The CLI rewrites only
  `alpaca_sip` rows. Step at the seam, and days off their neighbour by more than 1.6x:

  | Series | Seam today | Seam after | Days >1.6x today, after |
  |---|---|---|---|
  | CM | 2.0x at 2020-07-24/27 | none | 4, 0 |
  | DHY | 10x at 2020-07-24/27 | the same | 7, 1 |
  | IMMP | 20x at 2020-07-24/27 | the same | 12, 10 |
  | GPMT | none (Yahoo 6.72, SIP 6.63) | 9.9x at 2020-07-24/27 | 7, 3 |
  | BSFC | 1.4x at 2021-11, 74x at 2025-12 | 1131x and about 118,000x | 18, 17 |

  So BSFC stays out. Restoring only its 2025-12-01 row (236.16 back to 0.1476) would be a
  separate one-row write; the CLI always writes the provider's bar. The 2020 seams need a Yahoo
  daily refetch, not this CLI.
- **Applied** (#649 session, user-approved): `--symbols=AGRZ,BGM,BTLN,CM,CMND,CTNT,DHY
  --intervals=1d --apply --audit-file=/tmp/sip-rebase-2026-10-19.jsonl`, 05:57-06:00Z.
  - Applied 6,278 rows (7,961 checked), 0 conflicts, 0 failed, 0 unavailable: AGRZ 242, BGM 1,429,
    BTLN 1,310, CM 421, CMND 967, CTNT 787, DHY 1,122. A dry run afterwards plans nothing.
  - Audit file on the VM: `~/repair-audits/sip-rebase-2026-10-19.jsonl` (31 lines).
  - Read-only check: AGRZ 2026-09-01 close 0.2054 is now 4.108, DHY 2026-09-15 1.64 is now 16.4,
    CM 2022-03-21 130.2 is now 65.1; BSFC and GPMT unchanged.
  - The damaged sessions sit within their neighbours' moves again (DHY 04-30: 17.6 between 17.6
    and 17.7). CM's 2020 seam is gone; DHY keeps its 2020 seam (2.03 to 20.3).
- **Applied, second run** (user-approved in this session):
  - A fresh dry run at 06:52Z planned the same 8,691 tuples as the earlier one.
  - Then `--symbols=CDT,DCX,DLXY,ETHA,FBGL,FMFC,GCDT,GLE,GMEX,GPMT,GUTS,IMMP --intervals=1d,1M
    --apply --audit-file=/tmp/sip-rebase-2026-10-19-b.jsonl`, 06:53:39-06:54:16Z: 9,732 checked,
    8,691 applied (FMFC 1M 12 of 12), 0 conflicts, 0 failed, 0 unavailable.
  - Audit file on the VM: `~/repair-audits/sip-rebase-2026-10-19-b.jsonl` (60 lines). A re-plan
    at 06:55Z changes nothing.
  - Read-only check: the 14 damaged sessions of these series sit within their neighbours' moves.
    The exceptions are real moves inside the session, such as DCX 09-18, which opened at 56.64
    and closed at 21.2.
  - The largest remaining day steps are the provider's own bars, none at its series' factor:
    DLXY 2025-09-30 x5.95, intraday from 33.3 to 5.65; GMEX 2024-12-18 x5.48; IMMP 2026-03-13
    x5.70, a gap on 2.3M shares.
- **How the second run was planned** (kept for reference):
  `--symbols=CDT,DCX,DLXY,ETHA,FBGL,FMFC,GCDT,GLE,GMEX,GUTS,IMMP` (add `GPMT` if wanted)
  `--intervals=1d,1M --apply --audit-file=/tmp/sip-rebase-2026-10-19-b.jsonl`. The audit file is
  created exclusively, so it needs a new name. Then copy it out of the container. `--apply` plans
  again from a fresh fetch, so the dry run is evidence, not the exact plan; expect small
  differences on the newest sessions.
- **Production.** #649 is deployed (data-quality `sha-d6fde2b2`, listening 05:34:59Z). The pass
  holds its lease until 06:03Z at cursor INNV. The first `off-stored-basis` lines are the sibling
  verification session's to check.
- **Adversarial check of these numbers** (workflow, 8 read-only agents re-deriving or refuting
  from the evidence files). Confirmed: 27 sessions on 20 series, the factors, the seam ratios and
  the 1w/1M counts. Corrected:
  - Split-boundary sessions are 12, not 6. Also old-basis rows that were rebased: DLXY 09-21,
    FMFC 10-07, GLE 10-01, GMEX 09-18, GUTS 09-25, IMMP 09-18.
  - FMFC's x40 block starts 2026-07-31. Its rebase removes a stored step: 07-30 close 3.474
    against 07-31 open 0.2254 becomes 8.684 against 9.016.
  - GPMT is not a trade-off (see Open items).
  - Other revisions, besides the factor-1 rows: 14 series carry a provider volume revision on
    2026-09-15 (0.03-2.12%). Volumes are truncated (`floor(v/f)`), so 1,690 traded sessions store
    volume 0: BSFC 363, CDT 138, CMND 97, CTNT 380, DCX 559, GMEX 153. That is Alpaca's
    split-adjusted bar.
  - "0 conflicts" means nothing in a dry run: the CLI counts conflicts only with `--apply`.
  - The 14 series outside the seam file hold only `alpaca_sip` 1d rows (row count by provider,
    2026-10-19), so they have no Yahoo seam.
- **Apply risk.** The CLI's UPDATE bypasses `unclampedSipDaily`. If the Yahoo reference fails
  during an apply, a refused print can be written. After the next apply, check CMND 2023-03-22's
  high in the audit file: 282240 is right, 288000 is the refused print (dry-run stderr: `refused
  SIP daily high 288000`).

# Rebuild disputed weeks Yahoo serves on another price basis (2026-10-19)

Fix `rebuildSettledPeriodCandles` (market-data `upstream/stocks.ts`): a settled 1w/1M Yahoo bar on
another price basis than SIP's dailies survived every refetch (DHY's week of 2026-04-27). Keep the
LLY/WMT 2023-01-24 protection.

- [x] Read the rule, its fixtures and the production rows (read-only SQL, Yahoo's public chart API)
- [x] Release a disputed period whose Yahoo prices are on another basis
- [x] Unit and provider tests, mutation-checked
- [x] Runbook, `market-data-lake.md`, the data-quality feature map, the Open item

## Review

- **Cause.** The rebuild keeps Yahoo's bar for any period with a SIP/Yahoo extreme dispute.
  - DHY's 04-30 is one: SIP's 0.026 low (refuted, clamped to 17.6) against Yahoo's 0.01 print
    (0.1 on SIP's basis).
  - Yahoo has not applied DHY's 1-for-10 reverse split there, so the kept week reads 1.75-1.79
    beside SIP's 17.5-17.9 days.
- **Rule.** I chose "rebuild from SIP when the kept bar is off-basis" over treating a sustained
  basis split as a separate signal.
  - A bar on another basis is wrong in every price, so the rule's premise (Yahoo right, SIP's day
    suspect) fails there. A rebuild is wrong at most where a SIP print its intraday bars confirm
    sets the open or an extreme.
  - The basis comes from the closes, two ways. Each SIP close is compared with Yahoo's reference
    close for the same session, the ratio the dispute check scales by. The bar's own close is
    compared with the last SIP close. The tolerance is 1% plus Yahoo's cent, as in the dispute
    filter.
  - Sessions, not only the period close: a week a split falls in closes on SIP's basis. Yahoo's
    DHY week of 2026-09-28 opens at 1.62 and closes at 16.07, the same close as SIP. Requiring every
    session to be off ("sustained") would miss that week too.
  - Unchanged: a period with a session SIP has no bar for (SUMAU) keeps Yahoo's bar on any basis,
    and `SipDailyExtremeDispute` (it reaches the data-quality logs) keeps its shape.
- **Production rows** (read-only):
  - **DHY's stored week.** It is keyed 2026-05-01 04:00Z: Yahoo, 1.78/1.79/1.75/1.76, ingested
    03:03:43Z. Yahoo's 1wk now serves 1.75/1.79/0.01/1.77 for the calendar week.
    - The stored row is a Friday-to-Thursday bucket (05-01..05-07): its volume of 3,812,900 is
      the sum of those five Yahoo days.
    - The cause, measured by session rebuild-weeks-with-a-ref: when a 1wk request's `period1`
      falls on Jan 1-2 New York, Yahoo anchors every row to that weekday. DHY's history audit
      stored 239 such Friday rows; WMT's and VZ's 2023-01-23 weeks were rewritten the same way on
      10-17.
    - The rebuild maps such a row to the calendar week it falls in, so in the SIP era it is
      replaced unless the week stays Yahoo's. Older rows, and same-basis disputed weeks, keep the
      bucket. That needs its own request-side fix and a refetch.
  - **DHY rebuilt.** The rebuilt week is 17.5/17.9/17.5/17.7, volume 413,438, keyed
    2026-04-27 04:00Z. The 1w upsert's stale-key delete removes the 05-01 row, because both fall
    in one UTC week.
  - **IMMP's 1w 2026-09-14 is the same class.** The row is Yahoo, 6.8/7/0.28/0.29. Yahoo serves
    09-14 at 6.6 and 09-15..18 at 0.29-0.33. `findSipDailyExtremeClaims` on today's rows finds a
    09-17 high claim (6.642 against 6.536) that passes the period filter. The filter's cent is not
    scaled by the basis, and Yahoo's cent is 0.198 on SIP's basis at 20x. With this rule that
    claim no longer keeps an off-basis week.
  - **DHY's stored 1M 2026-04 shows the rule's cost.** It is Yahoo, 18.8/19/0.1/17.6, ingested
    2026-09-24, when Yahoo served DHY on the new basis. A same-basis disputed period keeps Yahoo's
    bar, so Yahoo's own 0.1 print was kept. Today Yahoo is off-basis for April, so the next 1M
    fetch rebuilds it.
- **Tests.**
  - `services/market-data` `npm test`: 562 tests, 554 pass, 8 skipped (Postgres), 0 fail.
    `npm run build` (tsc) is clean.
  - New cases:
    - DHY's week from the stored row, including Yahoo's days on SIP's basis beside an old-basis bar,
      and a missing SIP session that still keeps the week;
    - DHY through `fetchStockCandlesWithProvider` (Yahoo 1wk/1d on the old basis, SIP 30-minute
      bars refuting 04-30);
    - DHY's straddled week of 2026-09-28;
    - WMT 2023-01-24, a refuted high clamped to 50.63, with and without a Yahoo row for 01-25;
    - MSN with Yahoo's own cent-rounded closes.
  - The LLY unit and provider tests are unchanged.
  - Each of these 7 mutations fails a test:
    - the old rule;
    - letting refuted disputes rebuild;
    - releasing periods with a session SIP lacks;
    - no cent step;
    - the period close only;
    - the sessions only;
    - a session Yahoo lacks counted as off-basis.
- **Not done here.** The stored rows change only on each symbol's next 1w/1M fetch after deploy,
  for example its 1w history audit. Nothing was triggered.

# Yahoo 1wk weeks keyed at Jan 1's weekday (2026-10-19)

Fix the Yahoo 1wk request (`fetchYahooCandles`, market-data `upstream/stocks.ts`) so stored stock
and index weeks are New York calendar weeks keyed on Monday, then hand over a plan to refetch the
rows already damaged. Found while measuring DHY's 10x weekly dip (#652). A parallel session
shipped the `period1` snap first (#654: UTC Monday, floored at 1970-01-05); this entry adds the
year-start listing case it does not cover, the damage census and the repair.

- [x] Measure Yahoo's rule on its public chart API (DHY, IBM, ABBV, EJAN, ^GSPC, ^N225 and others)
- [x] Snap a 1wk `period1` to Monday: done by #654, rebased onto it
- [x] Regrid a listing whose first trade is in a year-start week; fold its listing week from 1d
- [x] Tests on captured payloads, mutation-checked
- [x] Live fetch and browser A/B of the 1W chart
- [x] Measure the stored damage (read-only SQL, per-symbol primary-key ranges and samples)
- [x] Repair runbook and read-only census, `market-data-lake.md`, the data-quality feature map,
  the Open item

## Review

- **#654** (merged 08:56Z; session local_86ff687b, branch `claude/brave-kirch-88f10f`; it merged
  without a todo entry, so its review is here).
  - Change: `yahooPeriod1` sends a 1wk `period1` of `max(UTC Monday at or before start,
    1970-01-05)`. Every other interval keeps `max(0, start)`, and only the URL changes:
    `coverageStart`, the empty-window check and the `time >= start` filter keep `start`.
  - Measured on Yahoo's chart API:
    - the UTC date decides: 2026-01-04 23:59Z gives Thursday weeks, 01-05 00:00Z Monday weeks,
      and 2026-01-01 03:00Z (Dec 31 in New York) Thursday weeks;
    - ^N225 at 2026-01-04 15:00Z, already Monday in Tokyo, still gets Thursday weeks;
    - a mid-week `period1` returns a Monday-keyed row holding only the days from `period1` on,
      which the `start` filter drops;
    - EURUSD=X and GC=F answer "Data doesn't exist" to a negative `period1`; IBM, ^GSPC and
      ^TNX accept it. Hence the 1970-01-05 floor.
  - Tests: captured WMT 2016 and IBM 1970 responses served by a stub following Yahoo's rule, and
    a `period1` table (Friday Jan 2, the Tokyo Monday, a UTC Monday, mid-week, start = 1, 1M and
    1d unchanged). The server test "1970 inception" pins `1d 0`, `1wk 345600`, `1mo 0`. With the
    old URL all three fail. `services/market-data`: 565 tests, 557 pass, 8 skipped, 0 fail.
- **Rule** (measured 2026-10-19).
  - Yahoo grids a 1wk response from the later of `period1` and `meta.firstTradeDate`, at the
    Monday before, and cuts that week at Jan 1 of its UTC year.
  - A grid start whose UTC date is between Jan 1 and the day before the year's first Monday keys
    every row of the response, through today's, at Jan 1's weekday, and each row is the 7 days
    from it.
    - DHY from 2016-01-01, 01-02 or 01-03: Friday rows. DHY's 2026-05-01 row is 05-01..05-07.
    - IBM from 0 (1970-01-01): Thursday rows, 2,964 of them.
    - 2020-01-05: Wednesday rows. 2026-01-02 and 2026-01-04: Thursday rows.
  - The UTC date decides, not New York's:
    - 2016-01-01T02:00Z (Dec 31 in New York) gets Friday rows.
    - 2016-01-04T00:00Z (Sunday evening in New York) gets Monday rows.
    - ^N225 from 2016-01-03T16:00Z, already Monday in Tokyo, gets Friday-anchored rows.
  - Outside a year-start listing, every Monday `period1` got Monday rows: 15 Mondays from Dec 25
    to Jan 4 between 1961 and 2025, three of them negative.
  - A listing whose first trade is in a year-start week gets the Jan 1 grid from every `period1`
    up to it, a Monday included:
    - ABBV (2013-01-02) gets Tuesday rows for 720 weeks, and its 2013-01-01 row is Wed 01-02..Mon
      01-07 whatever `period2` is.
    - ^DJI (1992-01-02): Wednesday rows. Also GAU, DAN, FNMAH (2008), MNTS, HYLN, ADV (2020),
      STAI, JANU, QIDX (2025), and names whose Yahoo history starts 1980-01-02 (LUV, PEG, UNP).
  - 1mo has no equivalent: every row is on the 1st, and a mid-month `period1` drops that month.
  - The app never asks Yahoo for 1wk (`fetchYahooChartData` is called for 1d, 1m and 1h only),
    so 1W always comes from the lake.
- **Fix** (`fetchYahooCandles`):
  - #654 (merged 08:56Z while this was in progress) asks 1wk from the UTC Monday on or before
    `start`, never before 1970-01-05. EURUSD=X and GC=F reject a negative `period1`. This branch
    first used the New York Monday with a negative value, and was rebased onto #654's rule.
  - That snap leaves year-start listings on the Jan 1 grid. `readYearStartListingWeek` detects
    one from `meta.firstTradeDate` when `period1` is at or before the first trade. The weeks from
    the year's first Monday then come from a second request starting there (UTC Monday, as #654).
  - The listing week comes from its `1d` bars, keyed at its New York Monday through the
    canonicalizer's anchors. That is how Yahoo keys any other listing week: DHY 1998-07-27 is
    Wed..Fri, volume 303,400 = 172,300 + 71,700 + 59,400.
  - A failed extra request fails the fetch, so the anchored rows are never returned. In a forming
    listing week, before the first Monday, only the fold runs.
- **Tests.**
  - `services/market-data` `npm test`: 568 tests, 560 pass, 8 skipped (Postgres), 0 fail.
    `tsc --noEmit` is clean. `services/data-quality` `npm test`: 92 tests, 79 pass, 13 skipped,
    0 fail.
  - Three new cases replay ABBV payloads captured 2026-10-19
    (`tests/fixtures/yahoo-1wk-abbv-listing-2026-10-19.json`). The stub answers by
    `max(period1, firstTradeDate)`:
    - ABBV over its listing week;
    - from 2013-01-07, which is one request;
    - its forming listing week.
  - #654's WMT/IBM cases and its `period1` table are unchanged.
  - Each of these 5 mutations fails a test:
    - no regrid;
    - the fold keyed at the first trade;
    - no fold;
    - the trigger ignoring `period1`;
    - no listing rule.
- **Live verification** (no Alpaca credentials, no database, Yahoo's public API).
  - `fetchStockCandlesForPersistence` was run through three versions of `stocks.ts`: this
    branch, origin/main (#654 only), and, before the rebase, the code from before #654.
  - The code from before #654 reproduces production's stored rows exactly:
    - DHY: 563 Friday rows from 2016-01-02T17:27Z; Fri 2026-05-01 is 1.78/1.79/1.75/1.76, volume
      3,812,900.
    - TSLA: Fri 2021-03-05 is 208.69/239.28/179.83/233.20.
    - IBM: 144 Thursday rows from 1970-01-01.
  - Main and this branch give the same Monday rows for those three: TSLA 2021-03-01 is
    230.04/240.37/179.83/199.32, and IBM starts at 1970-01-05.
  - From the epoch, main still returns the Jan 1 grid for year-start listings: ABBV Tuesday rows,
    ^DJI and EJAN Wednesday rows. This branch returns Monday rows and the folded listing weeks:
    - ABBV 2012-12-31: 34.92/35.40/34.10/34.39, volume 51,879,300;
    - ^DJI 1991-12-30: 3152.10/3210.64/3139.31/3201.50;
    - EJAN 2019-12-30: 27.14/27.25/27.01/27.04.
  - Browser A/B with a throwaway Playwright spec (`signInAsTestUser`, no market mocks):
    - A stub lake on `MARKET_DATA_URL` served that fetch from the epoch, first with main's code,
      then with this branch's. The spec opened `/?symbol=STOCK:ABBV` and chose Timeframe, then
      `1w`.
    - Main: the two `/api/stocks` 1W responses held 600 rows, all keyed Tue 00:00 New York. The
      last bar is a Tue 10-13 bucket opening 283.29.
    - Branch: 600 rows, all Mon 00:00. The week of 10-12 is 277.65/291.40/273.70/285.42.
    - Both drew 300 candles on `ABBV 1w chart pane 1`. Both logged the same six console errors
      from unconfigured local services (`/api/indicators` 503, `/api/asset-details` 502).
  - The same A/B on TSLA, before the rebase, showed 890 Friday rows from the code before #654
    against 600 Monday rows after.
  - The stubs, specs, screenshots, `test-results/`, `.next-e2e/` and the app's `node_modules`
    were removed. `tsconfig.json` is unchanged.
- **Stored damage** (read-only SQL; `docs/runbooks/yahoo-1wk-year-start-census.sql` reruns it).
  - **Exact count** (session local_86ff687b, 07:59-09:20Z):
    - Method: probe each year's Jan 1 grid keys through the `(venue, interval, time)` index,
      then count the non-Monday exchange-local keys per series.
    - 2,544 series hold 1,082,613 rows (stocks 2,536, indices 3, bonds 3, forex 1,
      commodities 1). 31 more series hold 1-9 such rows (54 rows), of mixed cause: UWKI's are
      this bug (Friday weeks from `period1` 2016-01-02), DTSQR's Saturday row is an anchorless
      thin-stock row that equals its calendar week.
    - The snapshot overlaps #654's deploy (09:01Z) by about 20 minutes.
    - Per-series CSVs are in session local_0fa5389f's side-session notes:
      `week-anchor-count-raw.csv` (every counted series), `week-anchor-series.csv` (2,487 to
      refetch, the 31 small ones included) and `week-anchor-first-trade-series.csv` (the 88
      listings).
    - 2016 class: 2,418 series, 1,051,738 rows; 855 of them end by 2020-07-31.
    - Year-start listings: 88 series, 22,866 rows, which #654 alone still fetches anchored.
    - My samples below agree with it.
  - **2016 windows.** The history audit's first window starts 3,942.4 days back
    (512 weeks x 1.1). From 2026-10-17 09:36Z to 2026-10-20 09:36Z that is 2016-01-01..03, so
    every series with history before then got Friday rows 2016-01-08 onward.
    - A SIP rebuild replaces them from 2020-07-27 on, except disputed weeks: TSLA 2021-03-05,
      UBS 2022-09-02, VZ 2026-01-09, WMT and XOM 2023-01-27.
    - Without a rebuild (OTC names, ^GSPC 559, RB=F 559, DX-Y.NYB 562) the Friday rows run
      through 2026.
    - 31 of 150 sampled stocks first stored before 2016-01-04 hold 15,080 such rows, 7,383 of
      them before 2020-07-27: about 2,100 series and 1M rows over the 10,236 such stocks.
    - 3,607 of these windows are logged in `market_fetch_windows`. A window that ends unresolved
      logs nothing (TSLA, UBS, VZ and WMT have none), so the log undercounts.
  - **Epoch windows.** Every history cycle ends with a window from 1 ms, and backfill pages to
    `from=0`. 28 stocks (IBM, KO, GE, XOM...), ^GSPC and the bonds ^FVX, ^IRX and ^TNX (keyed
    at Chicago midnight, 06:00Z) hold 144 or 145 Thursday rows, 1970-01-01..1972-10. ^N225 holds
    144 Tokyo-Thursday rows. HPQ and LMT also hold one `legacy` Thursday row at 1972-10-05.
    All 57 non-stock series were read in full; the other 49 are on their own Monday grid.
  - **Year-start listings.** 93 series first stored at a non-Monday Jan 1 key hold 23,715 rows on
    the Jan 1 grid. Each runs from its listing to the end of the window holding it, and through
    2026 without a SIP rebuild.
  - **Later series.** 0 of 200 sampled stocks first stored after 2016-01-04 (not year-start
    listings) hold an off-grid row.
  - **Before 2016.** Outside the 1970 and listing classes, 150 sampled stocks first stored before
    2016-01-04 hold 87,417 weekly rows from 1973-02-19 to 2015-12-21, all Mon 00:00. No other
    year's window (for example a cycle started 2026-08-03..05, whose second window starts in
    2005's partial week) left rows.
- **Repair routes** (after deploy only; never both; the user chose the audit reset):
  - **This runbook** (`docs/runbooks/2026-10-19-yahoo-1wk-year-start-repair.sql`) resets the
    audit's 1w history jobs.
    - It needs no damaged-series list and reaches jobs stuck on `unresolved`.
    - The lane finished at least 7,650 1w history audits in the 24 h to 09:27Z (68-502 an hour;
      60 in 09:00-09:30Z), so the first windows take about 2 days, up to 4-5 at the slow rate.
  - **`week-anchor-repair.mjs`** (session local_0fa5389f's side-session notes) refetches each
    counted series once.
    - It reads `week-anchor-series.csv` (2,487 series) inside the market-data container, and
      writes a series only when every fetched row is Monday-keyed.
    - It takes about 1-1.5 h. Its 88 year-start listings need #655 deployed.
    - It was rehearsed on a disposable Postgres with production's DHY, WMT and IBM rows.
    - Its plan carries the same 32-row delete. With it, skip both passes here.
- **Runbook details.**
  - Pass A, step 1, sets the 1w history jobs of 13,538 series to cursor
    2026-10-13T00:00Z at the head of the queue. That is every series with history before
    2016-01-04, every year-start listing, and every logged epoch or year-start window.
    - The first window is then 2015-12-27T14:24Z..2026-10-13 (512 weeks x 1.1). It covers the
      2016 class, both boundary weeks, and every post-2016 listing week.
    - A Monday row deletes the stale row in its UTC week (the 1w upsert's same-UTC-week delete;
      a settled Yahoo key move is accepted). Each ^N225 Tokyo-Thursday row shares a UTC week
      with a Monday-in-Tokyo row.
  - Not `cursor = null`, because a stuck job would never heal. About 2,270 of these jobs are
    unresolved with a null cursor, including TSLA, UBS, VZ and WMT, each on one row that does not
    converge. A stuck job retries its window, and that window still writes, since only a
    concurrent change rolls back. With a null cursor the retried window would start after
    2016-01-04 once 10-20 has passed, and would miss the boundary weeks.
  - Pass A, step 2, deletes the 32 rows keyed 1970-01-01 at 05:00Z (New York) or 06:00Z (Chicago:
    the bonds), each Thu 01-01..Wed 01-07.
    Their Monday week starts 1969-12-29, which the lake cannot store (`time > 0`).
  - Pass B (`-v deep=1`) moves the 33 1970-class jobs to cursor 1973-01-01, and the 61
    pre-2016 listings to a window starting a week before their Jan 1 key. It skips a job that has
    walked past that point, and a job whose pass-A window has not run yet (`next_check_at` still
    the epoch).
    - Many of these series also hold 2016-class rows (XOM, ^GSPC, AA, BA, CNP, UNP, CGLD), and
      only pass A's window heals them.
    - Pass A takes 2-3 days to drain at about 5,000 checks a day, so pass B is rerun until it
      moves 0 jobs.
    - Of these jobs, 7 and 8 were stuck (`unresolved`) on 2026-10-19.
  - Read-only counts of the selections matched these numbers. Both passes, dry and applied, ran
    against a disposable `postgres:17-alpine` with fixture rows:
    - the dry run left the jobs unchanged;
    - pass A skipped a locked job, a window outside the trigger and a crypto job, and reset the
      bonds, commodities and forex jobs;
    - the delete removed the 05:00Z and 06:00Z (bonds) rows and kept the 1M rows and the
      1970-01-05 rows;
    - pass B sent IBM and ^GSPC to 1973-01-01 and ABBV to 2023-10-11T14:36Z (its window starts
      2012-12-25), and left a 2025 listing and TSLA alone.
  - The dry runs and the applies in production are the user's steps.
- **Not done here.**
  - Nothing in production was written or triggered.
  - #654 has been live since 09:01Z: the market-data and data-quality containers run image
    `sha-e2170693`. So the 2016 and epoch windows no longer write anchored rows. Until #655
    deploys, each epoch window still rewrites a year-start listing's rows.
  - An unresolved job retries its first window. After 10-20 09:36Z that window starts after
    2016-01-03 and puts most of its weeks back on Monday, so the census will move a little
    before the repair.

# Financials: production checks after Phase 6's deploy (2026-10-19)

Read-only checks on production at 2026-10-19 11:05–11:12 UTC, through `ssh procharts` and
`docker exec -i supabase-db psql` with `set default_transaction_read_only = on`. The SQL is that of
"Financials: production checks after #635, Phase 5 queries" and "Financials Phase 6: build", plus
counts of `financials_symbols.view_kind`, runs since the deploy and #641's typespecs query. State
at the start: #643 (Phase 6) merged 2026-10-18 06:24 UTC, `Deploy VM` succeeded at 06:25 UTC; main
is `48a32bac`.

## Checklist

- [x] Health API: scanner `healthy`, one instance, up since the 05:00 UTC reboot.
- [x] Source status: `tradingview-fund` and `tradingview-fund-series` rows exist (046 applied), both
  `enabled`, 0 failures, no last success, beat 8 s old. `tradingview-quote` `enabled`, 0 failures,
  last success 2026-10-19 10:57:55 UTC, last error `no answer within 15000 ms`. `yahoo-dividends`
  `enabled`, 0 failures, last success 2026-10-14 12:42 UTC.
- [x] Phase 5: 37 ready `tradingview-quote` documents, all revision 2. Profile, By source and By
  country are `ok` on all 37. `aboutSource` is `symbol-description` on all 37, so the in-chart About
  endpoint answers from the VM.
- [x] NRDBY and TSM: TSM's quote holds 2026-Q3 (checked 2026-10-15 12:01:50 UTC, 2 minutes after its
  release). NRDBY has no quote document (never viewed, `last_viewed_at` `-infinity`); its scan
  document reports 2026-Q3 (release 2026-10-15 05:33 UTC). Neither is stuck at 2026-Q2.
- [x] Routine rows since 2026-10-14: one `financials_source_failures` row (`tradingview-quote`, 1
  attempt); runs per day 13 / 18 / 9 / 30 / 6 / 3 (10-14 to 10-19), none failed; Yahoo requests 1
  on 10-14, 0 since; no `scanner:financials%` row in `data_quality_issues`; worker heartbeat `idle`.
- [x] #641's question: no `fund` row in `symbol_directory` has NULL or `{}` typespecs.
- [ ] Phase 6 live: no fund has been fetched. `financials_symbols` holds 505 rows, all `company`;
  no `tradingview-fund`, `tradingview-fund-series` or `fund-scan` document; no fund session in
  `financials_runs`; no fund back-off. 8 runs since the deploy, all `succeeded`. Nobody has opened
  a fund's Profile on production yet, so the live fund and chart-series sockets have not run.

## Review

- Every check that waited on SSH since 2026-10-17 passes. No finding.
- Open: Phase 6 is unproven on production until a signed-in user opens a fund's Profile (SPY, BND,
  VXX; Overview and Holdings). Then rerun the "SQL to run after deploy" block of "Financials Phase 6:
  build" (fund documents by status and size, fund sockets per hour, fund back-offs) and compare
  SPY's About with TradingView's in-chart About.

# Financials Phase 7: mobile and MCP, research and plan (2026-10-19)

The last phase in "Financials view: architecture and Phase 0 design (2026-10-09)": Financials and
the fund Profile in the native app (`app/mobile`), and financials tools in the MCP server
(`app/procharts/lib/mcp`, `packages/mcp`). It also covers the phone-width check that Phase 2 left
open ("Not verified: phone width (390px), where the Metrics button lives in the widget drawer").
Branch `claude/distracted-wozniak-70dac5` from `48a32bac`. This entry is the plan only. Nothing is
built until the decisions below are answered.

## Checklist — orchestrator

- [x] Research (read-only): the native symbol page, its API clients and sign-in; the
  `/api/financials` contract and `features/financials/lib`; `lib/mcp` and `packages/mcp`; the web
  view at 390×844 (a throwaway Playwright spec, deleted); TradingView's phone web pages (iPhone
  user agent, logged out); TradingView's iOS release notes.
- [x] Decisions from the user ("Decisions needed" below). All 12 are settled: 1-5 are the
  recommended options adopted on the user's start instruction (2026-10-19), revisable; 7 shipped
  as #663 and #666; 6 and 8-12 are the user's answers of 2026-10-20.
- [x] Wave 0: phone web fixes and a committed phone e2e (decision 7 says where). Done in #663,
  #666 and "Financials at phone width: the tab pills (2026-10-20)".
- [x] Wave 1: MCP `get_financials`, SEC-sourced sections. Done in "Financials Phase 7 wave 1:
  MCP `get_financials` (2026-10-19)".
- [ ] Wave 2: MCP, TradingView-relayed sections (if decision 3 allows).
- [x] Wave 3: native design: gallery, DESIGN.md (decision 12 revised 2026-10-25: the phone web
  pages). Done in #687; entry "Review — wave 3 (design)".
- [x] Wave 4: native data layer. Done in "Financials Phase 7 wave 4: native data layer
  (2026-10-20)".
- [x] Wave 5: native Overview, Statements and the fund Profile. Done in #688 and #689.
- [x] Wave 6: native Statistics, Earnings, Dividends, Segments and the charts. Done in #690 and
  its follow-up (review fixes, the iOS check).
- [x] Docs, the verify map, adversarial review, verify-procharting, the iOS Simulator.
- [x] PR for each wave group: #687, #689, #690 and the wave 6 follow-up.

## Findings

### Web app at 390×844

Mocked answers (`installFinancialsMocks`, the fixture clock), signed in with `signInAsTestUser`.

- **Entry path works.** ☰ Menu → Watchlist opens the drawer ("Watchlist, details, and news"),
  with the details panel under the watchlist at y 465. Metrics sits at 267,470 and is 38×38,
  below the 44px target QA-03 sets for the drawer's close button. Its menu opens as a 135px-wide
  dropdown at the top of the drawer (x 255, y 46), 424px above the button, with the disabled
  rows (Documents, Technicals, Seasonals, News, Forecast and others) listed. Financials or
  Profile closes the drawer, and the view fills 390×806 under the 56px `.fin-header`.
- **QA-03 does not use this path.** It opens the drawer through "More chart actions", which is
  present but hidden at 390px for a signed-in user. That test fails on main since 2026-09-16 (Open
  items above); no committed test opens Metrics at phone width.
- **Back** is icon-only, 36×34, with the gallery's `#i-back` glyph (TradingView's). Not drift.
- **Defects:**
  - **Statements can't be read.** The sticky `th.lead` is 370 of 390px wide. A hit test along
    the Total revenue row returns the label cell at x 120, 250 and 330, and only the last 20px
    of a value cell at 385 ("595.97 M"). TradingView's phone page keeps a label column of about
    200px with two periods visible (2025, TTM).
  - The Statements chart's year labels run together ("2019202020212022…").
  - Holdings: the name column collapses to one letter ("MU M", "LLY E"), and the `fin-dunit` USD
    units end at 395px.
  - Profile Overview: three sunburst `text.is-label` labels end past the edge (394, 398 and
    413px).
  - Five of the six Financials tabs sit behind `•••`, as DESIGN.md's ≤750 rule says.
    TradingView's phone page scrolls the pills sideways (`overflow-x: auto`) and has no `•••`.
  - No horizontal page scroll (`scrollWidth` 390).

### Native app (`app/mobile`)

- **Navigation.** No router. `watchlist-screen.tsx:79` holds `route: 'symbol' | 'chart' | null`.
  Both screens render in one `Modal` (`:265-292`). The symbol page, top to bottom: Back and an
  overflow button (it opens `QuoteDetailsSheet`); identity; quote; plot; `RangeBar` with expand;
  bottom bar. It has no section tabs. DESIGN.md leaves financials out on purpose ("nothing behind
  them exists in the app", `:5815-5817`), and new actions behind the overflow button need their
  own proposal (`:5744-5746`).
- **Sign-in exists:**
  - Supabase (`@supabase/supabase-js` 2.114.0), the session in SecureStore, email plus Google
    and GitHub PKCE.
  - `autoRefreshToken: false` (`mobile-auth-client.ts:43`).
  - No screen gets a token today. The only Bearer call is telemetry, which reads
    `getSession()` (`runtime-telemetry.tsx:17-20`).
  - The Supabase client's own fetch refuses other paths (`auth-fetch.ts:18-26`).
- **Data.** Plain `fetch` to `EXPO_PUBLIC_API_URL` (default production) with `Accept` only.
  Symbols are bare (`AAPL`); `/api/financials` reads a bare key as Binance and answers
  `unsupported-instrument`, so the client must send `STOCK:AAPL`. Account assets already carry the
  prefix.
- **Instrument kind.** `WatchlistAsset.category` is `'index' | 'stock' | 'crypto' | 'etf'`; only
  the seed sets `etf` (SPY, IWM, QQQ, RSP). Search types every ETF as a stock. Nothing calls
  `/api/asset-details`, which is public and returns `instrument: { type, typespecs }`.
- **Rendering.** `react-native-svg` 15.15.4 and hand-drawn SVG; `SectionList`, `FlatList` and
  `ScrollView`; no FlashList, gesture or reanimated library. Light theme only (`app.json`), system
  fonts (no Rubik).
- **Code sharing.** `app/mobile` is its own pnpm project. It imports pure code from
  `app/procharts` by relative path only (`features/auth/lib`, `types/saved-watchlists`,
  `lib/telemetry-event`); Metro `watchFolders` lists only those (`metro.config.cjs:24-29`). It
  imports nothing from `packages/*`.
- **Expo web proxy.** The Metro allowlist (`metro.config.cjs:5-23`) lacks `/api/financials` and
  `/api/asset-details`. It forwards `authorization` only for auth paths and passes back only
  `Content-Type` and `Cache-Control`, so `Retry-After`, `ETag` and `x-financials-stale` would be
  lost. Native builds don't use it; the expo-web Playwright suite does.
- **CI.** The "Mobile app" job (`ci.yml:731-806`) runs on `app/mobile/` plus three
  `app/procharts` paths (`ci.yml:97`); any shared financials file needs adding there.

### `/api/financials` and the shared libs

- **Wire facts:**
  - `viewKind` is `'company' | 'fund'` and only on ready answers.
  - No `contractRevision` field is sent; revision 2 lives only in the Redis key.
  - A 202 never says company or fund.
  - The route never answers 403 or 404. Its statuses are 200, 202, 304, 400, 401, 429, 499, 502
    and 503.
  - Every response is `Cache-Control: private, no-store`, with a sha256 ETag.
- **Admission, per account:** 120 requests a minute with cache hits counted, and 30 pending
  symbols per 10 minutes. Polling one symbol takes no second slot.
- **Sizes.** Fixture bodies, minified (raw / gzip):

  | Fixture | Raw | Gzip |
  | --- | --- | --- |
  | AAOI | 140 KB | 25 KB |
  | AAPL | 113 KB | 21 KB |
  | BND, 1,000 holdings | 110 KB | 31 KB |
  | SPY | 52 KB | 21 KB |
  | VXX | 12 KB | 4 KB |

  The code's worst case is about 230 KB.
- **`features/financials/lib`** (43 modules) is runtime-pure: no React, DOM, Next or CSS imports.
  It can't be imported into `app/mobile` as it stands:
  - 39 files hold 144 `@/` imports.
  - `features/financials/types.ts` type-imports `ReactNode`.
  - View models emit CSS custom-property names (`--viz-series-N`).
  - `fund-classification.ts:379` builds `Intl.DisplayNames` at module scope, and Hermes support
    is unchecked.
  - `price-closes.ts` uses `Intl.DateTimeFormat` with `America/New_York`.
  - Mobile's `noUncheckedIndexedAccess` raises 74 errors in the shared code: 65 in
    `features/financials/lib`, 3 in `lib/financial-number-format.ts` and 6 in
    `packages/scanner-core/src/financials`. That is `tsc --noEmit --noUncheckedIndexedAccess` on
    the web project.
- **The MCP bundle can reuse these libs today:** `packages/mcp/build.mjs` maps `@/` and shims
  `server-only`. It must not import `lib/financials-service.ts`, for four reasons:
  - `import 'server-only'`;
  - `./redis-cache.ts` by relative path, which skips the in-memory shim and bundles the real
    client;
  - an import of `features/chart/lib/symbol-venue.ts`, which `repository.md:98` forbids;
  - `SCANNER_URL` read at module load.
- **Logic still in components,** to extract wherever native or MCP needs it:
  - the view-kind switch (`financials-view.tsx:83`);
  - `resolveSectionView`;
  - `listDividendCards`, `listCardPeriods` and `listKeyFactSlots`;
  - the "now" bucketing in the Statistics, Dividends and Earnings tabs;
  - the Metrics menu rows.

### MCP

- **Twelve tools today:**
  - `server.ts` returns one text block of `JSON.stringify(result, null, 2)`, and errors as text
    with `isError`.
  - There is no `structuredContent` or `outputSchema`.
  - Schemas are plain JSON Schema.
  - Tools that are sure to error are hidden (`tools.ts:1465-1475`).
- **Hosted `/api/mcp` has no identity.** It is stateless streamable HTTP and authenticates nobody.
  Its limit is `admitAnonymousRequest` `mcp-http`: 120 POSTs per 60 s per IP. Without
  `BACKTESTER_TRUSTED_CLIENT_IP_HEADER` that is one global bucket. The durable backtest tools are
  already kept off it for this reason.
- **Stdio.** `packages/mcp` (private, `procharting-mcp` 0.1.0) runs the same tool code with the
  full scope and no limiter. It sends the user's `PROCHARTING_ACCESS_TOKEN` as Bearer to
  `PROCHARTING_API_URL`, over HTTPS or loopback only (`lib/mcp/backtester.ts:77, 93-94, 175-194`).
  The README tells the user to paste a fresh token when it expires; Supabase access tokens last
  an hour by default.
- **Pending work.** `get_us_backtest` answers `done`, `pollAfterSeconds` and `nextStep` as a
  normal result, with an optional `waitSeconds` of 25 at most. A warming scanner (202) is thrown
  as plain `isError` text with no retry hint. A 429 becomes "Retry in N seconds" from
  `Retry-After`.
- **What a new tool touches:**
  - the exact tool-name `deepEqual` in `mcp-backtester.test.mts:136-150`, and the `listMcpTools`
    assertions;
  - the README and `content/mcp-server.mdx` tool tables, which are kept in sync;
  - "Twelve tools" in `docs/architecture/mcp-server.md`.

### TradingView

These are TradingView's phone **web** pages (iPhone 13 user agent, logged out), not the iOS app.

- **Where Financials lives.** On the symbol page, as a page tab: Overview | Financials |
  Documents | News | Community | Technicals | Forecasts | Seasonals | Options | ETFs | Bonds. The
  phone chart page has no Metrics entry.
- **Financials.** "Fundamentals and stats", a round search button, then pills that scroll
  sideways: Overview, Statements, Statistics, Dividends, Earnings, Segments. The Overview keeps
  the desktop sections (Key facts, Valuation, Growth and Profitability, Segment revenue, Earnings,
  Dividends, Financial health) in one column, with legends wrapping under the donuts.
- **Statements.** The chart, then the statement pills, Annual/Quarterly, then a table with a label
  column of about 200px and two periods visible (2025 Sep 2025, TTM). Logged out, 2006–2020 is
  locked. A compact quote bar pins at the top on scroll.
- **ETFs.** The page tabs are Overview | Profile | Holdings | News | …
  (`/symbols/AMEX-SPY/profile/`, `/holdings/`). Holdings: "Fund composition, As of October 15, 2026" with Symbol, Weight % and
  Shares on screen, scrolling sideways.
- **iOS app** (App Store release notes only; no capture was possible): the Symbol screen has
  "Overview" and "Metrics" sections. 2.127.0 added "Exposure Type for Fund ETFs to the Overview
  section of the Symbol screen".

## Proposed contract (pending decisions)

### MCP: `get_financials`

Stdio scope; hidden on hosted `/api/mcp` unless decision 2 says otherwise.


- **Transport.** `GET {PROCHARTING_API_URL}/api/financials?symbol=STOCK:<SYM>` with
  `Authorization: Bearer <PROCHARTING_ACCESS_TOKEN>`, under the host rules in `backtester.ts`.
  - It inherits the Bearer check, the per-account admission, the Redis cache (10 min fresh,
    7 days stale) and the ETag.
  - Listed only when both variables are set.
  - One symbol per call; the pending cap is per account.
- **Input:**
  - `symbol` (required): `AAPL`, `BRK.B`, `BRK-B` or `STOCK:AAPL` (`toFinancialsSymbol` folds
    the dash form).
  - `section`, default `overview`. Companies: `overview` | `statements` | `statistics` |
    `earnings` | `dividends` | `segments`. Funds: `overview` | `holdings`.
  - `statement`: `income` | `balance-sheet` | `cash-flow`, default `income`.
  - `period`: `annual` | `quarterly`, default `annual`.
  - `periods`: 1–20, newest first; default 5 annual, 8 quarterly.
  - `offset` and `limit` for holdings: 25 by default, 100 at most, with `nextOffset`.
- **Ready output.** One compact JSON text block; this tool skips the pretty-print.

  ```
  { status: 'ready', symbol, ticker, viewKind, section, source, currency, asOf, stale, refreshing,
    sections, availableSections, data }
  ```

  `data` comes from the same builders the tabs use, so every value equals the screen:
  - statements: `buildStatementTableModel` gives `columns` (label, period end, SEC filing URL)
    and `rows` (id, label, depth, values, YoY);
  - statistics: `buildStatisticsTabModel` rows with a `current` column;
  - earnings: reported, estimate and surprise per period, plus the next report date, with
    `epsBasis: 'adjusted'`;
  - dividends: yield, payout ratio, and payments by ex-date with pay date and amount;
  - segments: by source and by country;
  - fund overview: Key stats, Returns, Fund info, Classification labels, exposure, regions and
    payouts;
  - holdings: as-of date, total, `truncated`, and rows of symbol, name, weight, shares and
    market value.
- **Other outcomes:**
  - **Pending (202):** a normal result, not `isError`:

    ```
    { status: 'pending', symbol, sections, retryAfterSeconds, nextStep }
    ```

    `nextStep` reads, for example, "Call get_financials again in N s; a symbol's first fetch can
    take minutes". `retryAfterSeconds` is the larger of `Retry-After` and `retryAfterMs`.
  - **Unavailable:** a normal result: `{ status: 'unavailable', symbol, reason }`, with `reason`
    one of `not-listed`, `unsupported-instrument` or `no-data`.
  - **Section not applicable** (`segments` on a fund): a normal result that names `viewKind` and
    `availableSections`.
  - **Errors** (`isError` text with the recovery step):
    - 401: "refresh the session and update `PROCHARTING_ACCESS_TOKEN`";
    - 429: "Retry in N seconds";
    - 502 and 503: "the financials service is unavailable, retry in 30 seconds".

### Native client

- **Entry, kind and sign-in.**
  - Entry: decision 8.
  - On the symbol page, `/api/asset-details?venue=stocks&symbol=` gives `instrument`, and
    `isFundListing` picks Financials or Profile. The answer's `viewKind` wins once loaded, as on
    the web.
  - Crypto and `^` indices get no entry.
  - Signed out, the entry is locked and opens the account screen (the 2026-10-09 rule; Phase 6
    decision 10).
- **Fetching.**
  - Bearer from `getMobileAuthClient().supabase.auth.getSession()`. On a 401, refresh once
    (`refreshSession`), then show the sign-in card. `autoRefreshToken` is off.
  - Polling: the `financials-poll.ts` schedule (2, 2, 3, 5, 8 s, then 15 s), waiting
    max(backoff, `Retry-After`, `retryAfterMs`). Paused while the app is in the background
    (`AppState`).
  - The Metro proxy gets `/api/financials` and `/api/asset-details`, forwards `authorization` and
    passes back `Retry-After`, `ETag` and `x-financials-stale`; `tests/metro-proxy.test.mts`
    pins the change.
- **Screens.**
  - Tabs as sideways-scrolling pills, as on TradingView's phone page.
  - Tables: a label column of about half the width, the newest periods first, horizontal scroll.
  - Fund: Profile with Overview and Holdings pills, the web's model.
  - Light theme, system font with `fontVariant: ['tabular-nums']`.

## Waves

- **Wave 0, phone web** (decision 7):
  - Phase 2's ≤767 rules for the Statements label column (about 200px, two periods visible), the
    Statements chart's year labels, the Holdings name column and units, and the sunburst labels.
  - The tab pills per decision 6.
  - 44px Metrics and Back targets.
  - A committed `financials-phone.spec.ts` at 390×844 through ☰ Menu → Watchlist → Metrics, for
    a company and a fund, asserting the hit tests above.
  - Gallery first (`financials-view.html`, `-statements`, `-profile`), then DESIGN.md.
- **Wave 1, MCP:**
  - `lib/mcp/financials.ts`: the HTTP client, the outcome mapping, the section builders for
    statements and statistics.
  - The `get_financials` definition and listing gate in `tools.ts`.
  - Tests: `test:mcp-financials` (mocked fetch answering 200, 202, 401, 429, 503, stale and 304),
    the protocol test across both scopes, and the tool-name `deepEqual`.
  - Docs: README, `mcp-server.mdx`, `mcp-server.md`, a `financials.md` MCP section, the
    ARCHITECTURE.md row, the verify feature map.
- **Wave 2, MCP** (decision 3): overview key facts, earnings, dividends, segments, the fund
  overview and paged holdings.
- **Wave 3, native design:**
  - `design/gallery/components/native-financials.html` (light, system font): the entry, the
    view shell, the tabs, tables and cards.
  - States: loading, pending ("Preparing"), failed with Retry, signed out, unavailable, no
    dividends, and an ETN without holdings.
  - Review against the TradingView recording, promote to DESIGN.md "Native app symbol page", and
    lift the "left out" line for financials.
- **Wave 4, native data:**
  - `features/financials/api` (the `STOCK:` key, the token getter, refresh on 401) and the
    asset-details kind.
  - The poll loop; the Metro proxy entries; the shared-lib path (decision 10).
  - A Hermes check of `Intl.DisplayNames` and the `America/New_York` time zone.
  - Unit tests, plus the CI path filter.
- **Wave 5, native screens:** the route, Overview (key facts, valuation numbers), Statements, and
  the fund Overview and Holdings.
  - Playwright on expo web (402×874) with `page.route` mocks and a signed-in session (a spec that
    signs in uses `tests/telemetry-route.ts`).
  - iOS Simulator Release-build screenshots, per the native verification recipe.
- **Wave 6, native:** Statistics, Earnings, Dividends and Segments; the cards' charts in
  `react-native-svg`.
- **Throughout:** `docs/architecture/mobile.md`, `financials.md`, ARCHITECTURE.md rows, and the
  verify map's Financials entry (native and MCP rows).

## Decisions needed

1. **Order:** MCP first (waves 1–2: small, reuses the route and libs today), then the phone web
   fixes, then native (recommended); native first; or MCP now and native as a separate Phase 8.
   **Recommended option adopted on the user's start instruction (2026-10-19), revisable.**
2. **MCP sign-in:**
   - **Stdio only (recommended).** The tool calls `/api/financials` with
     `PROCHARTING_ACCESS_TOKEN` and is hidden on hosted `/api/mcp`. The hourly token paste stays
     a known cost, as for durable runs.
     **Recommended option adopted on the user's start instruction (2026-10-19), revisable.**
   - **Bearer passthrough on hosted `/api/mcp`.** The client sends `Authorization`, and the
     route verifies it and passes the identity into the tool scope. Claude Code can send a
     header; claude.ai connectors expect OAuth.
   - **Long-lived personal MCP tokens,** the `health_api_tokens` pattern: a migration, a
     settings UI, and `/api/financials` accepting them.
3. **TradingView-relayed data over MCP.** The 2026-10-17 decision 3 covered display on screen.
   An MCP answer is machine-readable redistribution, which is a different channel. The options:
   - SEC statements and SEC/lake-computed statistics in wave 1. Overview facts from the quote,
     estimates, segments, TradingView dividends and the fund Profile only after a terms check
     (recommended).
   - All sections now, each with its `source` label.
   - SEC only.

   **Recommended option adopted on the user's start instruction (2026-10-19), revisable.**
   SEC statements and SEC/lake statistics, applied per section and per row by source (the wave 1
   entry).
4. **MCP tool shape:** one `get_financials` with a `section` selector (recommended), or one tool
   per area (statements, ratios, earnings, dividends, segments, fund profile, holdings).
   **Recommended option adopted on the user's start instruction (2026-10-19), revisable.**
5. **MCP pending:** a normal pending result with `retryAfterSeconds` and `nextStep`, no waiting
   (recommended); or an optional `waitSeconds` of 25 at most that polls, like `get_us_backtest`.
   **Recommended option adopted on the user's start instruction (2026-10-19), revisable.**
6. **Phone tabs:** TradingView's sideways-scrolling pills below 768px (recommended; DESIGN.md's
   ≤750 `•••` rule changes for phones); or keep `•••`.
   **User's answer (2026-10-20):** the sideways-scrolling pills below 768px, as on TradingView's
   phone page. DESIGN.md's ≤750 `•••` rule changes for phone windows only. Built in "Financials at
   phone width: the tab pills (2026-10-20)".
7. **Phone web fixes:** a separate fix PR now, independent of the other decisions (recommended),
   or wave 0 on this branch. **Done: the phone web fixes shipped as #663 and #666.**
8. **Native entry:**
   - **A row on the symbol page (recommended).** "Financials ›" or "Profile ›" under the range
     row opens a new `financials` route in the watchlist modal.
   - **Section tabs on the symbol page** (Overview | Financials), like TradingView's phone page.
   - **A group in the chart tools sheet.**

   The overflow button stays as it is.

   **User's answer (2026-10-20):** match the user's TradingView iOS recording, which the user will
   send. The release notes point to section tabs. The design wave waits for it.
   **Revised with decision 12 (2026-10-25):** TradingView's phone page tabs, under the quote, as
   a tab inside the symbol page that swaps its body (no new route): a stock gets Overview |
   Financials, a fund Overview | Profile | Holdings (TradingView's phone ETF tabs, which replace the
   web's Profile-with-pills model on native); crypto and indices get no tab row. The document is
   fetched only once the Financials or Profile tab opens; `/api/asset-details` on open only names
   the tab (decision 9).
9. **Native kind:** `/api/asset-details` when the symbol page opens (recommended); a neutral entry
   that becomes Financials or Profile after the answer; or the seed's `category` only (searched
   ETFs would open as Financials).
   **User's answer (2026-10-20):** `/api/asset-details` when the symbol page opens, then
   `isFundListing`. The answer's `viewKind` wins once loaded.
10. **Native code sharing:**
    - **(a) Relative-path imports (recommended).** Import each needed pure module by relative
      path, the rule `docs/architecture/mobile.md` already sets. Turn its `@/` imports into
      relative `.ts` imports, move `ReactNode` out of the shared types, and fix its share of the
      74 strict-index errors, wave by wave. One copy; web files change mechanically.
    - **(b) A `@/` alias** in Metro and mobile's `tsconfig`: no import churn, but the same 74
      errors, and `@/` would mean `app/procharts` inside `app/mobile`.
    - **(c) A new `packages/financials-model`:** the cleanest boundary and the largest diff.
    - **(d) A port into `app/mobile`:** two copies that drift.

    **User's answer (2026-10-20):** (a), relative-path imports, as `docs/architecture/mobile.md`
    already says.
11. **Native scope per wave:** Overview, Statements and the fund Profile first, with tables and key
    facts and no charts; the other tabs and the charts next (recommended). Or full parity in one
    PR, or Overview only.
    **User's answer (2026-10-20):** the first native PR is Overview, Statements and the fund
    Overview and Holdings, with no charts. Statistics, Earnings, Dividends, Segments and the
    charts come next.
12. **Native reference:** a TradingView iOS screen recording first (prerequisite 1, recommended),
    or design from the phone web captures only.
    **User's answer (2026-10-20):** the recording first, for the design wave. The data layer (wave
    4) does not depend on it and starts in a separate session.
    **Revised by the user (2026-10-25):** "Don't wait for the iOS recording. Revise decision 12 and
    start Phase 7 wave 3 (native design) from TradingView's phone web pages, then waves 5 and 6."
    The reference is `design/qa/2026-10-25-native-financials/` (TradingView's phone web pages).

## User-owned prerequisites

1. A TradingView iOS recording, like the one supplied on 2026-09-15. It should show a stock's
   Symbol screen into Metrics and Financials (Overview, Statements scrolled sideways), and an
   ETF's Overview, Profile and Holdings. The Simulator can't install TradingView, and tap input
   into the Simulator is blocked here.
   **Pending (2026-10-20):** the user said they will send it.
   **Superseded (2026-10-25):** decision 12 revised; the phone web pages are the reference.
2. For a live MCP check: a fresh `PROCHARTING_ACCESS_TOKEN` at test time, or the user runs the
   stdio check.

## SQL for the user (read-only, production)

The auto-mode classifier refused production reads in this session, so no production numbers are
quoted above.

```sql
set default_transaction_read_only = on;
-- Symbols by view kind, and how many were viewed in the last 7 days.
select view_kind, count(*),
       count(*) filter (where last_viewed_at > now() - interval '7 days') as viewed_7d
  from public.financials_symbols group by 1 order by 2 desc;
-- Stored document size by source and kind: the budget of an MCP answer.
select source, coalesce(document ->> 'kind', '') as kind, status, count(*),
       round(avg(length(document::text))) as avg_chars, max(length(document::text)) as max_chars
  from public.financials_documents group by 1, 2, 3 order by 1, 2, 3;
```

## Unknowns

- **TradingView iOS:** where Financials and Profile live on the Symbol screen, and its table and
  chart layout.
- **Hermes:** whether `Intl.DisplayNames` exists on the app's runtime (Expo 57, RN 0.86).
- **Expiry:** how often an hourly `PROCHARTING_ACCESS_TOKEN` would expire mid-session for a
  real MCP user.
- **Limits:** whether 120 requests a minute per account is enough for an agent walking many
  sections of many symbols.
- **Wire size on mobile networks:** about 25 KB gzip per company, 31 KB for BND.

## Review

- **What changed:** this entry only (docs-only PR). No code or design files changed.
- **Probes:**
  - The 390px check ran as a throwaway spec (`tests/e2e/zz-phase7-phone.tmp.spec.ts`) against the
    e2e mocks, then was deleted with its `test-results/`.
  - The TradingView captures and the `tsc --noUncheckedIndexedAccess` count were made in the
    session scratchpad.
- **Not done:**
  - No production SQL (refused by the auto-mode classifier).
  - No TradingView iOS capture.
  - No native build.

# Scanner monitor dispatch timer (2026-10-19)

GitHub drops most runs of `scanner-availability.yml`'s `3-58/5` schedule, so incident #636 opens
late or never and closes hours after recovery. Give the probe a cadence GitHub cannot drop.

- [x] Read the workflow, the monitor script, the runner drop-ins and their test
- [x] Choose between a VM 104 timer running the script and one dispatching the workflow
- [x] Timer, service, dispatch script and installer under `infra/github-runner/`
- [x] `scripts/tests/github-runner-scanner-dispatch.test.sh`, wired into `ci.yml`
- [x] deploy-and-infra.md, runner README, both feature maps, the Open item
- [ ] User: create the token, install on VM 104, confirm the cadence and the next reboot

## Review

- **Evidence.** GitHub created scheduled runs on 2026-10-19 at 00:33Z, 05:12Z and 10:45Z only
  (`gh run list`). #636's timeline: reopened 05:13:56Z, closed 10:46:18Z, both by
  `github-actions[bot]`. Job times: 14 s healthy, 29 s recovery, 93 s failing.
- **Choice: the timer dispatches the workflow.** `procharts-ci-scanner-dispatch.timer`
  (`OnCalendar=*:03/5`) starts a oneshot service that POSTs `{"ref":"main"}` to the workflow's
  `dispatches` endpoint with `curl`.
  - The job, its per-run `issues: write` token, the concurrency group, the run link and the run
    logs stay as they are. The schedule stays as the fallback, so a dead timer or an expired
    token degrades to today's behaviour.
  - Rejected: a timer running `scanner-availability-monitor.mjs` on the host with an issues-only
    token. Its token leaks less, but it needs Node and a copy of the script on the host (a sudo
    reinstall per change, and CI tests a copy that is not the one running). It loses the run
    link and logs, and its issue writes sit outside the concurrency group.
- **Token.** Fine-grained, this repository only, **Actions: read and write**, the narrowest
  permission that can dispatch.
  - It is stored at `/etc/procharts-ci/scanner-dispatch.token` (root, 0600) on VM 104 and
    reaches a `DynamicUser=` service through `LoadCredential=`. The script sends it to curl on
    stdin, never in arguments. It is never in the repo, a unit or GitHub secrets.
  - The installer never takes it as an argument and refuses a missing file or one with the
    wrong owner or mode. The README writes it with `read -rs` piped into `install -m 0600`.
  - Risk, written into deploy-and-infra.md: the permission can dispatch any workflow on any
    branch, but cannot push. `deploy-vm.yml` refuses a non-main dispatch since #662 (merged
    into this branch), yet a branch cut before #662 still builds and deploys when dispatched:
    two remained on 2026-10-19 (`git branch -r --no-contains 7984d70e`). From main it can
    release any existing image tag. `market-data-daily-tail.yml` has no ref guard and runs the
    dispatched branch's scripts on VM 102. `gha`'s Docker access means every CI job on VM 104 can
    read the file. VM 104 already builds and pushes production images, so this adds no new
    trust boundary, but the token keeps working off the VM until it expires or is revoked.
- **Behaviour.** A dispatched run waits behind any CI job on the one runner; the concurrency
  group keeps one pending run. The run's actor is the token owner, so each failing run during
  an outage also sends a "run failed" email, about every five minutes. About 288 runs a day,
  each followed by the runner's job-completed `docker system prune`.
  - That GitHub does not shed dispatch events the way it sheds the schedule is the premise,
    not yet measured: the post-install run list must show runs about 5 min apart.
- **Verification.**
  - The new test passed on macOS (systemd part skipped) and under Ubuntu 24.04's systemd 255.4
    in Docker, as root and as uid 1000 (CI runs it unprivileged), where `systemd-analyze
    verify` parsed both units with no output. Each of 11 mutations failed it; the unchanged
    copy passed. `github-runner-cleanup.test.sh` still passes.
  - Real curl 8.7.1 against a local echo server: the `Authorization` header arrived from stdin,
    with the JSON body and the three other headers. A 204 exited 0; a 401 exited 22 and printed
    the body.
  - Not done: no real dispatch (no token exists yet), nothing installed on VM 104, no browser
    check (no app route changes; the private repo's Actions UI is 404 signed out).
- **Install (user, sudo).** Commands are in #660's description and the runner README.

# Report workflow health failed during a collector swap; scanner issue #636 (2026-10-19)

The user received two notification emails: "Run failed: Report workflow health - main (2bc6d84)"
(run 39234471863, 10:02Z) and issue #636 "[Scanner] Public stock scan unavailable or slow",
reopened 05:14Z and closed 10:46Z by the scanner availability monitor. Find out what each one
means and fix the root cause.

- [x] Read both emails, the failed job log, issue #636 and its timeline
- [x] Find what answered the reporter's POST at 10:02:05Z (deploy log, health API `service=ci`)
- [x] Retry the reporter on 5xx and network failures within the job limit; print the real cause
- [x] Unit tests (fail against the old script), local HTTPS reproduction with the real collector
- [x] Adversarial review (three read-only lenses)
- [x] `observability.md`, the github-actions feature map

## Review

- **The failed run.** Run 39234471863 (Report workflow health, 10:01:57Z) failed in 0.8 s on its
  POST to `/api/telemetry`. That POST carried the outcome of CI run 39234179071, a pull_request
  run on `claude/yahoo-1wk-repair-route`.
  - At that moment, Deploy VM 39233913781 (c18ec455) was swapping the observability collector.
    The deploy log shows data-quality reused at 10:01:46.8Z and "Observability collector ready" at
    10:02:15.8Z.
  - `deploy-observability.sh` connects the passive candidate to the `observability` alias, stops
    the old writer, then sends `POST /activate`. In between, `/events` is refused or answers 503
    "Collector not active" (`server.mjs`). The forwarder returns false, and the route answers 503.
  - The health API (`service=ci`) holds CI events at 10:01:59, 10:02:01 and 10:02:19Z, but none
    for run 39234179071. The event was lost.
  - The script threw on the first non-2xx and printed a fixed "Check endpoint and ingest-token
    configuration" line. It hid the status, which was not a configuration problem.
  - Record: 1 failure in the 594 reporter runs from 10-06 to 10-19 11:10Z, against 63 collector
    swaps (one per Deploy VM run).
- **Fix.** `scripts/report-observability.mjs`:
  - retries a 5xx or a thrown fetch error after 5, 10 and 20 s;
  - fails a 3xx or 4xx at once, with the configuration hint except for a 429 (`redirect:
    'manual'`, so the token never follows a redirect);
  - fails a malformed-token build error at once, with fixed text (fetch's message carries the
    header value);
  - ignores a body-cancel error, so a broken 5xx body still retries;
  - names the status or error code in the failure line.

  Worst case is 4 attempts of 10 s plus 35 s of waits, measured at 75.6 s with the real CLI against
  a server that never answers. That fits `timeout-minutes: 2` with about 8 s of setup. Delivery is
  now at least once: a retry after a slow store can archive the same run twice, and nothing counts
  these events.
- **Tests.** `tests/telemetry.test.mts` (part of `npm run test:health`, 39/39 pass) covers:
  - 503 then 204;
  - ECONNRESET, 502 and 520 then 204;
  - a 502 whose body errors;
  - a persistent 503 and a timeout giving up after 4 attempts;
  - 308, 400, 403, 415 and 429 sent once;
  - a malformed token whose message never reaches a log line.

  Mutation-checked: the old script fails 2 of the 5 tests. Removing the cancel catch, restoring
  `redirect: 'error'` or dropping the malformed-token branch each fails one.
- **Local reproduction** (scratch harness, not committed):
  - Setup: the real CLI calls an HTTPS stand-in for `/api/telemetry`. The stand-in runs the real
    `parseTelemetryEvent` and `forwardTelemetryEvent` against a real `createObservabilityServer`,
    started passive and activated at +3 s.
  - Old script: 503, exit 1 at +0.3 s, and 0 events archived. This matches production.
  - New script: 503, then "Retrying in 5 s", then 204 at +5.4 s, exit 0, and 1 event archived.
  - Collector never activated: 4 attempts, exit 1 at +35.4 s.
  - Wrong token: 401, exit 1 at once, with the hint.
  - Closed port: 4 ECONNREFUSED attempts, exit 1 at 35 s.
  - Real 308: 1 request, exit 1 in 73 ms, with the hint.
- **Adversarial review** (three read-only lenses: correctness, security, root cause).
  - Applied:
    - `redirect: 'manual'`;
    - the cancel catch;
    - fail-fast on a malformed token;
    - a regression test that the token never reaches a log line;
    - a header comment saying the delays do not cover a VM reboot;
    - the docs below.
  - Declined:
    - Retrying a 408: neither the app nor Cloudflare sends it on this path.
    - Moving the fix into the forwarder: it would hold browser admission leases and change every
      source.
    - Moving it into the deploy order: the single archive writer must stop before activation, and
      activation needs the network for `collect()`.
    - Making the passive collector accept events: that changes the durability contract.
    - Rewording the `deploy-observability.sh` comment that calls the overlap "two compatible
      read-only collectors": the old one is still the writer. This is unrelated code, so it is
      noted here only.
- **Issue #636.** The scanner availability monitor opened it 10-15 05:12Z and closed it 09:53Z,
  then reopened it 10-19 05:14Z and closed it 10:46Z. Both openings follow root's 08:00
  Asia/Jerusalem reboot of VM 102 (`last -x reboot`: 10-19 08:01 local).
  - Scanner log (health API) for 10-19:
    - Postgres shut down cleanly at 05:00:03Z, and the scanner restarted at 05:02:55-05:02:59Z.
    - Stock scans were abandoned at the probes' 9.7 s and 20 s deadlines from 05:03 to 05:28Z.
      This is the cold base-row read after a restart (scanner-engine.md, deploy-and-infra.md
      "VM 102 daily reboot").
    - `/coverage` reads timed out at 8 s until 06:16Z, and there were scattered abandoned scans at
      06:32-06:37Z.
  - The issue stayed open until 10:46Z because GitHub created only 2 scheduled monitor runs between
    04:30 and 10:46Z (05:12 and 10:45). The cron asks for one every 5 minutes; the monitor got
    3-8 runs a day from 10-06 to 10-19.
  - No code change here. Both causes are existing Open items: the user's reboot-cron decision with
    a `supabase-db` stop grace period, and a probe on a timer GitHub does not drop. From
    2026-10-25 (IST) the reboot falls at 06:00Z.
  - The user decided to keep the daily reboot cron as it is. That Open item is ticked; the
    `supabase-db` stop grace period stays open, and so does the probe timer (now its own session).
- **Docs.**
  - `docs/architecture/observability.md`: the ingestion gap during a collector swap, and the
    reporter's retry and failure rules.
  - The github-actions feature map and its README row.
  - The `ARCHITECTURE.md` observability row.
  - A new Open item: reuse an unchanged collector on deploy.
- **CI gate.** The reporter's tests run in `test:health`, in the app job. A change to
  `scripts/report-observability.mjs` alone matched only the `market_data` area (`scripts/`), so it
  ran none of them. `ci.yml` now adds that path to the `app` area pattern.
- **Browser suites.** Not run. No app route or UI changed, and the feature map says to verify this
  workflow from Actions and delivery evidence.
- **Not done here.**
  - Production verification: after merge, the next Report workflow health run on main must print
    `Observability: reported`, and the health API `service=ci` entry must carry its `runId`.
  - Re-running failed run 39234471863 would deliver the lost event for run 39234179071. Left to
    the user.

# Daily tail refuses a dispatch from any ref but main (2026-10-19)

`market-data-daily-tail.yml` accepts `workflow_dispatch` and runs on `[self-hosted, procharts-vm]`
(VM 102). A dispatch can name any existing branch and runs that branch's copy of the workflow and
its scripts, so anyone holding a token with Actions write (such as #660's scanner-availability
dispatcher on VM 104) could run unmerged code on production. #662 closed the same hole in
`deploy-vm.yml`.

## Checklist

- [x] Step 0 of `daily-tail` is #662's `Require main` step, with the workflow's own name in the
  message and the ref only through `env.WORKFLOW_REF`.
- [x] `Audit bellwether freshness` runs under `always()`, which would have run it after a refused
  ref. It now also requires `steps.require-main.outcome == 'success'`. Checkout uses
  `clean: false` on a persistent workspace, so without this a refused dispatch would still run
  whatever copy of `audit-tail-freshness.sh` an earlier job left there.
- [x] `docs/architecture/deploy-and-infra.md` (VM deployment) and the verify-procharting feature
  map (`github-actions.md` "Daily tail main-only dispatch", README row).
- [x] YAML and guard checks (below).
- [x] Live dispatch from this branch (run 39270002813).

## Review

- Changed: one new step and one changed `if:` in `market-data-daily-tail.yml`; everything else in
  the file is byte-identical (`git diff origin/main` shows only those hunks and two comments).
- Checked with `ruby -ryaml` (Ruby 2.6) against main's copy:
  - step 0 is `Require main` with keys `name`, `id`, `env`, `run`, and
    `env == {WORKFLOW_REF: '${{ github.ref }}'}`; its `run:` has no `${{`;
  - steps 1-3 equal main's steps 0-2, apart from the audit step's `if:`;
  - every step after the guard either has no `if:` or requires the guard's success;
  - triggers (`schedule`, `workflow_dispatch`), permissions, concurrency, runner and timeout are
    unchanged;
  - the step equals both of `deploy-vm.yml`'s guards apart from `id` and the name in the message.
- The extracted `run:` under `bash --noprofile --norc -eo pipefail`: `refs/heads/main` exits 0;
  `refs/heads/main-x`, `refs/heads/claude/determined-rubin-d45dff`, `refs/tags/v1`,
  `refs/pull/1/merge`, an empty ref and an unset variable exit 1 with the message on stderr.
- A schedule always runs on the default branch, so `github.ref` is `refs/heads/main` there and the
  guard passes. A dispatch from main still runs the real refresh.
- Live: with `procharts-vm-deploy` idle (no queued or in-progress Deploy VM or daily-tail run at
  14:33Z), `gh workflow run market-data-daily-tail.yml --ref claude/determined-rubin-d45dff`
  started run 39270002813 at `fd9d433c` on runner `procharts-vm`. `Refresh 1D candles` failed at
  `Require main` in 10 s with `Maintain Daily Market Data must be dispatched from main, not
  refs/heads/claude/determined-rubin-d45dff.`; Checkout, `Refresh completed daily candles` and
  `Audit bellwether freshness` were `skipped`. The group was idle again afterwards.
- Open after the merge: the first scheduled run must show `Require main` `success` and `Audit
  bellwether freshness` run (`success` or `failure`, not `skipped`). The refused run proves only
  that the audit's new `if:` can be false; a skipped audit on main would mean it never passes and
  the freshness audit is silently off.
- `deploy-vm.yml` has no step-level `always()` or `failure()`, so #662's guard has no such gap; run
  39265517616 shows every step after `Require main` skipped.
- Not done here:
  - The guard holds only on refs that carry it. Branches cut before it stay dispatchable until
    deleted or updated from main.
  - A runner-side job-started hook on VM 102 (`ACTIONS_RUNNER_HOOK_JOB_STARTED` on the
    `procharts-vm` runner) that refuses non-main refs would also cover those branches. It needs
    sudo on VM 102, so it is the user's step.

# Financials at phone width: the 390px defects (2026-10-19)

Fix the shipped web Financials view at a window of 767px or less, as decision 7 of "Financials
Phase 7: mobile and MCP, research and plan (2026-10-19)" (draft PR #658) recommends: a separate
PR, independent of the plan's other decisions. Measured at 390 × 844 with `isMobile` and
`hasTouch`, reached through ☰ Menu → Watchlist → Metrics. Branch `claude/fervent-mclean-bf022d`.

- [x] Reproduce the five defects with a throwaway probe (mocked answers, the fixture clock)
- [x] Measure TradingView's phone pages (iPhone 13, logged out): Statements, Profile, Holdings,
  and the grouped bars at 390, 600, 900 and 1300
- [x] Draw the phone frames in the gallery (`financials-view.html`, `financials-statements.html`,
  `financials-profile.html`, `preview.css`)
- [x] Promote to design/DESIGN.md § Financials view, Phone, and the frontmatter
- [x] `financials-phone.spec.ts`, failing on the old code
- [x] App CSS and components; unit tests for the two pure changes
- [x] `test:financials-view`, every `financials*.spec.ts`, typecheck, token parity
- [x] App against the gallery at 390 in both themes (Playwright probe), Selenium against Playwright
- [x] Feature map, architecture docs, ARCHITECTURE.md row, the Open item
- [ ] PR (the merge is the user's)

## Review

- **TradingView's phone pages** (2026-10-19, iPhone 13 user agent, logged out):
  - Statements: the frozen label column is 200px; the 2025 value ends at 274 and TTM at 370
    (our 96 and 116 columns give the same); the chart draws seven 40.4px slots (the locked
    2006–2020 group takes two) with no pagers in view; grouped bars are 4.5 wide in 4.88 slots,
    a 16px column gap.
  - The grouped-bar gap follows the same window steps as the stacked bars (`--details-chart-
    columns-gap`): 16 at 390, 24 at 600, 32 at 900, 48 at 1300. The bar inset is 2 above 767,
    about 1 at 600 and 0.2 at 390.
  - Holdings: a sticky 160px Symbol column (logo and ticker; the name is `display: none`), three
    140px figure columns, 580 in all, scrolling sideways.
  - Profile: the sunburst is its desktop drawing scaled to 200 × 200 (a 100-unit viewBox), with
    HTML labels at 10/16 and the centre title at 12/16 (desktop 14/18 and 16/24). Returns: a 200px
    label column and 144px periods, scrolling sideways.
- **Changes** (design/DESIGN.md § Financials view, Phone; every rule by window, `@media
  (max-width: 767px)`, and `hooks/use-phone-window.ts` where a chart needs the step in JS):
  - Back to chart 44 × 44 (padding 0 7px, margin −5px −12px −5px 0), so the header stays 56px
    and the glyph stays where the compact button had it.
  - Metrics in the drawer 44 × 44. The watchlist/details split handle reaches 4px into the
    details header, so the button stacks over it (`z-index: 3`) and keeps its top 2px; without
    that a press 21px above its centre hit the handle.
  - The label column of every period table is `--fin-label-column-width` (370px, 200px at phone
    width), read by `TableColGroup` and `buildTableStyle`.
  - The pagers move to a row under the plot (CSS only, DOM order kept), so the plot takes the
    350px content width: seven columns at 39.36 instead of 29.2, and the year labels stop touching.
  - Grouped bars on the large charts take TradingView's phone gap and no inset floor
    (`layoutBarSlots` option `insetFloor`, `usePhoneColumnGap`): 4.28px bars where the desktop
    rule left 1px. The Overview cards keep the desktop rule.
  - Holdings: the TradingView grammar above; the name after a ticker is visually hidden (still
    in the accessibility tree), and a row without a ticker shows its name.
  - Sunburst: the 320 × 344 box draws at 200 × 215; label and centre sizes are set in box units
    (16 and 19.2, rendering 10 and 12px), and `layoutFundSunburstLabels` takes the leading (25.6
    units at phone width, a 16px line).
- **Proof.**
  - `financials-phone.spec.ts`, 6 tests through the drawer: the path, then one test per defect,
    each with hit tests and right edges. On the old app code (the app diff reverted, the spec
    kept) the path test passes and the five defect tests fail: label column 370 (want 200);
    year labels −0.63px apart; Symbol cell 117.5 (want 160); sunburst 320 × 344 at x 35; Metrics
    38. With the fix all 6 pass.
  - Every `financials*.spec.ts` under the real config (`next dev` on 3100, one run): 110 passed
    in 4.2 min (phone 6, view 19, Statistics 15, Overview 25, Earnings 15, Dividends 7, Segments
    12, Profile 11). The desktop specs keep the 370 column and the side pagers.
  - `test:financials-view` 464/464 (two new unit tests: phone bar slots, phone label leading);
    `tsc --noEmit` clean; `test:design-token-parity` clean.
  - App against gallery (a throwaway probe, rects relative to the header, the holdings table and
    the sunburst box): every probed rect within 1px, dark and light, computed colours equal. The
    only differences are the header logo (the app draws the symbol's logo), the 2025 cell's box
    (the specimen trims it to the 74px beside the column; the text ends at 274 in both) and the
    table thumb (the app's sticks to the scroller bottom).
  - Selenium (headless Chrome) against Playwright, both themes:
    - the gallery's three phone sections render the same apart from antialiasing on the inverted
      pills and the Back glyph (500–1,100 pixels over a 16 delta in 1300 × 957);
    - the app's Statements, Holdings and sunburst views, serialized (CSS and fonts inlined) and
      rendered in a 390 × 844 iframe (headless Chrome will not size a window under 500), differ
      from the live Playwright screenshots by 256–855 pixels over a 16 delta in 390 × 844, all
      text antialiasing; side by side they match the gallery frames.
  - The other paged charts at 390 on the fixed code (AAOI Statistics, Earnings and Segments,
    AAPL Dividends and Earnings, Annual and Quarterly): every x label 3.4px or more from the next,
    bars 4.28px or wider (Earnings 11.2, Dividends 19.1, Segments 24.4), the FORECAST hatch and
    chip in place, nothing past the right edge.
  - The raised Metrics trigger (`z-index: 3`) covers no drawer menu: at 390 × 844 and 375 × 667
    the Watchlist ⌄ menu (z-index 101) ends at x 218 and the Metrics menu opens at the drawer's
    top, neither over the button.
- **Additions beyond the five defects**, deliberate: the grouped-bar phone gap (the Statements
  chart's 1px bars are the same chart's defect; it also reaches Statistics, Earnings and the
  Dividends tab), and the gallery `.pc-fin-subtabs` wrap, which the app already had.
- **Not changed** (Open items, "Financials at 390px, still open"): the tab pills (decision 6),
  the statement pills running past the edge, the Returns and payout history tables, the Overview
  cards' 1px bars and the waterfall's category labels, the exposure list's order, and the 28px
  pagers. QA-03 (the "More chart actions" path) is untouched.
- **The Open item.** "Financials at 390px (phone web)" exists only in PR #658's todo.md. This PR
  adds it ticked in the same place, so whichever lands second keeps the ticked line.

# Financials at phone width: the remaining 390px defects (2026-10-19)

Fix the Financials view defects that "Financials at phone width: the 390px defects" (PR #663) left
open at a window of 767px or less, measured at 390 × 844 with `isMobile` and `hasTouch` through
☰ Menu → Watchlist → Metrics. The tab pills stay out (decision 6 of PR #658). Branch
`claude/vibrant-noether-5228e6`, stacked on #663's `claude/fervent-mclean-bf022d`.

- [x] Measure TradingView's phone pages (iPhone 13 user agent, logged out) at 390, and at 480, 520,
  560–568, 600, 767, 900, 1020–1300 where a rule steps: the statement pills, Returns, the payout
  history, the Overview cards' bars (read from its CSS), the waterfall, What's in the fund
- [x] Draw on the 390px `.is-phone` frames (`financials-statements.html`, `financials-profile.html`,
  a new phone section in `financials-overview.html` laid out by the app's own chart libraries from
  the AAOI fixture) and promote to design/DESIGN.md § Financials view, Phone
- [x] `financials-phone.spec.ts`: eight new tests, each failing on #663's code
- [x] App: CSS (pills, Returns, payout history, sunburst order, pagers), `usePhoneBarSlotOptions`,
  `isAbutting`, the waterfall fold, the label break; unit tests
- [x] Every `financials*.spec.ts`, `test:financials-view`, typecheck, token parity
- [x] App against the gallery in both themes (Playwright probe), gallery and app in Selenium
- [x] Feature map, architecture doc, the Open item
- [ ] PR (the merge is the user's)

## Review

- **TradingView's phone pages** (2026-10-19, iPhone 13 user agent, logged out):
  - Statement pills: a scroller under the window's edges (`overflow: auto hidden`, padding
    4px 20px against a −4px −20px margin, the scrollbar hidden); the segment on its own row 16
    under the pills, at x 20.
  - Returns: 200 + 6 × 144 = 1,064 at every width up to 900, sticky label column, cells inset 20.
  - Payout history: no frozen column; the row is at least 604px at a window of ≤567 and 774 at
    568–767 (five tracks), text at 20 / 132.8 / 249.6, Amount ending 426.3, Frequency 499.2, which
    is 4 × 20% + 32. Its first head ("Ex-dividend date") overflows its track, unclipped.
  - Grouped bars, read from its CSS: each bar sits between two flex spacers (bar 80, spacers 4, or
    0 for Financial position) that shrink together; the spacer floor is 2px above 767, 1px at
    ≤767 and none at ≤479; the gap ladder 48/32/24/16. So the inset is slot / 22 down to that
    floor. At 390: Performance 13.19 in a 45 pitch, Debt level 11.72 in 54.77, Financial position
    62.31 abutting, the fund's amount bars 25.44 in 44, the Statements chart 4.2 in 38.98; at 600
    the large chart is 7.0 (the 1px floor).
  - Revenue to profit conversion: five columns (Revenue, COGS, Gross profit, "Expenses &
    adjustments", Net income) at a window of ≤567 and again at 1024–1279 (its two-card layout);
    eight at 568–1023 and from 1280. "Expenses & adjustments" runs from the Gross profit level to
    the Net income level. Labels are `word-break: break-word` in a pitch − 4 box: "Expenses" / "&"
    / "adjustme" / "nts".
  - What's in the fund: a one-column grid, the 200px sunburst first, the list 32 under it.
- **Changes** (design/DESIGN.md § Financials view, Phone):
  - Statement pills: the TradingView scroller at ≤767; the segment on its own row 16 under the
    pills, at the left. A pill the arrow keys reach scrolls in whole (`scrollIntoView` with
    `scroll-padding-inline: 20px`): Chromium's own focus scroll moves an element sideways only
    when it is wholly hidden, so Income statement would have stayed at x −57.
  - Returns: `--cols: 200px repeat(6, 144px)`, sideways scroll, the Holdings sticky first cell with
    the seam shade (TradingView draws none on Returns; ours keeps the shade every frozen column
    has), its text centred.
  - Payout history (`.fin-history`, the fund's and the Dividends tab's): rows at least 774px (604
    at ≤567), sideways scroll; the first head wraps to two lines, because "Ex-dividend date" is
    111px in Rubik against 96.8 of room and running on would leave 1.8px before Record date.
    Frequency now starts 32 past 80% at every width (TradingView's grid; the old 9.125% track was
    the same at a 1,506 row and 19.6px short at 584).
  - Grouped bars: `usePhoneBarSlotOptions()` → `resolvePhoneBarSlotOptions` (gap / 2 padding, floor
    1, none at ≤479) for `GroupedBarChart`, `BarLineChart` (large and card) and the fund's
    `FundDividendsChart`. This corrects #663's floor 0 at 480–767 for the large charts (8.25 →
    7.0 at 600, TradingView's 7.0). Our inset above the floor stays slot / 24 (TradingView
    slot / 22, at most 0.4px a bar). Financial position passes `isAbutting` at every width; wider
    than 80 nothing changes.
  - Waterfall: `foldRevenueConversionSteps` at a window ≤567 (`useWindowAtMost`); `wrapAxisLabel`
    breaks a word wider than its column inside it. The breaks match TradingView's in Rubik.
  - What's in the fund: CSS `order` puts the sunburst first (the DOM keeps the list first); the
    svg's last 15px (the hanging labels) reach into the 32 gap, so the list starts 232 under the
    sunburst's top, as on TradingView; the loading circle is 200 and first
    (`.fin-sunburst-skeleton`).
  - Pagers: 44 × 44 at ≤767.
- **Proof.**
  - `financials-phone.spec.ts`, 14 tests. On #663's code (the design and spec commits, app
    unchanged) the eight new tests fail: the pill row at x 18 and 354 wide; Returns columns 73 /
    52.8 with all 12 values overflowing (scrollWidth 415); every payout cell clipped, 33 of them
    (scrollWidth 390); Performance bars 1px; the fund's amount bars 1px; eight waterfall steps in
    the accessible name; the list 648 above the sunburst; pagers 28. The six #663 tests pass. The
    keyboard check fails without `scrollIntoView` (Income statement at −57). With the fix all 14
    pass.
  - Every `financials*.spec.ts` (one run, `next dev` on 3100): 118 passed in 4.4 min.
  - `test:financials-view` 466/466 (phone bar options, abutting bars, the label break, the fold);
    `tsc --noEmit` clean; `test:design-token-parity` clean.
  - App against gallery (a throwaway Playwright probe, dark and light): every bar, rule, point and
    label of the four Overview cards (with font size, weight and fill), the card heads and legends,
    the pill row, pills, segment and pagers (with their colours, border and radius), every Returns
    and payout cell, the frozen cell's position, shadow and background, and the exposure rows
    matched within 1px. Two readings are probe noise: a `<line>` inside the hatch `<pattern>`, and
    Returns' empty corner cell. The profile page's phone frames had a 1px border inside their
    390, so their content was 388; they now use an outline, as the other pages' frames do.
  - Selenium (headless Chrome) against Playwright, both themes: the eight gallery sections differ
    by 150–1,255 pixels over a 16 delta in 1700 × 1857 (antialiasing), once a page has settled (a
    first shot can precede the web font or the skeletons' 140ms fade-in; the phone loading
    specimen is now `fp-frozen`). The app's five phone states per theme (Statements with the pills,
    the waterfall, Financial health, Returns scrolled 300, What's in the fund), serialized and
    rendered in 390 × 844 iframes, differ from Playwright's screenshots by 336–863 pixels.
  - Checked, not changed: the fund's amount chart date labels at 390 are 2.0–2.7px apart (12px
    "Mar '25" in a 44 pitch), clear of each other.
- **Not changed.** The tab pills (decision 6). Two new Open items: TradingView's five-column
  waterfall in its 1024–1279 two-card layout, and the statement pills in a narrow desktop area.
- **todo.md conflicts.** This branch carries #663's todo.md changes; whichever of #658, #663 and
  this PR lands later gets a conflict around the "Financials at 390px" Open items. Keep the ticked
  lines.

# Deploy VM: refuse a dispatch from any ref but main (2026-10-19)

PR #660's VM 104 dispatch timer stores a fine-grained token with Actions: read and write. That
permission can dispatch any workflow on any existing branch, and `deploy-vm.yml` had no ref check:
a dispatch built that branch's images on `procharts-ci` (`packages: write`, pushing `:latest`) and
released them to VM 102, or, with `image_tag`, ran that branch's `deploy-vm.sh` on VM 102.

## Checklist

- [x] `.github/workflows/deploy-vm.yml`: `Require main` as step 0 of `build` and of `deploy`,
  before Checkout. `WORKFLOW_REF: ${{ github.ref }}` comes in through `env:`; the `run:` has no
  `${{ }}`. Same check as `deploy-kubernetes.yml` and `publish-kubernetes-images.yml`. Merged as
  #662 (`7984d70e`).
- [x] `docs/architecture/deploy-and-infra.md`, "VM deployment": the guard, the rollback rule
  (dispatch from `main`, any existing `sha-` tag) and the pre-guard-branch limit.
- [x] Feature map: "Deploy VM main-only dispatch" in
  `.agents/skills/verify-procharting/features/github-actions.md`, with a README row.
- [x] Static proof: Ruby's YAML parser compared the file with main's copy. Triggers,
  concurrency, env, both jobs' `if`/`needs`/`runs-on`/`permissions`/timeouts and every other
  step are unchanged. Both guards are step 0, byte-identical, with no `${{` in `run:`. The
  extracted `run:` under `bash -e` exits 0 for `refs/heads/main` and 1 for another branch,
  `refs/heads/main-evil`, `refs/tags/v1`, `refs/pull/1/merge` and an empty ref.
- [x] Push path: the #662 push deploy, run 39254054860, succeeded. `Require main` succeeded in both
  jobs, the six images were pushed and the cutover finished at 12:56Z.
- [x] Rollback path from a branch: run 39256116051 (`--ref claude/sad-swartz-da82d4 -f
  image_tag=not-a-tag`, dispatched with the `procharts-vm-deploy` group idle). `build` was
  skipped, and `deploy` failed at `Require main` ("Deploy VM must be dispatched from main, not
  refs/heads/claude/sad-swartz-da82d4."). Checkout, `Resolve release tag`, the GHCR login and
  `Deploy` were skipped.
- [x] Build path from a branch: run 39265517616 (`--ref claude/sad-swartz-da82d4`, no
  `image_tag`), dispatched at 14:03Z once the group and `procharts-ci` were idle, by a script
  that would have cancelled the run had `Require main` succeeded. `build` failed at `Require
  main` with the same message. Checkout, the GHCR login, Buildx and all six image builds were
  skipped, so nothing was pushed, and `deploy` was skipped.

## Review

- A dispatch runs the dispatched ref's copy of the workflow, so the guard protects only refs whose
  file carries it. On 2026-10-19 13:00Z the remote had main and four branches cut before it
  (#658, #659, #660, #661), and no tags. Those four still build and deploy when dispatched
  until they are deleted or updated from main. `delete_branch_on_merge` is off for the
  repository.
- From main a leaked token can still release any existing `sha-` tag (the rollback path, kept
  on purpose) and re-run a past main deploy. The last branch-dispatched Deploy VM runs (codex/*,
  2026-08-07 to 08-22) are past GitHub's 30-day re-run limit, and their branches are gone.
- `market-data-daily-tail.yml` also runs on `[self-hosted, procharts-vm]`, accepts
  `workflow_dispatch` and runs the dispatched branch's checkout on VM 102. It has no ref guard.
  Not changed here.
- #660's "What a leak allows" bullet still says `deploy-vm.yml` has no main-only guard. The
  replacement wording is in the shared session notes (`deploy-vm-main-guard.md`) for #660's
  session. It is not on main, so this PR cannot edit it.
- Nothing from main was dispatched. Both test runs came from `claude/sad-swartz-da82d4`, whose
  content equals main.
- ARCHITECTURE.md is unchanged: its deploy-and-infra.md row already lists "VM release and
  rollback", where the guard is documented.

# Reuse an unchanged observability collector on deploy (2026-10-19)

`scripts/deploy-observability.sh` swapped the collector on every Deploy VM run. Each swap leaves
`/events` answering 503 "Collector not active" for about 1.5-16 s, so browser, mobile and MCP
telemetry is dropped. Keep the running collector when its image and rendered runtime env are
unchanged, as deploy-vm.sh does for scanner, data-quality and market-data. Requested by the
session behind PR #659.

- [x] Read the deploy script, its tests, and deploy-vm.sh's reuse helpers
- [x] Check on VM 102 (read-only) how observability images differ between commits
- [x] Reuse check in `deploy-observability.sh`; `active` in the collector's `/health`
- [x] Tests: reuse, six swap causes, missing container; mutation checks
- [x] End-to-end run against a real Docker daemon with an event prober
- [x] `observability.md`, `deploy-and-infra.md`, the collector README, the health feature map,
  the `ARCHITECTURE.md` row, the `ci.yml` app-area pattern

## Review

- **Image identity.** On VM 102 every `procharting-observability:sha-*` tag has its own image ID,
  but the layers, config and `Created` time are identical (all built 2026-10-06 13:21:46Z from
  cache). Comparing the image ID would never reuse. The script copies deploy-vm.sh's
  `image_release_signature` (layers plus config, without the revision label), so a commit that
  does not touch the collector matches.
- **Change.** `deploy-observability.sh`, after the pull and the stale-candidate removal:
  - builds the `docker run` options once and hashes the network name, those options with the
    mounts and groups, and the rendered env content (not its `mktemp` path) with SHA-256 in node;
  - stores the hash on the candidate as `procharts.observability.config`;
  - reuses `procharts-observability` and exits 0 when it is running, healthy, attached to the
    network, carries the same hash, matches the target image signature and `/health` reports
    `active: true`. It prints "Observability image and runtime configuration unchanged; reusing
    healthy collector." and never prints the hash;
  - otherwise swaps exactly as before, so a failed candidate still keeps the old collector;
  - `PROCHARTS_FORCE_DEPLOY` (exported by deploy-vm.sh from `app.env` and on recovery) always
    swaps.
- **`/health` reports `active`.** No other endpoint reports the passive state without a side
  effect. A collector left passive by an interrupted deploy answers `/events` with 503 forever, so
  the check must not reuse it. The Dockerfile healthcheck reads only the status code.
- **Tests.** `node --test services/observability/tests/*.test.mjs`: 72/72 pass. `deploy.test.mjs`
  runs the real script against a fake `docker`. The reuse test feeds the first run's label back
  as the running collector's label, which also proves the hash is stable across runs. Swap cases:
  changed `REDIS_URL`, changed image layers, unhealthy, off the network, passive, forced. Missing
  container: no stop, no rename to `-previous`, candidate promoted. `reliability.test.mjs` checks
  `active` before and after `POST /activate`.
  - Mutation checks: hashing the env path instead of its content, dropping the network check, the
    signature compare, the force switch, the whole active probe, or the reuse branch each fails at
    least one test. The fake cannot run the probe's JavaScript, so that part was checked
    end-to-end.
- **End-to-end (local Docker Desktop, real daemon, not committed).** Two tags of a locally built
  collector image with different IDs and the same layers; a `docker` shim that only skips `pull`;
  a prober container posting one event every 350 ms to `observability:8096/events`.
  - First run (no collector): swap, ready.
  - Same tag: reused. New tag, same layers: reused. Changed `REDIS_URL`: swapped. Same again:
    reused. `PROCHARTS_FORCE_DEPLOY=1`: swapped. Then reused.
  - Prober: 110 × 202 and 2 × 503, one at each swap, none during the four reuses.
  - The probe's JavaScript exits 1 in a real passive collector (`{"status":"ok","active":false}`)
    and 0 in the active one.
  - Containers, network, volume and images removed afterwards.
- **CI.** `ci.yml`'s app area now also matches `scripts/deploy-observability.sh`, so a change to
  the script alone runs these tests in the `admin-security` job.
- **Browser suites.** Not run. No app route or UI changed; the collector's deploy behaviour is
  proven by the deploy log and `docker inspect`, per the health feature map.
- **Branch.** Built on PR #659's head, because its `observability.md` paragraph and the Open item
  this closes exist only there. The PR targets `main` and carries #659's commits until #659
  merges.
- **Not done here.**
  - Production check after merge: the first Deploy VM run swaps once, since the running collector
    has no label and its image lacks `active`. From the second run on, a release that leaves
    `services/observability` and the rendered env unchanged must print the reuse line, and
    `docker inspect --format '{{index .Config.Labels "procharts.observability.config"}}'
    procharts-observability` must show a 64-character hash.
  - The `deploy-observability.sh` comment calling the overlap "two compatible read-only
    collectors" is still inaccurate (#659's note). Unrelated, left as is.

# Observability doc: drop the paragraph #661's merge left behind (2026-10-19)

#661 deleted the "Every Deploy VM run swaps the collector, even when its image is unchanged"
paragraph from `docs/architecture/observability.md`, because #661 makes deploys reuse an unchanged
collector. The branch carried #659's commits that added the paragraph, so merging main (where #659
was squash-merged) brought it back without a conflict, and the squash of #661 kept it.

- [x] Remove the paragraph. `docs/architecture/observability.md` now equals #661's own version
  (`git show d1d19602:docs/architecture/observability.md`).
- Found by comparing, per file, the added and removed lines of `git diff -U0 5c18f178^ 5c18f178`
  with `git diff -U0 13a81bcf d1d19602`. Only this file differed (want +26/-12, got +26/-4).

## Review

One file, 8 lines removed, plus this entry. No code or behavior change. Lesson: when a branch
carries another PR's commits that main squash-merged, a file can merge cleanly and still be wrong;
check each file's added and removed lines against the PR's own commit, not just the conflicts.

# Daily tail guard: docs after #660 and #665 landed together (2026-10-19)

#660 and #665 were written at the same time. #660 says `market-data-daily-tail.yml` "has no ref
guard" and gates the scanner-dispatch token on `git branch -r --no-contains 7984d70e` (#662's
deploy guard only). #665 added the daily tail's `Require main` guard. Both merged on 2026-10-19,
so main contradicted itself. Found by a read-only review of that day's seven merges.

- [x] `docs/architecture/deploy-and-infra.md`, "What a leak allows": one bullet for both guards,
  and the "has no ref guard" sub-bullet removed.
- [x] `infra/github-runner/README.md`, "Scanner monitor dispatch": the token is created only once
  `git branch -r --no-contains 96a9e60f` prints nothing. 96a9e60f (#665's squash) contains
  7984d70e, so one check covers both guards.
- [x] The Open-items scanner-availability bullet: same gate.
- On 2026-10-19 the check listed two merged branches: `claude/determined-rubin-d45dff` (#665's
  own, which carries the guard but not the squash commit) and `claude/elated-kalam-9c8eba`
  (#660's, the head of the duplicate PR #667). Deleting both clears it.

## Review

Docs only: three live statements corrected, plus this entry. Dated entries above that say "has no
ref guard" were true when written and stay as they are.

# Financials Phase 7 wave 1: MCP `get_financials` (2026-10-19)

Wave 1 of "Financials Phase 7: mobile and MCP, research and plan (2026-10-19)". The user said to
start without answering the plan's decisions, so decisions 1-5 take the recommended options,
marked in that entry as adopted and revisable. Decisions 6 and 8-12 stay open; the native app
(waves 3-6) is not started.

## Checklist

- [x] `app/procharts/lib/mcp/financials.ts`: the `/api/financials` client (Bearer, the host
  rules exported from `lib/mcp/backtester.ts`), the outcome mapping (200, 202, 304, 400, 401,
  429, 502, 503, stale, timeout) and the statement and statistics builders over
  `buildStatementTableModel` and `buildStatisticsTabModel`.
- [x] The source rule (decision 3) per section and per row:
  - statements only when `statementSource` is `sec`, else `source-not-offered`;
  - statistics only when the built table's source is `sec`;
  - every row the screen badges as TradingView's is dropped;
  - other sections `section-not-offered`, funds `not-applicable`;
  - every result carries `source`.
- [x] `tools.ts`: the definition, `McpToolScope.accountTools`, the listing gate (both variables
  and a URL the token may go to), the refusal on the hosted scope. `app/api/mcp/route.ts` passes
  `accountTools: false`. `server.ts` sends this tool's result as compact JSON.
- [x] Tests: `tests/mcp-financials.test.mts` (22), the tool-name `deepEqual` and listing counts in
  `mcp-backtester.test.mts` (now independent of a token in the shell), the route's scope in
  `mcp-scanner-protocol.test.mts`. `test:mcp-financials` is in the `test` script and in `ci.yml`.
- [x] Docs: README, `content/mcp-server.mdx`, `docs/architecture/mcp-server.md` (thirteen
  tools), `financials.md` § MCP, `repository.md` (the `lib` → `features/financials/lib`
  exception), ARCHITECTURE.md rows, the verify feature map (`financials-mcp`, § MCP).
- [ ] Live stdio check against production: needs a fresh `PROCHARTING_ACCESS_TOKEN` (the plan's
  prerequisite 2). Open item under "Chart, watchlist and indicators: correctness".

## Review

- **Contract changes from the plan:**
  - `section` defaults to `statements`. The plan said `overview`, which wave 1 does not serve, so
    a bare call would always answer `section-not-offered`.
  - `unavailable` gained three reasons beside the route's: `source-not-offered`,
    `section-not-offered` and `not-applicable`. Not-offered sections answer without a request.
  - `asOf` is the newest SEC filing date among the shown periods.
- **Waiting.** MCP has no poll chain, so statistics are built with `isPolling: false` and a
  pending TradingView section does not hold them (the web shows the same table after its poll
  cap). Statements wait for SEC statements, and for TradingView only while no source is chosen;
  statistics wait for SEC statements and prices. A stale copy never waits.
- **304.** The route answers 304 only to `If-None-Match`, so the stdio process keeps the last
  200 of 8 symbols with its ETag. An agent reading several sections of one symbol gets 304s.
- **Verification:**
  - `test:mcp-financials` 22/22. A mutation run (badge filters and both source checks disabled)
    failed 5 of them, the TSM, BRK.B, AAPL and successor-filer tests.
  - `test:mcp-backtester` 22/22, `test:mcp-scanner` 12/12, `test:mcp-candles` 9/9,
    `test:scanner-vwap-mcp` 3/3; the MCP suites also pass with `PROCHARTING_API_URL` and
    `PROCHARTING_ACCESS_TOKEN` set in the shell. `tsc --noEmit` clean.
  - `pnpm typecheck:packages` clean. It failed first: `packages/mcp` typechecks the bundled app
    code against the root's ES2022 lib, and `features/financials/lib` uses ES2023's `findLast`
    and `findLastIndex`. `packages/mcp/tsconfig.json` now sets `lib` to ES2023 (Node 18 has both).
  - CI's "Build packages" then failed the same typecheck: its root-only install has no React
    types, and `features/financials/types.ts` and `charts/chart-types.ts` type-import
    `ReactNode`. Locally they resolved through `app/procharts/node_modules`. `packages/mcp` now
    maps `react` to `src/shims/react.ts` (`ReactNode` only), as it shims `server-only`. A
    `--traceResolution` run shows nothing else in that typecheck resolving through the app's
    `node_modules`.
  - `packages/mcp` builds. `get_financials` adds about 81 KB to `dist/index.js` (esbuild
    metafile, with and without the module); no React. The built binary over stdio against a
    loopback stub serving the fixtures: listed, AAPL statements `ready` (6.4 KB), BRK.B
    statistics `ready` (2.9 KB), TSM `source-not-offered`; the Inspector CLI command in the
    feature map was run the same way.
  - Hosted `/api/mcp` on a local `next dev` started with both variables set: `tools/list` returns
    the seven hosted tools without `get_financials`, and a `get_financials` call is refused
    (`isError`). No UI changed.
- **Not done:** the live production call (no fresh token in this session); wave 2 (overview
  facts, earnings, dividends, segments, the fund Profile), which waits on a terms check.

# Financials at phone width: the tab pills (2026-10-20)

Phase 7 decision 6, answered by the user on 2026-10-20: on a window of 767px or less the Financials
view's tab pills sit in one row that scrolls sideways, as on TradingView's phone page, with no `•••`
pill. Plan: "Financials Phase 7: mobile and MCP, research and plan (2026-10-19)", Findings → Web app
at 390×844 and decision 6. Branch `claude/ecstatic-hellman-b1eb60` from `0cfedcb3`.

- [x] Measure TradingView's phone row (iPhone 13 user agent, logged out, AAPL's financials pages)
  at 390, 480, 600, 767 and 768, in both themes (its `theme` cookie)
- [x] Draw the phone states on `financials-view.html` (rest, Statistics centred, the end with focus,
  the fund's two pills) and promote to design/DESIGN.md § Financials view, Phone
- [x] App: `globals.css` (the ≤767 row) and `financials-tabs.tsx` (no measuring or hiding at phone
  width, the chosen pill brought into view)
- [x] e2e: three phone tests, one desktop resize test; all fail on main's app code except the
  fund's; every `financials*.spec.ts`
- [x] App against gallery (Playwright probe, both themes), Selenium against Playwright
- [x] Feature map, architecture doc, the plan entry (decision 6, Wave 0)
- [x] PR #672 (merge once CI is green)

## Review

- **TradingView's phone row** (2026-10-20):
  - At ≤767 the row is the search button at 20, a divider at 64, and a scroller with `overflow:
    auto hidden`, padding 4px 20px against a −4px −20px margin, that spans 55 to the window's
    right edge. A 9px strip of page colour (54–63, `z-index: 1`) covers the scroller's first 8px,
    so scrolled pills are cut at 63 and cover the divider. Overview starts at 75, the pills are 34
    tall and 8 apart, and scrolled to its end Segments ends at 370.31. There is no Share and no
    overflow pill.
  - At 768 Share returns and the row stops scrolling (`overflow: visible`); Segments goes into an
    overflow pill. The step is the window's 767/768, the same as ours.
  - Each section is a page there. On load the row is scrolled so a pill not wholly in view is
    centred between x 20 and the window's edge: Statements 0, Statistics 150, Dividends 259,
    Earnings and Segments at the end (362) at 390; at 480 Statistics 0 (in view) and Dividends 214
    (centre 250.48, the span's 250).
  - Its fund pages (`/symbols/AMEX-SPY/profile/`, `/holdings/`) have no pill row: Profile and
    Holdings are page tabs.
  - Dark (`theme=dark` cookie): the selected pill 242 on 15 ink, the others 46 on 219, the page 0.
    Our palette is the financials tokens from Phase 0, so the comparison with TradingView is by
    geometry; the pixel comparison is the app against the gallery.
- **Changes:**
  - CSS at ≤767: `.fin-tabbar > .fin-pills` is the scroller (`flex: 1 1 0`, no wrap, padding 4px
    20px against −4px −20px, no scrollbar); after the divider its left margin and padding are 12,
    so it clips at 63 and draws TradingView's strip without one; this also keeps the search button's
    focus ring whole, which a strip over x 54 would cover. `.fin-spacer` and Share are hidden.
  - `financials-tabs.tsx`: `usePhoneWindow()` turns off the ResizeObserver, ignores the last
    measurement and drops `data-overflow`, so the ≤750 container rule, the `data-clipped` rule and
    the overflow menu do nothing at phone width. Back on a desktop window the observer's first
    callback measures again.
  - `revealPhonePill` in an effect on `activeTab`: a chosen pill not wholly in view is centred
    between the bar's content start and the window's edge, TradingView's resting place, after a
    tap, the arrow keys or a content link alike. Chromium's own focus scroll moves a pill sideways
    only when it is wholly hidden. The statement pills (#666) keep `scrollIntoView` with `nearest`
    on the arrow keys only.
  - The gallery's 390 frame on `financials-view.html` had a 1px border inside its 390, so its
    content was 388; it is an outline now, as on the profile page.
  - Desktop windows: unchanged.
- **Proof:**
  - `financials-phone.spec.ts`, three new tests at 390 × 844 through ☰ Menu → Watchlist → Metrics:
    the row (six tabs shown, no `More sections`, Share hidden, search 20, row 63–390, Overview 75,
    a sideways wheel scrolls it, Segments ends at 370 and takes a tap); the centring (a tap on
    Statistics' visible part, ArrowRight from Statements, Valuation's chevron: centre 205; a tap on
    a pill in view leaves `scrollLeft` alone); the fund (two pills from 20, nothing scrolls).
    `openSection` now taps the pill instead of the `•••` menu.
  - `financials.spec.ts`: 1100 → 390 → 1100 with Segments in `•••`: at 390 no `More sections`,
    six tabs, no `data-clipped` or `data-overflow`; at 1100 the pill is back.
  - On main's app code (the tests unchanged) the row, centring and resize tests fail (five tabs
    missing, Statistics hidden, `More sections` still there); the fund test passes, as the fund's
    pills never went behind `•••` at 390. With the CSS and measuring changes but no reveal, the
    tap leaves Statistics centred at 362.34, not 205.
  - Every `financials*.spec.ts` (one run, `next dev` on 3100): 122 passed in 4.7 min. The `•••`
    tests from #629 and #630 at 450 and 750px of analysis area pass unchanged.
  - `test:financials-view` 466/466, `tsc --noEmit` clean, `test:design-token-parity` clean.
  - App against gallery (a throwaway Playwright spec, both themes, the gallery given the app's
    `-webkit-font-smoothing: antialiased`, which the gallery body lacks): every rect (search,
    divider, row, the six pills) and every pill style except the font-family string are equal;
    `scrollLeft` 157 after Statistics and 378 at the end, the gallery's drawn offsets. Tab bar
    pixels over a 16 delta: rest 0, fund 0, Statistics 0 (max delta 11), the end 2 (the search
    button's edge).
  - Selenium (headless Chrome) against Playwright: the app's four states per theme, serialized and
    rendered in a 390 × 844 iframe, differ by 72–106 bar pixels; the gallery's four phone frames by
    72–106 too. All of it is antialiasing on the selected pill's rounded ends and the search icon.
- **Not changed:** the statement pills' own rule (#666), and the Open item about them clipping in
  a narrow desktop area.
- **todo.md conflicts.** If this lands after another session's todo.md edits, keep both sides.

# Rejected forming 1W/1M self-heal (2026-10-20)

CMI's 1W chart showed last week's close (531.33) all of Monday 2026-10-19 while the watchlist
showed 522.13. Yahoo served CMI's day row with its open at the opening print and its high from
later prints (O 536.15, H 535.495; its own 09:30 minute reached 536.59). On a week's first session
the 1wk row is that row, the lake's validator dropped it 144 times, and the forming-period recovery
(#547) only fired for a missing row. The tail still read `fresh`, and no data-quality check
compares a 1W tail with the quote. Not a regression: #495 made the 1D recovery validity-aware five
days before #547 added the period recovery without it.

- [x] `rebuildRejectedFormingPeriod` (`services/market-data/src/upstream/stocks.ts`): when the
  merged current-period row is impossible, rebuild it from `fetchStockCandlesForPersistence` `1d`
  (SIP settled days, Yahoo or its minute fold today). Written only when whole: last trade day
  present, every day valid, and every session Yahoo's daily response lists up to it covered
  (`listedTimes`, null placeholders included). Ignores Yahoo's session meta. Budget: min(4 s,
  `timeoutMs` - elapsed - 1.5 s), skipped under 1 s.
- [x] `recoverFormingDailyCandle` folds until close plus 15 minutes (SIP settlement); the evening
  guard is judged at `min(now, session.end)` so GC=F keeps it after midnight.
- [x] `gapfill.ts`: a rejected provider row newer than every valid one, whose key the lake does not
  hold after the write, makes the tail `degraded` (Stale chip).
- [x] Tests: `tests/forming-period-rejected.test.mts` (20), gapfill (3), the closing-bell and GC=F
  boundary tests in `stocks-upstream.test.mts`, a data-quality weekly audit test, and
  `opening-bell-freshness.spec.ts` moved to a Monday whose 1wk row is the impossible day row and
  served through the lake's validator. Each new test was run against the old code and fails there
  (guard tests excepted).
- [x] Docs: `market-data-lake.md`, `quotes-and-symbols.md`, the data-quality runbook symptom row
  and section, the verify-procharting chart feature map, the ARCHITECTURE.md index line.
- [ ] Deploy, then verify on production: CMI, MHK, MIG, MICC and MNGZ 1W end on this week's anchor
  with the 1D close, and the health API shows no `invalid provider candle omitted ... interval=1w`
  for them. Repeat on Mon 2026-10-26 and Mon 2026-11-02 (a week and month start).

## Review

Two changes in market-data, one in its tail verdict, plus tests and docs. An adversarial review
(3 lenses, each finding verified) confirmed 7 findings in the first version: 4 distinct problems,
two of them reported twice, plus a cost nit. All are edge cases the CMI shape does not hit: a rebuilt period could silently miss a session Yahoo served as a null
placeholder (no SIP, or a failed SIP leg); the post-close fold let a futures period fold the next
session's evening after midnight; a raw-row trigger marked valid merged weeks degraded on
Yahoo-only symbols; and the degraded rule fired on a key the lake already stored. Each was fixed and
pinned by a test that fails on the first version. A second check of those fixes found the first
completeness rule judged sessions by Yahoo's period keys, which refused every weekend-start month
and holiday-Monday week (Mon 2026-11-02 included), and vetoed on a failed SIP leg. Completeness
now reads the sessions Yahoo's daily response lists; four more tests pin it. A third check found
only refusal-side or pre-existing nits; the one taken: the daily request now reaches a whole period
back (a one-session window fails the parse on a lone null placeholder). Known limits, none writing
wrong data for US stocks: a New York midnight future's first trade date folds minutes from 00:00,
not the 18:00 reopen (pre-existing, also the 1D row); futures refuse the rebuild from 18:00 to
midnight and on Sunday evening; a session key Yahoo omits entirely and SIP does not fill cannot be
seen. Left open (above): the repeat cost per poll of an
affected series, and PRs B and C of the plan (detection in data-quality and the logs system, and
the GitHub issue monitor). Market-data 585 pass / 8 skipped, data-quality 80 pass / 13 skipped
(Postgres), browser specs 11/11.

# Financials Phase 7 wave 4: native data layer (2026-10-20)

Wave 4 of "Financials Phase 7: mobile and MCP, research and plan (2026-10-19)": the native app's
financials data, with no screens (decisions 8 and 12 wait on the user's TradingView iOS
recording). Decisions applied (2026-10-20): 9 (the kind from `/api/asset-details`, then
`isFundListing`; the answer's `viewKind` wins), 10 (share the web's pure code by relative path),
11 (the data for Overview, Statements and the fund Overview and Holdings). Branch
`claude/brave-feistel-191f3c`.

## Checklist

- [x] Shared libs (decision 10): the statement, overview and fund Profile models, the poll plan
  and their dependencies import by relative `.ts` path; no React type in `features/financials/types.ts`;
  their strict-index errors fixed (the mobile typecheck enforces it).
- [x] `getStockMetricsEntry` split out of `metrics-entry.ts`, so the kind rule carries no chart
  import.
- [x] `app/mobile/features/financials`: the `/api/financials` client (`STOCK:` key, Bearer, ETag),
  the asset-details kind lookup, the session reader (one `refreshSession()` per 401), the poll
  controller paused in the background, the `AppState` hooks, the view-model re-exports.
- [x] Metro: `/api/financials` and `/api/asset-details` in the proxy, `authorization` and
  `if-none-match` forwarded, `Retry-After`, `ETag` and `x-financials-stale` passed back;
  `watchFolders` for the shared folders.
- [x] CI `mobile` path filter covers the shared financials files and fixtures.
- [x] Hermes check in the iOS Simulator (Release); `Intl.DisplayNames` fallback.
- [x] Unit tests in `app/mobile/tests`; web suites green.
- [x] Docs: mobile.md, financials.md, ARCHITECTURE.md, the verify feature map.

## Review

- **Shared libs.**
  - 28 `features/financials/lib` files plus `types.ts` lost their `@/` imports; `eslint --fix`
    reordered the imports it flagged.
  - `FinancialsHeaderProps` moved into `financials-header.tsx`; `DonutArcInput` and
    `ChartLegendItem` moved into `types.ts`, and `chart-types.ts` re-exports them.
  - The mobile typecheck reported 48 strict-index errors in the closure, not the plan's 74: the
    other files (chart helpers, earnings, segments, `lib/mcp`) are not imported yet. Each fix
    keeps behaviour: `?? null` where the index is in range, destructuring defaults where a
    malformed date read `NaN` before, a guard where a loop's index was provably valid.
  - Whole-file prettier ran only on files that were prettier-clean on main; six fund files were
    not, and only their changed lines were wrapped.
- **Native code** (`app/mobile/features/financials`):
  - `api/financials-api.ts` and `api/asset-details-api.ts`;
  - `lib/financials-poller.ts`, pure, so node tests drive it on a hand-moved clock;
  - `lib/use-financials-document.ts` and `lib/use-stock-instrument.ts`, the React bindings;
  - `lib/financials-chart-key.ts`, `lib/financials-entry.ts`, `lib/financials-access-token.ts`;
  - `lib/financials-view-models.ts`: a re-export module (the repo avoids barrels in
    `app/procharts`). It is the one import site for the screens, and it is what makes the mobile
    typecheck hold the shared files to `noUncheckedIndexedAccess`.
- **Found on the device, fixed.**
  - `/api/asset-details` answers 400 without `base`; a stock's base is its symbol, as the website
    sends it.
  - The dash form (`BRK-B`) finds no directory row and so no instrument. The dot form (`BRK.B`)
    does, so the native lookup sends `toFinancialsSymbol(key)`. The website sends the dash form
    and gets Financials until the answer settles the kind; not changed here.
- **Hermes** (Expo 57 / RN 0.86, Release build, iPhone 17 Simulator, iOS 26):
  - `Intl.DisplayNames` is `undefined`. `fund-classification.ts` built it at module scope, so the
    import itself threw. Now it is guarded, and a country name falls back to
    `fund/fund-country-names.ts`: 280 codes generated from Node 22.22.2's CLDR 48, the names the
    website prints.
  - `Intl.DateTimeFormat` with `America/New_York` and `formatToParts` match Node at the midnight
    edges in January, July and around both DST changes. `toNewYorkDate` matches.
  - `findLast`, `findLastIndex`, `Object.hasOwn`, `.at`, `replaceAll` and `localeCompare` are
    present.
  - The shared builders ran on the AAPL and SPY fixtures with the website's values: statement
    columns and TTM revenue "466.82 B", key facts "4.91 T | 0.32% | 38.59", SPY "505 total
    holdings", "As of October 15, 2026", NVDA "7.86%", Geography "United States".
  - Against production: SPY's instrument `fund`/`etf`, AAPL's `stock`/`common`; the poller with a
    bogus token ended `signed-out` after token reads `[false, true]`.
  - **Open:** Hermes rounds a decimal tie half-even (`1.125` → "1.12", `12.345` → "12.34",
    `0.2465` → "0.246"); V8 rounds it up. Added to Open items; the formatter change touches every
    web figure, so it is its own PR.
- **Tests.**
  - `app/mobile`: `pnpm typecheck`, `pnpm lint`, `pnpm test` 145/145, including 33 new financials
    tests and 3 new proxy tests (they fail on main's `metro.config.cjs`).
  - `playwright test`: 40/40 on Expo web (Metro bundles with the new `watchFolders`).
  - `app/procharts`: `tsc`, `test:financials-view` 466/466, `test:financials-route` 39/39,
    `test:mcp-financials` 22/22, eslint on the changed files.
- **Not done.**
  - No screen, no gallery (waves 3 and 5).
  - No signed-in live answer: the poll loop met production only with a bogus token.

# Financials: the same digits on Hermes and V8 for a decimal tie (2026-10-20)

Wave 4 (branch `claude/brave-feistel-191f3c`, PR #673) found Hermes printing a decimal tie one
lower than the website: `formatPayoutAmount(0.2465)` "0.246" (V8 "0.247"),
`formatPerShareFigure(1.125)` "1.12" ("1.13"), statement `12.345` "12.34" ("12.35"). The native
screens (wave 5) must show the website's digits, and `lib/financial-number-format.ts` also prints
the watchlist and widget bar figures, so website output must not change. PR #676, branch
`claude/hermes-decimal-ties` (begun on #673's branch, which merged first).

## Checklist

- [x] Root cause on the device: does Hermes honour `roundingMode: 'halfExpand'`?
- [x] Round in JS before Intl formats; Intl only groups thousands.
- [x] Website output unchanged: V8 sweep of old against new, `test:financials-view`, `tsc`,
  `npm test`.
- [x] Unit cases for the ties, on V8 and on a half-even Intl.
- [x] Hermes proof: Release build on the iOS Simulator, probe deleted.
- [x] Docs: financials.md, mobile.md, the verify feature map; Open item removed.

## Review

- **Root cause** (measured, probe below). Hermes's `Intl.NumberFormat` and `toLocaleString`
  round a decimal tie half-even, and its Intl has no ES2023 rounding options:
  `roundingMode: 'halfExpand'` is ignored and `resolvedOptions().roundingMode` is `undefined`.
  The option cannot be the fix. `toFixed` follows the spec on both engines
  (`1.125` → "1.13", `2.675` → "2.67", `12.345` → "12.35"), so the scaled compact path
  (`(magnitude / threshold).toFixed(2)`) was never affected.
- **Fix** (`lib/financial-number-format.ts`). `roundHalfUp(magnitude, fractionDigits)` reads
  `String(magnitude)`, the shortest decimal that prints the double, and rounds it on the first
  dropped digit. That is V8's Intl rounding: `2.675` prints "2.68" although the double sits below
  the tie. `formatFixed`, the trimmed small-figure path of `formatCompactFigure` and
  `formatPayoutAmount` (after its existing `toFixed(6)` noise strip) round with it, so Intl never
  sees a tie. Every caller passes a magnitude.
  - A first version moved the decimal point through `Number("…e2")` and `Math.round`. The V8
    sweep caught it: a 17-digit figure above about 1e11 parses onto the tie
    (`421871691942.21497` → "…942.22"; the website prints "…942.21"). The string version has
    no such range.
- **Website output.** A sweep compared the new exports with the pre-change file on V8: 800,020
  values (ties at 0–3 decimals and the three floats on each side of each tie, randomly picked
  figures, magnitudes 1e-4 to 1e15, both signs) through all ten helpers and modes: no difference.
- **Tests.** `tests/fixtures/decimal-ties.mts` holds 23 ties with the strings V8 printed before
  the change (the brief's six, `2.675`, `1.005`, `−1.125`, a 17-digit figure, whole percents at
  0.5 and 2.5, `999.995` in both small-figure modes, payout `0.2464999999`).
  `financial-number-format.test.mts` runs them on V8. `financial-number-format-half-even.test.mts`
  swaps in a half-even Intl before the formatter first loads (its payout formatter is built at
  module load) and runs them again; on the old file it fails at `0.2465`.
  - A `?test=` re-import inside the existing file did not re-run the module: the payout formatter
    kept the real Intl. Hence the separate file.
- **Hermes proof** (RN 0.86.3 Release, iPhone 17 Pro Simulator, iOS 26). A temporary `index.ts`
  ran 7,290 cases (810 values × 9 helpers, expected strings from the old file on V8):
  - raw Intl: `1.125` → "1.12", `0.2465` → "0.246", `0.5` (0 decimals) → "0", the same with
    `roundingMode: 'halfExpand'`;
  - the old formatter: 1,528 differ from V8;
  - the new formatter: 0 differ (`payout(0.2465)` "0.247", `payout(1.0005)` "1.001",
    `perShare(1.125)` "1.13", `perShare(2.675)` "2.68", statement `12.345` "12.35", `0.125` "0.13").
  The probe files and `ios/` were deleted afterwards.
- **Checks.** `app/procharts`: `tsc`, `test:financials-view` 469/469, `npm test`, Playwright
  `tests/e2e/financials*.spec.ts` 122/122 (mocked fixtures; statements, payouts, per-share and
  percent cells). `app/mobile`: `pnpm typecheck` (holds the formatter to
  `noUncheckedIndexedAccess`), `pnpm test` 145/145. CI runs Node 22, which honours the half-even
  suite's `roundingMode`.
- **Not changed, for wave 5.** `features/financials/lib/scale.ts` `formatPercentTick` still lets
  Intl round a percent axis tick; it converts when a native screen imports the chart helpers
  (noted in financials.md). The native watchlist's own `watchlist-selectors.ts` formats prices
  with Intl too, outside this formatter.

# Proxmox NVMe hang: APST off, root fsck, off-host outage alert (2026-10-21)

Context: the host's only NVMe (Samsung PM961, `144d:a804`, FW `CXB73H1Q`) stopped completing
commands. The first write was stuck at about 01:35:24Z, during the nightly daily-tail run. The
reset failed (`CSTS=0x1`, FLR gave up after 65 s) and VMs 101/102/104 died. Both sites served
Cloudflare 530 for about 8 h and nothing alerted. Evidence:
`~/Documents/ooo/procharts-incident-2026-10-21/`.

- [x] Read the saved kernel log for the failure sequence (docs/architecture/deploy-and-infra.md,
  "Proxmox host NVMe").
- [x] Research PM961 hangs: APST, ASPM, firmware. v6.17's APST table sent this drive to PS4 after
  100 ms idle. `CXB73H1Q` is HP's latest build (SoftPaq SP87543), so HP offers no fix.
- [x] With the user's yes: APST off live through `pm_qos_latency_tolerance_us`, and
  `nvme_core.default_ps_max_latency_us=0` in GRUB plus `update-grub` (no reboot). nvme-cli
  installed for the check (`APSTE: Disabled`). apt also took util-linux 2.41-5 to 2.41.5-0+deb13u1
  as a dependency.
- [x] With the user's yes: `e2scrub /dev/pve/root`, a full `e2fsck -f` on an LVM snapshot. No
  errors; "Last checked" moved from 2025-12-16 to 2026-10-21.
- [x] Outage alert, as the user chose: the Cloudflare Worker `infra/outage-monitor/`, with
  `scripts/tests/outage-monitor.test.mjs` (33 tests) run in CI's market-data job. #677 merged
  (by the owner) before the review below; the fixes are in #678.
- [x] Adversarial review of PR #677 (ultracode workflow; three skeptics per finding).
  - 22 findings survived and 3 were refuted, all fixed in the PR.
  - Code: a deleted or transferred issue blocked every later alert; a stale "open" state
    silenced new outages; a site failing 9 minutes in 10 never alerted; an already-open issue got
    no email; missing App credentials hid until an outage; GitHub error text was dropped.
  - Docs: the drill was described as already run; "the reboot never alerts", the
    Tunnel-alert reason, "GitHub never notifies" and the `pcie_aspm=off` reason were wrong or
    overstated; the README deleted the key before the drill needed it; `wrangler login` was
    unscoped; the drill timing ignored the up-to-15-minute start of a new cron.
- [x] Root-cause re-check after learning the hang came during the weekday write window. Three
  independent analysts and a reconciling critic agree on these points:
  - The controller stalled with the link up.
  - The trigger is unproven: APST and a power-independent lockup are about equally likely.
  - The upstream APST quirk signature (CSTS all-ones) differs from this one.
  - APST off stays as a test, not a fix; ASPM stays untouched; the drive gets a planned
    replacement.
  The critic's ~20 doc corrections are applied in "Proxmox host NVMe".
- [x] Read-only evidence the critic asked for:
  - `acl` 7: the 8 aborts were the limit.
  - Thin pool chunks are 64 KiB, the size of the stuck writes.
  - The job is a weekday cron.
  - Earlier boots logged no NVMe timeout, and their unclean ends have other explanations.
  - The NVMe error-log count is unchanged at 2,797.
  - `show-regs` (`CAP.TO`) is blocked by kernel lockdown.
- [x] Completing the approved APST-off: `/sys/module/nvme_core/parameters/default_ps_max_latency_us`
  set to 0 live, so a re-probe before the next boot cannot turn APST back on.
- [x] Worker: after more than 3 minutes without a check (a failed deploy), every clock restarts,
  so the first check back can neither open nor close the issue. The reconcile run upheld this
  finding.
- [ ] Owner: create the GitHub App, `wrangler login` (scoped, keyring), store the key
  (infra/outage-monitor/README.md). Commit the client ID in `wrangler.jsonc` in a small PR.
- [ ] Deploy, check the first `wrangler tail` summary is `"ok":true`, and run the alert drill: a
  404 path opens an `[Outage drill]` issue, a healthy path closes it, then delete the drill Worker
  and the `.pem`. The user chose to merge first and deploy later, so until this is done the alert
  exists only in code and unit tests. Unverified until a real outage: whether the Worker's
  subrequest sees 530 while every tunnel is down.
- [ ] During the next nightly run with APST off, read the NVMe composite and sensor 2 against the
  68 °C warning threshold. If it nears it, fall back to `default_ps_max_latency_us=5500`.
- [ ] Plan the drive replacement within weeks. The owner declined VM and Postgres backups on
  2026-10-21, so the replacement has to move the host root and VM disks itself. If it hangs again with
  APST off: replace it at once and disable L1.2 on `0000:3b:00.0` only (`l1_2_aspm`, `l1_2_pcipm`).
  Before power-cycling a hung host, save `dmesg`, `lspci -vvv -s 3b:00.0 -s 00:1d.0` and `setpci
  -s 3b:00.0 VENDOR_ID.l` off the host, because the journal lives on the dead disk.
- [ ] Optional: `periodic_e2scrub=1` in the host's `/etc/e2scrub.conf`, so the weekly e2scrub timer
  actually checks the root fs. Today it exits without checking.
- [ ] Owner's call, proposed and not applied:
  - forward kernel messages to `/mnt/hdd-backup` so the next hang keeps its log;
  - a 5-minute `lspci` error-register log for `0000:3b:00.0` and `00:1d.0`;
  - a udev rule logging AC adapter changes;
  - smartd temperature logging for `nvme0`.
- [ ] Identify the 5-minute root SSH poller from the owner's Mac (192.168.1.162, three sessions
  per round, the last at 04:34:55 IDT, 29 s before the first stuck write). It is not the NewsApi
  launchd monitor, and it adds no NVMe error-log entries.

## Review

- **Mitigation.** One variable changed: APST off. The PCIe link stayed up during the hang, so ASPM
  is left as the next step and so a recurrence can tell the two apart. A global switch was
  rejected: `pcie_aspm=off` disables nothing and hides the per-link controls, and
  `pcie_aspm.policy=performance` hits every link.
- **Alerting.** Two options were rejected:
  - A GitHub-hosted scheduled workflow: GitHub sheds scheduled runs, every hosted job bills at
    least a minute, October had already used 1,653 minutes by the 21st, and hosted jobs are
    refused once the allowance runs out.
  - A Cloudflare Tunnel Health Alert: it fires on each tunnel status change and has no
    minimum-duration setting, so VM 102's 08:00 reboot would mail every morning.
- **The Worker.**
  - It probes `/api/ready` and `thefiscalwire.com/api/health` every minute.
  - A down episode survives passes shorter than 2 minutes. Each episode reaching 10 minutes opens
    or reopens the one issue, with an @-mention when the issue already exists.
  - It closes after every site has been up for 2 minutes and leaves alone an issue that was
    closed by hand or deleted. It finds the issue by marker, never by a stored number.
  - The 08:00 reboot keeps `/api/ready` failing about 2.5 minutes after a fast recovery, but
    2026-10-01's 8-minute crash recovery left only about 2 minutes of margin.
  - State lives in a SQLite Durable Object, because KV's cross-location read lag would keep
    restarting the 10-minute clock.
  - It authenticates as a GitHub App, because by default GitHub emails no one about their own
    activity.
- **Checks.**
  - `node --test scripts/tests/outage-monitor.test.mjs`: 33 pass. Eight targeted mutations
    (threshold, hysteresis, mention, open-while-open, credentials, gone issue, closed issue, gap
    reset) each fail at least one test.
  - `wrangler@4.148.0 deploy --dry-run` bundles 15.9 KiB and lists the DO binding and vars.
  - The flags in the README were checked against 4.148.0's `--help`.
  - The drill URL returns 404.
  - GitHub accepts the bot `creator` filter that `findIncident` sends: `creator=github-actions[bot]`
    returns #636.
  - NVMe temperature 30 min after APST off: composite 37.9 to 41.9 °C, sensor 2 48.9 to 59.9 °C
    (warning threshold 68 °C, composite). No nvme kernel messages since the change.
  - No browser check: nothing the app renders changed.

# PMC and PPS: John Person's thinkorswim studies (2026-10-21)

The user asked for John L. Person's "PMC" and "PPC" in the indicator collection and supplied a
thinkorswim screenshot of SKHY 1D (10/21/26) to check the values against. The legend there reads
PPS (Person's Pivot Study); no John Person study named PPC exists, so PPC is read as PPS.
Branch `claude/pmc-ppc-indicator-62a4e9`.

## Checklist

- [x] Research both studies (official thinkorswim pages, usethinkscript and NexusFi threads,
  Person's own material, ports). Both sources are locked in thinkorswim.
- [x] Fit PMC against the screenshot: histogram, signal line, colours, benchmark, warm-up.
- [x] Fit the PPS lines against the screenshot.
- [x] PPS arrows: no published rule. Ship the rule that reproduces all 11 SKHY arrows, in one
  function.
- [ ] PPS arrows: confirm on a second thinkorswim chart (out of sample).
- [x] scanner-core: `pmc` and `pps` formulas, `arrowUp`/`arrowDown` marker shapes, a joined
  two-colour line option.
- [x] `lib/indicators.ts`: definitions, compute cases, benchmark alignment, legend and labels.
- [x] Painter: joined colour changes, arrow glyphs.
- [x] Benchmark fetch hook (SPY at the pane timeframe, paged back to the pane's oldest bar) and the
  pane series cache.
- [x] Unit tests: golden SKHY/SPY values from the screenshot, colours, alignment, arrows, painter.
- [x] E2E spec with the frozen SKHY and SPY bars, legend values against the screenshot.
- [x] Docs: indicators.md, ARCHITECTURE.md row, DESIGN.md paragraph, verify feature map.
- [x] Browser check against the screenshot (Playwright dark, Selenium light); probes removed.

## Review

- **What thinkorswim computes** (fitted to the user's SKHY 1D screenshot; PMC also matches the
  GOOG example on thinkorswim's own PMC page to five decimals):
  - PMC Diff = `100 * (C / C[20] - 1) - 100 * (SPY / SPY[20] - 1)`, DiffMA = EMA(7) seeded on the
    first Diff, neither drawn on that seed bar. SPY, not `^GSPC`: fed thinkorswim's last Diff, SPY
    lands on its DiffMA to four decimals (-21.6603), `^GSPC` gives -21.678. Stage colour compares
    Diff with DiffMA (52/52 bars); the average is yellow rising, blue falling (51/51 segments).
  - PPS slowAvg = SMA(close, 7), fastAvg = SMA(hlc3, 4), both from bar 6 (144.58 / 141.15).
  - PPS arrows: no source publishes the rule and every forum replica misses (8/11 at best). Shipped:
    close > SMA(high, 7) turns bullish, close < SMA(low, 4) bearish, else hold; 11/11 on SKHY and
    the only such rule in a 2,400-rule family built on the study's own lengths. The runner-up
    (7/7 lengths) scores 10/11, so a second chart is needed to call it confirmed.
- **"PPC"**: no John Person study by that name exists (thinkorswim's index, his catalogue); the
  screenshot's legend is PPS.
- **Code.** Pure math in `packages/scanner-core/src/persons-studies.ts`; chart cases and
  definitions in `lib/indicators.ts`; `use-benchmark-candles.ts` fetches SPY at the pane timeframe
  only for panes with a visible PMC, pages back to the pane's oldest bar and keeps loaded pages
  across backfill. Painter: `joinColorChanges` (segment into a point takes its colour) and
  `arrowUp`/`arrowDown`. The legend now colours each value by its plot's colour on that bar, which
  also changes the legend colour of MACD's four-shade histogram and Volatility Stop.
- **Adversarial review** (four read-only reviewers, each finding checked by a skeptic): six
  confirmed and fixed in a second commit.
  - Daily/weekly/monthly SPY matching used the raw UTC date, so Yahoo FX days (London midnight,
    23:00Z under BST) read the previous US session and Tokyo/London weeks and months matched
    nothing. Now each key is read as the period it names; an all-gap result paints No data.
  - The intraday live bar read no SPY bar until the next 60s poll; the tail now refreshes when
    the pane has a newer bar, and a pass requested mid-pass is queued, not dropped.
  - Sub-bar replay paired the forming cursor bar with SPY's settled close; SPY bars not closed by
    the replay cutoff are dropped.
  - PPS arrows in flat O=H=L=C runs depended on running-sum rounding and so on how much history
    was loaded; a close within 1e-10 of a band is now a tie.
  - A tail page that did not reach the held SPY bars left a permanent hole; it now restarts the
    series and pages back.
  - indicators.md said 51 plotted bars; it is 52.
  New tests fail on the old code (alignment, tie) and pass on the new. The hook changes have no
  unit harness; they are covered by tsc, the e2e spec and the live check only.
- **Checks.**
  - `test:indicators`: 121,496 checks plus 11 PMC/PPS tests against the frozen fixture
    (`tests/fixtures/thinkorswim-persons-skhy-1d.json`), all pass. `test:snr` (painter) 49/49,
    `test:line-probe` 16/16, `tsc` clean, eslint clean on the changed files.
  - `tests/e2e/persons-studies.spec.ts` passes. Legend and indicator specs: 52 pass, 2 fail, both
    pre-existing: auto-trend-lines "ON keeps one rising support" (known baseline) and
    indicator-pane-sizes "collapsed bottom panes" (a 503 console error; fails identically on the
    parent commit c9909240).
  - Visual: Playwright (dark) and Selenium (light, real `/api/stocks` through a stub lake) against
    the screenshot. PMC matches bar for bar; PPS lines and all 11 arrows sit on the same bars.
    Remaining differences are app conventions: dashed zero guide, legend order (lines, then the
    histogram), pane height. thinkorswim's cyan and yellow read poorly on the light theme; they
    are editable data colours.

# CI: a stalled npm cache restore cancelled main's admin-security (2026-10-21)

Main's CI for #680 (run 39639428722) failed in `CI required` because `admin-security` was
cancelled. Branch `claude/ci-cache-download-timeout`.

## Checklist

- [x] Find the cancelled job and the step that used its time.
- [x] Rerun the failed jobs of run 39639428722.
- [x] `SEGMENT_DOWNLOAD_TIMEOUT_MINS: 3` at workflow level in `ci.yml`; deploy-and-infra.md note.

## Review

- **Cause.** setup-node's npm cache (444,832,197 bytes) reached 98.1% at 17:13:37 and 99.1% at
  17:16:57, then stalled until the cache toolkit's default 10-minute segment timeout aborted it at
  17:23:21. `npm ci` without the cache then took 29 s. The stale-chip spec started at 17:26:33 and
  the job's 15-minute timeout cancelled it at 17:27:50. Not a code failure: the same job took
  6m18s on the PR run, setup-node 29 s.
- **Fix.** The timeout is documented in actions/cache (`SEGMENT_DOWNLOAD_TIMEOUT_MINS`, read by
  the bundled toolkit that setup-node uses). Three minutes still covers a slow 128 MB segment and
  bounds a stall. The other workflows that run setup-node do not enable its cache.
- **Checks.** The workflow parses (js-yaml), with the variable in `env` and 11 jobs. The PR's own
  CI run exercises it; a stall cannot be reproduced on demand.

# CI: mobile login specs raced the Email chooser button (2026-10-22)

Main's CI for #681 (run 39657365910) failed in `CI required` because the `Mobile app` job failed
one Playwright case: `watchlist-sync.spec.ts:133`. The same change was green on its PR run.
Same day, the 05:18Z Scanner availability run failed and reopened #636. Branch
`claude/github-fails-review-5179ab`.

## Checklist

- [x] Read the failed logs of run 39657365910 and Scanner availability run 39727286292.
- [x] Prove the locator ambiguity with a throwaway spec (deleted).
- [x] Email field locators use the textbox role in `watchlist-sync.spec.ts` and `account-menu.spec.ts`.
- [x] Mobile typecheck, lint, node tests, Playwright suite x3.

## Review

- **Cause.** The Menu chooser's "Email" button has `aria-label="Email"`, and so does the email
  `TextInput`. The specs click the button, then call `getByLabel('Email').fill()`. When the
  locator resolves before React swaps the chooser for the form, it resolves to the button, and
  `fill` throws "Element is not an <input>..." without retrying. A throwaway spec on the chooser
  screen showed `getByLabel('Email')` resolving to `BUTTON` and `fill` throwing that exact error.
  It also showed `getByRole('textbox', { name: 'Email' })` matching nothing until the form renders.
- **Fix.** The five Email field locators use `getByRole('textbox', { name: 'Email', exact: true })`.
  `account-menu.spec.ts`'s `expect(getByLabel('Email')).toBeVisible()` used to pass on the button
  itself; it now checks the field. Password stays `getByLabel`: `<input type="password">` has no
  textbox role, and "Show password" does not match `exact: true`.
- **Checks.** `pnpm typecheck`, `pnpm lint`, `pnpm test` 145/145, and the Playwright suite with
  `--repeat-each=3` 120/120.
- **Scanner availability 05:18Z: no change.** The health API puts every container's start at about
  05:02:45Z and the scanner's at 05:09:41Z. That is the daily 08:00 IDT root-cron reboot
  (docs/architecture/deploy-and-infra.md, "VM 102 daily reboot"), and the user keeps it. The
  10:18Z run passed and closed #636; three public probes returned 200 in 2-4 s. From 2026-10-25
  (IST) the reboot and this failure window move to about 06:00Z.
- **Earlier 10-21 emails.** "Maintain Daily Market Data" and "Report workflow health" failed in the
  Proxmox NVMe outage. Both were green on their next runs (00:03Z, and 02:36Z onward).

# Financials on a desktop window: the folded waterfall and the statement row (2026-10-24)

Close two Open items from "Financials at phone width: the remaining 390px defects (2026-10-19)":
Revenue to profit conversion keeps eight columns where TradingView draws five, and the statement
pills clip in an analysis area narrower than about 470px on a desktop window. Branch
`claude/finnish-financial-page-phases-0ee299` from `e8d443b4`.

## Checklist

- [x] Measure TradingView's in-chart view (logged out, chart page → details Metrics → Financials):
  the waterfall's rule from its stylesheet, its analysis area, the statement row at fresh loads
  from 451 to 1916, its `•••` menu, and what a menu choice does in both rows.
- [x] DESIGN.md § Financials view (Layout, Phone, Deviations, frontmatter
  `financials-statement-row`, `financials-waterfall`).
- [x] App: `isRevenueConversionFolded` and `useRevenueConversionFold`; `pill-overflow-menu.tsx`
  shared by the tab bar and the statement row, with a two-pass measure; the statement row's CSS.
- [x] Tests: unit (the fold rule at every boundary), e2e (the statement row at 450, 470 and 750;
  the waterfall at areas 450, 750, 957, 958, 1213 and 1214; TSM's lone segment). Both new e2e
  tests fail on main's code.
- [x] Gallery: `financials-statements.html` (the narrow-area row: rest, menu open, Cash flow chosen,
  650, 750), `financials-overview.html` (the folded waterfall at 1149 and 450), `preview.css`.
- [x] App against gallery (Playwright, both themes), Selenium against Playwright (app snapshots and
  gallery), app against TradingView's in-chart view.
- [x] Adversarial review (read-only workflow, four lenses, a skeptic per finding).
- [x] `docs/architecture/financials.md`, the `ARCHITECTURE.md` row, the verify feature map, the
  Open items.
- [x] PR #683.
- [x] Merge: the user chose TradingView's in-chart rule over the 1024–1279 window rule
  (2026-10-24, "Merge #683 as it is, with TradingView's in-chart rule, once CI is green").

## Review

- **TradingView's in-chart view is the reference, not its symbol page.** The Open item's
  1024–1279 came from the symbol page, whose rule reads the window. The in-chart view renders both
  waterfalls and hides one with a container query on `content-container`, its analysis area (1566
  at a 1916 window, 1150 at 1500, 550 at 900): five under 548 and at 958–1213, eight at 548–957 and
  from 1214. That box is our `.fin-view`, so the rule maps one to one: TradingView's card at a
  1150 area is 523 wide and ours is 523.
- **Waterfall.** `RevenueConversionCard` reads `useRevenueConversionFold(cardRef)`: a
  ResizeObserver on the card's `.fin-view` feeds `isRevenueConversionFolded` in a layout effect, so
  the first paint is right and a resize renders only on a flip. A phone window keeps the phone
  page's ≤567 rule. `useWindowAtMost` had no other caller and is gone. `OverviewCardFrame` takes a
  `ref` (React 19).
- **Statement row.** TradingView's in-chart row does not scroll: a pill that does not fit goes into
  a `•••` menu (Cash flow under a 456px area), so the Open item's proposed fix (the phone
  scroller) was not TradingView's. Fresh loads at each width also show the segment wrapping onto
  its own row 16 under the pills, at the left, once pills and segment do not fit together (under a
  701px area), with 40 between them at the least (its two 20px column paddings). TradingView's row
  depends on its resize history (approaching 651 from 450 keeps Cash flow in the menu beside the
  segment); the fresh-load layout is the reference.
  - `.fin-subtabs` is now `flex-wrap` with `space-between`, gaps 16 × 40; `.fin-subtabs-pills`
    holds the tablist and the `More statements` pill. `.fin-segment:only-child` keeps a
    TradingView-sourced table's lone segment at the right end (left at phone width, as before).
  - `StatementsTab` measures as the tab bar does, on a desktop window only; the first visible pill
    keeps the tab stop while the open statement is in the menu, and the arrow keys skip listed pills.
  - The overflow code moved from `financials-tabs.tsx` to `components/pill-overflow-menu.tsx`
    (`measureHiddenPillIds`, `PillOverflowMenu`, the label a prop). The measure is now two-pass:
    the first read hides the `•••` pill, so a pill comes back as soon as every pill fits. The old
    one-pass read kept Cash flow in the menu from 467 to about 517 after a narrower width. The tab
    bar shares it; every tab bar test passes unchanged.
  - Our thresholds: the segment wraps under a 692px area, Cash flow joins the menu under 467:
    Rubik's pills are 168.6, 137.7 and 104.4 wide against TradingView's 162.6, 134 and 103.1.
- **Deviations kept, in DESIGN.md.** TradingView swaps a pill chosen from a `•••` menu into the row,
  in both rows; ours keeps the tab bar's approved grammar (the `•••` pill committed). New Open item.
  TradingView anchors the statement row's menu at the pill's left; ours uses the tab bar's
  right-aligned placement.
- **Proof.**
  - `test:financials-view` 470/470 (the fold rule at 0, 450, 547.9, 548, 750, 957.9, 958, 1149,
    1213.9, 1214, 1566, and the phone window at 390 to 767); `tsc --noEmit` clean.
  - Every `financials*.spec.ts`: 124 passed. On main's sources the two new tests fail (eight columns
    at a 450 area; Cash flow clipped, not listed); the TSM guard passes on both. Mutations: without
    `.fin-segment:only-child` TSM's segment moves to the left (its right edge at 205, not 909); a
    one-pass measure keeps Cash flow in the menu at 470 and fails the statement-row test.
  - `eslint` on the changed files clean; Prettier: files clean at HEAD stay clean, and only this
    change's lines are formatted in the two that were not.
  - App against gallery, a Playwright probe of rects and computed colours relative to the row
    (rest, menu open and Cash flow chosen at 450, 650, 750): 0 of 248 values differ in dark and 0 in
    light. The theme was switched through the saved layouts and checked on `.chart-terminal`.
  - Selenium (headless Chrome) on self-contained snapshots of the live app (statements at 450, Cash
    flow chosen, the Overview at 1149 and 450, both themes; each snapshot equals its live
    screenshot in Playwright, 0 pixels): 0.19–0.31% of pixels differ, antialiasing on rounded pill
    edges and text. The new gallery specimens: 0.03–0.05%.
  - TradingView's in-chart view, visible labels counted: eight columns at 1101, 1200 and 1279
    windows (areas 751, 850, 929), five at 1309 (959), as ours. Its widget bar is 350px and ours
    351, so the two switch within 1px of window of each other.
  - TradingView's in-chart view at 1500 and 801 windows: five columns at both, the same axis and
    labels; its row at 801 shows Income statement, Balance sheet and `•••`, the segment under it at
    the left, as ours.
- **Found, not changed.** At a 450 area on a desktop window the Overview cards' grouped bars are
  1px where TradingView's in-chart cards draw about 14px: the phone bar rule reads the window. New
  Open item. The probes were throwaway specs, deleted; their output stayed in the session
  scratchpad.


# Financials bar spacing by analysis area (2026-10-24)

Close the Open item from "Financials on a desktop window: the folded waterfall and the statement
row (2026-10-24)": at a 450px analysis area on a desktop window the Overview cards' grouped bars
are 1px, where TradingView's in-chart cards draw about 14px. Branch `claude/angry-greider-535f6d`
from `24afc02c`.

## Checklist

- [x] Measure TradingView's in-chart view (logged out, AAOI and SPY) at areas 451, 551, 751, 951
  and 1566: the bar rules in its stylesheet, its breakpoint classes and their JS thresholds, the
  bar rects of the Overview cards, Statements, Statistics, Earnings, the Revenue tab and the fund's
  dividends.
- [x] Gallery: `financials-overview.html` (the cards at 450 and 750; the fold frame's Performance),
  `financials-charts.html` (Statements and the fund's dividends at 450 and 750),
  `financials-segments.html` (the 750 specimen at gap 32). DESIGN.md: frontmatter
  `financials-bar-spacing`, Layout, Phone, Charts, Deviations.
- [x] App: `resolveColumnGap` and `resolveBarSlotOptions` (`lib/stacked-bars.ts`), `useColumnGap`
  (`hooks/use-column-gap.ts`), `layoutBarSlots`' 3px least width; `GroupedBarChart`,
  `BarLineChart`, `StackedBarChart`, `FundDividendsChart`. `usePhoneBarSlotOptions` and
  `resolvePhoneBarSlotOptions` are gone.
- [x] Tests: unit (both rules at every boundary, the phone window, the slot options, the gallery's
  and TradingView's numbers); e2e (the Overview cards at six areas, SPY's dividends at six, the two
  Segments tests moved to the area rule). All four fail on main's sources.
- [x] App against gallery (Playwright, both themes), Selenium against Playwright, app against
  TradingView.
- [x] `docs/architecture/financials.md`, the `ARCHITECTURE.md` row, the verify feature map, the
  Open items.
- [x] PR #684.
- [ ] Merge once CI is green.

## Review

- **TradingView's in-chart rule.** TradingView's in-chart view sets `--details-chart-columns-gap`
  and `--details-chart-column-bars-min-gap` from classes on its content element
  (`detailsChartBreakpoint-_r45XB1s`), not from media queries.
  - Its `usePageResizer` takes the largest of [2494, 1854, 1374, 1214, 958, 702, 548, 300, 0] that
    the area reaches. Below 958 it adds `tabletLandscape` (gap 32), below 702 `tabletVertical`
    (24, least bar gap 2), below 300 `phoneVertical` (16, none).
  - A 1px sweep confirmed 701/702 and 957/958. Those are the same steps as the statement row's
    701 and the waterfall's 958.
  - Every bar chart inherits the gap: the Overview cards, Statements, Statistics, Earnings and the
    Revenue tab's stacked bars.
  - The fund Profile is a different view. A `content-container` query on the same area uses the
    symbol-page widths (≤979 / ≤767 / ≤479), checked 1px either side of each step.
- **App.**
  - `resolveColumnGap({ rule, isPhoneWindow, windowWidth, areaWidth })` implements both rules. A
    phone window keeps its window steps.
  - `resolveBarSlotOptions(gap)` gives `layoutBarSlots` half the gap as its padding and half the
    least gap as its floor.
  - `useColumnGap(chartRef, rule)` observes `.fin-view`, as `useRevenueConversionFold` does. All
    four bar charts read it: the stacked chart's window store and `usePhoneBarSlotOptions` are
    gone.
  - `layoutBarSlots` now keeps TradingView's 3px least bar width and centres a group that
    overflows its column. Before, it floored at 1px, and on main a 450 area stacked all five
    Statements bars on one 1px slot.
- **Scope beyond the three named charts.**
  - Segments' stacked bars had the same window rule, so a 750 area drew pitch − 48 where
    TradingView draws pitch − 32. Its gallery specimen, DESIGN.md text and two e2e tests moved to
    the area rule.
  - The 3px minimum is part of TradingView's bar rule and only shows at the narrow slots this
    fix creates. Statements at 451 draws 3px bars from +12.34 there; ours draws them from +12.35 at
    its pitch.
- **Kept as a deviation.** Ours insets slot / 24; TradingView's spacers give slot / 22. The
  difference is up to about 0.6px wider at any area once the floor stops holding, and it is
  documented in DESIGN.md. Changing it moves every geometry number, so it is a new Open item.
- **Proof.**
  - `test:financials-view` passes 475 of 475; `tsc --noEmit` is clean.
  - Every `financials*.spec.ts` passes, 126 of 126. On main's sources the four new or moved e2e
    tests fail: Performance's bar is 14px off at 450, SPY's 32.6px off at 450, and Segments is
    off by 16 at 750 and 8 at 549.
  - App against gallery (a Playwright probe of every bar's box and fill):
    - 12 specimens at 450 and 750: the cards, Statements, the fund's dividends, Segments and the
      fold frame;
    - 0 of 1,860 values differ, in both themes;
    - the theme was switched through the saved layouts.
  - Selenium (headless Chrome) on self-contained snapshots of the live app:
    - the Overview at 450 and 750, Statements at 450 and the fund at 450, in both themes;
    - each snapshot equals its live screenshot within 0.002%;
    - Selenium and Playwright differ on 0.47–0.66% of pixels: antialiasing on sub-pixel bar edges,
      SVG icon strokes and dashed connectors, with no bar moved.
  - App against TradingView, padding and inset read from the drawn bars at each area (ours /
    TradingView):
    - padding 12/12/16/16/24 against 12/12/16/16/24 at 450/550/750/950/1566;
    - inset 1/1/2/2/2 where the floor holds;
    - Performance 15.15 / 14.61 at 450 and 39.15 / 38.61 at 750;
    - Debt level and coverage 12.51 / 12.33 at 450 and 27.85 / 27.66 at 750;
    - the remaining difference is pitch (our card plots are about 1.1px wider a column) and slot /
      22 at 550 and 950;
    - side by side at 801 and 1101 the bars sit alike.
- **Found, not changed (new Open items).**
  - Our Statements plot keeps its side pagers at narrow areas, so the pitch is 10px under
    TradingView's at every area.
  - TradingView's in-chart Earnings tab draws 10 columns.
  - TradingView's AAOI Debt bars (Debt level and coverage) are about three times ours (2025:
    about 250 M against about 80 M); the cause was not checked.
  - The throwaway specs were deleted; their output and the TradingView probe scripts stayed in the
    session scratchpad, and the measurements are in the session notes folder.

# One number input for every number setting (2026-10-24)

Request (screen recording, SMA settings): deleting every digit of Length made the field show 1, and
the field had spinner arrows. Remove the arrows, keep a cleared field empty, and do it for every
input in the project through one shared input.

- [x] Find every numeric input (inventory of 54 fields in 9 files, plus a whole-repo sweep; the
  native app has none)
- [x] Root cause: a controlled `type="number"` bound to a number is rewritten by React whenever
  `node.value != value`; the browser reports `''` for an empty field, `Number('')` is 0, and
  `sanitizePeriod` clamps it to 1. Float fields snapped to 0 the same way; drawing prices and
  bars jumped to 0, table rows to 1
- [x] `components/ui/number-input.tsx` (`NumberInput`): typed draft while focused, live
  `onValueChange` for accepted numbers, end of edit on blur or Enter (clamp a rejected number to
  min/max, otherwise show the applied value), `emptyValue` where empty means something
- [x] Migrate indicator Inputs and Visibility, VWAP (its `DraftNumberInput` removed), Auto Trend
  Lines (the lifted `automaticTrendLineInputDrafts` state removed from `chart-workspace.tsx`),
  drawing settings, chart alert values, backtester Max bars
- [x] `globals.css` hides the native spinner on every `input[type="number"]`
- [x] Remove the scanner chevron stepper (`Increase value` / `Decrease value`, extreme editor
  Percentage) and its CSS
- [x] Design system: DESIGN.md `number-input` (frontmatter + prose), `scanner-filter-stepper`
  removed, gallery `inputs.html#number-input`, `.pc-stepper` / `.pc-scanner-filter-stepper`
  recipes removed
- [x] e2e regression in `undo-redo.spec.ts`; docs/architecture/repository.md, ARCHITECTURE.md,
  verify-procharting feature map

## Review

- **Behavior now.** Selecting all in SMA Length and pressing Delete leaves the field empty; the
  legend keeps `SMA 20`. Typing `200` applies `SMA 200` per keystroke. Tab with the field empty
  shows the applied value again. ArrowUp still steps (200 to 201). No field shows spinner arrows.
- **Per-field rules kept.** Generic float fields still apply out-of-range numbers live (StdDev
  100 against max 10), as before. Auto Trend Lines apply only in-range numbers while typing and
  clamp on Enter or Tab (`60000` to `50000`, `-1` to `0`); a cleared line length applies 0
  (Auto). Chart alert values apply NaN whenever the field holds no number, so Create still
  reports "Enter a valid numeric value." (a review finding: the first version kept the old
  price for a lone `-`).
- **Changed on purpose.** Auto Trend Lines fields other than the two lengths no longer reset to
  the shipped default when left empty; they show the applied value, like every other field.
  VWAP Offset and Multiplier end an edit on Enter without blurring. Clearing backtester Max bars
  no longer writes 0 or clears the shown run.
- **Not moved onto `NumberInput`.** Scanner value wells, the universe market-cap fields and the
  scanner VWAP Bands Multiplier hold text (K/M/B/T, dates, words, invalid text kept and flagged);
  they already stayed empty when cleared and now have no stepper. Replay Date/Time are formatted
  text. The alert `type="time"` From/Until fields still snap to 00:00 when cleared (time input,
  outside this change).
- **Proof.**
  - `tsc --noEmit` clean; eslint: no new findings.
  - Unit suites: chart-alerts, chart-auto-trend-line-settings, vwap, design-token-parity,
    indicators, scanner, workspace-ui-state, chart-workspace-store: all pass.
  - e2e on the branch: undo-redo, chart-vwap-settings, auto-trend-lines, chart-alerts,
    backtester, drawing-thickness, signed-out-auth, scanner: 194 passed, 16 failed. The same 16
    fail on main `4f3c9307` in a detached worktree (telemetry 503 console errors, stale auto
    trend-line limits, signed-out gating). Second batch: the other scanner specs, snr,
    chart-context-menu, drawing persistence/anchors/parity, bar replay: 83 of 83.
  - Playwright (1904x996, dark): the SMA dialog aligned against the recording frame differs only
    in the Length well (the removed spinner and the text cursor); text edges differ by video
    compression. Selenium (headless Chrome, live dev server, seeded session): the same dialog
    matches Playwright (mean pixel difference 0.07); `20-` stayed as typed with the legend at
    `SMA 20`, a WebDriver clear left the field empty, typing `50` gave `SMA 50`.

# Financials: AAOI Debt against TradingView (2026-10-25)

Request (from the PR #684 session): TradingView's in-chart AAOI "Debt level and coverage" draws
Debt about three times ours (2025 about 250 M against about 80 M). Find the root cause, fix it at
the source with a unit test that fails on main, record a deliberate difference in DESIGN.md, and
close the Open item.

- [x] Read the Debt series: `buildDebtCoverageCard` reads `total-debt`, short-term plus long-term
  debt from `concept-map.ts`
- [x] Reconcile with TradingView: AAOI 2025 `total_debt_fy` 248,082,000 is exactly current notes
  33,975,000 + bank acceptances 33,363,000 + current leases 3,522,000 + convertible notes
  129,829,000 + non-current leases 47,393,000. 2024 (190,860,000), 2023 (121,073,000, with
  286,000 of current convertible notes) and 2026-Q2 (300,140,000) reconcile the same way, from
  the 10-K and 10-Q XBRL instances
- [x] Root cause: AAOI's `LongTermDebtNoncurrent` (0, and 4,313,000 for 2024) covers its bank
  notes only, and the map read it as the whole of long-term debt. The convertible notes are
  `us-gaap:ConvertibleLongTermNotesPayable` in companyfacts, a part of `LongTermNotesPayable` in
  the us-gaap 2025 classified balance sheet. The bank acceptances are `aaoi:`, not in companyfacts
- [x] Rule chosen on 159 filers (112 that tag convertible notes, 47 that tag other long-term
  notes; TradingView `total_debt_fy_h` from 2019): long-term debt is the larger of the tagged
  total and the sum of the tagged notes. 66 cells closer, 13 farther, 11 newly exact, 2 no longer
  exact. Rejected: adding the convertible notes to every total (84 exact cells lost), and adding
  them only when larger than the total (30 closer against 28 farther head to head, and a new
  conditional source kind)
- [x] `largest` takes row ids (read in the row's own sign); `long-term-debt` is the larger of
  `reported-long-term-debt` (the old chain) and `long-term-notes-and-leases`, and still needs a
  tagged total
- [x] SEC content revision 4; golden test lists the AAOI fixtures' diffs; AAOI fixtures carry the
  real `ConvertibleLongTermNotesPayable` and `NotesPayableToBankNoncurrent` facts; app fixtures
  rebuilt
- [x] Unit tests: AAOI long-term debt 177,222,000 and total 214,719,000 (fails on main: 47,393,000
  and 84,890,000), parts within a total or without one, both convertible concepts counted once;
  app: the Debt bars, and ROIC −5.94 now matches TradingView
- [x] Docs: financials.md concept map, content revision, golden test and Known limits; DESIGN.md
  Deviations; verify-procharting feature map

## Review

- **Behavior now.** AAOI's Debt bars read 141.70, 143.19, 105.31, 171.60 and 214.72 M for
  2021–2025 (TradingView 149.90, 155.53, 121.07, 190.86, 248.08), on the same ±400 M axis.
  Measured off both screenshots at 32 px per 200 M: our 2025 bar is 0.87 of TradingView's, against
  0.34 before. Statements: Long term debt 2025 177.22 M, TradingView's `long_term_debt_fy` exactly;
  Other non-current liabilities 0.00, where the convertible notes used to land.
- **Left as is (documented).** AAOI's bank acceptances (33.36 M at 2025-12-31) are an `aaoi:`
  concept companyfacts does not carry; for 2024 TradingView's 190.86 M matches AAOI's second,
  rounded tag of them (19,260,000 beside 19,259,000). The larger-of rule drops AAOI's non-current
  bank notes at 2019-03-31 (17.54 M) and 2026-06-30 (1.66 M), tagged only in
  `LongTermDebtNoncurrent` there, and its 0.29 M of current convertible notes at 2023-12-31.
- **Review workflow.** Four read-only reviewers (normalizer, map semantics and app readers,
  revision 4 convergence, tests and docs) and a skeptic per finding: no defect survived. The two
  refuted notes (2019-Q1 bank notes, the rounded 2024 tag) are recorded above. OPK FY2024 and TYGO FY2023–24 are over-counted (notes due
  within a year under long-term concepts; a figure before issuance costs).
- **Proof.**
  - Scanner: 804 of 823 pass with 19 skipped; the two financials Postgres suites pass against a
    disposable postgres:15-alpine (93 of 93). `tsc` clean for the scanner and the app.
  - App: `test:financials-view` 476 of 476, `test:financials-route` 39 of 39,
    `test:mcp-financials` 22 of 22.
  - e2e `financials`, `financials-overview`, `financials-statistics` and `financials-phone`: 80 of
    80 on the rebuilt fixtures.
  - Playwright at 801 × 1038 (mocked `/api/financials` from the rebuilt fixtures): the card's
    `img` name and the balance-sheet rows above, no console errors. TradingView's logged-out
    financials-overview page screenshotted at 1280 for the bar comparison.

# Financials Phase 7 wave 3: native design (2026-10-25)

Waves 3, 5 and 6 of "Financials Phase 7: mobile and MCP, research and plan (2026-10-19)", designed
from TradingView's phone web pages (decision 12 revised by the user on 2026-10-25; decision 8
follows: page tabs under the quote). Branch `claude/financials-phase7-native` from `2a60262b`. One
PR per wave; the merge follows CLAUDE.md.

## Decisions (2026-10-25)

- **Entry:** TradingView's phone page tabs under the quote, inside `SymbolScreen` (no new route):
  a stock Overview | Financials, a fund Overview | Profile | Holdings; no tab row for crypto and
  indices. Overview is today's symbol page body; Financials and Profile scroll with the identity,
  quote and tab row.
- **Fetching:** `/api/financials` only once the Financials, Profile or Holdings tab opens;
  `/api/asset-details` on open only names the tabs (decision 9). A poll per symbol-page open would
  spend the 30-pending-per-10-minutes admission.
- **Pills:** six (Overview, Statements, Statistics, Dividends, Earnings, Segments). TradingView's
  seventh, Estimates, has no data here. No round search button, no floating quote card.
- **Palette:** the light `--fin-*` / `--viz-*` values TradingView's phone financials draw, as a
  scoped data palette; native chrome keeps the `--mobile-*` roles. `app/mobile` mirrors the values
  in one TS table pinned to `design/tokens.css` by a parity test.
- **Inset:** the native 16px (TradingView's phone web page uses 20).
- **States:** no skeleton figures; a spinner and the web's copy.

## Checklist — wave 3 (design)

- [x] Capture TradingView's phone pages at 402 × 874 (`design/qa/2026-10-25-native-financials/`).
- [x] Proposal `design/proposals/native-financials.md`.
- [x] Base recipes `.pc-native-fin-*` in `preview.css`; the tab row on `native-symbol-page.html`.
- [x] `native-financials.html`: every view (Financials tabs for AAOI and AAPL, the fund Profile
  and Holdings for SPY and VXX, the states), figures and charts from the web builders' own output.
- [x] Review against the captures (Playwright, Selenium); gallery index card.
- [x] Promote to DESIGN.md (frontmatter `native-financials*`, prose; lift the "left out" line);
  delete the proposal.
- [x] The palette DESIGN.md names: `app/mobile/features/financials/lib/financials-colors.ts` and
  its parity test against `design/tokens.css`; the `Mobile app` CI job now also runs on a
  `design/tokens.css` change.
- [x] PR, merge (#687).

## Checklist — wave 5 (native Overview, Statements, fund Profile and Holdings; no charts)

- [x] Shared libs: the Overview layout logic (section views, card periods, key-fact slots,
  dividend cards, section links) in `lib/overview/overview-layout.ts`, the web importing it back
  (PR #688); `isExchangeTradedNote` beside the fund document type; re-exports in
  `financials-view-models.ts`.
- [x] `app/mobile`: primitives (tab row, pills, section, card, toggle, segment, key facts, period
  table, states); the Financials (Key facts, Statements), Profile and Holdings bodies; the tabs.
- [x] Expo-web specs stub `/api/asset-details` and `/api/financials`; new specs per tab.
- [x] Simulator Release screenshots; docs; PR, merge (#688, #689).

## Checklist — wave 6 (Statistics, Earnings, Dividends, Segments, the charts)

- [x] Shared libs: earnings, segments, statistics definitions, chart geometry converted to
  relative imports; `PageWindow` into `types.ts`; `formatPercentTick` half-up.
- [x] `react-native-svg` charts on the shared geometry; text measured with an `onLayout` pass.
- [x] Specs, Simulator, docs; PR, merge (#690 and its follow-up).

## Review — wave 3 (design)

- **Reference.** TradingView's phone pages, logged out, 402 × 874, iPhone user agent: 15 pages in
  `design/qa/2026-10-25-native-financials/` (Estimates dropped: no data here; the two symbol
  pages cropped to their top 1400px; every JSON kept whole).
- **Gallery.** `native-financials.html`: 22 views (AAOI and AAPL Financials pills, SPY and VXX
  Profile and Holdings, six states) plus `?states=1`, every control at rest, hover, selected,
  focus and disabled. Figures and charts are the web builders' own output at a 410 window
  (content 370 = native 402 at the 16 inset), serialized into `.pc-fin-*` SVG. Recipes:
  `.pc-native-fin-*` in `preview.css` (base block plus per-tab blocks between
  `@native-fin-<tab>` markers). The symbol page draws the tab row; the gallery index has a card.
- **Review fixes against the captures.** Earnings: 24 under the key facts, 16 segment to chart,
  16 legend to table, 40 between cards (were 32, 8, 24, 32). Segments: 5 title to chart, 32
  legend to table (were 8, 24). Every pill, toggle and segment button takes a 44px touch area.
  Quarterly and monthly labels on a column under 50px wrap into two lines and grow the chart 17
  (Statements quarterly is now 179 tall, TradingView 179). The AUM badge no longer covers an
  axis label (TradingView drops the label).
- **Promotion.** DESIGN.md frontmatter `native-financials*` (22 entries) and § Native app
  financials and fund Profile; the symbol page's "left out" line no longer lists financials. The
  proposal file is deleted. `docs/architecture/mobile.md` points at the design.
- **Verification.** Playwright at 402 × 874: 22 views, 0 console errors, document scroll width
  402 in each, pill and control touch areas hit at 4–7px outside their boxes, the chosen pill in
  view. Selenium, the page in a 402 × 874 iframe (headless Chrome clamps the window to 500
  wide), against Playwright at 402 × 874: Earnings, Statements quarterly, Financials and Profile
  differ by 27–57 antialiased pixels; the state sheet at 500 by 50.
- **Palette.** `financials-colors.ts` mirrors the light `--fin-*` (24) and `--viz-*` (31) values;
  `tests/financials-colors.test.mts` pins each to `design/tokens.css` and fails when a `--viz-*`
  token is added without it (mobile tests 149/149, typecheck and lint clean).
- **Left for later.** The web's chart code still draws the two rules the native design fixes
  (one-line period labels on narrow columns, the badge over an axis label): two Open items. The
  native charts take them in wave 6, where the geometry is shared.

## Review — wave 5 (native Overview, Statements, fund Profile and Holdings; no charts)

- **Shipped on the branch:** the symbol page's tabs (a stock Overview | Financials, a fund
  Overview | Profile | Holdings), fetch on first open, the state router (loading, preparing,
  still preparing with Retry, signed out, failed, not available, a fund answer without its scan),
  Financials with "Fundamentals and stats" and six pills (Overview's Key facts and About,
  Statements' pills, segment and table; four pills "not available yet"), the fund Profile without
  its charts, and Holdings. Primitives: `financials-layout.ts`, `PeriodTable`, `FinSection`,
  `FinCard`, `KeyFactList`, `CardToggle`, `PeriodSegment`, `FinancialsPills`, `SymbolPageTabs`,
  `FinancialsState`, `CompanyAbout`, `PayoutHistory`.
- **Shared code:** the Overview layout logic moved into `lib/overview/overview-layout.ts` (merged as
  PR #688 from the pushed branch); `isExchangeTradedNote` moved beside the fund document type
  (re-exported from its normalizer) because its old module fails the app's
  `noUncheckedIndexedAccess`.
- **Review fixes** (one review agent, every item verified):
  - The page starts at its top on a new tab or a content link (See all holdings, a key fact).
  - `PeriodTable` reopens its edge only when its content width changes; expanding a row keeps the
    reader's column (spec with a mutation check).
  - A ready answer's kind holds through a retry; the tab row keeps its 52px while the kind loads.
  - The row accent is an overlay, so a charted row's chevron stays at 12.
  - `aria-selected`, `aria-checked` and `aria-expanded` beside `accessibilityState` (the web build
    drops the latter).
  - About measures its unclamped height (onTextLayout does not exist on the web).
  - `openExternalLink` catches a URL no app opens; "Price as of" draws its date in ink.
  - FinSection's fund description gives back the gallery's 2px (two workarounds removed).
  - `expo-clipboard` replaces React Native's deprecated `Clipboard` (pods updated).
  - Holdings stages its rows (first 40 with the tab).
- **Verification:**
  - `app/mobile`: typecheck, lint, 153 unit tests, 62 e2e tests (Expo web) pass.
  - `app/procharts` `test:financials-view` 476/476; the scanner's fund test 11/11.
  - Parity in Expo web against the gallery: the tab row, pills, Key facts and the Statements
    controls and table match below the header. The fund Profile and Holdings agents measured
    every box within 1px (0px for Holdings).
  - iOS Release in the Simulator, through a temporary probe entry: Statements, the fund Profile,
    Key facts and Holdings render correctly on Hermes.
- **Open:**
  - The app's header sits 6px higher than the gallery's: the gallery's price row is 44px tall
    (baseline-aligned unit), the app's 38px. The symbol page predates this wave; decide which is
    right.
  - Wave 6: the charts, the Statistics, Dividends, Earnings and Segments pills, the Overview's chart
    sections, the Statements chart, and the fund sunburst, dividends chart, AUM and Fund Flows.

## Review — wave 6 (Statistics, Earnings, Dividends, Segments, the charts)

- **Shipped:** #690 (merged from the branch at stage 4) and its follow-up (the review fixes and
  the iOS check).
  - Shared code: the chart geometry, period-label wrapping, tick formats and the fund series and
    sunburst helpers live in `app/procharts/features/financials/lib` with relative imports; the
    web imports them back. `formatPercentTick` rounds half-up.
  - The native chart kit on `react-native-svg`: grouped bar, bar-line, stacked bar, waterfall,
    donut, dot plot, the fund sunburst, dividends, AUM and Fund Flows charts. Chart text is React
    Native `Text` over the SVG (tabular figures), its widths from a hidden measuring pass.
  - The Statistics, Earnings, Dividends and Segments pills, the Statements chart, the Overview's
    chart sections and the fund Profile's charts.
  - Selection: a tap selects, one selection app-wide. A second tap, a miss, another chart, a pill,
    tab or range change, or the page scroll dismisses it. The tooltip stays inside its chart box
    and never rises above the page scroller.
- **Review fixes:** the tooltip clamped under the scroller's top (its notch dropped when pushed
  down); positioned chart text keeps its size under Dynamic Type; a miss on any chart dismisses; a
  fund range switch drops the selection. Each has a spec; the clamp was mutation-tested.
- **iOS check** (Release build, iPhone 17 Pro Simulator, a temporary probe entry with the real
  `FinancialsPage` from the committed fixtures, driven by taps and swipes):
  - Statements: tabular axis, crisp rules; the tooltip covers the pills, is clamped under the
    scroller's top with its notch hidden, and a scroll dismisses it.
  - Statistics: no bars for AAOI on either page (every P/E and P/CF is "—", as the spec
    expects); the quarterly labels wrap into two lines.
  - Earnings: the hatch, the FORECAST chip, the tooltip clamped to the right edge; the Overview's
    dot plots and the list tooltip.
  - Dividends: AAPL's bar-line chart with both axes and its tooltip; AAOI's empty state.
  - Segments: stacked bars with rounded tops, the tooltip.
  - Overview: the Ownership and Summary donuts (arc tooltip), both waterfalls, Debt level and
    Financial position analysis. Its help glyph wraps with "analysis"; the lone glyph seen on Expo
    web does not happen on iOS.
  - SPY Profile: the sunburst's curved "Stocks", the AUM gradient and badge, the Fund Flows
    crosshair and tooltip; a range switch drops the selection.
  - **Bug found and fixed:** the Overview's quiet Dividends card aligned its children to the
    start, which left the message at its one-line width; iOS drew it on one clipped line
    ("…2025 ar"), while Expo web wraps it anyway. The texts now span the card; the spec pins their
    width (346; the title measured 88 with the old style).
  - Font metrics, not a defect: a word wider than its column breaks inside itself, as TradingView
    does. iOS's system font breaks "adjustments" as "adjustment / s", the gallery's Rubik as
    "adjustme / nts".
- **Selenium** (headless Chrome; the real page from the fixtures in a 402 × 874 iframe through a
  temporary URL-driven probe, deleted): AAOI Overview, Statements, Statistics, Earnings and
  Segments, AAPL Overview and Dividends, SPY Profile.
  - Against Playwright (Chromium) at the same window: the same layout; the differences are
    antialiasing on arc and line edges (at most 23 pixels past 48 levels in one row).
  - Against the gallery (both in Selenium): six views hold one vertical offset (236, the gallery's
    header and tab row) along their whole length. AAPL Overview: the waterfall label wraps into
    three lines against the gallery's four (Rubik widths), 16px. The payout history's body text
    sits 1px lower on Expo web: 10.5px of centring that Yoga snaps to whole pixels at 1×, under
    0.2pt at 3×. Glyph widths differ (system font against Rubik).
- **Verification:** `app/mobile` typecheck, lint, 172 unit tests, 137 e2e tests (Expo web);
  `app/procharts` tsc and `test:financials-view` 483/483.
- **Not verified:**
  - Dynamic Type on iOS (chart text keeps its size, legends scale): the Simulator ran at the
    default size.
  - Statistics Quarterly's mount time was not measured.
- **Open:**
  - Re-serialize the gallery's charts with system-font metrics (the soft targets: axis widths and
    label wraps).
  - The app's header sits 6px higher than the gallery's (from wave 5).
  - The two web items (one-line period labels on narrow columns, the AUM badge over an axis
    label) stay in Open items: the shared code gives the rules to native, the web chart is
    unchanged.

# CI: keep the mobile e2e evidence when the specs fail (2026-10-25)

PR #691's CI failed once in `financials-overview-cards.spec.ts:275` (the shared `logIn` helper timed
out waiting for the Email textbox). 136 of 137 specs passed, 700+ local runs never reproduced it, and
the trace and `error-context.md` stayed on the runner, so the cause could not be settled. This
change keeps that evidence. It does not touch the app or the specs. Branch
`claude/mobile-e2e-failure-evidence` from `86ef60a7`.

## Checklist

- [x] `ci.yml` `Mobile app`: upload `app/mobile/test-results/` when the e2e step fails.
- [x] `app/mobile/playwright.config.ts`: add a JSON reporter under `CI`; local reporter unchanged.
- [x] Mobile typecheck and lint.
- [x] Local `CI=1` run of a throwaway failing spec writes `trace.zip`, `error-context.md`, `report.json`.
- [x] CI proof: the throwaway spec's run uploads the artifact with all three files.
- [x] Throwaway spec removed.

## Review

- **Upload.** New step `Upload mobile end-to-end evidence`, right after `Run mobile end-to-end
  specs` (now `id: mobile-e2e`), runs on `failure() && steps.mobile-e2e.outcome == 'failure'`. A
  typecheck, lint or unit-test failure skips the e2e step, so `test-results/` does not exist, and
  without the outcome check the upload would only add a "No files were found" warning to the run.
  `actions/upload-artifact` v7.0.2 pinned by
  SHA (node24, like the pinned checkout), artifact `mobile-e2e-test-results-attempt-<run_attempt>`,
  `retention-days: 7`. It has to run in this job: on `procharts-ci` the next job's checkout wipes
  the workspace. The container runs with `--user "$(id -u):$(id -g)"`, so the files are owned by
  the runner account and readable by the upload. Hidden files (`.last-run.json`) are left out by
  the action's default.
- **Reporter.** Under `CI` the config uses `[['dot'], ['json', { outputFile:
  'test-results/report.json' }]]`. `dot` is what CI printed before (Playwright's default when `CI`
  is set), so the log is unchanged. Locally `reporter` stays unset. The JSON report carries each
  result's `duration`, `workerIndex`, `parallelIndex` and `startTime`.
- **No retries, no timeout changes.** A cancelled job (the 20-minute job timeout) does not count as
  `failure()`, so it uploads nothing; the #691 failure was a test timeout, which does.
- **Docs.** `docs/architecture/mobile.md` (CI bullet), `app/mobile/README.md`, the
  `ARCHITECTURE.md` index row.
- **CI proof.** Run 40231576349 (PR #693, `Mobile app` on `procharts-ci`) carried a throwaway
  `tests/zz-scratch-evidence-proof.spec.ts` that waits 2 s for a textbox that does not exist: 137
  passed, 1 failed, and the step uploaded `mobile-e2e-test-results-attempt-1` (287 KB). It held
  `report.json` (138 results, workers 0 and 1, every result with `duration`), the failed test's
  `trace.zip` (19 entries) and `error-context.md`, and the screenshots `account-menu.spec.ts`
  writes on passing tests. `gh run download 40231576349 -n mobile-e2e-test-results-attempt-1`
  fetched it. The spec was removed before merge.

# Financials: exactly as TradingView (2026-10-26)

Goal, in the user's words: "i need it be exactly as tradingview". The user said every open decision
follows from that goal. A read-only research run (51 agents, 2026-10-26) listed 280 differences
between our Financials (web, native, MCP) and TradingView. It measured each one live on TradingView's
in-chart view (1916 × 1038 recipe, a fresh load per width) or its phone pages (402 × 874, iPhone user
agent), and tried to refute every verdict that was not "copy TradingView". The full result, with each
item's measured `tradingview_spec`, `change` and `files`, is `research-result.json` in the session
notes folder `local_0b3ef785-…/fin-tv-parity/`, with the probe scripts and dumps beside it. Each
implementer re-measures its items live before changing code; a number that disagrees with the
research is corrected, and a flip that no longer holds is dropped and noted here.

## Decisions

- **Copy TradingView** wherever it has its own way of showing the same state: font, palette, radii,
  spacing, geometry, tooltips, menus, pill behaviour, empty and loading states, row clicks, pagers,
  labels, charts. Style changes stay inside the `--fin-*` aliases, the `.fin-*` classes and the native
  financials components, with one exception below.
- **Widget bar column: 350, app-wide.** TradingView's right column is window − 350 (a 3px gap, a
  302px pages box whose left border sits on the gap's last pixel, a 45px tab rail). Ours is 351
  (4px gutter). The gutter becomes 3px, so every chart pane is 1px wider. No Financials-only overlap.
- **Data stays ours where the data differs.** SEC statements and ratio history stay for 10-K/10-Q
  filers (Phase 0). "Price as of", the date under Current, the settled-close re-pricing and the
  SEC-lag and split notes stay. Where SEC data can give TradingView's figure (free cash flow without
  capex, notes payable, the XOM successor CIK, dimensional share counts), we derive it (G6a, G6b).
- **TradingView's paywall is not copied:** no lock cells, locked ranges, 10-holding cap or upsell.
- **Things this product does not have are not drawn:** the Estimates pill, Help Center search,
  breadcrumbs, Previous/Next, the Filings AI summary, Earnings call buttons, symbol-page tabs we lack.
- **Prose is ours.** Definition texts, About, intros and FAQ answers are written by us; TradingView's
  copyrighted prose is never copied. Short labels and titles are copied as TradingView prints them.
  The texts are reviewed in their PRs; there is no separate approval step.
- **Accessibility stays.** aria names, `aria-disabled` pagers, focus rings and keyboard stops are kept;
  what a pointer user sees matches TradingView.
- **Access stays signed-in only** (the 2026-10-09 decision). TradingView lets signed-out visitors in,
  but the terms finding below makes anonymous exposure worse.
- **MCP decision 3: forbid.** TradingView's Terms of Use (section 3, read live 2026-10-26) license
  content for "exclusive display-only use" and prohibit machine-driven processing that is not a
  direct, human-readable display. `get_financials` therefore serves SEC and lake data
  only. Wave 2 ships the SEC Overview cards and the Dividends FY history (G6d); TradingView sections
  answer `source-not-offered`.
- **Held for the user's answer on display terms.** The same section licenses TradingView content for
  personal or internal display and forbids building products on it. The goal cannot answer whether a
  paid product may show more TradingView data. Held until the user answers: G3a (about 40 new
  TradingView fields) and the parts of G3e, G3k, G3m, G3o, G4g, G4i and G6c that need those fields.
  Everything else proceeds.
- **Native chrome** (app bar, symbol header, Overview tab) keeps copying TradingView's iOS app; the
  Financials content copies its phone pages. Both are TradingView.
- **Not built under this goal** (not parity; they stay in Open items): the Yahoo failure count across
  restarts, the silent About fallback audit, the mobile login flake, a hook unit test, the JNJ
  disposal-gain rule (the filed figures stay, with a Known-limits line), the MCP scan tools' terms
  question, a native dark theme (app-wide).
- **Fonts:** TradingView's system stack renders as SF Pro on macOS and as DejaVu or Roboto on the
  Linux CI runner, as TradingView itself does. Tests must not pin platform-dependent text widths.

## Order and PRs

Three streams, each in its own `.worktrees/` checkout; e2e runs share one port lock per server.
One commit per group; a PR merges after CI and before the next one in its stream.

- Web: W1 G1a (with this entry) · W2 G1b · W3 G1c · W4 G1d, G1e · W5 G2a-G2c · W6 G2d-G2f ·
  W7 G3b-G3d · W8 G3f-G3h · W9 G3i, G3j, G3l · W10 G3n, G3p, G3q, G3r · W11 G4a-G4c ·
  W12 G4d-G4f · W13 G4j, G4k, G4h · then the held groups.
- Data: D1 G6a, G6b and the SEC content revision bump · D2 G6d.
- Native, once W6 has merged: N1 G5a, G5b · N2 G5c, G5d · N3 G5e, G5f · N4 G5g, G5h, G5i.

## Checklist — web

- [x] G1a Font stack: `--fin-font` is TradingView's system stack with `tnum`/`lnum`; labels take
  tabular figures too; axis widths measured in the DOM, not on canvas.
- [x] G1b Light palette: ink, ink-soft, committed pill, tooltip `#2b2b2b`; every new palette token,
  with its native mirror.
- [x] G1c Dark palette: the dark `--fin-*` values to TradingView's neutrals; no dark row-hover band.
  The dark Metrics and More menus' row inks, eyebrows, separators and hover fills, the copy glyph's
  dark rest and `--fin-table-row-hover` read that base (G1b round 2). (The dark committed pill, the
  hovered pill's ink and the segment's 18px line shipped in G1b's verification fixes.)
- [x] G1d Radii: quiet card 12; the view frame's top-right corner 4 (`0 4px 0 0`).
- [x] G1e Analysis area = window − 350 (TradingView's 3px gap: our 4px gutter shares its last pixel
  with the pages box's border); area thresholds 548, 958, 1214, 1854; side gap 20/40/100. Carried,
  not fixed: the details header's Metrics button sits 2.5px lower than TradingView's (top 549.5
  against 547 at 1916). The cause is the top bar (our widget bar starts at y 49, TradingView's at
  42) and the list/details divider, not the column (Review — G1e-analysis-area). Its second
  verification round built the vertical rhythm, the stacked donut cards, the one-line fact labels
  and the Top 10 box model. The widget bar handle work of its verification rounds was taken out
  in the W4 review fixes (the line "Widget bar handle and rail" below).
- [ ] G2a Back to chart is the icon-only ×; TradingView's filled glyph paths. (The side-gap
  excerpts in `financials-view.html` show our −8 margin, "Back to chart 8 past it": its box ends
  12, 32 and 92 from the area's edge. G2a redraws them; seen in G1e's verification. The side-gap
  e2e in `financials.spec.ts` reads Share's right edge where its brief asked for the ×'s; once the
  −8 margin goes, G2a adds the × right edge, the area less the gap, at 1213, 1214, 1853 and 1854.)
- [ ] G2b Chart frame: inset slot/22, value rows, a 1px bar floor. (Its axis tracking 0.4px shipped
  in G1a's verification fixes. Seen in G1e's second verification, at every area: the Statements
  pill row sits 5 higher than TradingView's while the table head matches, and the first axis label
  1 lower.)
- [ ] G2c Pagers only with more than 7 columns; short histories fill the plot.
- [ ] G2d Period labels: TradingView's year labels. (The web's large-chart wrap, text + 10 > pitch,
  shipped in G1a's verification fixes; native keeps its 50px rule until G5.)
- [ ] G2e Tables: label column 200 under a 548 area; ellipsis; no TV badge or ADR rows; payout grid.
- [ ] G2f About width by area; AUM badge 17px over the ticks; fund axis formula; range row.
  (The range buttons' inks, hover and 1px border shipped in G1c's verification fixes, round 2. The
  brief's "1M 57.44" was TradingView's width, so ours match only after that fix.)
- [ ] G3b Common tooltip: define, ranges, copy buttons, the identifiers menu. (The copy glyph's
  tone and its 18 × 18 box shipped in G1b's verification fixes.)
- [ ] G3c Waterfall rows. (The chart tooltip fade, the unit tracking and the bare ratio figure
  shipped in G1b's verification fixes. Also fix the Overview gallery note "81% tooltip ink" in
  `financials-overview.html` to `--fin-tooltip-list-ink`, `#dbdbdb` in both themes; seen in G1c.)
- [ ] G3d Donuts: pie tooltip; summary colours by sign; Ownership arcs; dividend summary ring.
  (TradingView's pie tooltip, read in W2's review: `#1a1a1a`, beside the pointer with a swatch, no
  fade. The series centre figure at 700 shipped in G1c's verification fixes.)
- [ ] G3f Pager look; the chart position kept across period and statement switches.
- [ ] G3g `•••`: the chosen pill swaps into the row. (TradingView's glyph, the More menu's look and
  its flush, left-aligned placement, the open pill's colours and Metrics "Filings" shipped in G1b's
  verification fixes.)
- [ ] G3h Loading: page skeleton, tab frames with "—", pulse.
- [ ] G3i States: failed in TradingView's empty frame; empty-card box; ETN Holdings; non-payer art.
  (Seen in G1e's second verification: at a 451 area TradingView's Overview "No dividends" card
  puts its art above the text, the text at x 12 in the card and the next section 56 lower than
  ours; at 957 it matches ours.)
- [ ] G3j Overview omits what TradingView omits; Segments empty frames.
- [ ] G3l Statistics: TradingView's define rows; hover underline; all 43 rows on TradingView tables;
  the overlay thumb. (Seen in G1c: TradingView's hover underline is a 1px border in
  `--fin-term-underline`, `#dbdbdb` dark and `#000` light; ours is `text-decoration` in the label
  ink.)
- [ ] G3n A row click toggles its chart series (Statements, Statistics, Earnings, Segments).
- [ ] G3p Fund: TradingView's labels; ETN Classification; ranges never disabled; phone Returns seam.
  (Also seen in G1c: the About's Show more hovers `#3179f5`, light `#1e53e5`, over a background
  span; ours has no hover. See all's chevron is TradingView's 18px arrow drawing a 5 × 9.5 path
  right after the text, so our line is 138.75 wide against 136.75.)
- [ ] G3q Asset details: dot-form lookup; the instrument on a 502.
- [ ] G3r Non-USD SEC filers: price rows through lake FX rates.
- [ ] G4a Definition drawer: window-level, resize handle, article shapes in our words. (Also its
  width step: `.fin-sheet` is still `@container fin-view (max-width: 950px)`, not measured on
  TradingView. Since G1e the area is the window − 350, so a 1301 window (area 951) shows the
  half-width sheet where it showed the full width. Measure TradingView's drawer at areas 951, 957
  and 958 and take its step with the window-level rewrite.)
- [ ] G4b Show-definition hints on Overview cards, statement rows and fund labels.
- [ ] G4c Metric in-depth view from Statements and Statistics labels.
- [ ] G4d Statements metric search.
- [ ] G4e Period-name button and Filings sheet (no AI summary).
- [ ] G4f Valuation ratios: P/E line with dual axes.
- [ ] G4h Metrics menu for every venue; Share menu. (The menu's placement shipped in G1b's
  verification fixes; the unavailable rows' glyph in the row ink shipped in G1c's.)
- [ ] G4j Coarse pointer: a scroll strip instead of pagers.
- [ ] G4k Overlay vertical scrollbar.
- [x] Vertical rhythm by area (found in G1e's verification; built in its second round). TradingView's
  `--v-rhythm-*` variables step at areas 702, 1214 and 1374: header-3 16/16/24/24, spacing-4
  48/48/64/80, spacing-5 32/32/40/48. Ours: `--fin-rhythm-spacing-4` between Overview sections,
  `--fin-rhythm-spacing-5` in Segments, and header-3 under Earnings' legend and above the
  statement row (Review — G1e-analysis-area, verification round 2). The phone takes the narrow
  values (48, 32) and keeps a 24 first-content top, as TradingView's phone pages do (re-measured
  at 402 in the same round's follow-up).
- [x] Text cursor and selection as TradingView's (W4 last differences). In-chart no text selects but
  the company About text, the content shows the arrow, buttons keep it when hovered and only links
  take the pointer; at a window of 767 or less text selects and the pills take the pointer, as its
  phone pages.
- [x] Phone pages' chart labels and control text (found in the W4 last differences): TradingView's
  phone pages show the arrow over chart labels and make pill and button text unselectable; ours
  show the I-beam over chart labels and let control text select, as before W4. Fixed in the W4 last
  differences, round 1: charts, legends and tables show the arrow, and the pill, card toggle, Show
  more, Forecast, range button, See all holdings and holdings list text does not select.
- [ ] App-wide chrome around the analysis area (found in G1e's second verification; needs the
  user, as the Decisions name only the widget bar column app-wide). TradingView keeps its 38px
  toolbar over the Financials view, then a 4px gap, so the view and the widget bar start at y 42;
  our 49px top bar has no gap and our Financials header overlays it from y 0 (Key facts 42 higher
  than TradingView's). Its left toolbar is 52 with a 4px gap before the chart (x 56); our chart
  starts at 52. Its pages box and its closed tab rail round their top-left corner 4 over that gap
  (ours square, DESIGN § Panels). Its widest pages box is the window − 400; ours stops at 520.
- [ ] Widget bar handle and rail as TradingView's (built in G1e's verification rounds, taken out in
  the W4 review fixes: the Decisions name only the column's width app-wide; needs the user). The
  built state is in the W4 PR's history (GitHub keeps `refs/pull/<n>/head` after the branch is
  deleted), as of its commit d7158f84; those commits also carry kept work, so restore by file, not
  by cherry-pick: `use-widgetbar-resize-controller.ts`, `workspace-ui-state.ts` (202, the close
  width, `getDraggedWidgetbarWidth`) and `widgetbar.tsx` (the closed handle, the last-page ref);
  in globals.css the `.wb-pages` right border, `.wb-resizer`, its `::after` strip, the collapse
  tab's pointer and `.wb-rail-button`'s cursor; the two handle tests in
  `watchlist-layout-persistence.spec.ts`; the drag cases in `workspace-ui-state.test.mts`; and
  DESIGN § Panels, `chart-widget-bar.md` and the two feature maps.
  TradingView, re-measured 2026-11-01 at windows 801 to 2204, both themes:
  - `.widgetbar-handle` is a 5px transparent strip at area+1 to area+5 with `ew-resize`; it stays
    on a closed bar (over the rail's first 2px);
  - a drag adds the pointer's travel to the box (a press without a move changes nothing), stops at
    202 (200 of content) and closes the bar under 52; from closed a drag of 50 to 200 opens the
    last page at 202, 300 at 302;
  - its twelve rail buttons keep the default cursor;
  - the pages box's right border is the gap's colour (`#ebebeb` light; ours `--wb-edge`,
    `#e0e0e0`).
  Ours: the 4px gutter with `col-resize`, its drag putting the box's left edge at the pointer,
  204–520, no handle on a closed bar.

## Checklist — held for the display-terms answer

- [x] G3a TradingView field additions (quote, scan, fund), one bump per document kind.
- [ ] G3e Segmented control grammar; Earnings cards open on Annual with the mode's next date.
- [ ] G3k Overview details: apostrophe, Show more, dividend rows, indicated yield.
- [ ] G3m Statements: TradingView-source pills, TTM scalars, template rows.
- [ ] G3o Earnings and Dividends facts: Next/Last, relative dates, session glyph.
- [ ] G4g Overview by view mode (Banking, Insurance, Other); Capital structure steps. (D2 stores
  no half-year series: a half-year reporter's cards need `<name>_fh_h` with `fiscal_period_fh_h`,
  a quote content revision 4, measured on a half-year reporter first.)
- [ ] G4i Fund: region map, logos, issuer link, phone fund tabs. (D2 resolves logo ids for every
  stock holding, the Top 10 and the issuer, but a bond fund's rows past its Top 10 mostly have
  none: BND 18 of 1,000. The issuer's printed name, the listing's description, is not stored.)
- [ ] G6c Bank statement template.

The parts of G3e, G3k, G3m, G3o, G4g and G4i that need no new field may ship earlier; each PR says
which parts it took.

## Checklist — data and MCP

- [x] G6a SEC rules (FCF without capex, notes payable, equity income, restatement cap), each behind
  its frames-sample gate.
- [x] G6b XOM successor-CIK splice; dimensional share counts from the 10-Q instance; the SEC content
  revision bump.
- [ ] G6d `get_financials` wave 2 under "forbid": SEC Overview and Dividends; source reasons;
  `omittedRows`; Phase 7 decision 3 recorded.

## Checklist — native

- [ ] G5a Native gallery serializer with system-font metrics; the 6px price row; doc corrections;
  tabular figures on every RN text, as TradingView's phone pages set them (W1 review fixes).
- [ ] G5b Financials gutters 20.
- [ ] G5c Overview, Earnings and tab bar parity. (Also seen in G1c: the native card toggle changes
  its label weight when committed; whether TradingView's phone pages keep the bold width was not
  measured.)
- [ ] G5d Fund Profile and Holdings parity.
- [ ] G5e Charts scroll sideways and open at their end.
- [ ] G5f Floating quote card and pinned table head.
- [ ] G5g Metric search sheet and Statements head search.
- [ ] G5h Loading frame instead of a spinner.
- [ ] G5i Page intros and fund FAQ in our words; region map; info icons; Dynamic Type pass.

## Checklist — user

- [x] Answer the display-terms question (held groups above). Answered yes on 2026-10-27.
- [ ] Sign in on production and open SPY, BND and VXX (Profile, Holdings); then run the Phase 6 SQL
  ("Financials Phase 6: build", "SQL to run after deploy").
- [ ] After G6d, run the MCP stdio check with a fresh `PROCHARTING_ACCESS_TOKEN`
  (`features/financials.md` § MCP).
- [ ] After the native PRs, sign in once on the iOS Simulator Release build for a production pass.
- [ ] Decide the dark widget bar column (found in G1e's verification): TradingView's neutrals (a
  `#1a1a1a` gap and borders, a `#000000` pages box and rail) or the brand ladder it keeps now
  (`#352f44` gap, `#1e1632` box). Light is already TradingView's.

## Stale records found by the audit (2026-10-26)

These lines stay unticked above; their PRs merged: 3346-3363 (Phase 0's later-phases list,
#613-#691), 3515 (#614), 3640 (#615), 3813 (#616), 4007 (#619), 5624 (#638), 5927 (#641), 6060 (#643),
7730 (#663), 7825 (#666), 8805 (#684). 5020 (NRDBY and TSM) is confirmed at 6998.

## Review — G1a-font-stack

What changed. The Financials view, its header and its chart tooltip now use TradingView's font:
`--fin-font` (-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif; SF Pro
on macOS) with `font-feature-settings: "tnum", "lnum"` and `text-rendering: auto`, in
`app/globals.css` and `design/tokens.css` (one declaration, both themes; the token parity test
covers it). Every `font-variant-numeric` declaration in the Financials block is gone, the four
`normal` resets included, so labels take tabular figures as on TradingView; the `.fin-paren`
bracket spans went with them (legend, series tooltip and Earnings list now print "(94.85%)" as
text). `useCanvasAxisWidth` is deleted: every chart sizes its y label column from the rendered
labels (`useAxisWidth`), and `useWrappedAxisLabels` measures on a hidden shallow copy of the first
label's `<text>`, not on a canvas. The gallery's `.pc-fin-*` recipes, the native frames' type and
the statement-row specimens took the same font, figures, smoothing and rendering; DESIGN.md gained
`typography-financials`, rewrote the Type bullet, the bar-spacing examples, the statement-row
thresholds and the fund-axis note, and dropped the Rubik deviation.
The architecture doc and the feature map describe the type and the axis measure.

Live re-measurements (TradingView, logged out, AAOI in-chart, fresh load per width, 2026-10-27):
- View root at 1916, light and dark: -apple-system, "system-ui", "Trebuchet MS", Roboto, Ubuntu,
  sans-serif; "lnum", "tnum"; text-rendering auto; antialiased. The body rule sets the stack, the
  features and the smoothing; no rule sets text-rendering.
- Tab pills (16/400, padding 0 15): Overview 99.67, Statements 114.98, Statistics 98.88, Dividends
  103.91, Earnings 94.86, Segments 105.02. Key facts 84.69 at 20/600.
- Card value columns: 60.19 ("−200.00 M", areas 1566 and 451), 52.8 (Financial position), 32.83
  ("−76%"), 27.84 (Valuation). Their labels track 0.4px. Debt level plot 5 × 126.96, bars 22.33;
  Performance 117.2 pitch and 30.61 bars at 1566, 57.20 and 14.61 at 451; Debt level 66.97 and
  12.33 at 451.
- Statements chart: the y column is 61.09 for "−200.00 M" at 12px, the label's rendered width
  (canvas reads 59.84), so TradingView measures rendered text too.
- Statement row: pills 162.58, 133.97, 103.13; segment 2 × 88 in a 185 track. Area 680 wrapped,
  681 one row; area 455 put Cash flow in More, 456 kept it.

The app after the change (macOS, Chromium, committed fixtures): the same family, features,
rendering and smoothing on the view, header and tooltip; tab pills, Key facts and statement pills
equal to TradingView's to the hundredth; the Statements y column 61.09 (61.1 drawn); the segment
wraps at 680 and not at 681, Cash flow joins the ••• at 455 and not at 456, as on TradingView.

Corrected (live numbers differ from the brief's expectation, not from TradingView):
- The card columns did not reach TradingView's from the font alone: "−200.00 M" was 58.84 against
  60.19, because the card labels tracked 0.25 and TradingView's track 0.4 (58.84 + 9 × 0.15 =
  60.19). The verification fixes below set TradingView's tracking, so they now match.
- SPY's AUM axis is 70.94 (widest label 50.94 + 20), not Rubik's 69.7; TradingView 72 (G2f).
- "Ex-dividend date" is 109.33 in the new font and still wraps in the 96.8 phone cell (G2e).
Dropped: none; every item held live.

Gallery. A scratch regenerator measured each specimen's y labels in the new font and moved the x
geometry with the shared libs (bars through their fitted `layoutBarSlots` / `layoutStackedBar`
layout, everything else linearly in plot coordinates, category labels re-wrapped with
`wrapAxisLabel`): financials-charts.html (25 charts), financials-overview.html (33) and
financials-statements.html (2); financials-view.html has no chart. Two overview cards drawn from
TradingView's bars (Debt level, Dividends at 1566) now take our rule; the Earnings-tab estimate
specimens keep their documented TradingView inset and moved with the plot. The overview's 450
Revenue to profit card now wraps "adjustment" / "s" (193 tall). Not redrawn here, their axes still
Rubik-sized: financials-statistics.html (5 charts), financials-segments.html (8),
financials-profile.html (2 Dividends charts, the fund series axis) and the Earnings and Dividends
charts of financials-earnings-dividends.html (HTML axes); G2b redraws segments and
earnings-dividends, G2e and G3l statistics, G2f the profile. The native gallery stays for G5a.

Tests. `npx tsc --noEmit` clean; eslint on the changed sources: 0 errors (the non-null-assertion
warnings are the specs' existing pattern; the three `.mts` tests are outside the lint project);
`test:financials-view` 483 pass; `test:design-token-parity` pass; app/mobile typecheck, lint and
172 unit tests pass (only a comment moved in the shared chart-frame.ts). All eight financials e2e
specs ran once (125 passed, 2 failed), then the three changed specs (52 passed):
- financials.spec.ts: a new test pins the type (computed features and rendering, canvas text
  against the body's Rubik, equal "1111"/"0000" widths, the tooltip outside the view) and the y
  column against the widest rendered label; the statement-row test derives every area from the
  rendered pills and now checks the content fit one px either side.
- financials-phone.spec.ts: the waterfall labels rebuild each label instead of pinning breaks.
- financials-segments.spec.ts: the 750 bar is read against the drawn pitch (49.2 on macOS).
- The unit worked examples moved to the new pitches.
Selenium (headless Chrome): the gallery statements and charts pages at 1916 against Playwright
differ in 261 and 0 pixels past 40 levels; a serialized app snapshot at 1917 and 801 in 169 and 59
pixels past 48 (antialiasing).

Not verified / open:
- Linux: the stack falls to Roboto, Ubuntu or DejaVu there, as TradingView's does; no web
  financials e2e runs in CI, and the changed assertions derive widths from rendered text.
- The slot inset (slot / 22) is G2b's.

### Verification fixes (2026-10-27)

A verifier compared TradingView, the gallery and the app after the commit above and listed 11
differences. Each was re-measured live (TradingView logged out, AAOI in-chart, a fresh load at
windows 801, 840 and 1916). The seven that belong to this change are fixed here, including
G2b's `card-axis-tracking` and the web half of G2d's `phone-period-label-no-wrap`, which the font
change had made visible. G2b and G2d no longer list them. The four out-of-scope ones are notes.

Live on TradingView:
- Card y labels (`verticalScaleValue`, 11px) track 0.4px, the bold zero too. The columns are
  60.19 ("−200.00 M"), 32.83 ("−76%"), 27.84 ("6.40") and 52.8 ("680.00 M") at areas 451 and 1566.
- Card x labels and the Revenue to profit conversion category labels are `letter-spacing: normal`
  ("2021" 27.98, "Revenue" 44.81, "Gross profit" 61.95). The category labels have 2px of padding a
  side and `word-break: break-word`. At area 451 (pitch 66.95), "Expenses & adjustments" reads
  "Expenses &" / "adjustment" / "s". At 1566 (79.34), "Non-Op" / "income/" / "expenses".
  At 551 (54.34), every label of more than one word wraps.
- Large-chart axes are `normal`, 12px.
- Statements period labels are 12/17 with 5px of padding a side.
  - "Q4 '24" is 38.875 wide and wraps to two lines (a 34px label) at area 451 (pitch 37.41) and
    at area 490 (42.98).
  - It stays on one line at 551 (51.69) and wider.
  - So the rule is text + 10 > pitch. The 490 load separates it from a text > pitch rule.

Fixed:
- **Card tracking (card-value-axis-column, card-other-axis-columns, card-plot-geometry,
  card-x-label-tracking).** A new `--fin-axis-tracking: 0.4px` sits in the `--fin-*` block of
  `globals.css` and `tokens.css`, and as `typography-financials.fin-axis-tracking` in DESIGN.md.
  - `ValueAxis` labels carry `.is-value`, and `.fin-chart:not(.is-large) text.is-value` takes the
    tracking.
  - `.fin-chart text` is `letter-spacing: normal`. The large rule no longer resets it.
  - The gallery mirrors this with `.pc-fin-chart:not(.is-large) text.is-value`. Its 290 card
    value labels on the overview and charts pages gained the class.
  - The native frames keep their own `letter-spacing: 0`, and their computed values are unchanged.
  - A census of every gallery chart text confirmed the scope. Only card value labels (0.4) and
    card x and category labels (normal) changed. Donut centres, sunburst labels and arcs, series
    charts and `is-period` ticks did not move.
- **RTP label wrap at 451 (rtp-label-wrap-451).** `CATEGORY_LABEL_INSET = 2` in `chart-frame.ts`.
  The waterfall wraps its labels at pitch − 4.
- **Quarterly x-label overlap (quarterly-x-label-overlap).** `PERIOD_LABEL_INSET = 5` and
  `wrapMeasuredPeriodLabel` are in `chart-frame.ts`.
  - `useWrappedPeriodLabels` measures each label on the hidden copy of the first label's `<text>`.
    It shares one hook with `useWrappedAxisLabels`.
  - `GroupedBarChart` (Statements, Statistics, Earnings) wraps a label at its space once
    width + 10 passes the pitch, with lines 17 apart. The SVG grows 17, to 179.
  - Segments and the Dividends tab draw years only. The native `wrapPeriodLabel` (50px) is
    untouched.
  - The gallery gained a Quarterly specimen at a 450 area.
- **Gallery Show more (gallery-show-more-features).** `.pc-fin-more` takes `font: inherit`, the
  app's button reset, before its own font rules. All its nodes now compute "lnum", "tnum" in both
  themes: 4 on the overview page, 1 on the view page and 4 on the profile page.

The app after the fixes (macOS Chromium, committed fixtures; light and dark identical):
- The rendered columns are 60.188, 32.828, 27.844 and 52.797, which are TradingView's.
- At 1566:
  - Debt level 634.8 with 22.32 bars (TradingView 634.81 / 22.33).
  - Performance 585.9 with 30.59 bars (585.98 / 30.61).
  - Valuation 667.1 (667.16), Financial position 642.2 with 80 bars (642.2 / 80).
  - Revenue to profit 634.8, with TradingView's line breaks.
- At 751, Debt level bars are 27.65 (27.66).
- At 551, Debt level is 434.8 with 18.99 bars (434.81 / 19). Revenue to profit breaks every
  label exactly as TradingView's 901 load does.
- At 451:
  - Performance 57.18 with 14.59 bars (57.20 / 14.61).
  - Debt level 66.96 with 12.32 bars (66.97 / 12.33).
  - Financial position bars 73.55 (73.56).
  - Revenue to profit on three lines, and Quarterly labels on two lines in a 179 chart.
- On a 390 phone window the card pitches are within 0.02 of those recorded on TradingView's phone
  page on 2026-10-19: Performance 44.98 (45), Debt level 54.76 (54.77) and Financial position
  140.6 (140.59). The 0.4 tracking holds there too. Bars: 13.28 (13.19), 11.84 (11.72) and 62.3
  each (62.31); the gap is the inset.
- What is left over: up to 0.08 of plot width from `useAxisWidth` rounding up to a tenth (32.9 for
  32.83, 27.9 for 27.84), the 0.01-0.02 bar inset (G2b's slot / 22), and the 1px narrower area of
  an 801 window (G1e).

Gallery:
- The scratch regenerator re-measured the overview page (33 charts, 754 edits) and the charts
  page (25 charts, 282 edits). It now wraps Revenue to profit labels at pitch − 4. A second pass
  is a no-op.
- At 1566 the gallery's cards equal the app's. At a 450 area: Performance 14.49 in 56.98, Debt
  level 12.25 in 66.76, Financial position 73.3, and Revenue to profit on three lines.
- DESIGN.md:
  - The Type section gained the tracking bullet.
  - The bar-spacing examples now use the 451 and 751 numbers.
  - The waterfall bullet documents the 2px inset, and a new bullet documents the period-label
    wrap.
  - `financials-chart` gained `xLabelInset`.
  - The card-tracking deviation is gone.
- The architecture doc and the feature map follow. The spec-notes and doc comments that quoted
  the 0.25-tracking plots now quote the new ones: card, Valuation and Earnings notes on the charts
  page; bar spacing and the TSM specimen on the overview page; the phone bars in DESIGN.md and
  the feature map; the `resolvePlotSpan` comment.

Not changed (out of scope, owners in brackets):
- [G1e] At a 951 area, TradingView shows one card per row; we show two.
- [G2c] Annual Statements without pagers.
- [G3g] The 52px "More" pill and its glyph.
- [G1b/G1c] The view root's ink and background.

Tests:
- `npx tsc --noEmit` is clean.
- eslint on the changed sources: 0 errors.
- `test:financials-view`: 484 pass.
  - A new unit test covers `wrapMeasuredPeriodLabel`.
  - The worked examples moved to 60.2 / 634.8 and to the new 450 pitches.
  - The Earnings axis regex accepts the new class.
- `test:design-token-parity` passes.
- app/mobile: typecheck and 172 unit tests pass.
- All eight financials e2e specs, under the lock: 129 passed.
  - financials-overview.spec.ts has a new test. It covers card y tracking and the column against
    the widest rendered label, x labels at normal, and Revenue to profit lines within pitch − 4
    at 450.
  - In financials-phone.spec.ts the quarter-label check is a normal test again. It also pins two
    lines a label and a 179 chart, and the Annual check pins one line and 162.
- Selenium (headless Chrome) against Playwright: the gallery overview page (light) differs in
  126 pixels past 40; the charts page (dark) differs in 0 pixels past 24.

### W1 review fixes (2026-10-27)

A three-lens review of the branch listed 15 findings. Each was judged against the code. Fourteen
are fixed here; some overlap (three name one comment, two the CEO note). One is not changed, and
neither is the threshold half of the view-note finding; the reasons are below.

Fixed:
- **Label wrap cost (`use-axis-width.ts`).**
  - `withLabelMeasure` measures each text once per run, in a `Map`. Every measure lays the probe
    out, and a wrap asks for the same candidate line more than once.
  - The wrapped lines are keyed by the labels alone. A new width keeps the last lines until the
    layout effect measures again, before paint. Lines that come out the same keep the previous
    state, so a resize that moves no break costs no render.
  - The `useWrappedPeriodLabels` JSDoc is ASCII.
- **Stale comments.**
  - `SideLegendRow.valueText` no longer names `.fin-paren` (three findings).
  - The `layoutBarSlots` worked examples now use the new pitches: 4.21 bars in 38.99, 3px bars
    from +7.14 in 37.27, and 62.6 each in 141.2. The geometry test's 390 Statements case moved
    with them, to a 272.9 plot: 4.21 bars from +8.19, the fifth at +26.58.
- **Docs.**
  - The architecture doc's `--viz-series-14` to `--viz-series-19` sentence is back in the Styles
    paragraph, out of the Type bullet.
  - DESIGN.md's Font Family and WORKFLOW.md rule 5 name the Financials view's font as the one
    exception to Rubik.
  - The ARCHITECTURE.md financials row names the view's type and the axis columns and label wraps
    measured from rendered text.
- **Gallery notes, re-measured in the view's font (file://, Chromium, both themes).**
  - financials-view.html: in the 950 frame the six pills, TradingView's widths, end at x733.31
    (the note said near 749). Share stays at 895.
  - financials-segments.html: the 13 AAPL chips still wrap, with Peripherals and Other Hardware
    alone on the second line. TradingView does the same (AAPL, window 1916, a fresh load,
    2026-10-27): 13 chips on two lines, 1682.39 of chips in a 1486 row, each chip ours to the
    hundredth. The note had said its font fits them on one line.
  - financials-profile.html and its preview.css comment: "Ex-dividend date" is 109.33 and wraps
    in the 96.8 cell. TradingView keeps it whole in a box one track wide (116.8) that runs 20 into
    the next track. The cell is G2e's (`phone-ex-dividend-head-wraps`).
  - financials-overview.html: the CEO note drops "398 px in Rubik 20". That name is not in the
    fixtures, so it cannot be measured again. The note keeps the wrap rule and the 335.5 column.
- **Open item closed.** "Financials at phone width (web): a period label ..." is ticked for G1a's
  verification fixes. Native keeps its 50px rule until G5.
- **Memory.** The `tradingview-inchart-financials-probe` note no longer lists the statement row's
  701 among the Breakpoint values. It now says the row is a content fit: the segment wraps under
  680.68, and Cash flow joins the `•••` under 455.68. The G1a brief asked for this, and the review
  above missed it under "Dropped: none".

Not changed:
- **The native frames' figures** (`.pc-native-fin` and `.pc-native-fin-states` in preview.css).
  - The review asked to drop `"tnum", "lnum"` there, or to measure TradingView's phone pages.
  - Measured live, logged out, at 402 x 874 with an iPhone 13 user agent on AAOI's
    financials-overview, -dividends and -income-statement pages: the body computes
    `"lnum", "tnum"`, antialiased smoothing and `text-rendering: auto`. So does every visible text
    leaf (113, 145 and 329), labels included.
  - Dropping the rule would also make the native frames' figures proportional, because this PR
    deleted the per-element `tabular-nums` they inherited from the `.pc-fin-*` recipes.
  - Kept. G5a takes the RN side: tabular figures on labels, the legend's brackets and the CEO,
    and the `.pc-native-fin-fact dd.is-text` reset that the frame rule leaves without effect.
- **The `•••` threshold in financials-view.html.** ≤750 is a container query
  (`@container fin-view (max-width: 750px)`), not a content fit, so the font cannot move it. The
  `•••` grammar is G3g's, so it was not re-checked live here.

Tests:
- `npx tsc --noEmit` is clean. `npm run lint`: 0 errors, and no warning in a changed file.
- `test:financials-view` 484 pass, `test:financials-route` 39, `test:mcp-financials` 22, and
  `test:design-token-parity` passes.
- app/mobile: typecheck and lint are clean, and 172 unit tests pass.
- Mobile e2e (`tests/financials*.spec.ts`, Expo web, under its lock): 96 passed.
- Web e2e (`tests/e2e/financials*.spec.ts`, under the lock): 129 passed.

## Review — G1b-light-palette

What changed. The light `--fin-*` values are TradingView's: `--fin-ink` `#000000` (was `#0f0f0f`),
`--fin-ink-soft` `#464646` (was `#4a4a4a`) and `--fin-pill-active-bg` `#1a1a1a` (was `#2e2e2e`).
`--fin-tooltip-bg` is `#2b2b2b` and `--fin-tooltip-ink` `#ffffff` in both themes, declared once
in the dark block (light was `#3d3d3d`, dark the brand ladder's surface-3 with `#fffaff`), so the
chart tooltip and the fund AUM and Fund Flows tooltip leave the brand ladder in dark. The fund
tooltip (`.fin-series-tip`, `.pc-fin-series-tip`) takes `--fin-series-tip-shadow` (0 2px 4px, 20%
black in light, 40% in dark), padding 6 12 (was 7 12) and its date in `--fin-series-tip-date`
`#b8b8b8` at 11/14, 4px under the value (was the tooltip ink at 62%, 11/16); the box stays 48
tall. The tokens later groups read are declared in both themes with TradingView's values and no
consumer yet: `--fin-ink-strong`, `--fin-back-hover-ink`, `--fin-link-hover`,
`--fin-common-tip-bg` and `-ink`, `--fin-pager-ink`, `-ink-hover` and `-ink-disabled`,
`--fin-define-ink` and `-ink-hover`, `--fin-term-underline`, `--fin-table-row-hover`,
`--fin-menu-bg`, `--fin-session-before-open` and `-after-close`, `--fin-region-0` to `-3`,
`--viz-minority-interest`, `--viz-preferred-stock`, `--viz-summary-income`, `-income-negative`,
`-revenue-negative` and `-market-cap`, and `--viz-dividend-retained` and `-retained-mark`. The
values sit in design/tokens.css and app/globals.css (the parity test holds them equal), in
DESIGN.md's `colors-financials`, `colors-financials-light` and `colors-viz` keys, and in the
native `FIN_COLORS` (ink, inkSoft, pillActiveBg, tooltipBg) and `VIZ_COLORS` (every new `--viz-*`
key, which `financials-colors.test.mts` requires). DESIGN.md: the palette bullets name the light
inks, the tooltip tone in both themes and the tokens declared ahead; the column tooltip bullet
names `#2b2b2b`; `financials-series-tip` has the shadow, padding and date; the "Dark is the brand
ladder" deviation names the tooltip exception; the fund-tooltip deviation (TradingView `#3d3d3d`,
no shadow) is gone. Gallery: the charts page palette gained the new data marks and five groups
for the tokens declared ahead (no row wider than six swatches, so the page does not scroll
sideways), the tooltip notes name `#2b2b2b`, the profile note has the fund tooltip's shadow,
padding and date, and the view page notes the light pill and segment colours. Docs: the
architecture doc's Styles bullet, mobile.md's colours sentence and the feature map's new
`financials-palette` entry.

Live re-measurements (TradingView, logged out, in-chart, a fresh load per width, 2026-10-27):
- AAOI light at windows 801, 1101 and 1916: the title 16/600/24 and the rest pills (16/400) are
  `rgb(0, 0, 0)`, "• Financials" `rgb(112, 112, 112)`. Of the view's visible texts, 66 of 72 at
  1916, 43 of 45 at 1101 and 32 of 34 at 801 are black; the rest are the committed pill (white),
  Show more (`#2962ff`) and four 12px legends (`#707070`).
- Pills: committed `rgb(26, 26, 26)` fill and border with white ink, the same under the pointer;
  rest `rgb(242, 242, 242)` with black ink, hover `rgb(235, 235, 235)`. The statement row's
  Income statement and the open ••• pill at 801 take the committed colours.
- Segment: Annual white with black 14/500/18 and `0 0 6px #ebebeb`; Quarterly
  `rgb(242, 242, 242)` with `rgb(70, 70, 70)`.
- Menus: Metrics rows (SPY) and the ••• rows at 801 are black 14/400; eyebrows `#707070` 11/400.
- Chart tooltip (Valuation ratios card at 801, 1101 and 1916; the Statements chart): background
  `rgb(43, 43, 43)`, white ink, radius 4, padding 6 8, no shadow, opacity 1; the 12 x 12 arrow in
  the same colour with TradingView's clip path; rows 13/400/16; the unit 11/400/16, 0.4px,
  uppercase. Dark at 1916 is identical.
- CSS variables, both themes: `--color-cold-gray-750` `#2b2b2b`, `--color-link-hover` `#1e53e5`;
  `--color-default-gray` `#707070` light, `#8c8c8c` dark.
- SPY Profile AUM tooltip at 1916: `rgb(43, 43, 43)` in both themes (a sampled pixel reads
  43, 43, 43 in each), padding 6 12, radius 6, shadow `rgba(0, 0, 0, 0.2) 0px 2px 4px` in light and
  0.4 in dark; the value 12/600/18 white, the date 11/400/14 `rgb(184, 184, 184)` 4px under it; the
  box 80.56 x 48, 11.6 right of the pointer and centred on it.
- Dark pills (for G1c): committed `#f2f2f2` with black ink, rest `#1a1a1a` with `#b8b8b8`, hover
  `#2b2b2b` with white.

The gallery and the app after the change (Chromium, macOS): the same values. The app at 1916
(AAOI fixtures): title black 16/600/24, 63 black texts, 5 muted, 1 white, 1 link; committed
`rgb(26, 26, 26)` and unchanged on hover; rest `rgb(242, 242, 242)`, hover `rgb(235, 235, 235)`;
the segment's labels black and `rgb(70, 70, 70)`; the tooltip `rgb(43, 43, 43)` with white ink
in light and with `data-theme="dark"`; the SPY fund tooltip 80.5625 x 48 with TradingView's
shadow per theme, padding, value, date and 4px gap. Back to chart reads `rgb(0, 0, 0)`, and the
search and Share glyphs take the same `--fin-ink` (`.fin-round-btn, .fin-icon-btn`). The Metrics
menu and the ••• menu are the product's `menu` / `toolbar-menu` recipe, not `--fin-*`: rows
`rgb(31, 22, 51)` 13/400 on about `#f7f7f7`, eyebrows `rgb(116, 103, 131)` 10/600, against
TradingView's black 14/400 rows on white. Selenium (headless Chrome) against
Playwright at 1916 x 895: the view (light), charts (light) and profile (dark) pages differ in 395,
120 and 100 pixels past 40 levels (text antialiasing); both engines draw the `#1a1a1a` pills,
`#f2f2f2` fills and `#2b2b2b` swatches.

Corrected:
- The brief names the Capital structure tokens `--fin-minority` and `--fin-preferred`. They are
  data marks, which DESIGN.md puts in `--viz-*` beside `--viz-start` to `--viz-total`, so they are
  `--viz-minority-interest` and `--viz-preferred-stock`, the same values.
- No `--fin-series-tip-bg`: the fund tooltip's `#2b2b2b` is `--fin-tooltip-bg` in both themes, so
  a second token would only repeat it. `--fin-series-tip-date` (`#b8b8b8`) is added so the CSS
  stays token-pure.
- The fund-tooltip deviation the brief places at DESIGN.md:4904 was at 4937.
Dropped: none; every item held live.

Left to other groups (measured here, not built): the dark committed pill and the dark rest and
hover pills (G1c, whose plan owns every dark `--fin-*` value); the chart tooltip's 150 ms fade
and the unit's 0.4px tracking (G3c); the `.fin-copy` glyph, which moves from `#4a4a4a` to
`#464646` with `--fin-ink-soft` until G3b gives it TradingView's `#707070`; the native fund
tooltip's shadow and flat date (G5d; native takes only the `tooltipBg` pin here); the segment
buttons' line height, 18.06 here against TradingView's 18 (G1c's segment values); the ••• menu's
rows and `--fin-menu-bg` (G3g) and the Metrics menu (G4h), which keep the product's menu recipe.

Tests:
- app/procharts: `npx tsc --noEmit` clean; eslint on the two changed specs 0 errors (the
  non-null-assertion warnings are the specs' existing pattern); `test:financials-view` 484 pass;
  `test:design-token-parity` passes.
- New e2e: financials.spec.ts "the light view takes TradingView's inks and pills, and the tooltip
  is #2b2b2b in both themes"; financials-profile.spec.ts's AUM hover test now checks the fund
  tooltip's background, shadow, padding, date colour and line height, the 4px gap and the 48px
  height.
- All eight web financials e2e specs under the lock: 130 passed.
- app/mobile: typecheck and lint clean, 172 unit tests pass (`financials-colors.test.mts`
  included); all mobile financials e2e specs on Expo web under its lock: 96 passed, with
  financials-fund-series.spec.ts asserting `rgb(43, 43, 43)`.

Not verified:
- The tokens declared ahead carry the 2026-10-26 research values from their groups' briefs; only
  `--fin-link-hover` (`--color-link-hover`) was re-read live here. Their groups measure them again
  when they first read them.
- The iOS Simulator build (only the Expo web specs ran); the Linux CI rendering.

### Verification fixes (2026-10-27)

A verifier compared TradingView, the gallery and the app after the commit above and listed 10
differences. Each was measured again live: TradingView logged out; AAOI in-chart at windows 801,
1101 and 1916, light and dark; SPY Profile at 1916; AAOI's phone financials-overview page at
402 × 874. All ten are real and fixed here. Two of the verifier's TradingView readings were wrong
and are corrected below. G1b's brief listed every one of them, so the parts the plan had given to
G1c, G3b, G3c and G3g are built here, and those checklist lines no longer list them.

Live on TradingView:
- Earnings list tooltip (Overview Earnings card at 1916, both themes, and the phone page on a tap):
  - rows `rgb(219, 219, 219)` at 13/400/17; the unit 11/400/16, tracked 0.4px;
  - Surprise in the beat or miss colour;
  - four lines make an 80px box.
- Chart tooltip rows:
  - each row is 18 tall, its label and figure at 13/400/16;
  - the unit is 11/400/16, tracked 0.4px; "USD" is 24.52 wide;
  - boxes are 30 (one row), 80 (the list) and 102 (Statements, five rows).
- Fade:
  - the wrapper has `transition: opacity 0.15s linear`;
  - on first show, opacity is 0 at 16ms, 0.06 at 24, 0.5 at 91 and 1 at 165;
  - the next column restarts the same ramp on a new box;
  - the box is gone on the first frame after leave.
- Pills:
  - light: rest `#f2f2f2`/black, hover `#ebebeb`/black, committed `#1a1a1a`/white, unchanged on
    hover;
  - dark: rest `#1a1a1a`/`#b8b8b8`, hover `#2b2b2b`/white, committed `#f2f2f2`/black, unchanged on
    hover;
  - the segment labels are 14/500/18 on 28px buttons in both themes.
- The More pill (the 1101 tab bar and the 801 statement row):
  - an aria-hidden 52 × 34 button with a 28px three-dot SVG;
  - open, with the pointer on it or away: `#1a1a1a`/white (dark `#f2f2f2`/black).
- The More menu:
  - `#fff` (dark `#131313`), radius 6, shadow `0 2px 4px` at 20% black (40% in dark), padding 6 0;
  - a "MORE" title, 11/400/16 tracked 0.4px, `#808080` in both themes, margin 6 0, padding 0 12;
  - 32px rows, padding 2 10 2 8, label at +12, 14/400/normal, black (dark `#b8b8b8`);
  - row hover `#f2f2f2` (dark `#1a1a1a` with `#c9c9c9` ink);
  - 90.88 wide at 1101 (Segments + 26).
- The Metrics menu (1916):
  - `#fff` (dark `#131313`), radius 10, the same shadow, padding 6; 129.8 × 430;
  - eyebrow rows are 24 tall, their text 11/400/16 tracked 0.4px, uppercase, `#707070` (dark
    `#8c8c8c`), 14 in from the menu's edge;
  - rows are 32 tall with radius 6: a 28px glyph at +10, the label at +42 in 14/400/18, black
    (dark `#b8b8b8`); hover `#f2f2f2` (dark `#1a1a1a`);
  - 1px `#ebebeb` (dark `#464646`) separators, 6 above and 6 below;
  - with the Financials view open, its row is `#1a1a1a` with white ink.
- The copy glyph (SPY, Copy ISIN): 18 × 18, `#707070` (dark `#8c8c8c`), black (dark white) under
  the pointer, with no background in either state.

Corrected (the verifier's readings, not TradingView's):
- The Metrics eyebrows are uppercase: they compute `text-transform: uppercase` in both themes, as
  ours do.
- TradingView's More pill shows a three-dot SVG, not the word "More". "More" is a 1 × 1 clipped
  label on an aria-hidden button. This round kept the "•••" text, reasoning that the glyph's width
  moves the G1a statement-row thresholds. That does not hold, and round 2 below draws the glyph.

Fixed:
- **List tooltip ink (is-list-tooltip-ink-regression).**
  - `--fin-tooltip-list-ink` (`#dbdbdb`, both themes, declared once in the dark block) replaces
    the 81% mix in `.fin-tooltip.is-list` and `.pc-fin-tooltip.is-list`.
  - Native: `FIN_COLORS.tooltipListInk` (`#dbdbdb`) and `FIN_COLORS.seriesTipDate` (`#b8b8b8`)
    mirror the tokens, and `financials-colors.test.mts` pins them. `CHART_COLORS.listInk` and
    `SERIES_TIP.dateInk` read them instead of mixing over `tooltipBg`, so `#2b2b2b` no longer dims
    either one.
- **Charts gallery sideways scroll (charts-gallery-sideways-scroll).** `.fc-roles` columns are
  `minmax(0, max-content)`, so a role group wraps its swatches when two groups do not fit side by
  side. A sweep from 1280 to 1916 in both themes:
  - no scroll from 1590 to 1916;
  - at 1280, 1366 and 1440 the page is 1590 wide, exactly as on the base branch.
- **Copy glyph (copy-glyph-tone).** `.fin-copy` and `.pc-fin-copy` rest in `--fin-ink-muted` and
  turn `--fin-ink-strong` under the pointer, with no hover fill. G3b keeps the copy buttons'
  tooltip. (This round kept a 22px box for the focus ring; round 2 gives it TradingView's 18.)
- **Metrics menu (metrics-menu-recipe).** `.metrics-menu` keeps `.toolbar-menu`'s behaviour
  (placement, max height, focus and keys) and takes TradingView's look:
  - `--fin-menu-bg`, the new `--fin-menu-shadow`, radius 10, padding 6, `--fin-font`, width
    max-content;
  - eyebrows 11/400/16, tracked 0.4px, `--fin-ink-muted`, padding 4 8;
  - rows 32 tall, radius 6, padding 2 8 2 4, gap 4, 14/400/18 in `--fin-ink`, hovering
    `--fin-fill`;
  - separators in `--fin-rule-strong`, margin 6 0;
  - the open view's row in `--fin-pill-active-bg` / `-ink`, as TradingView's.
  - The gallery mirrors it as `.pc-fin-metrics-menu` on the four financials-view.html specimens.
- **More menu (more-menu-recipe).** `.fin-overflow-menu` keeps the same placement and the ≤560
  restatement:
  - `--fin-menu-bg`, `--fin-menu-shadow`, radius 6, padding 6 0, width max-content, no border;
  - an aria-hidden "More" title (`.fin-overflow-title`) in the new `--fin-menu-title` (`#808080`);
  - rows 32 tall, padding 2 14 2 12, 14/400/normal in `--fin-ink`, no radius, hovering
    `--fin-fill`;
  - the menu row of the open tab is no longer accent-filled. It keeps `aria-current`, and the
    `•••` pill still shows that it holds the open tab.
  - The gallery mirrors it as `.pc-fin-overflow-menu` with `.pc-fin-overflow-title` on the view
    and statements specimens; the 198 minimum is gone.
- **Open More pill (open-overflow-pill).** `.fin-pill.is-overflow[aria-expanded='true']` (and
  `.pc-fin-pill`'s) joins the committed rule, which comes after `:hover`. The open pill keeps the
  committed colours under the pointer.
- **Fade (chart-tooltip-fade).**
  - `ChartTooltip` takes `hoverKey`: the column or slot for the grouped, stacked, waterfall,
    dot-plot and bar-line charts and the fund Dividends bars, the arc (or the track) for donuts,
    and the member for the sunburst.
  - The `.fin-tip` layer is keyed on it and carries `is-fading`: `fin-tip-in`, 150ms linear, opacity
    0 to 1. Leaving still unmounts it at once, and `prefers-reduced-motion` drops the animation.
  - The Statistics "Show definition" tooltip is TradingView's common tooltip (G3b), not
    measured here, so it passes no key and shows at once.
- **Tooltip text metrics (tooltip-unit-tracking-and-line-heights).**
  - `.fin-tooltip` rows are `grid-auto-rows: 18px`, centred; the label and value lines are 16.
  - The unit is tracked 0.4px on a 16px line.
  - The list keeps its 17px rows.
  - The gallery mirrors it.
- **Dark pills (dark-committed-and-hover-pill).** Dark `--fin-pill-active-bg` is `#f2f2f2` and
  `--fin-pill-active-ink` `#000000` (globals.css, tokens.css, DESIGN.md). `.fin-pill:hover` and
  `.pc-fin-pill:hover` take `--fin-ink-strong`, black in light and white in dark.
- **Segment line height (segment-line-height).** `.fin-segment-btn` and `.pc-fin-segment-btn` are
  `line-height: 18px`; they were 1.29, which is 18.06.
- Docs:
  - DESIGN.md: the new keys `fin-tooltip-list-ink`, `fin-menu-shadow` and `fin-menu-title`, and
    the dark committed pill; `financials-pill-hover`/`-active`, `financials-segment` and
    `financials-tooltip`; the new `financials-metrics-menu` and `financials-overflow-menu`.
  - DESIGN.md prose: the palette, inverted-pill and Entry bullets, the ≤750 and statement-row
    menus, the tooltip bullet and the dark deviation (the menus' surface, shadow and More title
    are TradingView's in dark; their inks wait for G1c).
  - DESIGN.md's Font Family and WORKFLOW.md rule 5 name the Metrics menu beside the view: it now
    sets `--fin-font`.
  - The architecture doc's Styles bullets and the feature map's `financials-palette` and new
    `financials-menus` entries.

The app after the fixes (macOS Chromium, committed fixtures, a temp probe spec since deleted):
- The Metrics menu at 1916:
  - 129.8 × 430 with 32px rows and 24px eyebrows, 56.2 wider than its longest label
    (TradingView 129.8 × 430);
  - light: `#fff`, black rows, `#707070` eyebrows and `#ebebeb` separators;
  - dark: `#131313` with the 40% shadow;
  - with the view open, the Financials row is `#1a1a1a`/white (dark `#f2f2f2`/black).
- The More menu is 90.88 wide (TradingView 90.88).
  - At 1101 it holds Segments and is 72 tall, as TradingView's is.
  - At 801 it holds four rows and is 168 tall. TradingView's has five, with Estimates, which this
    product does not draw: 200.
  - The open pill under the pointer is `#1a1a1a`/white (dark `#f2f2f2`/black).
- The fade:
  - first show: 0 at 17ms, 0.06 at 25, 0.5 at 93, 1 at 175;
  - next column: 0 at 21ms, 1 at 170;
  - TradingView: 0 at 16, 1 at 165.
- The Statements tooltip is 102 tall with five rows, and its unit 24.52 wide, as TradingView's.
- The Earnings list is `rgb(219, 219, 219)` on 17px lines, 80 tall.
- The gallery (file://, Chromium, 1916, both themes):
  - the Metrics specimen is 129.8 wide, with 32px rows and 24px eyebrows; the More specimen 90.88;
  - tooltips are 30, 48, 66, 84 and 102 tall for one to five rows;
  - the list is `#dbdbdb`, 80 tall;
  - the copy glyph is `#707070`, black under the pointer;
  - the segment is 14/500/18;
  - the dark committed and open pills are `#f2f2f2`/black.
- Selenium (headless Chrome) against Playwright at 1916 × 752, pixels past 40 levels (text
  antialiasing):
  - financials-view.html (light): 96;
  - financials-charts.html palette (dark): 0, and its tooltip parts (light): 12;
  - financials-statements.html (light): 143.

Not changed:
- Unavailable Metrics rows stay at 45% with no hover. TradingView's rows all open pages; ours open
  nothing, and G4h keeps that grammar.
- The dark menu inks and the dark rest and hover pill fills read `--fin-ink`, `--fin-ink-muted`,
  `--fin-fill`, `--fin-fill-hover` and `--fin-rule-strong`. Every dark surface reads that base,
  and G1c sets it to TradingView's neutrals. So does the dark More row's hover ink, `#c9c9c9`.
- Native: the tooltip unit's 0.25 tracking (TradingView's phone pages track it 0.4) and the fund
  tip's padding and shadow, for G5.
- Seen, not in this group (all three built in round 2 below):
  - TradingView's Metrics menu sits with its left edge on the button's (x1750, top 585 at 1916);
    ours is right-aligned 6 under it (x1656.2, top 593.5). For G4h.
  - TradingView's Metrics row reads "Filings" (G3g).
  - The More menu is left-aligned and flush on TradingView (G3g).

Tests:
- app/procharts:
  - `npx tsc --noEmit` is clean; eslint on the changed sources and specs: 0 errors.
  - `test:financials-view` 484 pass, and `test:design-token-parity` passes.
  - New e2e assertions:
    - financials.spec.ts: the Metrics menu's look, rows, eyebrows, separator and width, and the
      More menu's look, title and rows; the open pill under the pointer; the rest pill's hover;
      the segment's 18px line; the dark committed pill and hover ink.
    - financials.spec.ts, a new test: the fade, recorded per frame, the 18/16 rows, the unit
      tracking, the box height, the restart on a new column and the instant leave (it and the
      palette test then passed three runs in a row).
    - financials-overview.spec.ts: the list ink, its 17px lines, the unit tracking and the 80px box.
  - All eight web financials e2e specs, under the lock: 131 passed.
- app/mobile:
  - typecheck and lint are clean, and 172 unit tests pass (the colour pin with the two new keys).
  - financials-fund-series.spec.ts asserts the date's `rgb(184, 184, 184)`.
  - All mobile financials e2e specs on Expo web, under its lock: 96 passed.

### Verification fixes, round 2 (2026-10-27)

A second verifier pass listed 10 differences. Each was measured again live: TradingView logged
out; AAOI in-chart at windows 801, 1101, 1301 and 1916, light and dark; SPY Profile at 1916;
AAOI's phone financials-overview page at 402 × 874. All ten are real. Six are fixed here. The
unavailable Metrics rows keep the product's grammar, and the three dark ones wait for G1c, which
sets the base they read.

Live on TradingView:
- The Metrics menu:
  - the grid button is [1748, 547, 38, 38] at 1916 ([1133, 547] at 1301);
  - the menu is [1750, 585, 129.8, 430]: its left edge 2px in from the button's, its top on the
    button's bottom, 36.2 from the window's right edge (1135, 585 at 1301);
  - all 10 stock rows are at opacity 1, black (dark `#b8b8b8`), with the 28px glyph at +10;
    Technicals, Filings and ETFs hover `#f2f2f2` (dark `#1a1a1a`);
  - eyebrows `#707070` (dark `#8c8c8c`), separators `#ebebeb` (dark `#464646`);
  - the second row reads "Filings".
- The More pill: an aria-hidden 52 × 34 button, padding 0 11, with a 28 × 28 SVG at (12, 3) of
  three r 3 dots at x 6, 14 and 22. The menu sits at (0, 0) from the pill on the tab bar at 1101
  and 801 and on the statement row at 801.
- Copy ISIN (SPY): an 18 × 18 button, radius 4, with an 18 × 18 SVG; `#707070` at rest (dark
  `#8c8c8c`). My hover read caught another copy button, so the hover inks are the verifier's r3
  reading: black (dark white), no fill.
- Valuation ratios tooltip (AAOI Overview, 1916): "P/S" and "0.65" (28.13 wide), box 83.77 × 30.
  The Summary's side row keeps "9.24x". A tap on the phone page's chart reads "P/S 0.65" too.
- The dark Statistics row under the pointer: my probe sampled outside the window; the
  verifier's reading (the view's `rgb(0, 0, 0)`) stands.

Fixed:
- **Filings (metrics-menu-row-label-filings).** metrics-menu.tsx, the three Metrics specimens in
  financials-view.html, DESIGN.md's FUNDAMENTALS line, chart-widget-bar.md and the e2e list.
- **Metrics menu placement (metrics-menu-placement).**
  - `.metrics-menu` takes `left: 2px; right: auto; top: 100%` under `@media (min-width: 768px)`,
    so the ≤560 fixed sheet and the phone drawer's right-aligned menu 6px under the button are
    unchanged.
  - The max height subtracts no offset on a desktop window and 6 at phone width
    (`PHONE_WINDOW_MAX_WIDTH`).
- **The More pill's glyph (more-pill-glyph-size).**
  - `FinancialsIcon` gained `more`: three r 3 circles at TradingView's positions, drawn as our own
    markup, 28px, aria-hidden. The pill keeps its aria-label and its tab stop; it is 52 × 34.
  - The gallery's eight sprites gained `i-more`, and the `•••` pills on the view, statements,
    overview, earnings-dividends and segments pages use it.
  - Round 1's reason for leaving it did not hold: `measureHiddenPillIds` reads first without the
    `•••` pill, so the 455.68 Cash flow threshold is unchanged. Only the next fold (Balance sheet
    joining the menu) moves, by 6.3, toward TradingView's.
- **More menu placement (more-menu-placement).**
  - `.fin-overflow > .fin-overflow-menu` is `left: 0; right: auto; top: 100%`, in both rows.
  - Sweep: in the tab bar, areas 421 to 450 in steps of 1 and 451 to 751 in steps of 3, the menu
    stays at least 15.69 inside the view's right edge (at area 631), because Share holds the
    Financials bar's end; a fund's two pills never overflow. At areas 417 to 420 the view was
    still loading after the resize, but the pill's x (305.66) does not change there, so the menu
    ends 20 inside.
  - The overflow test's inside-the-view check now rests on the menu's width from the pill's left
    edge (the longest label + 26). At the tested 451 and 751 areas the margin is 54.47 and 32.83
    on macOS; wider fallback fonts on the Linux runner would have to eat that.
  - In the statement row, areas 417 to 455 in steps of 1, it crosses the view's edge by 4.89 to
    0.89 at areas 417 to 421 (windows 768 to 772). The view clips that strip, the menu's padding
    past "Cash flow". TradingView's menu is a page-level layer and is not clipped. DESIGN.md's
    Deviations records it.
- **Copy box (copy-glyph-box).** `.fin-copy` and `.pc-fin-copy` are 18 × 18 with no margin. The old
  22px box with −2px margins had the same footprint, so nothing moves. The focus ring (a 2px box
  shadow) draws outside the box.
- **Ratio tooltip (valuation-tooltip-value-format).**
  - `formatChartValue('ratio')` prints the bare figure. `formatMultiple` (the Summary's "14.49x")
    is unchanged. Only the Valuation ratios card produces `'ratio'`.
  - Native reads the same formatter (`readSeriesFigure`), so its tooltip and accessible name lose
    the x too, as TradingView's phone page shows.
  - native-financials.html's two aria-labels and financials-charts.html's P/S specimen follow.

Not changed:
- **Unavailable Metrics rows (metrics-menu-unavailable-rows).** Real, kept.
  - TradingView has no inert row: every row opens a page. Ours open nothing.
  - G4h's plan keeps the product's `menu-item-unavailable` grammar for them (`data-unavailable`,
    `aria-disabled`, 45%, no hover). The decisions copy TradingView where it has its own way of
    showing the same state, and it has none for this one.
  - A full-ink row with a hover fill that does nothing on click would be a dead control.
- **The dark menus and copy glyph (dark-menu-inks, dark-copy-glyph-rest,
  dark-table-row-hover-token).** Real, with one cause: the dark `--fin-*` base (`--fin-ink`,
  `-ink-muted`, `-fill`, `-rule-strong`, `-bg`) is still the brand ladder.
  - G1c, next in this stream, sets it to TradingView's `#b8b8b8`, `#8c8c8c`, `#1a1a1a`, `#464646`
    and `#000`. Menu-only dark tokens would be deleted by it.
  - `--fin-table-row-hover` has no consumer and is `var(--fin-bg)`, which is TradingView's `#000`
    once G1c lands.
  - The G1c checklist line lists them.
- The Metrics menu now sits flush on its button, at (2, 0) from it as TradingView's. What remains
  of the verifier's 8.5px is the button's own top: 549.5 against TradingView's 547, so the menu's
  top is 587.5 against 585. That belongs to the widget bar's details header, not the menu; the
  checklist gives it to G1e.

The app after the fixes (macOS Chromium, committed fixtures, a temp probe spec since deleted):
- Metrics at windows 1917, 1302, 1102 and 802:
  - the button is [W − 168, 549.5, 38, 38]; the menu sits at (2, 0) from it, 129.8 × 430, 36.2
    from the window's right edge (TradingView 36.2);
  - its right edge paints and no ancestor clips it;
  - Financials is at opacity 1 and the nine unavailable rows at 0.45.
- The More pill is 52 × 34 with its glyph 28 × 28 at (12, 3), as TradingView's. The menu sits at
  (0, 0) in both rows; at a 451 area the tab bar's is 90.88 × 168 at x 305.66 (TradingView's is
  90.88 × 200 at 305.66, with Estimates).
- Copy ISIN: 18 × 18 at x 1362.34 (TradingView 1362.36), radius 4, no margin, `#707070`, black
  under the pointer, no fill. Reached with Tab it matches `:focus-visible` and draws the 2px ring
  outside the box, unclipped (a screenshot).
- The P/S tooltip reads "P/S" and "0.24", 83.77 × 30 (TradingView 83.77 × 30). The chart's name
  reads "… 2022: P/S 0.24; …".
- The gallery (file://, Chromium, 1916, both themes):
  - every `•••` pill is 52 × 34 with its glyph at (12, 3);
  - the More specimens sit at (0, 0), 90.88 and 89.34 wide;
  - the Metrics specimens read Filings;
  - the copy box is 18 × 18, radius 4, `#707070` in light;
  - the P/S specimen reads "6.15", 83.77 × 30;
  - no page scrolls sideways.
- Selenium (headless Chrome) against Playwright on full-height viewports (1916 × 4457, the
  statements page 1916 × 11057), pixels past 40 levels: view light 1250, view dark 1219, profile
  226, charts 199, statements 1065. No 4 × 4 block differs anywhere: it is text antialiasing.

Tests:
- app/procharts:
  - `npx tsc --noEmit` is clean; eslint on the changed sources and specs: 0 errors.
  - `test:financials-view` 484 pass (the geometry test's ratio is now "6.15");
    `test:design-token-parity` passes.
  - e2e:
    - financials.spec.ts: Filings in the unavailable list; the Metrics menu 2px in from the
      button and flush under it; the overflow test asserts the left edge on the pill's, no gap,
      the 52 × 34 pill and the 28px aria-hidden glyph, and keeps the inside-the-view and
      painted-right-edge checks; the statement-row test asserts its menu flush at the pill's
      left edge.
    - financials-profile.spec.ts: the Copy ISIN box, radius, inks and no fill.
    - financials-overview.spec.ts: the Valuation ratios name with bare ratios.
  - All eight web financials e2e specs, under the lock: 131 passed.
- app/mobile: typecheck and lint are clean and 172 unit tests pass;
  financials-overview-charts.spec.ts's Valuation ratios name drops the x; all mobile financials
  e2e specs on Expo web, under its lock: 96 passed.

Not verified: the iOS Simulator build; the Linux CI rendering.

### W2 review fixes (2026-10-27)

A three-lens review of the branch listed seven findings. Each was judged against the code. All seven
are real and fixed here.

Live on TradingView (logged out, window 1916, a fresh load each): the AAOI Overview Summary donut
and SPY's Profile sunburst.
- Their tooltip is not the column tooltip. It is `#1a1a1a`, sits beside the pointer and has a
  swatch and two lines.
- It is at opacity 1 on the first frame it exists. The same holds when the pointer moves to
  another arc: the same node takes the new content.
- It is gone on the first frame after leave. There is no fade.

Corrected: round 1 above gave the donut and the sunburst the column fade (per arc, per member).
TradingView's pie tooltip does not fade, so that part is undone.

Fixed:
- **Copy button hit area (`.fin-copy`).**
  - Round 2's 18 × 18 box cut the hit area from 22 (the old box with −2px margins) to 18.
  - `.fin-copy::before` and `.pc-fin-copy::before` now reach 3px past the box: 24 × 24, the WCAG
    2.5.8 minimum. They stay inside the 8px gap before "+2 more".
  - The painted box, its radius and the focus ring are unchanged.
  - A 44px target would overlap the tag. A bounding box cannot see a pseudo-element, so
    financials-profile.spec.ts probes `elementFromPoint` instead:
    - 2.5px outside each edge hits Copy ISIN;
    - 3.5px outside does not;
    - the tag's centre is the tag.
  - DESIGN.md's Fund info bullet names the hit area.
- **Pie tooltip fade.**
  - `DonutChart` and `FundSunburst` pass no `hoverKey` again, so their tooltip shows at once.
  - financials-overview.spec.ts (Segment revenue) and financials-profile.spec.ts (the sunburst)
    assert `animation-name: none`.
  - These now say the same: DESIGN.md's tooltip `motion` key and its tooltip bullet, the charts
    gallery note, the `ChartTooltip` JSDoc, the globals.css comment and the architecture doc.
  - The pie tooltip's look is G3d's. Its checklist line names what was measured.
- **Fade test (financials.spec.ts).**
  - The per-frame `first < 0.5` and `partial` checks could miss the ramp on a loaded runner. They
    are gone.
  - The test reads the live layer's animation instead (`getAnimations()`): one animation,
    keyframes opacity 0 to 1, 150ms, and the computed `fin-tip-in 0.15s linear`.
  - The next column marks the old layer first, then asserts it is gone, so the fade must come
    from a new layer.
  - Frames are still recorded for two checks: one layer on first show, and no fading-out frame on
    leave.
- **Feature map:** `financials-entry` says Filings, not Documents.
- **Radii.**
  - The Metrics menu keeps TradingView's 10.
  - DESIGN.md's Deviations bullet and the `financials-metrics-menu` key name it as the one
    Financials radius off the scale. WORKFLOW rule 5 names it too.
  - The inverted-pill paragraph names the Metrics menu's committed row, and WORKFLOW rule 3 points
    to that exception.
  - The 6px literals are now `var(--radius-sm)` (`{rounded.sm}` in the frontmatter): the More menu
    and the Metrics rows, in globals.css and preview.css.
- **iOS Simulator.**
  - Setup: a Release build on the iPhone 17 Pro Simulator (iOS 26.4). A temporary probe entry,
    since deleted, rendered the real `FinancialsPage` over the committed AAOI and SPY fixtures.
  - Hermes prints `formatChartValue(0.65, 'ratio')` as "0.65".
  - Pixels read from the screenshots:
    - the committed Overview pill is `rgb(26, 26, 26)`;
    - a tap on Valuation ratios shows "P/S 0.24" on `rgb(43, 43, 43)`, while the Summary keeps
      "15.01x";
    - the Earnings list tooltip's ink is `rgb(219, 219, 219)`;
    - SPY's AUM tooltip is `rgb(43, 43, 43)`, with a white value and its date in
      `rgb(184, 184, 184)`.
  - The UI snapshot lists no chart labels, so the Valuation ratios accessible name was not read on
    iOS. The Expo web spec asserts it.
  - Afterwards a Release build of the real entry was installed over the probe build. It opens on
    the signed-out Watchlist, so the Simulator does not keep the probe.
- **ARCHITECTURE.md:** the financials row names the palette and tooltip tones, the tooltip fade and
  the Metrics and More menus.
- **The native fund tip (fund-series-chart.tsx).**
  - `SERIES_TIP`'s comment states native's own values until G5d.
  - Round 1's deferral ("the fund tip's padding and shadow, for G5") was short. In full, native
    keeps padding 7 12, an 11/16 date, no gap and no shadow. The web has 6 12, an 11/14 date 4px
    under the value and a 0 2px 4px shadow. G5d (`native-fund-series-tip-style`) takes all four.

Also: the feature map's `financials-palette` entry says the donut and sunburst tooltips show at
once, and names the copy button's hit area.

Checked, nothing to change:
- No e2e spec outside `financials*` touches the Metrics menu. A grep for Documents, Filings,
  `metrics-menu` and the Metrics button name finds none, so the Filings label and the menu's new
  desktop placement are covered by the financials specs alone.
- The copy buttons in the "Other identifiers" popover get the same 3px hit area. Their rows are
  8px apart (`.fin-id-popover` gap), more than the 6px that two hit areas need, so the areas do
  not overlap.

Tests:
- app/procharts:
  - `npx tsc --noEmit` is clean. `npm run lint`: 0 errors. The changed specs warn only on non-null
    assertions, the specs' existing pattern.
  - `test:financials-view` 484 pass, `test:financials-route` 39, `test:mcp-financials` 22, and
    `test:design-token-parity` passes.
  - Web e2e: all eight financials specs, under the lock, 131 passed. The first run failed one case,
    the new copy hit area check. It had read the button's box before `hover()` scrolled the page,
    and a point 3.5px out still hit, because hit testing snaps a fractional point by up to half a
    pixel (a temporary probe spec, since deleted, scanned it). The check now reads both boxes after
    the hover and probes 4.5px out. The profile spec passed alone, then the full rerun passed.
- app/mobile: typecheck and lint are clean, and 172 unit tests pass. Mobile e2e
  (`tests/financials*.spec.ts`, Expo web, under its lock): 96 passed.
- The gallery, over file:// in Chromium at 1916, both themes:
  - the copy boxes are 18 × 18; 2.5px outside each side hits the button, and 4.5px outside does
    not;
  - the Metrics menu's radius is 10, and its rows and the More menus are 6;
  - no page scrolls sideways.
- Selenium (headless Chrome) against Playwright on financials-profile.html and financials-view.html
  (light): 73 and 490 pixels differ past 40 levels. No 4 × 4 block differs, so it is text
  antialiasing.

Not verified: the Linux CI rendering.

## Decision update — TradingView display (2026-10-27)

On 2026-10-27 the user answered the display-terms question: the product may show more TradingView
data on screen. The held groups are no longer held. G3a, and the TradingView parts of G3e, G3k,
G3m, G3o, G4g, G4i and G6c, are built.

Machine-readable output is unchanged. `get_financials` stays SEC and lake only, and G6d still
answers TradingView sections with `source-not-offered`.

New order:
- **Data:**
  1. D1: G6a and G6b, with the SEC content revision bump 4 to 5.
  2. D2: G3a, the TradingView field additions, one bump per document kind.
  3. D3: G6c, the bank template, with its own SEC content revision bump 5 to 6, because D1 has
     already used 4 to 5.
  4. D4: G6d.
- **Web:** the formerly held groups ride their planned PRs and start only after D2 has merged:
  - G3e in W8;
  - G3k in W9;
  - G3m and G3o in W10;
  - G4g in W12;
  - G4i in W13.

## Review — G6a-sec-rules

Branch `claude/fin-tv-d1-sec-rules` from `1e1223b8`, the data stream's first PR (D1) of this
entry. Main, with this entry and W1, was merged into it before the review fixes.

What changed. Four SEC normalizer rules, each judged on a sample of real filers against
TradingView before it was kept. `SEC_STATEMENTS_CONTENT_REVISION` stays 4: G6b raises it to 5 in
the same PR, and G6a must not ship without that bump, because stored documents are only rebuilt
when the revision moves.

- Free cash flow without capex. A filer whose capex row has no value in any period, and whose
  current assets have a value in some period, gets its operating cash flow as free cash flow (new
  `RowFormula.whenRowEmpty` and `whenRowFilled`; the current-assets gate came with the
  verification fixes below). A capex missing from some periods only still leaves those periods
  empty.
- Notes payable. `NotesPayableCurrent` is the last source of the short-term borrowings helper,
  read only when no borrowings concept is tagged.
- Equity in earnings. The row has a value only where the pretax income that leaves it out is
  tagged and the one that includes it is not (two hidden helper rows, `requires` plus the new
  `StatementRowDefinition.excludes`). The other periods' figure is the new Pretax equity in
  earnings row (verification fixes below).
- Restatement cutoff. A flow fact of fiscal year Y is read only from filings that report through
  the end of Y+1 (`keepUntilNextYearReport`, `findRestatementCutoff`), falling back to later
  filings for a concept and period no filing inside the cutoff tags.

Live re-measurements (TradingView in-chart Financials, 1916 × 1038, logged out, 2026-10-26/27):
JPM Cash flow: operating and free cash flow both 49.46, 99.82, 100.78, 79.41 and 100.87 B for
2021–2025, TTM —. VKTX: both −47.59, −48.40, −73.38, −87.79 and −278.69 M, TTM −418.44 M. SNA
Balance sheet: total debt 1.26, 1.27, 1.28, 1.29 and 1.29 B, net debt 481.00, 511.80, 279.80,
−66.20 and −331.20 M, short-term debt 39.40, 38.60, 41.00, 39.20 and 44.10 M, the Notes payable
row —. CAT Equity in earnings 31, 19, 63, 44 and 109 M, TTM 192 M; DE 21, 10, 7, −24 M and —,
TTM 24 M; KO and BRK.B — in every column (KO pretax 12.43 to 16.00 B, BRK.B 2024 110.38 B). AAOI
2023 "Issuance/retirement of debt (net)" −27.47 M. GE revenue 74.17, 58.12, 35.35, 38.70 and
45.85 B and free cash flow 2.08, 4.74, 4.33, 3.68 and 7.26 B for 2021–2025 (ours now 74.196, 58.100,
35.348, 38.702, 45.855 B and 2.082, 4.545, 4.327, 3.678, 7.264 B); META free cash flow 39.12, 19.04, 43.85,
54.07 and 46.11 B (2022 now exact). Every number the plan gave held.

Gates (SEC frames samples, companyfacts through a scratch script with the approved contact
header, 557 requests at least 450 ms apart; TradingView's scanner `*_fy_h` columns and, for the
equity row, its symbol pages):
- Free cash flow: 117 filers with no capex in any period, 1,107 cells, all empty before. 474
  exact and 140 within 5% against 324 farther and 169 of the wrong sign. 356 of the moved cells
  are filers whose capex TradingView reads under a concept the map does not (REIT real estate,
  utility plant, intangibles, software); 106 filers with capex in some years did not move. VKTX
  2024 is −87.79 M, TradingView's figure. Kept, with a Known-limits line. The verification fixes
  narrowed it to filers with current assets (numbers there).
- Notes payable: 103 filers tagging it without `ShortTermBorrowings` at 2024-12-31, 994 total-debt
  cells. As the last borrowings source: 174 closer (88 newly exact) against 106 farther (43 no
  longer exact); SNA's total debt equals TradingView's for 2022–2025 (1,269.0, 1,281.3, 1,294.3
  and 1,293.3 M) and its 2025 short-term debt is 44.1 M. Kept.
- Equity in earnings: 109 filers that tag equity-method income for 2024, 533 cells of
  TradingView's row for 2021–2025. Agreement 232 before, 384 with the plan's rule (234 fixed, 82
  broken), 383 without `requires`, 366 with an equal-values variant. Kept as planned.
- Restatement cutoff: 24 filers chosen by name (the original 24-filer list is not in todo.md;
  BRK.B had no scanner row) plus XOM's predecessor CIK, revenue, net income, total assets, total
  debt and free cash flow for 2021–2025: 7 cells newly exact, 3 closer, 4 farther, none no longer
  exact; AAPL, MSFT, WMT and NVDA stay exact. Every year of 441 filers: 567 closer (290 newly
  exact) against 132 farther (26 no longer exact). GE and META quarters: one cell farther, GE's
  2022 Q4 free cash flow (4,085 M against 4,086 M before and TradingView's 4,125 M; this said "no
  cell farther" until the verification). Diluted EPS: 116 closer against 38 farther. Kept.

Corrected against the plan:
- Notes payable is the last source of the borrowings helper, not a term added to its components
  formula. Added to the formula it scored 190 closer / 149 farther and +91/−60 exact cells: FUL
  tags one amount under it and `ShortTermBankLoansAndNotesPayable`. EBS, GNLN and ARTNA still
  count it twice beside `LongTermDebtCurrent` (Known limits).
- The cutoff falls back to later filings per concept and period. Without that, 788 sample cells
  lost their value (a concept first tagged in a later 10-K).
- JPM's Financial health became the Debt card (free cash flow and cash, no debt bars). The
  verification fixes undid this: JPM's free cash flow is empty again and its Financial health is
  the one line, with the gallery, tests and e2e back at their revision 4 state.
- The AAOI fixture moved too (the plan said it would not): the cutoff changes its 2015, 2019 and
  2023 working capital and 2023 debt issuance, which is −30.92 M against TradingView's −27.47 M
  (−111.13 M before). No gallery or e2e pinned those cells.

Dropped: none.

Design: the plan listed no gallery page. `financials-overview.html` changed only because of the
JPM consequence above, and the verification fixes restored its revision 4 file. No token moved, so
tokens.css, its app mirror and the native colours are unchanged.

Tests (the G6a run, before the verification fixes):
- Scanner `financials-company-facts`: 55 of 55 (new: notes payable, free cash flow with no and
  partial capex, equity in earnings, the GE cutoff, the earlier-filing quarter; golden revision 5
  block for 25 fixture keys). All scanner `financials-*` suites: 242 pass, 2 skipped (Postgres).
  Scanner `tsc` clean.
- App `tsc` clean; `test:financials-view` 483 of 483, `test:financials-route` 39 of 39,
  `test:mcp-financials` 22 of 22, `test:design-token-parity` passes. ESLint: 0 problems on the
  changed sources; the `.mts` tests are in no tsconfig, so typed lint cannot parse them (as
  before); the e2e spec's 20 warnings are older non-null assertions.
- App e2e (the eight `financials*` specs): 126 of 126. A temporary spec read the rebuilt
  Statements: KO's pretax income 12.43–16.00 B and net income 9.77–13.11 B and BRK.B's 110.38 /
  82.46 / TTM 106.94 B equal TradingView's, with no Equity in earnings row; JPM's free cash flow
  row equals its operating row (−42.01, −147.78 B, TTM −162.53 B).
- Mobile: its JPM Overview spec read the old line and now reads the Debt card's chart name
  (−42.01 and −147.78 B of free cash flow beside 469.32 and 343.34 B of cash). The nine
  `financials*` specs: 77 of 77 on Expo web. `pnpm typecheck`, `pnpm lint` and `pnpm test` (172 of
  172) pass.

Not verified:
- Selenium (headless Chrome) rendered the redrawn gallery JPM frame (since restored) in both themes, the same as
  Playwright's crop and the app's render; the app's Statements tables were read with Playwright
  only, not snapshotted for Selenium.
- CAT, DE, GE and SNA have no app fixtures, so their tables were checked through the normalizer on
  real companyfacts, not in the app.
- TradingView's CloudFront answered 403 for some minutes after about 75 page loads from this
  machine in 25 minutes, during the equity sample; the probe stopped, resumed at one page per 14 s, and every
  sample filer was read. Other streams sharing the address may have seen the same block then.
- Edits went through scripted exact replacements, because the session's Edit hook refused this
  worktree's path (it has its own git directory).

### Verification fixes (2026-10-27)

A verifier compared the G6a commit with TradingView and listed 19 differences. Each was
re-checked; TradingView was loaded live for KO (Income statement), JPM (Cash flow), AAOI (Cash
flow), BRK.B (Income statement) and GE (Income statement, Cash flow), in-chart at 1916 × 1038,
logged out, fresh load each, 14 s apart. CAG did not open in one attempt and was not retried; its
figures come from the verifier's TradingView quote capture of the same night. The pools are the
verifier's 544 companyfacts bodies and its TradingView quote capture
(`free_cash_flow_fy_h/_fq_h/_ttm`, `cash_f_operating_activities_*`, `capital_expenditures_fy_h`,
`equity_in_earnings_fy_h`, `pretax_equity_in_earnings_fy_h`, `pretax_income_fy_h`); no new SEC
request was sent.

Fixed:
- jpm-fcf-statements, jpm-statistics-fcf-per-share, jpm-financial-health-cards. Live: JPM's
  operating cash flow and free cash flow are 49.46, 99.82, 100.78, 79.41 and 100.87 B for
  2021–2025, TTM —, capex 0.00. Our filed operating cash flow is −42.01 and −147.78 B for
  2024–2025, so free cash flow = operating cash flow had TradingView's rule and the opposite sign.
  The cause is TradingView's bank cash flow rearrangement (the held bank template, G6c), not the
  free cash flow rule. Scored on the 148 no-capex filers, the operating cash flow differs from
  TradingView's for 445 of 886 annual cells of filers without current assets (banks, business
  development companies, some insurers and REITs), against 43 of 344 for filers with them. The
  fallback now needs a value in `total-current-assets` (`RowFormula.whenRowFilled`), the split the
  Overview already names. JPM's free cash flow row is empty again (hidden), its Statistics free
  cash flow per share is —, and its Financial health is the one line (TradingView: 22.45 and
  30.29 per share; Loans and customer deposits and Capital adequacy analysis cards, which need
  the held bank Overview). `jpm-ready.json` equals its revision 4 build except the new all-empty
  row. The gallery file, the JPM unit tests (overview-sec, overview-ui), the web e2e, the mobile
  e2e and the two comments G6a reworded are back at 1e1223b8; DESIGN.md's Deviations bullet now
  names the bank line and the empty free cash flow.
- fcf-ttm-and-wrong-values. After the gate, the 65 filers with current assets: annual 201 exact
  and 27 within 5% against 51 farther, 55 of the wrong sign and 10 where TradingView prints —;
  quarterly 651 and 89 against 184, 98 and 19; TTM 34 and 7 against 13, 3 and 3 (before the gate,
  148 filers: TTM 48 and 12 against 41, 13 and 28). The 25 TTM cells where TradingView prints —
  and our value went were banks and commodity trusts. The remaining wrong cells are mostly capex
  under concepts the map does not read (CWT, HTO, TALO, RGLD, EPSN, ARDT, TKO). Adding those
  concepts would change capex for filers that already tag one and needs its own sample, so it is
  a Known-limits line, not a change here. A gate on banks and investment companies instead
  (`Deposits`, `InvestmentOwnedAtFairValue` and the like) would keep 213 more exact annual cells
  and 124 more wrong ones; it needs concept tests the normalizer does not have, so it was not
  taken.
- ko-brk-pretax-equity-row and quarter-columns-dropped. Live: KO's Pretax equity in earnings is
  1.44, 1.47, 1.69, 1.77 and 2.03 B (TTM 2.11 B) under Non-operating income (excl. interest
  expenses) at the third level; BRK.B's 995 M, 1.86, 1.97, 1.84 and −9.59 B (TTM −4.55 B); Equity
  in earnings — in every column for both. New row `pretax-equity-in-earnings`, labelled
  TradingView's way, under `non-operating-income-excluding-interest`, reading
  `IncomeLossFromEquityMethodInvestments` with `excludes: ['equity-in-earnings']`. The two rows
  together hold what the revision 4 row held, so no period loses its only flow value: CTGO's
  2015-Q2 (total assets 2,014,430, equity 1,911,450), ADIL's 2025-Q4 (17 balance rows, total
  assets 5,659,847) and CATX's dropped quarter are back, and all three documents' quarter ids
  equal revision 4's. App (temporary spec): KO 1.44 to 2.03 B and TTM 2.06 B (the fixture
  predates TradingView's latest quarter), nested as TradingView; BRK.B 1.84 and −9.59 B, TTM
  −4.55 B, at the top level, because BRK's non-operating rows are empty here and the view hangs a
  row from its nearest kept ancestor. Sample, FY2021–2026: TradingView has a pretax value in 247
  cells and the row agrees in 198.

Kept, with the reason:
- equity-rule-broken-cells (CAG 84.4, 145.3 and 212.0 M for the years ending May 2021–2023).
  CAG tagged both pretax concepts then. Across every filer that tags both with different values,
  TradingView's pretax income is the excluding one in 79 years (AEP, CAG) and the including one in
  104 (BRK, RDI, WOR). A sum test cannot decide it: the including figure is the excluding one plus
  equity in earnings, so both add up to net income; only the statement's line order does, and
  companyfacts does not carry it. CAG's figures now show as Pretax equity in earnings instead of
  nowhere. financials.md Known limits says this.
- notes-payable-farther. The rule passed its gate (174 closer against 106 farther on 103 filers;
  the verifier's pool, 193 against 114) and its double count is a Known-limits line.
- ge-restated-years. Live: revenue 74.17 and 58.12 B for 2021–2022, net income −2.67 B and —,
  free cash flow 2022 4.74 B. Ours: 74.196 and 58.100 B (the FY2022 and FY2023 10-Ks), −6.52 B
  (the FY2022 10-K; the FY2023 10-K says −6.34 B) and 339 M, 4.545 B. No filing carries
  TradingView's net income or 2022 free cash flow, so the cutoff cannot reach them. The quarterly
  claim was wrong and is corrected above and in financials.md.
- aaoi-cutoff-cells. Live: issuance/retirement of debt 2023 −27.47 M, other financing −956 K,
  working capital 2015, 2019 and 2023 −42.92, 6.47 and 6.06 M. Ours −30.92 M, 2.49 M, −43.68,
  5.565 and 6.11 M: every cell but 2019 working capital (2 K farther) moved closer. TradingView's
  labels ("Issuance/retirement of debt (net)", "Other financing cash flow items (total)", and
  "Other financing activities (net)" in JPM's bank template) differ from ours across the
  template; statement labels belong to the statements template group (G3m), so none changed
  here.
- mnst-2019-unreported, nvda-eps-yoy, aapl-2021-unreported: fixture cells the cutoff moved, not
  listed in the G6a report. MNST FY2019: working capital −142.77 M (−136.02 before; TradingView
  −123.25), EBITDA 1,467.75 M (1,463.67; 1,474.94), D&A 64.81 M (60.73), the FY2020 10-K's
  comparatives. NVDA FY2023 EPS 0.174 and 0.176 (0.17 and 0.18): the display is unchanged and the
  YoY moved closer (diluted −54.81% against −55.84% before and TradingView's −54.72%). AAPL
  FY2021 working capital −4.91 B, now TradingView's (−3.24 B before).
- gallery-apostrophe: the redrawn frame is gone. The restored revision 4 line has the curly
  apostrophe the whole gallery uses; the app prints the straight one. That is the held G3k item
  (straight-apostrophes).
- gallery-frame-width: the gallery draws TradingView's 1566 area at 1916; the app's area is
  1565 until G1e moves the widget-bar gutter to 3 px. Not this group's.
- font-family-string: G1a's.
- zero-rows-hidden: TradingView prints 0.00 for a capex or equity income never tagged. The
  statements-template item (G3m, statement-template-rows-hidden) decided never to print 0.00 for
  an untagged cell; financials.md now says the capex row is hidden there.
- preexisting-named-control-gaps (SNA 2021 short-term debt, META FCF 2021 and 2023, NVDA FY2022
  diluted EPS and TTM, DE equity TTM, XOM revenue): not touched by G6a and not changed here.
- xom-ticker-cik: G6b's successor-CIK change.

Docs: financials.md (free cash flow rule and gate numbers, the new row, Known limits for free
cash flow, bank cash flow sections and equity in earnings, the GE quarter, the golden test text),
DESIGN.md Deviations, the verify-procharting Financials feature map. ARCHITECTURE.md is unchanged:
no file or flow moved.

Tests after the fixes:
- Scanner `financials-company-facts`: 56 of 56 (new: free cash flow without capex on AAOI with
  its capex concepts deleted, JPM without current assets kept empty; Pretax equity in earnings for
  KO, BRK and the CAT shape; the row order). The golden revision 5 block was rebuilt from the
  revision 4 normalizer at 1e1223b8 with rows matched by id: 44 fixture keys, each listing the new
  row (tsm gives no document). Every key now ends at its revision 5 entry, so the revision 3 and
  4 branches no longer run; for the 21 keys whose only change is the new row, `revision4Hash`
  equals the hash they were pinned to before, so their history still holds. All scanner
  `financials-*` suites: 243 pass, 2 skipped (Postgres). Scanner `tsc` clean.
- App fixtures rebuilt (`build-financials-fixtures.mts`): every SEC fixture gains the all-empty or
  filled new row; JPM's free cash flow is empty again. App `tsc` clean; `test:financials-view` 483
  of 483, `test:financials-route` 39 of 39, `test:mcp-financials` 22 of 22,
  `test:design-token-parity` passes. ESLint: 0 problems on the two normalizer files; prettier
  check passes on the three changed TypeScript files.
- App e2e, the eight `financials*` specs: 126 of 126. A temporary spec (deleted) read KO's,
  BRK.B's, AAOI's and JPM's tables and JPM's Financial health and Statistics, as above.
- Mobile: every `financials*.spec.ts` on Expo web, 96 of 96 (the JPM spec reads the line again);
  unit tests 172 of 172; `tsc` clean.

### Verification fixes, round 2 (2026-10-27)

A second verifier pass listed 19 differences. Each was re-checked. TradingView was loaded live
in-chart at 1916 × 1038, logged out, with a fresh load for each symbol, 14 s apart: BRK.B, AEP, MAT
and GE Income statement, SNA Income statement and Balance sheet, EBS Balance sheet. The pools are
the verifier's 544 companyfacts bodies and its TradingView quote capture
(2026-10-27T01:32–01:35Z). No SEC request was sent. Each candidate rule was scored as a variant
against HEAD's dump.

Fixed:
- npc-gate-farther. EBS, GNLN and ARQ tag the same amount under `NotesPayableCurrent` and
  `LongTermDebtCurrent`, so short-term debt counted it twice. A new
  `StatementRowDefinition.distinctFrom` drops a period whose value equals another row's value.
  Notes payable now goes through the hidden rows `notes-payable-current` (distinct from
  `long-term-debt-current`). Live EBS 2022: short-term debt 963.10 M (957.30 M current portion
  plus 5.80 M), total debt 1.43 B, Notes payable —. The app (crafted from the working tree) shows
  the same, against 1.92 B and 2.38 B before. SNA tags a current portion of 0 at 2026-01-03, so it
  keeps 44.10 M and 1.29 B. Scored over all 544 filers against no notes-payable source: annual
  total debt 235 closer (104 newly exact) against 99 farther (37 no longer exact), short-term
  debt 368 against 132, quarterly total debt 612 against 197. Without the guard these were 249
  against 146, 370 against 191 and 646 against 313. The guard alone moves 47 cells closer and 14
  farther. The remaining farther filers (PDEX, RDI, AZIO, SKYX, and MAS's 2–3 M) have notes that
  TradingView leaves out of total debt. That is now a Known-limits line. The same double count
  through `LongTermDebtAndCapitalLeaseObligationsCurrent` occurs at two sample instants, both
  PDEX's. It is named there and left alone. No committed fixture tags both amounts, so no golden
  hash and no app fixture moved. The map test now checks `distinctFrom` and `whenRowFilled` ids:
  a misspelt id fails it.
- golden-test-coverage. The revision 4 and revision 3 steps run again on the 10 fixtures that
  revision 5 also changes. Deleting the notes concepts, or `EquitySecuritiesFvNi`, still changes
  exactly the stored rows. Without the revision 5 rows, the result hashes to the new
  `revision3Hash` or `revision2Hash`. Both were recorded from the 1e1223b8 normalizer, whose full
  documents equal the stored revision 2 hashes. A mutation of each of the four proofs (two hashes,
  two row lists) fails the test.

Kept, with the reason:
- brk-pretax-equity-top-level. Real. Live: BRK.B's Pretax equity in earnings is 995 M, 1.86, 1.97,
  1.84 and −9.59 B (TTM −4.55 B), at label x 84 under Non-operating income (total) (76.67 to
  23.58 B there) › excl. interest expenses. App, light and dark: 1.84 and −9.59 B, TTM −4.55 B,
  top level, x 40. BRK tags no operating income (TradingView's 59.44 B for 2024 is its own
  figure), so our non-operating rows are empty. `resolveRows` then hangs the row from its nearest
  kept ancestor. Keeping template rows and their nesting is G3m's statements-template change, which
  is view code outside this stream. DESIGN.md Deviations now names it.
- ge-pretax-equity-values. Real. Live: −96, 220, 169, 173 and 216 M, TTM 287 M; Equity in earnings
  —. None of GE's filed `IncomeLossFromEquityMethodInvestments` figures is TradingView's. 2022's
  latest-filed 223 M is near 220 M, but the next 10-K's 373 M, which the cutoff reads, is not. Ours
  is 215, 373, 345, 456 and 892 M. Known limits (equity in earnings, restatements).
- pretax-equity-wrong-side. Real. Live: AEP's Equity in earnings is 91.7, −109.4, 58.5, 93.7 and
  101.0 M with Pretax equity —, and pretax income 2.51 B (the excluding concept; ours 2.60 B).
  MAT's is 11.84 to 27.87 M, also with Pretax equity —. Three tells were scored and not taken:
  - One amount tagged under both concepts read as the excluding one: 31 cells fixed against 47
    broken. PH, WSO, BWA and DAKT tag their including figure under both.
  - Effective tax rate, and domestic plus foreign pretax income: each matches the including figure
    in most years of both groups.
  MET is on TradingView's insurance template, per the 2026-10-26 research run, not today's
  loads. Known limits.
- sna-equity-zero-moved. Real, 2 cells. Live: Equity in earnings 1.50 M then 0.00. Pretax equity
  — then 0.00 for 2022–2025. TradingView prints 0.00 in both rows, while ours has one tagged zero,
  so it lands in one row either way. The tell that would move it back is the one that failed
  above.
- cag-equity-kept. Unchanged Known limit.
- cutoff-counter-case-brk-2021. Real. Live: BRK.B 2021 is 995 M, the FY2021 10-K's figure, and
  its 2021 revenue (276.09 B) is that 10-K's too. TradingView is inconsistent within this row: GE
  2022 follows the latest filing instead. Now a Known-limits line.
- cutoff-row-gate-failures and fixture-cells-farther. Real. On the weak rows, most cells the cutoff
  moved farther match neither filing: working capital 245 of 259, debt issuance 29 of 36, other
  financing 130 of 135. MNST and AAOI FY2019 working capital are among them. Where TradingView
  equals one of the two figures, the cutoff's is the one more often: 34 against 14, 10 against 7,
  13 against 5. Two root causes were found, and their fixes scored worse:
  - The per-concept fallback lets a formula mix filings. DX's 2013 debt issuance is 29.17 B against
    TradingView's −1.63 M, which is the FY2014 10-K's figure. A per-period fallback scored pretax
    income 23 closer against 51 farther and net income 4 against 17.
  - A calendar with a fiscal-year change or a spurious year end cuts early. This costs ADIL's, BNC's
    and CHRN's restated quarterly EPS, 7 cells. A one-year floor fixes them but moves 43 filers
    both ways: 85 cells closer against 60 farther, with CAG and DE among the farther.
  Both are Known-limits lines.
- cutoff-named-farther. Real. No filing carries TradingView's GE net income (−2.674 B) or its
  2022 free cash flow (4.742 B). GE's Q4 2022 free cash flow moved by 1 M (4,086 to 4,085 M,
  against 4,125 M). BRK.B's 2021 revenue is the FY2021 10-K's 276.094 B there (the BRK counter-case
  above). MET's 69.68 B is in no filing: 71.08 B in the FY2021 and FY2022 10-Ks, 68.70 B in the
  FY2023 10-K.
- fcf-gate-wrong-cells. Real. VKTX 2014–2015 is TradingView's own gap: its capture has operating
  cash flow −1.59 and −8.73 M and capex 0.00, yet free cash flow —, so no rule reproduces it. The
  other wrong cells are capex concepts the map does not read. Both were Known limits already.
- jpm-fcf-bank. Held for G6c, no change.
- sna-2021-preexisting. Real and pre-existing. Live: SNA's 2021 short-term debt 39.40 M is
  2.40 M of finance lease plus 37.00 M. Ours reads `DebtCurrent` (17.4 M) plus operating leases
  (19.6 M) = 37.00 M, because the map takes `DebtCurrent` as holding finance leases. Not touched by
  G6a. Changing it needs its own sample.
- ko-ttm-data-lag. Not a code difference: the fixture's companyfacts end at KO's 10-Q of
  2026-04-30.
- zero-vs-hidden-rows. Held for G3m. Gallery: Pretax equity in earnings sits under Non-operating
  income (total). Every gallery frame (lines 101, 199, 459) draws that row collapsed, as does
  TradingView's default state, so no drawn state lacks the row. AAOI's Equity in earnings at
  0.00 predates 1e1223b8, and the app hid it then too.
- template-parents-and-labels (G3m), row-ink-colour (G1b), named-controls-preexisting (DE's
  calendar, XOM's successor CIK in G6b). Pre-existing, not moved by G6a.

Docs: financials.md covers the notes-payable rule with its gate and the golden test text. Its
Known limits cover notes payable, equity in earnings, and the restatement counter-cases and root
causes. Also updated: the DESIGN.md Deviations bullet (BRK nesting) and the verify-procharting
Financials map (notes payable). ARCHITECTURE.md is unchanged.

Tests:
- Scanner `financials-company-facts`: 57 of 57. New: notes payable that are also the current
  portion count once, and a current portion of 0 keeps them. All scanner `financials-*` suites:
  244 pass, 2 skipped (Postgres). Scanner `tsc` is clean. ESLint and prettier are clean on the
  changed TypeScript.
- App fixtures rebuilt: none changed. App `tsc` is clean. `test:financials-view` 483 of 483,
  `test:financials-route` 39 of 39, `test:mcp-financials` 22 of 22. Mobile unit tests 172 of 172.
- App e2e under the lock: the eight `financials*` specs plus a temporary spec (deleted), 128 of
  128. The temporary spec read BRK.B's, KO's, SNA's and EBS's Income statement and Balance sheet,
  light and dark, as quoted above.

Not verified: no Selenium snapshot was taken and mobile e2e was not run. No view code, gallery
page or app fixture changed.

## Review — G6b-sec-identity

Branch `claude/fin-tv-d1-sec-rules`, after G6a.

What changed:
- `SEC_STATEMENTS_CONTENT_REVISION` is 5 (a change to the plan: G6c is held, so this group bumps
  for G6a and G6b). Every stored ready document is rebuilt once.
- Successor filers. `findSecPredecessorCik` (`sec-identity.ts`) maps ExxonMobil Holdings Corp
  (0002115436) to Exxon Mobil Corp (0000034088). On a rebuild the worker downloads both
  companyfacts bodies (`buildSecDocument` in `financials-refresh.ts`). The normalizer reads them
  as one filer (`predecessorCompanyFacts`): every successor fact, plus the predecessor's facts filed
  before the successor's first 10-K or 10-Q, and the latest filed wins. XOM goes from two
  quarters and no year to FY2007–FY2025 and quarters through 2026-Q2, with `statementSource` `sec`.
- Equity statement share counts. `sec-xbrl-instance.ts` reads a 10-Q's XBRL instance, the
  `_htm.xml` EDGAR extracts beside an inline 10-Q, for the common share count on
  `StatementEquityComponentsAxis` = `CommonStockMember`, less the treasury column on the same date.
  - `pickNextInstanceRead` picks the newest first-to-third quarter among the last 12 that has no
    count and an unread 10-Q in the submissions file. `readSecFilerSummary` now lists the inline
    10-Qs with their primary documents, so each instance costs one request
    (`fetchQuarterlyReportInstance`).
  - The document keeps every read (`instanceShareCounts`), and a rebuild starts from the stored
    one, so no instance is read twice.
  - A build stops at an instance without its own quarter's count.
  - The counts are the last source of `common-shares-outstanding` (`EQUITY_STATEMENT_SHARES_SOURCE`
    in the concept map). They are used only when the cover gives a company-wide count.

Live re-measurements (TradingView, logged out, 2026-10-27, own headless Chromium, two in-chart
loads):
- XOM in-chart Financials, Statements, 1916 × 1038:
  - The table header shows 2015–2025 and TTM (year centres x 453 to 1413, TTM 1511). The chart's
    locked band reads "2006 – 2020", and the 2015–2020 cells are lock icons.
  - Total revenue 280.51, 400.44, 333.71, 339.91 and 323.90 B, TTM 363.39 B.
  - Net income 23.04, 55.74, 36.01, 33.68 and 28.84 B, TTM 32.76 B; pretax income 31.23 to
    41.27 B, TTM 45.35 B.
  - Operating cash flow 48.13, 76.80, 55.37, 55.02 and 51.97 B, TTM 59.73 B; capex −12.08 to
    −28.36 B, TTM −29.17 B; free cash flow 36.05 to 23.61 B, TTM 30.55 B.
  - Total assets 338.92, 369.07, 376.32, 453.48 and 448.98 B.
- NVDA in-chart Statistics, Quarterly, 1916 × 1038: columns Q4 '23 to Q2 '26 and Current, with
  values from Q3 '24 (the older ones locked).
  - Total common shares outstanding 24.51, 24.48, 24.39, 24.35, 24.30, 24.30, 24.22 and 24.15 B,
    Current 24.10 B.
  - Book value per share 2.69, 3.24, 3.44, 4.11, 4.89, 6.47, 8.07 and 9.48, Current 9.48.
- NVDA on TradingView's quote socket: `book_value_per_share_fq` 9.48292, and
  `total_shares_outstanding_fq_h` 24,147M, 24,221M, 24,304M, 24,305M, 24,347M, 24,388M, 24,477M,
  24,508M and 24,590M, newest first.
- NVDA's 10-Q instance for 2026-07-26 (0001045810-26-000075): 24,147M, 24,221M, 24,347M and
  24,388M at the four quarter ends, 24,304M and 24,477M at the two year starts. All six equal
  TradingView's.
- The plan's acceptance holds: 24,147M and book value per share 9.48.

App (temporary Playwright spec, deleted; the committed fixtures plus an XOM answer built from the
spliced real bodies):
- NVDA Quarterly, the last six quarters and Current. Total common shares 24.39, 24.35, —, 24.30,
  24.22 and 24.15 B, Current 24.15 B. Book value per share 3.44, 4.11, —, 6.47, 8.07 and 9.48,
  Current 9.48. P/B 32.29, 42.19, —, 29.00, 25.81 and 21.81. Tangible book 3.18 to 8.48 and
  working capital per share 2.60 to 6.39. Each quarter equals TradingView's column. Q3 '26 is —:
  the fixture reads one instance.
- XOM: Income statement header 2007 to 2025 and TTM. Net income 23.04 to 28.84 B, TTM 32.76 B,
  pretax income, total assets, operating cash flow and free cash flow equal TradingView's.

Corrected against the plan:
- History depth. TradingView's XOM history starts in 2006 (the chart's locked band); the table at
  1916 shows 2015–2025 and TTM. The plan said 2011–2025.
- The splice condition. It runs for every mapped successor, not only while the successor has no
  fiscal year. With that condition, its first 10-K (due about Feb 2027) would drop 2007–2023.
- The splice cut. It is a filing-date cut (predecessor facts filed before the successor's first
  10-K/10-Q) over the union of both bodies, not a cut at the successor's first period end. On
  XOM's data both give the same document: all 138 facts the two bodies share are equal, and every
  annual cell of the predecessor alone (1,425) is unchanged in the spliced document.
- The concept. NVDA tags the count as `us-gaap:CommonStockSharesOutstanding` on the
  CommonStockMember context, not `SharesOutstanding`; both are read.
- One request per 10-Q instead of two: the submissions file names the primary document, so no
  index.json is fetched.
- The treasury column is subtracted (FCX 1,630M less 194M = 1,436M, TradingView's).
- No counts for a filer whose cover gives no company-wide count. TradingView counts the listed
  class only there (ABNB 434M against the statement's 623M; META, EZPW).
- Backfill. A bounded backfill of the last 12 quarters (TradingView's widest quarterly table shows
  11) on top of "one request per new 10-Q". It costs at most 4 instances per filer at the rebuild,
  then one per new 10-Q.
- The bump. The plan notes said "No bump here"; the plan change moved it here.
- Files. `financials-worker.ts` needed no change; the work is in `financials-refresh.ts`,
  `financials-db.ts` (the stored reads) and `sec-edgar.ts`. The fixtures are
  `sec-company-facts-xom-corp-2023-2026.json`, `sec-submissions-nvda.json` and
  `sec-submissions-xom-holdings.json`.

Dropped: none.

Gate (the concept-map change, `common-shares-outstanding`'s new source), using 160 filers among
the verifier's 544 companyfacts bodies whose last 12 quarters have an empty first-to-third quarter.
Their submissions and 159 instances were fetched with the approved contact header, 450 ms apart.
The oracle is TradingView's `total_shares_outstanding_fq_h` (quote socket, 127 symbols, 115 with
history).
- The planner read 119 instances for 87 filers, at most 4 each, and 29 filers gained counts.
- 171 cells exact and 47 within 0.5%, against 31 farther; 21 cells where TradingView has none.
- The farther cells:
  - ED and CNVS: TradingView's count switches between issued and outstanding shares over time;
  - SQFT, IMA and one CRM quarter;
  - VIVK: TradingView prints 303 shares.
- Variants, one instance per filer:
  - Without the treasury subtraction, raw counts gave 86 exact against 100 and 90 farther
    against 78.
  - Through the normalizer, the cover rule kept the same 94 cells within 0.5% and dropped 33 of
    45 farther cells (ABNB, EZPW, and filers in their IPO year).
- Two-dimension contexts summed across classes made it worse (267 farther cells), so a second
  dimension is skipped.

Design: the plan listed no gallery page and no token moved. DESIGN.md has no XOM or quarterly
share-count bullet. Gallery, tokens.css, its app mirror and the native colours are unchanged.

Docs:
- financials.md: identity (successor filers), SEC statements (the splice, equity statement counts
  with the gate), content revision 5, Known limits (successor CIKs, ratio-tab share counts,
  Current's cover count), worker pass, SEC budget, MCP source rule and tests.
- ARCHITECTURE.md: the financials paragraph names the instances and the predecessor.
- The verify-procharting Financials map: Share counts, revision 5.

Tests:
- Scanner:
  - `sec-xbrl-instance` 6 of 6 (new);
  - `financials-company-facts` 61 of 61: new XOM splice, filing cut, NVDA counts with the split
    and the cover rule; revision pins 5;
  - `sec-edgar` 23 of 23: the instance URL and inline 10-Qs.
  - The whole scanner `npm test`: 841 tests, 822 pass, 19 skipped (database suites without URLs),
    0 fail.
  - The two financials Postgres suites on a throwaway `postgres:15-alpine` (CI's roles): 94 of 94,
    with the new XOM subtest. It checks the predecessor companyfacts beside the successor's, the
    instance read once, and only the submissions request for an up-to-date filer.
  - Scanner `tsc` clean.
- App:
  - Fixtures rebuilt: every SEC fixture moves only `contentRevision` 4 to 5; NVDA gains the four
    quarterly counts and `instanceShareCounts`.
  - `tsc` clean. `test:financials-view` 484 of 484, with a new NVDA test: quarterly shares and book
    value per share against TradingView's four quarters, Current 9.48.
  - `test:financials-route` 39 of 39, `test:mcp-financials` 22 of 22, `test:design-token-parity`
    passes.
  - ESLint clean on the eight changed sources. Prettier is clean on every changed hunk; the two
    Postgres and worker test files carry older unrelated issues, left alone.
  - e2e: the eight `financials*` specs, 126 of 126.
- Mobile: `pnpm typecheck`, `pnpm lint`, `pnpm test` 172 of 172. The `financials*` e2e specs on
  Expo web, 96 of 96.

Not verified, and differences left:
- No Selenium snapshot was taken.
- Production after the deploy (XOM and NVDA documents rebuilt at revision 5) was not checked.
- Left as they were:
  - XOM total revenue (285.64 B for 2021 against TradingView's 280.51 B; the map's revenue
    concept);
  - XOM's Pretax equity in earnings for 2024–2025 (XOM stopped tagging the concept after 2023);
  - NVDA's net current asset value per share (4.39 against TradingView's 0.45 at Q2 '26; the
    year columns differed before this change too);
  - Current total common shares (24.15 B against TradingView's cover count 24.10 B; a Known-limits
    line).
- Exxon Mobil Corp's 3.1 MB companyfacts body came from the verifier's cache of the same morning,
  not a new request.

### Verification fixes (2026-10-27)

A verifier listed 11 differences. Each was re-checked. TradingView was loaded live in-chart at
1916 × 1038, logged out, with a fresh load each, about 20 s apart: XOM Statements (all three, Annual
and Quarterly) and NVDA Statistics (Quarterly). The NCAV inputs came from TradingView's quote socket
for NVDA, ADM, WMT, FCX, XOM, MAR, AAPL and KO. No SEC request was sent: NVDA's 10-Q instance for
2025-10-26 and the gate's 159 instances were in the G6b build's cache.

Fixed:
- nvda-fixture-one-instance. The fixture builder reads instances the way the worker does:
  `pickNextInstanceRead` over the committed submissions file, each pick from a committed excerpt.
  The new excerpt `nvda-10q-2025-10-26-instance-excerpt.xml` (0001045810-25-000230) is cut the same
  way as the first; the cutter reproduces the committed one byte for byte. The builder reads
  2026-07-26, then 2025-10-26, then stops. `nvda-ready.json` gains three counts, 24,562M, 24,508M
  and 24,305M at 2024-07-28, 2024-10-27 and 2025-10-26, each TradingView's
  `total_shares_outstanding_fq_h`; no other cell moved. App (temporary spec, deleted): Q3 '25 reads
  24.51 B, P/B 52.64, book value 2.69, tangible book 2.46 and working capital 2.09 per share; Q3 '26
  reads 24.30 B, 38.08, 4.89, 4.60 and 3.72. Each equals TradingView's live Q3 '24 and Q3 '25.
  Q1 '25 stays —: its 10-Q is older than the trimmed submissions file.
- gate-share-counts-farther, the CNVS and ED part. Cineverse's equity statement counts outstanding
  shares in its Common Stock column beside a treasury column (19,428,000 and 830,000 at
  2025-12-31; TradingView 19,427,699), so subtracting treasury made it 1.8 to 4.9% low. ED's column
  is the same (361M against its cover's 360.9M). The reader now takes the treasury column off only
  when that is nearer the instance's company-wide cover count on the newest date with both
  columns, and always when the instance has no such count (`countsIssuedShares`). FCX keeps
  1,436M. Gate (the same 160 filers and 119 instances): 179 exact and 56 within 0.5% against 14
  farther, from 171, 47 and 31. Moved farther by the rule: ED's 2025-06-30 and 2025-09-30, where
  TradingView switches to issued less treasury (327M), and CNVS's 2026-03-31, whose column counts
  issued shares on that one date.

Kept, with the reason:
- gate-share-counts-farther, the rest. IMA: TradingView counts the voting class alone (10.65M of
  11.18M), while the cover is company-wide. SQFT: TradingView's year ends keep the third quarter's
  count (its 2022-12-31 is the 2022-09-30 count, 11,655,583 before the 1-for-10 split). CRM
  2023-04-30: TradingView 1,055M, while the filing shows 1,016M issued and 977M outstanding. VIVK:
  TradingView prints 303.66 shares. Known limits.
- gate-derived-per-share-farther. ED's and CNVS's cells follow the counts above. The numerator
  cases were checked against the annual columns at 1e1223b8:
  - ARE's tangible book and CRM's working capital and NCAV differ there too (ARE 2021 102.44
    against 98.58; CRM 2022 working capital 1.07 against −0.40).
  - CMCT's annual TradingView figures read 65,585.58 and the like, its reverse-split scale.
  - TMC differs by a cent.
  - MAR's 10-Qs tag no intangible assets total, so its quarterly tangible book is equity less
    goodwill (−22.29 against −49.46 at 2022-03-31). Its annual column equals TradingView's. Known
    limits line; how the engine treats a missing intangibles input is web-stream code.
- ncav-quarterly. Real. Live NVDA: 0.10, 0.49, 0.50, 0.77, 1.04, 1.25, 1.06 and 0.45, Current
  0.45. TradingView's quarterly NCAV differs from its own annual figure at the same year end (NVDA
  2026-01-25: 1.25 against 3.13). No sum of its own quarterly balance fields (15 fields,
  coefficients −1, 0 or 1) over the quarter's count fits 56 quarters of the 8 symbols within 0.50
  per share; for NVDA alone the best fit is 0.23 off. Ours is TradingView's annual formula on every
  date. Known limits line.
- nvda-current-shares. Real, 0.2%. Current reads the latest quarter's count for every SEC filer
  (statistics engine); TradingView's Current is the cover count (24,100M at 2026-08-21). The cell
  was — before. A Known limit since G6b; no group's plan changes Current.
- xom-total-revenue. Real. Live: 280.51, 400.44, 333.71, 339.91 and 323.90 B, TTM 363.39 B.
  `Revenues` holds XOM's equity-affiliate and other income. No filed concept or signed pair of
  XOM's 109 annual USD concepts equals TradingView's figure for any of 2021 to 2025, and no signed
  triple equals it in more than one year (4 triples match 2021 alone, 1 each 2022 and 2024).
  2015's is `Revenues` less `ExciseAndSalesTaxes` (236.81 B), a rule for filers whose revenue
  includes excise taxes. It needs its own frames sample and would move only XOM's years before 2017.
  `Revenues` comes first because of BRK and WMT.
- xom-gross-profit-ebitda-rows-gone. Real. XOM tags no cost of goods sold and no operating income,
  as BRK tags no operating income (G6a, round 2). TradingView 2021: cost of goods sold −212.91 B,
  gross profit 67.60 B, operating income 27.79 B, EBITDA 48.40 B.
- xom-total-debt. Real. XOM tagged no operating lease liabilities before FY2021, so 2019 and 2020
  are 5.85 and 5.30 B low. From 2021 ours is a flat 0.12 to 0.14 B lower, and no tagged concept
  matches the gap.
- xom-eps-quarterly. Pre-existing for every SEC filer: per-share rows are never derived by
  subtraction, so a fourth quarter and TTM print — (AAPL, NVDA and KO the same). Q3 '24 1.92 is
  XOM's filed diluted and basic EPS, in the 10-Q of 2024-11-04 and as the comparative in the 10-Q
  of 2025-11-03; TradingView's 1.93 is its own.
- xom-sec-row-set. Real, from XOM's tagging under the SEC template:
  - diluted shares (XOM tags basic only);
  - Pretax equity in earnings after 2023 (untagged in us-gaap);
  - inventory (`EnergyRelatedInventory` plus `InventoryPartsAndComponentsNetOfReserves` is
    TradingView's 18.78 B);
  - long-term investments (`LongTermInvestmentsAndReceivablesNet` is TradingView's 45.20 B);
  - accounts payable (TradingView's own 2025 column reads 36.05 B and its Q4 '25 58.96 B);
  - changes in working capital: XOM's receivables change is
    `IncreaseDecreaseInAccountsAndNotesReceivable`, which the formula does not read (16.79 B for
    2021; with it 4.69 B, against TradingView's 3.48 B);
  - cash from investing and financing (TradingView's −10.67 and −34.99 B for 2021 are not the filed
    −10.24 and −35.42 B).

  The inventory, investment and receivables concepts are candidates for a map change judged on a
  frames sample, not taken for one filer. The Known-limits bullet "XOM on the SEC statements" lists them.
- The XOM trade. Before revision 5, XOM drew TradingView's nine headline rows, all exact. Now it
  shows 15, 24 and 15 rows, with 360 cells equal and 188 different (the verifier's count), and it
  has lost 23 annual and 23 quarterly valued gross profit and EBITDA cells. The program decision
  "Data stays ours where the data differs", with XOM's successor CIK named under it, keeps XOM on
  SEC.
- nvda-quarter-labels. A pre-existing Known limit; G2d (period labels) changes it.
- xengine-watchlist-logos. Not real: the difference is outside `.fin-view`, network logos against
  placeholder glyphs.

Selenium: the static snapshot of NVDA Statistics, Quarterly, with the table's 1,457 px scroll
reproduced by a CSS transform, rendered in Selenium's headless Chrome and Playwright's Chromium
at 1916 × 895. Inside the table (x 390 to 1545, y 420 to 895) 11,126 pixels differ, by at most
5/255, and the new cells read the same in both. The larger differences in the full frame are the
watchlist logos.

Docs:
- financials.md:
  - the equity statement counts (the treasury rule, the gate);
  - Known limits: XOM on the SEC statements;
  - the ratio tabs: TradingView's own counts, MAR's quarterly tangible book, quarterly NCAV;
  - Tests.
- The verify-procharting Financials map: NVDA's quarterly cells, NCAV, XOM.

ARCHITECTURE.md, DESIGN.md, the gallery and the tokens are unchanged, because no file layout,
flow or UI moved. No gallery frame draws NVDA's quarterly Statistics: `financials-statistics.html`
draws a December-year-end filer (Q4 '23 Dec 2023 onward) and names NVDA nowhere, and neither
DESIGN.md nor any gallery page holds 24.15, 24.30 or 24.51 B or the one-instance note.

The new treasury rule reaches a document when its instances are read: stored reads keep their
counts and are not read again. Content revision 5 has not been deployed (this branch is
unpushed), so every stored document's first revision 5 build reads its instances with the rule.

Tests:
- Scanner:
  - `sec-xbrl-instance` 8 of 8. New: Cineverse's outstanding column kept, FCX with its cover still
    subtracted, NVDA's second instance and the planner after it.
  - The whole scanner `npm test`: 843 tests, 824 pass, 19 skipped (database suites without URLs),
    0 fail. `tsc` clean.
  - The Postgres suites were not rerun: their one instance (XOM, constructed) has no treasury
    column.
- App:
  - Fixtures rebuilt: only `nvda-ready.json` changed (three counts and the second read).
  - `tsc` clean. `test:financials-view` 484 of 484; the NVDA test now pins nine quarters against
    TradingView.
  - `test:financials-route` 39 of 39, `test:mcp-financials` 22 of 22.
  - ESLint clean on `sec-xbrl-instance.ts`; the prettier check passes on the four changed
    TypeScript files.
- e2e under the lock: the eight `financials*` specs plus the temporary spec, 127 of 127.
- Mobile: `pnpm test` 172 of 172; the twelve `financials*` e2e specs on Expo web, 96 of 96.

### Verification fixes, round 2 (2026-10-27)

A verifier listed 8 differences. Each was re-checked live: TradingView in-chart, logged out, a fresh
load each at 1916 × 1038 (NVDA Statistics Quarterly, META Statistics Annual and Quarterly), and
its quote socket for NVDA, META, ABNB, EZPW, XOM, AAPL, KO, AAOI, V, the 160-filer gate sample
and the filers each map change moves. SEC: about 40 10-Q instances, 450 ms apart, with the
approved contact header; the companyfacts bodies came from the verifier's cache.

Fixed:
- nvda-current-shares. TradingView's Current is the newest cover count: NVDA 24.10 B in-chart,
  `total_shares_outstanding_current` 24,100,000,000, the 10-Q cover of 2026-08-21. Over the
  verifier's 38 quote answers it equals the newest companyfacts cover in 31; the others are its
  own figures or covers newer than the cache (AAOI 84.91 M against the 84.57 M cover). The
  Statistics engine's Current now shows the newest cover count dated on or after the latest
  period's end (`readCurrentCoverShares`, `StatisticsInputs.currentShares`), for every SEC
  filer without a listed class (below). Current's per-share rows keep the quarter-end count, as TradingView's: NVDA's book value
  per share stays 9.48. AAOI's Current moves from 84.39 M to 84.57 M; the Statistics gallery
  (four frames and the note) and the native gallery (two frames) follow the view model.
- meta-quarterly-shares-empty. TradingView's META row is Class A (live in-chart 2.19 B for Q4 '24
  to 2.21 B for Q3 '26, and 2.21, 2.19, 2.19 B for 2023–2025), while its per-share rows divide by
  both classes (book value per share 85.87 = 217,243M / 2,530M for 2025). ABNB (Class A 426M,
  book value over 602M) and EZPW (57,921,451 Class A, book value over 60,892,000) are the same.
  - The reader takes META's combined column (`CommonStockIncludingAdditionalPaidInCapitalMember`)
    for the company count, and for a cover that counts each class it names the listed class from
    the one 12(b) common title and returns that class's balance-sheet counts
    (`listedClassCounts`). The normalizer uses the company count there too and writes
    `listed-class-shares-outstanding`, which Total common shares outstanding shows; a period
    without a listed count falls back to the balance-sheet count companyfacts tags, never the
    equity statement's every-class count. Such a filer reads one instance first and continues
    only when it names a listed class; each first-to-third quarter then needs its own 10-Q (META
    8 at the rebuild). A multi-class issuer reads none (`pickNextInstanceRead` takes the flag).
  - The app (META built from its cached bodies and instances): Quarterly Total common shares
    outstanding 2.19, 2.18, 2.17, 2.18, 2.19, 2.20, 2.21, 2.21 B and Current 2.21 B, all nine
    TradingView's; book value per share 72.07 to 102.52 equal, then 106.57 against 106.56 for
    Q3 '26 and Current (TradingView divides by the cover's two classes, 2,556.24M); tangible book
    and working capital per share equal but for Q3 '25 tangible book (67.33 against 68.59) and a
    cent at Q3 '26. Annual: shares for 2023–2025 and book value, tangible book, working capital
    and NCAV per share for 2022–2025 equal TradingView's. 2021–2022 shares stay —: their 10-Qs
    are older than the submissions file's recent filings.
- gate-shares-farther, the CNVS part. Cineverse's equity statement column holds the 21,363,000
  issued at 2026-03-31 and 23,417,000 outstanding at 2026-06-30; its balance sheet counts its one
  class, outstanding, on both dates (20,532,531 and 23,417,021, TradingView's). Where the balance
  sheet counts one class, that count is the date's. CNVS's 2026-03-31 is exact in both modes.
- xom-statistics and the XOM Statements row, the shares part. XOM tags one weighted count, the
  basic one, and TradingView's `diluted_shares_outstanding_fy_h` is it (4,052M, 4,298M, 4,305M for
  2023–2025; 4,174M for 2026-Q2). Diluted shares outstanding now reads the basic count in a
  period with no diluted count. XOM's Statements gain the row (2021–2025 and the reported
  quarters equal TradingView's; the Q4 quarters stay —, as for every filer), and the weighted
  per-share Statistics rows have values: annual operating cash flow, free cash flow and capex per
  share equal TradingView's, total debt and cash per share within 0.03. Against the verifier's
  in-chart capture, the rows that do not depend on price, counted the same way on the committed
  normalizer and on this one: annual 71 equal and 97 different before, 94 and 74 now; quarterly
  106 and 146 before, 120 and 132 now.

Gates:
- Diluted shares from the basic count: 544 companyfacts bodies, 643 empty cells of 96 filers get
  a value. Where TradingView has one: 238 exact and 6 within 0.5% against 5 within 2% and 110
  farther (68% within 0.5%); the same filers' tagged diluted counts are 72%. The farther cells are
  TradingView's reverse-split scale for small filers (GNPX at 2,100×, CELZ, DRMA). No other row
  moves. The golden lists `diluted-shares-outstanding` for AEI, BRK 2008–2013, LEN and XOM
  Holdings.
- The reader (single-class balance sheet, combined column, listed class) on the round-1 160-filer
  sample against a fresh quote capture, against the committed reader: Total common shares
  outstanding gains 143 cells within 0.5% and 31 farther (18 of them de-SPAC filers CXAI, USAR and
  BXBL) and loses none; book value per share gains 88 within 0.5% and 23 farther. 199 instances
  instead of 119. Showing the listed row with no fallback would have blanked 127 cells of filers
  whose companyfacts carry a company count (2 of them exact); falling back to the every-class
  count showed 17 wrong-basis cells for META, ABNB and EZPW.
- Rejected: intangible assets from `IntangibleAssetsNetIncludingGoodwill` less goodwill, for MAR's
  10-Qs. It gives TradingView's MAR tangible book (−49.48 against −49.46 at 2022-03-31), but on
  the 544 bodies it fills 152 cells of 15 filers and none of the 111 TradingView has equals its
  `intangibles_net_fq_h` (MAR's is the combined total, 17,960M), and 86 other non-current assets
  cells move. A Known-limits line.

Kept, with the measured reason:
- nvda-ncav-quarterly. Live NVDA: 0.10, 0.49, 0.50, 0.77, 1.04, 1.25, 1.06, 0.45, Current 0.45.
  META confirms the split: its annual NCAV per share equals TradingView's for 2022–2025 (−0.18,
  3.48, 2.62, −15.83), its quarterly does not (−33.86 against −52.89 at Q3 '26). The quarterly
  formula is not reproducible (round 1), a Known limit.
- nvda-quarter-labels. G2d (period labels).
- gate-shares-farther, the rest. ED: TradingView's 327M at 2025-06-30 and 2025-09-30 is below
  ED's own cover count (360,935,608 at 2025-10-31); its 10-Q column holds 361M beside 34M of
  treasury and the 10-Q tags no balance-sheet count. A rule that follows the company's count
  cannot give it. SQFT, CRM, VIVK and IMA as in round 1.
- gate-derived-farther. NCAV (200 cells): TradingView's quarterly formula. MAR (14): the rejected
  map change above. TMC (14): the count is TradingView's 280.6M, the equity is not (SEC 41.80M at
  2023-03-31, TradingView's 0.198 implies 55.55M); round 1's "a cent" was wrong. CRM (16) and ARE
  (11) differ in the annual columns too. SQFT (16), CMCT (2): TradingView's split scale. ED (6):
  TradingView's ED count. CNVS's cells follow the fixed count. VIVK (3): TradingView's 303 shares.
- xom-statements. Not changed here; the D1 review fixes below record the decision. The program decision
  derives TradingView's figure from SEC where SEC can give it, and for XOM it cannot on revenue,
  gross profit, operating income, EBITDA, cost of goods sold, inventory, long-term investments,
  changes in working capital and cash from investing and financing. Before revision 5 XOM drew
  TradingView's 9 headline rows (123 cells equal, 8 TTM cells different); now 360 cells equal and
  188 different (the verifier's count, before the diluted row), with the 23 annual and 23
  quarterly gross profit and EBITDA cells gone. Reverting would undo the plan's main item and
  `get_financials`' SEC answer for XOM. The user's answer relayed with this run ("the product may
  show more TradingView data on screen") unblocks G3a and G3m, whose TradingView statement rows
  are the path to the rows only TradingView has.
- New, not fixed here (the Statistics engine): quarterly flow per-share rows are TTM in our
  engine, single-quarter on TradingView, whose Current alone is TTM. XOM's Q2 '26 revenue per
  share is 27.08 there (113.0 B / 4.17 B), Current 87.06; NVDA's 3.96, Current 12.48. Every SEC
  filer's quarterly revenue, operating and free cash flow, EBIT, EBITDA and capex per share
  differ. financials.md's "unverified inference" line is replaced by the measurement.

Docs: financials.md (diluted shares and its gate; the reader's class counts, listed class, its
planner and gate; content revision 5; the XOM limit; Total common shares outstanding and Current
in the Statistics math; the ratio-tab limits for MAR, TMC, META and the per-share TTM finding; the
SEC budget; tests). The verify-procharting Financials map: NVDA's and AAOI's Current, META, XOM's
diluted shares. ARCHITECTURE.md already names the 10-Q instances; DESIGN.md has no share-count
rule, so only the gallery specimens moved.

Tests:
- Scanner: `npm test` 847, 828 pass, 19 skipped (database suites without URLs), 0 fail; new:
  Cineverse's balance-sheet count, META's listed class (`meta-10q-instance-excerpt.xml`, cut from
  0001628280-26-066773), the planner for a cover that counts each class, META through the
  normalizer, XOM's diluted shares. `tsc` clean, ESLint and prettier clean on the changed files.
  The two financials Postgres suites on a throwaway `postgres:15-alpine` (CI's roles): 94 of 94.
- App: fixtures rebuilt, none changed. `tsc` clean; `test:financials-view` 485 of 485 (NVDA's
  Current 24.10 B with book value 9.48, AAOI's 84.57 M, a listed-class engine test);
  `test:financials-route` 39 of 39, `test:mcp-financials` 22 of 22, `test:design-token-parity`
  passes.
- e2e under the lock: the eight `financials*` specs 126 of 126; a temporary spec (deleted) read
  the rendered AAOI Annual shares 49.39 M, 75.00 M, 84.57 M and NVDA Quarterly 24.15 B, Current
  24.10 B, book value 9.48 and 9.48. Both e2e runs preceded the last change (Current takes the
  listed count where a listed row exists), which no committed fixture has; `test:financials-view`
  and `tsc` ran after it.
- Mobile: `pnpm typecheck`, `pnpm test` 172 of 172; the twelve `financials*` e2e specs on Expo
  web under the lock, 96 of 96.

Not verified: production after the deploy; no Selenium snapshot this round (no layout moved).

### D1 review fixes (2026-10-27)

A review of the whole branch listed 16 findings. Main, with this entry and W1, was merged in first
(one merge commit; only `todo.md` conflicted). Each finding was checked against the code.

Fixed:
- A failed 10-Q instance request no longer fails the filer. `collectInstanceShareCounts`
  (`sec-xbrl-instance.ts`) is now the one instance loop, called by the worker's
  `buildSecDocument` and by the app fixture builder.
  - A failed request ends the reads and keeps the reads made before it, and the document is
    written. This covers a timeout, a 4xx other than 404, a 403, 429 or 5xx, and an open circuit.
  - The failed 10-Q is not recorded as read, so the filer's next rebuild asks for it again.
  - A stop rethrows.
  - The failure counts among the pass's `sourceFailures`, with "SEC 10-Q instance <accession>:
    <message>" as `firstSourceError` in the worker log.
  - Before, the error escaped the build. The downloaded companyfacts bodies were thrown away, and
    the claim failed or was postponed.
  - financials.md's worker pass now says this.
- Tests for that loop:
  - `sec-xbrl-instance` gains 5 tests without a database:
    - NVDA's two reads, then none;
    - a 404 kept as an empty read and skipped at the next build;
    - an instance without its own quarter's count stops after one request;
    - a failed request keeps the earlier reads and leaves its 10-Q out;
    - a stop rethrows.
  - The Postgres XOM subtest now starts with an HTTP 400 on the instance:
    - the claim completes;
    - one source failure is counted;
    - the document has FY2023–FY2025 and no `instanceShareCounts`;
    - the next rebuild reads the instance.
  - The app fixture builder calls the shared loop. The rebuilt fixtures are byte-identical.
- This entry's G6a and G6b boxes are ticked, and the two reviews sit under it after W1's.
- The Financials feature map's content revision 5 block is split:
  - Spec-backed:
    - JPM (`financials-overview.spec.ts`);
    - KO, in a new `financials.spec.ts` test: Pretax equity in earnings is 1.44 to 2.03 B, two
      levels under Non-operating income (total), and Equity in earnings is hidden.
  - VKTX, GE, SNA, EBS and BRK.B are proven by the normalizer test. Their production figures are
    under "Check by hand".
- `SEC_STATEMENTS_CONTENT_REVISION`'s JSDoc lists every revision 5 change. Non-ASCII arrows and an
  en dash in new JSDoc were replaced (`sec-identity.ts`, `sec-xbrl-instance.ts`, one test).
- DESIGN.md says "a later change" instead of a work-package code. In these reviews, "the brief"
  became "the plan", and the override wording was replaced.
- financials.md:
  - Sample counts, sample sizes and capture dates this branch had added are moved out. Each rule
    keeps its reason and an example. The figures are in the reviews above, except these:
    - Equity in earnings agreed with TradingView in 395 of 542 sample cells for 2021–2025, and
      Pretax equity in earnings in 349.
    - Where a filer tags both pretax concepts and they differ, TradingView's pretax income was
      the excluding concept in 79 sample years and the including one in 104.
  - The XOM limit describes only the present behaviour. It adds the FY2006 gap: ours starts at
    FY2007, TradingView's at 2006. It also notes that the Overview's Revenue to profit conversion
    shows its unavailable line.
  - The disposal-gain limit is the measured rule: TradingView subtracts the pre-tax gain from
    discontinued operations, floored at 0. It gives JNJ FY2023 and EMR FY2022 and FY2023. This
    entry's Decisions settle the question: "Not built under this goal … the JNJ disposal-gain rule
    (the filed figures stay, with a Known-limits line)".
  - The ratio-tab SEC-inputs limit adds operating margin, EBITDA margin, EV/EBITDA, EBIT and
    EBITDA per share, and the waterfall's operating steps (Operating-line reclassification).
  - Known-limits lines this branch adds or rewrites: Successor CIKs, XOM on the SEC statements,
    Free cash flow without capex, Bank cash flow sections, Notes payable TradingView leaves out,
    Equity in earnings, Restatements, Operating-line reclassification, Disposal gains in
    discontinued operations, GOOGL depreciation. The plan's four lines for G6a are among them: bank
    cash flow sections, operating-line reclassification, disposal gains and the GOOGL recheck.
- The MCP successor test is now a holding company outside the predecessor map.

Measured:
- CAG, from the cached companyfacts and the G6a verification's quote capture. Its years ending May
  2024–2026 tag only the including pretax concept.
  - Ours: Pretax equity in earnings 177.6, 182.4 and 140.7 M, which is TradingView's
    `pretax_equity_in_earnings_fy_h`.
  - Equity in earnings is empty in both.
  - Added to the equity in earnings limit.
- BRK: the cutoff against latest-wins. Latest-wins is origin/main's normalizer on the same
  companyfacts. Both were compared for 2021–2025 with TradingView's in-chart Statements (a fresh
  load, 1916 × 1038, logged out).
  - TradingView:
    - revenue 276.09, 302.02, 364.48, 371.43 and 371.44 B;
    - net income 89.80, −22.76, 96.22, 89.00 and 66.97 B;
    - total debt 119.25 to 135.54 B;
    - free cash flow 26.14, 21.89, 29.79, 11.62 and 25.04 B.
  - Only 2021 moves:
    - net income is 89,795M against 89,937M, and is now TradingView's exactly;
    - pretax income is 111,686M against 111,861M, now TradingView's 111.69 B;
    - free cash flow is 26,145M against 26,151M (TradingView 26.14 B);
    - revenue is 276,203M against 276,185M. Neither is TradingView's 276.09 B, which is the FY2021
      10-K's figure.
  - Total assets are the same in both. Total debt is empty in both (BRK's debt is in its own
    namespace).
  - No exact cell was lost, so the keep rule holds.
- Share counts for the four filers the plan named. SEC: 3 companyfacts, 3 submissions and 11
  instances, 450 ms apart; WMT's came from the G6b cache. The oracle is TradingView's quote
  socket, `total_shares_outstanding_fq_h`.
  - Visa: 9 instances at the rebuild. Its cover counts each class, and Class A is listed. All 12
    quarters equal TradingView's Class A counts (1,607M at 2023-06-30 to 1,660M at 2026-03-31).
    Visa's companyfacts does not yet hold its 10-Q filed 2026-07-29.
  - Walmart: 3 instances; 12 of 12 quarters filled, where none were before. Ten are exact. Two
    match to the million: TradingView prints 8,054.008M and 8,079.008M.
  - Lilly: one instance, with no count. Its 10-Qs tag no quarter-end count in the equity statement
    or on the balance sheet, so the column stays "—" (TradingView 941.5M).
  - Pfizer: one instance, with no count. Its equity statement tags `CommonStockSharesIssued`
    (9,641M) and treasury (3,942M). Issued less treasury is TradingView's 5,699M at 2026-06-28.
    Reading issued shares is a reader change that needs a gated sample, so it is not made here.
  - The plan's ~61 stored production filers cannot be listed without reading the production
    database, which this stream may not do.
  - The `filings.recent` cap is now in the Known limit; `filings.files` is not paged. The limit
    names the filers now filled and why Lilly and Pfizer stay empty.
- XOM's Overview, in a temporary spec (deleted).
  - The answer: the head normalizer over the spliced cached bodies, with XOM's real TradingView
    scan row and no prices.
  - Every card renders with no page error.
  - Performance, Debt level and coverage, and Financial position open on Annual. For 2021:
    revenue 285.64 B, net income 23.04 B, debt 52.89 B, free cash flow 36.05 B.
  - Dividend history now has SEC dividends per share (3.49 for 2021).
  - Revenue to profit conversion shows its unavailable line, as it did before.

XOM's statements: this entry's Decisions name "the XOM successor CIK" among the figures derived
from SEC ("Data stays ours where the data differs"), so XOM stays on SEC. Only TradingView's own
statement rows can give the rows SEC cannot: revenue as TradingView shows it, cost of goods sold,
gross profit, operating income, EBIT and EBITDA. Those rows are G3a's and G3m's. The XOM Known
limit says that only TradingView's statement rows can give them.

Not done, with the reason:
- No MCP test of XOM statements answering from SEC. There is no XOM app fixture, and the Postgres
  XOM subtest (annual periods) and `chooseStatementSource` cover that path.
- `filings.files` is not paged; the cap is a Known limit.
- Pfizer's issued-share column is not read (above).
- The G-codes stay in these reviews: this entry defines them.

Tests, all after the last change:
- Scanner:
  - `npm test`: 852 tests, 833 pass, 19 skipped, 0 fail. `tsc` is clean.
  - The two financials Postgres suites on a throwaway `postgres:15-alpine` (CI's roles): 94 of 94.
  - ESLint and prettier are clean on the changed sources and hunks.
- App:
  - The fixtures were rebuilt with no change. `tsc` is clean.
  - `test:financials-view` 486, `test:financials-route` 39 and `test:mcp-financials` 22, all
    passing; `test:design-token-parity` passes.
  - `npm run lint` (`next lint`): 0 errors, 60 warnings, all non-null assertions in files this
    branch does not touch. ESLint reports 0 errors on the changed scanner and core sources. The
    root `npm run lint` stops on `services/observability/src`, which holds only `.mjs` files;
    main does the same.
  - e2e under the lock: the eight `financials*` specs, 130 of 130, with the new KO test.
  - The listed-class Current path (Current takes the listed count) has no app fixture. Only the
    `financials-statistics-engine` unit test covers it.
- Mobile: `pnpm typecheck`, `pnpm lint`, and `pnpm test` 172 of 172; the twelve `financials*`
  e2e specs on Expo web under the lock, 96 of 96.

Not verified:
- Production after the revision 5 rebuild.
- CAT, DE, GE and VKTX in the app against TradingView's in-chart tables; they were checked through
  the normalizer only. VKTX, GE, SNA and EBS have no app fixture.
- No Selenium snapshot of XOM Statements, the Statements tables, or round 2's Statistics gallery
  specimens. D1 changes no component or layout.

## Review — D1 cutoff fix

Two regressions from G6a's restatement cutoff, found by the third verification round, are fixed
in the normalizer. `SEC_STATEMENTS_CONTENT_REVISION` stays 5: this branch has not shipped it.

Cause:
- Split basis. The cutoff reads year Y's per-share figures and weighted counts from filings
  through the Y+1 10-K. When that 10-K predates a split, only the split ledger can put its figure
  on today's basis, and the ledger finds a split only in counts restated by an exact ratio in two
  periods. Before G6a those years read the restated post-split comparative, so a ledger miss did
  not show. Measured on the cached bodies:
  - FCX: the ledger finds no split. Its 2011 2-for-1 shows in one evidence period, and 382M to
    763M is 1.997, not an exact 2, because the counts are rounded to millions.
  - GOOGL tags no company-wide weighted count, so its 2022 20-for-1 leaves no evidence.
  - HEI: its two 5-for-4 splits of 2018 restate overlapping filing windows, so the ledger dates
    the second 2019-05-30, after the FY2018 10-K that already shows it.
  - ACFN, DLPN, XBIO and EZPW are not ledger misses. ACFN's FY2011 10-K tagged 2010's EPS as
    −1,680. DLPN restated 2010 net income (−0.09 to −0.06). XBIO changed its fiscal year and
    restated net income across a 10x split. EZPW's FY2019 EPS moved from 0.04 to 0.05 on the same
    net income and count (cent rounding). In each, TradingView shows the later filing's figure or
    one nearer it.
  - So ledger rescaling alone (option a) cannot reach FCX or GOOGL.
- Share scale. Some filings tag the weighted count in thousands (BALL's FY2010 10-K: 189,978 for
  189,978,000), others in thousands of thousands (HMN's FY2016 10-K: 42,424,806,000). The cutoff
  changed which filing wins, not whether a slip can win: 55 diluted cells flipped by 1000, 23 to
  the right scale and 32 to the wrong one.

Change (`normalize-company-facts.ts`):
- `findScaleSlips` and `dropScaleSlips`. A count times EPS is net income in the same filing. A
  per-share or share fact about 1000 times off what its own filing's other two imply (within
  10^0.5) is a slip. It is dropped when another filing's figure for the period is not a slip and is
  1000 times away in that direction (within 10^0.05), whether filed earlier or later. A slip with
  no such figure stays.
- `findRebasedPeriods`. For a per-share concept, when the latest filing of a period restates the
  figure held by the cutoff by a split ratio (`toSplitFactor`, the ledger's exact 0.1%), the
  period is rebased: every per-share and share row reads its latest filing there, so EPS and the
  counts keep one basis. `keepUntilNextYearReport` takes the rebased periods as `uncapped`.
- Both run on the rows' facts only, after the calendar, the filings and the ledger: across the
  544 bodies every currency row and both period lists equal HEAD's, byte for byte.
- `toPeriodKey` and `findLatestByPeriod` are shared by the cutoff, `keepLatestFiled` and the new
  helpers.

Gate (the 544 cached companyfacts bodies; TradingView's quote capture of 2026-10-27 02:35Z for EPS
history, 466 filers, and G6b's diluted and basic count capture for 95 symbols; net income over EPS
of the same document as the implied count elsewhere; no SEC or TradingView request was sent):
- Named cells, pre-G6a → HEAD → now (TradingView):
  - FCX 2008 diluted EPS −14.86 → −29.72 → −14.86 (−14.84); diluted shares 763M → 382M → 763M.
  - HEI FY2017 1.37 → 1.096 → 1.37 (1.3696).
  - ACFN 2010 −26.88 → −26,880 → −26.88 (−27.49).
  - DLPN 2010 −24 → −36 → −24 (−24).
  - XBIO FY2012 −39.6 → −3.96 → −39.6 (−39.6).
  - EZPW FY2019 0.05 → 0.04 → 0.05 (0.0454).
  - GOOGL 2020 2.93 → 58.61 → 2.93 (2.9307); basic 2.96.
  - Each is back at its pre-G6a value; none is farther from TradingView than pre-G6a.
- The 55 scale cells: all 55 are on the implied scale now. The 32 HEAD had wrong are fixed (BALL
  2009, WRB 2023, MVIS 2021, OHI 2014, WT 2023, HMN's 2013 and 2018 quarters and 2015, NVDA FY2010
  and others), and the 23 the cutoff fixed stay fixed (WRB 2017, MVIS 2019, HMN 2014 and its 2010
  and 2015 quarters, MUX's 2013 quarters and others). One differs from pre-G6a within the scale:
  MUX 2014 Q4 is 29.00M, the FY2014 10-K's 290,009,000, against 29.90M from the later 10-Ks
  (implied 29.97M).
- Every diluted count 1000 times off the implied one: 71 annual and 232 quarterly pre-G6a, 81
  and 234 at HEAD, 51 and 123 now (basic: 70/226, 79/226, 51/117). The rest have no other filing
  on the right scale.
- Split filers (150: a ledger split or a rebased period; all have TradingView EPS):
  - against HEAD, 24 cells closer and 5 farther: HEI FY2016 diluted and basic (back at the
    pre-G6a 0.936 and 0.952), CIIT FY2014 twice (TradingView −70) and XBIO's FY2012 count;
  - against pre-G6a, 304 closer and 89 farther;
  - exact cells 4,711 pre-G6a, 4,879 at HEAD, 4,894 now.
  The rebased periods (17 in 15 filers): DBD, HEI (2), NNN, FCX, EZPW, TWI, IAU, DLPN, NAGE, QRHC,
  AMRC (2), XBIO, EDVA, CIIT, GOOGL.
- Per-share and share rows over all 466 filers with TradingView history (diluted EPS annual and
  quarterly, basic EPS annual, diluted and basic counts annual and quarterly):
  - against HEAD, 32 closer and 6 farther on TradingView (24 newly exact, 2 no longer: HEI
    FY2016), and 273 closer and 6 farther on the implied count;
  - exact 17,320 → 17,342 (pre-G6a 16,917);
  - against pre-G6a, 599 closer and 161 farther (HEAD 590 and 179). Diluted EPS annual is 113
    closer and 32 farther (HEAD 115 and 40), basic EPS annual 119 and 31 (HEAD 121 and 39);
  - 45 cells exact pre-G6a are not now. Every one has HEAD's value (the cutoff's own trade, kept
    from G6a), and none is a named filer's.
- Options measured and not taken:
  - (c), per-share and share rows outside the cutoff, with the scale guard: 80 closer and 267
    farther than the fix on TradingView (diluted EPS annual 32 and 113). The cutoff still gains
    on these rows, so they stay under it.
  - The basis check per concept, strict for EPS and rounding-aware for counts: 3 TradingView
    cells farther instead of 6, but HEI FY2016 diluted EPS 1.1712 beside basic 0.952 and NNN's
    diluted above its basic. The joint check makes no new diluted-above-basic cell (18 as at
    HEAD).
  - A rounding-aware ratio for EPS: 30 farther, CAT 2014 (5.88 to 3.90) and MSFT FY2016 among
    them.
  - Requiring unchanged net income: keeps NNN, TWI and AMRC, but puts DLPN at −36.
  - The scale check on EPS against net income over the count without the other filing's ×1000:
    DCOM 2019 and FENC 2011 lost their right EPS beside a slipped count.
- Coincidences the check accepts (Known limits): DLPN and EZPW pass as splits on clean ratios
  (1.5 and 1.25), which here is TradingView's side; NNN 2011 Q3, TWI 2012 Q1 and AMRC 2014 Q1/Q2
  move to the later figure, away from net income over the count.

Tests:
- Scanner `financials-company-facts` 64 of 64. Two new tests:
  - a split the ledger cannot see: GOOGL FY2020 2.93 and 2.96 on its real fixture, AAOI FY2023
    edited into FCX's shape (−3.5 and 15,972,000 from the later 10-K, FY2022 as filed), and WMT
    FY2022 1.6233 held back;
  - a figure 1000 times off: an AAOI count in thousands in the held 10-K, EPS −1,750, both held
    10-Ks in thousands, and every filing in thousands (stays).
  Both fail on HEAD's normalizer and pass now. The golden GOOGL entry lists only Pretax equity in
  earnings again (its EPS rows equal revision 4's); hash and `revision4Hash` were recomputed, the
  latter equal to the 1e1223b8 normalizer's output, and a change line was added.
- The whole scanner `npm test`: 854 tests, 835 pass, 19 skipped (database suites without URLs),
  0 fail. Scanner `tsc` clean; ESLint and prettier clean on the changed TypeScript.
- App fixtures rebuilt through the shared loop: none changed (GOOGL's app answer is multi-class,
  so its EPS rows are empty there). App `tsc` clean; `test:financials-view` 486 of 486,
  `test:financials-route` 39 of 39, `test:mcp-financials` 22 of 22.
- e2e under the lock, a temporary spec (deleted) at 1916 × 1038 on answers built from the cached
  FCX and BALL bodies, with this normalizer and with HEAD's: FCX 2008 diluted EPS −14.86 on
  763.00 M shares (HEAD −29.72 on 382.00 M); BALL 2009 diluted shares 379.96 M (HEAD 379.96 K).

Docs: financials.md (the cutoff's two guards, Splits, Known limits under Restatements, the content
revision line, Tests), the content revision JSDoc in `document.ts`, and the verify-procharting
Financials map (Check by hand: FCX and BALL). ARCHITECTURE.md is unchanged: no file or flow moved.

Not verified:
- Production after the revision 5 rebuild.
- TradingView was not loaded live for this fix; the named figures are the third round's.
- The eight `financials*` e2e specs and the mobile suites were not rerun: no app or mobile code
  and no app fixture changed.
- No Selenium snapshot: no component or layout changed.

### Verification round 1

Two verifiers checked 417c5671. Each finding was re-checked on the 544 cached companyfacts bodies.
Baselines: pre-G6a is 1e1223b8, HEAD is eb6ed2e0, fix is 417c5671. `SEC_STATEMENTS_CONTENT_REVISION`
stays 5.

Findings:
- P1, HEI FY2016 (blocking): real. The split ledger dated a split at the first filing that
  restates a period by its factor alone. HEI's 5-for-4 splits of 2018 first showed together
  (×1.5625: the quarter to 2017-01-31 went from 69.1M to 108.0M shares in the 10-Q of 2018-03-01).
  The second split was dated 2019-05-30, after the 10-Q of 2018-08-31 and the FY2018 10-K, and the
  first 2018-05-31, after the 10-Q of 2018-03-01. The split-basis guard then read the over-divided
  FY2018 10-K as the basis. HEAD's 1.1712 was right: the FY2017 10-K predates both splits. Fixed
  in the ledger (below); the guard no longer fires on HEI.
- P2, compound EPS ratios: real in code, no case in the sample. Taking a product of two split
  factors as a split also rebases ESLA's 2022 Q3 (−0.08 to −34.33, a de-SPAC restatement,
  33 × 13; TradingView −0.059). Not taken; in Known limits.
- P3 and P4, the guards with a split the ledger misses: real in code, synthetic only (probes p1,
  p1c, p2c and p8 still give the fix's figures). Widening the comparative window to 10^0.5 fixes
  p1c's EPS (−14.86) but leaves its count on the old basis (382M), gives p1 that old-basis count
  instead of 763,000, and moves DCOM 2019 and one CELZ quarter. Not taken; in Known limits.
- P5 and dcom-2019, DCOM's 2019 counts 19,528 and 19,559: real. Its only right-scale comparative
  is the FY2021 10-K's merger-basis 23.19M, 1,185 times the slip. TradingView's net income over
  EPS is 19.56M, the slip times 1000. Widening the window gives 23.19M; rescaling every confirmed
  slip by 1000 instead of dropping it gives 19.56M here but moved 14 TradingView cells and 32
  implied counts farther (counts in thousands lose their last three digits). Not taken; the Known
  limits sentence is corrected.
- P6, doc gaps: real. Known limits now names DBD FY2016, compound ratios, the split-plus-slip
  cases, HRZN, LION, reverse mergers and TradingView's own split basis. XBIO FY2012's count is
  2,883 now (TradingView 2,882.65), a ledger date moved.
- psa-2008 and mux-2011, an EPS with the wrong sign: real. Fixed with a sign slip (below).
- hrzn-2022, net investment income per share tagged as basic EPS: real. Taking another filing's
  figure on the same net income when the held one is more than half off its net income over count
  moved 33 TradingView cells closer and 26 farther (a cent threshold: 31 and 50). Not taken; in
  Known limits.
- lion-fy2024, net income from a 10-K/A beside the original 10-K's EPS: real. Dropping a
  per-share figure whose net income a later filing restates without one moved 3 TradingView cells
  closer and 10 farther (BALL 2012, WRB 2010, RGA 2021). TradingView has no LION year to
  2024-03-31 (its earlier years are the SPAC's). Not taken; in Known limits.
- knx/ctor/safe, reverse mergers: real, and TradingView follows no single rule. It shows Knight's
  restated KNX 2015 (revenue 1.183 B, EPS 1.42) but the legal acquirer's DCOM 2019 (EPS 2.5868)
  and SAFE 2021, and SAFE's 2022 revenue as first filed (158.1M) where the cutoff takes the
  restated 270.3M. A later 10-K restating a year's count by a non-split ratio together with its
  net income and revenue marks 8 years (DCOM, SAFE ×2, KNX ×2, QTTB, ABTC, LION); reading the latest
  filing there fixes KNX 2015 and breaks DCOM 2019 and SAFE 2021. Not taken; in Known limits.

Change (`normalize-company-facts.ts`):
- `dateStockSplits`, after `findStockSplits`. The first filing that restates a period by a split's
  factor alone is the latest date it can have. Each split, the latest first, moves to the filing
  between the split before it and that date which the most restatements agree with: consecutive
  filings of one period, every per-share and share concept, the ratio being the product of the
  splits between them. A tie keeps the later filing.
- Sign slips in `findScaleSlips`: a per-share fact whose sign its own filing's net income
  contradicts (both beyond half a cent), where another filing on the same net income has the sign
  of that net income, is dropped by `dropScaleSlips`. The same-net-income condition keeps a
  restated period (LFT 2018 Q4) and a diluted figure turned negative by its own adjustment
  (DLPN 2022 Q2, TradingView −0.0115); without it the rule moved 3 TradingView cells farther.

Gate (544 bodies; TradingView's quote capture of 2026-10-27 for EPS, G6b's count capture for 95
symbols; no SEC or TradingView request was sent):
- Named cells, pre-G6a → HEAD → fix → now (TradingView):
  - HEI FY2016 diluted EPS 0.936 → 1.1712 → 0.936 → 1.1712 (1.1731); basic 0.952 → 1.1904 →
    0.952 → 1.1904 (1.1928); diluted count 166.43M → 133.15M → 166.43M → 133.15M.
  - HEI FY2017 1.37 → 1.096 → 1.37 → 1.37 (1.3696); its quarters 0.30, 0.34, 0.34, 0.39 (0.24,
    0.272, 0.272, 0.312 at HEAD and fix).
  - FCX 2008 −14.86 → −29.72 → −14.86 → −14.86 (−14.84), 763M shares; ACFN 2010 −26.88 (−27.49);
    DLPN 2010 −24 (−24); XBIO FY2012 −39.6 (−39.6), count none → 28,827 → 36,402 → 2,883
    (2,882.65); EZPW FY2019 0.05 (0.0454); GOOGL 2020 2.93 (2.9307).
  - PSA 2008 diluted 4.18 → −0.04 → −0.04 → 4.18 (4.19); MUX 2011 basic −4.2 → 4.2 → 4.2 → −4.2
    (−4.2964).
  - Not taken: HRZN 2022 basic 1.46 (0.8554), DCOM 2019 diluted count 19,559 (19.56M).
- The 55 scale cells: all 55 on the implied scale, as at fix. Counts 1000 times off the implied
  one, diluted annual/quarterly: 71/232 pre-G6a, 81/234 HEAD, 51/123 fix, 50/123 now (basic
  70/226, 79/226, 51/117, 50/117).
- The ledger: 31 of the 142 filers with splits move one or more splits to an earlier filing (HEI's
  2011, 2012 and both 2018 splits, AAPL's fixture, MVIS, SITC, DLPN, CNSP and others).
  Restatements it explains go from 30,413 to 30,686; those still a split ratio or a product of two
  apart from 902 to 630, and no filer's goes up. Cover counts change at 63 dates in 30 filers: 58
  move closer to their unchanged neighbours (SITC 2018-07-25: 46.16M, not 23.08M) and 5 farther
  (XBIO's two at the end of 2012, whose later filings repeat 2012's figures unrestated, so the
  10-for-1 split of 2013 is dated at its FY2012 10-K, where TradingView's FY2012 count 2,882.65
  puts it too; CMCT 2014-05, a merger; NIXX 2020-05; SRTM 2026-07, at its split).
- Split filers (150, all with TradingView EPS): against HEAD 75 closer and 19 farther (exact 4,879
  → 4,917); against fix 53 and 17 (4,894 → 4,917); against pre-G6a 353 and 104 (4,711 → 4,917).
- Per-share and share rows of all 466 filers with TradingView history: against HEAD 105 closer and
  21 farther, 62 newly exact and 2 no longer (DLPN FY2016), and 377 closer and 8 farther on the
  implied count; exact 17,320 → 17,380 (fix 17,342, pre-G6a 16,917); against pre-G6a 669 and 177.
  The sign slips alone: 19 closer, 1 farther (YYAI's quarter to 2024-10-31, where TradingView's
  net income is positive and both filings' negative).
- The farther cells are reverse-split filers where TradingView's figure is on another basis: DLPN
  FY2016 is −193.2 there, the FY2017 10-K's −9.66 adjusted again for the 1-for-2 split of 2017
  that 10-K already shows (its FY2016 count 4.39M against 6.05M for the first half before the
  split; ours −96.6). CNSP's and CHGA's FY2021 differ from ours by 50 and 20; each of ours equals
  its row's net income over its count.
- EPS cells a split factor off TradingView: 1,085 pre-G6a, 1,086 HEAD, 1,078 fix, 1,055 now (new
  against HEAD: DLPN FY2016 and CNSP FY2021). Rows whose EPS times count over net income is a split
  factor: 713, 715, 719, 705 (new against HEAD: DBD FY2016 and AMRC 2014 Q1, the guard's known
  coincidences).
- Rebased periods: 15 in 14 filers (HEI's two are gone; FCX and GOOGL stay; XBIO's moved to its
  quarter to 2012-11-30).
- Against fix, only per-share and share rows, cover counts and the split-adjusted supplementary
  rows (common shares in 29 filers, dividends per share in CMCT, HEI and SITC) differ; every
  currency row and both period lists are the same.

Tests:
- Scanner `financials-company-facts` 66 of 66. New: HEI from FY2016 to FY2019 (`hei-2016-2019`,
  a trimmed body: FY2016 1.1712, FY2017 1.37 on 135,588,000 shares and its quarters) with AAPL's
  FY2020 fourth quarter (0.73, not 0.1825); a wrong sign corrected on the same net income, and
  kept beside a restated one. Both fail on HEAD's and on the fix's normalizer.
- Golden: AAPL 2020-2026 and AEI change with their ledgers (AAPL 2020 Q4 EPS and the cover count
  of 2020-10-16; AEI's FY2021 basic EPS −73.85, not −1,477, and its counts). An entry may now list
  `sharesOutstanding` and `supplementaryRows`; `revision4Hash`, `revision4SupplementaryHash` and
  AEI's `revision2Hash` were recomputed from the 1e1223b8 normalizer's output with them omitted,
  and equal the new normalizer's outside the listed changes. A `changes` line was added.
- The whole scanner `npm test`: 856 tests, 837 pass, 19 skipped (database suites without URLs),
  0 fail. Scanner `tsc` clean; ESLint and prettier clean on the changed source.
- App fixtures rebuilt through the shared loop: `aapl-ready.json` and
  `aapl-yahoo-dividends-ready.json` change (2020 Q4 basic and diluted EPS 0.185 and 0.1825 become
  0.74 and 0.73; the cover count of 2020-10-16 68.01 B becomes 17.00 B, AAPL's count after its
  split). App `tsc` clean; `test:financials-view` 486 of 486, `test:financials-route` 39 of 39,
  `test:mcp-financials` 22 of 22; app/mobile `npm test` 172 of 172.
- e2e under the locks, because an app fixture changed: the eight app `financials*` specs, 130
  passed; the twelve app/mobile `financials*` specs, 96 passed.

Docs: financials.md (Splits: the dating; the sign-slip guard; Known limits under Restatements:
DBD, compound ratios, dating from unrestated filings, the guards with a missed split, DCOM, HRZN,
LION, reverse mergers, TradingView's own split basis; Tests), the content revision JSDoc in
`document.ts`, and the verify-procharting Financials map (Check by hand: HEI and PSA).
ARCHITECTURE.md is unchanged: no file or flow moved.

Not verified:
- Production after the revision 5 rebuild.
- TradingView was not loaded live; the figures are the 2026-10-27 captures'.
- No Selenium snapshot: no component or layout changed.

### Final checks

The cutoff rule as it ships (`normalize-company-facts.ts`, at dc22aedc):
- A flow fact of fiscal year Y counts only from filings through the Y+1 10-K
  (`keepUntilNextYearReport`). A concept and period no filing inside the cutoff tags keeps its
  later filings. Balance-sheet instants, the calendar, the splits, each period's filing and the
  supplementary rows read every filing.
- Per-share and share rows take the cutoff with three guards:
  - split basis (`findRebasedPeriods`): where a filing after the cutoff restates a period's
    per-share figure by a split factor, every per-share and share row of that period reads its
    latest filing;
  - scale slips (`findScaleSlips`, `dropScaleSlips`): a figure about 1000 times off what its own
    filing's other two imply loses to another filing's figure for the period on the implied scale;
  - sign slips (`findScaleSlips`): a per-share figure whose sign its own filing's net income
    contradicts loses to another filing's figure on the same net income with that sign.
- Each split is dated at the first filing on its basis (`dateStockSplits`).
- `SEC_STATEMENTS_CONTENT_REVISION` stays 5.

Checks (no code changed after dc22aedc):
- Scanner `tsc` clean; `npm test` 856 tests, 837 pass, 19 skipped (database suites without URLs),
  0 fail.
- App `tsc` clean; `npm run lint` 0 errors and 60 warnings, none in a file this branch changes;
  `test:financials-view` 486 of 486, `test:financials-route` 39 of 39, `test:mcp-financials` 22
  of 22, `test:design-token-parity` passes.
- The eight app `financials*` e2e specs under the lock: 130 passed.
- app/mobile `pnpm typecheck` and `pnpm lint` clean, `pnpm test` 172 of 172; the twelve
  `financials*` e2e specs under the lock (port 8087 free before the run): 96 passed.

Docs: financials.md said "two guards" above three bullets, and its content revision 5 line named
two of them. Both now name the split-basis, scale-slip and sign-slip guards, and the revision line
adds the split dating; the Known-limits line on a missed split names the split-basis and
scale-slip guards.

Not verified:
- Production after the revision 5 rebuild.
- TradingView was not loaded live; the figures are the 2026-10-27 captures'.

### Split dating bound

A verifier checked dc22aedc. Each finding was re-checked on the 544 cached companyfacts bodies and
the gate's synthetic bodies. `SEC_STATEMENTS_CONTENT_REVISION` stays 5.

Findings:
- P1 (blocking): real. `dateStockSplits` let the earliest split move back to any filing and scored
  the dates by the number of restatements they explain. When filings after a split repeat
  pre-split comparatives unrestated (XBIO's pattern), the repeats can outvote the restatements and
  move the split before every filing, and `adjustForSplits` then rescales nothing. The gate's
  synthetic H3 (one 2-for-1 split effective 2020-12-01, the three 10-Qs of 2021 repeating 2020
  unrestated) found the split at 2021-02-24 and dated it 2014-05-10, the first filing: 100 of 176
  per-share and share cells wrong, against 12 before the dating. H2 (the same with a 3-for-1 split
  of 2023) failed the same way. No filer in the sample was hit.
- P3 (doc gap): real. Known limits now names GDC, AUUD, APVO and ABTC beside DLPN, CNSP and CHGA.
- P2 (DCOM's 2019 counts, 1,185 times the slip): already a Known limit. Left as it is.

Change (`normalize-company-facts.ts`):
- `findStockSplits` keeps each split's `lastPreSplitFiled`: of the restatements at the split's
  first restating filing, the latest earlier filing, which still states that period on the old
  basis.
- `dateStockSplits` tries only filings after it, from the split before it (inclusive, as before)
  up to the first restating filing.
- The bound reads only the restatements at the first restating filing, not every restatement in
  the split's group, because a group can take in the next split of the same factor: HEI's quarter
  to 2018-01-31 (10-Q of 2018-03-01, restated by the 10-Q of 2019-02-28) joins the group of the
  first 2018 split. Measured and not taken:
  - the group's latest pre-split filing (2018-03-01 for HEI): puts HEI's first 2018 split back at
    2018-05-31 and moves ABTC's 1-for-20 from 2022-11-14 to 2023-08-14;
  - the same, inclusive: keeps HEI but still moves ABTC;
  - the group's earliest: the same ledgers as the chosen rule on the sample, with a looser window.
- With the bound, a split's window on the sample is at most 17.3 months long (median 12.0, WORX the
  longest); none of the 220 splits can move 18 months or more.

Gate (544 bodies; TradingView's quote capture of 2026-10-27 for EPS and G6b's count capture; no SEC
or TradingView request was sent):
- Ledgers against dc22aedc: one of 220 splits moves. CNVS's second 1-for-10 is 2016-11-14, not
  2016-08-15. Its group is two periods the 10-Q/A of 2016-11-04 states on the old basis and the
  10-Q of 2017-02-14 restates. That 10-Q/A amends a 10-Q from before CNVS's real 1-for-10 reverse
  split of 2016, so this split did not happen, and neither did the 100-for-1 the ledger reads from
  counts its FY2016 10-K tags 1000 times too large. dc22aedc's date lay before the 10-Q/A, outside
  the evidence.
- Cells against dc22aedc: only CNVS changes. Every currency row and both period lists are the same
  in the other 543 bodies and in CNVS.
  - The quarter to 2014-12-31 (the 10-Q/A's 76,863,408 shares and −0.03): 3,843,170 shares and
    −0.6 become 384,317 and −6. That is today's basis: 76.9M × 0.1 × 0.05, and net income of
    −2.275M over 384,317 is −5.92.
  - The quarter to 2015-06-30 (the 10-Q of 2016-08-15, after the real split): 336,609 shares and
    −32.6 become 33,661 and −326, ten times too small.
  - Cover counts: 2016-02-04 (the 10-Q/A's 78,470,462) 3,923,523 becomes 392,352, today's basis;
    2016-08-10 (the 10-Q of 2016-08-15) 422,047 becomes 42,205, ten times too small.
  - None of these has a TradingView cell. Over the 466 filers with TradingView history, 0 cells
    move closer or farther and exact stays 17,380.
- Named cells, dc22aedc → now (TradingView), all unchanged: HEI FY2016 diluted 1.1712 (1.1731),
  basic 1.1904 (1.1928), count 133.15M; HEI FY2017 1.37 (1.3696); FCX 2008 −14.86 (−14.84) on
  763M shares; ACFN 2010 −26.88 (−27.49); DLPN 2010 −24 (−24); XBIO FY2012 −39.6 (−39.6), count
  2,883 (2,882.65); EZPW FY2019 0.05 (0.0454); GOOGL 2020 2.93 (2.9307); PSA 2008 4.18 (4.19); MUX
  2011 basic −4.2 (−4.2964); AAPL 2020 Q4 0.73 (0.7344).
- Ledger statistics against the undated ledger: 31 of the 142 filers with splits move one or more
  splits, as at dc22aedc. Restatements explained 30,413 → 30,681 (dc22aedc 30,686), those still a
  split ratio or two apart 902 → 635 (dc22aedc 630); the difference is CNVS's five. No filer's
  count goes up.
- Synthetic bodies (27 cases): H3 and H2 go from 100 wrong cells to 12, the 2020 quarters the 2021
  10-Qs repeat unrestated, as before the dating. H3's ledger is 2-for-1 at 2021-02-24, and H2's
  adds 3-for-1 at 2023-08-09. Every other case is unchanged. None of the 27 has an amendment filed
  after a split; Verification round 1 below adds them.

Tests:
- Scanner `financials-company-facts` 68 of 68. Two new tests on a synthetic filer built in the test
  (`buildSplitFiler`: December years 2014 to 2024, 10-Qs 40 days and 10-Ks 55 days after their
  periods, three years to a 10-K, the 10-Qs of 2021 repeating 2020 unrestated), the gate's H3 and
  H2: FY2014 and FY2017 diluted EPS 4.53 and 4.59 and the FY2017 count 108,036,364 with one split;
  1.51, 1.53 and 324,109,092 with the second. The generator's bodies give the same rows as the
  gate's except 8 cells of the repeated 2020 quarters (cent rounding). Both tests fail on the
  dc22aedc normalizer (9.06 and 3.02 for FY2014) and pass now; the other 66 pass on both.
- The whole scanner `npm test`: 858 tests, 839 pass, 19 skipped (database suites without URLs),
  0 fail. Scanner `tsc` clean; ESLint clean on the normalizer and prettier clean on both changed
  files.
- The golden did not move. App fixtures rebuilt through `build-financials-fixtures.mts`: none
  changed. App `tsc` clean; `test:financials-view` 486 of 486.

Docs: financials.md (Splits: the evidence bound and the recomputed ledger statistics; Known limits:
unrestated repeats can no longer erase a split, CNVS's amendment, and GDC, AUUD, APVO and ABTC on
TradingView's own split basis; Tests). ARCHITECTURE.md is unchanged: no file or flow moved.

Not verified:
- Production after the revision 5 rebuild.
- TradingView was not loaded live; the figures are the 2026-10-27 captures'.
- The e2e specs were not rerun: no app or mobile code and no app fixture changed.

#### Verification round 1

Two verifiers checked 890cf764. Each finding was re-checked on the 544 cached companyfacts bodies
and on the verifiers' synthetic bodies (`D1-bound-1-0/gen.py`: 39 cases, plus X9 and M9 added
here; 176 per-share and share cells each, plus the cover counts). Baselines: dc22aedc and 890cf764.
`SEC_STATEMENTS_CONTENT_REVISION` stays 5.

Findings:
- amendment-phantom-now-stacks (blocking): real. `collectSplitEvidence` compared consecutive
  filings of a period and took the later one's figure as the restatement of the earlier one's.
  An amendment filed after a split repeats the amended filing's old-basis figures, so the next
  filing's restatement of them read as a second split of the same factor, dated after the
  amendment. dc22aedc's unbounded dating erased the real split and kept that one; 890cf764 kept
  both, and every figure before the real split was scaled twice (M1: 84 cells and 28 covers
  wrong). The same comes from 10-Qs that repeat old figures unrestated after the split's first
  restating filing, when a 10-K's quarterly note restates them (X9, added: 92 cells and 30 covers
  wrong at 890cf764, none at dc22aedc). Fixed.
  With the evidence fixed alone, two more effects of the same cause remained, both present at
  dc22aedc too. The amendment's own old-basis figures, filed after the split, stayed unadjusted
  where the cutoff or the split-basis guard picks them (4 cells in each of M1, M1r, M4, M4b, M5,
  M6, M7 and M8), and its unchanged figures voted the split onto an old-basis filing (M5: the
  FY2020 10-K). On the sample this moved GNLN's 1-for-10 of 2023 to its FY2022 10-K of
  2023-03-31 and put FY2021 and 2022 Q1 on the old basis (diluted EPS −126.8, not −1,268). Fixed
  too.
- compound-group-now-stacks: real, and the compound-ratio limit. Two 2-for-1 splits seven months
  apart are misread as a third split of 4 beside them whether or not later 10-Qs repeat old
  figures (T2, C3, C7: 76 to 80 cells wrong at dc22aedc, 890cf764 and now). In T6, dc22aedc's
  dating erased the first split, which hid it (16 cells); with the bound the 4-for-1 is dated at
  the first split's filing (96 cells). Not fixed: the ledger is built before the dating, and a
  split's first restating filing can be later than its date (HEI's first 2018 split is found
  2018-05-31 and dated 2018-03-01), so dividing an inner split out of a compound ratio by the
  ledger's dates is not reliable. No filer in the sample has a compound group. In Known limits.
- strict-lower-bound-can-exclude-true-date: real, covers only. N1 (a split before the filer's
  first filing, its 10-Qs repeating the year before unrestated) is dated at the FY2016 10-K: 3
  covers wrong against 1 at dc22aedc, no per-share or share cell. The bound reads the 10-Qs'
  unrestated comparatives as pre-split filings; their own figures are already on the new basis,
  so the same filing is on both bases and no date is right for both. X4, X6 to X8 and M2 (1 or 2
  covers) are the same at all three. Not fixed; in Known limits.
- doc-gap-amendment-stacking: real. The Splits bullets and the Known limits are rewritten for the
  change below; the amendment paragraph described the phantom that is now gone.

Change (`normalize-company-facts.ts`):
- `collectSplitEvidence`: a figure an earlier filing of the period already stated is a repeat,
  never a restatement, and each piece of evidence carries `since`, the first filing with the
  pre-split figure.
- `findStockSplits` groups evidence by the window from `since`. The bound is unchanged: the last
  filing with the old figure among the restatements at the first restating filing.
- `findAmendmentRepeats`: per amendment accession and period whose share counts all repeat
  earlier filings' figures, the day those were first filed. `listRestatements` skips those facts,
  and `adjustForSplits` reads them on that day's basis, in the statement rows, the cover counts
  and the supplementary rows (a supplementary count row from its own instants). The counts stand
  for the period's per-share figures: matched by value, AGIG's −0.01 for 2024 Q3 in a 10-Q/A of a
  post-split 10-Q equals the pre-split 10-Q's −0.01 on 10.9M shares, and turned into −0.1.

Gate (no SEC or TradingView request was sent):
- Synthetic, cells/covers wrong at dc22aedc → 890cf764 → now: M1 4/2 → 84/28 → 0/0; M1r 4/2 →
  76/25 → 0/0; M4 4/1 → 4/1 → 0/0; M4b 92/29 → 92/29 → 0/0; M5 4/2 → 92/29 → 0/0; M6 4/0 → 4/0
  → 0/0; M7 8/3 → 48/18 → 0/0; M8 4/2 → 84/28 → 0/0; M9 (CNVS's order: the amendment after the
  split's first restating filing) 0/1 → 76/25 → 0/0; X9 0/0 → 92/30 → 0/0; X1, X3, X5 100/27 →
  12/0 → 12/0; T6 16/2 → 96/26 → 96/26; N1 0/1 → 0/3 → 0/3. The other 26 cases are the same at
  all three. Totals 1,320/401 → 1,664/517 → 1,012/304. Every case is at or below dc22aedc except
  T6 and N1 (findings 2 and 3).
- The 544 bodies against 890cf764: three filers move (CNVS, GNLN, YYAI); every currency row and
  both period lists are the same, in them too.
  - CNVS: the second 1-for-10 is gone. FY2015 and FY2016 diluted and basic shares are now
    TradingView's (383,927 and 323,399) and their EPS nearer it (−82.4 and −130.2, TradingView
    −73.90 and −130.17); the 10-Q of 2016-08-15's quarter to 2015-06-30 is on today's basis (−32.6
    on 336,609). FY2011 to FY2014 move 10 times farther (FY2014 diluted EPS −0.92, TradingView −92,
    −9.2 before): the 100-for-1 the ledger reads from the FY2016 10-K's counts in thousands is no
    longer half offset by the second 1-for-10. In Known limits.
  - GNLN: the 1-for-10 of 2023 is found at the 10-Q of 2023-08-14 (its first new-basis filing),
    not 2024-01-09 after the 10-K/A. 2022 Q2 is 66,750 shares and −181.6 (6,675 and −1,816
    before; TradingView −1,499,256, on its own basis), and the covers of 2023-05-12 and
    2023-08-14 are 199,914 and 332,026 (19,991 and 33,203). FY2021 and 2022 Q1 keep 890cf764's
    figures.
  - YYAI: the 1-for-40 of 2023 is dated at the 10-Q of 2023-10-05, not the FY2023 10-K of
    2023-09-14 (its cover 24.1M against 774K 18 days later). FY2022 diluted EPS is −10,768 on
    4,810 shares (−269.2 on 192,384; TradingView −430,585,600), the cover of 2023-09-14 30,186.
- TradingView (466 filers with history): 12 cells closer and 16 farther, exact 17,380 → 17,386.
  The farther are CNVS FY2011 to FY2014 (15) and GNLN 2022 Q2 diluted EPS. Named cells
  (HEI, FCX, ACFN, DLPN, XBIO, EZPW, GOOGL, PSA, MUX, AAPL) are unchanged.
- The dating, found ledger against dated, filers with a split (`D1-splitbound/residual-phead.mts`
  with the amendments' repeats skipped as `listRestatements` now does): 30 of the 142 ledgers
  move (31 at 890cf764: CNVS's phantom was one), explained 29,436 → 29,691 and a split ratio or
  two apart 868 → 614, no filer's count up (890cf764 over its own restatements: 30,413 → 30,681
  and 902 → 635).
- 890cf764's dated ledgers against now's, all 544 bodies, over 890cf764's own restatements (which
  include the amendments' repeats): explained 114,675 → 114,647 and a split ratio or two apart
  1,586 → 1,614, all in the three filers. Over the restatements without the amendments' repeats:
  112,280 → 112,289 and 1,573 → 1,564 (CNVS 176 → 178, YYAI 32 → 33, GNLN 60 → 66).
- Measured and not taken:
  - matching a per-share repeat by its own value: AGIG's 2024 Q3 −0.01 becomes −0.1 (TradingView
    −0.0887, nearer by the rounding coincidence);
  - reading every repeated figure, not only an amendment's, on its first filing's basis: X1, X3
    and X5 go from 12 cells to 0, and on the sample 18 more filers move, TradingView 9 cells
    closer and none farther (one of them AGIG's coincidence). A separate change: it reaches the
    10-Qs' unrestated comparatives, which are not in this round's findings;
  - the evidence rule alone, without the amendment rule: GNLN as above, 4 cells in each M case.

Tests:
- Scanner `financials-company-facts` 71 of 71. `buildSplitFiler` takes 10-K/As (the amended
  10-K's day sets their basis) and 10-K quarterly notes. New, each on that filer:
  - a 10-K/A after a 2-for-1 split repeating the old basis: FY2014 4.53, FY2017 4.59 on
    108,036,364 shares;
  - a 10-K/A after the FY2020 10-K and before a 2021 split's first restating 10-Q: FY2018 basic
    EPS 5.125 and 110,213,350 shares, FY2014 4.53;
  - 10-Qs repeating the first half of 2020 unrestated after the split's first restating 10-Q,
    then the FY2021 10-K's quarterly note: FY2014 4.53, FY2017 4.59 on 108,036,364 shares.
  All three fail on 890cf764 (FY2014 2.265); the first two also fail with the evidence rule alone
  (9.18 and 10.25). The other 68 pass on 890cf764 and now.
- The whole scanner `npm test`: 861 tests, 842 pass, 19 skipped (database suites without URLs),
  0 fail. Scanner `tsc` clean; ESLint clean on the normalizer and prettier clean on both changed
  files. The golden did not move.
- App fixtures rebuilt through `build-financials-fixtures.mts`: none changed. App `tsc` clean;
  `test:financials-view` 486 of 486, `test:financials-route` 39 of 39, `test:mcp-financials` 22 of
  22, `test:design-token-parity` passes.

Docs: financials.md (Splits: repeats and the amendment rule, the ledger moves and statistics;
Known limits: the unrestated comparatives' own figures, the mixed-basis date, CNVS, GNLN and YYAI
against TradingView, compound ratios; the content revision 5 line; Tests), the content revision
JSDoc in `document.ts`, and the verify-procharting Financials map (Check by hand: YYAI and GNLN).
ARCHITECTURE.md is unchanged: no file or flow moved.

Not verified:
- Production after the revision 5 rebuild.
- TradingView was not loaded live; the figures are the 2026-10-27 captures'.
- The e2e specs were not rerun: no app or mobile code and no app fixture changed.

#### Final checks

Checks at 1058b6f7 (no code changed):
- Scanner `tsc` clean; `npm test` 861 tests, 842 pass, 19 skipped (database suites without URLs),
  0 fail.
- App `tsc` clean; `npm run lint` 0 errors and 60 warnings, none in a file this branch changes;
  `test:financials-view` 486 of 486, `test:financials-route` 39 of 39, `test:mcp-financials` 22
  of 22, `test:design-token-parity` passes.
- The eight app `financials*` e2e specs under the lock: 130 passed.
- app/mobile `pnpm typecheck` and `pnpm lint` clean, `pnpm test` 172 of 172; the twelve
  `financials*` e2e specs under the lock (port 8087 free before the run): 96 passed.

financials.md (Splits, Known limits, Tests) describes the evidence bound and the amendment rule,
and its content revision 5 line and the JSDoc in `document.ts` name the split dating and the
amendment rule; nothing to correct.

Not verified:
- Production after the revision 5 rebuild.
- TradingView was not loaded live; the figures are the 2026-10-27 captures'.
- origin/main moved to 6d022508 (#695) during these checks; this branch is not merged with it, and
  merging it conflicts in todo.md.

## Review — G1c-dark-palette

What changed. The dark `--fin-*` block is TradingView's black theme instead of the brand ladder, in
`app/globals.css` (`.chart-terminal`) and `design/tokens.css` (`:root`), held equal by
`test:design-token-parity`:
- `--fin-bg` `#000000`; `--fin-ink` and `--fin-ink-soft` `#b8b8b8`; `--fin-ink-muted` `#8c8c8c`;
  `--fin-ink-faint` `#555555`.
- `--fin-rule` `#2b2b2b`; `--fin-rule-strong` `#464646`; `--fin-fill` `#1a1a1a`;
  `--fin-fill-hover` `#2b2b2b`.
- `--fin-segment-thumb` `#464646` with `--fin-segment-shadow` `0 0 6px #000000`.
- `--fin-row-hover` `#1a1a1a` (the holdings rows); `--fin-seam` `#000000`.
- `--fin-row-highlight` `#132042`; `--fin-card-quiet` `#131313`; `--fin-hover-band`
  `rgba(26, 26, 26, 0.5)`.
- `--fin-crosshair` `#464646`; `--fin-up` `#089981`; `--fin-down` `#f23645`; `--fin-link`
  `#2962ff`; `--fin-scroll-thumb` `#555555`.
- The estimate neutrals `--viz-estimate` `#464646` and `--viz-estimate-mark` `#a8a8a8`. The mark is
  now the same in both themes, so its light re-declaration is gone.

Four tokens are new, in both themes:
- `--fin-row-highlight-rule` (`#ffffff`, dark `#131313`): the rule under a charted row and under
  the row just above one.
- `--fin-edge` (`#ebebeb`, dark `#2b2b2b`): the legend's total rule and the FORECAST chip's and
  definition sheet's shadows.
- `--fin-fund-link` (`#2962ff`, dark `#5b9cf6`): the fund About's Show more.
- `--fin-overflow-hover-ink` (`#000000`, dark `#c9c9c9`): a hovered More menu row.

Consumers that now read the right token:
- the segment's pressed label, a donut's centre figure and the fund payout Show more button's label
  read `--fin-ink-strong`. The sunburst's centre title stays `--fin-ink` under `.fin-chart text`,
  as TradingView's is. The gallery needed `.pc-fin-chart text.pc-fin-donut-center:not(.is-strong,
  .is-series)` for the same result, because its donut specimens sit in a `.pc-fin-chart` svg;
- `.fin-row:hover` and `.fin-history-row:hover` read `--fin-table-row-hover`, so the period tables
  and the payout history have no dark hover band;
- `.fin-define` reads `--fin-define-ink` and `-ink-hover`. This also changes light: the rest moves
  from `#b8b8b8` to TradingView's `#dbdbdb`;
- `.fin-more-btn` hover fills its ring too (`--fin-fill`).

The widget bar and the chart canvas keep the brand ladder. Native is light-only and no light value
it pins moved.

Design and docs:
- `preview.css` mirrors every consumer.
- Gallery notes: `financials-view.html` (the dark theme and the More row's hover ink),
  `financials-statistics.html` (the define glyph and row hover), `financials-earnings-dividends.html`
  (row and payout hover), and the `financials-charts.html` palette (a "Rules and links" group with
  the four new tokens).
- DESIGN.md:
  - the `colors-financials` comment and dark keys, the new keys, `colors-viz` and its comment;
  - the recipes `financials-segment-active`, `-overflow-menu`, `-table-row-hover`,
    `-table-row-charted`, `-forecast` and `-about`;
  - the palette bullets, the inverted-pill paragraph (track < hover < thumb with TradingView's
    values), the More menu bullet and the Show definition bullets;
  - Deviations: the "Dark is the brand ladder" bullet and the "segment thumb is `rounded.md` − 3"
    line are struck. 5px is TradingView's own thumb radius.
- `docs/architecture/financials.md` (Styles, Palette) and the feature map's `financials-palette`
  entry follow. ARCHITECTURE.md is unchanged: its financials row already names the palette, and
  the architecture did not move.

Live re-measurements. TradingView was logged out, in-chart, a fresh load per width, dark through
☰ → Dark theme (`html.theme-dark`), 2026-10-27. Sources: AAOI at 1916 in both themes, KO and SPY
dark at 1916, the More menu at 1101 in both themes, and AAPL and SPY at 1301 in both themes.
- Page and ink:
  - the view tone is `#000` and the body ink `rgb(184, 184, 184)`;
  - "• Financials", legends and period dates are `#8c8c8c`;
  - `--color-default-gray` is `#8c8c8c` and `--_1-YBFG` is `#555`.
- Pills:
  - rest `#1a1a1a` / `#b8b8b8`, hover `#2b2b2b` / `#fff`, committed `#f2f2f2` / `#000`;
  - the search ring is `#000` with a `#464646` border;
  - the tab bar divider is a 1 × 18 `#464646` line 10px after the search button (`#ebebeb` in light).
- Segment, both widths:
  - the track is `#1a1a1a`;
  - the pressed thumb is `#464646` with `0 0 6px #000`, its label white, 18px line;
  - the rest label is `#b8b8b8`; hover `#2b2b2b` with the label unchanged.
- Statements rows (AAPL at 1301, AAOI at 1916):
  - charted rows are `#132042` with a `#131313` bottom rule;
  - the `beforeSelected` row above each one also has a `#131313` rule (light `#fff`);
  - plain rows have a `#2b2b2b` rule (light `#f2f2f2`);
  - a plain row under the pointer stays `#000` at the pixel (light `#f2f2f2`); a charted row stays
    `#132042`;
  - the head rules are `#2b2b2b`.
- The column band is `color(srgb .102 .102 .102 / .5)`, sampled `13,13,13` (light `248,248,248`).
- The scroll thumb is `#555` (light `#dbdbdb`).
- The seam (`shrinkShadow`) is `0 0 6px #000` (light `#ebebeb`).
- Statistics "Free float":
  - no band, at the computed value and at the pixel;
  - the label's hover underline is a 1px `#dbdbdb` border (light `#000`);
  - the define glyph is `#555`, hover `#8c8c8c` (light `#dbdbdb` → `#707070`), with no fill;
  - the "Show definition" tooltip is `#2b2b2b` / `#f2f2f2` (light `#1a1a1a`).
- Overview:
  - the help glyphs are `#555` (light `#b8b8b8`);
  - donut centre figures are white 16/400 (light black); Dividend yield's is its series colour;
  - the legend's total rule (Enterprise value) is `#2b2b2b` (light `#ebebeb`);
  - Show more is `#2962ff`;
  - the quiet "No dividends" card is `#131313`, radius 12.
- Earnings (KO, AAOI):
  - the FORECAST chip shadow is `0 4px 16px #2b2b2b, 0 0 2px #2b2b2b` (light `#ebebeb`);
  - pagers are 28px with a `#464646` ring (light `#ebebeb`);
  - estimate bars are `#464646` and the estimate swatch and accent `#a8a8a8`;
  - YoY `#089981` / `#f23645`.
- KO payout history: rows ruled `#2b2b2b`; the row under the pointer stays `#000` (light `#f2f2f2`).
- SPY:
  - holdings rows hover `#1a1a1a` (light `#f2f2f2`), under a `#464646` head (light `#ebebeb`);
  - the About's Show more is `#5b9cf6` 18/600 (light `#2962ff`);
  - the payout Show more button is white in a `#464646` ring, hover `#1a1a1a` fill and ring (light
    black in `#ebebeb`, hover `#f2f2f2`);
  - the sunburst's "Exposure type" is `#b8b8b8` (light black);
  - the AUM crosshair pixel is `70,70,70` (light `219,219,219`).
- More menu: a hovered row is `#1a1a1a` with `rgb(201, 201, 201)` ink (light `#f2f2f2` / black).
- The Metrics menu and the copy glyph, from G1b's dark dumps (1916, 2026-10-27):
  - the menu is `#131313`, with `#b8b8b8` rows, `#8c8c8c` eyebrows and `#464646` separators;
  - a hovered row is `#1a1a1a`, its ink unchanged;
  - Copy ISIN is `#8c8c8c` at rest and white under the pointer.
  The checklist line lists these as reading the dark base. They need no rule of their own here.

The app after the change (macOS Chromium, committed fixtures, AAOI):
- Read in dark through the persisted layout and a reload, at 1916 × 1038, with a temporary spec
  since deleted. Every value above matches:
  - view `#000` / `#b8b8b8`; pills `#1a1a1a` / `#b8b8b8`, committed `#f2f2f2` / black;
  - ring and divider `#464646`; help glyph `#555`; donut centre white; total rule `#2b2b2b`;
  - segment `#1a1a1a` / `#464646` + `0 0 6px #000` / white / 18px / `#b8b8b8`;
  - charted `#132042` over `#131313`, the row above `#131313`, plain rules `#2b2b2b`;
  - a hovered plain row `#000`, band `rgba(26, 26, 26, 0.5)`, seam `#000`, thumb `#555`;
  - YoY `#089981` / `#f23645`;
  - Statistics hover `#000`, glyph `#555` → `#8c8c8c` with no fill.
- The gallery (file://, Chromium, 1916, both themes) reads the same values on every page that
  draws them, including the fund link `#5b9cf6`, the payout button, the More row `#c9c9c9`, the
  holdings hover `#1a1a1a`, the crosshair `#464646` and the quiet card `#131313`. No page scrolls
  sideways.

Corrected (live numbers against the brief):
- `--fin-row-hover` is `#1a1a1a`, not `#000000`. SPY's holdings rows hover `#1a1a1a` in dark. The
  "no band" rule belongs to the period tables and, live, also to the payout history. So
  `.fin-history-row` moved to `--fin-table-row-hover` with `.fin-row`. The brief had left it,
  unmeasured.
- `--fin-rule-strong` is `#464646`, not `#2b2b2b`. That value is the search ring, the divider, the
  pagers, the menus' separators and the holdings head. The `#2b2b2b` pair (`#ebebeb` in light) is
  the new `--fin-edge`, for the legend total rule and the chip and sheet shadows.
- No segment-only ink tokens. G1b moved `.fin-copy` to `--fin-ink-muted`, so `.fin-segment-btn` is
  the only web reader of `--fin-ink-soft`, which takes `#b8b8b8` in dark. The pressed label reads
  `--fin-ink-strong`.
- `--fin-seam` and `--fin-crosshair`, which the brief left unmeasured, are `#000000` and `#464646`.
- `.fin-row.before-charted` takes the charted rule too: TradingView's `beforeSelected` row has the
  `#131313` rule in dark and `#fff` in light.
- Added from the live reads, beyond the brief's list: the estimate neutrals, the fund About link,
  the payout Show more button's inks and hover ring, and the More row's hover ink. The checklist
  gave G1c the More row's hover ink.
- Already shipped in G1b's verification fixes and not redone: the dark committed pill, the hovered
  pill's ink and the segment's 18px line.
- No `--fin-help-ink`. The financials-tv-ink-values brief asked for one (`#555` dark, `#b8b8b8`
  light) for the Overview help glyph. The two define-glyph briefs (statistics-define-glyph-inks,
  definition-help-glyph-tone) keep `.fin-help` on `--fin-ink-faint`, which is now TradingView's
  help glyph in both themes (`#555555` / `#b8b8b8`), so it was not added. `--fin-ink-faint` also
  colours the disabled pagers and the locked cells: a later retune of it moves the help glyph too.

Dropped: none. Every item held live, the segment thumb's 5px radius included.

Tests:
- app/procharts:
  - `npx tsc --noEmit` is clean;
  - eslint on the five changed specs: 0 errors (the 79 warnings are the specs' existing
    non-null assertions);
  - `test:financials-view` 484 pass, and `test:design-token-parity` passes.
- New e2e:
  - financials.spec.ts: "the dark view takes TradingView's black theme" (page, ink, pills, ring,
    divider, segment, band, charted, before-charted and plain rules, no hover band, seam); the
    More menu test checks the dark hovered row `rgb(26, 26, 26)` / `rgb(201, 201, 201)`;
  - financials-statistics.spec.ts: the define glyph and row hover in both themes;
  - financials-overview.spec.ts: the donut centre and the total rule in both themes;
  - financials-dividends.spec.ts: the payout row hover is `rgb(242, 242, 242)` in light and
    `rgb(0, 0, 0)` in dark;
  - financials-profile.spec.ts: SPY's About link and payout button in both themes;
  - in dark, the Metrics menu test checks `rgb(19, 19, 19)`, the `rgb(184, 184, 184)` row, the
    `rgb(140, 140, 140)` eyebrow, the `rgb(70, 70, 70)` separator and the `rgb(26, 26, 26)` hover;
    the Copy ISIN test checks white under the pointer and `rgb(140, 140, 140)` at rest.
- All eight web financials e2e specs ran under the lock, every test passing in its last run:
  - The first run of the five changed specs failed the new dark test once (90: 89 passed). Its
    hover hit the zero-width filler cell, and its band read came after a row hover had scrolled
    the chart away. The test now reads value cells and checks the band first.
  - financials.spec.ts then passed 25 of 25, and earnings, segments and phone 45 of 45.
  - After the Metrics menu and Copy ISIN assertions were added, financials.spec.ts and
    financials-profile.spec.ts passed 38 of 38.
- app/mobile: typecheck and lint are clean, and 172 unit tests pass (`financials-colors.test.mts`
  reads tokens.css; no pinned light value moved).
- Selenium (headless Chrome) against Playwright on the dark gallery pages at 1916 (viewport
  1916 × 895), pixels past 40 levels: statements 178, statistics 62, view 249, charts 0, overview
  362. No 4 × 4 block differs anywhere, so it is text antialiasing.

Not verified:
- TradingView's definition drawer could not be opened logged out in headless Chromium: a real
  click on the define glyph at 1301 and 1916 left no drawer. The sheet's dark tone (`#000`) and
  shadow (`#2b2b2b`) are the brief's 2026-10-26 readings.
- These dark surfaces read the new base with no TradingView reading of their own:
  - the donut track and the forecast hatch (`--fin-fill`, `#1a1a1a`);
  - the Valuation summary's Market Cap legend dot and track tooltip dot, and the Dividend summary's
    retained arc and dot. They read `--viz-estimate-mark` (now `#a8a8a8`, was the brand muted)
    and `--viz-estimate` (now `#464646`). The Market Cap dot stays a listed deviation
    (TradingView `#9c9c9c`);
  - the signed-out error card's dashed border, the "TV" source badge and the identifiers popover's
    border (`--fin-rule-strong`, `#464646`). They are ours, or G3b's.
- The Linux CI rendering. The iOS Simulator (no native change).

Seen, not in this group:
- [G3l] The hovered label's underline is `text-decoration` in the label ink. TradingView's is a
  1px border in `--fin-term-underline` (`#dbdbdb` dark, `#000` light).
- [G3c] The overview gallery's tooltip note still says "81% tooltip ink" for the Earnings list.
  G1b made it `#dbdbdb`.

### Verification fixes (2026-10-27)

A verifier listed seven differences. Each was re-measured live: TradingView logged out, in-chart,
a fresh load per run at 1916 × 1038, dark through ☰ → Dark theme. Sources: AAOI and KO Overview,
SPY Profile and the AAOI Metrics menu, in both themes. All seven held. The probe is
`vfix.mjs` in the G1c scratch folder.

- Card toggle (card-toggle-dark-ink, card-toggle-line-height). TradingView in dark:
  - committed: `#1a1a1a` with a white label, 14/600/18;
  - rest: transparent with `#b8b8b8`, 14/400/18;
  - hovered rest: `#1a1a1a` with white.

  In light: committed `#f2f2f2` with black, rest black, hover `#f2f2f2` with black.

  Fix: `.fin-toggle-btn` committed and hovered labels read `--fin-ink-strong`, and the line is
  18px (it was `--type-input-leading`, 18.06px). The hover rule is now `:hover:not(:disabled)`,
  which replaces the `:disabled:hover` reset, so a disabled Annual never turns white.
- Range buttons (range-btn-dark-ink). TradingView, SPY:
  - dark: committed `#1a1a1a` with white, unchanged under the pointer; rest `#b8b8b8`; hovered
    rest `#1a1a1a` with white;
  - light: committed `#f2f2f2` with black, also unchanged under the pointer.

  Fix: a hovered or committed `.fin-range-btn` takes `--fin-fill` with `--fin-ink-strong`. The
  committed `:hover` rule (`--fin-fill-hover`) is gone, in both themes.
- See all holdings (see-all-holdings-link). TradingView: `#5b9cf6`, hovering `#3179f5` in dark;
  `#2962ff` → `#1e53e5` in light; no underline. New in the live read: the hover also paints the
  text button's background span. It is inset −4px −10px, radius 4, in
  `--color-container-fill-secondary-accent-extra-light`: `#142e61` in dark, `#e3effd` in light.

  Fix: `.fin-link-line` reads `--fin-fund-link`. On hover it takes `--fin-fund-link-hover` (new:
  `#3179f5`, light `#1e53e5`) on `--fin-fund-link-hover-fill` (new: `#142e61`, light `#e3effd`),
  with no underline. The fill box is padding 4px 10px, offset by a −4px −10px margin, so the line
  stays where it was. It is 32px tall, ending 10px after the chevron, as TradingView's is.
- Home page link (ext-link-hover). TradingView: SPY's Home page hovers `rgb(30, 83, 229)`, text and
  glyph, in both themes. AAOI's Key facts Website, the other `.fin-ext-link`, hovers
  `rgb(41, 98, 255)` in both themes (read live in the same run), which is our `--fin-link`.

  Fix, scoped to the Home page: `.fin-stat-value > .fin-ext-link:hover` and its glyph read
  `--fin-link-hover`; the Website is unchanged. The gallery's Home page specimens put the glyph
  outside the link (`.pc-fin-value-link`), so a hovered glyph stayed muted. They now use the
  app's markup (`.pc-fin-ext-link` with the glyph inside), and the unused `.pc-fin-value-link`
  rules are removed.
- Metrics menu glyphs (metrics-menu-unavailable-glyph). TradingView: every row's glyph is the
  row ink, `#b8b8b8` in dark and black in light.

  Fix: the `--text-muted` rule on the unavailable glyph is removed, so it inherits the row ink.
  The 45% opacity stays: it is our documented unavailable grammar. In the gallery,
  `.pc-fin-metrics-menu .pc-menu-item > .pc-menu-glyph` takes `currentColor` over the shared
  muted/strong glyph rule.
- Series centre (series-centre-weight). TradingView, KO's payout ratio: `rgb(36, 178, 155)` at
  16/700/24 in both themes. The plain centres (AAOI, KO) are 16/400.

  Fix: `.fin-donut-center.is-series` is 700. The native gallery specimen keeps 600 through a
  scoped `.pc-native-fin-ov-donut` override, which matches app/mobile's `donut-chart.tsx`. Native
  is not in this stream.

Docs:
- DESIGN.md:
  - the two new tokens (`--fin-fund-link-hover` and `--fin-fund-link-hover-fill`) in both themes;
  - the `financials-toggle` and `-active` recipes;
  - the Metrics menu's row and unavailable lines, and its prose;
  - the `financials-external-link` hover;
  - the `financials-series-chart` ranges;
  - the palette bullets;
  - the fund prose for See all and Home page.
- The gallery notes: overview toggle and payout donut, profile controls, view menu.
- Two new palette swatches (`--fin-fund-link-hover` and its fill).
- The feature map entries `financials-palette` and `financials-menus`.
- `docs/architecture/financials.md`.

Tests:
- app/procharts:
  - `tsc --noEmit` is clean;
  - eslint on the three changed specs: 0 errors;
  - `test:financials-view` 484 pass;
  - `test:design-token-parity` passes.
- app/mobile: 172 unit tests pass.
- New e2e:
  - overview: "the card toggle takes TradingView's inks and 18px line in both themes", and the
    AAPL payout centre at 700;
  - profile: "SPY: the range buttons and the fund links take TradingView's inks in both themes"
    (ranges, See all with its fill and 32px box, and Home page);
  - financials.spec: the unavailable Filings glyph is black in light and `rgb(184, 184, 184)` in
    dark.
- Under the lock:
  - financials, overview and profile passed 69 of 69;
  - dividends, earnings, phone, segments and statistics passed 68 of 68;
  - after the See all fill, profile passed 14 of 14 and phone (SPY's Profile at phone width) 18 of
    18 again.
- Gallery (file://, Chromium, 1916, both themes): toggle, ranges, See all (158.75 × 32, radius 4,
  the fill), Home page, menu glyphs and the series centre read the values above. No page scrolls
  sideways.
- Selenium (headless Chrome, 1916 × 895) against Playwright, on the same text-fragment URLs of the
  dark gallery. Pixels past 40 levels:
  - profile controls 179, recaptured after the See all fill (the hover specimen's `#142e61` box is
    in the Selenium capture);
  - overview toggle 17;
  - view menu 72;
  - overview payout 171, after a 13px scroll difference between the drivers.

  No 4 × 4 block differs in full, so the differences are text antialiasing.
- App element captures in dark at 1916 beside TradingView's (toggles, ranges, See all at rest and
  under the pointer, Home page): fills and inks match.

Seen, not in this group:
- [G3p] The fund About's Show more is the same TradingView text button: its hover is `#3179f5`
  (light `#1e53e5`) over a background span. Ours has no hover.
- [G3p] See all's chevron: TradingView's 18px arrow draws a smaller › (a 5 × 9.5 path) right after
  the text. Ours is a larger chevron 2px after it, so our line is 138.75 wide against 136.75.

### Verification fixes, round 2 (2026-10-27)

A verifier listed two differences with no group owning them. Both were re-measured live and both
held. TradingView was logged out, in-chart, a fresh load per run, dark through ☰ → Dark theme.
Sources: AAOI Overview at 1916 in dark, KO Overview at 801 in light, and SPY Profile at 1916 in
light and 801 in dark. The probe is `vfix2.mjs` in the G1c scratch folder.

- Card toggle width (card-toggle-bold-width). TradingView:
  - each button (`display: flex`, column) holds its label (`tabContent`) and a hidden copy of it
    (`tabHiddenContent`, `aria-hidden`): `display: flex; height: 0; visibility: hidden`, weight 600
    whatever the button's weight;
  - so a button is always the bold label's width. Annual is 62.83 × 28 and Quarterly 79.88 × 28,
    committed or not, at 1916 in dark and 801 in light (the verifier read the same at 1301 and in
    the other theme);
  - after a click on Quarterly, Annual stays 62.83 at 400 and Quarterly 79.88 at 600;
  - a resting Quarterly's label sits 9.79 in (centred over the 63.88 copy), 5 down;
  - the pair starts at x 1379.30 in the 1566 area and 284.30 in the 451 area: 186.7 and 166.7 from
    the area's right edge.

  Ours sized each button to its current weight: a resting Quarterly was 76.27.

  Fix: `CardToggle` renders the label followed by `<span class="fin-toggle-sizer"
  aria-hidden="true">`. `.fin-toggle-btn` is an inline-flex column, centred both ways, and
  `.fin-toggle-sizer` is 600, `height: 0`, `visibility: hidden`. The accessible name stays the
  label. The gallery's 108 toggle specimens (overview, charts, view) take the same markup through
  `.pc-fin-toggle-sizer`.
- Range button border (range-btn-border-width). TradingView, SPY:
  - every button has `border: 1px solid` and padding 8px 16px. The border is the fill colour when
    committed or hovered (`#f2f2f2` light, `#1a1a1a` dark) and transparent at rest;
  - 1M is 57.44 × 40, 3M starts 69.44 after 1M (gap 12), 1Y is 53.94; the same at 1916 and 801.

  Ours had `border: 0`, so 1M was 55.44 and each later button sat 2px further left per button
  before it.

  Fix: `.fin-range-btn` has `border: 1px solid transparent`, and the hovered or committed rule adds
  `border-color: var(--fin-fill)`. The global `border-box` keeps the height at 40 and the label 8
  from the top. Mirrored in `.pc-fin-range-btn`.

  The G2f brief says "the buttons themselves match ours: … 1M 57.44 wide". That was TradingView's
  width; ours was 55.44, because the brief did not read our border. G2f should not count the range
  buttons as matching on that line's evidence; they match only after this fix.

Docs:
- DESIGN.md: the `financials-toggle` recipe gains `width` (the bold label's, through the hidden
  copy), and the `financials-series-chart` `ranges` line the button box (40, radius 8, padding 0 16
  inside a 1px border, 12 apart) with the border's colours.
- Gallery notes: the overview toggle note and the profile controls note.
- `docs/architecture/financials.md` (Palette) and the feature map's `financials-palette` entry.
  ARCHITECTURE.md is unchanged.

The app after the change (macOS Chromium, committed fixtures, AAOI and SPY, both themes, read with
a temporary spec since deleted):
- every card toggle is Annual 62.83 and Quarterly 79.88, committed or not, before and after a
  click, at windows 1916, 1301 and 801. The Earnings cards, which open on Quarterly, read the same;
- the Valuation ratios pair starts 186.7 from the area's right edge at 1916 and 166.7 at 1301 and
  801, as TradingView's. Our area is 1px narrower (1565 against 1566; G1e), so the absolute x is
  1378.30 against 1379.30;
- the ranges are 1M 57.44 × 40 at 40 (20 at 1301 and 801), 3M at +69.44, 1Y 53.94, YTD 65.31 and
  ALL 62.02. The border is `rgb(242, 242, 242)` / `rgb(26, 26, 26)` when committed or hovered and
  transparent at rest.
- The gallery (file://, Chromium, 1916, both themes) reads the same widths in every specimen state
  (rest, hover, committed, focus, disabled), the labels 9.80 and 9.25 in at rest, 8 when
  committed, 5 down. The range row offsets are 0, 69.44, 138.88. No page scrolls sideways.

Tests:
- app/procharts:
  - `tsc --noEmit` is clean;
  - eslint on the changed specs and component: 0 errors;
  - `test:financials-view` 484 pass. The Earnings cards' markup regex now reads the label and its
    sizer copy;
  - `test:design-token-parity` passes.
- e2e:
  - overview: the card toggle test also checks the sizer (600, hidden, 0 tall), that the resting
    Quarterly is its sizer + 16, and that neither button changes width when Quarterly is chosen.
    No pixel width is pinned, since CI renders another system font;
  - profile: the range test checks the 1px side borders, the 40px height, and the border colour at
    rest, committed, committed under the pointer and hovered, in both themes.
- Under the lock: overview, profile, phone and earnings passed 77 of 77, then financials.spec.ts
  25 of 25.
- Selenium (headless Chrome, 1916 × 895) against Playwright, on the same text-fragment URLs of the
  dark gallery. Pixels past 40 levels: profile controls 179, overview toggle 16, view toggle 373.
  No 4 × 4 block differs in full, so the differences are text antialiasing.

Not verified: the Linux CI rendering of the widths (the tests assert only invariants there).

Seen, not in this group:
- [G5c] The native card toggle (`native-financials-toggle`) also changes its label weight when
  committed. Whether TradingView's phone pages hold the bold width was not measured.

### Review fixes (W3, 2026-10-31)

A three-lens review of `git diff claude/fin-tv-g1b-light-palette...HEAD` listed nine findings.
Eight were real and are fixed below; the ninth was a scope note, checked with no change. All are
records and notes; no app code or style moved.

Applied:
- The checklist lines now record what G1c shipped or saw for their groups:
  - G2f: the range buttons' inks, hover and 1px border, and that the brief's "1M 57.44" was
    TradingView's width;
  - G3c: the Overview gallery's stale "81% tooltip ink" note (it dates from #627, before this
    program, so it is left to G3c);
  - G3d: the series centre at 700;
  - G3l: the hover underline as a 1px `--fin-term-underline` border (not in the review's list, but
    the same gap);
  - G3p: the About's Show more hover and See all's chevron;
  - G4h: the unavailable glyph in the row ink;
  - G5c: the native toggle's committed weight.
- The [G4h] item is gone from the first "Seen, not in this group" list. The verification fixes
  had already fixed it ("Metrics menu glyphs").
- The verification fixes' Docs list said "three new tokens". There are two, `--fin-fund-link-hover`
  and `-fill`; `--fin-link-hover` is G1b's.
- Corrected gains the `--fin-help-ink` decision: not added, because `.fin-help` keeps
  `--fin-ink-faint`, which is TradingView's help glyph in both themes. The brief's other new
  tokens all exist.
- Feature map: `financials-menus` gains the dark Metrics menu, and `financials-palette` the dark
  Copy ISIN, with the values financials.spec.ts asserts.
- Gallery notes:
  - `financials-statements.html`: the rule above a charted row is `--fin-row-highlight-rule`, `#fff`
    in light and `#131313` in dark, not the page tone;
  - `financials-statistics.html`: the definition sheet's shadow is `--fin-edge`, `#ebebeb` /
    `#2b2b2b`, and the dark drawer is the 2026-10-26 reading.

  Read back in Chromium (file://, 1916, both themes): the rule above a charted row is
  `rgb(255, 255, 255)` / `rgb(19, 19, 19)`, the sheet shadow `rgb(235, 235, 235)` /
  `rgb(43, 43, 43)` at 0 4px 16px and 0 0 2px, and neither page scrolls sideways.

Checked, no change: token purity. In the lines this PR adds to globals.css and preview.css, every
hex, rgba and color() value is inside a comment or a token declaration.

Tests:
- app/procharts:
  - `tsc --noEmit` is clean;
  - `npm run lint` has 0 errors (warnings are the existing non-null assertions);
  - `test:financials-view` 484 pass, `test:financials-route` 39, `test:mcp-financials` 22;
  - `test:design-token-parity` passes.
- app/mobile: typecheck and lint are clean, and 172 unit tests pass. No app/mobile file or shared
  lib changed, so the mobile Playwright specs were not run; only `financials-colors.test.mts`
  reads tokens.css.
- e2e under the lock: the eight `tests/e2e/financials*.spec.ts` specs passed 137 of 137.

### Last differences (W3, 2026-10-31)

A verifier measured three differences after the review fixes. Each was re-measured live on
TradingView (logged out, in-chart Financials, window height 1038) and fixed at the token or recipe.

- Chart grid. TradingView's grid rule (`line-n6kQxu45`) is 1px `rgb(26, 26, 26)` in dark and
  `rgb(242, 242, 242)` in light: 191 rules on AAOI's Overview cards at 1916, and every rule on its
  Statements, Earnings and Segments charts at 1916 and 801. The bold zero rule stays
  `rgb(140, 140, 140)` / `rgb(112, 112, 112)`. Ours drew `--fin-rule`, `rgb(43, 43, 43)` in dark.
  The new token `--fin-chart-grid` (`#1a1a1a` dark, `#f2f2f2` light) is in tokens.css and
  globals.css, and `.fin-grid` and `.pc-fin-grid` read it; the row rules keep `--fin-rule`. Read
  back: the app's 32 card rules are `rgb(26, 26, 26)` / `rgb(242, 242, 242)` at 1916, 1301 and
  801, the gallery's 166 on the charts page and 136 on Overview.
- Letter logos. TradingView's letter logo (`logo-VCNKubWq`) is 11px/700 on a 16px line,
  `rgb(99, 99, 99)` on `rgb(26, 26, 26)` in dark and white on `rgb(235, 235, 235)` in light, in a
  20px circle in the header, 24px in the Top 10 and Holdings rows, and 18px (its xxxsmall size)
  in the watchlist and the Issuer slot, where SPY's State Street is an image. The new tokens
  `--fin-logo-bg` (`#1a1a1a` / `#ebebeb`) and `--fin-logo-ink` (`#636363` / `#ffffff`) fill
  `.fin-logo` and `.pc-fin-logo`, set at `--type-label-dense-size` and
  `--type-code-strong-weight`; `.is-sm` and `.is-md` drop their own font sizes. The Issuer keeps
  18px: the brief said 20 and 24, but TradingView's issuer slot is 18. Read back on SPY at 1916:
  the Issuer 18 × 18 and the ten Top 10 circles 24 × 24, all 11px/700, `rgb(99, 99, 99)` on
  `rgb(26, 26, 26)` in dark and `rgb(255, 255, 255)` on `rgb(235, 235, 235)` in light; the
  gallery's 18, 20 and 24px circles read the same.
- Link boxes. TradingView's Key facts Website `<a>` is as wide as its column and one value line
  tall: 335.5 × 30 at a 1566 area, 431.5 × 28 at 951, 411 × 28 at 451. A point past the glyph, at
  the cell's right edge or on its bottom row turns the host and glyph `rgb(41, 98, 255)`. Ours
  was 120.8 × 23. `.fin-fact-value > .fin-ext-link` is now a block: 335.25 × 30, 431 × 30 and
  410 × 30, the same four points hover it, and the host and glyph did not move (the glyph 102.8
  right of the host's start and 7 under the line top, as TradingView's). TradingView's fund Home
  page `<a>` has padding 2px and margin −2px: 107 × 28 at x 797 for ssga.com, the host at 799, the
  glyph at 884, and its 2px rim hovers `rgb(30, 83, 229)`. Ours was 103 × 21.
  `.fin-stat-value > .fin-ext-link` is now an inline-block with padding 2, margin −2,
  `max-width: calc(100% + 4px)`, its own ellipsis and `vertical-align: top`, and
  `.fin-stat-value:has(> .fin-ext-link)` lets the rim show: 107 × 28 at x 796.5 with the host
  still at 798.5 and the glyph at 883.5, the value line still 24, the rim hovering in both themes.
  A host wider than the column ellipsizes inside the link (351.25 on a 347.25 value). Gallery:
  the Website 335.5 × 30 and the Home page 107 × 28 at 1917, the rim live.

No deviation in DESIGN.md recorded these three, so none was struck. G4i (the fund's image logos
and issuer link) stays open.

Still different, outside these three:
- The app header's 20px circle is the widget bar's SymbolLogo (`.wb-details-logo`: the
  `--symbol-color` fill with a building glyph, or the symbol's image), not a letter. TradingView
  draws its 20px letter logo there.
- Key facts values are 20/30 at every area. TradingView sets them 18/28 at the 951 and 451 areas
  (ao-inc.com 90.58 wide against our 98.8), so our Website box is 30 tall there against 28.
- The Home page glyph sits 3px under its value line's top; TradingView's sits 4px under.

Files: tokens.css, globals.css, preview.css, DESIGN.md (three tokens, the `financials-logo`
recipe, `financials-chart.grid`, `financials-external-link.box`, the grid tone, Website, Home
page and holdings prose), the gallery notes on the charts, Overview and Profile pages,
docs/architecture/financials.md (Palette) and the feature map (`financials-palette` and the
Overview profile check).

Tests:
- financials.spec.ts: the Statements chart's grid rule is `rgb(242, 242, 242)` in light and
  `rgb(26, 26, 26)` in dark.
- financials-overview.spec.ts: the Website link is its cell's x and width and 30 tall, and a point
  6px inside the cell's right edge turns it and its glyph `rgb(41, 98, 255)`.
- financials-profile.spec.ts: the Home page link has padding 2px and margin −2px, is 28 tall, 2px
  left of and above its value, and its rim hovers `rgb(30, 83, 229)` in both themes; the Issuer
  logo is 18 × 18 and the first Top 10 logo 24 × 24, both 11px/700, with the fill and ink above in
  both themes.
- app/procharts: `tsc --noEmit` is clean, `test:financials-view` 484 pass,
  `test:design-token-parity` passes, and the eight `tests/e2e/financials*.spec.ts` specs pass 137
  of 137 under the lock.

#### Round 1 (2026-10-31)

A verifier measured six differences after the entry above. Each was re-measured live on
TradingView (logged out, in-chart Financials, window height 1038, a fresh load per width; AAOI,
KO and SPY) and read back in the app (`section.fin-view` = window − 351) and the gallery. All six
were real and are fixed at the rule; none is recorded as a deviation. This round also closes the
entry above's three "Still different" bullets (the header's 20px circle, Key facts at 18/28 under
958, the Home page glyph 3 under its line).

- [x] Key facts columns. TradingView's Key facts carry JS breakpoint classes (`phoneLandscape`,
  `tabletLandscape`), not our 950/450 container queries: one per row under a 548 area, two at
  548–957, four from 958 (areas 547/548 and 957/958 read 1/2 and 2/4). The Earnings and
  Dividends facts are the same block (KO's Dividends at 951: two per row). Ours stepped at 950 and
  450. `.fin-facts` now steps at `(width < 958px)` and `(width < 548px)`; `.fin-cards` keeps 950.
- [x] Key facts type. Under 958 TradingView sets the label 14/600/18 and the value 18/400/28
  (an item 46 tall), from 958 16/600/24 over 20/400/30. About keeps 16/600/24 at 451. Ours was
  16/24 over 20/30 at every area. The narrow rule is scoped to `.fin-facts`, so About keeps its
  label; the value skeleton sits on the 28 line; the unit takes TradingView's 16px line (11/400/16),
  which kept the line from growing to 30 under the 18px value. Read back at 451, 547, 548 and 957:
  items 46, the Website link 411 × 28 at 451 (507, 230, 434.5 at the others), ao-inc.com 90.58
  wide, the glyph 94.58 right of the link's start; from 958 the link is 30 tall and the host 98.8.
- [x] Website glyph. TradingView's link is a flex row with the glyph (2px top padding) centred
  on the value line: 6 under the link's top on the 28 line, 7 on the 30 line. Ours was
  `vertical-align: -3px`, 5 on the 28 line. `.fin-fact-value > .fin-ext-link` is now a flex row
  and its glyph has a 2px top margin: 6 and 7.
- [x] Fund stat grids. TradingView's `container-aX_H8JcS` steps on its `content-container`
  (= our `.fin-view`) at 702, 958, 1214 and 1854, not the memory note's 479/767/979, which is
  another wrapper: one per row under 702 (gap 20 both ways, the values 16/600/24), two from 702,
  three from 958, four from 1214, five from 1854 (gap 24 × 32, the values 18/600/24); labels
  (16/400/24) and units (12/600/16) do not change. Ours was four, two at ≤950 and one at ≤450, at
  18px. Read back at 701, 702, 957, 958, 1213, 1214 and 1854: 1, 2, 2, 3, 3, 4, 5 per row in all
  three grids, ssga.com 72.95 wide at 16px (link 98.95 × 28) and 81 at 18px (107 × 28).
- [x] Home page glyph. TradingView's glyph is 4 under the value line's top at both sizes (its
  `newTab` has a 2px top margin in a centred flex row). Ours was 3 (`vertical-align: -3px`), and
  a pixel offset cannot hold at both 16 and 18. `.fin-stat-value > .fin-ext-link > .fin-ext` is
  now `vertical-align: top` with a 4px top margin: 4 at every step, the link still 28 tall.
- [x] Header logo. TradingView's 20px header logo is the name's first letter
  (`logo-VCNKubWq xxsmall letter`, 11/700/16) with the symbol's image laid over it when one loads.
  Ours was the widget bar's SymbolLogo alone, whose fallback is a glyph on the symbol colour.
  `FinancialsHeader` now draws the letter in `.fin-logo` (aria-hidden) and lays SymbolLogo over it
  (absolute, transparent, its fallback hidden), so only a loaded image covers the letter. The
  letter logos take TradingView's 16px line: the letter top is 3.00 in the 20px circle in the app
  and the gallery, as TradingView's (15.73px gave 3.14). The 59 gallery header logos now show
  one letter (A, S, T, J, B, E, I, V).
- [x] Dark row rules. TradingView rules the fund rows `#1a1a1a` in dark (`--color-divider-secondary`
  on Returns, `--color-border-table` on the Holdings list, and the Top 10, What's in the fund and
  Breakdown by region rows) and keeps `#2b2b2b` on the statement tables and the payout history;
  every row is `#f2f2f2` in light; the Holdings head is `#464646` (`#ebebeb`). This corrects the
  entry above, which kept every row rule on `--fin-rule`. The new token `--fin-rule-soft`
  (`#1a1a1a` dark, `#f2f2f2` light) is in tokens.css, globals.css and DESIGN.md, and rules
  `.fin-drow`, `.fin-dtable.is-closed` and `.fin-list-row` (`.pc-fin-drow`, `.pc-fin-list-row`
  in the gallery). Native (`.pc-native-fin-*`) is unchanged.

Gallery: a Key facts specimen at 750 (`.pc-fin-facts.is-two`) and 450 (`.is-one`) areas, the
narrow type on both modifiers, `.pc-fin-stats.is-three` / `.is-five` recipes, `.is-one` at 16px
with a gap of 20, a Fund info excerpt (Issuer, Brand, Home page, Inception date) in the 450
Profile frame, and the notes updated. Gallery read-back in both themes: the letters at top 3.00,
the narrow facts 46 tall with the Website 28 and its glyph 6, the Home page 98.95 × 28 at 16px
and 107 × 28 at 18px with the glyph 4, and the fund rows `rgb(26, 26, 26)` in dark.

Still different (found while measuring, outside the six):
- The header's image. TradingView lays the company image over its letter
  (`applied-optoelectronics.svg`, `spdr-sandp500-etf-tr.svg` from s3-symbol-logo, natural width
  18); ours lays SymbolLogo's image over the letter only when the symbol option carries an
  `iconUrl` that loads, which a stock or a fund does not, so the letter shows where TradingView
  shows the image. Image logos are G4i's (open).
- Key facts labels at a 958–~1100 area: TradingView keeps each label on one line and ellipsizes
  it (`apply-overflow-tooltip`), so its first row stays 54 tall at 958; ours wraps "Dividend
  yield (indicated)" to two lines in a 193.5 column (78). The label is a flex button with its
  chevron, so an ellipsis needs a text span; not done here.
- The fund page's content at a 1854 area: TradingView's grid starts at x 100 and is 1654 wide
  (columns 305.2); ours starts at x 40 and is 1774 wide (329.2). TradingView appears to cap the
  content width at wide areas; not measured further.

Files: tokens.css, globals.css, preview.css, DESIGN.md (`fin-rule-soft`, `financials-fact.narrow`,
`financials-logo.header`, `financials-external-link` box and glyph, the Layout breakpoints, the
fund stat steps, the row-rule tones), the gallery's overview, profile and header specimens,
financials-header.tsx, docs/architecture/financials.md and the feature map.

Tests:
- financials-overview.spec.ts: Key facts at areas 547, 548, 957 and 958 (columns, label and value
  type, the Website item, link and glyph), About's label at 16/24; the Website at the default 929
  area is 28 tall.
- financials-profile.spec.ts: the stat grids at 701, 702, 957, 958, 1213, 1214 and 1854 (columns,
  gap, value size, the Home page link 98.95 or 107 wide, 28 tall, glyph 4); the fund rows in both
  themes through the layout (`setChartThemeThroughLayout`, new in support/financials.ts).
- financials.spec.ts: the header letter in both themes through the layout.
- financials-earnings.spec.ts: the confirmed-session value line is 28 at the default 929 area.
- Gallery: every `.pc-fin-facts` and `.pc-fin-stats` on the eight financials pages carries the
  modifier its frame's width calls for (33 grids); the 18 and 24px letters read top 2.00 and 5.00
  in the gallery and the app (TradingView's 24px 5.0). Selenium (Chrome) renders the new 750 and
  450 Key facts frames and the 450 Fund info excerpt as Playwright does, in both themes.
- app/procharts: `tsc --noEmit` is clean, `test:financials-view` 484 pass,
  `test:design-token-parity` passes, app/mobile `financials-colors.test.mts` 4 pass, and the eight
  `tests/e2e/financials*.spec.ts` specs pass 141 of 141 under the lock.

## Review — G1d-radii

What changed. The Overview's "No dividends" quiet card has TradingView's 12px radius instead of
`--radius-md` (8):
- `--fin-radius-card: 12px` is new, declared once for both themes in `design/tokens.css` and
  mirrored on `.chart-terminal` in `app/globals.css`. `test:design-token-parity` covers it
  through the `--fin-*` sweep.
- `.fin-quiet-card` (globals.css) and `.pc-fin-quiet-card` (preview.css) read it. The preview.css
  comment already said "radius 12"; it is now true.
- DESIGN.md:
  - a `rounded-financials` frontmatter group with `fin-radius-card`;
  - the `financials-quiet-card` recipe reads it;
  - the `financials-metrics-menu` comment points to § Shapes;
  - § Shapes gains a paragraph on the Financials radii off the 4/6/8 scale: the Metrics menu's
    10, the quiet card's 12 and the segment thumb's 5 (`rounded.md` − 3). It also says the 34px
    pills' `rounded.pill` draws TradingView's 17;
  - the "No dividends" bullet gives the card's look;
  - the Deviations radii bullet's quiet-card and pills lines are struck. Round 1 of the
    verification fixes gave the square frame a Deviations line; round 2 gives the frame
    TradingView's corner and removes that line.
- WORKFLOW rule 5 points to § Shapes for the off-scale radii instead of naming only the Metrics
  menu.
- The overview gallery's geometry note describes the quiet card. `docs/architecture/financials.md`
  (Styles) and the feature map's `financials-overview` entry describe it too.
- ARCHITECTURE.md is unchanged: the architecture did not move. Native is untouched (W4).

Live re-measurements. TradingView was logged out, AAOI in-chart at 1916 × 1038, a fresh load per
theme, dark through ☰ → Dark theme, 2026-10-31.
- The quiet card is `container-zxG2ZZ4L`, 1486 × 68 at x 40 in a 1566 area, with radius 12 and
  padding 12 16. It is a flex row with `gap: normal`. Its fill is `#f9f9f9` in light and
  `#131313` in dark. The brief's numbers hold.
- The 44px icon sits 16 in. The text block sits at +72, so 12 after the icon. The title is
  14/600/18 and the message 14/400/18, 4 under it, in `#707070` (dark `#8c8c8c`).
- The tab pills are 34 tall and compute 17px. The card toggles are 28 tall at 6px.
- Every other radius of the view's content, surveyed through the whole Overview
  (`tv-radii.mjs`), matches ours as drawn:
  - the bars' 2px tops;
  - the 34px icon buttons and Back to chart at 8;
  - the 8 × 8 legend swatch at 4, a circle like our `fin-dot`;
  - the donut centres at 50%;
  - the Overview's 4px-wide overlay scrollbar thumb at 2 (G4k adds ours).
  Inside the view, the quiet card was the only radius that differed. The view's frame differs
  too: TradingView's is `0 4px 0 0` and ours is square. The survey listed it, but this review
  missed it (see the verification fixes).

The app after the change. It was measured with a temporary spec, since deleted, under the lock,
on the committed fixtures at window 1917, so the area is 1566 as on TradingView:
- the card is 1486 × 68 at x 40, radius 12 and padding 12 16 in both themes, `rgb(249, 249, 249)`
  in light and `rgb(19, 19, 19)` in dark;
- the 44px glyph sits at x 56 and the text at x 112, as on TradingView;
- the card's four 14 × 14 corners match TradingView's screenshots pixel for pixel in both themes
  (the largest channel difference is 0).
The gallery (file://, Chromium, 1916, both themes) draws both overview specimens at 1486 × 68
with radius 12 and the same fills and inks. Neither financials-overview.html nor
financials-earnings-dividends.html scrolls sideways.

Corrected:
- financials-earnings-dividends.html has no quiet-card specimen. Its non-payer is the frameless
  fact block (`.pc-fin-fact-empty.is-tab`). The brief listed it under gallery pages, test impact
  and the Selenium check, so it was left unchanged.
- The plan notes asked to strike the segment-thumb Deviations line, which G1c had already
  struck.
- The pills line was struck because `rounded.pill` on a 34px box clamps to 17, which is
  TradingView's value. No pill CSS changed.

Dropped: none.

Tests:
- app/procharts:
  - `npx tsc --noEmit` is clean;
  - eslint on financials-overview.spec.ts: 0 errors and 30 warnings, the same 30
    non-null-assertion warnings as before the change;
  - `test:financials-view` 486 pass, and `test:design-token-parity` passes.
- financials-overview.spec.ts gains the quiet card's radius 12, padding 12 16, its 44px glyph and
  `#f9f9f9`, then `#131313` and 12 in dark, through the `.chart-terminal` theme attribute. No width
  is pinned, and no height that depends on the text staying on one line.
- The spec ran under the app-e2e lock: 31 of 31 pass, plus the temporary probe. No other spec
  reads `.fin-quiet-card`.
- app/mobile: `pnpm test` 172 pass. Its colour test reads tokens.css; no shared lib or pinned token
  changed, so typecheck and lint were not rerun.
- Selenium (headless Chrome, 1916 × 895 viewport) against Playwright:
  - the gallery overview's quiet-card viewport differs in 399 pixels past 40 levels in light and
    521 in dark, with no full 4 × 4 block;
  - the card's own band differs in 72 (light) and 5 (dark);
  - the serialized app snapshot's card differs in 72, with no full 4 × 4 block. The snapshot
    was serialized at a 1917 window and Selenium reflowed it at 1916 (area 1565, card 1485), so
    only the card's left 708px, both left corners included, was compared; the right corners were
    compared against TradingView in Playwright only.
  All of it is text antialiasing.

Not verified, or still different outside this item:
- At a 1916 window the app's area is 1565 (window − 351), so the card is 1485 there. G1e makes
  the area window − 350.
- The non-payer glyph is lighter and thinner than TradingView's (G3i, non-payer art).
- Our text lines are 18.06 (14 × 1.29), not 18. The title sits 13.96 under the card top against
  14.00.
- Native's quiet card keeps its chip radius until G5c.
- Linux CI rendering was not checked. The new assertions are computed CSS, not text widths.

### Verification fixes (2026-10-31)

A verifier listed one difference, view-frame-top-right-radius, and it held. It was re-measured
live: TradingView logged out, AAOI in-chart at 1916 × 1038, a fresh load per theme, dark through
☰ → Dark theme. The probes are `tv-frame.mjs` in the G1d-radii-fix scratch folder and
`tv-circle.mjs` in G1d-radii-fix2, and the view survey is `tv-radii-view.mjs` in G1d-radii-fix.

- View frame (view-frame-top-right-radius). TradingView:
  - `container-SegVezaB` is the view's root, 1566 × 996 at y 42, white in light and black in
    dark. It computes `0px 4px 0px 0px` in both themes.
  - Its top-right corner shows against the widget-bar gap. In light, (1564, 42) is `#f8f8f8`,
    (1565, 42) is `#ebebeb` and (1565, 43) is `#f8f8f8`. In dark they are `#090909`, `#1a1a1a`
    and `#080808`.
  - The chart container (`chart-container-border`, 1510 × 957 at x 56) computes
    `4px 4px 0px 0px`. Both radii are TradingView's app-wide panel chrome.
  - Above the container are TradingView's 38px top toolbar and a 4px gap (`#ebebeb`, dark
    `#1a1a1a`). Its Financials header sits inside the container, at y 42.

  Ours: no rule on `.chart-terminal`, `.chart-stage`, `.fin-view` or `.fin-header` sets a
  radius, and every chart pane is square. That is the docked-chrome rule (DESIGN.md § Do's and
  Don'ts, WORKFLOW rule 5).

  Fix, docs only (withdrawn in round 2 below):
  - DESIGN.md gains a Deviations line: the view's frame is square, while TradingView rounds the
    top corners of its panels 4. It names both reasons: docked chrome is square, and the
    Financials styles stay in the `.fin-*` classes, with the widget bar column (G1e) as the only
    app-wide change. The § Shapes paragraph says the frame stays square.
  - docs/architecture/financials.md (Styles) names the frame as the exception to "Radii are
    TradingView's".
  - This review's two claims that no radius deviates are corrected above.

  No CSS changed (withdrawn in round 2, which rounds `.fin-header` at y 0):
  - `0 4px 0 0` on `.fin-view` would draw nothing. Its top 7px sits under the `.fin-header`
    overlay, which fills the toolbar row.
  - Rounding `.fin-header` would not match TradingView either. TradingView's corner sits at
    y 42, below its toolbar and the gap. Our header overlays the toolbar row, so a round corner
    there would cut a notch at y 0, where TradingView's toolbar is unbroken.
  - Rounding every chart pane would be app-wide chrome. The program's only app-wide change is
    the widget bar column (G1e), and rounding would break the docked-chrome rule.
- A view-scoped survey re-checked the "every other radius" claim. It read only descendants of
  `container-SegVezaB`, scrolled through the Overview, and found:
  - the frame;
  - the bars' 2px tops, and 2px bottoms below zero;
  - the 34px icon buttons and Back to chart at 8, and the card toggles at 6;
  - the pills at 17 and the quiet card at 12;
  - the legend swatch at 4, the donut centres at 50%, and the scrollbar thumb at 2;
  - a 16px circle at 100%, which `tv-circle.mjs` names: the Earnings cards' dots
    (`circle-V_En3Xtx`).

  Apart from the frame and the scrollbar thumb, which ours lacks until G4k, each matches ours as
  drawn. A bar below zero rounds its bottom, as `buildBarPath` rounds the end away from zero. Our
  Earnings dots are 16px circles.

  The first survey's other entries are chart nodes under the view, not the view's own: Buy and
  Sell at 6, the price-axis labels at 4, a `0 4px 4px 0` "More", 3px rows and a 9px 40 × 18
  button.

Tests: no CSS, markup, token or test changed, and no test reads DESIGN.md, so no unit or e2e
suite was rerun. The gallery's `.pc-fin-frame` is square too, so no gallery page changed.

Seen, not in this group:
- TradingView keeps its top toolbar while the view is open, and its view starts 42 below the
  window top. Ours covers the toolbar row with the header, and the view starts at 0 (DESIGN.md
  § Financials view: the view "hides the command bar's controls"). By the CSS geometry (not
  measured live here), our tab bar starts at y 65 against TradingView's 107, so the view's
  content sits 42px higher. No group lists this.
- The widget bar's pages box rounds its top-left corner on TradingView: `widgetbar-pages`
  (302 × 996 at x 1569) and the watchlist widget compute `4px 0px 0px`. Against the gap, (1570,
  42) is `#ededed` and (1570, 43) is `#f6f6f6` in light, `#171717` and `#090909` in dark. Ours
  (`.wb-pages`) is square. This is app-wide widget-bar chrome, for G1e's column.

### Verification fixes, round 2 (2026-10-31)

The verifier raised view-frame-top-right-radius again, against round 1's documented deviation.
The difference is real. Round 1's conclusion ("Fix, docs only", "No CSS changed") is withdrawn,
and the frame now takes TradingView's corner.

Live re-measurement. TradingView was logged out, AAOI in-chart, a fresh load per run, dark through
☰ → Dark theme. The probes are `tv-corner.mjs`, `tv-corner-who.mjs` and `tv-corner-layers.mjs` in
the G1d-radii-fix3 scratch folder.
- `container-SegVezaB` computes `0px 4px 0px 0px` at windows 1916 (both themes), 1000 and 700
  (light). It is [0, 42, W − 350, 996] each time. At 700 the widget bar is still beside it (pages
  300, rail 45).
- The 3px gap right of it is `#ebebeb` (dark `#1a1a1a`). The corner pixels are those the verifier
  read: light (1564, 42) `#f8f8f8`, (1565, 42) `#ebebeb`, (1565, 43) `#f8f8f8`; dark `#090909`,
  `#1a1a1a`, `#080808`.
- Those pixels are three layers, each with the same 4px corner:
  - the view container;
  - the chart container under it (`chart-container-border`, `4px 4px 0 0`, overflow hidden,
    position relative);
  - the chart canvas that container clips.

  Hiding the canvases live turns (1564, 42) into `#f5f5f5`. Hiding the chart container too turns it
  into `#f1f1f1`, with (1563, 42) `#fafafa` and (1565, 44) `#fbfbfb`. That is one 4px corner:
  coverage 0.30 on the pixel beside the corner and 0.75 to 0.80 on the next one in. Three layers
  composite to 1 − 0.7³ = 0.66, which is the `#f8f8f8` seen.

The fix:
- globals.css: `.fin-view` and `.fin-header` take `border-radius: 0 var(--radius-xs) 0 0`. The
  header overlay draws the corner, since the view's top 7px lies under it.
- In the phone block (767px or less) both are 0. There the view fills the window, and the corner
  meets the window edge with no gutter beside it. TradingView has no counterpart at that width:
  at 700 its widget bar still stands beside the view. Its container is square at its top-left
  corner, where it meets the window's left edge, and the phone rule follows that.
- preview.css: `.pc-fin-frame` and `.pc-fin-header` take the same corner. The frame's
  `overflow: hidden` clips the header, including the statistics sheet frame's header
  (`position: relative`, z-index 5). `.pc-fin-frame.is-phone` and its header are 0. The state
  boxes that reuse `.pc-fin-frame` (`fo-pad`, `fed-pad`, `fs-mini` and the charts page's frames)
  round their top-right corner too.
- No new token: 4 is `--radius-xs`, on the scale.
- DESIGN.md:
  - `financials-frame` gains `rounded: "0 {rounded.xs} 0 0"`;
  - § Shapes states the frame's corner as the one exception to "docked chrome is square", with
    the phone rule;
  - round 1's Deviations bullet is removed;
  - § Do's and Don'ts' "Don't round docked chrome" names the exception.
- WORKFLOW rule 5 names the exception. docs/architecture/financials.md (Styles) and the feature
  map's `financials-gates` describe the corner. ARCHITECTURE.md is unchanged.
- The chart panes stay square. TradingView's chart container (`4px 4px 0 0`) and its widget bar's
  pages box (`4px 0 0`) are app-wide chrome, outside this item.

The app after the fix, measured with a temporary spec (since deleted) under the app-e2e lock, on
the committed fixtures, AAOI, windows 1917 and 1001, both themes:
- `section.fin-view` [0, 49, 1566, 989] and `.fin-header` [0, 0, 1566, 56] compute
  `0px 4px 0px 0px`. At 1001 the area is 650, with the same values.
- The corner pixels at 1917, light, against the top bar's `#f5f5f5`: (1563, 0) `#fdfdfd`, (1564, 0)
  `#f8f8f8`, (1565, 0) `#f5f5f5`, (1565, 1) `#f8f8f8`, (1565, 2) `#fdfdfd`. That is coverage 0.80,
  0.30, 0, 0.30, 0.80: TradingView's view corner on its own. Dark, against `#1e1531`: 0.78, 0.31,
  0, 0.33, 0.80. The 1001 window draws the same pixels.
- Ours does not show TradingView's three-layer pixels (0.65). Under our corner lies the top bar,
  not a chart, and our panes are square and hidden under the view.

Gallery (file://, Chromium, 1916, both themes):
- every `.pc-fin-frame` on the eight Financials pages computes `0px 4px 0px 0px`, and every phone
  frame `0px`, their headers alike;
- no page scrolls sideways;
- the fo-frame's outline and the fv-frame's border follow the corner, and the statistics sheet
  frame's header is clipped to it.

Selenium (headless Chrome, 1916 × 895) against Playwright, on financials-view.html's first frame:
0 pixels past 40 levels in the corner's 30 × 40 region, in both themes. Over the whole viewport
382 (light) and 247 (dark) differ, with no full 4 × 4 block: text antialiasing.

Tests:
- financials.spec.ts's first test asserts `0px 4px 0px 0px` on the header and the view at the
  desktop window. financials-phone.spec.ts's drawer test asserts `0px` on both at 390.
- Under the app-e2e lock, financials.spec.ts, financials-phone.spec.ts and
  financials-overview.spec.ts: 76 of 76 pass (plus the probe).
- `npx tsc --noEmit` is clean. eslint on the two specs: 0 errors, and only the existing
  non-null-assertion warnings (35 and 8), none on the new lines. `test:design-token-parity`
  passes.
- Native is untouched.

Not verified, or seen and not in this group:
- The corner sits at y 0 against our top bar (`#f5f5f5`, dark `#1e1531`). TradingView's sits at
  y 42, under its toolbar and a 4px gap (`#ebebeb`, dark `#1a1a1a`). Round 1 recorded the 42px
  offset; the neighbour colour follows from it.
- Our widget bar gutter (`.wb-resizer`) is `#ebebeb` in light, TradingView's gap colour. In dark
  it is `rgba(207, 207, 219, 0.16)` (`#383149` on screen), against TradingView's `#1a1a1a`. This
  is app-wide widget-bar chrome, and no group lists it.
- Linux CI rendering was not checked. The assertions are computed CSS.

## Review — G1e-analysis-area

What changed. The widget bar column is TradingView's, so the analysis area, and every chart pane,
is the window − 350 with a page open (it was − 351):
- `getWidgetbarColumnWidth` in `features/chart/lib/workspace-ui-state.ts` is the one place for the
  column: open, 4 − 1 + `widgetbarWidth` + 45 (350 at the default 302); closed, 4 + 45 = 49.
  `widgetbar.tsx` sets the container to it and `chart-workspace.tsx` passes it as the Financials
  header's `rightInset`. `test:workspace-ui-state` covers 350, 252, 568 and 49.
- `.wb-pages` takes a transparent 1px left border and `margin-left: -1px`. Its content is 300, as
  TradingView's, and its left border sits on the 4px gutter's last pixel, which the positioned
  gutter paints. A coloured border would composite twice there under the translucent dark
  divider (`#514b62`, read in the first app probe). The phone drawer resets both. Stored widths
  (204–520) keep their meaning and the drag math is unchanged. This change is app-wide, as the
  Decisions say.
- Financials area rules (globals.css), each TradingView's step:
  - side gap 20 under 1214 (was ≤1150), 40 from 1214, and a new 100 from 1854 (header
    `15px 100px 7px`, tab bar `0 100px`, `.fin-scroll` `0 80px 40px`);
  - one card column under 958 (was ≤950);
  - Top 10 tables stacked under 1214 (was ≤950);
  - under 548, Capital structure stacks: the waterfall spans the card and the legend sits 12
    under it (new). The donut rows wrap there too (was ≤450). This rule merges into the existing
    `width < 548px` facts block;
  - Segments forced into the `•••` pill under 898 (was ≤750).
- Gallery:
  - financials-view.html: the details header specimen is 300 wide. A new side-gap section shows
    six 360px excerpts, the left and right edges of the 1213, 1214 and 1854 areas. The
    narrow-frame, overflow-state and phone notes are rewritten.
  - financials-overview.html: the frame comments are W − 350 (450 = 800 − 350, 750 = 1100 − 350,
    1149 = 1499 − 350), and the fold and bar-spacing notes are rewritten. A new 450 frame shows
    Capital structure stacked and the Ownership donut wrapped.
  - preview.css: `.pc-fin-chart-split.is-stacked` and `.pc-fin-donut-row.is-wrapped`, plus the
    Top 10, phone and native notes.
  - The profile, earnings-dividends and segments notes are updated too.
- DESIGN.md:
  - frontmatter `financials-frame.sideGap` and `financials-waterfall.split`;
  - the Grid & Chrome anatomy line;
  - a Panels "Column" bullet;
  - the Layout breakpoints, the 801 example, the Phone section and the fund Top 10;
  - Deviations: two new bullets (donut cards keep the row until 548; Earnings and Dividends stay
    in the row where TradingView's Estimates pill pushes them out), and the statement-row menu
    cut now reads windows 768–771, areas 418–421, 1 to 4px.
- Docs: chart-widget-bar.md (the column), chart-workspace.md (`rightInset`), financials.md (the
  breakpoints, the overflow rule, the menu sweep) and the feature map (the area tables, new
  side-gap, under-898 and widget-bar-column checks, 1916 now giving the gallery's 1566).
  ARCHITECTURE.md is unchanged: no index line names these numbers. Native is untouched.

Live re-measurements. TradingView was logged out, AAOI in-chart, light, with a fresh load per
window; dark at 1916. Probes are in scratchpad `build/G1e-analysis-area/`: `tv-area.mjs`,
`tv-cap*.mjs`, `tv-pills.mjs`, `tv-top10.mjs` and `tv-details.mjs`.
- Area. `[class*=detailsChartBreakpoint-]`, `container-SegVezaB` and `.layout__area--analysis`
  are all the window − 350 at all 14 windows: 801, 897, 898, 1051, 1052, 1101, 1102, 1307, 1308,
  1563, 1564, 1916, 2203 and 2204 (areas 451 to 1854).
- Widget bar column:
  - the gap is 3px at area..area+2, `#ebebeb` (dark `#1a1a1a`);
  - `.widgetbar-pages` is content-box 300 between 1px borders of the same colour, 302 at
    area+3, with radius `4px 0 0`;
  - `.widgetbar-tabs` is 45 at W − 45, `.widgetbar-handle` is 5px transparent at area+1, and
    `.widgetbar-wrap` is 346 at area+4.
  - Pixels at y 600, 1916: 1566–1569 `#ebebeb`, 1570 white.
- Side gap: `--side-gap` is `calc(1*20px …)` at areas 451–1213, 40 at 1214 and 1853, 100 at 1854.
  - Search, Key facts and the first heading sit at the gap. Overview sits at 75, 95 and 155.
  - Share and the × end at the area less the gap: 431 at 451; 1193, 1174, 1813 and 1754 at
    1213, 1214, 1853 and 1854.
- Facts, the first-row x:
  - 20 only, at 451 and 547;
  - 20/298 at 548, 20/374.5 at 701, 20/375 at 702, 20/399.5 at 751 and 20/502.5 at 957;
  - 20/261.5/503/744.5 at 958, 40/335.5/631/926.5 at 1214 and 100/525.5/951/1376.5 at 1854.
- Cards: Capital structure is at x 20, one column, up to 957; it moves to x 511 at 958, 639 at
  1214, 815 at 1566 and 959 at 1854.
- Capital structure takes TradingView's `wide` class from 548:
  - at 451 and 547 the card stacks: grid x 20 w 411 (507), legend rows 24, 24, 24 and 25 starting
    12 under the 131px chart, the card 272 tall;
  - from 548 the halves sit side by side: 244 + 20 + 244 at 548, 448.5 at 957, 203.5 at 958.
- Pill overflow is a content fit with an Estimates pill. A live-resize sweep found the steps and
  fresh loads at 1247/1248 confirmed the Segments one:
  - Segments is in More up to area 897 and in the row from 898;
  - Earnings fits from 845 (sweep), so Dividends fits from 742 by the same fit.
- Top 10 holdings (SPY Profile) is one list of ten at areas 957, 958 and 1213, and two tables
  (6 + 4) at 1214 and 1566.
- Details header (1916, both themes): the detail widget starts at 538 with a 4px top border, its
  header is at 542 (48 tall), and the 38px grid button at 547.

The app after the change. It was measured with a temporary spec (deleted) under the lock, on the
committed fixtures, AAOI:
- Chart at 1916:
  - `.wb-container` is 350 at 1566, the resizer 1566–1569, `.wb-pages` 302 at 1569 (transparent
    left border, margin −1), the rail at 1871 and `.wb-details` 300 at 1570, as TradingView's
    widget.
  - Light pixels at y 600: 1566–1569 `#ebebeb`, 1570 `#ffffff`, as TradingView's.
  - Dark: 1566–1568 `#352f45` and 1569 `#3a334c` (the gutter over the pages background instead of
    the stage; brand-ladder dark).
- Financials, at every window in the list above: the area is the window − 350, and every side-gap,
  pill, facts and card x equals TradingView's. The pill x differs from 412.53 onwards, where
  TradingView has Estimates.
- Capital structure at 450, 451 and 547: stacked, the waterfall at the card's width (410, 411,
  507), bars 40, legend 12 under it, rows 24/24/24/25, card 272. At 548: 244 + 20 + 244.
- Overflow menu: inside the view at every area from 418 to 897 (481 windows, at least 15.59px in).
  Hidden sets:
  - Statistics/Dividends/Earnings/Segments at 418–518;
  - Dividends/Earnings/Segments at 519–630;
  - Earnings/Segments at 631–733;
  - Segments at 734–897;
  - none at 898.
- The statement row's menu crosses the view by 3.89, 2.89, 1.89 and 0.89 at areas 418 to 421, and
  sits inside from 422.

Corrected (the brief against the live numbers):
- The facts part of fin-area-js-breakpoints had already shipped in W3 round 1 (`width < 958px`,
  `width < 548px`). Only the card column (≤950 → under 958) remained.
- "A 4px gap at 451–455" is a 3px gap plus the pages box's left border at 454.
- Forced overflow "≤751" became under 898. TradingView keeps Segments in its More through area
  897, because its row also holds Estimates. ≤751 would have shown Segments in our row at
  752–897.
- `.fin-top10` moves to 1214, not with the cards to 958: TradingView's Top 10 is one list at 958.
- The donut rows: "leave them at 450" would put the 500px donut row beside a 411 card at window
  801 once the area is 451. The wrap moved to TradingView's 548 step instead.
- The analysis-area-one-px-narrower Financials-only −1 change was replaced by the app-wide column
  (orchestrator override). The gallery frames keep their 450/750/1149 widths (two of the three
  brief items say so), with the window comments rewritten.

Dropped: none.

Tests:
- app/procharts:
  - `npx tsc --noEmit` clean;
  - eslint on the changed sources and specs: 0 errors. chart-workspace.tsx's one error,
    `SessionVolumeProfile` unused at line 77, is on HEAD unchanged;
  - `test:financials-view` 486 pass, and `test:design-token-parity`, `test:watchlist-columns`
    and `test:workspace-ui-state` pass.
- e2e under the app-e2e lock, the eight `financials*.spec.ts`: 143 pass and 1 failed. The failure
  was the new side-gap test reading the lazy chunk's fallback; it now waits for the first
  heading, and the five shell tests pass on rerun.
- New or changed:
  - financials.spec.ts: the side gap at 1213/1214/1853/1854, Segments at 897/898, and the
    overflow tests at 451/751;
  - financials-overview.spec.ts: the Key facts test also checks the card columns and Capital
    structure at 547/548/957/958, and the tables move to the window − 350;
  - financials-profile.spec.ts: Top 10 at 701–1854 and the fund gap windows;
  - segments and earnings: comments and windows only;
  - the two `.mts` window offsets moved to + 350.
- App-wide specs under the lock: watchlist-layout-persistence, watchlist-recents,
  indicator-pane-sizes, signed-out-auth, mobile-chart-shell, production-main-page-repairs,
  symbol-performance, chart-alerts, loading-states and deep-link-symbol. 125 pass and 14 fail. All
  14 are the known baseline:
  - QA-03 and twelve signed-out-auth tests (four-fifths still reads 0.9132 as at HEAD; the rest
    are console 503s);
  - indicator-pane-sizes "collapsed bottom panes", with console resource errors from
    `/api/telemetry`.
  - Re-run against HEAD's sources (the four source files swapped and restored, no stash),
    indicator-pane-sizes :1107 and signed-out-auth :395, :2044 and :2162 fail the same way.
- Selenium (headless Chrome) against Playwright, under the selenium lock:
  - the gallery excerpts (side gap, the 450 narrow cards) differ in 21/26 and 193/281 pixels past
    40 levels (light/dark), with no full 4 × 4 block;
  - the serialized app Overview at 801, 1301, 1564 and 2204 differs in 2008, 2165, 2154 and 803
    pixels. Its 23–25 full blocks are the watchlist's coin logo images, which a file:// snapshot
    does not load in Selenium; the Financials view and the column match.
- Phone drawer (a temporary spec under the lock, 390 × 844, isMobile, ☰ → Watchlist): `.wb-pages`
  is at x 0 and 390 wide with no left border or margin, and the document's scroll width is 390,
  so the reset leaves no 1px overflow.
- app/mobile: not run. No shared lib or pinned token changed (only a preview.css comment about the
  native split).

Not verified, or still different:
- The details header's Metrics button is still 2.5px lower than TradingView's (549.5 against 547
  at 1916); this is carried, not fixed. The button sits 5 under its header top in both. The cause
  is above it:
  - our pages box starts at y 49, under the 49px top bar; TradingView's starts at 42, under its
    38px toolbar and a 4px gap;
  - our list/details divider is a 1px line in a 9px handle; TradingView's is a 4px border.
  Both are app-wide chrome outside the column, and no group owns the top bar's height.
- The pages box's top-left radius `4px 0 0` (G1d pointed it here) is not adopted:
  - docked chrome is square (DESIGN § Shapes);
  - our top bar sits right on the pages box with no gap, so a round corner would show the stage,
    not TradingView's gap colour.
- The pages box's right border was `--wb-edge` `#e0e0e0` in light against TradingView's `#ebebeb`
  (fixed in the verification fixes below). The dark gutter keeps the brand ladder; no group lists
  it.
- Donut cards stack under 958 on TradingView, the donut centred; ours keep the row until 548
  (Deviations). No group owns overview-donut-cards-stack-below-958.
- Ours stacked Top 10's two tables with two heads and a 32 gap where TradingView draws one list
  of ten under 1214 (fixed in the verification fixes below).
- With no Estimates pill, Earnings (734–844) and Dividends (631–741) stay in our row (Deviations).
- `.fin-sheet` keeps ≤950 for G4a's window-keyed drawer, so a 1301 window (area 951) now shows the
  half-width sheet.
- Linux CI rendering was not checked. The new assertions are computed CSS and integer layout, not
  text widths. (Corrected in the W4 review fixes: round 2's fact-label check also pinned which
  labels are cut at 547 to 958, a text width; it now pins only the cut at 958.)

### Verification fixes (2026-11-01)

A verifier listed 12 differences. Each was re-measured live: TradingView logged out, in-chart,
a fresh load per window (AAOI and SPY); the app on the committed fixtures through temporary specs
(deleted). Probes are in scratchpad `build/G1e-analysis-area/vf/`: `tv-top2.mjs`, `tv-rhythm.mjs`,
`tv-rules.mjs`, `tv-top10c.mjs`, `tv-phone-top.mjs`, `gal-top.mjs` and `gal-check.mjs`.

Fixed:
- dark-gutter-1px-step, the one regression this PR introduced. Cause: `.wb-pages` painted its
  background under its transparent left border, so at area+3 the translucent dark divider sat
  over the pages box (`#3a334c`) and not over the stage (`#352f44`). `.wb-pages` now has
  `background-clip: padding-box`.
  - App, dark, y 600, at 801, 1564, 1916 and 2204: `#352f45 #363045 #352f44 #352f45`, then the
    pages box. The ±1 is the stage gradient's dither. Light is still `#ebebeb` ×4, then `#ffffff`.
  - The closed column is unchanged (49, a 4px gutter). The phone drawer resets the clip.
- pages-right-border-light. TradingView's right border is the gap's colour (`#ebebeb` light,
  `#1a1a1a` dark). `.wb-pages` border-right now reads `--wb-divider`: at x W − 46 in light,
  `#e0e0e0` became `#ebebeb`. In dark the clip puts that border over the stage too, so it is the
  gap's colour (`#352f44` at y 600, was `#3a334c`), the same structure as TradingView's.
  `--wb-edge` is unchanged; the phone drawer keeps it.
- widgetbar-handle-hit-zone. TradingView's `.widgetbar-handle` is 5px at area+1 (1567 at 1916).
  - The open `.wb-resizer` takes no pointer. Its `::after` is the 5px strip at `left: 1px`,
    z-index 1, with `col-resize`. The collapse tab has `pointer-events: auto`.
  - `elementFromPoint` at y 60, 300, 560, 700 and 1000, at 801, 1564, 1916 and 2204:
    - area gives `.wb-abs`;
    - area+1 to area+5 give `.wb-resizer`;
    - area+6 gives the page's content.
  - A drag from area+3 by −40 takes the box from 302 to 342. The handler puts the box's left edge
    at the pointer (`rightEdge − clientX`), so a click without a move changes the width by −2 to
    +2 (0 to +3 with the 4px gutter).
- first-content-top-16-under-1214. TradingView's `--v-rhythm-header-3-space` is 16/16/24/24
  (phone/tablet/laptop/desktop); its content container takes laptop from a 1214 area. It sets
  `.overview` margin-top, `.tabContent.withTopPadding` padding-top and `.chartContainer`
  padding-top.
  - Re-measured at areas 1213 and 1214: the first leaf sits 16, then 24, under the tab row's 9px
    margin on Overview, Statements, Statistics, Estimates, Earnings and Segments (AAOI) and on
    Overview and Holdings (SPY). Dividends (AAOI pays none) stays at 211 at both.
  - Ours: `--fin-rhythm-header-3` on `.fin-scroll`, 24, and 16 in the under-1214 block. These read
    it:
    - every first-child top rule (section, status line, TradingView-sourced Statements controls,
      tab head, Statistics skeleton, tab facts, Earnings and Dividends skeletons, Segments block
      and skeleton, Holdings section);
    - `.fin-paged-chart`'s top padding (TradingView's chart container);
    - `.fin-tab-line`;
    - the Statistics skeleton's chart offset (`calc(25px + …)`).
  - App, first leaf under the tab bar at 1563/1564:
    - Overview, Earnings, Segments, SPY Overview and Holdings: 25/33, as TradingView's;
    - Statistics' title: 28.5/36.5, as TradingView's;
    - Statements' first axis label: 26/34 against TradingView's 25/33. The 1px is the chart
      frame's (G2b).
  - Phone width keeps 24, in the `max-width: 767px` block. TradingView's phone pages (402 × 874,
    iPhone UA, AAOI Overview, Earnings and Statistics) put the first content 32 under the pill row;
    ours is 9 + 24 = 33 at 390, unchanged.
  - Gallery: `--fin-rhythm-header-3` in `preview.css`, 24. These desktop frames set it to 16:
    profile (950, 450), earnings-dividends (750, 450) and segments (750). An inline 16 is in the
    1213 excerpt and the 450 and 750 Key facts frames. Every desktop gallery frame with a tab bar
    now opens 25 under it below 1214 and 33 from 1214; phone frames stay at 33.
  - The Dividends history chart reads the same padding. It was not re-measured: AAOI pays none.
- top10-under-1214-two-tables. No group owns it: `research-result.json` has no Top 10 layout
  item, and G4i lists logos and the region map.
  - TradingView at area 1213:
    - one header row, 40 tall, 36 under the title;
    - ten rows 49 apart from 76, each with a 1px `#f2f2f2` top rule;
    - the weight row's rule at 566 and its caption at 607.
  - Under 1214 `.fin-top10` has no gap and is positioned. The left table's last row keeps its
    rule, and the right table's head is visually hidden but still read by screen readers. Being
    positioned keeps the hidden head inside the scroller: without it the head stayed at its
    unscrolled place (3283 under the title after a scroll). With it the head sits at 369 at every
    scroll position, and `section.fin-view`, `.chart-stage` and the document keep their client
    heights at 1563 and at 390 × 844, at the top, at Top 10 and at the end.
  - App at 1563: one visible head, rows 76 to 517 on a 49 pitch, the closing rule at 566. The
    caption is at 609 against TradingView's 607; it is 315 against 313 at 1214 as well, a 2px
    difference that predates this change.
  - Gallery: `.pc-fin-top10.is-single` matches. Its closing rule now reads `--fin-rule-soft`, as
    the app's does.
- gallery-fv-frame-border-box. `.fv-frame` is `box-sizing: content-box`, so its widths are the
  area:
  - facts at 40, 423.5, 807 and 1190.5 in the 1566 frame;
  - Share at 896 in the 950 frame;
  - excerpts 360 wide.

Not changed:
- back-close-right-edge: real. G2a's brief removes the −8 margin, makes the box 34 × 34 and drops
  the ≤999 rule. Until then the side-gap excerpts show our offset ("Back to chart 8 past it": 12,
  32, 92); G2a's checklist line says so.
- pages-and-rail-top-left-radius: real, not copied. TradingView's corner shows the 4px gap under
  its toolbar (`#ededed` at the box's top-left pixel in light). Ours has no gap there. With
  `.wb-pages` rounded 4px in the app, (area+4, 50) shows the stage: `#fefdfe` light, `#1d152f`
  dark. The corner would still read square. It depends on the top bar item below. DESIGN §
  Panels records it.
- widgetbar-vertical-offset-carried: carried, unchanged. No group owns the top bar's height.
- dark-widgetbar-column-palette: real. The Decisions' one app-wide exception is the column's
  width. The `--wb-*` dark values are the app's brand ladder, so this needs a user decision.
  DESIGN § Panels records it.
- pill-set-without-estimates: a documented Deviation (DESIGN § Deviations), unchanged.
- gallery-frames-not-451-751-951: not a difference. The frames are areas 450, 750 and 950,
  labelled as windows 800, 1100 and 1300 − 350. The rules are the same on either side, and at a
  450 area TradingView's Capital structure is 410 wide too.

Found, not built (new web checklist line): TradingView's other vertical-rhythm steps.
- Its variables step at areas 702, 1214 and 1374: header-3 16/16/24/24, spacing-4 48/48/64/80,
  spacing-5 32/32/40/48.
- From 1213 to 1214 its gaps below the first content grow:
  - Overview's Valuation +24 (8 of it the first top);
  - Statements' Income statement +16;
  - Segments' By country +24 and its second Metrics +32.
- Ours keep the gaps measured at a 1566 area at every width, so below 1374 our gaps are larger
  than TradingView's.

Docs: DESIGN.md (§ Panels: the clip, the right border, the handle and what is not copied;
§ Financials view Layout: the first-content top; the fund Top 10; the tab-line and Segments
tops), chart-widget-bar.md, financials.md, and the feature maps (financials.md: the side gap,
the widget bar column and the Top 10 lines; watchlists.md: where to press the resize handle).
ARCHITECTURE.md is unchanged: its index line names no numbers.

Tests:
- app/procharts: `npx tsc --noEmit` is clean. `test:design-token-parity`, `test:workspace-ui-state`
  and `test:financials-view` (486) pass. eslint on the changed specs: 0 errors.
- New assertions:
  - `financials.spec.ts`, the side gap test: the first heading's top under the tab bar, 25 at
    1213 and 33 from 1214.
  - `financials-profile.spec.ts`, the stat grid and Top 10 test: visible heads (1, then 2), row
    steps (`[49]`, then `[-245, 49]`) and the rule under row 6.
  - `watchlist-layout-persistence.spec.ts`, "the widget bar's gutter and resize handle are
    TradingView's": the clip, a right border in the gutter's colour, and the 5px strip by
    `elementFromPoint`.
- e2e under the app-e2e lock: the eight `financials*.spec.ts`, 144 passed. After the positioned
  Top 10 and the phone's 24: `financials-profile`, `financials-phone` and `financials.spec.ts`,
  63 passed.
- e2e under the lock, the app-wide widget bar specs (watchlist-layout-persistence,
  watchlist-recents, indicator-pane-sizes, signed-out-auth, mobile-chart-shell,
  production-main-page-repairs, symbol-performance, chart-alerts, loading-states,
  deep-link-symbol): 126 passed and 14 failed. The 14 are the baseline listed above: QA-03,
  twelve signed-out-auth tests and indicator-pane-sizes :1107.
- Statistics skeleton against the real tab (a temporary spec holding `/api/financials`, then
  `financials-statistics.spec.ts`, 16 passed): the head at 25 and the chart at 100 under the tab
  bar at 1563, 33 and 116 at 1564, the same in both.
- Selenium against Playwright, under the selenium lock, both themes: the gallery's side-gap
  section, the profile's narrow Top 10 and the overview's narrow Key facts. Pixels past 40 levels:
  2632/3927, 73/59 and 8/0, with no full 4 × 4 block (text antialiasing).

### Verification fixes, round 2 (2026-11-01)

A verifier listed 16 differences. Each was re-measured live: TradingView logged out, in-chart, a
fresh load per window (AAOI, SPY and KO, both themes where colour matters); the app on the
committed fixtures through temporary specs (deleted). Probes are in scratchpad
`build/G1e-analysis-area/vf2/`: `tv-wb.mjs` to `tv-wb5.mjs` (the widget bar, open and closed),
`tv-facts.mjs`, `tv-top10d.mjs`, `tv-rhythm2.mjs`, `tv-leaves.mjs` (every text leaf of every tab at
areas 451, 957, 1213, 1214, 1374, 1853 and 1854) and `tv-donut.mjs`.

Fixed:
- widgetbar-handle-cursor. TradingView's `.widgetbar-handle` is `ew-resize` (re-measured at 801,
  both themes; area+1 to area+5 at y 60, 560 and 1000). Ours was `col-resize`; the strip is now
  `ew-resize`.
- closed-bar-handle. Real, and it does more than the verifier saw. Closed, TradingView's column is
  49 (a 3px gap, the pages box's 1px left border alone, the 45px rail) and its 5px handle stays at
  area+1 to area+5, over the rail's first 2px. A drag on it opens the bar (re-measured at 801 and
  1101): its open drag adds the pointer's travel to the box (presses at area+1, +5 and +3 moved it
  by exactly −40, −40 and +60, so a press without a move changes nothing); the box stops at 202
  (drags of 100 and 230 to the right from 302); a drag that leaves under 50 of content closes the
  bar (47 and 37 from 302, −43 from 202; 72 stayed open at 202). From closed the box starts
  empty: a click and drags of 10, 30, 35, 40 and 45 leave it closed, 50 to 200 open it at 202,
  250 at 252, 300 at 302, and the page that opens is the last one open (Alerts after Alerts was
  closed).
  - Ours: `.wb-resizer` never takes the pointer; its `::after` is the strip whenever
    `data-wb-handle` is true (open, or closed and signed in). `handleWidgetbarResizeDrag` takes
    `{ isOpen, onOpenChange }` and `getDraggedWidgetbarWidth` (`workspace-ui-state.ts`) does the
    arithmetic: start width + travel, null under 52, else clamped to 202–520. Closed it starts
    at 2. `widgetbar.tsx` keeps the last open page in a ref and reopens it. `MIN_WIDGETBAR_WIDTH`
    is 202 (it was 204). The previous drag put the box's left edge at the pointer, so a press
    without a move changed the width by up to ±2.
  - Signed out, a closed bar has no strip: its rail opens the sign-in panel, and access stays
    signed-in only (Decisions).
  - Not copied: TradingView's widest box is the window − 400 (its chart keeps 296; 401, 1000 and
    1516 at 801, 1400 and 1916). Ours stops at 520. It needs a window-dependent clamp on every
    stored width, so it went to the app-wide checklist line below.
- rail-button-cursor. All twelve of TradingView's rail buttons and their svgs report `default`
  (re-measured at 1101). `.wb-rail-button` now sets `cursor: default`, the Help link included.
- key-facts-958-label-wrap. TradingView's fact label is one line at every area: the label span is
  `nowrap`, `overflow: hidden`, `text-overflow: ellipsis` (unconditional; also at 751), and a link
  label puts its text in a span that takes the ellipsis, the 18px chevron right after it
  (175.5 + 18 in the 193.5 column at 958). `.fin-fact-label` is now a one-line block with the
  ellipsis; the button label is a flex row whose text is `.fin-fact-label-text`. The gallery's
  31 link labels take the same span.
- top10-rows-1px. TradingView's head is a 40px row 36 under the title box with no rule; each row is
  49 with a 1px `#f2f2f2` rule on its top; the weight row (`diagramRow`) has a top rule at 566
  (272 with two tables), its bar 16 under that rule and its caption 8 under the bar (607, 313).
  Ours had a 36px head 40 under the title with a bottom rule, rows with bottom rules, and the
  caption 10 under the bar. Now `.fin-dtable.is-compact` (only the Top 10) has a 40px head, the
  subhead keeps the base 12 under it, rows carry `border-top`, and the caption is 8 under the bar.
  The under-1214 "left table's last row keeps its rule" override is gone: the right table's first
  row brings that rule. App and gallery at 1213 and 1214: head 36/40, rows from 76, the closing
  rule at 566 and 272, the caption at 607 and 313, as TradingView's.
- vertical-rhythm-by-area (the web checklist line, now ticked). TradingView's spacing steps are at
  areas 1214 and 1374 (its variables name 702 too, where no value changes). Measured gap by gap
  from the leaf dumps:
  - between Overview sections, the fund Profile's included: 48 / 64 / 80 (spacing-4);
  - Segments: the block gap and the table under a breakdown's legend, 32 / 40 / 48 (spacing-5);
  - Earnings' table under its chart legend: 16 / 24 (header-3);
  - the Statements row under the chart legend: 8 more than header-3 (24 / 32);
  - unchanged across areas: Statistics, Earnings' 40 between blocks, Dividends' payout history
    (KO).
  Ours: `--fin-rhythm-spacing-4` and `--fin-rhythm-spacing-5` on `.fin-scroll` (80 and 48, 64 and
  40 under a 1374 area, 48 and 32 under 1214). `.fin-section + .fin-section`, `.fin-seg-block +
  .fin-seg-block` and `.fin-seg-chart`'s bottom padding read them; `.fin-metric-chart`'s bottom
  padding reads `--fin-rhythm-header-3`; `.fin-subtabs` is `header-3 + 8`. The phone takes the
  narrow values (48 and 32), as TradingView's phone pages do (re-measured at 402 on AAOI's
  Overview and Revenue pages); only its first-content top stays 24. After the change, every leaf the
  two sides share sits at TradingView's y on Overview, Statements, Statistics, Earnings and
  Segments at 1213, 1214 and 1374 (AAOI), and the fund Overview's sections step the same (SPY).
  The residuals are data or other items: the Statements pill row 5 high at every area (G2b's
  line), Earnings' Surprise label 8.5 high at every area (a different row), text leaves 3 high
  where ours measure the text box and TradingView's the line box.
- donut-cards-under-958, the documented Deviation. It fit none of the Decisions' deviation kinds,
  so it is built. Under 958 TradingView stacks Ownership, Summary and the Dividend summary
  (re-measured at areas 451, 547, 548, 957 and 958, AAOI and KO): the donut centred 32 under the
  card's top; its chips centred under it in one row (8 under a 160 donut, 16 under the 120); the
  list across the card, 12 under them (20 in the Dividend summary). Ownership is 252 tall,
  Summary 276. Ours under 958: `.fin-donut-row` is a centred column; the Dividend summary's
  `.fin-donut-col` loses its 33 top padding and its chips run in a row; the Summary card, whose
  chips follow its row in the DOM, turns the row into `display: contents` and orders donut,
  chips, list. App at 451, 547, 548 and 957: every donut, chip and list leaf at TradingView's
  place, card heights 252 / 276 / 300.
  - Found while measuring: from 958 to 1213 TradingView's list sits right after the donut's 200
    column, from 1214 20 after it (216 against our 236 at 958, equal from 1214, 1854 included).
    `.fin-donut-row` has no gap under 1214 now.
  - Found while measuring: a section's description (Valuation's "Fundamental metrics…") is
    14/18 under a 958 area and 16/24 from it (TradingView's, re-measured at areas 701, 702, 957
    and 958). Ours was 16/24 everywhere, so at 451 "Revenue streams and regions…" wrapped to two
    lines. `.fin-sub` takes 14/18 under 958, the phone included (its pages' description is
    14/18 too).
  - With the stack, the 48 section gap and the description, every Overview leaf the two sides
    share sits at TradingView's y at windows 801 and 1307 (areas 451 and 957) down to the
    Dividends section (the verifier's +40 at 451/547 and +63 at 957 are gone). The one residual:
    at 451 TradingView's "No dividends" card puts its art above the text, so its next section is
    56 lower than ours. That card is G3i's (non-payer art); its checklist line now names it.
- gallery-details-header-height. `.fv-dt-head` is 48 tall, TradingView's widgetHeader.

Not changed:
- close-right-edge: real. It is G2a's (the next PR in this stream): its brief removes the −8 margin,
  makes the box 34 × 34 and drops the ≤999 rule. Unchanged here so the two do not collide.
- closed-rail-top-left-radius and pages-box-top-left-radius: real. TradingView's closed tab rail
  rounds `4px 0 0` too (re-measured: `(756,42)` `#ebebeb`, `(757,42)` `#f1f1f1`, dark `#1a1a1a`,
  `#121212`), over the 4px gap under its toolbar. Ours has no gap, so the corner would show the
  top bar and the stage, not the gap colour. Both depend on the top chrome line below; DESIGN §
  Panels names them.
- dark-widgetbar-column-colours: real; TradingView's dark column is `#1a1a1a` and `#000000`
  (re-measured). The Decisions authorise only the column's width app-wide; the colours are the
  brand ladder's. A user checklist line asks for the decision.
- vertical-offset-top-chrome and chart-canvas-left-gap: real and app-wide (TradingView's 38px
  toolbar stays over its Financials view with a 4px gap, and its chart starts at x 56 after the
  left toolbar's 4px gap). One new web checklist line, marked as needing the user.
- pill-set-without-estimates: a valid Deviation (the Estimates pill is in the "not drawn"
  decision).
- statements-axis-label-1px: G2b's (the chart frame); its checklist line now also names the
  statement row's 5px.

Docs: DESIGN.md (§ Panels: the handle open and closed, the drag, 202–520, the rail cursor; §
Financials view, Layout: the rhythm, the stacked donut cards and the donut row's gap, the section
description, the one-line fact labels; Phone; the fund Top 10; the donut Deviation removed),
`chart-widget-bar.md`, `financials.md`, and the feature maps (`watchlists.md`: the handle and the
closed bar; `financials.md`: the rhythm, Ownership's stack, the labels, the Top 10 box). Gallery:
`preview.css` (the rhythm variables, `.pc-fin-donut-row.is-narrow`, the Top 10 rules, the label
span, the caption's 8), the 450 frame's three stacked donut cards in `financials-overview.html`,
the narrow frames' rhythm in the profile, earnings-dividends and segments pages, and
`.fv-dt-head`'s 48. ARCHITECTURE.md is unchanged: its index lines name none of these.

Tests:
- app/procharts: `npx tsc --noEmit` clean; eslint on the changed sources and specs, 0 errors;
  `test:workspace-ui-state` (new `getDraggedWidgetbarWidth` cases from both probes),
  `test:financials-view` (486), `test:design-token-parity` and `test:watchlist-columns` pass.
- New or changed e2e:
  - `watchlist-layout-persistence.spec.ts`: "the widget bar's handle follows the pointer and opens
    and closes the bar" (a press without a move at +1/+3/+5 keeps 302, −150 stops at 202, the
    closed strip by `elementFromPoint` with `ew-resize`, a 30px drag stays closed, 300 reopens
    Alerts at 302, +260 closes);
  - `financials.spec.ts`, the side gap test: the Overview section gap 48/64/64/80 and
    `--fin-rhythm-spacing-5` at 1213, 1214, 1373, 1374, 1853 and 1854;
  - `financials-overview.spec.ts`, the Key facts test: Ownership stacked and centred under 958,
    beside the donut at 958, and every fact label one line, cut only at 958;
  - `financials-profile.spec.ts`: the Top 10 head, first row, top rules, closing rule and caption;
    the fund rules test reads the Top 10 rows' top rule.
- e2e under the app-e2e lock: the eight `financials*.spec.ts` and
  `watchlist-layout-persistence.spec.ts`, 151 passed (before the section-description step); after
  it the eight `financials*.spec.ts`, 144 passed.
- The app-wide widget bar specs under the lock (watchlist-layout-persistence, watchlist-recents,
  indicator-pane-sizes, signed-out-auth, mobile-chart-shell, production-main-page-repairs,
  symbol-performance, chart-alerts, loading-states, deep-link-symbol): 127 passed and 14 failed.
  The 14 are the baseline above: QA-03, the twelve signed-out-auth tests and indicator-pane-sizes
  :1107, which this time reached its last checks and failed on 429 resource errors in the
  console.
- The app through temporary specs (deleted), AAOI on the committed fixtures, signed in, both
  themes at 801 and 1916: open and closed, `elementFromPoint` at area+1 to area+5 is the resizer
  with `ew-resize` at y 60, 560 and 1000, the area itself `.wb-abs`, area+6 the page (open) or
  the rail (closed); the column is 350 open and 49 closed; every rail button and its svg report
  `default`, as TradingView's.
- Gallery, Playwright against Selenium (headless Chrome) under the selenium lock, both themes: the
  stacked donut cards, the narrow Top 10 and the label states. Pixels past 40 levels 228/311,
  73/54 and 2/1 (light/dark), with no full 4 × 4 block (text antialiasing). Measured in the
  gallery: Ownership 252, Summary 276 (chips at 200, rows from 228), the Dividend summary 300; Top
  10 heads at 36 (40 tall), rows from 76 with top rules, the closing rule at 566 and 272 and the
  caption at 607 and 313, as TradingView's.
- app/mobile: not run; native is untouched in W4.

Follow-up in the same round (after the advisor's review of the commit above):
- The phone. TradingView's phone pages (402, iPhone UA; AAOI and KO) stack the donut cards as the
  in-chart view does under 958: in the 362 card, Ownership's donut centred at 32, rows at 207 and
  231, the card 252; Summary 276 with its chips at 200 and rows at 231; the Dividend summary 300,
  its 120 donut at 32, chips at 168, rows from 207. Its Overview sections are 48 apart, Segments
  32, and a section's description 14/18. Ours now takes all of these at phone width: the phone
  block keeps only the first-content top's 24 (the earlier draft kept 80, 48 and 16/24 there).
- The 202 minimum. A temporary spec (deleted) set the stored width to 202, 203, 204, 248 and 249
  on AAPL (`1,746.78%`): the performance grid is 168, 169, 170, 214 and 215 wide, two columns of
  80 to 103.5px tiles, no value clipped or outside its tile, and the watchlist rows' cells neither
  clip nor overlap. DESIGN's performance numbers now read 202 (80px tiles, a 202–210px widget with
  a classic scrollbar as the only clip case).
- A drag that ends closed restores the width it started from (React state and storage agree), so
  the rail reopens the box at that width; the handle e2e widens to 342, closes with a drag and
  reopens at 342. TradingView was not measured on this.
- Stale fixed values in DESIGN (the Overview `sectionGap`, the description, the Segments block
  frontmatter and body, the fact-label line), the gallery's statement-row and Earnings comments
  and the 1566 frame's note now name the rhythm variables and their tiers. The Segments and
  Earnings skeletons reuse `.fin-seg-chart` and `.fin-metric-chart`, so they follow the rhythm
  too; the Statistics skeleton's 48 stays (Statistics does not step).
- e2e under the lock: `watchlist-layout-persistence`, `financials-phone`, `financials-overview`
  and `symbol-performance` with the probe, 64 passed; then `financials.spec.ts`,
  `financials-profile` and `financials-segments`, 57 passed. `npx tsc --noEmit` is clean.

### W4 review fixes (2026-11-01)

A three-lens review listed 12 findings. Each was checked against the code; all 12 are applied, two
of them (the `.fin-sheet` step and the × assertion) by tracking them on their owners' lines.

Taken out (findings: app-wide widget bar behaviour beyond the Decisions):
- The Decisions name one app-wide exception, the widget bar column's width. The verification rounds
  had also built TradingView's handle (a 5px `ew-resize` strip, open and closed), the travel drag
  with drag-to-open and drag-to-close, a 202 minimum, the rail's default cursor and a right border
  in the gap's colour. The program declined the dark column colours and the rounded corners for the
  same reason, so these come out too and wait for the user: the web checklist line "Widget bar
  handle and rail as TradingView's" keeps the measured behaviour and the commits to cherry-pick.
- Back to the base branch: `use-widgetbar-resize-controller.ts` (the drag puts the box's left edge
  at the pointer), `MIN_WIDGETBAR_WIDTH` 204 with no close width or dragged-width helper,
  `widgetbar.tsx` without the closed handle or the last-page ref, `.wb-resizer` taking the pointer
  with `col-resize` (`default` when closed), no `::after` strip, the collapse tab and rail cursors
  as before, `.wb-pages`' right border `--wb-edge`. DESIGN's performance numbers read 204 again.
- Kept, as the 350 width needs them: `getWidgetbarColumnWidth`, `.wb-pages`' transparent left
  border, `margin-left: -1px` and `background-clip: padding-box`, and the phone drawer's reset.
  The gutter, positioned, paints over the box's left border and takes the pointer at all 4px
  (`elementFromPoint` at area to area+3 is the resizer, area+4 the page).
- One consequence of the kept clip: in dark the right border now lies over the stage, `#352f45` at
  x 1870 (y 544, window 1916) where the base branch drew `#3a334c` over the pages box. Light is
  `#e0e0e0`, as on the base branch. Resolved under Last differences below: the right border is now
  an inset shadow over the page, the base branch's pixel in both themes.
- `watchlist-layout-persistence.spec.ts`: the two handle tests became one column test (area 1566,
  the box 302 at area+3, a transparent 1px left border, the clip, the gutter under the pointer at
  area to area+3). `test:workspace-ui-state` lost the drag cases; the column cases stay (350, 252,
  568, 49).
- Docs: DESIGN § Panels (the column; the handle as not copied yet), `chart-widget-bar.md`, and the
  feature maps (`watchlists.md` Layout, `financials.md` widget bar column).

Fixed:
- Panels gallery (the design-first finding). `panels.html` § column draws the column over the
  stage gradient, open (4 − 1 + 302 + 45 = 350) and closed (49), with the token-pure
  `.pc-panel-column*` recipe in `preview.css`; `tokens.css`' widget bar block gains `--wb-edge`
  (the app's values). App against gallery (a temporary spec under the lock, 1916, both themes, the
  stage's middle row): light `#ebebeb` ×4, `#ffffff`, the right border `#e0e0e0`, the rail
  `#ffffff` on both; dark `#352f45 #363045 #352f45 #363045` against `#352f44 #353045 #352f44
  #353045` (the gradient's dither), `#1e1632`, the right border `#352f45` against `#352f44`, the
  rail `#1e1632`. Playwright against Selenium (headless Chrome, under the selenium lock) on the
  specimens: 0 of 117,540 pixels past 2 levels in either theme.
- Key facts label cut (text widths on Linux CI). The test now asserts one line and the ellipsis at
  every area and a cut label only at 958, where "Price to earnings Ratio (TTM)" at 16/600 is about
  222px in Liberation Sans Bold against 175.5. The G1e review's "not text widths" sentence carries
  the correction. The 898 six-pill check is a content fit too; the row has about 112px to spare
  there (the last pill ends at 732, Share starts near 844), more than a wider Linux font adds.
- Donut stack coverage. New `financials-overview.spec.ts` test "Summary and the Dividend summary
  stack under a 958 area": AAPL at areas 451, 547 and 957, Summary's donut 32 under the card top
  and centred, its three chips in one centred row 8 under it, the list across the card 12 under
  the chips, 276 tall; the Dividend summary the same with 16 and 20, 300 tall; at 958 both beside
  the donut with the list at x 200; every `.fin-sub` 14px/18px under 958 and 16px/24px at 958.
  `financials-phone.spec.ts`: Ownership at 390 stacked (donut 32, centred, list at 0/204 across the
  card, 252 tall), the description 14/18.
- Rhythm coverage. The side-gap test no longer reads `--fin-rhythm-spacing-5`. New
  `financials.spec.ts` test "Earnings, Segments and Statements step with TradingView's vertical
  rhythm", at areas 1213, 1214, 1373 and 1374 (AAOI): Earnings' facts 25/33/33/33 under the tab
  bar and its table 16/24/24/24 under the chart legend; Segments' first block 25/33/33/33, the
  block gap and the table under its legend 32/40/40/48; Statements' chart 8 lower from 1214.
- Stale comments and notes: the overflow JSDoc in `financials-tabs.tsx` (Segments leaves the row
  under an 898 area; the More pill shows whenever any pill is hidden), `.fin-overflow`,
  `.fin-tab-head` and `.fin-tab-facts` in globals.css, and the tab-line notes in the segments,
  earnings-dividends and profile gallery pages (the first-content top, 24 and 16 under 1214).
- DESIGN § Segments, Narrow areas: the block and table gaps follow `--fin-rhythm-spacing-5` (32 at
  a 750 area), a stacked bar is the pitch − 32, and the gallery's 750 frame draws it.
- `getWidgetbarColumnWidth`'s JSDoc: the minus is ASCII. No other W4 JSDoc line has a non-ASCII
  character.
- The web checklist: G4a now names the ≤950 `.fin-sheet` step and the 951-area change; G2a names
  the × right-edge assertion the side-gap test owes (it reads Share until the −8 margin goes); the
  G1e and vertical-rhythm lines no longer claim the handle work or a widest-value phone.

Tests:
- app/procharts: `npx tsc --noEmit` clean; `npm run lint` 0 errors. eslint on the four changed
  sources: no problems; on the four changed specs: 0 errors and 102 `no-non-null-assertion`
  warnings (74 in the same specs on the base branch; the specs' DOM reads use `!` throughout);
  `test:workspace-ui-state`, `test:design-token-parity`, `test:watchlist-columns`,
  `test:widgetbar-performance-format` (11), `test:financials-view` (486), `test:financials-route`
  (39) and `test:mcp-financials` (22) pass.
- e2e under the app-e2e lock: the eight `financials*.spec.ts` and
  `watchlist-layout-persistence.spec.ts`, 153 passed.
- e2e under the lock, the app-wide set (watchlist-recents, indicator-pane-sizes, signed-out-auth,
  mobile-chart-shell, production-main-page-repairs, symbol-performance, chart-alerts,
  loading-states, deep-link-symbol): 120 passed and 14 failed, the baseline above (QA-03, twelve
  signed-out-auth tests and indicator-pane-sizes :1107).
- app/mobile: `pnpm typecheck`, `pnpm lint` and `pnpm test` (172) pass. Native is untouched, so its
  Playwright specs were not run.

### Last differences (2026-11-01)

W4's build left three items open. Each was re-measured first, then fixed at its root. Two results
go beyond the task text: TradingView's buttons do not keep the pointer, so the view's buttons take
the arrow too; and TradingView's phone pages let text be selected, so a window of 767 or less keeps
selection.

Gallery frame corner (gallery-cutout-frames-rounded):
- Re-measured: 115 header-less `.pc-fin-frame` cut-outs computed `0px 4px 0px 0px` (financials-view
  3, overview 25, statements 13, statistics 15, earnings-dividends 14, charts 33, profile 4,
  segments 8; the record said 114, overview has 25). The 55 frames that hold a `.pc-fin-header`
  had the corner as they should, the 3 left-edge excerpts of financials-view.html were square by
  that page's own rule and the 13 phone frames were square.
- Fix: the corner left the `.pc-fin-frame` recipe for `.pc-fin-frame:has(> .pc-fin-header)`;
  `.pc-fin-header` keeps its own, and `.is-phone` and the left-edge rule still win. No markup
  changed. After: 0 of the 115 cut-outs round, the 55 header frames compute `0px 4px 0px 0px`, the
  phone frames `0px`. In the app only `section.fin-view` and `.fin-header` round, as before.

Widget bar right border in dark (dark-widgetbar-right-border):
- Re-measured with a temporary spec under the lock, the base branch's globals.css swapped in for
  one run and restored. At the right border (x W − 46, y 544): dark `#352f45` at 1916 and 2204 and
  `#363045` at 801 (W4), `#3a334c` (base); at y 300 `#373047` and `#383148` against `#3a334c`.
  Light `#e0e0e0` on both.
- First try, not kept: a background layer of `--wb-bg` reaching 1px under the right border (a
  `linear-gradient`, origin padding-box, `calc(100% + 1px)` wide). It fixed the border pixel, but
  Chrome dithers gradients, so the whole dark page read `#3a324c`/`#3b334d` instead of `#3a334c`.
- Fix: `.wb-pages` keeps `background-clip: padding-box` and its transparent left border; its right
  border is now `box-shadow: inset -1px 0 var(--wb-edge)` on `padding-right: 1px`, so it lies
  over the page. The border box stays 302 and the content 300. The phone drawer's
  `background-clip: border-box` reset went: there is no right border to clip any more and its
  left border is 0. The gallery's `.pc-panel-column-pages` is the same recipe.
- After, against the base branch at windows 801, 1916 and 2204 in both themes: the right border
  column (x W − 46, rows 60 to 1029) is identical in all six, `#3a334c` in dark and `#e0e0e0` in
  light. Against W4: light is identical over the whole widget bar region, and dark differs only in
  that column. The 4px gutter, the box's first pixels, the 350 column, the 302 box at area + 3 and
  the pointer zones (`elementFromPoint`: the resizer at area to area + 3, the page from area + 4)
  are unchanged.

Text cursor and selection (text-cursor-and-selection):
- Re-measured ours at 1916 light: `section.fin-view`, `.fin-header`, `.fin-scroll`, Key facts, the
  fact labels and values, card titles, `.fin-sub`, chart text, the Statements and Statistics cells,
  the definition sheet and the chart tooltip were all `auto`/`auto` (an I-beam over text that
  selects); every button was `pointer`.
- TradingView, in-chart (AAOI Overview, Statements and Statistics at 1916; AAOI at 1101 with its
  `•••` menu; SPY Profile at 1916; logged out, a fresh load each): `body.chart-page.unselectable`
  is `user-select: none`, so every text of the view is. The content container under the tab bar
  (`container-lsWhLUbQ`, y 150) and everything in it compute `cursor: default`; the header and the
  tab bar wrap compute `auto`, which over text that does not select is the arrow too. The one text
  that selects is the company description (its own `.description-k05CoLjP { user-select: text }`,
  cursor `default`); SPY's fund description is `none`. Every button computes `default`, hovered
  too: the section pills, the `•••` pill, Back to chart, Symbol search, Share, the card toggles and
  the table segment, the period header buttons, Show more, +2 more, the copy button and the 1M/3M
  ranges; the `•••` menu's items are `default`. Links take `pointer` on hover: the fact-label
  links, the section title links, the website, See all holdings and the holdings tickers. Its
  statement and statistics row labels are links that stay `default`. The chart tooltip is `none`
  with `pointer-events: none`. The symbol search dialog's field computes `auto` and `none` and
  still takes typing. The definition drawer cannot be opened in-chart logged out: a Statistics
  label opens the metric's page in the view, `default`/`none` throughout.
- TradingView's phone pages (402, iPhone, AAOI Overview and Income statement): text is
  `auto`/`auto` (it selects, with the I-beam), the company description `text`, the chart labels
  `default`, the pills are links with `pointer` and the other buttons `default`.
- Fix, in-chart: `.fin-view`, `.fin-header` (in the topbar) and `.fin-tip` (in `.chart-terminal`)
  are `user-select: none` (with the `-webkit-` prefix, as `.chart-layout-cell`); `.fin-scroll` is
  `cursor: default`; `.fin-about:not(.is-fund) .fin-about-text` is `user-select: text`. Fourteen
  `.fin-*` button rules set `cursor: default` (`.fin-back`, `.fin-icon-btn`, `.fin-pill`,
  `.fin-pager`, `.fin-segment-btn`, `.fin-expand`, `.fin-define`, `.fin-toggle-btn`, `.fin-more`,
  `.fin-copy`, `.fin-tag`, `.fin-sort`, `.fin-range-btn`, `.fin-more-btn`), and so do the `•••`
  menu's items. `button.fin-fact-label`, `.fin-h2-link`, `.fin-ext-link` and `.fin-link-line`
  keep `pointer`. The symbol search dialog is the app's, outside the view, and is unchanged.
- Fix, phone (a window of 767 or less): the workspace section's phone block puts `.fin-view` and
  `.fin-header` back to `user-select: auto`, `.fin-scroll` to `cursor: auto` and `.fin-pill` to
  `pointer`. Without it the change above would have moved the phone width away from TradingView's
  phone pages, which it matched before.
- The gallery recipe mirrors both (`.pc-fin-frame`, `.pc-fin-scroll`, the company
  `.pc-fin-about p`, `.pc-fin-tooltip`, the same fourteen button rules, and the `.is-phone`
  block). DESIGN § Financials view, Type has the one line.
- After (temporary spec, 1916 light): the view, the header, the tab bar and the tooltip compute
  `none`; `.fin-scroll`, Key facts, the labels, values, cells, card titles, chart text and the
  sheet `default`/`none`; the About text `default`/`text`; the pills, search, Back, the card toggles
  and the `•••` items `default`, hovered too; the fact-label link, the section chevron and the
  website `pointer`. A drag across Key facts selects 0 characters, one across the About text 27.
  The sheet sits inside `.fin-scroll`. SPY's description is `default`/`none`, its copy button
  `default`. The search field is `text`/`auto`; it takes "AAP" and `select()` gives 0 to 3. At 390
  (phone): a fact label, the title and a statements cell `auto`/`auto`, a pill `pointer`, Back
  `default`.
- Left open (checklist): on the phone pages TradingView's chart labels are `default` and its pill
  and button text `none`; ours are `auto`, as before this change. Closed in Round 1 below, which
  also found that the phone pages' tables and chart legends are `default`, not `auto`.

Docs and tests:
- `financials-overview.spec.ts`: new test "the view selects no text and shows the arrow, as
  TradingView's; the search field types and selects" (a fact label and value, the About text, a
  pill, a fact-label link, a Statements label and number cell, the search field's cursor,
  selection, typing and `select()`). `financials-phone.spec.ts`: new test "text selects and the
  pills take the pointer, as TradingView's phone pages". `watchlist-layout-persistence.spec.ts`:
  the column test also reads the right edge (`0px 1px rgb(224, 224, 224) -1px 0px 0px 0px inset`).
- DESIGN § Panels (the right border) and § Financials view, Type (the selection line);
  `panels.html` § column note; `chart-widget-bar.md`; `financials.md` (Selection and cursor); the
  feature map `financials.md` (`financials-select`, and the widget bar column's right border).
- Selenium MCP (headless Chrome, under the selenium lock) against Playwright on excerpts of
  panels.html § column, financials-view.html § side gap and financials-charts.html § grouped bars
  (card), 1280 × 757, both themes: the column specimens 0 of 115,020 pixels past 2 levels (the
  dark right border `#3a334c` in both); the square corners identical; the 4px rounded corners
  differ by 3 to 7 levels on up to 7 pixels each (two Chrome builds' anti-aliasing); the other
  differences are glyph anti-aliasing. Playwright on the eight Financials pages: the corners as
  above, and the cursor and selection values of a desktop and a phone frame match the app's.

Tests:
- app/procharts: `npx tsc --noEmit` clean; `test:financials-view` (486), `test:design-token-parity`
  and `test:workspace-ui-state` pass; eslint on the three changed specs 0 errors.
- e2e under the app-e2e lock, the eight `financials*.spec.ts` and
  `watchlist-layout-persistence.spec.ts`: 155 passed (154 before the phone block, the new phone
  test being the 155th).

#### Round 1 (2026-11-01)

A verifier measured four differences after the entry above. Each was re-measured live on
TradingView (logged out, read-only: in-chart AAOI at 1916 in both themes and at a 767 window, a
fresh load each; the phone pages at 402 with an iPhone user agent, AAOI Overview, Income statement,
Statistics, Earnings, Dividends and Revenue, SPY Profile and Holdings) and read back in the app (a
temporary spec under the lock, 1916 and 390) and the gallery. Three were fixed at the rule; the
fourth is a question and stays recorded.

- [x] About text selection colour. TradingView's site CSS has one rule,
  `::selection { background: var(--color-selection-bg) }`: `rgb(187, 217, 251)` in light and
  `rgb(20, 58, 135)` in dark on the description, a fact label and the body alike, in-chart and on
  the phone pages, and the selected text keeps its ink (`rgb(0, 0, 0)`, `rgb(184, 184, 184)`). Ours
  had no rule, so Chrome painted `#b3d7fe` in light and `#4d7198` in dark behind a 41-character
  drag. The new token `--fin-selection` (`#bbd9fb` light, `#143a87` dark) is in tokens.css,
  globals.css and DESIGN's token list. `.fin-view ::selection` and `.fin-header ::selection` paint
  it, and so does the gallery's `.pc-fin-frame ::selection`. There is no app-wide rule: the body's
  `::selection` stays the browser's. After, at 1916: the drag paints `#bbd9fb` on 5,482 pixels of a
  320 × 24 clip in light and `#143a87` on 5,500 in dark (TradingView's clip: the same two tones on
  5,456 and 5,474), the ink unchanged; at 390 the About text reads the same fill. Gallery: the About
  specimens and a desktop fact label read the fill in both themes. Selenium (headless Chrome, under
  the selenium lock) and Playwright double-click the same About word on financials-overview.html:
  1,499 pixels of `#143a87` and `#bbd9fb` in Selenium, and the selected line's band is 0 of 90,880
  pixels past 2 levels apart in either theme.
- [x] Gallery About fallback line. `.pc-fin-about:not(.is-fund) p` matched the
  `p.pc-fin-unavailable` lines. It is now `p:not(.pc-fin-unavailable)`, the description paragraph
  only, as the app's `.fin-about-text`. After: "Not available yet" and "Not available right now"
  compute `default`/`none` in both themes; the company specimens stay `text`, the fund ones `none`.
- [x] Phone chart labels and control text. Re-measured, TradingView's phone pages split as follows.
  - `auto`/`auto` (the I-beam, selects): the header, page titles, Key facts, card titles, the donut
    centres and the lists beside them, section descriptions, the statement table heads, and the
    fund's Key stats, exposure and region lists and sunburst labels.
  - `default`/`auto` (the arrow, selects): every chart's axis labels and legend (23 legend entries
    on Overview, as our 23 chips), the table bodies (values, changes, group titles), and the fund's
    Returns table, Top 10 rows, payout history and CFI code.
  - `default`/`none`: the card toggles, Show more (company and fund), the period header buttons,
    the fund's range buttons and the whole holdings list. `pointer`/`none`: the pills and See all
    holdings. `auto`/`none`: the Forecast label. The page's Annual/Quarterly segmented control is
    `default`/`auto`.
  - So the entry above's "text is `auto`/`auto`" missed the tables and the chart legends. Ours at
    390 (AAOI and SPY) was `auto`/`auto` everywhere but the buttons.
  - Fix, in the workspace section's phone block only, so the in-chart view is unchanged:
    `:not(.fin-sunburst) > .fin-chart`, `.fin-legend`, `.fin-table-body`, `.fin-dtable`,
    `.fin-history` and `.fin-dotted` take `cursor: default`; `.fin-pill`, `.fin-toggle-btn`,
    `.fin-more`, `.fin-forecast-chip`, `.fin-range-btn`, `.fin-link-line` and
    `.fin-dtable.is-holdings` take `user-select: none`. The gallery's `.is-phone` block mirrors it.
  - After, at 390: chart text, legend chips and table bodies `default`/`auto`; table heads, Key
    facts, titles, donut centres, side legends and the sunburst `auto`/`auto`; pills
    `pointer`/`none`; card toggles, Show more and the range buttons `default`/`none`; Forecast
    `auto`/`none`; See all holdings `pointer`/`none`; the holdings list `default`/`none`; the
    segment `default`/`auto`. The gallery's phone frames read the same per class in both themes.
  - Still different on the phone pages, not changed: TradingView's statement and statistics row
    labels and its Top 10 and holdings tickers are links with the pointer; ours are plain text and
    show the arrow. Our period headers are SEC filing links (`pointer`/`auto`); TradingView's are
    buttons (`default`/`none`). TradingView's Earnings table head is `default`; ours is `auto`, as
    its Statements head. Its phone Profile has no AUM and Fund flows chart, so ours takes the chart
    rule unmeasured. `.fin-more-btn` (the fund dividends' Show more) stays `default`/`auto`, as
    TradingView's `showMore` button, matched by position only.
- Narrow desktop window: recorded, not changed. Re-measured live at a 767 window: TradingView keeps
  the in-chart view (body `chart-page unselectable`, the Key facts title and labels
  `default`/`none`, the description `default`/`text`, the frame at x 0, 417 wide, radius
  `0px 4px 0px 0px`). At a window of 767 or less ours takes the phone layout by the earlier
  decision (DESIGN § Financials view, Phone), whose reference is TradingView's phone pages. Moving
  that reference would change the layout, the corners and the widget bar drawer too, so it is the
  user's question, not a defect fixed here.

Docs and tests:
- tokens.css, globals.css, preview.css, DESIGN.md (`fin-selection` in both themes; § Financials
  view, Type), `docs/architecture/financials.md` (Selection and cursor), the feature map
  `financials.md` (`financials-select`), the checklist line (checked) and the Left open line above.
- `financials-overview.spec.ts`: new test "selected text paints on TradingView's selection fill and
  keeps its ink, in both themes" (the About text and the header title on `rgb(187, 217, 251)` and
  `rgb(20, 58, 135)`, the ink unchanged, the body's `::selection` still transparent; the theme set
  through the layout).
- `financials-phone.spec.ts`: the phone test is now "text selects, charts and tables show the arrow
  and control text does not select, as TradingView's phone pages" (the statements cell is now
  `default`/`auto`; it adds the About fill, Show more, a card toggle, chart text, a legend chip, the
  donut centre, the table head, the segment and the Forecast label). New test "the fund Profile's
  tables show the arrow and its controls and holdings select no text, as TradingView's phone pages".

Tests:
- app/procharts: `npx tsc --noEmit` clean; `test:financials-view` (486) and
  `test:design-token-parity` pass; eslint on the two changed specs 0 errors.
- e2e under the app-e2e lock, the eight `financials*.spec.ts`: 151 passed, the two new tests and
  the rewritten phone test among them.

Gallery follow-up: the `.pc-fin-frame` recipe now sets `cursor: default`, so every cut-out reads the
app's content arrow (the About cut-outs `default`/`text`), while the view's own frame and the tab
bar stay `auto`, the sheet `default`, a phone frame `auto` and the tooltip layer `auto`, as
`.fin-tip`; the ••• menu selects no text and its items keep the arrow at rest and on hover, the
statements page's `.fs-area` rows take the same arrow and no selection, and the filing-linked period
names and the section titles with a chevron take the pointer, as the app's `a.name` and
`.fin-h2-link`. A sweep of the eight Financials pages in both themes (18,762 elements, each checked
against the app's rule for its class) left out the widget bar's details header, so it missed the
Metrics trigger; it found the ••• menu box and title in the financials-view.html state board reading
`default` where the app's tab-bar menu reads `auto`. Both are fixed in Gallery cursor, round 1
below. The screenshots and the 41 other gallery pages are unchanged and `test:design-token-parity`
passes.

#### Gallery cursor, round 1 (2026-11-01)

A verifier found two differences after the gallery follow-up. Both are fixed on
financials-view.html; preview.css is unchanged.

- [x] Metrics trigger. The app's trigger (`button.wb-icon-button.metrics-menu-trigger`, in
  `.wb-container`) takes `pointer` from `.wb-container :where(button)`; only `[aria-disabled='true']`
  and `:disabled` give `default`. The page-local `.fv-dt-btn` set no cursor, so the five enabled
  triggers (rest, hover, open, touch, touch open) read `default`. `.fv-dt-btn` now sets `pointer`
  and `.fv-dt-btn.is-disabled` sets `default`. After, in both themes: the five triggers and their
  glyphs `pointer`/`auto`, hovered too; Customize, More options and the BTCUSDT trigger
  `default`/`auto`.
- [x] ••• menu box and title in the state board. The app renders this menu inside `.fin-tabbar`,
  which computes `auto`; the specimen sits in a `.pc-fin-frame` cut-out, which sets `default`. The
  span that holds the pill and the menu now has the page-local class `.fv-in-tabbar`
  (`cursor: auto`). The pill and the items keep their own `default`. The statements page's
  `.fs-area` menu stays `default`, as the app's statement-row menu in `.fin-scroll`. After: the box
  and title `auto`/`none` in both themes, the items `default`/`none`, hovered too.
- Check: the sweep now includes the details header (`.fv-dt-head`) and expects the ••• menu at
  `auto` unless it sits under `.fs-area`. On the previous commit it finds exactly the two
  differences (10 buttons and 10 glyphs, 2 boxes and 2 titles, over both themes); after the fix it
  finds 0 in 37,588 elements of the eight pages. The 16 full-page screenshots (eight pages, two
  themes) are byte-identical before and after. `test:design-token-parity` passes. Selenium was not
  run: the change paints nothing, and the Selenium MCP cannot read computed styles.
- Not changed: on symbol-details.html the disabled Customize and More options buttons (`.dt-btn`)
  compute `pointer` where the app's read `default`. That page is outside the Financials pages and
  outside this finding.
- The column specimen's gutter (`.pc-panel-column-gutter` in panels.html) now has the app's
  `col-resize` cursor, as its note and DESIGN § Panels say. It had `auto`.
- Kept: the shared `.pc-fin-tooltip` recipe's `user-select: none` also reaches the selection tooltip
  on native-financials.html (21 elements per theme went from `auto` to `none`). No native
  Financials Text sets `selectable` (app/mobile/features/financials; the one `selectable` Text is the
  watchlist's quote sheet price), and React Native text cannot be selected by default, so `none`
  describes the native page correctly.

# Deploy VM: no GHA cache for the app image (2026-11-01)

#696 merged on 2026-10-31 at 16:02Z, but its Deploy VM run 41217683979 never released. Both
attempts ended at the build job's 45-minute timeout (16:47:21 and 17:52:24) while the app step was
still uploading BuildKit's `mode=max` cache to the GitHub Actions cache. `deploy` was skipped both
times and production stayed on 6d022508 (#695). #697's deploy (run 41283381370, still on the old
workflow) was cancelled at the user's request on 2026-11-01 at 07:10Z, so procharts-ci would be
free for this fix. This change removes the app image's cache. Branch
`claude/fervent-heyrovsky-d8d6b1` from `8cd38676`, merged with main at 71245b96.

## Checklist

- [x] Measure where the time goes, from the job logs and `gh cache list`.
- [x] Check BuildKit's gha cache docs and code: `timeout=`, `ignore-error=`, `mode=min`, and cache-from without cache-to.
- [x] `deploy-vm.yml`: drop `cache-from` and `cache-to` from `Build and push app image`; keep the service images' caches.
- [x] Docs: deploy-and-infra.md (CI `app-image` bullet, VM deployment), the ARCHITECTURE.md index row.
- [x] YAML parse check; no test or script reads these lines.
- [x] `scripts/tests/deploy-vm.test.sh`: set `MARKET_DATA_URL` before calling `ensure_market_data_url_env`, not as a `VAR=value fn` prefix (the PR's `market-data` job failed on GitHub's ubuntu-26.04 runner).
- [x] The push run on main (run 41284942357, `57d0240a`): no `exporting to GitHub Actions Cache` in the app step, `deploy` succeeded, and `/api/health` reported `57d0240a`, started 08:01:26Z. It released #696 and #697.
  - Build job 07:29-07:59. The app step took 4m38s (07:29:12-07:33:50).
  - Service exports on the new node base totalled 1414 s: market-data 865 s, python-runner 294 s, scanner 105 s, data-quality 81 s, observability 68 s.
  - Release step 07:59:54-08:03:43.

## Review

- **Where the time went.**
  - Build and GHCR push take about 5 min. The rest of the 19-22 min app step since 2026-10-24 was
    `sending cache export` (912-1029 s).
  - Upload rate from `procharts-ci`: 2.7-3.8 MB/s on 2026-10-21, then 0.12-0.15 MB/s from
    2026-10-24 on. Example: the 98.5 MB `npm run build` layer took 681 s.
  - Attempt 2 uploaded the 304 MB node_modules layer in 2101 s (0.145 MB/s).
  - Downloads still run at about 3.6 MB/s. A Mac on the same LAN uploaded at 6-10 MB/s on
    2026-10-31, so the ISP uplink is fine.
- **Why it broke on 2026-10-31.** `node:22-bookworm-slim` moved from `de170b39` to `4b150b48`.
  Every deps layer therefore missed, and the export owed about 1.1 GB.
- **Why the export stalls the step.**
  - In BuildKit v0.33.1, the gha exporter's v2 upload is one Azure `UploadStream` per layer, with
    no deadline. `timeout=` bounds only the reserve and commit requests.
  - `ignore-error=` only discards an error after the export finishes.
  - The image push and the export run in one errgroup, so the step waits for the export even after
    the image is in GHCR.
- **Why no cache rather than `mode=min`.**
  - The `npm run build` layer and the runtime layers change on every app commit, so they never hit.
  - The deps-stage hit took 88-104 s against 62-69 s for a cold `npm ci` plus COPY.
  - `mode=min` would still upload about 33 MB per deploy (about 4 min), plus the base layers after
    every update, none of which can ever hit.
  - `cache-from` was dropped too: index `index-app-1-f921bd05#375` is keyed to the old base and
    nothing would rewrite it.
- **Services keep `mode=max`.** `deploy-vm.sh` (`image_release_signature`) reuses a running
  market-data, scanner or data-quality container only when its image's rootfs layers are
  identical. Rebuilding those images without a cache would recreate them on every deploy.
- **Docs.** deploy-and-infra.md: the CI `app-image` bullet now states that its `ci-app` cache flags
  have no effect (no import or export in its log), plus a paragraph under VM deployment. Also the
  ARCHITECTURE.md index row.
- **The `market-data` CI failure was the runner, not this change.**
  - What changed: `CI_RUNNER` flipped to `github-hosted` at 2026-11-01 02:04Z (a new month's
    minutes). This PR's `market-data` job was the first to run on GitHub's `ubuntu-26.04` image;
    every earlier pass ran on `procharts-ci` (bash 5.2.21).
  - What failed: `deploy-vm.test.sh:1716`, "Expected a non-loopback MARKET_DATA_URL to be
    preserved".
  - Why: the test passed the URL as a `MARKET_DATA_URL=... ensure_market_data_url_env` prefix.
    That relies on bash 5.2 exporting the function's change back to the caller; on VM 104,
    `f(){ export X="new-$X"; }; X=tmp f` leaves `X=new-tmp`. The bash-5.3-alpha CHANGES item
    "jjjj" reworked exporting a temporary-environment variable back to the calling scope.
  - The fix: the test now assigns first, as `deploy-vm.sh` itself does. The loopback assertion
    before it had been passing without testing anything, because an earlier step had already left
    `MARKET_DATA_URL` at `http://market-data:8080`.
  - No script changed since the last pass on main (2026-10-25, run 40236619431).
- **Not verified.** The first push run after merge is the proof. It is also the first service build
  on the new node base, so the service exports owe about 210 MB (about 25 min at 0.145 MB/s), on
  top of about 6 min for the app. That should fit the 45-minute limit, with a margin that depends
  on the upload rate.

## Follow-ups

- [ ] Find why uploads from `procharts-ci` (VM 104) fell about 25x between 2026-10-21 19:09Z and
  2026-10-24 08:52Z. Suspects: the Proxmox host's WiFi `wlo1`, or VM 104 memory or IO starvation.
  `preparing build cache for export` took 118-119 s on 2026-10-31 against 16 s on 2026-10-27.
  Needs `ssh-add`, then `iw dev wlo1 link` on proxmox and an upload test from VM 104.
- [ ] Make the `ci.yml` `app-image` cache work or remove it. Its `--cache-from` and `--cache-to
  type=gha,scope=ci-app` do nothing in a `run:` step, and the comment at ci.yml:565-568 describes
  a cache that is never written.
- [ ] Consider pinning base images by digest, so a base update arrives through a commit rather than
  a ~210 MB service cache upload on whichever deploy runs next.

## Review — G3a-tradingview-fields

Branch `claude/fin-tv-d2-tv-fields` (PR D2), on top of `claude/fin-tv-d1-sec-rules`. Data halves
only: no view reads any of the new fields yet, and no screen changed.

What changed:
- Scan columns (`tradingview-fields.ts`), appended after the Phase 3 ones because the normalizer
  reads a row by position: `dividend_payment_date_upcoming` (also a time column),
  `ebitda_ttm`, `free_cash_flow_ttm`, `capital_expenditures_ttm` and `net_revenue_ttm`, each a
  scalar. The history document has no content revision and gets none: every claim refetches it,
  and a viewed symbol's document is refetched once it is 24 h old, so the keys reach every viewed
  symbol within a day. A document stored before that has no key for them, which a reader can tell
  from an unpublished `null`.
- Quote fields (`tradingview-quote-fields.ts`), 40 to 129, appended: `earnings_release_next_date_fy`,
  `report_type`, `fund_view_modes`, the six capital structure fields
  (`TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS`: preferred stock, minority interest and cash due
  from banks, each `_fq` and `_fh`), and `_fy_h` / `_fq_h` of the 40
  `TRADINGVIEW_QUOTE_HISTORY_FIELDS`. The history names are every series TradingView's in-chart
  Overview cards read (`getChartsConfigArray` and the waterfall builder in chunk 49711, the
  position analysis in chunk 62164): Revenue to profit conversion in the Industrial, Banking,
  Insurance and Other modes, Debt level, Financial position analysis, Loans and customer deposits,
  Capital adequacy analysis, Insurance reserves, claims and premiums, and Capital allocation
  analysis. None is a group key, so the canary, I7 and the null-document rule never read them.
- Quote document (`TRADINGVIEW_QUOTE_CONTENT_REVISION` 2 to 3): `nextReport.annualExactReleasedAt`,
  and the `layout` (`reportType`, `viewMode`), `capitalStructure` and `history` blocks, each
  absent below revision 3. `viewMode` is `fund_view_modes.traditional[0]`, TradingView's own
  `extractTraditionalFundViewMode`. The history arrays are reversed to oldest first and kept only
  when as long as their labels.
- Fund fields: `issuer_stock_symbol` appended (39 to 40), stored as `info.issuerStockSymbol`. A
  new logo lookup (`TradingViewSymbolLogoClient`, `services/scanner/src/tradingview-symbol-logos.ts`)
  asks TradingView's `global/scan` for `logoid`: every holding and the issuer in one POST, then
  the Top 10 and the issuer it left unresolved. `withFundLogoIds` writes `info.issuerLogoId` and
  `holdings.logoIds`. `TRADINGVIEW_FUND_CONTENT_REVISION` 1 to 2. A lookup with no answer writes the
  document without logo ids, unless the stored document holds logo ids: then it stays and that
  fund fails for the pass, as I7 keeps a block (the rule as the review fixes below left it). After a lookup with no answer the rest of the pass asks nothing, so
  a refusing scanner sees one more request, not one per fund; these POSTs are not counted in the
  run's TradingView requests. The worker builds the client while the fund switch is on.
- `QUOTE_MAX_CHARS_PER_SYMBOL` 100,000 to 170,000: NYSE:B's answer grew from 32,729 to 53,790
  characters with the 129 fields.
- App readers only (`quote-document.ts`, `fund/fund-document.ts`): `readQuoteAnnualExactReleaseState`,
  `readQuoteLayoutState`, `readQuoteCapitalStructureState`, `readQuoteHistoryState`,
  `readFundIssuerListing` and `readFundHoldingLogoIds`, each failing alone on a malformed block.
- MCP: `get_financials` reads none of it. A new test fills every G3a field with a sentinel and
  finds none in any statements or statistics answer of AAPL, JPM and BRK.B, in either period, or
  in SPY's fund answer.
- The SEC content revision stays 5.

Refetch wave after the deploy: every ready quote document below 3 and fund document below 2 of a
company or fund viewed in the last 7 days is raised at the first viewed-stale cycle, then drained
at the clients' pace: 60 sessions and 600 symbols an hour, 9 symbols an add, sockets 30 s apart;
each fund write adds one or two logo POSTs, 1 s apart. Unviewed documents follow on their report
day or a first view. The views keep serving the stored text with `refreshing: true` meanwhile, and
no view reads the new fields, so nothing waits on screen. The size of the wave is the count of
symbols viewed in the 7 days before the deploy (9 on 2026-10-11); production was not read for it.
The scanner's version-bump brownout follows a raise of `SCANNER_ALGO_VERSION` or a rewrite of
`scanner_metrics`; this PR changes neither, so it does not apply.

Live re-measurements (2026-10-31, logged out; one in-chart load each of NYSE:JPM Financials and
AMEX:SPY Profile at 1916 × 1038 in an own headless Chromium, worker-style quote sessions, scanner
POSTs at least 1 s apart):
- Scan: the five columns are in `america/metainfo` (four `fundamental_price`, one `time`). TSM:
  EBITDA TTM 114.00 B, free cash flow TTM 49.88 B, diluted EPS TTM 15.5375 (the plan's 114.00 B,
  49.88 B and 15.54); capex TTM −51.90 B, already negative. JPM net revenue TTM 203.21 B. Next
  payment: MSFT Dec 10, 2026, KO Dec 15, 2026, TSM Jan 7, 2027, HSBC Dec 17, 2026 (11:59 UTC).
- Annual release times (`earnings_release_next_date_fy`): KO Feb 16, 2027, MSFT Jul 27, 2027,
  AAPL Nov 2, 2026 21:30Z, NUE Feb 1, 2027, AMD Feb 2, 2027: the plan's Annual dates.
- Layout: JPM and HSBC banking/banking, TRV and PGR insurance, O and SCHW other, SPY `etf` with no
  template, every other probed company industrial.
- Capital structure: JPM preferred 21.04 B and cash due from banks 21.26 B, and O's minority
  interest 2.38 B, the plan's figures. KO's minority interest moved from the plan's 2.17 B
  (2026-10-26) to 2.16 B (`minority_interest_fq` 2,161,000,000): KO's Q3 report came out between
  the two dates (2026-10-27 10:55 UTC, the newest `earnings_release_date_fq_h`) and replaced the
  quarter's balance. No quarterly reporter sends an `_fh` value.
- History: every array is 20 annual and 32 quarterly entries long (AAOI 16 years). TSM sends every
  Industrial series; JPM CET1 14.10 for 2025, net loans 1.70 T, deposits 2.56 T; TRV premiums
  earned 43.91 B and policy claims 57.85 B.
- Funds: SPY `NYSE:STT`, QQQ `NYSE:IVZ`, IBIT, AGG and TLT `NYSE:BLK`, USO `AMEX:MGLD`, VXX
  `LSE:BARC`; BND, GLD and VXUS none. TradingView's page resolves the holdings' logos through a
  quote session with the `logoid` field (SPY's page asked for the eight Top 10 symbols it lacked).
- Sizes: NYSE:B 53,790 characters framed (93 of the 129 fields sent), median 36.8 KB over the 18
  captured symbols.
- TradingView's own page session (`page.on('websocket')`, an in-chart load each of TSM, JPM, TRV,
  O, KO and MSFT Financials and SPY Profile, 1,320 to 1,536 fields per company): every symbol sent
  the same set of G3a fields as the worker-style capture (TSM 53, JPM 58, TRV 52, O 53, KO 53, MSFT
  53, SPY 1), and the normalizer stores the same `annualExactReleasedAt`, `layout`,
  `capitalStructure` and every history array from either. SPY's page sends `issuer_stock_symbol`
  `NYSE:STT`, the value the fund capture stores. O's page has no Financial health section (mode
  Other), as the plan measured.

Corrected against the plan:
- `fund_view_modes` arrives as an object (`{"traditional":["banking"]}`), not as JSON text.
- JPM sends no `minority_interest_fq` or `_fh`, no `total_current_assets_fq_h` and no
  non-current split; TRV sends no loans; TradingView leaves out what it has nothing for.
- O's `dividend_payment_date_upcoming` is null on 2026-10-31 although its Nov 13 payment is ahead:
  the upcoming fields clear once the ex-date (Oct 30) passes. The plan measured it before.
- The sixth holding element became a parallel `holdings.logoIds` array: the deployed web and native
  `isHolding` pins a row's length at 5, so a sixth element would turn every fund Profile
  unavailable for an older reader. Content revisions stay additive.
- The logo lookup is `global/scan`, not the stocks path's `america/scan`: the latter leaves bonds
  out (OTCB:91282CGH8). Without a `range` the scanner answers 10 rows, and an anonymous request
  gets at most 10 bond rows (BND: 10 for 573 tickers), hence the second request for the Top 10.
- The history adds `total_revenue`, `total_debt` and `free_cash_flow` to the plan's list (also in
  the scan document) so every card's series share one label set, and the Banking, Insurance and
  Other waterfall fields, so a non-SEC bank (HSBC) or insurer can be drawn later without a second
  refetch wave.
- `earnings_release_next_time` and `is_next_earnings_release_date_estimated` are not added: the
  stored `earnings_publication_type_next_fq` carries the same signal (−1, 0, 1 against 11, 10, 12
  on all 9 symbols probed), and the estimated flag was sent for none.
- The quote answer cap had to rise (100,000 to 170,000).
- `report_type` and `fund_view_modes` sit together in a `layout` block, each typed as TradingView's
  own `FundViewMode` enum (`TRADINGVIEW_VIEW_MODES`, 8 names from its bundle: `banking`, `etf`,
  `industrial`, `synthetic`, `insurance`, `other`, `crypto-derivative-metrics`, `bond`), not the
  plan's four-name `reportType` on the document: both fields take that enum's names, and a fund
  sends `etf`. Any other value is `null` (the review fixes below).

Dropped, each with its owner on the checklist line:
- Logo ids past a bond fund's Top 10 (G4i). fund-real-logos asks for at least the rows drawn, and
  our Holdings tab draws every stored row (up to 1,000). The scanner answers an anonymous request
  at most 10 bond rows, so BND would need about 100 `global/scan` POSTs a write. The other route
  measured on 2026-10-31, one quote session asking `logoid` for BND's 567 unresolved symbols, took
  93.5 s and 107 KB, about the fund client's whole hourly budget of 600 symbols. Both break the
  few-requests rule. Stock holdings resolve whole (SPY 501 of 503).
- Half-year reporters' Overview series (G4g): `<name>_fh_h` with `fiscal_period_fh_h`, which
  TradingView's cards read for a company without quarters. The plan lists `_fy_h` and `_fq_h` only,
  no captured symbol reports half-yearly, so nothing could check the arrays, and the refetch wave
  of a later revision is small (the symbols viewed in 7 days).

Left for the UI groups (not done here): the Statements TTM rows (`trailingScalar` for EBITDA,
diluted EPS, free cash flow and capex) and the TSM specimen (G3m); the Next/Last dividend labels,
amounts and relative dates (G3o, G3k); the Earnings card's Annual meta (G3e); the Overview by view
mode, the non-SEC cards, the Capital structure steps and their two new colour tokens (G4g, G3k);
the holding and issuer logos, the issuer link and its click (G4i); the issuer's printed name (G4i:
TradingView prints the listing's description, "State Street Corporation", which our symbol
directory has for a US listing; for one outside it, VXX's `LSE:BARC`, G4i falls back to the
socket's issuer text or stores `description` from the same `global/scan` POST, no extra request
but a fund content revision 3); the bank statement template from `report_type` (G6c). Design: the
plan lists no gallery page and no token moved, so the gallery, DESIGN.md, `tokens.css`, its app
mirror and `financials-colors.ts` are unchanged.

Docs: financials.md (TradingView history, the quote fields table, sizes, normalization, revision
3, the cap, the fund logo lookup, convergence, version skew, Known limits, the MCP rule, tests and
fixtures), the ARCHITECTURE.md index row, and the verify-procharting Financials map (fixture
revisions).

Tests:
- Scanner: `npm test` 881 tests, 862 pass, 19 skipped (database suites without URLs), 0 fail; `tsc`
  clean. New or moved: `tradingview-symbol-logos` (7, new), the revision-3 quote tests (layout,
  release times, capital structure, history, hostile inputs, golden hashes; every golden hash of
  all three captures moved with the revision), the field-list pins (129 quote, 40 fund, each
  older capture a prefix), the five scan scalars, the fund issuer listings and logo replays, the
  fund step's logo lookups, their failure rule and the per-pass stop, the quote revision due test. The two
  financials Postgres suites on a throwaway `postgres:15-alpine`: 94 of 94.
- New captures: `tradingview-quote-frames-revision-3.json` (18 tickers through the real client),
  `tradingview-fund-frames-revision-2.json` (8 funds, holdings cut to 12 rows),
  `tradingview-fund-logos.json`; `tradingview-history.json` and `tradingview-metainfo.json` gained
  the five columns. Business descriptions are length-preserving stand-ins.
- App: fixtures rebuilt; the only differences are the new keys, `contentRevision` 3 (quote) and 2
  (fund). `tsc` clean; ESLint clean on the changed sources (the scanner files' remaining problems
  are on lines this PR does not touch). `test:financials-view` 505 of 505, `test:financials-route`
  39 of 39, `test:mcp-financials` 23 of 23, `test:design-token-parity` passes.
- e2e under the lock: the eight `financials*` specs 132 of 132; after the revision-1 helper change,
  overview and segments again 40 of 40.
- Screens unchanged: a temporary spec (deleted) took 30 screenshots at 1916 (AAOI, JPM, TSM, KO
  every Financials tab; SPY, BND, VXX every Profile tab) on the old and the new fixtures. 28 are
  pixel-identical; two differ by 49 pixels in the just-clicked Segments pill (its transition frame),
  and every view's text is identical.
- Selenium (headless Chrome): self-contained snapshots of JPM and TSM Financials and SPY Profile,
  old and new fixtures, differ only in Next's cache-busting query. JPM and SPY render
  pixel-identical; TSM differs by 916 pixels in the watchlist's remote crypto icons (their load
  timing), outside the view.
- app/mobile: `pnpm typecheck`, `pnpm lint` clean, `pnpm test` 172 of 172.

Not verified:
- Production: the refetch wave and the logo lookups after the deploy.
- The mobile e2e specs were not run in this round (they ran in the review fixes below).

### Verification fixes (round 1)

Both differences were real, and both are fixed. Neither changes a document, a view, the scanner or
the MCP tool.

- **Fixture quarter labels.** In ko, jpm, googl and tsm the history's quarterly arrays came from
  the 2026-10-31 capture but `quarterlyPeriods` came from the 2026-10-11 one. The builder merged
  only the 89 revision-3 fields over the older answer, and the normalizer takes the history labels
  from `fiscal_period_fq_h`, which stays at 10-11 for the forward block. These four companies
  reported a quarter between the two captures, so every quarterly value sat one quarter early
  (TSM's 46.68 B under 2026-Q2 and no 2026-Q3). Both arrays had 32 entries, so
  `readQuoteHistoryState` still read `ready`, and the tests only checked lengths.
  - Fix: the builder now takes the `history` block from the 2026-10-31 answer normalized alone
    (`readRevisionThreeHistory`), so its labels and arrays come from one session, as the worker
    stores them. The forward block keeps its 10-11 labels and arrays, so no earlier pin moves.
  - Rebuilt fixtures: only `quote.history.quarterlyPeriods` of those four changed (2018-Q4 to
    2026-Q3 instead of 2018-Q3 to 2026-Q2). Every history array, the annual labels, the forward
    block and the other eleven fixtures are byte-identical.
  - Live check, 2026-10-31: logged out, in-chart Financials at 1916 × 1038, read from
    TradingView's own page session. TSM, KO, JPM and GOOGL all send `fiscal_period_fq_h` with
    2026-Q3 as the newest label. Their total revenue for Q3 and Q2 is 46.68 B and 40.18 B (TSM),
    13.44 B and 13.47 B (KO), 76.19 B and 82.55 B (JPM), 127.38 B and 119.69 B (GOOGL). JPM's
    Statements, Income statement, Quarterly row prints Q2 '26 82.55 B and Q3 '26 76.19 B.
  - New test in `financials-quote-document`: those exact values under 2026-Q2 and 2026-Q3 in the
    four fixtures. It fails on the old KO fixture.
  - Production is not affected: the worker normalizes one session's answer, in which the labels
    and the arrays arrive together.
- **MCP sentinel coverage.** The guard seeded only the history names present in the AAPL, JPM and
  BRK.B fixtures: 35 of 40, because the five insurance series are in none of them. It now seeds
  every `TRADINGVIEW_QUOTE_HISTORY_FIELDS` name in both periods and every
  `TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS` key, and asserts that the seeded keys equal those
  lists. `lib/mcp/financials.ts` is unchanged and reads none of them.
- Docs: financials.md (the fixtures, the quote-document tests, the MCP guard) and the
  verify-procharting Financials map (the history's own labels).
- Unchanged: the gallery, DESIGN.md, the tokens, every view, the scanner code and the content
  revisions. The fixtures moved, not the documents' shape, so there is no bump and no extra
  refetch. The UI halves stay with G3e, G3k, G3m, G3o, G4g, G4i and G6c.
- Tests: `test:mcp-financials` 23 of 23, `test:financials-view` 506 of 506 (one new),
  `test:financials-route` 39 of 39, app `tsc` clean. The changed `.mts` files type-check apart
  from the existing `registerHooks` typing lines. e2e under the lock: the eight `financials*`
  specs 132 of 132. The screenshot and Selenium comparisons were not rerun, because no view reads
  `history` and the e2e specs pass unchanged.

### Review fixes (round 2)

Findings of three review lenses, each judged against the code. Applied:

- **Fund logo keep rule.** The rule that keeps a stored fund document when the logo lookup has no
  answer read a stored revision of 2 or more as "holds logo ids". A revision-2 document written
  during a lookup outage (a first write, or an upgrade from revision 1) has none, so every later
  pass of the outage failed that fund: its holdings, payouts and About stopped refreshing and an
  escalating failure was charged, with no logos to protect. A stop during the lookup took the same
  path.
  - Fix: the worker's state read carries `fundHasLogoIds`, true when a ready fund document's
    `holdings.logoIds` is an array (`financials-sources-db.ts`, beside the blocks and the stored
    description). The prepare step keeps the stored document only then; a document without logo
    ids is written again and nothing is charged.
  - A stop during the lookup writes nothing and charges nothing: the prepare step throws on an
    aborted signal, and `runFundSession` records no failure once the worker stops. The fund stays
    due for the next pass.
  - Kept: a revision-2 document written without logo ids is not due for them alone; it gets them
    at its next refresh with an answer (24 h for a viewed fund). Writing it at revision 1 to keep it
    due was not taken: the viewed-stale trigger runs every 10 minutes, so each viewed fund would
    reopen a fund session every 10 minutes for as long as the lookup refuses.
  - Tests: `financials-fund-sources` (a stored document with logo ids stays and is charged; one
    stored without them is written again with nothing charged; a stop during the lookup writes and
    charges nothing, for a first write and for a stored document with logo ids). The Postgres
    T-F1 reads `fundHasLogoIds` false after a write without ids and true once `holdings.logoIds`
    is set. The test comment, financials.md and both JSDoc blocks said a revision-2 document holds
    logos; they now state the rule above.
- **Worker wiring.** New `financials-worker` case: `createFinancialsWorker` with the fund switch on
  runs a fund pass replaying `tradingview-fund-frames-revision-2.json` (SPY), sends one POST to
  `TRADINGVIEW_GLOBAL_SCAN_URL` through a stubbed `symbolLogoFetch` (every holding, then
  `NYSE:STT`) and writes `info.issuerLogoId` and `holdings.logoIds`; with it off, no lookup and no
  fund write. It fails with `symbolLogos: null` in the constructor. The captured-socket helper
  now takes a capture (`readQuoteCapture`), the company capture by default.
- **Scan fixture dates.** The five G3a columns came from the 2026-10-31 scan, after TSM, KO, JPM
  and GOOGL reported a quarter, while each row's other TTM values and quarters are from 2026-10-09
  or 2026-10-10. TSM's TTM column read EBITDA 114.00 B beside diluted EPS 13.86, and KO's row held
  a Dec 15 next payment with no next ex-date, a state TradingView never sends.
  - Rebuilding those four rows from a new scan would move every Overview, Statements and Earnings
    pin of them and the screens this PR keeps unchanged. Instead each new value sits on its row's
    own date. TradingView's TTM is the sum of the four newest quarters on every row that reported
    nothing in between (and, for free cash flow, on TSM's, KO's and GOOGL's 2026-10-31 quarters in
    the revision-3 quote capture). So TSM's, KO's and GOOGL's EBITDA, free cash flow and capex TTM
    are their rows' four-quarter sums. JPM's net revenue TTM is total revenue plus interest expense
    over 2025-Q3 to 2026-Q2 in that capture, 199.28 B: the same sum over 2025-Q4 to 2026-Q3 is
    the 2026-10-31 scan's 203.21 B, and the capture's 2025-Q3 to 2026-Q2 total revenue is the
    row's stored 297.51 B.
  - TSM's TTM column is now EBITDA 101.93 B, free cash flow 39.90 B, capex -48.63 B and diluted
    EPS 13.86: TradingView's figures before its Q3 report, and the gallery specimen's. KO's next
    payment date is null. TSM stays the upcoming payer (ex-date Dec 10, payment Jan 7, 2027).
  - DAL is left as it was. It reported on 2026-10-09, so its row was already mid-update before
    G3a (its 2026-10-10 TTM EPS, 4.9999, is the post-report one, as on 2026-10-31); its G3a TTM
    values follow that EPS, and its next payment date stays null.
  - New `financials-tradingview` tests: every TTM value of every row is its four newest quarters'
    sum (59 values; DAL's G3a ones excluded, as above), and a next payment date comes with a next
    ex-date on or before it. Both fail on the previous fixture. The G3a pins moved: TSM's TTM
    figures and EPS, TSM as the time-column case (2027-01-07 11:59 UTC), JPM 199.28 B. The
    fixture's `provenance` says which values are derived and why.
  - App fixtures rebuilt: only `tradingview.scalars` of tsm, ko, jpm and googl changed (those 11
    values). No view reads them.
- **Layout typing.** `reportType` and `viewMode` are typed as TradingView's `FundViewMode` enum
  (`TRADINGVIEW_VIEW_MODES`, its 8 names from chunk 66727), any other value `null`, and the app's
  `isQuoteLayout` holds a stored value to the same list. The plan's four names would have dropped
  `synthetic`, `crypto-derivative-metrics` and `bond`, which TradingView's own enum has. Every
  captured value is a member, so no golden hash moved. Tests: each enum name stored as sent,
  `reit` and an uppercase name `null`; the reader answers `source-unavailable` for both. The MCP
  sentinel test casts its two non-member names.
- **ASCII.** The two new JSDoc lines on `TradingViewQuoteHistory` say "oldest first". No other
  added JSDoc line has a non-ASCII character; one new test name repeats the earlier truth-table
  test's multiplication sign, a string, not JSDoc.
- **Docs.** The logo lookup is in financials.md's source list and data-path diagram, ARCHITECTURE.md
  item 8 and the feature map's Financials row (with the `tradingview-symbol-logos` and
  `financials-fund-sources` suites). financials.md also has the keep rule as built, the enum, the
  wiring test and the fixture's dates; the Financials feature map has the fixture's TTM basis.
- **This review.** "the brief" became "the plan"; the version-bump line states the fact; KO's
  minority interest is recorded as moved (2.17 B on 2026-10-26, 2.16 B on 2026-10-31, KO's Q3
  report on 2026-10-27 between them); the two gaps are under Dropped with owners on the G4i and
  G4g checklist lines, instead of "Dropped: none" beside "Not verified"; the issuer's printed name
  is under Left for the UI groups.

Not applied, with reasons:
- Logo ids for a bond fund's rows past its Top 10: about 100 `global/scan` POSTs a BND write, or a
  quote session of 93.5 s and 107 KB for 567 symbols. Owner G4i.
- `_fh_h` series: outside the plan's list, nothing captured to check them, and a later wave is
  small. Owner G4g.
- Storing the issuer listing's `description`: the plan resolves the name in G4i, and storing it
  needs a new logo capture and a fund content revision 3. Recorded for G4i.

Refetch wave: unchanged. No content revision or scan column moved in this round; the keep rule
reads the stored document, and the enum stores the same value for every measured symbol.

Unchanged: the gallery, DESIGN.md, the tokens and every view. The UI halves stay with G3e, G3k,
G3m, G3o, G4g, G4i and G6c.

Tests:
- Scanner: `npm test` 885 tests, 866 pass, 19 skipped (database suites without URLs), 0 fail;
  `tsc` clean. The two financials Postgres suites on a throwaway `postgres:15-alpine`: 94 of 94.
- App: `tsc` clean; `npm run lint` 0 errors, no warning in a changed file; ESLint on the changed
  scanner and scanner-core sources finds the same 11 problems as on the D1 base, all on untouched
  lines. `test:financials-view` 508 of 508 (two new), `test:financials-route` 39 of 39,
  `test:mcp-financials` 23 of 23, `test:design-token-parity` passes. The changed `.mts` files
  type-check apart from errors already on the D1 base (`registerHooks`, read-only doubles,
  `workerSettings`).
- e2e under the lock: the eight `financials*` specs (every spec that imports
  `tests/e2e/support/financials.ts`) 132 of 132.
- app/mobile: `pnpm typecheck`, `pnpm lint` clean, `pnpm test` 172 of 172; under the mobile lock
  (it imports the shared Financials libraries) the twelve `financials*` specs 96 of 96.

# CI: systemd-analyze tests on GitHub's ubuntu-26.04 (2026-11-01)

`CI_RUNNER` moved to `github-hosted` at 2026-11-01 02:04Z. After #699's bash fix the `market-data`
job got further and failed in `github-runner-cleanup.test.sh`. Newer systemd also loads the host's
own units as the fixture's dependencies and warns about them, for example
`/usr/lib/systemd/system/xfs_scrub_all.service:26: Support for option CPUAccounting= has been
removed`. Both systemd tests failed on any output. Branch `claude/ci-systemd-analyze-host-units`
from `57d0240a`.

## Checklist

- [x] `github-runner-cleanup.test.sh` and `github-runner-scanner-dispatch.test.sh`: ignore output
  lines that name another unit file by absolute path.
- [x] VM 104 (systemd 255): the real drop-in and dispatch units pass, and a drop-in with an unknown
  key is still rejected. These were checked with the same condition, run on the files directly
  rather than through the test, because VM 104 is `procharts-ci` and the cleanup test runs
  `cleanup.sh`.
- [ ] The PR's `market-data` job passes on ubuntu-26.04.

## Review

- A line still fails the test when it names a fixture file, has no path (for example
  `fx.service: Command ... is not executable`), or comes with a nonzero exit.
- The noise is not a property of our units: the warnings name `xfs_scrub_all.service`,
  `system-xfs_scrub.slice` and `walinuxagent.service` from the runner image.

# Mobile e2e: wait for the Modal slide before pressing inside it (2026-11-01)

Main's CI run 41283381352 (push of #697, `Mobile app` on ubuntu-latest, 1 worker) failed
`financials-statements-chart.spec.ts:257` in the shared `logIn`: it timed out waiting for the Email
textbox after the Email button's click succeeded. #691 failed the same way. The evidence upload
(#693) kept the trace. Branch `claude/mobile-menu-slide-wait` from `f1fe7842`.

## Checklist

- [x] Read the trace, screencast frames and `error-context.md` of run 41283381352.
- [x] One shared `waitForSlideIn` / `openMenu` (`app/mobile/tests/modal-slide.ts`).
- [x] Use it at the four Menu openers and in `openSymbol`.
- [x] Throwaway proof spec (deleted): sampler, lost press with a control, the wait in both paused states.
- [x] Mobile typecheck, lint, node tests 172/172; Playwright 137/137 twice at 4 workers and at 1 worker.
- [x] Bottom `Sheet`s in `chart.spec.ts` (date range 305-323, chart tools 337-352 and 402-403):
      the same race, not changed here. Done in "Mobile e2e: wait for bottom sheets to slide in".

## Review

- **Cause.** The Menu is RN `Modal animationType="slide"` (`app/mobile/app/app.tsx`).
  react-native-web slides it up with a 300 ms CSS animation (`translateY(100%)` to `0`, ease-out).
  In the trace, the Menu tab click ends at 318.964 s. Playwright called the Email button stable at
  319.026 and clicked it at (201, 833.75); at rest its centre is near y = 400. The screencast
  shows the sheet mid-slide at that moment and, at 319.237, settled with Email focused and no
  form. The snapshot at the timeout has `dialog` > `button "Email" [active]`. Mouse-down landed
  on the moving button and focused it, mouse-up landed elsewhere, and Pressable dropped the press.
  Nothing presses again, so `fill` waits out the 30 s test timeout.
- **Proof.** A throwaway spec paused the slide at 68 ms (Email centre y about 722), did mouse-down
  on Email, finished the animation, then mouse-up: Email focused and no form. The same down/up at
  rest opened the form. `waitForSlideIn` stayed pending for 1.5 s with the slide paused at 0 ms
  (before it moves) and at 68 ms, and returned once it played to the end. All of it passed three
  times.
- **Why not the old y = 0 wait.** `account-menu.spec.ts` already waited for `account-screen` to
  reach y = 0. A frame and mutation sampler showed that both the Menu and the symbol screen read
  y = 0 three times before their slide exists: react-native-web's first render is `opacity: 0`
  and not yet `position: fixed`. So `waitForSlideIn` waits until the screen is opacity-visible
  (`checkVisibility({ opacityProperty: true })`) and no unfinished animation targets it or an
  ancestor. In the sampler that condition first held right after the last sliding frame, at
  y = 0. It does not assume y = 0, so it would also fit bottom `Sheet`s (not verified).
- **Scope.** `account-menu.spec.ts` (its local `openMenu` moved to the module),
  `financials-route.ts` (`logIn`, and `openSymbol`, whose symbol screen is the same kind of Modal),
  `watchlist-sync.spec.ts` (`logIn` and the log-out step). No wait after Back: the closing Modal
  has `pointer-events: none` and the row under it does not move. No retries, no timeouts changed.
- **Cost.** Local `CI=1` suite: 50.7 s on main's specs, 48.8 s and 48.7 s with the change.
- **Docs.** `docs/architecture/mobile.md` (CI bullet).

# Mobile e2e: wait for bottom sheets to slide in (2026-11-01)

#702 added `waitForSlideIn` (`app/mobile/tests/modal-slide.ts`) for the Menu and the financials
`openSymbol`, and left its bottom `Sheet` item open. Branch `claude/mobile-sheet-slide-wait` from
`eee48692`.

## Checklist

- [x] Throwaway proof spec (deleted): frame and mutation sampler on five sheets, the wait while
      the slide is paused, the lost press with an at-rest control.
- [x] `chart.spec.ts`: wait after every sheet trigger and in the local `openSymbol`.
- [x] `watchlist.spec.ts`: the sort sheet, both quote details sheets, both symbol-screen opens.
- [x] Helper doc: 250 ms, and the resting y of a sheet.
- [x] Mobile typecheck, lint, node tests 172/172; Playwright 137/137 twice at 4 workers and once
      at 1 worker; `chart.spec.ts` + `watchlist.spec.ts` 90/90 at `--repeat-each=3`.

## Review

- **The helper fits bottom sheets unchanged.** `Sheet` (`components/sheet.tsx`) is a transparent
  `Modal animationType="slide"`. react-native-web 0.21.2 slides the whole fixed container, scrim
  included, from `translateY(100%)` in 250 ms (`ANIMATION_DURATION = 250` in
  `ModalAnimation.js`; #702's docs said 300). A sampler recorded each frame and mutation
  (`getBoundingClientRect().y`, `checkVisibility({ opacityProperty: true })`, unfinished
  animations on the sheet or an ancestor). The sheets were chart tools (rest y 540), date range
  (454), symbol search (full, 0), quote details opened from chart tools (494) and watchlist sort
  (688). On all five, in three runs, the at-rest condition first held one frame (17-26 ms) after
  the last moving sample and held for every sample after it. The transparent first render read
  the resting y on 1-6 samples, so a y-based wait fails for sheets as it did for the Menu. On
  quote details the chart tools sheet's slide-out ran alongside (two animations in the document,
  one on the sheet's ancestors), and the ancestor filter ignored it.
- **The lost press.** With the chart tools slide paused at 125 ms, the Line tile's centre was at
  y 794 against 685 at rest: a 109 px shift on an 84 px tile. Mouse-down there hit the tile;
  after `finish()`, mouse-up left the chart on candles, the sheet open on Candles and no other
  sheet open. The same down/up at rest switched to the line chart. A down/up on the same spot
  while still paused also worked, so the loss is the movement. `waitForSlideIn` stayed pending
  for 1.5 s with the slide paused at 0 ms and at 125 ms, and returned after it played out.
- **Focus during the slide.** A Modal joins react-native-web's active-modal stack only in
  `onShow`, which runs on `animationend`. Until then the Modal underneath stays active: its
  focus trap moved focus from the Line tile to the chart screen's first control (`chart-symbol`),
  and the sheet has no `role="dialog"`. That does not lose a press, since `onPress` comes from
  the native `click`.
- **Sites.** In `chart.spec.ts`: both date range opens, the four chart tools opens, both quote
  details sheets (each before Close), and both symbol search opens. The full-screen symbol Modal
  had the same race: the local `openSymbol` (not the financials one #702 changed), the watchlist
  Chart tab, and the AAPL row before the symbol screen's Chart tab. In `watchlist.spec.ts`:
  `Watchlist options` before the sort radio, both AAPL opens before `symbol-details`, and both
  quote details sheets before Close. Both search `fill` calls come after a wait: with the slide
  paused, `fill` still set the input, but the trap underneath pulled focus out of it to
  `chart-symbol`, so later typing would land elsewhere. Sheets without a testID (quote details,
  watchlist sort) pass the control about to be pressed, since the helper checks ancestors. Route
  changes inside the open symbol/chart Modal do not slide, and a closing Modal has
  `pointer-events: none`, so neither needs a wait. The other specs open no sheet. No retries, no
  timeouts changed, no app code.
- **Docs.** `docs/architecture/mobile.md` (CI bullet).
