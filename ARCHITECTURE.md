# ProCharting Architecture

## Scanner extended-hours prices (2026-10-01)

Thirteen TradingView Extended hours filters, which complete the category (17 of 17). Like
#506's fields they ride the 60s fundamentals POST and touch neither `scanner_metrics` nor
`SCANNER_ALGO_VERSION`.

- **Fetched columns.** `FUNDAMENTAL_COLUMNS` grows from 60 to 73, and the source version moves to
  `tradingview-fundamentals-v4`. The new columns are `premarket_close`, `_open`, `_high`, `_low`,
  `_change_abs`, `_change_from_open`, `_change_from_open_abs` and `_gap`, plus
  `postmarket_close`, `_open`, `_high`, `_low` and `_change_abs`.
- **Row props.** They become `premarketPrice`, `premarketOpen`, `premarketHigh`,
  `premarketLow`, `premarketChange`, `premarketChangeFromOpen`,
  `premarketChangeFromOpenPercent`, `premarketGapPercent`, and the five `postmarket*` twins
  (no gap, no change from open). Names follow the regular-session `price` / `change` /
  `changePercent` / `gapPercent` pattern.
- **Not from the lake.** `market_candles` excludes pre- and post-market prints
  (`includePrePost=false`), so these values come only from the scan response, under the
  extended-hours carve-out in `tradingview.ts`.
- **Two untyped lists must agree.** The column→prop map in `tradingview.ts` and
  `FUNDAMENTAL_FIELDS` in `rows.ts` are not typed against `ScannerRow`. A prop missing from either
  one is stored but never screened. `rows.test.mts` now pushes every extended-hours column through
  the normalizer and `loadScannerBaseRows`, and fails when they drift. The app's `scanner.test.mts`
  checks that all 13 fields get the numeric operators. Nothing checks `SCANNER_NUMERIC_FILTER_FIELDS`
  at compile time.
- **When values exist.** Pre-market values are present for about 28% of stocks and frozen from the
  open. Post-market values, the shipped change % and volume included, are null for every stock
  during the regular session (measured 2026-10-01, 10:20 ET), and TradingView's own view shows "—"
  there too. A null is stored as an absent key, so these filters match nothing then; they never
  read zero.
- **UI.** The labels are TradingView's Add filter titles. The four extended-hours percent chips
  (Pre-market change %, Pre-market change from open %, Pre-market gap %, Post-market change %)
  open on the Change % bands, as TradingView's preset data has them. The Extended hours column set
  is TradingView's 13 columns, in its order and with its short titles, and every column sorts. The
  export allowlist gains `gapPercent`, `volumeChangePercent`, `premarketGapPercent`,
  `premarketPrice` and `postmarketPrice`. The view exports 14 columns with Name, under the PDF cap
  of 16. The other ten new fields (open, high, low, the change values) are filter-only, as #506's
  were.
- **Row width.** A fully populated row stores 61 numeric values. On Postgres 17 the storage
  regression still measures HOT 1.0 at the fixture's full width (max row 1,720 B, against 1,504 B
  before). There is room for about 17 more full-width props before rows cross the ~2 KB TOAST
  threshold.
- **Deploy.** The app and the scanner image validate queries with the same scanner-core lists, so
  ship them together. An app that knows the new fields talking to an older scanner gets "not a
  valid scanner query" for any scan that uses one.

## Stock charts open on the current price (2026-09-29)

Opening a stock during the session painted the previous session's close first and moved to the
current price 150-800 ms later. Measured in production: on a reload ZUMZ painted 14.14 (299 cached
bars) at 250 ms and 13.66 at 575 ms; in a fresh browser, 20 of 24 sampled stocks nobody had open
answered `partial=true` with yesterday as the newest bar (`cache: miss`, `refresh: degraded`). Three
defects each produced the jump, so each was fixed where it lives:

- **Browser cache.** The IndexedDB snapshot cache and its memory tier seeded panes on reload and on
  symbol or timeframe switches. They stored only closed bars, so the seed always ended on an earlier
  session. They are removed; see "There is no browser candle cache" under the chart data path.
- **Opening read.** `/api/stocks?partial=true` for a series with no Redis window answered at once
  with the lake's stored rows whenever there were at least `limit` of them. It now waits for the full
  refresh within `STALE_SNAPSHOT_REFRESH_GRACE_MS`, the grace an aged snapshot already had.
- **Claim race.** A lake `refreshTail` read that lost the per-series tail claim re-read the database
  before the owner wrote today's bar, and was served as confirmed. It now waits for the owner.

The inline candle preflight is no longer consumed by the default pane's aborted first request, so
the saved series adopts it on a reload and the correct first paint arrives about 140 ms sooner.
`restoreSavedChartLayout` keeps the bars and view of any pane whose symbol and timeframe the
restore leaves unchanged while it reloads them. It applies the deep-linked symbol to pane 0 itself,
so that comparison is made against the series the pane ends up showing; judged against the layout's
own symbol it could have kept the default pane's BTCUSDT bars under a deep-linked stock. A signed-in device receives a newer layout
saved on another device after its chart has painted, and rebuilding that pane empty blanked the plot
(and, with the cache, repainted yesterday's close) until the reload answered.

The fix spans both images. With only the app deployed, the route's graced wait still receives the
lake's unwaited `deferred` rows. Verification: `tests/e2e/stock-first-paint.spec.ts` samples the
legend every frame through a load, a switch away and back, a reload, and a newer account layout
restoring over the same symbol.

## Migration replays read no candles (2026-09-26)

`infra/supabase/scripts/supabase.sh` replays every pre-market-data migration whenever any of
them changes (one fingerprint per phase). Deploy runs 36252107689 and 36258415739 were cancelled at
their 30-minute limit inside 013's quarantine scan, a statement that took 10-12 s on 2026-09-21. In
run 36262602670 a walk of the primary key in 018, meant as a cheap replacement, took 18 minutes on
the cold cache. So a replay reads no `market_candles` rows at all:

| Migration | Replay behavior |
|---|---|
| 013 | The quarantine CTE runs only while one of the four integrity checks is missing or not validated. Its positivity test predates 026's venue-scoped rule, so every earlier replay moved valid negative commodity and zero bond prints (CL=F 2020-04-20, `^IRX`) into `market_candles_quarantine`. |
| 018 | The revision seed runs only while `market_candle_revisions` is empty; afterwards its triggers record every (venue, interval). |
| 021 | The queue seed runs only while `scanner_metrics` is empty; afterwards the scanner's `enqueueStaleSeries` queues every series without a current snapshot. |
| 037 | The series inventory runs only while `market_series_revisions` is empty; an absent row already reads as the revision 0 it would insert. |
| 023 | The dedupe runs only while 024's unique index is missing or invalid. |
| 026 | A constraint is dropped and re-added only when its definition lacks the widened venues. Re-adding held ACCESS EXCLUSIVE through the whole-lake validation. |

`infra/supabase/tests/market_candles_replay.test.sql` (run by
`scripts/tests/supabase-migrations.test.sh`) replays the migrations over a seeded lake. It requires
zero sequential and zero index scans of `market_candles`, unchanged rows, quarantine and
constraint OIDs, and no second seeding. A new migration that touches `market_candles` must keep that
true.

A replay also runs DDL on tables the live services use, so PostgreSQL can pick the migration as a
deadlock victim (037 on 2026-09-21 and in run 36262602670). `run_supabase_migrations` in
`scripts/deploy-vm.sh` runs a phase again when it fails with `deadlock detected`, up to three
attempts 10 s apart (`PROCHARTS_MIGRATION_DEADLOCK_RETRY_SECONDS`); every file is replayable and
the victim's transaction has rolled back. Any other failure still fails the phase at once.

Each phase's fingerprint also hashes `infra/supabase/scripts/supabase.sh`, so editing that file
replays the post-market-data phase too. Its only file, 025, sweeps the whole lake for intraday
live-quote artifacts and hit its 10-minute statement timeout in run 36265372922, which rolled the
release back. Keep changes out of `supabase.sh` until 025's replay is made cheap.

## VWAP: TradingView parity and a configurable scanner filter (2026-09-26)

The chart's VWAP now follows TradingView's built-in `STD;VWAP` (Pine v6, source saved as
`design/qa/2026-09-26-vwap/tv-vwap-builtin.pine`): Hide on 1D or Above, Anchor Period (Session,
Week, Month, Quarter, Year, Decade, Century, Earnings, Dividends, Splits), Source, Offset, Bands
Calculation Mode, three bands, Timeframe and Wait for timeframe closes. Before this it had one
line, a Source select and a UTC-day reset. `/scanner` gained a VWAP filter with the anchor and
band settings. One engine serves both.

**Engine** (`packages/scanner-core/src/vwap.ts`, no runtime imports outside the package):

- **Anchors in exchange time.** `resolveExchangeDays` dates each bar in the exchange's zone through
  one cached `Intl.DateTimeFormat` per zone, with the offset cached per 15-minute bucket; UTC
  zones skip Intl and no zone means UTC. `getCalendarPeriodKey` keys Session by day, Week by its
  Monday, and Month/Quarter/Year by calendar. `markPeriodStarts` is Pine's `isNewPeriod`: the
  first bar opens a calendar period; Decade and Century reset only when the year changes into a
  multiple of 10 or 100; an event anchor opens a period on the first bar whose close date reaches
  the next pending event, so a weekend or holiday event lands on the next bar and several events
  between two bars open one period. The first bar never opens an event period, and with no event
  dates the VWAP never resets, as Pine does for a symbol without events.
- **Pine's accumulation order and literal band form.** `sumSquaredPriceVolume += price * price *
  volume`, left to right. Bands are `basis = (vwap + stdev * 1) - vwap` (Standard Deviation) or
  `vwap * 0.01` (Percentage), then `vwap ± basis * multiplier` (`calculateVwapBand`). Both are
  load-bearing: against TradingView's output on 300 NVDA daily bars, `volume * price * price`
  missed 45 band values (by up to 2.7e-6) and the plain `vwap ± stdev * multiplier` band missed 32
  to 642 values per anchor. The forms kept match bit for bit.
- **Calculation timeframe.** `getCalculationTimeframeStatus` returns `chart`, `available`,
  `not-above-chart`, `not-nesting` or `unsupported`. Only nesting pairs aggregate: an intraday
  target must be a whole multiple of the chart's length, a day must divide evenly by it, 1d builds
  1w and 1M, and 8h→12h and 1w→1M are refused because a chart bar would straddle two calculation
  bars. `aggregateTimeframeCandles` takes the venue's bucket rule as data (`CandleBucketRule
  { timeZone, sessionOpenMinutes }`): crypto uses UTC floors; US stocks count 1h from 09:30 and
  take 4h-12h as UTC floors of that session hour, as `app/api/stocks/_lib.ts` and market-data
  build native bars. It also receives the chart timeframe, so native 4h/8h bars, already keyed at
  UTC floors, are floored directly instead of being re-read as session hours.
- **No lookahead.** `mapTimeframeSeries` is `request.security` with `lookahead_off`: a bucket's
  value sits on its last chart bar; before it the bar is empty with Wait on and holds the previous
  bucket's value with Wait off. The final chart bar always shows its own, possibly forming,
  bucket: the buckets are built from the chart's own bars, and without an exchange calendar a
  Friday bar cannot know it closes its week.
- **Offset sign.** `shiftSeries` is Pine's plot `offset`: a positive count shifts right into the
  future (the series grows by that count), a negative count shifts left and leaves the last bars
  empty. Clamped to ±500 (`VWAP_MAX_PLOT_OFFSET`).
- **Hide on 1D or Above** is judged on the calculation timeframe when one applies, otherwise on
  the chart's (`timeframe.isdwm` inside the script's context). The seven series come back empty,
  so the legend shows blank values rather than "No data".
- **Weekly and monthly close dates.** Native 1w/1M bars are keyed at their period's open. For
  event anchors `resolveBarCloseDays` gives a weekly bar its Friday and a monthly bar the last
  weekday of its month (`VwapBarPeriod`), so a release inside the period restarts the bar whose
  week or month holds it rather than the next bar. The oracle has Earnings on 1D only; the 1W/1M
  event reset is not checked against TradingView. Aggregated buckets carry their own
  `bucketCloseDays`.
- **Shared helpers.** `vwap-snapshot.ts` uses the same `calculateAnchoredVwap`,
  `getCalendarPeriodKey`, `markPeriodStarts`, `resolveBarCloseDays` and `resolveExchangeDays`, so
  chart and scanner agree on every date and every restart.
- **Settings shape.** `IndicatorSettings` gains flat, independently optional fields
  (`vwapAnchor`, `vwapBandsMode`, `isVwapBand{1,2,3}Enabled`, `vwapBand{1,2,3}Multiplier`,
  `plotOffset`, `calculationTimeframe`, `shouldWaitForTimeframeCloses`, `isHiddenOnDailyPlus`,
  `plotColors`), because edits shallow-merge and a reset stores `{}`. `resolveVwapSettings` fills
  each from `VWAP_DEFAULT_SETTINGS` and replaces unknown values with the default.
  `IndicatorComputedSeries` gains `plotOffset`. `hlcc4`, `(H + L + C + C)/4`, joins
  `IndicatorSource` for every indicator. `indicators.ts` and `vwap.ts` import each other's types
  only; the cycle disappears at runtime.

**TradingView oracle.** `app/procharts/tests/fixtures/tradingview-vwap-nvda-1d.json` holds
TradingView's own study output on NVDA 1D for 13 settings combinations (Session, Week, Month,
Quarter, Year, Decade, Percentage, Offset 5, Earnings, Dividends, Hide, 1W with and without
waiting). `tests/vwap-tradingview.test.mts` (`npm run test:vwap`) compares all seven columns with
`===` from each variant's first period boundary inside the window and finds no mismatch. Decade is
compared by behaviour only, because TradingView's history reached further back than the fixture.
The file also covers calendar edges (Monday week across New Year, quarter/decade/century
boundaries, Tokyo midnight keys, New York DST), US and crypto bucket rules (including native
4h→8h/12h in summer and winter and the Memorial Day week), nesting, offset sign and the
weekly/monthly close-date rule.

**Chart integration** (`lib/indicators.ts`, `chart-workspace.tsx`):

- `VWAP_PLOTS` defines seven lines at fixed indexes (VWAP, Upper/Lower Band #1-#3) and
  `VWAP_FILLS` three fills. A switched-off band keeps its index with `hidden: true`, as TradingView
  keeps the plot with display none, so alert sources and fills keep pointing at the same plot; the
  legend, Data window, line probe, autoscale and alerts skip hidden lines. A fill is dropped with
  its band or its Style checkbox.
- Lines join across empty bars (`connectNulls` unless the style ends in `-breaks`), which is
  Pine's `plot.style_line`. Fills are not carried over gaps: `drawIndicatorFills` ends the run on
  every empty bar, because Pine's `fill()` defaults `fillgaps` to false. With a Timeframe waiting
  for closes only bucket closes hold values, so there is no fill.
- `getVwapPlotColor`: the VWAP line keeps the `color` slot older layouts stored it in; bands and
  fills read `plotColors[key]`, defaulting to TradingView's colours with fills at 5% opacity. A new
  fill hue keeps 5%.
- Style rows persist each plot's visibility, line style and price line in `lineVisibility`,
  `lineStyles` and `linePriceLines`, as SNR's do (`hasPersistedPlotStyles` in
  `indicator-settings-fields.tsx`); other indicators' row checkboxes stay dialog-local. The Style
  tab lists only the enabled bands' rows.
- Legend: the title is `VWAP` and the inputs are the anchor label (`getIndicatorLegendSuffix`), so
  a default study still reads `VWAP Session` and its alert source id stays `VWAP Session · VWAP`;
  another anchor changes the id, as an SMA period does. `getIndicatorLegendTitle` appends the
  calculation timeframe (`VWAP · 1W`) only when the values come from it: status `available`, or the
  chart's own timeframe selected. A timeframe the chart can no longer build (the chart moved above
  it) computes on the chart's bars and keeps the plain title. The pane legend passes the pane's
  timeframe; the Object tree and Data window pass the active one.
- With no crosshair, the legend, Data window and alerts read `getIndicatorComputedValueIndex`
  (`candleIndex + plotOffset`): the latest computed value, as TradingView's legend shows it with an
  Offset. A hovered bar shows the value drawn on it (`getPaneLegendSnapshot` reports
  `isHoveringBar`). Alerts compare each bar's price with the value computed on that bar, since
  Pine's offset only moves the plot.
- `singleton` is removed: several VWAPs can be charted (a Session and a Year). Saved layouts
  naming the legacy `vwap-session` id still resolve.
- `IndicatorSeriesContext` gains `timeZone` (`getSymbolExchangeTimeZone`), `sessionOpenMinutes`
  (`getSymbolSessionOpenMinutes`: 570 for stocks and indices; none for forex, commodities and
  bonds, whose trading day opens the evening before) and `vwapEventDates`. The event dates are
  part of the pane series cache identity.
- No extra warmup (`indicator-warmup.ts`): the first period opens at the first loaded bar, as on
  TradingView, and its values change as history paging prepends bars.

**Settings dialog.** `features/chart/components/vwap-settings-inputs.tsx` renders the Inputs tab
in TradingView's order and wording, with a third 24px column for info buttons
(`settings-info-tip.tsx`, a fixed-layer tooltip re-placed on scroll and resize). Timeframe lists
Chart and the chart timeframes; disabled runs sit under an `optgroup` naming the reason (`Below the
chart's 1D timeframe`, `Not built from whole 8H bars`), and the chart's own timeframe stays
selectable with the Chart result. The dialog moves up instead of scrolling: `.indicator-settings-backdrop`
is a column whose `::before` spacer (`flex: 0 1 clamp(112px, 28.5vh, 288px)`) shrinks, so a
dialog that fits opens where it always did and a taller one climbs; only a dialog taller than the
viewport scrolls its body. The 715px cap is gone. Gallery:
`design/gallery/components/dialogs.html#vwap-settings`.

**Corporate events for the event anchors.**

- `GET /api/stocks/events?symbol=` (`app/api/stocks/events/route.ts`) answers
  `{ symbol, timeZone, earnings, dividends, splits, unavailable? }`: ascending, de-duplicated
  `YYYY-MM-DD` dates in the venue's exchange clock (`VENUE_TIME_ZONE`), the clock the engine dates
  bars in. `symbol` is the chart's prefixed key (`STOCK:NVDA`) or a bare Yahoo ticker. Only the
  `stocks` venue has events; other venues get empty lists with no upstream call. 400 for an
  unusable symbol; 502 only when every list failed with nothing cached. Requests pass
  `admitAnonymousRequest` (group `stock-events`, 100 per minute per IP; an unknown address is
  admitted).
- `app/api/stocks/stock-events.ts` (`server-only`) loads them. Dividends and splits come from
  Yahoo's chart API over daily bars with `period1` = 1900-01-01, `period2` = now,
  `events=div,splits`. `range=max` coarsens the bars and drops events without saying so (KO's
  dividends stopped in 2003), and bars wider than a day merge events. Each entry's `date` field is
  read, not the map key (a bar start). A dot key that answers 404 is retried in Yahoo's spelling
  (`yahooDotSuffixAlternative` in `app/api/stocks/_lib.ts`): `BRK.B` as `BRK-B`, the unit `AAC.U`
  as `AAC-UN`. The SEC lookup still uses the hyphen form (`BRK-B`, `AAC-U`).
- Earnings come from SEC EDGAR 8-K filings carrying Item 2.02 (Results of Operations). The CIK is
  found by exact ticker on `efts.sec.gov/LATEST/search-index`; filings come from
  `data.sec.gov/submissions` plus at most five archive pages back to 2004-08-23, when Item 2.02
  took effect. Form `8-K` exactly (not `8-K/A`) and item `2.02` exactly. The date is the filing's
  `reportDate` when its only items are 2.02 and 9.01 (the exhibit list) and `reportDate` is not
  after `filingDate`; otherwise `filingDate`, because with other items `reportDate` is the
  earliest, possibly unrelated, event. The acceptance time is not used: it dates evening-before
  filers (PepsiCo, Duke, Danaher) a day early and late filers (Berkshire's Saturday releases) days
  late. NVDA's last five dates equal TradingView's reset bars.
- Events after today on the exchange clock are skipped.
- Caching and freshness: each upstream is cached on its own, so one failing leaves the other's
  list intact. An in-process map sits in front of `redisJsonCache` (`CACHE_VERSION` `v2`) and
  concurrent requests share one upstream call. A list is fresh for one hour
  (`STOCK_EVENTS_FRESH_MS`; five minutes when an archive page failed), an expired list is served
  stale for up to seven days while its upstream fails, and a failed upstream is left alone for
  60 s. SEC requests are spaced 150 ms apart per process and fail after a 15 s wait.
- Partial answers: a list that could not be read is named in `unavailable` and sent empty, never
  passed off as "no events". The route sets `s-maxage` to the remaining freshness with
  `stale-while-revalidate=60`, and `no-store` for a partial or stale answer.
- `SEC_EDGAR_USER_AGENT` sets the SEC User-Agent (default `ProCharting/1.0`). Production should set
  it to `<App name> <contact email>`: `www.sec.gov` refuses requests without a contact, while
  `data.sec.gov` and `efts.sec.gov` accept the default. On the VM it goes in
  `/etc/procharts/app.env`; on Kubernetes in `procharting-app-secrets`.
- Client: `features/chart/lib/use-vwap-event-dates.ts`. `ChartWorkspace` asks only for `stocks`
  panes with a visible VWAP on an event anchor. `syncVwapEventDates` keeps a `complete` and a
  `latest` cache per symbol. A partial answer is used at once but asked again; failed or partial
  symbols retry after 90 s, 3, 6 and 12 min (the first clears the route's 60 s backoff); a complete
  answer is asked again after an hour (`VWAP_EVENT_DATES_REFRESH_MS`), so an 8-K filed after the
  chart opened reaches it. A partial refresh never replaces complete dates, unchanged dates keep
  their object so the panes do not recompute, and a request cancelled by a change of the requested
  set is asked again at once.

**Scanner.**

- **Key grammar** (`packages/scanner-core/src/vwap-snapshot.ts`, called by the snapshot worker on
  the whole tail it already reads). Only (H + L + C)/3 is stored. The bare `VWAP` key is unchanged
  (`calculateVwapValues`, UTC-day sessions, written by `computeSeriesMetrics`) and is the Session
  average. The writer adds `VWAP.sd` (Session deviation), `VWAP@<W|M|Q|Y|10Y|100Y|E>` and
  `VWAP.sd@<…>`, each with a `[1]` previous-bar value; `|` and `[` belong to the column grammar
  (`parseTechnicalColumn`), `@` does not. Bands are not stored: `calculateVwapBand` builds them at
  evaluation time from the average and deviation, for any mode and multiplier. On the lake's
  regular-session intraday bars the UTC day and the New York day are the same session, so the
  bare average and `VWAP.sd` describe one session.
- **`VWAPOK`** is written on every row the writer ran on, whether or not any anchor was reachable,
  so a scan can tell "computed, out of reach" from "not rebuilt yet".
- **Honest absence.** An anchor's value is written only when its period start is inside the tail
  (index 1 or later) or the tail is the whole history; current and previous bar are checked
  separately. `isCompleteVwapHistory` (`services/scanner/src/snapshot-worker.ts`): 1d is complete
  (the stored daily series is taken as the listing's history, as All-time high/low take it);
  intraday never is (provider retention); 1w/1M only when the read returned fewer bars than its
  limit and its first bar's New York week or month is the period of the symbol's first daily bar
  (`selectFirstDailyCandleTimes` in `db.ts`, one primary-key probe per symbol, 1w/1M batches
  only). A short read alone proves nothing: market-data backfills 1w/1M in five-year windows, and
  AAPL's 1w series from 2016 stored a Century VWAP six times the daily one. The rule is "same
  period", not "precedes", because of ^GSPC on the local lake: 1w from April 2025, 1d five bars
  from August 2026, which shows the daily series is not the whole history either.
- **Earnings.** `selectLatestEarningsTimes` reads `scanner_fundamentals.earnings_date` once per
  batch, stocks only. The report bar is the first bar whose close date reaches the release's New
  York date (`barPeriod` gives weekly and monthly bars their close dates). Only the latest release
  is known, so on the report bar the previous-bar value is left out rather than accumulated across
  the report. A new release reaches the snapshot on the symbol's next candle change.
- **Version.** These keys shipped as `scanner-v12`, with v11 compatible (the current version is
  `scanner-v13`, which moved the performance columns). v12 and v13 are in both
  `SCANNER_ACCURATE_EXTREME_VERSIONS` and `SCANNER_ACCURATE_CANDLESTICK_VERSIONS`; missing from the
  second, every candlestick filter would stop matching on rebuilt rows.
- **Query** (`query.ts`). `ScannerFieldFilter.vwapOptions { anchor, bandsMode, bandMultiplier }`
  and `line` `vwap | upper | lower`, with `vwap` first so a chip without a line keeps screening the
  average. `parseScannerVwapOptions` rejects unknown keys, bad types, negative multipliers and
  Dividends/Splits (absent from `SCANNER_VWAP_ANCHORS`); the multiplier is any finite number from
  0. Absent options mean the defaults, and `isScannerFieldFilter` checks them only when present,
  so saved chips from before stay valid. The deviation column is requested only for a Standard
  Deviation band. Identity carries the anchor in the column (`VWAP@Y`) and, for a band,
  `upper@stdev*2`; a chip on the Session average keeps the bare identity. A VWAP target is still
  the bare Session VWAP.
- **Readiness** (`services/scanner/src/scan.ts`). A filter reading a new key also loads
  `VWAPOK|<tf>` (`scannerVwapReadyColumn`; null for bare-key chips). Rows without the marker are
  counted in a candidate pass that leaves those VWAP chips out, otherwise the waiting rows would be
  the ones filtered away and the count would read zero. Interactive scans warn `Anchored VWAP
  values are being calculated for N of M candidates…` and mark coverage incomplete; strict scans
  refuse. A computed row with no value gets one permanent warning per chip, and Earnings on
  indices its own sentence. `services/data-quality/src/scanner-audit.ts` checks `VWAPOK` on every
  interval.
- **MCP.** `scan_market` passes `vwapOptions` through to `isScannerFieldFilter` and documents it in
  the tool's schema and description.
- **Editor** (`features/scanner/lib/scanner-vwap-editor.ts`, `ScannerClient.tsx`). Eight presets
  worded from the price's side and stored as the plot against price (Price above VWAP is `lt`,
  Price crosses up VWAP is `crossesDown`), then Manual setup with a Plot select. The VWAP settings
  disclosure holds Anchor Period (Dividends and Splits disabled, Earnings only while stocks are
  selected), Source stated as (H + L + C)/3, Bands Calculation Mode and Bands Multiplier (dimmed
  while Plot is VWAP), a Defaults/Custom badge and Reset defaults. Chips read `VWAP Year upper ×2
  1D below price`. Default settings are not stored, so such chips keep the bare shape. A new
  filter is seeded from the chart's VWAP by `lib/chart-vwap-settings.ts` (`readChartVwapOptions`:
  the active pane's first VWAP in this browser's layout cache; Dividends and Splits fall back to
  Session). Gallery: `design/gallery/components/scanner-vwap-editor.html`.

**Known limitations.**

- Other indicators' outputs as Source are not offered; the eight price sources are.
- Decade and Century assume the stored daily history is complete, as All-time high/low do. A
  symbol whose daily series starts late gets Decade and Century values from that start.
- Non-US indices (^N225, ^HSI) use New York dates on the chart and in the scanner.
- SEC earnings dates are wrong or missing for a few filers: non-quarterly Item 2.02 filings
  (delivery reports), filers whose `reportDate` is wrong, 6-K foreign issuers (no dates),
  releases before 2004-08-23, and frequent filers whose five archive pages reach back only about
  18 months.
- Tick and second timeframes do not exist here, and timeframes below the chart's are not
  available.
- The scanner's Source is fixed to (H + L + C)/3, and the Dividends and Splits anchors are not
  available there: the lake holds no dividend or split history.
- On a short intraday load the first anchored period is partial until older history loads, as on
  TradingView with limited history.

## Market breadth symbols (2026-09-26)

TradingView's breadth symbols chart as `INDEX:S5FI` and siblings: the share of an index's
constituents above their own 5/20/50/100/150/200-day SMA (`FD`, `TW`, `FI`, `OH`, `OF`, `TH`) for
the S&P 500, 400, 600 and 100, the Nasdaq 100, the four Dow averages, the Russell 1000, 2000 and
3000, and all US stocks (`S5`, `S4`, `S6`, `S1`, `ND`, `DI`, `DT`, `DU`, `DC`, `R1`, `R2`, `R3`,
`MM`), 78 symbols. Yahoo does not carry these series, so they are computed from the daily candles
the lake already stores. The remaining TradingView statistics symbols are open items in `todo.md`
(Market breadth); the 2026-09-26 audit that listed them is `git show baca2e76:chartsgap.md`.

- **Catalog.** `lib/market-breadth.ts` holds the symbols, their TradingView names (Barchart's
  abbreviated Dow labels included; `MM` reads "Percent of Stocks Above N-Day Average"), each
  index's full name and the `INDEX:` parsing. Its universe ids are the lake's
  `BREADTH_UNIVERSES` keys. Search rows carry popularity −1 and the full name as a tag, so a real
  index outranks a breadth row that matches a query the same way and "Dow Jones" still reaches
  "Dow Indu". Name matching folds `-` into a space (`symbol-search-ranking.ts`), so "Nasdaq 100"
  finds Yahoo's "NASDAQ-100" before the ND rows. `DCTH` is also a listed stock, so a watchlist
  upload never resolves a bare ticker to a breadth row (`resolveWatchlistImportSymbols`); breadth
  needs its `INDEX:` symbol there. The chart venue `breadth` shares the `INDEX:` prefix with Yahoo
  indices; `getSymbolVenue` checks the breadth tickers first, so `INDEX:^MID` stays an index.
- **Chart.** `breadth` is a derived venue, like a ratio expression (`isDerivedVenue`): no quote
  poll, ticker socket, SSE stream or asset-details request, and its HTTP response is the whole
  feed, so the opening load replaces the series suffix and marks the pane live once confirmed.
  Unlike expressions it pages history with `endTime`. Its request ceiling is the non-Yahoo 1,000
  bars. The watchlist details treat it as an index.
- **Constituents.** `screenBreadthConstituents` in `lib/backtesterScreen.ts`, separate from the
  backtester's `screenUniverse`. Index universes are TradingView symbolset lists (`SYML:SP;SPX`,
  `SYML:NASDAQ;NDX`, `SYML:DJ;DJI|DJT|DJU|DJA`, `SYML:TVC;RUI`, `SYML:TVC;RUT`), each fetched on
  its own and unioned. TradingView and Yahoo return no list for the S&P 400, 600 and 100
  (`SYML:SP;MID|SP600|OEX` answer 0 rows), so those read the latest holdings file of the iShares
  ETF that replicates each (IJH, IJR, OEF: `ishares.com/us/products/<id>/<slug>/latest-holdings.csv`,
  then BlackRock's `get-fund-document` API). Both answer a 200 HTML page for a stale URL, so the
  body decides: line 1 must be the fund's name, columns are found by header, members are the
  `Asset Class` Equity rows less warrants (swaps kept; cash, futures, money-market and collateral
  codes look like tickers), `BRK B` becomes `BRK-B`, and fewer than 360 / 540 / 90 names fails. `R3` is `RUI` plus `RUT`, the Russell 3000
  by construction; the backtester keeps `SYML:TVC;RUA`. `MM` is one `america` filter scan: `type`
  stock, `typespecs` common, exchange NYSE/NASDAQ/AMEX, `is_primary`, close above $2. A screen
  fails when any symbolset is empty or TradingView's `totalCount` exceeds the rows returned (range
  8,000), so a broken `RUI` cannot turn `R3` into `R2`. 10-minute cache with stale fallback.
- **Route.** `GET /api/breadth?symbol=S5FI&interval=1d|1w|1M&limit&endTime` screens the
  constituents and calls `POST /breadth?universe=<id>` on the lake with them; when the screen fails
  it calls with the universe alone and the lake answers from the list it stored. It caches the
  answer in Redis for 60 seconds (latest window) or 10 minutes (an `endTime` page), and concurrent
  identical reads share one lake call. Intraday timeframes answer 400; no constituents or no lake
  answer 503 with the reason, which the chart's state panel shows.
- **Kernel.** `services/market-data/src/breadth.ts`. A price is above its N-day SMA exactly when
  `price × (N − 1) > sum of the N − 1 prior closes`. Closes are summed as `numeric` running sums
  and each window difference is cast to float8 once, so a count does not depend on how far back a
  read starts; within 1e-9 of a tie the product is taken in `numeric` too, so a price equal to its
  prior mean is never above it. One SQL shape serves two row sources: the live read (each
  constituent's latest rows before `endTime`) and the range read the worker and the verify tool
  use (every period, from a start time, with 199 prior rows per member). `MM` counts a member only
  with at least 126 stored rows through the session (`minPriorRows` 125).
- **Store.** Migration 040: `market_breadth_universes` (built list, pending list, change and
  rebuild bookkeeping), `market_breadth_sessions` (per universe, period and session: counted and
  above-open/high/low/close counts) and `market_breadth_leases`. Weekly and monthly bars are rolled
  up at read time as before. A read of a built universe is one statement that joins the member
  count to the newest sessions; the window starts at the sessions that clear the half-of-members
  floor, so a key only some members have does not shift it.
- **Worker.** `BreadthWorker` (`breadth-worker.ts`) runs in the market-data process where the
  backtest worker runs (`BREADTH_WORKER_ENABLED` defaults to `BACKTEST_WORKER_ENABLED`). One
  holder of the `breadth` lease; every write transaction renews it first and keeps the row locked
  to commit. Each tick it takes the change marks (below) with `for update skip locked`, routes
  them to the universes whose built or pending list holds the symbol, runs tail passes that
  replace the stored range from the earliest change (at most 45 days back, 5 minutes apart per
  universe), and at most one full build in 10-member chunks at 50% duty. A first build, a kernel
  change or a list that has been stable for 15 minutes rebuilds at any hour (`MM`'s list only in
  the 02:00-12:00 UTC window); a change older than 45 days or a build older than 7 days rebuilds
  in that window, once per night. A list more than 10% shorter than the stored one is ignored. A
  failed pass backs its universe off for 5 minutes. `GET /breadth/status` reports each universe;
  `npm run verify-breadth` recomputes stored sessions and exits 1 on a mismatch.
- **Change marks.** Migration 037's `record_market_series_revision()` also records
  `market_series_revisions.changed_from`, the earliest changed `stocks`/`1d` time, in the candle
  writer's own transaction. 037 adds the column after its trigger DDL, so a replay locks
  `market_candles` before `market_series_revisions`, the order candle writers use.
- **Lake route.** `POST /breadth?universe=<id>`: a built universe reads stored rows (no in-flight
  limit); an unbuilt one whose read takes at most 200,000 daily rows (names x lookback; at 300
  bars that is the S&P 500's 5-, 20- and 50-day daily series, not a Russell list) uses the live
  kernel: two reads in flight, each under a 20 s `set local statement_timeout` so an abandoned
  read cannot keep a slot and a pool connection. `MM` or a larger unbuilt read answers 503 with
  `retry-after: 60`. A request without `universe` is the old live read, so an older app keeps
  working. The pushed list is stored when its hash differs.
- **Coverage.** A session is served only when at least half of the constituents count there and
  it covers 95% of the best-covered of the previous 20 sessions, so a forming session stored for
  part of the index is withheld instead of drawn from a different sample. Below 20 members that
  means every member (Dow Utilities waits for all 15); 20 and 30 tolerate one. Weekly and monthly
  bars roll the daily readings up (first open, max high, min low, last close) keyed to their first
  session; the oldest bucket, cut by the read window, is dropped.
- **Limits.** Today's constituents apply to all history. High and low bound the intraday reading
  rather than record it. There is no live stream, quote row, MCP or ratio-expression support. The
  S&P 600, S&P 100, Dow, `RUI` symbolsets and the `MM` filter fields were not verifiable from the
  build sandbox.

## Scanner per-share, cash-flow and volume-change fields (2026-09-26)

Thirteen filters, none of which touches `scanner_metrics` or `SCANNER_ALGO_VERSION`.

- **Fetched** on the 60s fundamentals POST (`FUNDAMENTAL_COLUMNS`, now 60, source version
  `tradingview-fundamentals-v3`): earnings yield, book value / revenue / free cash flow per share,
  free float %, and the five TTM cash-flow lines. Capex is `neg_capital_expenditures_ttm`, the
  positive figure TradingView shows. These are stored columns, not derivations: for earnings
  yield and the per-share values the ratio arithmetic returns fiscal-year figures or drops
  loss-makers. Free float % would derive exactly; it is fetched to keep one data path.
- **Derived at read time** in `loadScannerBaseRows`: change from open (close − open) and volume
  change / volume change % against `previous_values.volume`, projected as `previous_volume` by the
  same SQL the full and delta reads share. They exist only on the default (1D) row, matching
  TradingView's default resolution; a zero previous volume has no percentage.
- The fundamentals rows grow to 48 numeric values (~1.6 KB of jsonb). The storage regression now
  builds its fixture through the normalizer from `FUNDAMENTAL_COLUMNS`, so it measures the row the
  per-minute writer actually rewrites; HOT updates still reuse heap pages above 0.9.
- Filter-only: no table view shows them yet. TradingView's Cash flow and Per share column sets
  are the natural home.

## Scanner candlestick patterns (2026-09-25)

`packages/scanner-core/src/candlestick-patterns.ts` owns the 44-pattern catalog,
TradingView-compatible column names, and local OHLC recognition. The predicates
follow TradingView's published All Candlestick Patterns v37.0 source with its
SMA50 trend and EMA14 body defaults. The source inventory and recording timestamps
are in `docs/tradingview-candlestick-reference.md`. TradingView's screener backend
is separate and unpublished; provider prices and session boundaries can also change
signals, so the implementation does not assert identical live screener results.

The [September 25 live comparison](docs/verification/candlestick-tradingview-audit.md)
identified comparison precision and terminal-quote gaps. The detector now rounds
comparison operands to nine decimal places, preserving full-precision arithmetic
and Pine's midpoint and relative-shadow formulas. Yahoo parsing also removes a
terminal flat, zero-volume observation at a provider-declared regular-session end
when the quote clock has advanced beyond that boundary. Historical
`tradingPeriods` supplies the ended session when `currentTradingPeriod` already
describes the next day. The added session-boundary rule retains in-session rows;
the existing exact quote-clock check remains separate.

`services/market-data/src/repair-terminal-quotes.ts` repairs persisted observations
separately. It defaults to a dry run, restricts candidates to Yahoo/legacy native
intraday rows for confirmed US stock exchanges, and requires an exact Alpaca
calendar close outside all regular sessions. Applying requires a new audit file;
the complete source tuple and microsecond ingestion timestamp are flushed before
each conditional deletion. Numeric fields are decoded from PostgreSQL `float8send`
bytes so session text precision cannot create false concurrency conflicts.
Concurrent rewrites are preserved, and existing
candle-deletion triggers advance source revisions and queue snapshot refreshes.
The [fix verification](docs/verification/candlestick-tradingview-fix.md) separates
saved-payload replay from deployment, persisted-data repair, and live comparison.

After deployment and removal of 910 persisted markers, the September 25 comparison
matched all 13,552 sampled candle-based flags and 15 targeted live scanner flags.
All 412 comparison/repair target series had current v11 snapshots and source
revisions; the wider snapshot rebuild was still running. Weekly/monthly provider
prices and timestamp anchors remain distinct despite matching sampled flags.

The scanner filter stores `field: candlestickPattern`, `operator: is`, an empty
scalar `value`, a validated `patterns` array, and a timeframe. Selections use OR
within one checklist; separate timeframe filters combine with the existing AND
semantics. Empty selections are inactive. The shared query boundary validates all
44 identifiers and the ten supported timeframes, preserves them in URL/preset/export
requests, and deduplicates checklist filters by timeframe. Candlestick columns have
their own bounded collector, outside the 16-column numeric-indicator budget.

The snapshot worker computes all patterns once per maintained series and writes
`Candle.*` values plus a `Candle.Ready` marker. `scanner-v11` refreshes corrected
pattern results. Readers withhold `Candle.*` fields from earlier algorithm
versions until rebuilt; compatible older snapshots remain usable for other filters.
The scan service loads only selected pattern keys and their readiness marker,
filters the whole candidate universe before pagination, and discloses unavailable
snapshots; strict scans refuse incomplete results. Short history omits patterns
whose operands cannot be evaluated, while the ready marker records that evaluation
ran. The stock/indices lake serves this feature. Crypto's ticker-only provider
path reports that candlestick screening is unavailable and rejects strict exports.

The hourly snapshot also derives session-aligned 2-hour and 4-hour pattern values
for stocks with a confirmed US exchange in `symbol_directory`. A batched directory
lookup excludes foreign or unknown listings. Their `Candle.*|120` and
`Candle.*|240` keys stay distinct from hourly
values; the column loader routes only these pattern keys to the hourly snapshot.
Aggregation anchors at 09:30 America/New_York, follows daylight-saving changes,
and includes the current forming candle and short final session bucket. Native
4-hour indicator metrics retain their existing source. Indices without exchange
session metadata cannot provide these two derived pattern intervals and disclose
that limitation instead of substituting hourly values.

The checklist editor, `ScannerCandlestickEditor`, is mounted without a key. The same
instance stays up when a saved screen loads or another pattern chip is clicked while the
list is open. It
therefore reads the ticks and the interval from the chip on every render
(`filter`, the `editingExistingFilter` lookup by `candlestickPattern:<interval>`
identity). Local state holds only the interval of a list with no chip, meaning nothing
has been ticked yet or everything was cleared. The next tick opens its chip on that interval.
`ScannerClient`'s handler rewrites the lane in place:

- The result takes the edited chip's slot, including after an interval change, which
  changes the identity and replaces any chip already on the new interval.
- A chip is appended only when the edited chip is not in the lane.
- An empty list whose chip is missing from the lane returns early. Without that, an
  interval change after loading a screen would clear that screen's chip on the same interval.

The lane keys chips by identity, so an interval change remounts the chip the menu
hangs from. `positionFilterDialog` skips a detached trigger (`isConnected`), so the
menu stays where it is rather than reading a zero rect.

The scanner UI uses a searchable checklist with immediate selection, a fixed
Select all footer, miniature candle diagrams, and the recorded interval menu.
Its gallery and token specification live in
`design/gallery/components/scanner-candlestick-patterns.html` and `design/DESIGN.md`.

## Scanner Sector checklist (2026-09-30)

The Sector filter is a checklist of TradingView's 21 US sectors (`SCANNER_SECTORS` in
`packages/scanner-core/src/query.ts`, aliased as `SECTOR_OPTIONS` in
`features/scanner/lib/scanner-config.ts`) instead of a one-tap list. It stores one chip,
`{ field: 'sector', operator: 'is', value: '', values: [...] }`. A row matches when its sector
equals any listed value, ignoring case. The case rule matters: the picker sends sentence case
("Technology services") while stored rows carry the provider's title case ("Technology
Services").

`packages/scanner-core/src/query.ts` owns the contract:

- `isScannerFieldFilter` allows `values` only on the fields in `SCANNER_MULTI_VALUE_FIELDS`
  (sector), only with `is` and an empty `value`, and with no other keys.
- Entries must be non-empty, at most 80 characters, unique ignoring case, and at most 64 of
  them.
- Names are not checked against a fixed list. They are the provider's vocabulary, and a
  rejected filter drops the whole saved preset that holds it.
- `isScannerFieldFilterActive` treats an empty list as inactive.
- `matchesScannerFieldFilter` lowercases the list once per filter object in a `WeakMap`,
  because a scan asks once per row per pre-pass.
- Filtering stays in JS, so no SQL, cache key, or `SCANNER_ALGO_VERSION` change is involved.

MCP sends the same chip. `MCP_SCANNER_FILTER_PROPERTIES.values` (`lib/mcp/scanner-schema.ts`)
advertises an array whose items are the `SCANNER_SECTORS` enum. The MCP server does not validate
input against its schema, so `parseMcpScannerFilters` (`lib/mcp/scanner-input.ts`) also rejects a
`values` entry outside `SCANNER_SECTORS`, compared trimmed and ignoring case. A name such as
"Financials" would otherwise match no row and read as "no stocks match". The shared core stays
lenient, so saved screens keep working if the provider renames a sector. `get_scanner_capabilities` lists the
names under a `sectors` key on the sector field. It does not use `values`, because on cross,
Supertrend, MACD divergence and ProScript fields that key lists the allowed `value` strings, and
a sector name is also accepted in `value`. The list moved to scanner-core so `lib/mcp` does not
import from `features/`.

The chip identity is still `sector`. The checklist therefore replaces a single-value chip
saved from the old list (`{ operator: 'is', value: 'Finance' }`). That shape still validates
and matches, and the checklist opens with its sector ticked.

`isSectorChecklistFilter` routes a chip no box can show to the manual is / is not / contains
editor. Two shapes qualify: an older free-text `isNot` / `contains` chip, and an `is` naming a
sector the list does not offer. Otherwise the first tick would silently replace that condition.

`features/scanner/components/scanner-sector-editor.tsx` draws with the candlestick
checklist's classes, minus the interval row and glyphs:

- Ticks apply immediately and are emitted in list order.
- The ticks are read from the live chip on every render, not kept in the editor. A saved
  screen loaded while the list is open therefore shows its own sectors.
- A tick replaces the chip in place, so the menu anchored to it does not move along the lane.
- Clearing the last tick removes the chip. `positionFilterDialog` then leaves the open menu
  where it is, because a detached trigger's rect reads as all zeros.
- The chip reads `Sector is Finance` for one sector and `Sector · 3 sectors` for more, with
  the names in its tooltip.
- Ticking all 21 still excludes rows without a sector, so the chip never says All.

The spec is `scanner-sector-checklist` in `design/DESIGN.md`. The gallery is
`design/gallery/components/scanner-sector-checklist.html`.

During a rollout, an older service or tab treats the new chip as inactive, because its
`value` is empty. The app's own final `applyScannerQuery` pass still filters rows once the
app is updated.


## Invalid opening-session daily candles (2026-09-23)

Yahoo can return finite but invalid current daily OHLCV. MCD's September 23
opening response had an open above its high. Parsing retained that row, its
timestamp suppressed minute-based recovery, and persistence validation then
discarded it. Historical rows still made the lake report a fresh response while
the chart remained on yesterday's close. The timestamped eleven-timeframe
comparison is in `docs/verification/opening-bell-candle-audit.md`.

`recoverFormingDailyCandle` now checks OHLCV validity before accepting an existing
session row. A missing or invalid current row can be rebuilt from Yahoo's valid
regular-session minute candles. Recovery replaces only that session's row and
keeps historical rows. Invalid minute OHLCV fails recovery rather than producing
an incomplete aggregate. Failed recovery, or an invalid daily row with no usable
minutes, marks the provider result degraded; the lake cannot freshly confirm
the old tail. Existing valid daily rows, historical pages, closed sessions, and
the bounded recovery deadline retain their behavior. Callers pass the same
venue-specific positivity policy into provider recovery and persistence, so
stocks, indices, and forex reject nonpositive prices while commodities and
yields can retain legitimate negative values.

Recovery is shared by all requested stock symbols. There is no ticker allowlist
or MCD-specific runtime branch: the requested symbol is used in both upstream
requests, and the provider's session start/end determine the recovered candle
key. Regression coverage includes MCD, AAPL, NVDA, STRL, BRK-B, Tokyo's 7203.T,
Hong Kong's 9988.HK, and a synthetic index. This covers missing/invalid current
daily rows; it does not claim every possible stale-data cause is resolved.

Active chart tails already receive direct refresh requests and preferential
background audits: recent `market_fetch_windows` claims promote matching tail
jobs, and two of each four audit turns try active jobs first. Ordinary tail and
history work keep turns, and repeated provider failures keep bounded backoff.
This fix does not introduce a second scheduler or fetch all timeframes on each
chart open.

## Daily quote integrity monitoring (2026-09-23)

The data-quality service now checks the actual `/api/stocks/snapshots` response,
independently of the app's baseline-selection helper. Snapshot entries include
`quoteTime`, `previousCloseTime` (epoch milliseconds), `previousClose`, exchange
timezone, and instrument type. Undated fallbacks expose null timestamps instead
of inventing provenance. The response cache is versioned to exclude older shapes.

For US-listed equities and ETFs, Alpaca's market calendar identifies the exact
preceding regular session; a separate Yahoo daily request must contain that
session's unadjusted close. The audit checks the baseline date/value, dollar change,
and percentage using half-cent and 0.005-percentage-point tolerances. A missing
required close, missing provenance, unavailable calendar/provider, unsupported
market, or unresolved split basis is unavailable evidence, never healthy coverage.

A leased five-minute maintenance pass checks 19 configurable sentinel symbols.
Other eligible stock symbols are checked after their existing daily tail audit;
their coverage inherits that queue's priority, backlog, and deferral. This is not
a five-minute guarantee for every stock. `/status` exposes the configured scope,
cadence, and latest completed batch, not a whole-universe freshness claim.

Each symbol is leased before requesting its snapshot. Incident writes and recovery
lock and verify the same unexpired lease in one SQL statement, so delayed results
cannot overwrite a newer audit. Both mismatches and unavailable evidence use the
stable `service/quote_consistency/stocks` incident group; their details distinguish
the outcomes. Only a verified healthy result resolves the symbol's issue and allows
the existing GitHub/webhook integration to report recovery. Unexpected worker
failures have separate keys. Existing quality lease/issue/event tables are reused.

## Daily quote change baseline (2026-09-23)

`/api/stocks/snapshots` reads Yahoo's regular-market price and explicit
`meta.previousClose` from the same hourly chart response. This is the official
quote baseline; `chartPreviousClose` describes the requested history window and
must not supply a daily return. Missing previous-session OHLC rows no longer
cause the watchlist to compare against an older session.

Each symbol requests hourly quote metadata and optional daily provenance in
parallel over the existing five-day window. Empty candle arrays remain usable
when quote metadata is valid. Missing or invalid official baselines fail that
symbol through the existing partial-response/cache path. Daily request failure
only removes provenance; it does not discard a valid quote.

Daily rows support `previousCloseTime` only when the immediately preceding raw
session row is usable and its close matches the official close after float32
rounding. The parser preserves raw timestamps, so an incomplete row cannot be
skipped to date the baseline with an older candle. Missing or conflicting
evidence returns a null timestamp, which the data-quality monitor treats as
unavailable. Session selection uses the regular quote's exchange-local date;
futures retain their raw trading-date labels. The response cache is versioned.

The watchlist and selected-symbol details share this daily return independently
of chart timeframe. Extended-hour moves remain relative to the latest regular
close. Yahoo/TradingView feeds can still differ in observation time, and rounded
FX metadata can differ slightly. Live evidence is in
`docs/verification/watchlist-percentage-audit.md`; browser proof is in
`docs/verification/watchlist-percentage-browser-proof.md`.

## Snapshot day range and volume placeholders (2026-09-27)

`/api/stocks/snapshots` reports `highPrice`, `lowPrice`, `volume` and `quoteVolume` as
`null` when Yahoo has no figure, instead of passing Yahoo's placeholder `0` through. Measured
live on 2026-09-27 (market closed): `^TNX`, `^TYX`, `^FVX` and `^IRX` send
`regularMarketDayHigh: 0`, `regularMarketDayLow: 0` and `regularMarketVolume: 0`; spot FX
pairs and `^VIX`, `^RUT`, `^N225`, `^FTSE`, `^GDAXI` send a real range with volume `0`;
`DX-Y.NYB` omits the volume key. Their hourly bars carry no volume either. Treasury futures,
commodities, `^GSPC`/`^DJI`/`^IXIC` and equities carry real volume.

- **Day range:** both ends are null when either key is missing, or when the last price is
  positive and the high is below it or the low above it. The pair goes together because
  `^TNX`'s low `0` is below its last price and would pass a one-sided test. A zero alone is
  not the test: `^IRX` has printed a real 0 and `CL=F` closed at -37.63 on 2020-04-20, so with
  a last price at or below zero the check is skipped. #524 shipped first with "null when either
  end is `0` or missing"; this replaced it because that also blanked a real `0` range (`^IRX`
  at a 0 print) and a real `0` low under a positive high. Every case #524 tested still holds.
- **Volume** (`getVolume()`): null when the key is missing, or when it is `0`, the instrument
  is an `INDEX` or `CURRENCY`, and no hourly bar in the 5-day lookback carries volume. Symbols
  that send the `0` (checked 2026-09-27): the four yields, `^VIX`, `^VVIX`, `^RUT`, `^SOX`,
  `^FTSE`, `^GDAXI`, `^N225`, `^HSI` and FX pairs; `DX-Y.NYB` omits the key. Both signals must
  agree. The type alone would blank `^GSPC`'s real `0` before a session's first print (it is an
  `INDEX` that publishes volume); the bars alone would blank an equity or future with no prints
  for five days (a long halt), whose `0` is real. #526 shipped first with the bar test alone;
  the type guard was added when the two met, and every case #526 tested still holds. The rule
  names the volumeless types rather than the traded ones because Yahoo tags the same Treasury
  future `FUTURE` on one request and `ALTSYMBOL` on another.
- **`quoteVolume`** is null with the volume, set explicitly because `lastPrice * null` is 0.
- The response cache key moved to `v4`, so a blue-green neighbour's cached zeros are not
  served for their 15s.

The two ingestion sites in `chart-workspace.tsx` (watchlist poll, selected-symbol poll) map
`null` to `NaN`, the quote's existing "unavailable" value — `resolveWatchlistQuote` already
used it for a symbol that only has a streamed price — so every formatter prints `—`. The
advanced view sorts a non-finite volume with the missing values and exports it as an empty
CSV cell; a `NaN` used to make the comparator answer `NaN` and print `NaN` in the file. The
native app reads only `lastPrice`, `priceChange` and `priceChangePercent` from this route.

In the details panel the volume row stays for indices and bonds, whose venues mix
instruments with and without volume (`^GSPC` and `^VIX`, `ZN=F` and `^TNX`), and is absent
for forex, where no instrument has any. Its label is plain `Volume` for indices, breadth,
commodities and bonds; `Volume (<base>)` only repeated the ticker there (`Volume (^TNX)`).
Spec: `design/DESIGN.md` § Symbol details widget.

Known limit, not observed: the range test compares two Yahoo fields that may not update at
the same instant. If a live `regularMarketPrice` crosses a `regularMarketDayHigh` that has not
caught up yet, the range reads `—` until a later poll. The live check above ran on a closed
market.

## Scanner fundamentals storage (2026-09-21)

The scanner joins fundamentals by `symbol`, then applies filters and sorting in
`scanner-core`. Migration 039 removes the unused market-cap, sector, industry and
index-membership indexes; the symbol primary key remains. Migration 020 uses the
same layout so migration replay does not recreate those indexes.

The fundamentals worker refreshes the whole table in one transaction every minute.
Since 2026-10-02 it writes only the rows whose content changed; see
[Scanner fundamentals change-only writes](#scanner-fundamentals-change-only-writes-2026-10-02).
A fillfactor of 50 reserves space for one replacement generation, allowing updates
to reuse heap pages and existing primary-key entries through PostgreSQL HOT updates.
That space frees only when the replaced generation is removed, by autovacuum or by reads
pruning the page. A transaction left open in this database blocks both. A write
transaction left open in any other database on the server blocks pruning by reads, but
not VACUUM. Refreshes made while the space is still occupied move rows to new pages
instead of updating them HOT.
Per-symbol `fetched_at`, provider omissions, stale-data warnings and cache invalidation
retain their existing semantics. A successful refresh never marks omitted symbols fresh.
(2026-10-02: freshness moved to the run level with a per-row omission mark, which keeps that last
rule; see the change-only writes section.)

Existing bloated tables need a one-time, bounded heap rewrite while scanner and
data-quality readers and writers are stopped; the replayable migration only changes indexes and storage settings.
Production PostgreSQL currently uses a rotating disk. The September 21 incident
showed fundamentals refreshes producing 71% of global WAL and scanner reads taking
over a minute. The local PostgreSQL regression measured 79–87% less WAL with the new
layout, including a workload where every market-cap value changes. Recovery evidence
and operational checks are in `docs/verification/scanner-recovery.md`.

## Scanner fundamentals prune (2026-10-01)

`upsertFundamentals` is the only writer of `scanner_fundamentals`, and before this change nothing
deleted a row. A symbol the provider stopped returning kept its last `values` indefinitely,
including extended-hours quotes, and kept matching filters as long as it still had
`scanner_metrics` rows (`loadScannerBaseRows` left-joins fundamentals onto metrics).

Measured on 2026-10-01:

- Local database: 2,432 of 13,775 rows predated the latest successful run, 30 of them still
  holding post-market keys.
- Production SQL (read-only): 13,921 rows. 2,566 were older than the latest successful run, and
  2,298 of those had a `stocks/1d` metrics row, so they surfaced in scans. 44 held extended-hours
  keys and 2,452 were OTC. Successful runs in the previous 7 days wrote 11,276–11,484 rows. No
  successful run since the first one on 2026-08-24 wrote fewer than 11,123, and all 663 failed runs
  were network or connection errors.
- Production, through the public `/api/scanner`: 2,069 of the 12,985 scanner rows that carry a
  market cap had symbols missing from that day's `type = stock` scan. 1,974 of them had a metrics
  bar after 2026-09-21, and 38 still carried non-zero extended-hours values.
- What those 2,069 are: 2,016 are OTC. Asked by `exchange:ticker`, TradingView returned 1,934 as
  `stock` but only 3 as `active_symbol`. 47 of the 53 exchange-listed ones (DOMO, LEG, HLX, CRNX
  and others) were not returned at all.

So most of what the prune removes is inactive OTC names that the screener scan omits. The symbol
directory's `type in (stock, fund, dr)` scan omits them too (1 of 1,230 checked), so its 6-hourly
prune already drops them from search. The rest are delistings and renames. Their scanner rows stay,
without fundamentals, and the fundamentals universe matches TradingView's screener. Refreshing them
by ticker was the alternative, rejected: one more provider request per minute to keep fundamentals
for names TradingView's own screener does not list. Two fetches four minutes apart returned the same
11,706 rows, so membership turns over by the day rather than the minute.

`refreshFundamentals` now runs `deleteStaleFundamentalsRows` after a successful upsert. The
statement is `delete ... where fetched_at < $1`, and the cutoff is the run's `started_at` as
returned by `startFundamentalsRun`. That is the database clock, for the same reason as the symbol
directory prune: the upsert stamps `fetched_at` with `now()`. (2026-10-02: replaced by a delete of
the symbols the payload did not contain, gated on rows returned; see the change-only writes
section.) The prune runs only when both conditions hold:

- The fetch is complete. `fetchFundamentals` compares the raw `data.length` with the provider's
  `totalCount`, which reports the full match count whatever `range` asked for: 11,706 matches for
  both a 20,000 and a 500 range. A cut-short page, a universe that outgrew the 20,000 range, or a
  payload without the count all skip the prune.
- At least `SCANNER_FUNDAMENTALS_MIN_PRUNE_ROWS` rows were written (default 5,000; about 11.3k are
  written per refresh). This stops a provider-side collapse that reports itself complete. (Since
  2026-10-02 the floor counts rows returned: only changed rows are written.)

A failed or empty fetch never reaches the prune: `normalizeFundamentalsPayload` throws on zero
stock rows before anything is written. The delete has no `source_version` clause, because after a
complete upsert every live row carries a later `fetched_at` whatever its version. Workers run only
under the advisory-lock leader, so only one process writes this table at a time. The first complete
run after a deploy removes the whole backlog of rows from older versions. The upsert and the delete
are two statements; the cache section below covers the scan that lands between them. The worker
logs only refreshes that removed something, since it runs every minute.

A pruned symbol keeps its metrics row, and `rows.ts` maps its missing `market` to `''` because
`ScannerRow.market` is required. `matchesScannerFieldFilter` (scanner-core) compared that `''` as a
value, so `market is not OTC` matched it. Pruning would have moved about 2,000 OTC names into scans
that exclude OTC. The matcher now treats an empty text value as no value, which matches no `is`,
`is not` or `contains` condition, the same as an absent sector. A read-only adversarial review
found this: four reviewers, three refuters per finding, six findings raised, this one upheld 3/3.

That change also dropped funds and depositary receipts from market screens. Fundamentals cover
`type = stock` only, so in production 11,493 of the 22,743 stock-group rows had no fundamentals:
6,639 funds, 1,516 receipts and 3,338 symbols in neither table. All of them matched `is not X` by
accident, and none matched `is NASDAQ`. `loadScannerBaseRows` now reads
`coalesce(nullif(fundamentals.market, ''), directory.exchange)`. The `symbol_directory` join is
limited to the `stocks` venue, so an index or crypto symbol cannot pick up a US ticker's exchange.
On production data that gives 8,157 funds and receipts their exchange (AMEX 2,772, NASDAQ 1,651,
CBOE 1,645, OTC 1,482, NYSE 605), and `is not OTC` matches about 12,000 rows instead of 5,353. The
3,336 symbols in neither table keep no market and match no market condition. The join is a hash
over 19.7k directory rows: the full base-row read measured 435–471 ms before and 465–509 ms after,
within run-to-run noise. The cache needs no new stamp, because every 60 s fundamentals refresh moves
`max(fetched_at)` and forces a full read, which picks up the directory's 6-hourly changes.
(2026-10-02: that restamp is gone, so the identity now carries the directory's own stamp and count.)

## Scanner fundamentals change-only writes (2026-10-02)

Production on 2026-10-02:

- `scanner_fundamentals` had an 823 MB heap for about 11,400 rows and 1.55M updates since 08:35
  UTC, about one full-table rewrite per minute. Every refresh upserted every row with
  `fetched_at = now()`.
- That restamp moved `max(fetched_at)` every minute, and the ingestion trigger moved
  `max(enqueued_at)` on every candle write. Both sat in the part of the base-row cache identity that
  was never served stale, so the first scan after either paid a blocking full base-row read:
  2.5-7.6 s.
- The watermark query seq-scanned the bloated heap: mean 4.6 s, max 151 s cold.

**Writes.** `upsertFundamentals` joins the incoming rows to the stored ones and inserts only new
rows, rows whose content differs (row-wise `is distinct from` over name, market, currency, sector,
industry, country, icon URL, index ids, both earnings dates, `values` and `source_version`), and rows
marked omitted. `fetched_at` and the generated `market_cap` / `pe_ratio` are not compared. The
filter is in the `select`, not in `on conflict do update ... where`: that form skips the update but
still locks the conflicting row, and the lock sets `xmax`, which dirties the page and writes WAL for
every row every minute. The storage regression compares each row's `(ctid, xmin, xmax)` before and
after an identical refresh, and fails on that variant. Measured live against the real provider on
2026-10-02 between 14:51 and 14:57 ET, inside the session: every refresh fetched 11,404 rows and
wrote 2,048-2,388 of them (18-21%), all as HOT updates, against 11,404 rewrites per refresh before.
Overnight and at weekends the count falls further. The 2026-09-21 provider comparison measured
94.23% unchanged content.

**Confirmation.** `fetched_at` now means when the stored content was fetched. Whether a row is
still current comes from the newest succeeded `scanner_fundamentals_runs` row: every symbol it
returned is confirmed as of its `started_at`. A succeeded run that does not prune stamps
`unconfirmed_since` on the stored symbols it did not return. The stamp is the symbol's last
confirmation, `greatest(fetched_at, newest succeeded started_at)`, taken before the run records its
own success, so the newest succeeded run is the previous one. That run returned every unmarked row
still stored, or the row would already be marked or deleted. Only runs that record `rows_fetched`
count, in the mark and in the data-quality audit: a run by code from before 042 (before the deploy,
during a blue-green overlap, after a rollback) marked nothing, so it proves nothing about the rows it
left out, and the rows it returned carry its restamp in `fetched_at`. A first draft stamped the omitting
run's own start instead; the review reproduced the failure: after a three-hour outage, the first
short page reported the symbol it left out as fresh. A later omission keeps the first mark, and the
upsert clears it when the symbol returns, even with unchanged content. So the 2026-09-21 rule still
holds: a successful refresh never marks an omitted symbol fresh. The readers:

- `selectFundamentalsFreshness` (the scan's age warning and `coverage.fundamentals`):
  `greatest(newest succeeded started_at, max(fetched_at))`. The `fetched_at` floor covers a run
  whose upsert committed before the run failed.
- data-quality `scanner_fundamentals_stale`: per listed row,
  `coalesce(unconfirmed_since, greatest(newest succeeded started_at, fetched_at))` against the 15-minute
  threshold. Without this change every unchanged stock would have been flagged each night.

**Prune.** `deleteUnreturnedFundamentalsRows` deletes the stored symbols the payload did not
contain, as an anti-join over `unnest` (a hash join; `<> all` over ~11k elements compares every
pair). `fetched_at < started_at` would have deleted every unchanged row. The prune floor now counts
returned rows, because an unchanged complete refresh writes nothing and must still prune.

**Run history.** `scanner_fundamentals_runs.rows_fetched` records what the provider returned;
`rows_written` counts only inserted or changed rows. A quiet refresh records about 11.4k fetched and
few or none written, which is not a provider collapse.

**Snapshot writes in commit order.** The snapshot drain computes its 50-symbol units concurrently
(default 4). Each unit's `upsertSnapshotRows` stamps `updated_at = now()`, the statement's start, so
two overlapping upserts could commit in the opposite order to their stamps. The base-row cache reads
`max(updated_at)` and patches in rows stamped at or after it, so a row committed after a reader saw a
later stamp sat below the bound and was never read; the identity did not move either. Before this
change the queue stamps hid that: `completeRefresh` deletes the claimed queue rows after every
drain pass, which moved the old identity and forced a full read. Without them a unit's rows could
stay stale for hours off-session. The drain now runs the upserts one at a time (`writeInOrder` in
`snapshot-worker.ts`): a statement starts only after the previous one committed, so a visible stamp
implies every earlier stamp is visible. Candle reads and the calculation stay concurrent. Only the
advisory-lock leader writes snapshots.

**Cache identity.** `readWatermark` (`scan.ts`) reads membership (metrics count, missing count),
the metrics stamp, and joined stamps (fundamentals `max(fetched_at)` and count, directory
`max(fetched_at)` and count). The queue no longer contributes `max(enqueued_at)`; it contributes
the missing-snapshot count, the only queue-derived value in a base row set. The directory stamp is
new: the #571 market fallback relied on the minute-by-minute fundamentals restamp to force full
reads. Non-strict scans are served from held rows while only values moved; the cache section above
has the rules. The omission mark is not projected into base rows, so it is not in the identity.

**Stale bound from confirmation.** Serving held rows is bounded by `BASE_ROWS_MAX_STALE_MS` (60s)
from the entry's `confirmedAt`: the last watermark read that matched it, which every cache hit
advances. It used to run from the load. Refreshes land about every 65 s, so a bound from the load
had often expired by the next one, and the first scan after it waited for the full read even on a
scanner in constant use: 2 of 6 refreshes in the first live check below. Served rows are still never
more than 60 s behind, and a scan after an idle minute still waits.

**Live check (2026-10-02, 14:51-15:09 ET, inside the session).** The real scanner service ran
against a disposable Postgres 15 built from the repository's migrations, with 19,650 synthetic
`stocks/1d` metrics rows (one per directory listing) and the real fundamentals and symbol-directory
workers calling TradingView. A probe ran an interactive scan every ~2 s, every tenth one strict,
for five minutes per build:

| Build | Rows written per refresh | Interactive scans blocked by a refresh | Interactive p50 / p90 |
| --- | --- | --- | --- |
| `origin/main` (`cde4d7ed`) | 11,404 (all) | 5 of 5, ~700 ms each | 80 / 97 ms |
| This branch | 2,134-2,398 | 0 of 6 | 82 / 91 ms |

All updates were HOT on both. The ~700 ms is a full base-row read on this local database;
production measured 2.5-7.6 s for it. The branch's only slow interactive scan was the first one
after the service started, with no cache yet. Strict scans still paid the read after a refresh, as
intended. The AAPL market cap a scan served lagged the stored value on 3 of 155 ticks, each by one
refresh, which is the stale window above.

**Migration 042** adds both columns behind a `pg_attribute` check. `add column if not exists` takes
an ACCESS EXCLUSIVE lock before it checks, and the runner replays the whole phase whenever any
migration changes, so each replay would queue behind running scans, block new ones while queued, and
fail the deploy at the lock timeout. The first application still needs the lock once, while the
previous release runs: its leader rewrites the table every minute and its scans hold it for seconds
(lock timeouts on this table stopped the 2026-09-21 recovery's first attempts). So the guarded DDL
retries in 2-second lock attempts, up to 60, a second apart, each in a subtransaction whose
rollback releases what it took. The storage regression covers both: a replay while another
connection holds the table (the unguarded form fails it), and a first application behind a reader
that holds on for 7 seconds. That one succeeds once the reader lets go, while a scan arriving
mid-wait answers in under 2.5 s. One 5-second attempt failed it with "canceling statement due to lock
timeout", and one long attempt held that scan for 4 s.

No `SCANNER_ALGO_VERSION` bump: `scanner_metrics` keys are unchanged. No
`FUNDAMENTALS_SOURCE_VERSION` bump: the fetched columns are unchanged.

**What this does not fix.** The existing heap does not shrink by itself;
[`docs/runbooks/scanner-fundamentals-bloat-reclaim.md`](docs/runbooks/scanner-fundamentals-bloat-reclaim.md)
is the operator procedure, run after this deploy once `rows_written` has dropped, with the owner's
approval, never as a migration. The watermark still reads `count(*)` and `max(fetched_at)` from
`scanner_fundamentals` and `symbol_directory` on every scan, so its cost follows heap size; the
reclaim is what removes the 4.6 s. If HOT pruning stays blocked by a long transaction (see the
storage section), session-hour updates can bloat the heap again, more slowly. The first scan after
an idle minute still waits for a full read.

**Tests.**

- `services/scanner/tests/fundamentals-storage-postgres.test.mts`: tuple-level no-op refresh, only
  changed rows rewritten, index-order and source-version changes, the omission mark set and
  cleared, an unchanged complete refresh still pruning, run-level freshness, and 042 replay under a
  held lock.
- `services/scanner/tests/base-rows-identity-postgres.test.mts` (`SCANNER_IDENTITY_TEST_DATABASE_URL`):
  the real queue trigger and real writers, and which part of the identity each write moves.
- `services/scanner/tests/scan.test.mts`: a fundamentals refresh served from held rows with the
  re-read held open, a missing-count change re-read, a directory move.
- `services/scanner/tests/snapshot-worker.test.mts`: upserts never overlap while candle reads do.
- `services/scanner/tests/fundamentals-worker.test.mts`: the mark after an outage is the last
  succeeded run that returned the symbol.
- `services/data-quality/tests/scanner-audit-postgres.test.mts`: an old-but-confirmed row is not
  stale, an old succeeded run and a newer failed one confirm nothing, an omitted row is stale.

Each was run against the code it replaces (or a mutation of one piece) and failed there. A
six-dimension review with three refuting verifiers per finding (19 findings, 11 upheld) found the
mark semantics, the commit-order race and the runbook errors fixed above.

Post-deploy checks:

```sql
select id, started_at, status, rows_fetched, rows_written
  from public.scanner_fundamentals_runs order by id desc limit 10;
-- Sample twice, a few minutes apart; the update rate should fall well below 11.4k a minute.
select n_tup_upd, n_tup_hot_upd, n_dead_tup, n_live_tup
  from pg_stat_user_tables where relname = 'scanner_fundamentals';
-- 0 after any complete refresh.
select count(*) from public.scanner_fundamentals where unconfirmed_since is not null;
```

## Scanner API database isolation (2026-09-20)

The scanner reserves API connections separately from its background workers while keeping `DB_POOL_MAX` as the total per-process connection budget. With the default six connections, two serve HTTP requests and four serve snapshot/metadata workers and the persistent leadership connection. API-only replicas use the full budget for HTTP. A worker replica needs at least three connections (one API, one leader, one background query). Both pools close during shutdown. Health still checks database schema and worker leadership; slow background work cannot consume its reserved connections.

## Continuous data quality service (2026-09-20)

Candle audit transactions request round-trip float8 output with `SET LOCAL extra_float_digits = 3` before reading stored OHLCV values. Supabase may otherwise return only 15 significant digits even when the stored binary value exactly matches the provider. Exact comparisons remain in place, including very small real revisions; the setting applies only within each audit transaction.

Productive catalogue-discovery batches yield for at least five seconds and four times the preceding database work duration. Already-seeded conflict-only pages skip this pause. Workers remain abortable while waiting, and committed batches survive shutdown. Pacing is per process; overlapping expired discovery leases remain idempotent through the job primary key rather than performing unsafe lease renewal.

Active-chart prioritization uses a bigint millisecond cutoff against the fetch-window index. Keeping the cutoff and indexed column types aligned avoids scanning historical request claims on each priority pass. Catalogue discovery uses keyset pages of 100 instruments and commits each page separately (at most 2,200 jobs for eleven intervals), so a statement timeout cannot roll back the entire inventory. Each maintenance task owns its failure and recovery state; unrelated successes cannot clear another task’s incident. Database diagnostics retain SQLSTATE without recording raw queries or error bodies.

`services/data-quality` is a separate private worker with durable provider audits and scanner readiness checks. Migration 037 adds per-series candle revisions, scanner `source_revision`, token-owned audit jobs, incident/event history, maintenance leases, and GitHub incident mappings. Statement-level revisions include inserts, historical rewrites, and deletions; revision triggers are installed before the indexed inventory bootstrap. The scanner captures each source revision before reading its candles, so a write racing calculation leaves the resulting snapshot detectably stale.

The catalogue seeds `1d`, `1w` and `1M` for stocks, indices, forex, commodities, and bonds; shorter intervals are seeded only where the series already exists in ingestion state or candle revisions, because catalogue-wide intraday seeding is the ingestion `backfill-us-market.sh` gates behind `ALLOW_LARGE_BACKFILL=1`. `DATA_QUALITY_ALLOW_LARGE_BACKFILL=1` restores it, discovery retires jobs an earlier catalogue-wide pass created for series that do not exist, and `/status` reports both interval sets. Recent live-chart series receive priority, while ordinary tail and historical jobs retain scheduled turns. Bounded provider windows compare actual available OHLCV; confirmed discrepancies use canonical persistence and are reread. Revision-fenced transactions reject a stale audit response after concurrent ingestion. Routine forming-bar price changes are not incidents. Failed/incomplete checks retain cursors and back off; provider absence is not proof of completeness. This does not cover direct crypto feeds or derive scanner two-hour snapshots.

The inventory bootstrap seeds `revision` 0, which is what an absent row and every pre-037 `scanner_metrics.source_revision` already read as; seeding 1 would restate the entire scanner universe on the first audit tick. A database that already ran the earlier form is repaired in place: the trigger always writes `clock_timestamp()`, so the epoch sentinel identifies exactly the bootstrapped rows nothing has written since, and a series that took a real candle write keeps the revision it earned. Scanner audits run incrementally over series whose candle revision moved and fall back to a whole-inventory pass on its own lease, because only that pass can prove a group recovered. Migration 038 adds `market_sessions`, a census of how many symbols hold a bar at each of the most recent daily times per venue. The `(venue, interval, time desc)` index on `market_candles` that the census needs is built out of band rather than by the migration: a concurrent build on that table outlasts a deploy job, and a cancelled one leaves an invalid index that `if not exists` then skips forever while the deploy reports success. The migration drops an invalid leftover and the census refuses to run without a valid index. A series absent from a time most of its venue shares is pulled into the live-chart priority lane, so suspicion costs no provider call while the audit and the provider still decide the verdict — the derived calendar is a candidate filter and never records a gap. Daily only: an untraded intraday minute has no bar, and weekly/monthly timestamps are not canonical period keys. A time needs three symbols and half the window's peak, a series is measured only against its recorded coverage, nothing older than the tail lane's reach is suspected, and a series checked within the recheck interval is not re-promoted. Two classes are suspected: a missing bar inside a series' coverage, and coverage that stopped while the venue kept trading — the second has no expected time left inside its own range, so an interior test alone cannot see it. A series the census finds complete has its next tail check deferred, which is the only place local evidence changes what the auditor does rather than what it does first; `DATA_QUALITY_UNSUSPECTED_FLOOR_MS` caps that deferral so every series is still provider-audited on a fixed cadence, because the census sees missing bars and not wrong values. Scanner audits check default/registered Auto Trend Lines and S/R Vol completion, source revisions, missing snapshots, algorithms, and fundamentals. Repairs insert missing queue entries without resetting existing leases. Default geometry is computed before anyone requests it; 15,000-bar trend-line settings now fit the 15,100-bar snapshot budget. Newly registered settings remain pending until their full sweep completes. All eleven canonical scanner intervals are maintained by default.

`/status` reports the measured sweep age per mode and interval — how long ago the least recently checked series was verified, and null while any series there has never been reached — because the configured recheck interval is a floor on re-examination rather than a cadence the universe can hold. The service exposes private liveness, schema/progress health, status, issue history, and Prometheus metrics on port 8095. JSON logs and database events retain bounded diagnostics. An optional deployment secret enables grouped GitHub issues with deduplication, updates, recovery closure and recurrence reopening; tokens never reach the browser. VM and Kubernetes release paths deploy and validate this worker. Sweep cadence depends on provider capacity and catalogue size; minimum recheck intervals are not whole-market freshness guarantees. Operational limits, configuration, and rollback instructions are in `services/data-quality/README.md`, and the diagnostic procedure for a reported gap or a scanner readiness message is in `docs/runbooks/data-quality.md`.


## SIP daily bad prints and cross-interval checks (2026-09-28)

SPY's 1D candle for 2026-02-02 showed a low of 69.005; the session traded above 689 (Yahoo and
TradingView 689.42). The value is Alpaca's: its SIP `1Day` bar reports `l: 69.005` while its own
30-minute bars bottom at 689.425. The upsert ranks `alpaca_sip` above Yahoo, so once the session
settled that bar replaced Yahoo's correct row. The data-quality audit fetched through the same path
and compared the bad row with itself, so it reported `healthy` for eight months.

A census of 13.2M SIP daily bars (12,531 symbols since 2020-07-27) found the same shape on IVW
2023-11-09, MRK 2021-06-11, VZ 2026-01-08, NVDA 2024-06-10 (high), TSLA 2021-03-01/04 (highs),
UBS 2022-08-30, KODK 2020-07-28, DHY 2026-04-30 and ZJYL 2023-12-18. Neither reference works alone:

- SIP daily extremes outside the 30-minute bars are mostly real. In 200 random symbols, 69 of
  75,520 sessions had one, and Yahoo agreed with SIP on every one (NFLX 2025-01-21 high 91.64 is
  an after-bell print, ICLN and CBOE are auction prints).
- Yahoo is poor on thin names (single-print rows such as AMPGZ, volume 7 against SIP's 34,857).

So a settled SIP daily extreme is refused only when both miss it by more than 1%
(`verifySipDailyCandles` in `services/market-data/src/upstream/stocks.ts`). Yahoo is compared on
the SIP bar's price basis, scaled by the ratio of the closes (Yahoo quotes are split-adjusted only,
SIP also removes spin-offs: CTNT differs by 150x). The 30-minute reach includes the bar's open and
close, because the opening and closing crosses print outside those bars (CTNT 2024-05-20 closed at
its high). A refused extreme is clamped to SIP's intraday reach, which keeps the row one provider's
observation and lets the existing same-source revision path repair stored rows. Only sessions
Yahoo disputes cost the extra Alpaca request (31 of 69,581 sampled sessions), and a settled
session's verdict is cached per process under its close.

The check is best effort, and the store makes a repair stick. When Yahoo cannot be read, SIP's
settled rows pass unchecked and the result is degraded (a 1D history page still answers during a
Yahoo outage; the reference is requested alongside SIP and the fallback reuses it). A session whose
30-minute request fails is served from Yahoo's whole row, as the live merge already does, so
backfill cannot step past a hole; a live deadline during the check keeps Yahoo's result, forming
bar included. What protects a repaired row is `unclampedSipDaily` in `upsertCandlesWithExecutor`
(db.ts): a same-source SIP daily update whose open, close and volume are unchanged and whose
extremes are only wider is the unchecked bar of a row the check clamped, and it is not applied.
An adjustment moves every price, so this cannot block one. `repair-adjustments` plans the same way,
and the audit counts such a stored row as holding the provider's bar.

Two cases stay as SIP sent them. When SIP's intraday bars carry the print too (SNDL 2021-02-11;
the NYSE 2023-01-24 opening trades, later busted, which Alpaca's trade history still holds for T
at 15.15 and 22.84), there is no second independent source, so the dispute is reported
(`provider_disagreement`) and not repaired. A session Yahoo does not hold cannot be disputed. A
bad print that is itself the bar's open or close is not refused either: the reach includes both,
and the close sets Yahoo's price basis. The consistency sweep below reports such a bar as a period
mismatch.

`services/data-quality/src/lake-consistency.ts` adds a provider-free daily sweep of every stock
series: 1w/1M extremes against their daily bars (`period_extreme_mismatch`, 5%), period closes
against the last daily close (`period_close_mismatch`: an adjustment-basis split such as AMC 2020
at 1.63x, or a missing last session, which the `sessions` and `lastDailyTime` evidence shows), and
two daily rows for one New York session (`duplicate_daily_session`, found on 33 of 53 sampled
symbols for 2026-09-08). A period is compared only when the daily history covers it from its first
day and has a later session, which leaves out listings, the forming period and a lagging daily
tail. Period keys are read one hour later, which puts both a New York midnight key (an hour early
in winter) and a thin symbol's last-trade key inside their own period. A pass holds a one-hour
lease and books the daily cadence only when it completes. It reports and does not repair. Stored bad rows are
repaired by the audit as its windows reach them, or at once with
`repair-adjustments --symbols=... --intervals=1d` (in the runtime image,
`node dist/services/market-data/src/repair-candle-adjustments.js`).

## Settled stock weeks and months follow the SIP daily bars (2026-09-28)

The lake took stock 1w/1M only from Yahoo (`1wk`/`1mo`), while settled 1d rows since 2020-07-27
come from Alpaca SIP. The sweep's findings came from three different causes, and Yahoo still
served all of them on 2026-09-28, so a refetch fixes none:

- Yahoo's period bar is wrong while its daily bars are right. SPY, QQQ, IWM, XLE and UVXY open the
  week of 2024-09-02 and the month of 2024-09 at the 2024-08-29 close, unadjusted for later
  splits: XLE's 90.94 (2 x 45.47) is that week's high, UVXY's 22.77 (113.85 / 5) its low, SPY's
  weekly open 558.35 against a first daily open of 560.47. No other period of those ETFs since
  2020-06 differs from Yahoo's own dailies, and AAPL, MSFT, CVX, TSLA, NVDA and ^GSPC have none.
- Yahoo's daily bar is wrong and its period bar inherits it: CVX 2021-06-17 low 96.31 (SIP
  105.6225), so the week of 2021-06-14 reached 96.31 while its stored dailies bottom at 102.91.
- The providers adjust differently. AMC's Yahoo history is 1.632 times SIP's (SIP is adjusted for
  the 2022 APE distribution), so every AMC week of 2020 closed 1.63 times its last SIP day.

For a New York listing with Alpaca access, `fetchYahooCandles` (1w/1M) now fetches the settled
periods' daily bars through `fetchStockCandlesWithProvider(symbol, '1d', ...)` -- the request the
lake's own settled 1d rows come from, including the SIP bad-print check above -- and
`rebuildSettledPeriodCandles` replaces each settled period with the aggregate of its days: first
open, highest high, lowest low, last close, summed volume. A period is rebuilt only when the daily
response covers it whole, every day in it is SIP, and every session Yahoo's daily reference holds
for it has a SIP bar (the SIP check's reference rows now come back as `referenceCandles`). So
these keep Yahoo's bar:

- periods before 2020-07-27, whose daily rows are Yahoo's too;
- July 2020, which straddles the SIP start;
- the forming period (the New York calendar period `now` falls in), which Yahoo owns;
- a period with a session SIP has no bar for. The lake's 1D keeps Yahoo's row for it (a thin
  name's untraded day, published by Yahoo as a flat zero-volume row), so a week built from the
  traded days alone would sit outside its own 1D;
- a period holding a session the SIP check disputes, whatever its verdict. There the SIP day is
  the suspect one: NYSE's busted opening trades of 2023-01-24 are the open of LLY's SIP bar
  (384.44 against Yahoo's 346.63), so SIP's own 30-minute bars confirm them, and WMT's clamped
  week would still reach 50.63 against Yahoo's 48.85. Rebuilding would copy a wrong 1D into a
  right 1W, and the sweep would stop reporting it. A disagreement within the 1% tolerance plus a
  cent does not count: Yahoo quotes whole cents, so sub-dollar names dispute on rounding alone
  (MSN 2025-07-15 SIP low 0.3654 against Yahoo's flat 0.37);
- a symbol Alpaca does not carry, and a non-New-York listing whose key has the US shape (`VOD.L`).

The daily request ends at 15:00 UTC on each period's last date, after that date's session open.
Ending it at the next period's midnight made the SIP leg count as unsettled until 06:45 UTC the
next day, so for hours after New York's midnight had settled a period every period of the request
fell back to Yahoo's daily rows.

A rebuilt bar is keyed at New York midnight of the period's first date, which is Yahoo's own key
for US periods and is immune to Yahoo anchoring weeks on another weekday when a request starts
near January 1. It is stored as `alpaca_sip`, so the rank rule refuses a later Yahoo row for that
period (`rejected` in the upsert result). A degraded, failed or timed-out daily request (SIP
passed unchecked because Yahoo's reference was unreadable, a session whose 30-minute check failed
served from Yahoo's row, or a Yahoo fallback) rebuilds nothing and marks the result degraded, and a
stored rebuilt bar then stands. The daily leg runs after Yahoo's period request and any forming
recovery, under its own deadline: what is left of the caller's `timeoutMs` (8s on the live tail,
12s for the audit, per request for backfill) less half a second, and it is not started with less
than a second left. A slow Yahoo followed by a slow Alpaca therefore costs the rebuild, never
Yahoo's forming bar, and backfill still gets its whole budget.
Weekly and monthly volume becomes the SIP daily sum, the volume the 1D chart shows.

Cost: every 1w/1M fetch of such a symbol adds the daily request (Alpaca calendar and 1Day bars,
Yahoo 1d as the SIP check's reference, and a 30-minute request per disputed session): three more
upstream requests per live-tail poll of a charted 1W/1M series, and per 1w/1M audit. The live tail
asks for four periods back, so it re-derives three or four settled periods each poll. During an
Alpaca outage 1W/1M live tails are marked degraded, as 1D and intraday already are.

Stored history is repaired by the data-quality audit, which fetches through the same path: its
history mode re-walks each stock 1w/1M series after `DATA_QUALITY_HISTORY_RECHECK_MS` and upserts
the rebuilt bars over the stored Yahoo ones. The lake's 1d series itself still changes basis at
2020-07-27 for AMC (Yahoo 40.00 on 2020-07-24, SIP 24.63 on 2020-07-27); that is a daily-series
issue this change does not touch, and 1W now shows the same step 1D does.

## Scheduled candle maintenance — September 16, 2026

`.github/workflows/market-data-daily-tail.yml` is the only scheduled candle work in the
system. Everything else that keeps stored candles current is request-driven: the lake's
gap-fill refreshes the tail of whatever a user opens, and the SSE relay re-refreshes every
subscribed series every 10 seconds. Nothing refreshes a series nobody is watching.

That workflow has failed on all 17 runs available (2026-08-24 through 2026-09-15). `forex`,
`commodities` and `bonds` abort immediately with `Invalid --venue` because the job never
sets `MARKET_DATA_IMAGE`, so `services/market-data/docker-compose.yml:57` falls back to a
stale `procharting-market-data:local` tag that predates those venues while the running lake
uses the released registry image; those venues have never had a scheduled refresh. `stocks`
exits 10 every night because the NASDAQ Trader universe contains thousands of warrants,
units and rights Yahoo cannot serve, which makes the run permanently red and hides real
regressions. Sampled on 2026-09-16, 8 of 16 untouched large caps were missing the previous
session's settled bar, and `partial=true`, the web's opening request, serves those stale
rows as the first paint.

Assessment, root causes and a prioritized checklist:
`docs/reviews/2026-09-16-candle-pipeline-performance.md`.

## Hovered-line value probe — September 13-14, 2026

Hovering any line on a chart surface puts a dot on that line inside the hovered candle's
column and a chip naming the value the line carries there. It covers user drawings — lines,
rays, channels, fib levels, pattern legs and the straight edges of shapes — and indicator
plots, connectors and guide lines, on the price pane and on indicator sub-panes.

`features/chart/lib/line-probe.ts` is the geometry: `getSegmentYAtX` reads a segment at a
bar column (rejecting vertical segments, which have no single value in a column, and
clamping inside `spanPadding` so a column just past a line's endpoint still reads the
endpoint), `probeLineSegments` picks the nearest segment within pointer tolerance, and
`collectIndicatorLineSegments` turns an `IndicatorComputedSeries` line into the two
segments around one bar. Per-bar mark styles — histogram, columns, dots, cross — are not
lines and are excluded; `breakBefore` and null values are honoured so the probe never
answers where no stroke was drawn.

`features/chart/lib/painters/line-probe.ts` paints it. It names no colours of its own: the
ring and chip panel are `palette.canvasBottom`, the ink is `palette.textBright`, the
hairline is the line's own colour. It names no size of its own either —
`LINE_PROBE_DOT_RADIUS` is `DRAWING_HANDLE_RADIUS / 2`, because a selected drawing shows a
handle at each anchor and both marks can sit on one line at once; the handle is a grab
target and the probe a read-out, so the read-out is the quieter of the pair by construction
rather than by a number that could drift from it. The chip's gap is derived from the dot and
ring for the same reason. The spec is `design/DESIGN.md` → "Hovered-line value probe" and
`design/gallery/components/line-probe.html`.

The dot arrives rather than blinking on: over `LINE_PROBE_TRANSITION_MS` the painter fades
the whole mark and grows the dot from 40% to full size on an ease-out cubic, so the movement
is mostly over within 40ms. `getLineProbeProgress` owns the clock in a ref keyed
`paneIndex:indicatorId` — paint-time state, because a transition that re-rendered React every
frame would cost more than the dot it draws. It starts when a surface goes from no dot to a
dot and restarts on a differently coloured line, so sliding along one line does not re-fade
it; it is consulted even when nothing is hovered, which is what forgets the clock so the next
hover animates again. While the transition is in flight it calls `markChartDirty` itself:
the pointer has stopped, so nothing else would ask for the next frame.

An indicator's own straight lines answer too, not only its per-bar series.
`collectIndicatorSegmentLines` takes `computed.segments` whole — the connectors a divergence
plot strokes between two pivots are trend lines spanning many columns, so they are collected
as one segment rather than per hovered bar — and `collectIndicatorGuideLines` turns
`computed.guideLines` into full-width horizontals, so RSI's 30/70 bands and MACD's zero read
like any horizontal line the user could have drawn. Guide lines are painted only on
indicator sub-panes, so only that surface collects them, and the probe takes `palette.text`
rather than the faint `palette.gridStrong` they are stroked in: like a drawing's own colour,
the probe is a highlight and does not inherit the line's alpha.

`paintDrawingsOnSurface` returns the straight lines it painted when `collectProbeSegments`
is set, so the probe reuses the painter's own projection instead of re-deriving it. Fib
levels and pattern legs come from `getFibRenderModel`/`getPatternRenderModel`, which
`getDrawingRenderedSegments` deliberately does not cover; the regression trend's three lines
come from its fitted model (`getRegressionTrendScreenModel`). Shapes are not covered by it
either — they are hit-tested as areas — so `getShapeProbeOutline` lists their straight
edges: arrow and arrow-marker (a trend line wearing an arrowhead), the rectangle, rotated
rectangle and triangle outlines, and polyline/path chains. Circle, ellipse, arc and curve
are left out on purpose: they cross a bar column at two heights, so no single value belongs
to that column.

`ChartWorkspace` owns the decision and the value read. `getLineProbePointer` suppresses the
probe while a drawing tool is armed, while a drawing or the chart is being dragged, and off
the plot; `getLineProbeColumnIndex` snaps to the bar column with the crosshair's own rule,
including columns past the last candle so an extended ray still answers. Both call sites
paint the probe inside the plot clip, after the drawings. The price pane converts the
probe's y back through `chartYToPrice` + `scaleValueToPrice` and formats with
`formatPriceForScale`, so logarithmic, percent and indexed scales label what the axis would
label; an indicator sub-pane inverts its own linear `valueToY`.

The probe is computed at paint time from `paneHoverStatesRef`, not stored in hover state: a
pointer move already marks the chart dirty, and reading it in the frame guarantees the dot
agrees with the geometry that frame was drawn with.

## Stock reliability and chart idle rendering fixes — September 12, 2026

The stock workspace owns one managed EventSource connection. Subscription edits settle for 500 ms
before opening the latest deduplicated symbol/timeframe set. The connection helper closes a failed
source before scheduling another: network failures use bounded exponential backoff, while a permanently
closed source waits 60–66 seconds because native EventSource does not expose the HTTP status or the
endpoint's `Retry-After: 60` header. The rejection cooldown belongs to the workspace and survives
subscription replacements. Disposal cancels sockets and retry timers; existing canonical revision,
deletion, and repair handlers retain ownership of candle reconciliation.

Local Next HTTP adapter tests demonstrate both six-stream concurrency rejection and 60 accepted opens
per minute with zero remaining leases. Native Chromium leaves an HTTP 429 EventSource permanently
closed. These observations explain why explicit client recovery is necessary; they do not identify
which counter caused the historical production rejections. The server admission limits are unchanged.

A cold partial stock request with fewer rows than requested and no reusable snapshot now waits for
the full refresh already in flight. Recently confirmed snapshots retain immediate preview behavior;
older snapshots get the existing 1.5-second grace against the full refresh. That age decision uses
`confirmedAt`, so degraded writes cannot make an old confirmation young. A degraded read that began
before a newer confirmation cannot overwrite it. HTTP metadata reports returned row count, latest
candle bucket time, and last known confirmation time/age separately from snapshot storage age. Candle
bucket time is not quote arrival time, and an unconfirmed fallback remains explicitly unconfirmed.

Oscillator row refs only maintain DOM references. They no longer schedule legend updates on every
ref attachment, which formed a React render loop; the workspace's existing stack-change effect still
handles legend layout updates. Price formatting reuses up to 32 Intl.NumberFormat instances, and
timezone wall-clock parts reuse up to 4,096 exact timezone/timestamp entries. Returned parts are
copied to preserve caller isolation. The existing workspace-wide canvas invalidation remains; pane
invalidation and crosshair layers are future measured improvements.

See [fixes and validation](docs/benchmarks/2026-09-12/fixes.md). These are source changes validated
locally; production deployment and market-hours equity throughput validation are separate steps.

## Chart capacity measurements — September 12, 2026

The production UI supports up to 16 chart panes. A read-only server audit and headed Playwright/CDP benchmark exercise duplicate series, all 11 timeframes, and distinct symbols for crypto and stocks. Stock measurements on this date are outside market hours; they establish loading, layout, interaction, and relay behavior, but do not establish throughput or freshness under live equity trading. See the [benchmark report and repeatable market-hours procedure](docs/benchmarks/2026-09-12/README.md).

The active Canvas 2D renderer has one workspace-wide dirty flag. React renders mark it dirty, and a dirty frame paints every price canvas and visible indicator canvas. This avoids continuous idle painting, but allows interaction in one pane to cause work across the entire grid. Indicator calculations already have a per-pane reference cache, and crypto subscription/frame batching already shares identical series. The next rendering experiment should therefore measure pane-specific invalidation and a separate transient pointer/crosshair layer within the existing chart feature boundaries.

Stock subscriptions share one browser EventSource per workspace. The server relay polls canonical tails for each request's subscription set; its process-local tail cache shares overlapping in-flight work rather than retaining completed results across poll cycles. This is a useful boundary for a shared subscription coordinator if measured concurrent-client load requires one. The audited deployment has three vCPUs, colocated application/lake/scanner/PostgreSQL services, no explicit CPU/memory limits on those principal services, and no configured Redis URL. Distributed admission/cache behavior and workload budgets must be made explicit before adding application replicas. These are scaling constraints to validate, not evidence that this single-browser test exhausted the server.

Rapid stock symbol/timeframe configuration reproducibly reached stream admission limits: a fresh 16-symbol run recorded 26 stream HTTP 429 responses while candle requests returned 200. The non-Kubernetes deployment uses the admission module's in-memory fallback when Redis is absent. Rejection responses currently do not distinguish the six-stream concurrency ceiling from the 60-opens-per-minute ceiling. Browser render readiness must therefore be checked separately from the final subscription and authoritative candle state. A stock API probe also returned a two-bar, several-days-old bootstrap with snapshot age zero before later returning current history; cache creation age is not market-data freshness. Edge status/route logs revealed failures that sparse container log classifications missed. The report documents these contracts and their measurement limits; no production architecture was changed.

## Candle data to chart pixels — September 2026

The Next.js chart's active candle path lives in `features/chart/components/chart-workspace.tsx`: the load effect shares requests through `CandleRequestPool`, calls `fetchMarketCandleBatch`, validates tuples, and writes pane-local React `chartPanes` state. Browser snapshots can seed an unconfirmed preview. Crypto WebSocket frame batches and the canonical `/api/stocks/stream` SSE relay update the same state; stock snapshot display and live confirmation are separate contracts.

`displayPanes` applies replay before `paneStatesRef` reaches the dirty-frame paint loop. `animate` calls `paintChartSurfaces` only when dirty; `drawChart` uses Canvas 2D, calculates visible indexed bars and scale geometry, then calls `drawCandleBodies` for filled candles. The reusable GPU renderer packages are a separate path. See [the source-linked candle flow report](docs/candle-rendering-flow/README.md), [flow graph](docs/candle-rendering-flow/flow.html), and [infographic](docs/candle-rendering-flow/infographic.png) for endpoint mappings, cache/confirmation branches, live updates, and exact wick/body equations.

## Layout setup theme inheritance — September 2026

`ChartAccountControls` renders Layout setup with both `header-panel` and
`layout-panel` classes. The shared header class owns its theme-aware surface-1
background mix and text-strong ink; the layout class only specializes geometry
and elevation. Layout choice and sync states use the same terminal theme tokens.
The palette reference is `design/gallery/components/menus.html#layout-setup`.

## Multi-timeframe support and resistance (SNR) — September 2026

The `sr-multi-timeframe` chart definition implements the supplied Pine retained-extreme
semantics through `packages/scanner-core/src/multi-timeframe-support-resistance.ts`.
A qualifying high/low event remains the level until another event qualifies, even after
it leaves the rolling window. Equal extremes qualify; young listings use available
history. The default lookback is 34, with six independently colored and visible normal
line series for daily, weekly and monthly resistance/support. Existing indicator
settings, series types and canvas rendering own presentation; no second renderer or
state store is introduced.

Each SNR plot also persists its display style in `IndicatorSettings.lineStyles` and
its Price line toggle in `linePriceLines`, keyed by the existing six color setting
keys. The shared ordered `INDICATOR_LINE_STYLES` contract and
`normalizeIndicatorLineStyle` accept eleven styles, safely falling back to Line
for unsupported saved values. The chart adapter maps these settings into the
existing `IndicatorLineSeries` (including `priceLine`); they never change the
computed numerical levels or scanner filtering. Continuous Line/Step/Area variants
connect missing values; explicit break variants split paths. The existing painter
handles staircase diamonds, circles/crosses, thin histogram bars, candle-width
columns and translucent zero-baseline areas. A finite positive baseline preserves
area/bar rendering on logarithmic and inverted scales. Price line extends the
latest available value as a dashed horizontal stroke, even when that value is
offscreen; hidden plots draw neither their series nor their price line.

`components/indicator-plot-style-menu.tsx` owns only ephemeral menu placement and
focus state. Its fixed menu is portaled into the existing settings dialog so it
inherits theme tokens and dialog containment while escaping the scrolling body.
It clamps to the viewport, supports radio/checkbox menu semantics and keyboard
navigation, and restores trigger focus after selection/Escape. Plot changes still
flow through workspace-owned settings, so live repaint, Cancel, Defaults and
layout persistence reuse the existing lifecycle. The menu recipe lives in
`design/gallery/components/menus.html#snr-plot-style-menu`. Painter geometry tests
and the SNR browser suite cover rendering, independent plot settings, persistence,
reset/cancel, keyboard dismissal and dark/light compact viewport placement.

`use-support-resistance-sources` shares daily history across visible SNR panes using
the chart request pool. It pages backward until an authoritative empty response,
requires live-tail confirmation, and accepts historical pages whose confirmation flag
is deliberately false. Weekly Monday-based and monthly calendar OHLCV are derived
from those daily sessions by the same shared aggregator used by the scanner.
The September 8 read-only production audit found 34,877,041 daily rows across 12,930
symbols, versus only 109 symbols with native weekly rows and 14 with monthly rows;
using native W/M as prerequisites would silently discard most of the stock universe.
The stock API accepts positive safe-integer historical timestamps, including the
lake's early-1970 rows. Visible sources refresh every minute through authoritative
suffix replacement; failed refreshes clear their readings until recovery.

Historical higher-timeframe values become available on the final chart bar of each
period. Replay supplies the actual revealed sub-bar close as an explicit cutoff,
replaces the completed provider candle with the rendered forming candle for a
matching timeframe, and excludes unrevealed source periods. Where a partial higher
period cannot be reconstructed, replay retains the last completed source value.
Live higher-timeframe values can incorporate the rendered terminal candle's extremes
only within the same source period.

Scanner SNR filters reuse the existing signed support/resistance distance contracts,
with a 1–500 lookback and D/W/M selection. Resistance distance is
`(level - price) / price * 100`; support distance is
`(price - level) / price * 100`. Field, period and timeframe identify independent
filters and sort columns. Default-34 levels are added to the daily snapshot row by
the existing background worker using complete daily history. Algorithm version v7
triggers enrichment while preserving compatible v3–v6 rows for existing filters.
SNR queries report incomplete coverage until the required levels exist; strict
exports/jobs fail instead of claiming missing rows are nonmatches.
First-day listings receive a daily OHLC/SNR snapshot even though ordinary metrics
need two bars; unavailable changes and averages remain absent. Existing missing-snapshot
queue coverage and the new missing-SNR-key check jointly disclose rebuild progress.

Custom lookbacks use the existing refinement stage before final filtering and
pagination. Indexed daily tails and database-aggregated UTC week/month windows expand
until both retained extrema are certified by events with complete lookback windows,
or the full listing history is loaded. PostgreSQL first/last OHLCV and calendar grouping
are verified against the shared daily aggregator; only the shared Pine calculation
computes levels. An incomplete first aggregated week/month cannot certify an event.

The scanner coalesces custom history work across pages and thresholds, limits distinct
background calculations to four, and returns HTTP 202 after an eight-second wait.
Browser GET polling retains the existing loading state, honors cancellation and has a
five-minute total deadline. Pending venues never produce partial combined-market rows.
Exports prewarm the same calculation through GET before their single protected POST.
Work already handed back as pending remains available for 30 seconds after completion,
so a changing market-data revision cannot starve polls or restart an immediate export;
the underlying value cache still keys its captured daily revision.

Read-only production validation evaluated all 12,750 existing scanner rows for a
35-month support-distance screen and returned 964 matches. The first cold calculation
took 117.7 seconds; with database caches warm, a fresh computation took 27.4 seconds
and a cached repeat 0.878 seconds. Actual HTTP polling returned two 202 responses then
all matches in 32.55 seconds, followed by a strict export containing the same 964 rows.
Default-34 rollout readiness took 1.99 seconds and correctly disclosed all rows awaiting
v7 enrichment. A read-only snapshot-job dry run processed 50 real daily series in 777ms:
all 50 snapshots contained six finite SNR levels, with no failed/removed rows. Process RSS
rose from 56MiB to 134MiB for that 50-symbol batch; concurrent full-history worker units
need corresponding memory headroom. These measurements validate query coverage and transport, not a deployed
v7 rebuild: release and snapshot completion are still required for live availability.


## Chart startup critical path — September 2026

This startup path was deployed on September 6, 2026 in release
`c2d65f0fded176950b03f62cd1168cbce303bf79` through the existing blue/green VM
workflow; public health and desktop/mobile browser checks verified the release.

The inline candle preflight now covers a fresh bare-homepage visit with the default
BTCUSDT/1d/300-bar request as well as recorded opening requests for returning users.
It runs only on `/`; documentation and other routes do not replay chart reads.
Fresh query-string links keep the normal client router. Adoption still requires
an exact URL and preserves authority headers, so a different symbol, layout or
requested history depth cannot consume the speculative result. Both runtime URL
validation and inline fallback serialization are bounded to candle API paths.

Chart settings and indicator settings fields are dynamically imported behind
their existing open-state guards. Search remains immediately available to preserve
the existing focus/select-on-open behavior. Fresh stock responses validate lake
tuples before racing the snapshot lookup; serialized cache persistence continues
through `after()` and keeps its shared refresh registered until completion.
Degraded responses retain their snapshot/grace/confirmation semantics.

The September 6 production audit found a separate database contention risk:
foreground market-data and background workers share a four-connection pool, with
pool-acquisition timeouts during an observed slow stock-history burst. Warm indexed
latest-520 queries took 0.5–3.5 ms. PostgreSQL remains on rotating/SSHD storage with
128 MiB buffers despite available guest RAM. The current serving topology is
Cloudflare Tunnel → Caddy → Docker blue/green app, with private service/DB hops;
Kubernetes is not the active runtime. See the [loading review](docs/reviews/2026-09-06-chart-loading-performance.md)
and [infrastructure evidence](docs/reviews/2026-09-06-chart-infrastructure.md) for
measurements, limitations and prioritized operational work. No live tuning was
applied as part of this change.

## Native mobile application — Watchlist first (September 2026)

`app/mobile` is an independent Expo SDK 57 / React Native 0.86 / React 19.2.3
application with its own pnpm boundary and lockfile, alongside `app/procharts`.
The native runtime supports Expo Go SDK 57 for email access and a ProCharting
development build for Google/GitHub authentication. Mobile uses TypeScript 6
and TypeScript-ESLint 8 while retaining the repository's ESLint 8 legacy configuration.
It starts directly on Watchlist. `app/` composes providers, the auth controller,
and a full-screen native account modal;
`features/watchlist/` owns data, selection logic, and native views;
`features/chart/` owns candle history, geometry and the chart screen; `components/`
and `theme/` own shared mobile primitives and mobile-only design tokens.
See [the mobile architecture plan](docs/mobile-architecture.md) and
[setup instructions](app/mobile/README.md).

The Watchlist now fetches real snapshots through a feature-owned adapter: native requests
call `/api/stocks/snapshots` and `/api/binance/ticker24` on the public backend (or
`EXPO_PUBLIC_API_URL`). Explicit index aliases preserve provider identity; unsupported
ATOMUSD/BTC.D rows never receive substitute prices. The catalog contains display metadata
only, with nullable values and loading/ready/stale/unavailable/unsupported status.

`use-watchlist-quotes` owns one cancellable loop for the active collection, polling 30 seconds
after completion, pausing in background and refreshing on foreground or user request. Venue
reads run concurrently with 12-second deadlines and validation at the wire boundary. Failed
reads retain last values as stale. Open detail sheets resolve the selected symbol from current
state rather than holding an outdated quote object. Receipt time is shown as Fetched; existing
backend routes expose neither market timestamps nor upstream cache age, so the app warns that
prices may be delayed. Stock session labels reflect the backend response.

Native quote text occupies its whole allocated column with right alignment and natural line
height. Fixed price/change line heights made iOS auto-fit shrink BTC to approximately 4px
when a loading placeholder became a price; natural line measurement fixes that transition.

### Symbol page, Chart tab and chart sheets (September 2026)

Tapping a watchlist row opens a full-screen **symbol page** laid out after the
2026-09-15 recording of TradingView's iOS app; only features the project already had
were carried across (no trade, news, drawings, indicators or alerts). The page keeps
the 48px header with Back and the overflow control that opens the quote-details
sheet, then the row's badge beside the full name and a `SYMBOL · kind` line with a
session dot, the 32px quote with its unit and a labelled range return, a plot, and
the range row `1D 5D 1M 3M YTD 1Y 5Y All` ending in an expand control. The expand
control and the bottom bar's **Chart** cell open the **Chart tab**: the plot to every
edge with a legend, a last-price tag on the axis, and a 52px toolbar whose symbol
opens search, whose interval opens the interval sheet, and whose `⋯` opens the
chart-tools sheet (chart type, symbol details, change symbol, interval); fullscreen
hides the bottom bar. The Chart cell is live from the start and opens the last
charted symbol or the collection's first row. Both screens render inside one modal
over the watchlist, which owns the route (`symbol` | `chart` | closed) and the
charted symbol.

`features/chart/` is split so that everything decidable without a device is pure.
`lib/timeframes.ts` resolves a range or an interval to one history request: ranges
carry bar counts per venue — a stock's day is 78 five-minute bars, a pair's is 288 —
and YTD counts days since 1 January; the eleven sheet intervals are exactly the set
`/api/stocks` and `/api/binance` both accept, so ticks, seconds and ranges are not
offered. `lib/chart-geometry.ts` turns candles into the shapes drawn — grid ticks on
half pixels, bodies at 70% of the column pitch with a 1px floor, a 4% padded range,
a left or right gutter, close polyline and area paths, the previous-close rule and
the last-price tag — and `candleIndexAt` maps a finger to a column; all unit-tested.
`components/candle-chart.tsx` measures itself, draws with `react-native-svg`, and
owns the gestures through the responder system. It has two interactions: `scrub`
(the symbol page) turns any drag into the crosshair, shown in a tooltip card; `navigate`
(the Chart tab) keeps a `ChartViewport` — a `{start, count}` window over the 500 loaded
bars, opening on the newest 150 — that one finger pans and two fingers pinch around
their focal column, while a finger held 350ms without moving becomes the crosshair and
reads the bar into the legend. The window math is pure in `lib/chart-viewport.ts`
(clamped to the series on the left, allowed past the last bar on the right with five
bars kept, ten bars to the whole series on a pinch) and the geometry takes `columns`
and `lastClose` so a window past the end keeps its pitch and the last-price tag stays
on the axis, clamped, with its rule drawn only while the price is inside the range.
Past 400 days on screen the time axis labels months and years. Older history beyond
the 500 loaded bars is not paged in yet. `lib/quote-presentation.ts`
derives the unit (`USD`, or a pair's quote asset), the change suffix (`today`, or `24h`
for Binance's rolling change), the previous close and the range return. The header
numbers stay the quote; the range return is the one derived figure and is labelled
for the range it measures.

Symbol search (`api/search-api.ts`, `lib/use-symbol-search.ts`) reads the website's
`/api/symbols/search` for stocks and indices and filters the Binance spot catalog from
`/api/binance/tickers` on the device, one catalog per app session. A result the active
collection already carries — matched through `getQuoteRequest`, so `^GSPC` finds the
SPX row — charts that row; any other becomes a metadata-only asset with explicit
venue routing, quoted by `lib/use-symbol-quote.ts` on the collection's 30-second
cadence. Adding a searched symbol to a watchlist is not offered because the native
app has no membership editing. Metro's preview proxy allowlists the two search GETs
beside the quote and history paths. The design spec is `design/DESIGN.md` "Native
app symbol page, Chart tab and chart sheets"; the gallery page
`design/gallery/components/native-symbol-page.html` carries the reference geometry
for both plots.

The Expo web preview uses an allowlisted Metro proxy because the deployed API has
no browser CORS allowance: quote and candle requests remain GET-only, while account requests
permit only the supported auth paths and methods. Native calls bypass that proxy;
exported web hosting must reverse-proxy those paths. No Next.js runtime, provider
secrets or web-renderer modules enter the native bundle. Native quote contracts
remain feature-owned instead of importing the web quote type's component dependency.
Account watchlist membership now uses the same `public.user_watchlists` row as
the website. Migration `028_user_watchlists.sql` stores one atomic library per
user (`lists`, `active_id`) with owner-only RLS. Shared pure DTO validation lives
in `app/procharts/types/saved-watchlists.ts`; native never imports web components.
The website's feature-owned persistence controller hydrates the database before
allowing changes, serializes writes, isolates owner caches, and imports legacy
browser membership only when no account row exists. The first resolved account
claims that legacy browser library; existing cloud data always wins initialization.
Failed writes retain a pending owner cache and expose Retry. Website refreshes
on focus, online and visibility changes.

The mobile screen remounts on account changes and reads the authenticated library
on login, foreground, manual refresh and every 15 seconds while active. It never
uploads sample lists. Signed out there is exactly one collection, named `Watchlist`
like the website's own default list, holding every seeded symbol across its market,
Stocks and Crypto groups — the four category tabs it used to offer were the only
place in the product that invented a tab strip for an unauthenticated visitor, and
they made the seeded crypto rows reachable only from a tab the website has no
equivalent of. Signed-out samples are explicitly labeled; authenticated
loading, missing/empty libraries and read failures never fall back to them. Native
collection names, section names and member order come from the saved library.
Search, sorting and the selected collection remain local presentation choices. Symbol
identity retains the website's venue prefix, separately from the displayed ticker;
Yahoo venue families and Binance spot route to exact provider symbols, while
unsupported venues remain visible without substituting another exchange's price.
Quote transport refreshes only active members. Account reads have a 15-second
deadline and visible retry; SDK retries are disabled for native database requests.
Metro permits authenticated GET only for `/rest/v1/user_watchlists`, forwarding
only required headers; native reads go straight to the same website gateway.
The account persistence release was deployed on September 7, 2026 as
`c50a86ab6fba8c97a480a5514bc4f6581d625102`; migration, transactional RLS checks
and a real Brave-to-database library migration were verified.

The native Menu and web Menu are different renderers of the same account service.
`features/auth` owns native Google/GitHub authorization, email login, signup,
recovery, session persistence and logout through the existing Supabase gateway.
Signup and recovery return to the
website's confirmation/reset pages. Native sessions use Expo SecureStore and
foreground-only refresh; browser preview uses its own origin's storage. These
are separate device sessions for the same account database, not copied browser
sessions or another auth project. Shared pure password policy and public-key
validation are reused without importing web UI or a Next.js dependency.

`/api/auth/config` exposes only the existing server-resolved public URL and
publishable key. Native bootstrap validates the origin/key and supports an explicit
public build-key override for older backend deployments. Administrative keys are
rejected. Google/GitHub use a system browser session in the installed/development
app and a transient PKCE client, leaving the existing email-link behavior intact.
The website's `/auth/mobile-callback` route relays only a one-time code or bounded
provider error plus the per-attempt state to the fixed `procharting://auth/callback`
destination. The app validates the callback and exchanges the code before adopting
the session into the main SecureStore-backed client. Browser provider secrets stay
on the existing Supabase backend. The callback route is deployed with the website;
the gateway already accepts redirects on its configured website host.

Expo Go cannot register the custom OAuth callback scheme. It and the native web
preview give explicit provider-runtime guidance while retaining email account
access. `expo-dev-client` and the existing app scheme provide the supported native
development path. Website Google/GitHub authentication remains its existing renderer.

Metro serves the `app/mobile` directory of the checkout where it starts. Deploying
Next.js or changing another checkout cannot update that bundle. Native delivery
must update the intended Metro worktree, install changed dependencies, and open its
current QR code or URL. Explicit `--go` / `--dev-client` startup selects the runtime;
the installed development app connects to that server over the LAN. Local iPhone
signing uses the Personal Team in the ignored generated iOS project. Installation
also requires the phone to trust its developer profile before the app can launch.

## Account-owned saved chart layouts

`features/chart/lib/use-chart-layout-persistence.ts` subscribes the workspace to
one `ChartLayoutController` instance per authenticated user. The controller owns
local hydration, cloud hydration, upload acknowledgements, active-layout selection,
failure status and a serialized mutation queue. Replacing an account disposes its
controller and aborts its requests; owner checks also reject stale callbacks before
requests, between dependent writes, and before applying results. The initial cloud
read must succeed before uploads or automatic autosave can adopt a default seed.

`features/chart/lib/chart-layout-storage.ts` stores `{ layouts, activeId }` under
`procharting.chartLayouts:user:<encoded user ID>` or `procharting.chartLayouts:guest`.
Account caches never fall back to another account or the old ownerless array.
Legacy `procharting.chartLayouts` and `procharting.activeChartLayoutId` remain intact
for guest restoration and an explicit **Import browser layouts** action. Import
creates fresh layout identities, avoiding collisions with existing account layouts.
Shared pane/layout snapshot contracts now live in `types/saved-chart-layouts.ts`.

A separate versioned presentation cache preserves first paint using only theme,
chart style, and pane symbol/timeframe pairs from a ready selected layout. It
contains no layout IDs, indicators, drawings, or account details and never feeds
account hydration, merging, uploads, or imports. Cached snapshots that fail migration
or restoration use a temporary default without overwriting their bytes before
account recovery. A failed legacy import preserves the existing account library.

Saved-layout deletion is pessimistic: the row stays available until the awaited
Supabase tombstone succeeds. Saves and deletions share one queue, so an earlier
upsert cannot follow a completed deletion. Failure keeps the row and exposes a
retry message; the existing Remove action retries it. Deleting the active layout
restores its successor before autosave can capture the old chart under that ID.
Account load/save failures expose **Retry sync**; an online transition also retries
load/save work. Account layout reads disable the SDK's hidden retries so the
controller can present the failure and own recovery explicitly.

This is the first implementation slice of the September compliance review. It
isolates persistence lifecycle ownership; chart rendering and most UI state still
belong to the workspace fiber. Backtester authorization and broader render-boundary
refactoring remain separate work. The concurrent scanner 52-week high/low feature
is outside this change.

## Chart workspace ownership — review baseline, September 2026

`features/chart/components/chart-workspace.tsx` remains the main client state and
lifecycle owner. At the `05de2f3` review baseline it contains 15,567 lines;
`ChartWorkspaceContent` owns 114 direct state hooks, 95 refs, and 49 effects.
`ChartStage` receives 98 props. Existing component and controller extractions
preserve parent-fiber ownership; moving more code into a hook called by the same
workspace does not by itself isolate React renders. Earlier phase-specific counts
below describe their historical checkpoints.

At that baseline account-layout hydration, upload and deletion ran inside the
component. The review identified an upload-before-hydration race, unscoped account
bookkeeping, and an unexecuted deletion thenable; the controller described above
addresses those defects. Missing backtester ownership and download authorization
remain open findings.
See [the compliance review](docs/reviews/2026-09-05-claude-compliance.md) for evidence,
verification limits and the proposed sequence of focused changes.

## API failures and anonymous stock streams

`app/procharts/lib/api-error.ts` defines locally generated API failures as
`{ error: { code, message } }`. The backtester proxy and anonymous admission limiter
use this contract for body-size limits, timeouts, connection failures, throttling,
and unavailable admission storage. Raw upstream responses remain streamed through
with their status and retry metadata; browser readers accept both structured and
legacy string errors, with a plain fallback for non-JSON proxy responses.

Anonymous stock SSE admission allows six concurrent streams and 60 opens per minute
per trusted client address. Each admitted response closes after at most 14 minutes,
before its 15-minute concurrency lease expires. Native EventSource reconnects and
receives a fresh snapshot under a new admission. Abort, cancellation, and timed EOF
share cleanup that closes the response, clears polling/heartbeat/lifetime timers,
and releases the lease once. Requests aborted while awaiting admission never start
polling. Without a configured trusted address header the stream retains the existing
unknown-address admission policy so unrelated users do not share a six-stream cap.

Limiter failures expose `Retry-After` as delay seconds and `X-RateLimit-Reset` as
Unix epoch seconds. The app CI gate runs API-error, backtester-proxy, stock-stream,
and canvas-token contract tests; changing only `design/tokens.css` also triggers it.
The broader legacy lint audit remains advisory and is not a compliance guarantee.

## Repository and Next.js module boundaries

ProCharting is a pnpm monorepo with three intentionally different ownership
layers:

- `app/procharts` is the Next.js 15 App Router application. Files under `app/`
  own route contracts, metadata, layouts, middleware, and route handlers; they
  do not own the interactive page implementations.
- `app/procharts/features/<domain>` owns cohesive application features. The
  chart, scanner, backtester, authentication, strategy, and indicator domains
  keep their client components, feature-local CSS, presentation helpers,
  configuration, and browser persistence at this layer. Imports flow from
  `app` to `features` to shared `lib` infrastructure. Features use direct
  imports instead of barrels so client/server boundaries remain visible.
- `packages/*` and `services/market-data` retain their existing independent
  build, public API, worker/renderer, and deployment boundaries. Application
  feature organization does not leak into these lower-level packages or the
  separately deployed data service.

The `/`, `/scanner`, and `/backtester` route pages are thin Server Component
composition modules. Their interactive implementations remain client-owned by
`ChartWorkspace`, `ScannerClient`, and `BacktesterClient`, preserving the
original hydration boundaries. Scanner preset storage and filter migration stay
under `features/scanner/lib` with the existing `procharting.scannerPresets` key
and merge semantics; browser requests/downloads live under
`features/scanner/services`, and the header, notices, view bar, and result table
are stateless feature components. Backtester request/polling/cancellation
orchestration remains in `BacktesterClient`; overview/guide composition,
symbols, trades, and empty states are separate components backed by pure
`resultPresentation.ts` formatters and table definitions. The admin users route
keeps authentication and rendering in the route module while its server-only
Supabase query/model boundary is co-located beside it.

All route-level product headers render the shared
`app/procharts/components/brand-logo.tsx` component, whose single
`PROCHARTING_LOGO_SRC` constant owns the public vector asset path. Chart,
Scanner, Backtester, and Admin supply only their feature-local sizing class; the
logo stays transparent on every surface, with Scanner and Backtester using the
main chart's outline shadow for contrast on light headers. Context labels such
as Screener, Advanced backtesting, and Admin remain page-owned rather than being
embedded in a second brand treatment.

Reusable, non-domain controls live in `app/procharts/components/ui` as
copy-owned shadcn/ui primitives, configured by `components.json` and composed
with the canonical `cn` helper in `lib/utils.ts`. Adoption is intentionally
selective: generic admin form buttons and inputs use the primitives through a
legacy-compatible variant that preserves the existing tag/class/CSS contract.
Their default variants map shadcn's semantic Tailwind colors onto the existing
product palette in `app/globals.css`, so later generic use has complete focus,
border, foreground, and state styling without introducing a second theme.
Chart rails, canvas overlays, scanner tables, backtester ledgers, and native
dialog workflows remain domain components because their behavior and markup are
part of the product contract rather than generic design-system controls.

`components/ui/skeleton.tsx` is the one primitive there that is hand-authored
against design tokens rather than copied from shadcn, because every layer
consumes it: the auth gates, the chart pane, the widget bar, the scanner table
and the backtester ledgers. It is content-shaped by contract — the caller passes
the width and height of whatever it stands in for, so the component owns a
radius and a fill but never a dimension, and a row cannot reflow when its value
arrives. Its 140ms anti-strobe delay lives in the CSS (`--motion-skeleton-in`),
so callers must not debounce around it. `components/app-shell-skeleton.tsx`
composes it into the two whole-page loading frames (`ChartShellSkeleton`,
`WorkbenchShellSkeleton`) plus the `ChartFieldSkeleton` that the chart pane and
the chart shell share; it sits at the top level rather than in `features/chart`
so `features/auth` can consume it without crossing into another feature.

Loading is a first-class state across the app rather than a per-surface
improvisation. `EmailConfirmationGuard` and `AuthGate` render their
destination's own frame while `getSession()` is in flight — the guard reads the
pathname so `/scanner` and `/backtester` get the workbench frame instead of the
chart's, in the chart's theme for `/scanner` and light for `/backtester`.
Surfaces that could not distinguish "not fetched yet" from "fetched, no value"
were given the missing flag rather than being styled around it: `watchlistStockQuotesSettled` /
`watchlistCryptoQuotesSettled` and `assetDetailsLoading` in `ChartWorkspace`,
consumed through `isQuotePending()` and rendered by
`features/chart/components/widgetbar-value.tsx`, whose `WbValue` makes the fork
at the call site because the `widgetbar-format.ts` formatters only ever see a
non-finite number. `WB_NO_VALUE` is the shared em-dash sentinel those two sides
agree on. Panels that previously rendered their *empty* state mid-fetch — the
alerts panel, the community indicator catalog, the backtester trades and
symbols ledgers — now separate the two, because claiming there is nothing here
is a claim the code has not earned while a read is still out.

`ChartWorkspace` intentionally remains the largest application module, but it no
longer owns unrelated browser/infrastructure concerns. Chart layout definitions,
venue/endpoint routing, timeframe constants, candle transport/normalization,
market types, canvas text/font helpers, chart rendering geometry types, numeric
and color primitives, price-scale geometry, price and compact-number formatting,
every price-series painter, and account-event transport live under
`features/chart/{lib,services,types}`.
`features/chart/lib/canvas-text.ts` owns the per-frame font stack resolution and
text-fitting helpers (`getUiFontStack` caches the resolved `--font-ui` stack once
at module scope); `features/chart/types/rendering.ts` owns the chart-frame
vocabulary — `ThemeName`, `Palette`, `ViewRange`, `PriceRange`,
`PriceScaleMode`, `PriceScalePosition`, `PriceScaleAppearance`,
`ChartCanvasArea`, `CanvasDrawSize`, `ChartInteractionBounds`,
`OscillatorPaneArea`, `ChartVisualLayout`, `MousePosition`, `RailZoomMarquee`,
`ChartSettingsState`, `ChartPointerArea`, `PaneHoverState`, `IndicatorLegendValue`
(one legend/data-window row: a label, a color and the hovered bar's value) and the
`DrawingDragMode`/`DrawingHitTarget`/`DrawingHoverTarget` trio it names.
`lib/math.ts` holds `clamp` and the mandatory `minOf`/`maxOf` loop helpers,
`lib/color.ts` holds `colorToInputValue`/`hexToRgba` (it imports math, because
color clamps its parsed rgb channels), `lib/price-scale.ts` holds the price↔y
and scale-mode geometry, `lib/price-format.ts` holds decimal learning and
price formatting on top of it, and `lib/number-format.ts` holds `formatCompact`
for volume and count labels. `lib/plot-geometry.ts` holds the device-pixel plot
clip and edge test (`clipToPlotArea`, `isVerticalPlotStrokeVisible`);
`lib/price-axis.ts` holds the axis's own geometry and styling — the width
constants, `PriceAxisRenderMetrics` and `getPriceAxisRenderMetrics`,
`getDynamicPriceAxisWidth`, `getRenderedPriceAxisWidth`, the non-overlap
`layoutPriceAxisLabels`, the tick geometry `createPriceTicks` shares with the
oscillator scales (its `calculateNiceInterval` stays private, since
`createPriceTicks` is its only caller), and the `PRICE_SCALE_TEXT_COLORS`/
`PRICE_SCALE_FONT_WEIGHT`/`LAST_PRICE_TEXT_COLOR` constants; `lib/time-format.ts`
holds `formatCountdown`, `formatReplayBadgeDate` and `formatAxisTimeLabel` (the
time-axis badge's own label, date-only on `1d`/`1w`/`1M`), which share one
private badge-date builder. Together these exist so a
painter module can name its parameter types and call the helpers without
importing from a component module.

`features/chart/types/drawing-tools.ts` owns the drawing-tool vocabulary —
`DrawingToolId` (the ~85-member union every drawing path is keyed by),
`IconDrawingToolId`, `IconToolTab`, and the
`DrawingMenuToolEntry`/`DrawingMenuSectionEntry`/`DrawingMenuEntry` and
`CursorMenuEntry` menu shapes. `features/chart/data/drawing-tool-catalog.tsx`
owns the static catalog those types describe: `CURSOR_TOOL_LABELS`,
`CURSOR_MENU_ENTRIES`, `CURSOR_TOOL_ICONS` and the two favorite-star glyphs;
`DRAWING_TOOL_LABELS`; the six
`LINE`/`FIB`/`PATTERN`/`FORECAST`/`SHAPE`/`TEXT_TOOL_MENU_ENTRIES` arrays with
their matching `*_TOOL_ICONS` maps; `ICON_TOOL_TABS`/`ICON_TOOL_ICONS`; and the
`DRAWING_TOOL_SHORTCUTS` table folded out of them (its
`ALL_DRAWING_MENU_ENTRIES` input stays private, the way `calculateNiceInterval`
does, because the shortcut table is its only reader). It is pure data plus
inline SVG — no component state is read — which is what lets a tool-menu
component render an entry without importing back into `ChartWorkspace` and
forming a cycle. It joins the generated synchronous `data/emoji-data.ts` and
`data/icon-data.ts` modules plus their picker-only `data/emoji-picker-data.ts`
and `data/icon-picker-data.ts` companions under the same
`features/chart/data/` roof. `scripts/gen-emoji-data.mjs` and
`scripts/gen-icon-data.mjs` own both halves of each boundary.

`components/drawing-tool-menu-items.tsx` holds the three leaf items the rail
renders in a loop — `EmojiGlyphCell` (one cell in the icon/sticker picker),
`DrawingMenuEntryItem` (one row in a drawing-tool dropdown, section or tool) and
`CursorMenuEntryItem` (one row in the cursor menu, including its hover-revealed
favorite star). Each takes exactly the component-scope names its body used to
close over, and **none of them owns state**: they call setters that still live in
`ChartWorkspace`, so a click re-renders the workspace and the render-loop dirty
gate still fires. That is the constraint every remaining `renderXxx` extraction
has to respect — see "Chart Render Loop Contract" below.

The list `key` sits on the component element at the call site rather than on the
element the component returns, which is where React reads it once a component
sits in between. The keys are unchanged (`char`; `entry.id`, or `entry.label`
for a section row; `divider-${index}` for a cursor divider), so ordering and
reconciliation are unchanged.

`components/drawing-tool-rail.tsx` has `DrawingToolRail`, TradingView's left rail:
the cursor control and its flyout, the seven tool-family group buttons with their
dropdowns, Measure, the rail's own zoom in/out, and the magnet-mode control. Each
group button shows `visibleXTool` — the active tool when it belongs to that
family, otherwise the family's `lastXTool` — which is why picking a tool relabels
its group. The `renderDrawingMenuEntry` and `renderCursorMenuEntry` loop bodies and
`handleCursorMainButtonClick` are locals of this module rather than props, because
every one of their callers is inside it; the same rule moved
`DRAWING_MAGNET_MODE_LABELS` and `DRAWING_MAGNET_MENU_ENTRIES` in, since nothing
else read them. The seven `is*DrawingTool` predicates stay in `ChartWorkspace`
(each keeps other callers) and arrive as props, with `isIconDrawingTool` keeping its
`kind is IconDrawingToolId` guard signature because `visibleIconTool` indexes
`ICON_TOOL_ICONS`. It names neither `ChartPaneState`, `ViewRange` nor `PriceRange`:
`activePane` and `railZoomHistory` are structural stand-ins for the one field each
that the body actually reads.

`components/icon-tool-menu.tsx` has `IconToolMenu`, the rail's Icons flyout.
`ChartWorkspace` declares it with one direct literal `next/dynamic` import, and
the rail still calls its `renderIconToolMenu` prop only behind the existing
`activeDrawingMenu === 'icon-tools'` guard. The parent continues to own every
picker state, ref, handler and effect; it reads only the small synchronous
`DEFAULT_EMOJI_CATEGORY_ID` and `DEFAULT_ICON_CATEGORY_ID` constants for
initialization and reset. The menu is the sole consumer of the picker-only
category modules. Emojis and Icons show a category bar of scroll-to anchors over
one continuous section-headed scroll — TradingView's shape, not a per-category
swap — while Stickers has no category bar at all. Emoji and sticker cells are
full-colour Twemoji images; icon cells are inline SVG data URIs tinted with the
theme foreground, so the tab you are on decides which of the two cell shapes
renders. `DrawingMenuId` lives in `types/drawing-tools.ts` next to `IconToolTab`,
since both this module and the rail name it in their props.

The generated split deliberately leaves Twemoji URL helpers and the full
76-glyph icon lookup synchronous, because `text-drawing-model.ts` must paint a
saved emoji or `icon:<id>` before the picker has ever opened. The synchronous
generated path is now **34,953 source bytes** (`emoji-data.ts` 1,259 plus
`icon-data.ts` 33,694); the picker-only modules are 68,179 and 4,368 bytes. A
clean production build reduced `/page` initial JavaScript from **1,395,511** to
**1,314,793 bytes** and its largest initial chunk from **782,222** to **701,480
bytes** (187,087 gzip / 150,777 Brotli). The picker is a separate **82,540-byte**
chunk (19,558 gzip / 15,623 Brotli), absent from the initial route manifest and
requested once on first open. Mechanical comparison preserves all 1,898
emojis, 76 icons, 30 stickers, category order, helper outputs and SVG rendering.

None of the three is wrapped in `React.memo`, deliberately. The only credible
candidate, `EmojiGlyphCell`, was measured in a production Chromium workload
that mounted all 1,898 cells twice and triggered five active-pane parent renders
per sample. The smallest experiment memoized only that cell and stabilized
`selectIconDrawingItem` through a latest `selectDrawingTool` ref. Its 10-sample
CDP `ScriptDuration` median was **144.398 ms**, versus **147.485 ms** in the
initial untouched build and **153.286 ms** after exact source restoration. The
combined 20-sample untouched median was **148.893 ms**, making the apparent gain
only **4.495 ms / 3.02%** — below the predeclared 5 ms and 10% gates — while
layout medians stayed effectively identical. Cell-count and pane-switch canaries
failed at the intended 1,899-vs-1,898 and 5-vs-4 assertions, then returned green
after restoration. A focused production proof created the stable callback with
pane one explicitly active, activated pane two and selected an emoji; a
temporary internal probe directly observed
`drawingDragRef.current.paneIndex === 1`, and a placement check persisted the
drawing at `paneIndex: 1`. The latest-ref path therefore did not capture
mount-time state. Both TypeScript files returned to their original hashes, so
no memo or callback/ref path landed. The fresh handler is therefore a measured
tradeoff, not an unexamined memoization opportunity; the other two leaf items
remain explicitly out of scope.

`features/chart/types/drawings.ts` owns what a drawing _is_ — `ChartDrawing`,
`ChartDrawingAnchor`, `DrawingFibLevel`, `DrawingPatternBar`,
`DrawingStatsState`, `DrawingTextEditorState`, `ContentToolDialogState`, and the
small style, alert, stats and visibility unions those fields are keyed on.
`features/chart/lib/text-drawing-model.ts` owns the layout for the text family
(text, note, callout, comment, signpost, pin, price label, table, and the
image/post/idea cards): `getTextDrawingRenderModel` turns a drawing plus its
screen-space anchors into the boxes, polygons, text blocks, images and hit
targets that both the canvas painter and the inline editor read. It is pure
geometry over a `ChartDrawing`, so its text-measuring `CanvasRenderingContext2D`
is a module-scoped cache, the way `resolvedUiFontStack` is in `lib/canvas-text.ts`.
Only the entry point, the table limits and the four card constants with callers
left in `ChartWorkspace` are exported; the five measuring helpers and the icon
image resolver had no callers outside the block and stay private.

`components/drawing-text-editor.tsx` is the `<textarea>` overlaid on a
text-family drawing while it is being edited. It owns no state — the draft lives
in `ChartWorkspace`'s `drawingTextEditor`, so each keystroke re-renders the
workspace and the dirty gate still fires — and returns `null` unless the editor
is open on _this_ pane and surface, which is what lets the price pane and every
indicator pane render one unconditionally. Note that committing an _empty_ Text
drawing deletes it, matching TradingView; that is intended, not a lost edit.

No spec covers any of this: the only drawing kinds the e2e suite ever picks are
Trendline, Arrow, the trend-based fib extension and the three tools below, so no text
drawing exists during a run and the model never executes. Verify changes here by placing one through the "Text and notes" menu
and asserting the editor's box is non-trivial and that the committed text raises
the plot's non-background pixel count.

The parallel channel, the regression trend and the info line follow TradingView's own
models (ground truth: its recordings and the defaults its site ships; pinned by
`tests/drawing-tv-parity.test.mts` and `tests/e2e/drawing-tv-parity.spec.ts`):

- **Parallel channel** (`features/chart/lib/parallel-channel.ts`). Three stored anchors,
  the third at the first one's time. The width is a vertical offset in price-scale space,
  so both rails end at the base anchors' times and stay straight on log and percent scales;
  `getParallelChannelOffsetY` measures it at the third point's x, so channels saved before
  the third point was normalised keep their rails. `getParallelChannelHandles` (in
  `drawing-geometry.ts`) derives six handles: four corner circles and two rounded-square
  rail midpoints, which are new `DrawingDragMode` targets (`channel-upper-end`,
  `channel-upper-mid`, `channel-base-mid`). `dragParallelChannelHandle` applies
  TradingView's rules — a corner moves its side's pair and keeps the width, a rail midpoint
  moves only that rail through the pointer — and the workspace hands it the surface's scale
  (`getDrawingChannelScale`), falling back to price space where a log scale has no value. When
  extended, every level runs to the pane edge on its own. The dashed 1px midline is on for new
  channels, the painter labels all four corners on the price axis through the env's `yToPrice`,
  and a Coordinates edit of #1's bar carries the width point with it.
- **Regression trend** (`computeRegressionTrend` in `drawing-analytics.ts`). Two anchors
  stored as whole bars, so their time is the bar's open and a newer intraday bar cannot take
  one over; a placed or dragged end never goes past the last bar, a body drag keeps its span,
  an end that did not move keeps its time even outside the loaded history, and two ends on one
  bar are refused (`fitRegressionTrendAnchors`). The fit is ordinary least squares of the closes over the inclusive bar range, with bands at
  ±2 sample standard deviations of the residuals and Pearson's R printed as |r|, unrounded.
  The painter recomputes it from `env.candles` on every frame and the hit test from the
  pane's candles (`getRegressionTrendHitModel`); stored anchor prices are set to the fitted
  ends for the Coordinates tab and the axis, and nothing reads them back into the fit. It is
  a price-pane-only tool: saved three-anchor regressions keep their first two anchors, and
  one saved on an indicator pane moves to the price pane.
- **Stats card** (`features/chart/lib/drawing-stats.ts`). The info line's always-on label,
  also used by a trend line whose stats are on: three rows (price range / percent / ticks,
  bars / calendar span / on-screen distance, on-screen angle) laid out and placed as
  TradingView does (`center`: 12px right of the midpoint, on the side the segment does not
  cross; only these two tools offer that position). `buildDrawingStatsRows` and
  `getDrawingStatsCardLayout` are shared by the painter and the workspace hit test, so pointing
  at the card grabs the line. Info lines last saved before the card shipped move from the old
  default position, `right`, to `center` on load. Its colours are the
  `--chart-drawing-stats-*` tokens (`design/gallery/components/drawing-stats-card.html`).

`components/pane-overlays.tsx` is what sits on top of one pane's canvas, and it
is the fan-out point for everything above: the instrument and indicator legends
and their context menu, the selected-drawing toolbar, the inline text editor, the
rail's zoom marquee, and the pane's loading / error / empty states. The five
sub-surfaces arrive as `(paneIndex) => ReactNode` render props rather than as
elements, so only what a pane needs is built. It reads the panes structurally —
`{ loading, error, candles }` — rather than naming `ChartPaneState`, which is
still parked in `ChartWorkspace`.

It is the only path to the two legends and the drawing toolbar, so the green
specs that assert those (`stock-symbols.spec.ts:424` on the OHLC legend,
`indicator-pane-sizes.spec.ts:343` on the toolbar) cover its mount. Its own three
state panels and the zoom marquee have no spec — the two that mention "Loading
market data" assert its absence — so changes there need a probe.

Nothing layered over a pane canvas may be hit-testable. The canvas is the only
element that sees the pointer, and every crosshair, legend readout, drawing hit
test, price-scale drag and time-scale drag is derived from its own `mousemove`;
an invisible overlay above it silently deletes all of them inside its own box.
`.chart-navigation-controls-trigger` — the 72px band at the bottom of the pane
stack that reveals the zoom/scroll cluster — is therefore `pointer-events: none`
and exists for geometry only. `ChartPane` hit-tests that band's rect from a
`mousemove` that bubbles up out of the canvas and toggles
`data-nav-controls="visible"` on `.chart-pane-stack`, which is what the CSS
reveal keys off. The same rule is why the band is offset by
`getPaneTimeScaleBottomOffset`: before it was made pointer-transparent it also
covered collapsed pane rows and blocked their hover controls.

`components/chart-stage.tsx` now owns the complete chart-stage composition: the
layout grid and pane-stack rows, `ChartPane`/`PaneControls`, the price-scale menu
portals, the drawing rail, widget bar, replay toolbar and the replay/editor/
Strategy-Lab tail. It is a module-level, stateless component. Its generic
`TPane extends ChartStagePane` exposes only the pane fields the copied JSX reads
while preserving the concrete pane type needed by `getCanvasCursor`. At the 6.4c
boundary, the private `ChartPaneState` and every state/ref/handler still remained
on the `ChartWorkspaceContent` fiber; later custom hooks preserve that same
parent-fiber ownership.
The six section helpers still arrive as render props, with `renderReplayDialogs`
following the section exactly where it did before. Neither the component nor
its render-time handler surface is memoized, because those closures do not offer
a meaningful shallow-comparison bailout.

The Indicator Editor and Strategy Lab dynamic declarations moved with their
render sites, and both boolean guards remain outside the lazy components so the
chunks are absent until first open. The stage-private navigation zoom factor and
price-scale label/line catalogs moved into the component; the mode catalog is in
`data/price-scale-options.ts` because both the stage menu and the parent's
persistence validator read it through direct imports. The stage extraction moved
no hooks: the post-6.4c workspace still had 108 `useState`, 80 `useRef`, and 56
`useEffect` calls. Phase 6.5a subsequently moved the price-scale settings-menu
controller into `lib/use-price-scale-settings-menu-controller.ts`, leaving the
workspace at **104 `useState`, 76 `useRef`, and 53 `useEffect` calls** and 16,214
lines. The hook owns exactly the menu's four states, four DOM-ref collections,
five keyboard/open/close handlers, popup dismiss registration and three
focus/positioning effects. It takes only the latest pane ref, narrowed to the
price-scale side needed for placement, and returns the existing 17 bindings by
their original names. `ChartWorkspaceContent` still invokes it directly and
passes those bindings through to `ChartStage`; neither the stage nor another
child gained state ownership.

Phase 6.5b subsequently moved the widget-bar geometry controller into
`lib/use-widgetbar-resize-controller.ts`. That hook owns exactly the existing
`watchlistSplit` and `widgetbarWidth` states, shared `widgetbarPagesRef`, and the
two pointer-drag handlers. It accepts no input and returns exactly those five
public bindings while keeping both setters private. The 302/0.5 initial values,
rounded 204–520 width clamp, 0.15–0.85 split clamp, pointer-down geometry
capture, `preventDefault()` and `window` pointermove/pointerup lifecycle are
unchanged — the clamps and defaults now live in `lib/workspace-ui-state.ts` so the
drag and the stored-value parser cannot disagree. Both sizes are persisted, which
cost the hook one mount effect that hydrates from storage (after mount, so the
server and first client render match) and one `persistWorkspaceUiState` call in
each handler's `pointerup`. Writing on release only, and re-deriving the committed
value from the up event, mirrors the column-resize drag's `phase === 'end'`; a
write per `pointermove` would hit storage dozens of times per gesture. The hook is invoked
directly by `ChartWorkspaceContent`; `Widgetbar`, `WatchlistPage`, `ChartStage`
and their prop wiring remain unchanged. The workspace is now **16,181 lines**
with **102 `useState`, 75 `useRef`, and 53 `useEffect` calls**.

The measured post-6.5b survey closes phase 6 rather than manufacturing a 6.5c
mega-hook. Symbol search shares its catalog writer with stock-resolution paths
and its focus lifecycle with the header panel; replay crosses display
derivation, keyboard/pointer input, timers, sub-bar fetch/cache and live-follow
refs; and watchlist quote/detail state has multiple independent transport and
detail writers. None is a smaller cohesive controller with an honest input and
return surface. The subsequent generated emoji/icon picker-data split is also
closed above; it changed the bundle boundary without moving state ownership or
altering the Chart Render Loop Contract.

`components/selected-drawing-toolbar.tsx` is TradingView's floating toolbar for
the selected drawing, and the largest component 6.3 produced. It renders a quick
row (drag handle, templates, colour, text, line width, line style, settings,
alert, lock, delete, more), one popover per menu id, and — behind the settings
button — a four-tab dialog (Style / Text / Coordinates / Visibility). Two nested
render closures, `renderToolbarPanel` and `renderDrawingSettingsDialog`, stay
private inside it. The fourteen option catalogs it reads
(`DRAWING_COLOR_SWATCHES` through `DRAWING_VISIBILITY_GROUPS`) and
`isFibExtendableDrawingTool` are private to the module; the predicates with
callers elsewhere (`isFibDrawingTool`, `isTextDrawingTool`,
`isChannelDrawingTool`, …) come down as props rather than being duplicated.

Line thickness is the exception to that prop rule, and deliberately so. The
toolbar's width flyout and the Style tab's Thickness row both read
`supportsDrawingLineWidth`, `getMaxDrawingLineWidth` and
`getDrawingLineWidthOptions` straight from `lib/drawing-tools.ts`, because the
same three answers gate the persisted-drawing clamp in `ChartWorkspace` and must
not drift: freehand strokes run to 24px (the highlighter defaults to 20px) while
everything else stops at 6px, and the four tools whose painters never read
`lineWidth` — `bars-pattern`, `ghost-feed` and both volume profiles — show no
thickness control at all rather than a dead one. A picker folds the drawing's own
width into its presets, so a restored off-preset value still selects.

Two menu shapes are worth knowing before writing a test against it. Only the
`more` and `templates` popovers carry `role="menu"`; every other panel is a
`role="group"` named `Drawing <id> menu`. And the `more` menu's two branches
(`Visual order`, `Visibility on intervals`) are hover-revealed submenus, so
reaching their rows directly hangs on "element is not visible". Delete is
`disabled` while the drawing is locked rather than refusing with a message —
the "Unlock drawing to delete it" status belongs to the keyboard path in
`ChartWorkspace`.

e2e covers the mount and the thickness path only:
`indicator-pane-sizes.spec.ts:343` asserts the toolbar appears and disappears as
panes move, collapse and restore, and `drawing-thickness.spec.ts` drives the
Style tab's Thickness row on a trend line, a highlighter and a rectangle (and
asserts a volume profile has none), checking the canvas actually strokes thicker.
Changes to any other control still need a throwaway probe.

`components/content-tool-dialog.tsx` is the modal that stands between picking a
content tool and a drawing existing. The image, post and idea tools are the only
three that cannot place anything from the click alone, so `handlePointerDown`
stashes a `ContentToolDialogState` — kind, pane, optional indicator surface, the
resolved anchor and the click point — and the dialog collects the payload before
`placeContentDrawing` runs. It renders three shapes off `kind`: a file input for
image (no Add button, since choosing the file _is_ the submit), and a text field
for post and idea, where post validates against an x.com/twitter.com status URL
and idea only requires a non-empty title. The component owns nothing: the draft,
the validation message and all three handlers live in `ChartWorkspace`, which is
required here rather than tidy — `submitContentToolDialog` and
`handleContentImageFile` read the pane states, the magnet mode and the drawing
factory, and the dirty gate needs the workspace to re-render on every keystroke.
**No e2e spec touches it**, so recipe-style byte-diffing is the only guard on
changes to this file unless you write a probe.

### The right-hand widget bar

`features/chart/types/watchlist.ts` owns the watchlist domain's vocabulary —
`WatchlistQuote` and `StockSessionQuote` (the regular and extended-hours
read-outs), `WatchlistList`/`WatchlistSection` (the saved multi-list model), and
`WatchlistColumnSettings`/`WatchlistColumnWidths`/`WatchlistDisplaySettings` (the
⋯ menu's state plus the header's dragged column widths). The
symbol catalog's own types, `SymbolSearchOption` and `SymbolSearchCategory`,
live beside `Candle` in `features/chart/types/market.ts`. Both moves exist so
component props can name these shapes instead of duplicating a narrowed
structural stand-in per module; `ChartWorkspace` imports them back and remains
the only writer.

`WatchlistQuote` carries an optional `extendedChangePercent` alongside the regular
read-out, which the ⋯ menu's **Customize columns** list exposes as one more opt-in
column, **Ext%** (DESIGN.md § Market session → `watchlist-extended-column`). It is a
single entry in `WATCHLIST_COLUMN_ORDER` between `changePercent` and `volume`, toggled
by the same `toggleWatchlistColumn` as Last/Change/Change %/Volume, so the header, grid
template, drag-resize redistribution and persisted widths all extend with no new
machinery and no bespoke state. Off by default. The extended *price* is deliberately not
carried into the row: a dense list has no room for a second price, and the legend and
the details block already print it off the SSE relay.

`features/chart/lib/widgetbar-format.ts` owns the widget bar's cell conventions,
which are TradingView's and not the chart's: `formatWbPrice` carries the
_symbol's_ precision rather than a magnitude guess (so XRP reads 1.0802 and not
1.08), `formatWbChange` borrows the precision of the price it sits next to,
`formatWbPercent` is always two decimals, and `formatWbCompact` renders volumes
as `88.33 M` joined by U+202F NARROW NO-BREAK SPACE. `formatAssetDetailValue`
dispatches the asset-details table's per-field formats on top of those.
`WB_NARROW_SPACE`, `WB_MINUS` (U+2212, not a hyphen) and `wbPriceDecimals` have
no callers outside the module and stay private. The Performance / Returns tiles have their own
pair: `formatWbPerformance` prints two decimals, rounded, comma thousands (`1,746.78%`,
`toLocaleString('en-US')` so the viewer's locale cannot change it), U+2212 for minus and no plus;
a missing value or an exact zero prints the U+2212 dash (not the `WB_NO_VALUE` em dash) with an
`srText` for the caller's sr-only span, and a non-zero value that rounds to zero prints an
unsigned `0.00%`. `getWbPerformanceTint` maps the raw value to `{ tone, level }` (≥10 high, ≥5
medium, else low, in the value's direction; zero is up/low, TradingView's quirk; missing is
`null`).

Five components render it, all of them stateless (the watchlist page's `SymbolPerformance` leaf,
described with the page below, is the one exception):
`components/widgetbar.tsx` is the shell — resizer, collapse toggle, the open
page, and the icon rail (`WB_RAIL_PAGES`/`WB_RAIL_EXTRAS` are private to it).
Every rail button is account-gated: a signed-out click calls `openAuthPanel`
with the entry's `authLabel` instead of switching pages.
Calendars, Community, Notifications, and Products are typed `WidgetbarPageId`
destinations even though they have no route or service yet; each renders a named,
accessible unavailable page instead of leaving the previously selected content on
screen. Help is deliberately a native `/docs` anchor: chart symbol URL synchronization
uses `history.replaceState`, so a client-side link can otherwise be overwritten during
the route transition.
The selected page (including `null` for a closed bar), the panel width and the
watchlist/details split are browser-local workspace chrome, persisted together in
`procharting:workspace-ui:v1` through `features/chart/lib/workspace-ui-state.ts`.
Reads and writes fail soft when storage is unavailable or corrupt. The three
fields have independent writers — the rail writes the page, the two drag handles
write the geometry — so `persistWorkspaceUiState` takes a partial and **merges**
it over what is stored; a whole-object write would let whichever ran last erase
the others. The page stays strictly parsed (an unreadable value discards the whole
blob, leaving the store's own `watchlist` default open), while the two sizes are
advisory: out of range clamps, unusable falls back, and neither can cost the
reader their open page. Transient menus and sub-tabs remain session-only; chart
saved layouts do not own any of it. Watchlist section collapse is persisted too,
but with the list rather than here — it is a property of the section, and rides
along in `procharting:watchlist-lists:v1`. Like the column-width drag it is
deliberately ungated and does not bump the list's `updatedAt`: folding a section
is viewport layout, not an edit to the list's contents.
The phone drawer adds one deliberately transient flag in `ChartWorkspace`: a persisted
desktop page does not cover a phone chart on load. Selecting a widget destination from
the responsive command palette sets both the page and the flag; closing the page clears
the flag. CSS alone decides whether that flagged page is a desktop panel or a drawer.
`components/widgetbar-object-tree.tsx` holds the "Object tree" / "Data window"
segmented page and the tree's row list (this pane's drawings, the instrument,
then this pane's indicators, each with hide and remove actions), and owns the
`WidgetbarObjectTreeTab` vocabulary. `components/widgetbar-data-window.tsx` is
the read-out of the bar under the cursor: date, time on intraday only,
OHLC/change/volume, last-day change, then one section per pane indicator.
`components/widgetbar-alerts.tsx` is the Alerts page: an "Alerts"/"Log"
segmented control, a different toolbar per half (create/search/sort/settings
against a disabled Clear log plus settings), and the matching empty state. Both
120×120 TradingView empty-state illustrations, `WbAlertsEmptyIcon` and
`WbLogEmptyIcon`, are private to it, and it owns the `WidgetbarAlertsTab`
vocabulary the same way the object tree owns its tab union. Nothing behind the
page is wired to a real alerts backend yet — every toolbar button is inert and
the list is always empty.

`components/watchlist-page.tsx` is the Watchlist page, and the largest of the
five: the saved list on top, a drag handle, and the details read-out for the
active symbol below it. The list half carries the "Watchlist ⌄" menu (share,
alert, copy, rename, add section, clear, create, upload, open), the ⋯ settings
menu (table view, the four optional columns, logo, and ticker-vs-name display),
per-section collapse and inline rename, and direct drag ordering for both section
headers and symbol rows. Rows render in two shapes off
`tableView` — a two-line compact button, or a grid whose first 12px track is the
session-badge cell so the badge costs the symbol name no room. In the grid shape
the header's column boundaries are draggable — see "Watchlist column widths"
below — and the optional Ext% cell sits there too, taking its *own* direction tone (an
extended move can run against the regular session) and a muted `wb-none` em dash where
there is no extended market at all. The Advanced view carries the same column
unconditionally, sortable and exported to CSV, as it already does Volume. The details half
reads `ASSET_DETAIL_STANDARDS` for the active symbol's asset type and prints its
fields through `formatAssetDetailValue`, with the extended-hours block appearing
only when the relay reports a `pre`/`post` session. `WbCaretIcon`,
`getAssetStatusLabel` and `getBaseVolumeLabel` are private to it; `SymbolLogo`
and the two symbol→label helpers that keep callers behind
(`getSymbolAssetType`, `getSymbolMarketDescription`) come from elsewhere.

The details body ends with the Performance / Returns block, `components/symbol-performance.tsx`
(design/DESIGN.md § Symbol performance). `kind` comes from `AssetDetails.performance` and nothing
in the UI re-derives it: `performance` shows `1W 1M 3M 6M YTD 1Y`, `returns` shows
`1M 3M YTD 1Y 3Y 5Y` plus a `Price | Total` radiogroup when `total` has a value. The title's DOM
text is exactly TradingView's (`Performance` / `Returns`) inside the existing section band, which
uppercases it. It renders as `<SymbolPerformance key={activeSymbol}>` and owns React state for the
Price | Total choice only. That is safe under the render-loop contract because the choice changes
nothing but these tiles (no chart pixels, nothing persisted); the `key` remount is what resets it
to Price on every symbol change, TradingView's behaviour, including between two symbols whose
details are already cached (the case where the block would otherwise stay mounted). While the
stocks venue's details are pending, `SymbolPerformancePending` draws a title pill and six 40px
skeletons with `aria-busy`; other venues' routes never return performance, so they draw nothing.
The block root is a CSS size container and its grid drops from 3 to 2 columns below a 248px grid,
because a classic scrollbar in `.wb-details-body` takes width `widgetbarWidth` does not know about.
Ink comes through `--wb-perf-*` aliases on `.chart-terminal`: dark maps to app tokens on an
8/16/24% tint ladder (4.5:1 for the pink ink), light uses TradingView's measured hexes at
10/20/30%.

Rows sit inside a `.wb-row-wrap`, which exists primarily so the remove control can be
a *sibling* of the row: the row is itself a `<button>`, and the grid template is
computed from the user's column widths, so the control can be neither nested nor
given a track. It overlays the row's right edge and is `display: none` until the
wrapper is hovered or it takes keyboard focus — DESIGN.md § Panels → Row action.
The wrapper is also the row's native draggable surface and owns the symbol/section
data attributes used by browser tests and drop routing.

The details half is covered by five green `stock-symbols.spec.ts` tests reading
`.wb-details`: stock, crypto and futures; forex/commodity/bond, which counts
`/api/asset-details` requests (none may carry those venues) and requires `Market data`
to be the only band; and the Market data test, which stubs `/api/stocks/snapshots` with
the route's null shape and requires the exact rows (`^TNX` all `—`, no volume row for
`EURUSD=X`, `GC=F`'s real volume). `symbol-performance.spec.ts` covers the Performance /
Returns strings and geometry, the switch by click and keys and its reset on symbol change,
the no-total and first-session tiles, the pending skeleton, the crypto gate, and both
themes' inks. The list half is covered by
`watchlist-add-symbol.spec.ts` (add, the run of several adds, the already-added
mark, reload survival, remove) and `watchlist-ordering.spec.ts` (same-section and
cross-section symbol moves, section order, and reload persistence). Both menus and
both setters still have no spec, so changes there need a throwaway probe.

#### Watchlist membership

`features/chart/lib/watchlist-symbols.ts` owns adding, removing, and ordering symbols
and sections,
pure and outside `ChartWorkspace` for the same reason `watchlist-columns.ts` is:
so the rules can be tested without rendering the workspace
(`tests/watchlist-symbols.test.mts`). TradingView's model — a list is an ordered
set with section dividers — puts a new symbol at the **end**, which is the last
section; `addWatchlistSymbol` also un-collapses that section, because adding into
a folded one and showing nothing reads as a button that did not work.

The "+" and the toolbar's symbol button open the **same** dialog, and for a long
time that was the bug: `openSymbolSearch` carried no notion of a target, so
picking a result from the watchlist swapped the charted symbol and added nothing.
`symbolSearchMode` (`'chart' | 'watchlist'`) now names the verb.
`openWatchlistSymbolSearch` sets it, both entry points open on an *empty* query, and
`handleSymbolSearchSelect` is the only caller that branches — watchlist rows and
the advanced view keep calling `selectSymbolSearchOption`, because clicking a row
you already own has only ever meant "chart this". In watchlist mode the dialog
stays open with the query cleared: adding is a run of several. `SymbolSearchPanel`
takes `addedSymbols` and re-points `data-current` at it, so an already-listed row
carries the same inset accent bar the charted one does — DESIGN.md reads that mark
as "committed", which is exactly what it means here, so no new style was needed.

`procharting:watchlist-symbol-meta:v1` caches the `SymbolSearchOption` behind every
hand-added symbol. It has to exist because `mergeRemoteSymbolResults` merges live
search results into `symbolSearchOptions` **in memory only** and the bundle carries
just a seed of tickers: without the cache a reload could not resolve most added
stocks, and the row rendered `null` — a saved symbol that silently disappeared.
`resolveWatchlistSymbolOption` closes that hole for good by falling back to
`createFallbackSymbolSearchOption`, so a row always renders and always prices (the
quote polls key off the venue prefix, not the catalog).

#### Watchlist drag ordering

The saved model already contains both orderings: `WatchlistList.sections` is the
section sequence and every `WatchlistSection.symbols` is its row sequence. A drop
therefore needs no rank field or storage migration. `reorderWatchlistSection`
moves one section before/after another; `moveWatchlistSymbol` moves a row
before/after a target row or to a section's end. Both preserve unrelated object
identity, avoid timestamp changes for current-position/invalid drops, and expand a
collapsed cross-section destination so the moved row does not disappear. Their
edge cases live in `tests/watchlist-symbols.test.mts`.

`WatchlistPage` uses the browser's native drag session. Section headers accept
section drops at their top/bottom edge and symbol drops into the section; symbol
wrappers accept before/after symbol drops. The section-order marker sits on the
whole `.wb-section-group`, so an "after" line follows its last visible symbol.
Alt+Arrow Up/Down exposes the same operations from the focused section/row and
reports the result through a polite live region. The active source, last visual
target, announcement node, and `data-drop-position` marker live only in refs and
DOM attributes. This is
an intentional exception to the page's otherwise prop-only ownership: drag-over is
high-frequency, visual-only state and must not repaint the full chart. A completed
drop calls the account-gated `ChartWorkspace` callback exactly once; that callback
runs the pure helper and the existing `persistWatchlistLists` local-storage path,
so durable ordering and the render-loop dirty marker keep their original owner.

The bar's geometry states and their shared DOM ref now live in
`useWidgetbarResizeController`, but this does not give a child ownership: the
hook executes on the `ChartWorkspaceContent` fiber and its returned values are
wired through under the same names. Consequently each resize setter still
re-renders the workspace and reaches the render-loop dirty marker.

#### Watchlist column widths

`features/chart/lib/watchlist-columns.ts` is the single owner of the header's
column geometry, because three places would otherwise have to agree on it:
`ChartWorkspace` persists the widths, `useWidgetbarResizeController` mutates
them mid-drag, and `WatchlistPage` turns them into a grid template. It exports
the left-to-right `WATCHLIST_COLUMN_ORDER`, the defaults, the 34–200px clamp,
`visibleWatchlistColumns`, `watchlistGridTemplate`, and the pure
`resizeWatchlistColumns` the drag calls per pointer move
(`tests/watchlist-columns.test.mts` covers it).

The redistribution rule matches TradingView's measured behavior: **a numeric divider sets the
width of the column to its left, and the last visible column absorbs the delta.** Columns between
keep their width and the table's right edge never moves. The `Symbol | first numeric` divider is
the deliberate boundary case: Symbol stays `minmax(36px, 1fr)` with no stored width, so the first
visible numeric column absorbs that drag. Its right edge and every later column remain anchored
while the divider closes the gap before the first value; in the default layout this resizes `Last`
without moving `Chg%`. At pointer-down, the widest rendered cell in that first numeric column
supplies a live minimum width, so a long price cannot overflow into `Chg`. If the counterweight
would cross that content floor or the 34–200px clamp, the delta is re-derived from the clamped
value so the divider stops with the column instead of letting the pointer run away.

Unlike every option in the ⋯ menu, a divider drag is **not** account-gated: a
column width is viewport layout, the same class as the panel width, and takes
the ungated `persistWatchlistDisplaySettings` path (state on `pointermove`,
localStorage once on `pointerup`).

The handle hangs off the right edge of the header cell it belongs to rather than
being placed by a computed offset, so it stays on the boundary even when the
tracks outgrow a narrow panel. Its guide runs past the header and is stopped by
`overflow: hidden` on the `.wb-watchlist-table` wrapper — the wrapper exists for
exactly that, and is why the header and the list are now siblings inside it.

Being siblings has one consequence the wrapper does not solve: the header is
outside `.wb-watchlist-body`, so a scrollbar that takes layout width narrows the
rows without narrowing the header, and every value lands a scrollbar-width left
of its own column label. `.wb-watchlist-body` therefore hides its scrollbar
(`scrollbar-width: none` plus the WebKit pseudo-element), which is what
TradingView's own list does — measured against it, our header and rows agree on
every column boundary to within 1px, and the edge gutters are TradingView's 16px
on both sides (`8px` table inset plus `8px` cell padding on the right; the 12px
marker track plus `4px` on the left). `DESIGN.md` § Data table → Detached header
carries the rule; `tests/e2e/watchlist-layout-persistence.spec.ts` asserts the
scroller costs the rows no width.

**None of the five owns React state, and that is load-bearing rather than stylistic.**
The chart's render loop is dirty-gated and one of its three markers is "any
render of `ChartWorkspace`" (see the Chart Render Loop Contract below). A child
holding its own `useState` would re-render alone on a click, the gate would stay
clean, and the chart would silently not repaint — a failure invisible to every
assertion that reads the DOM, because hiding a drawing changes only pixels. So
`widgetbarPage`, `widgetbarObjectTreeTab`, `widgetbarAlertsTab`,
`strategyLabOpen`, `drawings` and `selectedDrawingId` all stay in
`ChartWorkspace` and the setters come down as props. `WatchlistPage`'s drag refs do
not violate the contract: they never affect chart pixels or durable data, and the
drop callback still re-renders `ChartWorkspace`. If you add render-affecting state
to one of these, either lift it or call `markChartDirty()`.

The sub-pages are passed as `() => ReactNode` rather than `ReactNode`, so only
the open page is built.

Coverage is uneven and worth knowing before you trust a green suite: the object
tree and shell are exercised by `drawing-timeframe-anchors.spec.ts` (which clicks
the rail button and a `.wb-tree-row.wb-tree-drawing`) and by two
`signed-out-auth` specs, but **no spec opens the Data window tab at all**. The
alerts page is mounted by `signed-out-auth.spec.ts:1326` and no further —
nothing drives its segmented control, either toolbar or the CTA. Also
note `.wb-tree-actions` is `display: none` until `.wb-tree-row:hover`, so any
test clicking Hide or Remove must hover the row first.

### The indicator settings dialog

`features/chart/types/indicator-settings.ts` owns the dialog's vocabulary:
`IndicatorSettingsTab` (`inputs`/`style`/`visibility`),
`AutomaticTrendLineInputField` (the five numeric inputs that keep text drafts
while being typed into), and the two option records the Style and Visibility tabs
edit — `IndicatorStyleDialogOptions` and `IndicatorVisibilityControls` with its
`IndicatorVisibilityRange`/`IndicatorVisibilityRangeKey` parts.

`components/indicator-settings-fields.tsx` renders the dialog body for whichever
tab is open. It is a pure function of the indicator plus its definition — which
fields exist is derived from `definition.defaults`, so an indicator that declares
no `stdDev` simply has no deviation row — and every edit live-applies through
`updateIndicatorSettings` rather than being staged and committed. The exception
is the automatic trend-line overlay, whose five inputs would fight the user's
typing if each keystroke were normalized, so those keep a draft string in
`automaticTrendLineInputDrafts` and normalize on blur or Enter.

VWAP is the second exception: its Inputs tab is `components/vwap-settings-inputs.tsx`, sections
in TradingView's order with a trailing 24px info column (`settings-info-tip.tsx`) and Timeframe
options judged against the pane's `chartTimeframe`, which `ChartWorkspace` passes in. Its Style
rows, like SNR's, persist visibility, line style and price line in the indicator's settings
(`hasPersistedPlotStyles`); every other indicator's row checkboxes are dialog-local. See "VWAP:
TradingView parity and a configurable scanner filter" at the top of this file.

The backdrop is a flex column whose `::before` spacer shrinks before the dialog does: a dialog
that fits opens `clamp(112px, 28.5vh, 288px)` from the top as before, a taller one moves up, and
only a dialog taller than the viewport scrolls its body. The earlier 715px cap is gone.

`createDefaultIndicatorVisibilityControls` and
`DEFAULT_INDICATOR_STYLE_DIALOG_OPTIONS` deliberately stay in `ChartWorkspace`:
they are read by the `useState` initializers and the dialog's Defaults button,
none of which moved.

**The component owns no state** — all four state pairs stay in `ChartWorkspace`
and the setters come down as props, for the render-loop reason spelled out for
the widget bar above and in "Chart Render Loop Contract" below.

`snr-multi-timeframe.spec.ts` now covers this dialog's SNR plot controls, including
all style choices, independent saved settings, Cancel/Defaults, keyboard dismissal,
visibility and both themes on desktop and compact viewports. Canvas behavior is
covered separately by `indicator-plot-styles.test.mts`; control text alone is not
accepted as evidence that the renderer changed. `chart-vwap-settings.spec.ts` covers the VWAP
Inputs and Style tabs, their persistence across a reload, the info tooltip and Cancel.

### The pane legends

Two modules, one per legend. Their chart data and row-action state stay outside
the components for the same render-loop reason as the widget bar; the transient
price-legend collapse state lives at their nearest shared pane boundary.

`components/instrument-legend.tsx` has `InstrumentLegend`, TradingView's top-left
status line for one pane — session glyph, symbol, timeframe, the OHLC block,
volume, last-day change, the pre/post-market quote and the brand badge — and
`LegendContextMenu`, the right-click menu that toggles each of those parts plus
the three indicator-legend parts, and jumps into the Status line settings tab.
Only Yahoo-backed instruments carry a session; every other venue trades
continuously and stays on the "market open" glyph.

`InstrumentLegend` takes `formatSymbol` **bound** to `symbolSearchOptions`
(`(symbol) => formatSymbol(symbol, symbolSearchOptions)`) rather than the
two-argument module function. The real second parameter is
`readonly SymbolSearchOption[]`, a type still declared in `ChartWorkspace.tsx`,
and under `strictFunctionTypes` a narrowed structural stand-in for it is not
assignable — the same wall `WidgetbarDataWindow` hit, which resolves its labels
at the boundary instead. That is not available here because the symbol comes out
of the legend snapshot the component fetches itself.

`components/indicator-legend.tsx` has `IndicatorLegend`, one pane's indicator
legend. It renders two stacks from one component: the price-pane stack sits under
the OHLC line and carries every price overlay, every hidden indicator, and volume
(overlaid on price, so its legend belongs in the top-left stack rather than down
where the bars are drawn); each _visible_ oscillator gets its own legend portalled
into its own pane row, so it sits at that row's top-left like TradingView. The
oscillator legends go through **one** portal for the whole stack rather than one
per row — separate portals keep their original DOM order inside the shared
container even after Move up/down reorders the panes, which desynchronises
legends from panes. Each row carries the title/inputs/values and the four hover
actions (hide, settings, remove, more), and "More actions" adds favorite,
duplicate and the two move arrows, whose enabled state comes from the row's
index inside its _visual_ group.

**On a touch pointer the row is a different shape** (`@media (hover: none)`, so phones
and tablets alike). A hover-revealed cluster is unreachable there — none of the four
buttons could be produced by a finger at any width — so the row keeps only `more`, at
28px, and Settings / Hide / Remove render into its panel instead, behind
`data-touch-only="true"` (`display: none` on a hover pointer, which also keeps them out
of a mouse's a11y tree). The title/value run is wrapped in `.indicator-legend-content`,
which is `display: contents` on a hover pointer — zero layout change for a mouse — and a
shrinkable block on a touch one, so a row that cannot fit ellipsizes instead of pushing
its action off the plot. Phone width (≤767px) also drops `.indicator-legend-inputs` from
the title, unless the inputs *are* the title (`data-inputs-only`).

`IndicatorMorePanel` **portals that panel to `.chart-terminal`** and positions it in
viewport coordinates against its row (`position: fixed`, `left`/`top` written in a layout
effect, recomputed on resize and on any ancestor scroll captured at `window`; it stays
`visibility: hidden` until `data-placed` so it never paints at 0,0 for a frame). Two
reasons it cannot stay in the row. The price stack is a scroll container, which clips
absolutely positioned descendants at its own edge, so the menu of every row past the
middle of a stack opened into nothing. And `position: fixed` escapes that clip but not the
stacking order: `.indicator-legend-layer` is `z-index: 12` **and creates a stacking
context**, while `.chart-pane-resize-handle` beside it is `z-index: 24`, so a menu long
enough to reach past the price pane was sliced in half by the pane divider — a hole
punched through its middle, which a centre-only hit test does not see. At the chart root
it sits beside `.legend-context-menu` at `z-index: 95`, the floating-menu tier. The portal
target must be inside `.chart-terminal`: the token variables the panel paints with are
declared there, and at `document.body` it renders as text with no surface. Because it is
no longer inside `.indicator-legend-overlay`, the outside-pointerdown dismissal in
`ChartWorkspace` allows `.indicator-more-panel` explicitly — without that, a pointerdown on
a menu item closes the menu before its click lands.

Both legends are clamped to the **plot**, not the viewport:
`max-width: min(760px, calc(100% - var(--chart-price-axis-width, 64px) - 16px))`, with
`max-width: 100%` on the row itself, because the stack is `align-items: flex-start` and a
row is otherwise sized by its own content and walks straight through that cap. A viewport
ruler is wrong wherever the price scale, the widget bar or the rail sits between the two —
a seven-level S/R row ran 91px past a 393px phone's plot and under the price scale, taking
its actions off-screen with it.

`components/indicator-legend-collapse-context.tsx` is provided once by each
`PaneOverlays` instance and consumed only by the instrument and indicator legends.
The primary brand row registers a stable host beside the logo; `IndicatorLegend`
materializes its price rows once and portals the accessible up/down chevron into that
host only when at least one price row actually renders. Consequently the button's
`aria-controls` target always exists, oscillator-only/empty/inputless configurations
have no no-op control, and right-clicking the portalled chevron is forwarded to the
same legend settings menu as the rest of the instrument legend. The chevron collapses
only the price-pane legend stack; oscillator panes and all plotted series are unchanged.
The state is deliberately session-local display state rather than part of a saved
chart layout, and it has two sources: the chevron, and the stack's own fit measurement.

The price stack is capped by the pane it sits in — `max-height: calc(100% - var(--indicator-legend-top, 8px) - 16px)`
against `.indicator-legend-layer`, which tracks the price pane row exactly — where the
custom property is **published by `InstrumentLegend` from its own measured height** (a
`ResizeObserver` on the overlay writing `--indicator-legend-top` onto the pane row, plus
an 8px gutter). It replaced six breakpoint constants that estimated the height of a box
that wraps: a long symbol, a pre-market quote or a narrow pane costs the status line a
second line, and the stack landed on top of the OHLC values. A constant
cap cannot work here: the previous `min(38vh, 188px)` clipped the seventh of ~29px rows in
half on panes tall enough for eighteen. `PriceLegendStack` then measures `scrollHeight`
against `clientHeight` through a `ResizeObserver` on the pane and reports overflow as an
_automatic_ collapse, so a stack the pane genuinely cannot hold starts minimized behind the
chevron instead of ending mid-row. The user's own click outranks that measurement for the
rest of the session (`manualCollapsed ?? autoCollapsed`), and the observer watches the pane
rather than the stack because past the cap the stack's own box stops changing size — row
count is what re-triggers it. Collapsing hides the stack with `visibility`, not `display`:
a `display: none` stack measures 0×0, which would latch the automatic decision on forever
instead of releasing it when indicators are removed or the pane grows. Long price stacks
keep `overflow-y: auto` so wheel/touch access remains available once expanded, but both
standard and WebKit scrollbar chrome are hidden to prevent the thumb from moving
horizontally with dynamic values and hover actions.

Both take `getPaneLegendSnapshot` typed structurally (`pane: { symbol; timeframe;
candles }`), so neither names `ChartPaneState`, which is still in
`ChartWorkspace`; `stockSessions` is typed by the four fields the legend reads
for the same reason. `HeaderPanelKey`, `SettingsTab` and `IndicatorLegendTarget`
moved to `types/rendering.ts` so the props can name them honestly instead of
narrowing the setters.

Coverage here is better than the widget bar's or the settings dialog's, but not
even: `stock-symbols.spec.ts` asserts the instrument legend's aria-label and the
brand badge, `bar-replay.spec.ts` reads its text through a replay,
`dismiss-layer.spec.ts` right-clicks it and dismisses the menu, and
`indicator-pane-sizes.spec.ts` hovers an RSI legend row and drives Hide/Show, and
also seeds an overflowing price stack to cover hidden scrollbar chrome, stable
logo-row placement, collapse/expand semantics, the inherited legend context menu,
and unchanged canvas pixels. Oscillator-only and inputs-only/inputless layouts pin
the absence of an empty no-op chevron — all green. The two surfaces with **no** green
coverage are the `.indicator-more-panel`
menu and the context menu's individual items; the only specs that touch either
(`signed-out-auth.spec.ts:1821` and the rest of that file's legend work) are in
the pinned failing set. The legend action buttons are hover-revealed, so any test
clicking Hide, Settings, Remove or More must hover the row first.

### Bar replay

Three modules, all stateless for the same render-loop reason as the widget bar
and the legends: replay state lives in `ChartWorkspace` and every setter comes
down as a prop.

`components/replay-icons.tsx` is the glyph vocabulary — the four transport icons,
the four start-point icons keyed by `ReplayStartPointMode`, their menu labels and
the Monday-first weekday header.

`components/replay-toolbar.tsx` has `ReplayToolbar`, the `.replay-bar` transport:
the start-point mode button and its caret, play/pause, step-forward, the speed
and update-interval readouts, jump-to-real-time and close — plus the three
dropdowns the caret and the two readouts open. Everything but the mode button and
close is disabled until a start point exists. The interval menu only offers
timeframes that divide the chart bar exactly, because a partial sub-bar cannot
close the chart bar cleanly.

`components/replay-dialogs.tsx` has `ReplayDialogs`, replay's two modal surfaces,
with `ReplayDatePicker` private to the module since `ReplayDialogs` is its only
caller. The picker is a Monday-first UTC calendar seeded from the **last** bar in
the pane, not the first, and it disables every day the feed does not cover;
building the date string from local getters rather than UTC ones would shift the
picked bar by the viewer's offset. The leave dialog is the save-or-discard
confirmation, and it only appears once something has actually been replayed —
closing a replay whose cursor was never set has nothing to lose or to save, so it
closes directly.

Neither component names `ChartPaneState`: the toolbar takes the one field it
reads as a `paneTimeframe` string resolved at the boundary, and the picker takes
`livePaneStatesRef` typed structurally as `{ candles: Candle[] }[]`.
`ReplayMenuKey` and `ReplayDateDraft` moved to `types/rendering.ts` so the props
can name them rather than narrowing the setters. `TIMEFRAME_OPTIONS`,
`formatTimeframeLabel` and `formatReplayDateInput` all stay in `ChartWorkspace`,
which still has callers for each, and arrive as props.

Coverage is the most lopsided of any extracted surface. The toolbar is the
best-covered thing 6.3 has moved — six green `bar-replay.spec.ts` specs drive the
start-point menu, the transport and its disabled states, the speed menu, the
interval menu and both exits. The **date picker has none**: no spec anywhere
picks the `Date` start-point mode, so `replayDateDraft` is never non-null and the
calendar never renders during a suite run. Of the leave dialog, only the visible
state and the Leave button are covered — not Stay, the backdrop, or the save
checkbox, whose real `<input>` is visually hidden behind `.replay-check-box`, so
a test must click the `.replay-check` label rather than the input.

### The header dialog stack

`ChartWorkspace`'s JSX return used to end with twelve independent
`{condition && (…)}` siblings — 1,031 lines of modal panels stacked inside
`<header class="chart-topbar">`, each with no dependency on any other. Eleven are
now components and the stack is 92 lines of wrappers. **The guard stays at the
call site**, so each child receives its subject already narrowed to non-null and
nothing renders at all when the panel is closed:

```tsx
{settingsTargetIndicator && (
  <IndicatorSettingsDialog settingsTargetIndicator={settingsTargetIndicator} … />
)}
```

`components/indicator-settings-dialog.tsx` is the indicator settings modal — the
three tabs, the Defaults button and the Cancel/Ok footer. The tab body stays a
**render prop** (`renderIndicatorSettingsFields`) so only the showing tab's fields
are built, the same convention `pane-overlays.tsx` and `widgetbar.tsx` use.

`components/header-save-dialogs.tsx` has `TemplateSaveDialog` and
`LayoutSaveDialog` — "Save indicator template" and "Save chart layout". The layout
dialog summarises what the snapshot will carry, and takes `selectedLayout` narrowed
to `{ label }` and `activeIndicators` as `readonly unknown[]`, since it reads one
field off the first and only `.length` off the second.

`components/watchlist-dialogs.tsx` has the three watchlist modals:
`WatchlistNameDialog` (one dialog serving rename / create / make-a-copy — `mode`
only changes the title and the confirm label), `WatchlistOpenPicker`, and
`WatchlistAdvancedView`, the full-screen sortable table with the share toggle and
CSV export. The advanced view keeps its row derivation, sort and CSV builder inside
a returned IIFE exactly as they were inline.

`components/symbol-search-panel.tsx` has `SymbolSearchPanel` and
`QuickSearchPanel`. The search panel owns `SYMBOL_SEARCH_TABS`, which travelled
with it because nothing else referenced it; the palette renders `QUICK_ACTIONS`,
which stays in `ChartWorkspace` and arrives pre-filtered.

`components/chart-settings-dialog.tsx` is the seven-tab settings modal and owns
`SETTINGS_TABS`. It takes `activePane` narrowed to `{ priceScaleAppearance }` —
the only field it touches — and `activeFeedStatus` as a plain `string`, because it
interpolates the value into text and never reads it as the `FeedStatus` union.
`StateUpdate` is exported from `state/chart-workspace-store.ts` so the dialog can
name `setChartStyle`'s contract instead of duplicating it.

`components/header-misc-dialogs.tsx` has `FeatureDialog` (the account-gate upsell)
and `BrokerDialog` ("Trade with your broker", which owns the browse-only
`BROKER_TABS` catalog). There is no broker-account, credential, order, or execution
boundary in this repository, so the dialog never manufactures a connected state:
its tabs and broker cards are operable, its status states that connections are not
available, and its final action is disabled. It
exports `FeatureDialogCopy`, the shape of one `FEATURE_DIALOGS` entry;
`ChartWorkspace` keeps the catalog, resolves the entry from `headerPanel`, and
annotates the catalog with the imported type.

**`authMode` is deliberately still inline.** It is already nothing but an
`<AuthDialog …>` call, so a wrapper would trade ten lines for nine and buy no
render isolation — extraction is worth it when it removes markup, not when it adds
a layer.

Two new shared modules came out of the stack, both for the same reason: a
declaration whose callers are split across the boundary cannot live in either
side's private module. `lib/indicator-settings-defaults.ts` holds the two option
records the Style and Visibility tabs reset to — the dialog resets to them,
`ChartWorkspace` seeds its `useState` with them. `types/watchlist.ts` gains
`WatchlistSortColumn`, `WatchlistAdvancedSort` and `WatchlistNameDialogState`;
`types/rendering.ts` gains `QuickActionId`, `QuickAction` and
`PriceScaleAppearanceToggle`.

Coverage across the stack is uneven in every direction, and the grep is the only
way to know which. `SymbolSearchPanel` is the best-covered surface here —
`stock-symbols.spec.ts` drives its category tabs, input, result options, badges,
ArrowDown/ArrowUp navigation and layering, all green. The chart settings dialog is
half covered: `signed-out-auth.spec.ts:918` reaches it through the pane gear's
"More settings…" and drives only the Scales and lines tab. The indicator settings
dialog is touched _only_ by two specs that are both in the pinned failing list, so
it has never guarded a green run. Everything else — both save dialogs, all three
watchlist dialogs, the quick-search palette and both misc dialogs — had no spec of
any kind.

### The command bar controls

`components/chart-primary-controls.tsx` owns the always-mounted left side of the
chart command bar: the symbol trigger, feed status, timeframe and chart-style
dropdowns, and indicator picker binding. It is a module-level component so React
keeps one component identity across `ChartWorkspace` renders; all state, store
subscriptions and domain handlers stay in `ChartWorkspace` and arrive as props;
the child creates only the small UI adapter lambdas already present in the moved
body. It is deliberately not wrapped in `React.memo`: most handlers are ordinary
render-time closures, so memoization would not create a useful bailout.

`data/chart-style-options.ts` is the shared chart-style UI catalog. Both the
primary command bar and `ChartSettingsDialog` import it directly; neither component
owns a duplicate list, and `ChartWorkspace` no longer ferries a SCREAMING_CASE prop
between them. The catalog remains typed against `ChartStyle` and `MenuOption` via
direct type imports, preserving the feature's no-barrel module boundary.

`components/authenticated-chart-commands.tsx` owns the account-only middle group:
indicator templates, alert, replay, and the functional undo/redo controls. The
`isAuthenticated` guard remains in `ChartWorkspace`, so the child never mounts for
a guest. The history props are limited to availability, contextual labels, and the
two command callbacks; the stacks remain workspace-private. Its template row is
generic over the three fields it renders while keeping
the list item and `applyIndicatorTemplate` callback correlated; this avoids moving
the persistence-only `IndicatorTemplate` shape or weakening a contravariant callback.
Replay is narrowed to `object | null`, because the command reads only whether replay
is active and delegates both transitions back to the workspace.

`components/chart-account-controls.tsx` owns the authentication-aware right side:
layout selection and sync, saved-layout management, quick search, settings,
fullscreen, snapshots, Trade, Publish, sign-out, and the guest Log in/Sign up
actions. The spacer and all header dialogs remain sibling-owned by
`ChartWorkspace`, while the complete authenticated/guest ternary moves as one
module-level component. All state and domain handlers remain in the workspace;
the child owns only the UI adapter lambdas already present in the moved body.
Saved layouts use a generic `{ id, name }` minimum so each concrete list item stays
correlated with its apply and metadata callbacks without exporting the private
persistence snapshot type. The layout-sync labels/hints and publish menu catalog
are private module constants, and the component imports layout options and icons
directly rather than receiving catalogs through props. Like the other command-bar
components, it is not wrapped in `React.memo`: the workspace currently supplies
render-time handler closures, so shallow prop comparison would not provide a
reliable bailout.

At widths up to 1200px the secondary command groups collapse before they can overlap
the non-shrinking Timeframe, Chart type, and Indicators dropdowns. A single **More
chart actions** trigger opens the existing `QuickSearchPanel`; `QUICK_ACTIONS` routes
the hidden replay/history/layout/save/settings/snapshot/trade/publish actions and the
widget destinations back to their existing workspace handlers. Panels that normally
live under a hidden desktop trigger carry `data-responsive-panel-open` and are fixed
to the viewport while active, so selecting an action never renders its result inside
`display: none` ancestry.

`features/chart/lib/painters/` holds every price-series painter, split by how
much of `drawChart`'s scope each one needs. `painters/series.ts` has the nine
non-candlestick style painters (`drawAreaFill`, `drawHighLow`, `drawColumns`,
`drawSteppedOrMarkerLine`, `drawHlcArea`, `drawBaseline`, `drawBrickSeries`,
`drawKagiLine`, `drawPointFigureColumns`) plus the shared `drawLinePath`, and
defines `ChartSeriesPaintEnv`. `painters/candles.ts` has the candle family —
`drawCandleBodies` (filled and hollow-by-trend, so it serves `candles`,
`hollow-candles` and `heikin-ashi`), `drawBars`, `drawVolumeScaledCandles`,
`drawVolumeFootprints`, `drawTimePriceOpportunity` and
`drawSessionVolumeProfile`. The last three bucket price into rows, so they need
the padded range, the scale mode and base, and the timeframe; the session
profile additionally takes its pre-built profiles and their session-key resolver,
because the legend reads the same profiles and rebuilding them per frame would
stall a pan. `ChartCandlePaintEnv` extends `ChartSeriesPaintEnv` with those
eleven extra fields rather than restating them, so there is still exactly **one**
env object built per draw and one convention. Every painter declares the subset it
destructures, so passing the wider object shares nothing extra — the same
one-object contract `DrawingSurfacePaintEnv` already uses in the component, and
the style `switch` in `drawChart` is now a pure dispatch table.

`painters/chrome.ts` holds everything `drawChart` paints _around_ the series —
`drawChartGrid`, `drawPriceReferenceLines`, `drawPriceAxisLabels` (the badge
stack, including the bar-close countdown subtext), `drawAxisFrameAndTicks`,
`drawCrosshair` and `drawReplayMarks`. It follows the same extends idiom for the
same reason the candle family does, but the split is a _draw-order_ constraint
rather than a scope one: the grid is painted before the series, so it runs before
the last-price and high/low markers exist, and takes the narrower
`ChartGridPaintEnv` that `ChartChromePaintEnv` extends. Three of the chrome env's
fields are bound closures rather than raw dependencies, the way
`DrawingSurfacePaintEnv.formatValue` already is — `formatTime` binds
`formatAxisTimeLabel` to the timeframe of the pane being painted (never the
active pane's, which is a different pane in a multi-chart layout),
`formatSymbolName` closes over the symbol search options, and `timeForIndex`
closes over the pane's candles.
`crosshairPriceLabelTop` is computed in `drawChart` and passed in because the
label stack and the crosshair badge both need it.

`painters/indicators.ts` completes the split of `drawChart`: the volume histogram
(`drawVolumeBars`) and the stacked oscillator panes (`drawOscillatorPanes`), plus
the seven helpers they share with the code that stayed behind —
`drawIndicatorSeriesLine`, `drawIndicatorFills`, `drawIndicatorSegments`,
`drawIndicatorMarkers`, `getIndicatorPaneValueBounds`, `lastDrawableIndex` and
`formatIndicatorNumber`, which are called from the price-pane overlay loop and
the separate stacked-pane painter as well as from here.
`drawIndicatorSegments` draws straight index-to-index connectors in the pane's
value space (the divergence line between two MACD pivots); a value-per-index
line series cannot express those, because neighbouring segments may share a
pivot bar. `getIndicatorPaneValueBounds` owns an oscillator pane's min/max:
the long-standing 8% padding, plus pixel-solved room on whichever side a
*visible* badge marker points to, so badges are never cut by the plot clip and
a pane whose signals are scrolled out of view keeps its full plot height. Unlike the chrome it takes a **single** `ChartIndicatorPaintEnv`: both
blocks run at the same point in the draw order, after the price-axis label stack
and before the axis frame, so nothing forces the extends-a-narrower-env split.
The `paneShowVolume && volumeArea.height > 0` guard stays at the call site, the
way the replay guard does. With this, `drawChart` is a sequence of painter calls
over three env objects rather than a single inline body.

**`drawOscillatorPanes` is currently unreachable.** `getChartVisualLayout` is
called once, from `drawChart`, with `oscillatorIndicators: []`, so
`oscillatorPaneAreas` is always empty. Indicators the user stacks under the price
pane are painted by the separate indicator-pane path instead, which publishes
each pane's live geometry into `indicatorPaneBoundsRefs` so pointer events and
pane drawings can convert between pixels and indicator values. The dead loop was
moved rather than deleted, because removing a branch is a behavior change and
does not belong in a decomposition commit.

Note that the committed e2e suite never switches chart style, so changes to
these painters are **not** covered by a green suite run. Verify them by driving
the Chart type menu and comparing canvas pixel signatures — but be aware the
chart's plot output is **not reproducible run-to-run** on an unchanged tree: it
holds one signature for ~12s after a switch and then flips to a second with
identical non-background pixel coverage, so untouched painters disagree with
themselves across runs as often as changed ones. A pixel probe can prove each
style still paints and that the styles differ from each other; it cannot
currently prove cross-tree equality. Byte-comparing each moved function body
against the original is the check that actually establishes a painter move is
lossless.

The chrome painters have the same blind spot for a different reason: no spec
touches the grid or the crosshair at all, and the only assertions that read
`priceScaleLabelCount` or the `priceScaleTick*` datasets live in
`signed-out-auth.spec.ts:698`/`:808`, both in the known Supabase-dependent
failing set. Unlike the style switch, though, the **idle** plot is reproducible:
sampled with the pointer parked outside it, per-column signatures were identical
across three runs (zero columns drifting over a 700ms idle gap), so a probe can
assert that a pointer move changes the plot and that grid rules exist at the left
plot edge. Only the post-style-switch path carries the ~12s two-state flip.
Browser transport
modules import
`client-only`, as do scanner download/request and browser-preset storage, so a
future Server Component cannot accidentally pull DOM, storage, or relative-URL
fetch code into the server graph. Chart state, canvas rendering,
persistence, and pointer/keyboard interaction orchestration remain together
where splitting them would risk changing draw order, DOM, timing, or saved-layout
behavior. Further decomposition should proceed one tested responsibility at a
time rather than by line count.

That decomposition is deliberately ordered leaf-first: pure helpers and types
out of the module before any painter or component, one module per commit, with
the full e2e suite compared by failing **spec name** after each. The ordering is
a dependency constraint, not a preference — `drawChart` can only be split into
painters that take an explicit context once the geometry types and the canvas
text helpers they would reference live outside the component module.

Low-frequency chart workspace UI state has a deliberately narrow extraction
seam under `features/chart/state`. `ChartWorkspaceStoreProvider` creates one
vanilla Zustand store per mounted workspace, and `ChartWorkspaceContent`
subscribes through selectors to the first four shared fields: active pane,
chart style, cursor tool, and widget-bar page. Actions accept both direct values
and functional updates so pane clamping and toggle operations remain atomic.
The provider scope preserves the previous reset-on-unmount lifecycle and avoids
sharing mutable state between Next.js requests or multiple chart instances.

The store is not a general cache or rendering bus. Candles, replay data, canvas
and pointer refs, WebSocket/EventSource handles, transient dialogs, server data,
and browser/account persistence remain with their existing owners. In
particular, saved-layout restoration and autosave continue to call the same
workspace setters; Zustand does not persist or hydrate a competing copy.

## Market Data Lake (services/market-data)

A standalone Dockerized service owns historical OHLCV storage for the five
Yahoo-served venues — **stocks, indices, forex, commodities and bonds** — while
crypto (Binance/Bybit) is deliberately untouched and still flows through the app's
existing direct-upstream routes. Forex, commodities and bonds were added on the
existing Yahoo upstream without a new provider or credential: `fetchYahooCandles`
builds `${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}` and is fully
symbol-generic, so `EURUSD=X`, `GC=F` and `^TNX` reach it unchanged. Alpaca stays
US-equities-only, and `STOCK_SYMBOL_PATTERN` is what enforces that: it rejects every
non-equity symbol shape, so `getStockProviderMode` returns `'yahoo'` for them
regardless of credentials (Alpaca has no futures endpoint, no historical fixed
income, and its forex API returns bid/mid/ask rather than OHLC). The app asks the lake first;
the lake serves what it has from Postgres, fetches only the missing head/tail
ranges from the external APIs, persists them, and thereby grows into a full
historical archive over time.

### Bar density: how many candles load, and how wide they are

`features/chart/lib/bar-density.ts` is the single source of truth for candle density. Its constants
were measured against `tradingview.com/chart` across 225 viewport widths, 8 timeframes and 3 asset
classes (`research/tv-candle-load-report.md`, raw rows in `research/tv-candles-by-width.csv`). Two
laws fit that data:

```
slots   = ceil(pane_px / 6)     225/225 rows exact
visible = slots - 10            225/225 rows exact
loaded  = max(300, slots - 4)   215/225 rows exact, max error 2 bars
```

TradingView pins bar spacing at 6 px and lets the candle count float with the window; it never
refits spacing so a fixed count fills the pane. Its first request is a flat 300 at every width,
topped up by the exact deficit once a pane grows past ~1,828 px. ProCharting issues one
correctly-sized request instead, reaching the same steady state in one round-trip, and rounds it up
to `CANDLE_REQUEST_STEP_BARS` (100). That bucketing matters because the limit is part of the
request-pool key: the pane width feeding the first request is an estimate — the price axis sizes
itself to the labels it ends up drawing — so an exact limit would change by a few bars between the
pre-measure and measured passes and turn a pool hit into a second network round-trip.

`getInitialCandleLoadBars` also adds indicator warmup, from `features/chart/lib/indicator-warmup.ts`.
Indicators emit nulls at the head of a series until enough bars accumulate, so a pane loading only
what fits would draw an SMA(200) blank across most of the visible window. Warmup sums the bar-valued
inputs a definition actually declares in `INDICATOR_DEFINITIONS[].defaults` and takes the **max**
across a pane's studies, capped at 600 bars.

`createResetViewRange(candleCount, paneIndex)` derives the default view from the pane's own measured
width via `planDefaultViewRange`, clamped by the same expression the wheel and pinch handlers use so
the default is always a range the zoom clamps can reproduce. A short series stays fitted rather than
showing a screen of dead space — a deliberate deviation from pinned spacing in the degenerate case.

Interaction bounds are written from the rAF paint, which runs after every effect for that render, so
a **settle pass** re-derives the default once a pane has actually been measured. It is gated on
`chartBoundsVersion`, bumped only when a pane's measured plot width changes, and it re-applies only
while the view is still the one this component wrote: the slot count must match and the newest bar
must sit at *exactly* the 10-bar right margin. Appending a live bar shifts the whole window and
preserves that margin; the first fractional bar of a drag does not, so a trader's own pan or zoom
takes the pane out of the settle pass rather than being overridden mid-gesture.

History pages on demand, TradingView-style: `TV_HISTORY_PAGE_BARS` (120) per pull, triggered when
the view reaches the oldest loaded bar or when a pane holds less than `getRequiredLoadedBars` for its
width and studies (which is what tops up after a long-period indicator is added — the backfill effect
depends on `paneWarmupKey` for exactly that). **Prepending never re-fits the view.** It shifts the
window instead. The previous fit-all default left `startIndex` at the head of the series, so every
prepend re-fitted, re-armed the paging effect, and walked the pane toward the 50,000-bar cap — about
50 sequential pool-bypassing requests per load. `tests/e2e/bar-density.spec.ts` asserts zero history
pages at rest as the regression guard, and `tests/bar-density.test.mts` replays all 225 measured
TradingView rows against the law.

**Deferred:** true TradingView resize semantics. TV's viewport state is `(rightOffset, barSpacing)`;
ours is `(startIndex, candlesPerView)`, and the two agree only at a fixed width. Full parity means
deriving `candlesPerView` from stored spacing on every paint, which touches `ChartPaneState`, the
layout snapshot schema, every zoom clamp and both draw paths. The settle pass covers the common case
— an untouched default re-pins to 6 px after a resize — without that blast radius. It is also what
would let a saved layout restore its own spacing, the way a signed-in TradingView account does.

### Interactive candle load and long-idle recovery

The interactive path is now a stale-while-revalidate series state machine. Every pane starts a
latest-N request concurrently (see **Bar density** below for how N is derived), and ratio legs still
load concurrently, but a pane load owns an
independent signature, generation, and abort controller. Unchanged panes are skipped when another
pane changes. `CandleRequestPool` shares one abortable HTTP promise for duplicate series consumers;
cancelling one pane releases only its lease and aborts the underlying request only after the final
consumer leaves. Each bootstrap also captures a per-series authority generation. A crypto/stock
repair or canonical SSE replacement advances that generation before its React commit, so an older
HTTP result cannot overwrite the pane. Same-identity transport-first races preserve the user's time
range and manual price scale.

The chart's opening request no longer waits for hydration. Nothing could ask for OHLC until the
bundle downloaded, hydrated, and ran the bootstrap effect -- measured at ~240 ms on localhost with a
warm cache -- and the pane's symbol lives in `localStorage`, not the URL, so the server cannot render
the request either. `features/chart/lib/candle-preflight.ts` closes that gap from the other side: the
transport records the exact URL of each opening latest-N read, and an inline tag rendered as the
first child of `<body>` replays it while the bundle is still downloading, parking the parsed result
on `window.__procharting_candlePreflight`. The transport claims it on a byte-exact URL match, so a
stale or mismatched preflight costs one unused request and falls through to a normal fetch rather
than feeding a pane the wrong series; the claim is single-use, so a Strict-Mode replay or a second
pane also takes the network path. A request for a different URL does not consume it: on a reload
the pane's default series loads once before the saved layout switches the pane, and letting that
aborted request take the preflight sent the saved series' request a second time. Once any opening
request comes back from the network, `discardCandlePreflight` drops a preflight still unclaimed: a
page issues all of its own opening requests before any completes, so what is left was replayed for a
series this page did not open, and a later switch to it must fetch rather than adopt a response
fetched at page load. Replaying a recorded URL rather than re-deriving one keeps venue
routing, bar density and indicator warmup out of a dependency-free inline string. Only the request a
cold pane opens with qualifies, declared by `openingLoad` on `MarketCandleRequest`: a repair asks for
a handful of bars around the tail and is otherwise indistinguishable, so recording it would leave the
next load replaying a useless window. The replayed URL is read from storage at runtime and refused
unless it is a same-origin absolute path.

The crypto kline proxies share `lib/crypto-klines-upstream.ts`, which brings them to the hardening
`/api/stocks` already had. All four routes were bare `fetch(upstream, { cache: 'no-store' })` calls,
so every chart load from every visitor cost its own exchange round-trip with no coalescing, no
timeout and no cancellation. They now share a bounded TTL cache keyed by the exact upstream URL --
minutes for a window whose `endTime` is far enough in the settled past that the exchange cannot
revise it, and `LIVE_TAIL_CACHE_MS` for anything still covering the forming bar -- plus request
coalescing through the same `CandleRequestPool` the browser uses, so one client disconnecting cannot
abort a call another is waiting on, and a bounded upstream timeout. Caching stays in this process
rather than becoming an HTTP `s-maxage`: an intermediary would serve one visitor's tail to another
under a TTL we do not control, and responses remain `no-store` to the browser. Failures are never
cached, and because Bybit reports application errors inside an HTTP 200 the cache takes an
`isCacheable` predicate rather than trusting status alone.

There is no browser candle cache. Until 2026-09-29 an IndexedDB snapshot cache
(`features/chart/lib/candle-snapshot-cache.ts`) painted a pane on reload, and its synchronous memory
tier painted it on a symbol or timeframe switch, before the network answered. It stored only the
settled prefix, so the forming bar was never in it, and a daily bar only
counts as closed 24 hours after its open. During a session every seed therefore ended on an earlier
session, sometimes two back, and the pane showed that close as the price until the response
replaced it. A seed can be correct only when no newer bar can exist, and the browser holds no trading
calendar to know that. The seeds, the persistence calls and the module were removed. A pane now
commits empty on a switch and shows its loading skeleton until the opening response lands. A mount
effect deletes the orphaned `procharting-candle-snapshots` database. Two things were lost: the
instant repaint of a series read earlier in the session, and the last saved chart as a fallback when
the opening request fails; that load now shows its error state.

**A series tail is not a live price.** Everything outside the plot -- the watchlist row, the symbol
header, the document title -- overlays `liveLastBySymbol` onto its polled quote, because the price
line draws off the socket while quotes come from a REST poll and the two would otherwise disagree
inside one viewport. But a pane can hold a settled-only tail: every
unconfirmed server answer under `x-candle-cache: stale` does, and until 2026-09-29 so did every
cache-seeded switch. Publishing
that bar's close as the price is what the 2026-09-01 recording caught twice -- `470.07` was STRL's
2026-08-31 daily close shown as the price during the 2026-09-01 session, and `470.52`, which appeared
on the 1D -> 1W switch, was the close of the last *settled* week. `selectOpenBarClose` gates the
overlay on the tail bar's interval still being open. It asks the calendar (`getCandleCloseTime`)
rather than the settled horizon, which is the distinction from `selectFormingCandle`: an unconfirmed
pane has no horizon at all, so horizon-based logic reads its last closed bar as the forming one,
while a closed interval is closed whichever authority -- or none -- delivered the row.

**And the inverse: a live price is not a licence to rewrite a settled bar.** The quote poll may
drive a pane's newest candle when a stream falls silent, because a venue's stream host can be
unreachable for a whole network or region — `fstream.binance.com` will complete a TLS handshake and
then deliver nothing, so the socket looks healthy while the price line stops. Two consecutive quiet
polls plus a disagreeing quote were taken as proof of that. They are not, because the newest candle
is only sometimes the interval the quote belongs to. On a daily stock pane at the opening bell the
newest bar is *yesterday's* — settled, and therefore permanently quiet — so the poll rewrote its
close, high and low with today's price every five seconds. That is what the 2026-09-02 recording
caught: VST showing `O 136.50 H 139.28 L 134.90` (Sep 1's real values) with `C 137.65` ticking, and
no Sep 2 candle anywhere. A missing current-day candle looked like a present one to the legend,
indicators, drawings and alerts, which is why it went unreported for so long. `reviseFormingCandleFromQuote`
now owns the decision and bounds it twice: only `isCryptoWebSocketVenue` transports are treated as
streamed, and the newest candle's interval must still be open by `selectOpenBarClose`. Yahoo-backed
and expression panes poll rather than owning an exchange socket, so they never enter the stream-idle
fallback. The quiet-poll counter is keyed by pane index, symbol, and timeframe, since duplicate panes
on one symbol and timeframe still have independent histories and polling state; different timeframes are
different intervals. Verified live on 2026-09-02 with today's bar withheld at the data layer: across
ten quote polls the Sep 1 bar held its real `138.08` close while the quote moved between `139.60` and
`139.88`; reverting the guard reproduced the corruption within three polls, `C 138.08 -> 139.67` with
the high widening `139.28 -> 139.70`. A crypto pane with a deliberately dead socket still had its
genuinely forming bar driven by the poll, which is the case the fallback exists for.

The crypto and stock series controllers stay separate on purpose, but share their repair
bookkeeping. They reconcile genuinely differently — index-shifted versus time-anchored viewports,
interval gaps versus calendar gaps, a WebSocket batch buffer versus an SSE `replaceFrom` truncation,
a restart-and-inherit policy versus a refuse-while-one-is-running policy, refs versus an effect
closure — so unifying them would mean one controller behind six or seven strategy hooks, harder to
read than two honest implementations. What they cannot afford in duplicate is the guard deciding
which repair is currently live for a series: a divergence there is not a style problem but a pane
silently rolling backwards when a superseded in-flight repair commits over newer state.
`features/chart/lib/series-repair-registry.ts` owns that one fact — the registry map, the generation
counter, `isRegistered` (object identity, since a superseding repair is always a new object),
`isCurrent` (also not aborted and not disposed), and `retire`, which deregisters only a repair that
is still registered so a stale completion cannot evict its own successor. The stock controller passes
its effect-closure `disposed` flag as the `isDisposed` predicate; the crypto controller takes the
default and relies on `abortAll` at teardown.

Background behavior is consistent across the two scheduling primitives the chart uses. The paint
loop and the crypto candle flush ride `requestAnimationFrame`, which browsers suspend outright for a
hidden tab -- correct in both cases, since painting a canvas nobody can see is waste, and applying
rows that will not be drawn would burn React renders for a tail that `reconcileAllCryptoSeries`
supersedes on resume anyway. The quote and asset-detail pollers rode `setInterval`, which browsers
only throttle to about a second rather than stopping, so a backgrounded tab kept fetching data
nothing would render: measured at 23 requests in 60 seconds against 0 paints.
`features/chart/lib/visibility-aware-interval.ts` closes that gap. It preserves cadence across a
hide/show rather than restarting -- the next run is scheduled for whatever remains of the interval,
so a tab away longer than one period refreshes immediately on return while flicking between tabs
cannot burst the callback -- and it leaves the leading call to the caller, so adopting it at a site
that already loads once before starting a timer can neither add nor drop a first request. The replay
clock uses it too, for a different reason: the background throttle clamps a 50 ms step to about a
second, which advances the timeline up to twenty times slow and then snaps back to rate, silently
changing what the trader is watching rather than merely delaying it. Holding keeps `playing` true, so
returning resumes at the chosen speed. The Bybit socket heartbeat and the SSE keepalive deliberately
keep running, because their whole purpose is to hold a connection open while nobody is looking.

A pane carries the settled/forming boundary as one intrinsic fact rather than re-deriving it.
`confirmedThrough` answers whether a feed has authority *now*, so it is cleared the moment a socket
drops or a status event degrades -- and twenty-one sites do exactly that, each one also destroying
the only record of which bars had already closed. Losing authority does not un-close a bar, so
`ChartPaneState.settledHorizon` keeps that record separately: a monotonic high-water mark tagged with
the series it describes. The tag is what makes it safe to carry on a spread, because a pane can hold
one instrument's rows while another loads; a symbol, timeframe or `refreshNonce` change invalidates
it intrinsically, so no call site needs a reset. `setChartPanes` wraps the raw state setter and folds
`reconcileSettledHorizon` over every transition from every transport, which is why writers keep
producing `{ ...pane, candles, confirmedThrough }` and never mention the horizon; the fold advances
it, clamps it to rows that survived a truncation, drops it with a tombstone, and returns the previous
object by reference when nothing moved so normalizing cannot by itself churn React. Crypto repair
anchoring reads the horizon instead of `confirmedThrough ?? newestRow`: the old fallback anchored a
reconnect on the forming bar and concluded the series was caught up, under-filling the gap. Panes
that never proved anything keep the original fallback. `candle-series.ts` owns the vocabulary --
`advanceSettledThrough`, `clampSettledThroughToSeries`, `resolveSettledThrough`,
`selectFormingCandle`, `reconcileSettledHorizon` and `settledHorizonThrough`. Alert evaluation deliberately still reads the newest row, including the
forming bar, because a price alert is meant to fire when the live price crosses rather than only on
a close; it stays gated on `candlesConfirmed`, so unconfirmed display data cannot fire one.

Stock/index current-tail HTTP uses a separate server snapshot envelope with the same policy identity.
Only successfully parsed lake output can enter its bounded L1/Redis cache, retained for seven days.
The route starts Redis lookup and the shared lake refresh together. A sufficiently covered snapshot
whose confirmation is under 30 seconds old returns immediately with `X-Candle-Cache: stale` --
served from the envelope rather than this request's lake read -- and `X-Candle-Confirmed: true`,
while Next `after()` keeps the already-started canonical refresh alive. That confirmation is the
lake's own and is reported rather than denied: the SSE relay writes each canonical tail back
through `mergeTail({ confirmed: true })` every `STOCK_STREAM_POLL_MS`, so every charted symbol sits
inside that window continuously and a constant `false` here could not mean anything. Three things
withdraw the claim, each of them evidence from this request rather than a policy: a confirmation
older than the bound, a window that does not cover the requested limit (an undersized
`partial=true` bootstrap; a covered one is confirmed like any other), and a refresh that resolved before the cache did without coming back fresh.
`confirm=true` is unaffected -- it never reaches this branch -- so the deploy gate's
`X-Candle-Confirmed: true` probe still proves a live lake round trip.

Read `X-Candle-Cache: stale` as provenance, not as a verdict on the data: it says the bytes came
from the envelope rather than this request's lake read. A pane is what stays visibly unconfirmed
when it is incomplete or unreconciled, and that is the sense the paragraph below uses. Note also
that the confirmation forwarded here is worth exactly what the lake's `fresh` is worth. An upstream
that returned no rows at all now scores `fresh-unverified`, which the lake collapses onto `fresh`
for `x-market-data-refresh` while emitting the true state on `x-market-data-tail-state` -- a header
this route does not read yet -- so a delisted symbol's complete-but-ended series still arrives
confirmed. `docs/findings-delisted-symbols-confirmed-fresh.md` argues that is the correct answer
for such a series, and that withholding confirmation would be the regression: it disables alert
evaluation and pins the pane degraded. The open half is the live
symbol whose upstream went transiently dark, which is indistinguishable from a delisted one without
`symbol_directory` -- app-side follow-up, not a recency test in this route. A pane's `openingLoad` adds an
explicit `partial=true` contract through `/api/stocks` to the lake. If Redis has any canonical rows,
the route may paint that undersized window immediately; if only Postgres has rows, the lake returns
its initial read before filling a missing head or tail. Those rows end wherever the series was last
refreshed, which for a symbol nobody opened today is the previous session, so the route waits for the
full refresh it starts: without limit for an undersized read, and for a full-size one only within
`STALE_SNAPSHOT_REFRESH_GRACE_MS`, after which the stored rows remain the answer. The route has no
trading calendar, so a cold series waits this way when the market is closed too, when its stored
rows are usually already current; that costs one lake round trip on a first open. Both paths remain
degraded and unconfirmed when they answer from stored rows, and start one full refresh in the
background. Partial lake rows are not written into the shared
server snapshot: a delayed partial read therefore cannot overwrite a newer confirmed tail. Partial
and full refreshes use different in-process keys so a quick read cannot impersonate full coverage;
the full key still coalesces with the pane's `confirm=true` repair. Confirmation and historical
pagination ignore partial mode. An empty lake never returns early, so its first bootstrap completes
before it answers. The SSE 10-row bootstrap remains a separate range claim from the wider pane
request, preventing the live tail from suppressing history coverage. Stock stream windows can legitimately be empty on a cold database before
the regular session (five hours for 5m and fifteen hours for 15m); the
independent wider pane bootstrap supplies prior-session history in that case. Stock confirmation asks for
the pane's opening requirement or already loaded depth, capped at 1,000, instead of always starting
an unrelated 1,000-row fetch. Past that age the seven-day
retention was the only bound, so a chart opened just after an opening bell could be answered from a
window stored before it — measured in production on 2026-09-02 at 96 minutes for MRNA and 39 for
AAOI, both ending on the previous session, which is a daily pane with no current-day candle at all.
An older snapshot therefore waits up to 1.5 s on the refresh it already started and prefers it. That
wait is a courtesy, never a latency gate: an opening-bell herd can hold the lake past the window and
the stale rows still paint, and the instrument legend's `Stale` chip labels them once the feed has stopped vouching for the pane for a grace and its newest bar's interval has closed (see "Market session"). `confirm=true` waits for that refresh. Redis get
and serialized set operations have a 250 ms abortable ceiling and therefore cannot become response
authority or an unbounded latency gate. Historical `endTime` pagination stays an uncached lake read,
and every stock path continues to fail closed rather than calling Yahoo/Alpaca around the lake.

Confirmed latest-N stock results replace their authoritative suffix instead of unioning it with old
rows, so a lake quarantine/deletion cannot be resurrected by Redis. SSE validates strict canonical
tuples, merges fresh tails into an existing full snapshot, and emits `replaceFrom` plus the complete
tail when a timestamp disappears inside that tail. Timestamps merely rolling out before the new
latest-N boundary are preserved as history. A fresh empty result is a post-refresh database re-read
and therefore tombstones the server/browser fallback; the first SSE observation emits an explicit
full reset. A degraded empty result is not deletion proof and leaves the last canonical fallback
displayable but unconfirmed. SSE batches are rejected atomically when any row is malformed, so a
partially parsed batch can never accompany a replacement boundary. The client buffers those
replacements while its `confirm=true` repair runs, commits REST plus SSE rows atomically, caps the
result, preserves either a latest-pinned or timestamp-anchored viewport, and marks the series live
only after confirmation. Stream errors, degraded statuses, and connection errors clear authority
immediately.

Synthetic ratio panes propagate the authority of both legs. A confirmed latest-N ratio window
replaces its proven suffix, so timestamps removed from either canonical leg cannot survive in the
pane. When both confirmed legs derive no overlap, the result is an authoritative empty
tombstone that clears pane history; degraded no-overlap still preserves the old ratio as
display-only data.

Crypto uses one coordinator only for venues with active subscriptions. It diffs subscriptions on a
healthy socket; waits for a matching positive provider acknowledgement or first valid subscribed
candle before reporting open; rejects negative acknowledgements; and bounds sockets stuck in either
CONNECTING or open-without-authority. Every subscription added to an already-authorized socket gets
the same bounded acknowledgement deadline; activity from another stream cannot mask a silently
rejected addition, while a valid candle acknowledges only its own wire key. Authorized sockets have
a 60-second inactivity watchdog, Bybit heartbeat/pong handling, and exponential reconnect with
jitter capped at 30 seconds. Provider events are validated at the shared candle boundary. Normal
events are keyed by series/timestamp and flushed once per animation frame, producing one ordered
batch merge and one React update rather than one full-array copy per message.

Every socket open, unexpected timestamp gap, browser `online` event, and return to a visible tab
starts an overlapped latest-window REST repair. Stream rows received during repair are ordered and
buffered; generation and abort checks reject obsolete work. Short gaps merge the REST suffix and
buffer into existing history. When elapsed coverage exceeds the 1,000-row provider cap or has no
timestamp overlap, the pane replaces its latest window and resets history pagination rather than
claiming a continuous series. Pending animation-frame rows are transferred into repair, or retained
as unconfirmed/offline data if the venue fails. All pane, repair, browser-cache, and live-event arrays
are capped at 50,000 rows; monthly close boundaries are calendar-aware rather than fixed at 30 days.

Deep history remains demand-paged in oldest-first batches of at most 1,000 and its exhausted/loading
state remains memory-only. The browser snapshot stores the actual bounded rows and historical
confirmation watermark, not a durable sparse coverage-interval map; long-gap replacement therefore
repairs the visible/latest window first and lets ordinary pagination refill older history. Dedicated
cache/reconnect timing telemetry is also not yet exported. Those are observability and deep-history
enhancements, not authority shortcuts: a pane whose feed has stopped vouching for it while it paints a closed interval says so on the legend ("Market session" -> `session-stale`). Mind the three separate things the word "confirmed" names here. The HTTP `x-candle-confirmed` header answers whether *this request* outran its own refresh. The client field `pane.candlesConfirmed` is a different value and is routinely *true*: the relay `status` event sets it within one poll whenever the lake tail is fresh, which is exactly what lets candle alerts fire at all -- it is authority, cleared the moment a socket drops. And `confirmedThrough` is a third thing again. None of them is the chip's input: it reads `feedUnconfirmedSince`, a lapse stamp that persists and ages, folded centrally from `feedStatus` and the relay's `tailState`.

Production evidence on 2026-08-28 motivated the outage-safe fast path: the app
document responded in roughly 0.19 seconds and a crypto chart painted its first candle in roughly
1.0 second, while `/api/ready` returned 503 with `market-data` unreachable. A direct AAPL candle
request waited roughly 14.35 seconds before 502, and the browser's stock pane failed after roughly
6.2 seconds. These numbers describe the observed incident, not healthy-path service-level targets.
The configured SSH host in the local environment is still not a resolvable production target, so
container logs and a production database query plan remain external follow-up work rather than a
reason to bypass the canonical lake.

- **Schema** (`infra/supabase/migrations/006_market_data_candles.sql`,
  `007_market_data_backfill_progress.sql`, and
  `013_market_candles_integrity.sql`, plus token-owned live leases in
  `016_market_fetch_window_claims.sql` and whole-row provenance in
  `017_market_candle_provenance.sql`, applied via `supabase.sh migrate`):
  `market_candles` (PK `venue+symbol+interval+time`,
  venue CHECK allows only `stocks`/`indices`, upsert-on-conflict so restated
  tails self-repair; finite positive OHLC, non-negative volume, high/low
  envelope CHECKs, and `source_provider` constrained to
  `legacy|external|yahoo|alpaca_sip`), `market_candles_quarantine` (RLS-protected immutable
  originals plus provider-repair status for rows removed during integrity
  enforcement), `market_fetch_windows` (provider-keyed, certified
  effective-coverage log with cooldown, so one upstream cannot suppress
  another), `market_ingestion_state` (resumable candle bounds plus
  provider-tagged wall-clock tail progress and a bounded no-data retry marker).
  RLS on; only `service_role` has access — same pattern as migrations 003/005.
- **Service** (`services/market-data/`): Node 22 + TypeScript, `node:http` + `pg`
  are the only runtime dependencies (no framework), tsc build for Docker,
  `node --experimental-strip-types` for local dev/tests. Endpoints:
  dependency-free `GET /live`, database/compiler-aware `GET /health`,
  `GET /candles?venue&symbol&interval&limit&endTime&startTime&refreshTail`
  (oldest-first `[ms,o,h,l,c,v]` tuples — the same shape as the app's
  `/api/stocks` — plus `X-Market-Data-Source: db|mixed|upstream` and
  `X-Market-Data-Refresh: not-requested|fresh|degraded`), and
  `POST /ingest` for external/future producers. A successful nonempty external
  ingest clears a stale unsupported marker, but its unproven extrema do not
  initialize or widen the certified resumable anchor. The backfill CLI uses the
  same bulk-upsert path directly against Postgres.
- **Candle validation boundary**: one shared runtime validator requires a
  positive safe-integer timestamp, finite positive OHLC, finite non-negative
  volume, and a valid high/low envelope. Provider gap-fill and backfill paths
  omit malformed bars individually, log venue/symbol/interval/time/provider and
  the rejection reason, and keep valid neighbours; `POST /ingest` rejects an
  invalid batch with HTTP 400. `upsertCandles` asserts the same invariants as a
  final caller-independent boundary, and migration 013 installs equivalent
  PostgreSQL CHECKs. Zero-volume bars remain valid; rejected bars become chart
  gaps rather than fabricated or clamped prices.
- **Gap-fill** (`src/gapfill.ts`): boundary-based coverage only (cache head/tail
  vs requested window; tail is stale after `min(intervalMs, 4h)`), never
  interior-density based, so stock weekends/holidays don't cause refetch loops.
  Missing ranges are fetched upstream (skipped only when a recent row for the
  configured provider covers the range), upserted, re-read, and returned. The
  fetch log stores the actual provider's certified coverage rather than the
  requested range. Successful on-demand writes initialize or widen the one
  certified contiguous `market_ingestion_state` anchor only when that coverage
  connects; disjoint candle clusters remain cached without changing resumable
  progress. A `refreshTail=true` read re-fetches a rolling inclusive correction
  window (at least the SIP delay plus one candle duration and polling jitter,
  with eight calendar days for daily bars), so the forming row and recent late
  corrections can replace the same primary keys.
  Live refreshes atomically claim one `market_fetch_windows` lease per series and
  ten-second wall-clock bucket. Populated-series tail corrections use a stable
  sentinel window identity. Empty-series bootstraps use stable negative claim
  identities derived from an explicit start or implicit limit, so moving wall
  clocks coalesce identical work without allowing a narrow request to suppress
  a wider one or growing the evidence table every ten seconds. A unique claim
  token is required to complete or release
  a lease, so a stale worker cannot mutate a newer owner's lease. Successful
  zero-bar live evidence suppresses identical requests only for the ten-second
  live refresh bucket, then permits recovery from a temporarily empty provider
  response. Duplicate bootstrap waiters use that same evidence horizon, so an
  earlier empty completion cannot release them while the current owner is still
  fetching. Historical fetch-window evidence retains the general one-hour
  cooldown; populated live corrections keep their existing one-claim-per-bucket
  cadence. Completion and
  release are owner-conditional updates and never delete durable fetch evidence;
  a release clears the bucket for immediate same-bucket retry, while the
  twenty-second stale-lease bound lets a later owner recover from a dead worker.
  One live provider operation uses a timeout capped at eight
  seconds, below the relay cadence. The response is always a final Postgres
  re-read after any upsert and before HTTP/SSE/MCP delivery, including when a
  post-upsert metadata write fails. A failed range or one failed leg of an
  otherwise usable Yahoo/SIP hybrid is returned as `degraded`, never `fresh`.
- **Upstream adapters** (`src/upstream/stocks.ts`) are ported from the app's
  proven `app/api/stocks/_lib.ts` (Yahoo chart API incl. 60m→4h/8h/12h
  aggregation, consolidated Alpaca SIP with Yahoo fallback). Yahoo retention and
  per-request spans are separate: 1m retains ~30d but pages in 7d requests;
  5m/15m/30m retain 60d; 1h-derived feeds retain ~730d. A six-hour margin keeps
  requests inside Yahoo's now-relative caps, expired windows return exhausted
  without a known 422, and out-of-range intraday/daily ticks are filtered. Yahoo
  can stamp a live weekly/monthly partition a few seconds beyond a request's
  frozen `period2`; calendar rows therefore survive until period canonicalization,
  whose final canonical key is still bounded by the caller's range. Detailed
  fetch results carry the actual provider plus proven wall-clock coverage, so a
  retention-clamped Yahoo fallback cannot masquerade as contiguous Alpaca
  history. Alpaca pagination/result-limit overshoot narrows coverage to the
  earliest retained candle instead of certifying a discarded prefix. Only
  canonical empty responses mean exhaustion: Yahoo may report no-data explicitly,
  return `timestamp: null`/`[]` with a canonical empty quote, or return the
  pre-listing shape with `meta`, an exactly empty `indicators.quote[0]`, and no
  `timestamp`. Those forms produce a
  successful empty historical page and cache the exhausted coverage instead of
  surfacing HTTP 502. A missing timestamp beside price arrays, or a missing quote
  payload, remains malformed and throws.
  Those same canonical empty forms also reach the live tail, where they mean the
  series has stopped rather than that history is exhausted. A `refreshTail` read
  that completes without obtaining a single bar is scored `fresh-unverified`
  rather than `fresh`: nothing failed, so it is deliberately not `degraded`, but
  no evidence of the current tail was ever observed. A read whose tail claim was
  already held scores `deferred` instead: it did no upstream work at all, so it
  is evidence about contention rather than about the tail. That separation is
  what makes `fresh-unverified` usable -- `tailRefreshBucketMs` is capped at ten
  seconds and the chart's SSE relay polls on exactly that period, so an ordinary
  `/api/stocks` read for a charted symbol routinely loses the claim, and while
  both verdicts shared one token the dark-upstream signal was drowned in that
  contention. A deferral outranks the empty reading when a request produces both.
  A deferred read of a populated series waits for the claim's owner before it re-reads:
  while `isFetchWindowClaimHeld` reports an unexpired owner it polls every 50 ms, bounded
  by `liveTailFetchTimeoutMs` and the request signal. It used to re-read at once, before
  the owner had written anything, so during a session it answered with the previous day's
  bar the owner was replacing, scored `deferred` and served as `confirmed: true`. The
  chart's HTTP opening read and its SSE poll routinely race for the same bucket, so one of
  them lost that way and the chart painted yesterday's close before the other painted
  today's. An owner that fails releases the claim, and a wait that times out serves the
  stored rows as before. An owner killed outright (OOM, SIGKILL) leaves its claim held until
  the 20 s `tailRefreshLeaseMs` expires; for that window each waiter spends up to
  `liveTailFetchTimeoutMs` before serving the same stored rows it would have served at once.
  `waitForClaimedBootstrap` already accepts the same bound for an empty series.
  The tail correction window always spans the stored maximum, so an empty answer
  cannot mean "market closed" -- only that upstream no longer serves the series
  (a delisted symbol answers this way permanently, and its stored rows remain the
  complete authoritative series). `x-market-data-refresh` collapses both
  `fresh-unverified` and `deferred` onto `fresh` because the application is a
  separately deployed image that coerces unrecognized tokens to `degraded`; the
  precise state travels on `x-market-data-tail-state`, which `/api/stocks` echoes
  verbatim and omits when an older lake sends none.
- **Only a proven tail re-dates the confirmation.** `lakeTailRefreshWasProven` reads
  that header and gates the three sites that write the durable `confirmedAt` -- the
  route's `storeSnapshot`, its snapshot read-back, and the SSE relay's `mergeTail`,
  which would otherwise re-stamp on every poll. Neither `fresh-unverified` nor
  `deferred` counts as proof: the first obtained no bars and the second never called
  upstream at all, so neither has a confirmation to record nor grounds to discard the
  last real one. An unrecognized verdict still counts as proven, matching the collapse
  above -- an app that does not know a token must not brand a series stale. The rows
  are still served, still persisted and still reported `confirmed: true`: withholding
  any of those disables alert evaluation for every Yahoo venue, and an ended series is
  genuinely complete. Nothing infers a symbol's
  status from the verdict -- see docs/findings-delisted-symbols-confirmed-fresh.md for
  why that classification was evaluated and rejected, and why separating a delisted
  symbol from one whose upstream went dark would need `symbol_directory`, which the
  lake does not hold.
  Transient connection, response-body, 429, and 5xx failures make up to three
  attempts. The duplication is deliberate: the lake must stay independently
  deployable. US `1m`–`12h` and `1d` persistence uses `feed=sip` with
  `adjustment=split,spin-off` (cash dividends excluded); IEX is never canonical
  because it represents only one exchange. Spin-offs must accompany splits:
  split-only HON history returned a 461.48 close for 2021-06-02 beside Yahoo's
  228.08, whereas the combined adjustment returned 227.88. Interleaving those
  split-only SIP restatements created isolated price and indicator spikes in
  daily and intraday charts. Providers may still differ in their ordinary
  historical prices and volumes; no client-side jump filter alters their data.
  A live range is combined only at whole-candle granularity: Yahoo
  owns forming rows, while an Alpaca row replaces the complete OHLCV tuple only
  after its full interval/session close is at least the account's 15-minute SIP
  delay behind the wall clock. Every Alpaca intraday source row is checked
  against the authenticated trading calendar, so pre/post-market rows and rows
  beyond an early close cannot enter the canonical series. `1h`, `4h`, `8h`,
  and `12h` requests use 30-minute SIP source bars: the first aggregation builds
  regular-session hourly rows from the 09:30 New York open; higher intervals
  then retain the existing Yahoo-compatible UTC-floor keys. A partial final
  bucket settles only 15 minutes after that day's actual close. Daily Alpaca
  New-York-midnight timestamps normalize to the same 09:30 New York session-open
  primary key (09:30 remains stable across Eastern DST), preventing duplicate
  daily rows. Daily history before Alpaca's July-2020 floor remains on Yahoo.
  Each returned row retains its whole-row source through validation, dedupe,
  repair, and persistence. PostgreSQL atomically ranks `alpaca_sip` above
  `yahoo`, `legacy`, and `external`, permits settled same-source restatements,
  and prevents a transient Yahoo fallback from downgrading a settled SIP row.
  One exception to same-source restatement (2026-09-28): a Yahoo row restating a
  stored Yahoo row of a US stock's intraday interval keeps the larger volume. For NYSE
  and NYSE Arca listings Yahoo re-serves the minute fifteen minutes back with its prices
  intact and its volume zeroed, all session, and every Yahoo bucket containing that
  minute dips with it; SIP still replaces the whole row once it settles. The
  data-quality auditor applies the same rule when it compares, reading provenance
  through `selectRangeSourcedCandles`, so a stored Yahoo row above Yahoo's zeroed
  restatement is not an unresolved defect while a stored SIP row is still compared exactly.
- **Provider spelling of dot-form keys (2026-09-28).** The lake stores a key as
  the caller spelled it. A US class share or unit therefore exists under the
  catalogue/Alpaca dot form (`BRK.B`, `AAC.U`; symbol directory, fundamentals,
  data-quality discovery, chart seeds) and under the Yahoo form (`BRK-B`; the
  nightly NASDAQ Trader sweep, and scanner chart ids until 2026-09-28). Alpaca serves the dot form
  up to 1d, while 1w/1M come only from Yahoo, which answered the dot form
  `Not Found`, parsed as a verified-empty history. About 60 dot keys had daily
  scanner rows but no weekly or monthly series. `fetchYahooCandles` now tries
  the key as given and, only on a symbol-level `Not Found` for
  `^[A-Z]{1,5}\.[A-Z]$`, retries once as `X-Y` (`X-UN` for units). It keeps
  the resolved spelling per process. Stored keys, provenance and genuine
  exchange suffixes (`LI.V`, `VOD.L`) are unchanged. The two keys still
  appear as separate scanner rows (only the dot key joins fundamentals), each
  opening its own key on the chart. The app's own Yahoo builder
  (`fetchYahooChartData` in `app/api/stocks/_lib.ts`: snapshots, asset-details,
  the session chart) applies the same retry, so a dot key's quote no longer
  answers 502. Warrants and rights stay without 1w/1M: Yahoo carries no history
  for them, and Alpaca has no weekly timeframe here.
- **Stock availability recovery (2026-09-08).** The symbol-wide adjustment gate
  from PR #378 was reverted after its initial baseline made ordinary stock reads
  wait for all stored intervals to be repaired. An unavailable old minute range
  could therefore block a daily chart. The deployed migration 029 remains in
  migration history, but the restored runtime does not consult its state. Any
  replacement must prove cold-rollout chart availability and scanner/backtest
  history coverage before release; a healthy schema is insufficient evidence.
  See `docs/qa/stock-chart-recovery-2026-09-08.md`.
- **Corporate-action repair** (`src/repair-candle-adjustments.ts`,
  `npm run repair-adjustments`) re-fetches existing stock SIP keys after an
  adjustment-policy correction. It defaults to a dry run across all SIP series;
  `--symbols=HON` narrows the scope. `--apply --audit-file=PATH` exclusively
  creates a JSONL audit and fsyncs original/replacement tuples before writes.
  Keyset pages and bounded time windows avoid truncating sparse targets at the
  provider's 10,000-bar cap. Only valid, unambiguous SIP tuples at exact stored
  timestamps qualify. Atomic updates compare the original OHLCV and provider,
  preserving concurrent corrections and never inserting or deleting history.
  Existing revision/scanner triggers notify downstream consumers. Missing
  provider rows, conflicts, and failures remain visible in the summary and
  produce a nonzero exit. Deploy the corrected provider before applying repair.
- **Historical daily price residue (2026-09-06 audit).** Correctly keyed interior
  daily rows can still contain old forming-session OHLCV. A fresh 46-symbol audit
  found nine high/low differences in 11,592 matched one-year bars: eight legacy
  rows with incomplete-session evidence, plus QCOM where the stored tuple exactly
  matches SIP and Yahoo disagrees. AAPL's August 7/11 rows were first inserted
  during the session; the original Yahoo daily path's `maxTime + 1` tail fetch
  skipped same-key restatements. Current deployed SIP settlement and overlapping
  tail correction protect recent data but only revisit eight calendar days for
  daily bars. Boundary coverage, timestamp-phase repair, and SIP-only adjustment
  repair do not reconcile older correctly keyed legacy values. Historical repair
  must explicitly re-fetch full tuples through canonical persistence and preserve
  provider disagreements. See `docs/qa/daily-candle-divergence-2026-09-06.md`.
- **Yahoo intraday quote observations never become candle keys.** Active Yahoo
  `1m`/`5m`/`15m`/`30m`/`60m` chart payloads end with an extra live quote whose
  timestamp equals `meta.regularMarketTime`. That value is the last-trade clock,
  not a bucket start: polling it every ~10 seconds formerly created a different
  `(venue, symbol, interval, time)` key on every response. The resulting flat,
  zero-volume rows displaced real history and fed false samples into price,
  volume, indicators, alerts, scans, backtests, exports, and MCP tools. The
  Yahoo adapter now removes only the terminal row that exactly matches
  `regularMarketTime` and has flat OHLC with `volume === 0`
  (`omitYahooTerminalLiveQuote`). `1d` applies the same test before
  `realignYahooDailyLiveQuote`, which would otherwise re-key such a row onto the
  session open, where it is indistinguishable from a session that did not trade.
  Yahoo's `1d` endpoint is not observed to emit that row — probed 2026-09-19, the
  `30m` terminal quote is flat and empty on SPY, NVDA, SMCI and STRL while every
  `1d` terminal row carries real volume — so on daily this closes a laundering
  path rather than fixing an observed payload. Calendar intervals keep their own
  collapse, and real flat/no-volume candles without the metadata match remain
  valid: a session that did not trade is published exactly that way, keyed at the
  session open. Sampled 2026-09-19, 86 of 297 US symbols held such rows (7,266 of
  them, SUMAU/XCBEU/HCHL/RAC in consecutive runs), and all 520 of the recent ones
  stored in production matched Yahoo's own daily history, so no repair pass may
  delete them. For legacy rows, every persisted-candle database selector learns every
  phase represented by non-flat Yahoo/legacy rows in the full series. This
  preserves non-US and split sessions as well as Yahoo's 09:30-anchored hourly
  bars. It excludes only flat, zero-volume Yahoo/legacy rows outside all of those
  proven phases. A known-phase row remains visible even beside a proven artifact
  because its origin is ambiguous without the response metadata. This predicate
  runs before ordering and pagination, has no over-read cap, and never classifies
  `external` or `alpaca_sip` rows. The common boundary covers charts, bounds,
  scans, backtests, exports, and direct service consumers.
  Migration
  `025_market_candles_intraday_live_quote_cleanup.post-market-data.sql` applies
  the same conservative off-phase rule to the shared lake, first copying each
  deletion and its `off_phase` reason to
  `market_candles_intraday_quote_audit`. A replay over the earlier migration
  drafts marks inherited audit rows for a multi-phase recheck, restores an old
  scalar-phase deletion only when current non-flat rows from any provider prove
  its timestamp belongs to another valid phase, and restores historical
  `poll_cluster` rows because those on-phase rows are ambiguous. Historical
  `poll_cluster` keys are excluded from the fresh-delete path. Both recovery
  paths use conflict-safe inserts, so a provider correction at the same key wins.
  Fresh, proven off-phase deletions are not eligible for that legacy
  reconciliation, and a series with no non-flat phase evidence remains untouched.
  The sweep first materializes the small flat-zero candidate set, then derives
  phases only for those series via
  the `(venue, symbol, interval, time)` primary-key prefix. It does not aggregate
  phases for the complete lake. A five-second lock timeout, ten-minute statement
  timeout, and idle-transaction timeout bound contention and ensure a canceled
  deployment cannot leave the repair backend alive indefinitely. The VM applies
  this named post-market-data phase only after the canonicalizing service passes
  readiness, so an old poller cannot recreate removed keys.
- **Daily candles are realigned onto the session phase, not left where the live
  quote clock puts them.** The `1d` response carries the same defect the weekly
  one does: while a session is open, Yahoo can stamp the forming day's row with
  `regularMarketTime` instead of the session open. Unlike the intraday artifact
  it is not flat and zero-volume — it holds the day's real OHLCV — so it must be
  moved rather than dropped, or the current day loses its candle outright. Daily
  had no defence at all: `isYahooIntradayInterval('1d')` is false, the calendar
  collapse runs only for `1w`/`1M`, and the selector predicate degrades to `true`
  because no `LEGACY_YAHOO_INTRADAY_INTERVAL_MS['1d']` exists. Every US symbol
  sampled in production carried the residue — a `2026-08-24T20:00:00Z` twin
  beside a real `2026-08-24T13:30:00Z` on SPY, NVDA, AAPL and nine others, and
  VST additionally at `2026-08-12T14:16:41Z` and `18:44:04Z`, mid-session — which
  the SSE tail then shipped to charts as two candles for one day.
  `realignYahooDailyLiveQuote` (`upstream/stocks.ts`) re-keys that row onto Yahoo's
  explicit `currentTradingPeriod.regular.start`. It fails closed when session
  metadata is absent or inconsistent, so the first bar after either DST transition
  cannot inherit yesterday's phase. When the canonical key already exists, all
  cumulative observations collapse into one candle: original open, high/low
  envelope, latest close, and maximum volume.
  `src/repair-daily-candles.ts` (`npm run repair-daily`) clears rows persisted
  before this existed. Minute-aligned Yahoo/legacy phases vote on the dominant
  phase, `alpaca_sip` phases are the sole authoritative anchors when present, and other
  external rows neither vote nor become mutation targets. Short ambiguous non-seasonal
Yahoo-only models—including ties and weak unpaired pluralities—fail closed. Repeated
off-canonical non-hour phases are mutable only when every occurrence has a canonical twin;
otherwise the whole series fails closed as a possible real schedule regime. A one-hour
  sibling is canonical only with repeated observations,
  a newest-tail observation, or SIP evidence; a lone same-day twin can be deleted
  when its canonical key exists, but an unoccupied seasonal singleton is never
  re-keyed speculatively. Multiple orphan snapshots merge onto one canonical key
  with their original open, high/low envelope, latest close, and maximum volume.
  The default scan is uncapped and lists every fail-closed series with a `skipped` total,
  so zero planned mutations cannot be mistaken for a fully clean lake. Apply mode takes a table lock, reloads and replans
  each series inside its transaction, deletes proven originals, inserts any
  replacements, and reports the locked plan rather than the earlier preview.
- **A quote row from an earlier session is keyed at that session's open or dropped,
  never kept at the quote clock (2026-09-29).** `currentTradingPeriod` can describe a
  later session than the row keyed at `regularMarketTime`: New York's period rolls at
  local midnight (observed 03:57–04:07Z), and a thin name that has not printed since is
  served as one row keyed at its last print whatever the window (AFJKR on 09-28: a lone
  `09-24T20:00:00Z` row with the 09-28 period). The realign used to keep such a row, so
  every sweep after that session wrote it beside the real bar — 16–82 twins a day since
  09-16. For an `America/New_York` listing whose period opens at 09:30 the row is re-keyed
  to 09:30 New York on its own New York date (a regular-hours print proves the exchange
  was open; early closes never move the open). Anything else is dropped: an FX Sunday
  tick (EURUSD=X `2026-09-20T21:45:07Z`) belongs to no bar Yahoo publishes, and futures
  key special days at 09:30 instead of midnight (GC=F 2025-11-28 at 14:30Z), so no key is
  provable without a calendar.
  Yahoo's keying also depends on the request window: a window holding only one session
  gets the row at `regularMarketTime` all day and until its evening restatement (~01:20Z),
  a multi-session window gets the open. The nightly sweep's window is single-session on
  Mondays, after holidays, and whenever `tail_cursor − 1d` skips the previous session.
  The 09-08 duplicates (7,361 rows) and 09-14 ones came from that shape while the sweep
  still ran the stale `procharting-market-data:local` image with no daily realign at all
  (its logs reject `--venue forex`, which predates 08-30); #441 fixed the image on 09-16.
  `repair-daily` takes `--venue=V`, and a Yahoo twin that carries volume replaces its
  day's flat zero-volume Yahoo placeholder rather than being deleted. It is narrow in
  practice: in the 2026-09-29 run it applied once (CXCQ 09-24), and Yahoo's own settled flat
  zero-volume row for that day restated it on the next refresh; AFJKR 09-18's placeholder
  (Nasdaq: 0.1234 on 794 shares that day) is not a Yahoo row, so only its twin was deleted. A forex orphan is deleted, never re-keyed (2026-09-29). Yahoo keys FX bars only at
  London midnight Monday to Friday — Sun–Thu 23:00Z under BST and Mon–Fri 00:00Z under GMT,
  for every pair over two years — and all 23 forex orphans in the lake were quotes stamped
  between Friday's close and Monday's bar (9 stale quotes while FX was shut, 14 Sunday-evening
  ticks after the reopen). The nearer-neighbour projection had planned 22 of them onto Friday
  and Saturday 23:00Z, London Saturday and Sunday, where Yahoo publishes nothing (EURUSD=X
  `2026-09-20T21:45:07Z` onto `2026-09-19T23:00:00Z`). A weekday quote row can no longer become
  an orphan now that ingest keys the current session's at the period start and drops an
  earlier session's. A per-series weekday calendar was rejected: Yahoo's DX-Y.NYB Sunday keys
  are null placeholders, but the lake holds one stray Sunday row that would have taught the
  calendar a phantom Sunday. Commodities and bonds keep the projection; Yahoo keys their special
  days off-phase for real (GC=F 2025-11-28 at 14:30Z) and the unpaired-phase rule already
  leaves all 25 series untouched.
- **A New York listing gets no daily bar on a Saturday or Sunday (2026-09-29).**
  `isWeekendKeyForNewYorkListing` in `upstream/stocks.ts` drops a `1d` row keyed on a New
  York weekend when Yahoo's `exchangeTimezoneName` is `America/New_York`, and
  `recoverFormingDailyCandle` skips a period that starts on one. Futures reopen at 18:00
  New York on Sunday for Monday's session, but Yahoo's `currentTradingPeriod.regular`
  describes the New York calendar day until midnight. Observed on a weekday (2026-09-29):
  04:00Z–03:59Z next day. On Sunday the start is proven by DX-Y.NYB's 09-20 row, an exact
  fold of the 22:00–23:22Z minutes, which the minute rebuild keys only at the period start.
  A Sunday-evening payload has not been captured yet. Until midnight, Monday's forming row
  reached the Sunday 04:00Z key three ways. Yahoo keys it at the period start in a
  multi-session window (the lake's), and at the quote clock in a single-session window,
  which the realign then moved to the period start; both were observed on the weekday.
  Where Yahoo serves the Sunday slot as a null placeholder, the minute rebuild folded the
  evening's bars onto it. The fix covers all three whichever one Yahoo uses on Sunday.
  Production held 19 such rows in 16 series (13 commodities, 5 bonds, DX-Y.NYB), all dated
  09-20 or 09-27 and last written between 22:25Z Sunday and 03:18Z Monday. The Sunday row
  is Monday's session: CL=F's Sunday open 93.58 is Yahoo's Monday open. Yahoo keys that
  session on Monday once the period rolls, so dropping it loses nothing. Scope stays New
  York because Tadawul trades Sunday to Thursday (2222.SR 2026-09-27 is a real bar), and
  Yahoo has no weekend row with values in any of the 46 commodity, bond and forex series
  over four years. `repair-weekend-daily` deletes the stored rows. It re-proves each row
  against Yahoo (New York listing, no valued row at the key, valued rows on both sides)
  and deletes in one transaction. The same evening mechanism also overwrites a weekday's
  bar with the next session until Yahoo restates the day after midnight, and when Yahoo
  then serves that day as null the overwrite stays (GC=F 09-28 holds Tuesday's open
  4150.1). The weekend rule does not cover that case.

- **The running session's daily bar is rebuilt from Yahoo's own minute bars when
  Yahoo has not filled it in yet.** The `1d` response publishes the current
  session as a *null-filled placeholder*: the session-open key is already in
  `timestamp` while every OHLCV array holds `null` at that index. `parseYahooCandles`
  drops it — correctly, a null row is not a candle — so the series ended on the
  previous session and the chart's newest candle was yesterday's close while
  `/api/stocks/snapshots`, which reads `meta`, showed the live price. Measured
  2026-09-17: IEHC's `1d` response carried `2026-09-17T13:30:00Z` with O/H/L/C/V all
  null beside a complete Sep-16 row and stayed that way all morning; UTMD and AMS
  were frozen identically across 12.5 minutes of polling while their quote volume
  advanced. Liquid symbols are in the same state for the first minutes after the
  opening bell, which is what made a chart opened at the bell paint the previous
  session's close every single morning.
  `recoverFormingDailyCandle` (`upstream/stocks.ts`) folds Yahoo's own one-minute
  bars for that session — which exist from 09:30:00 — into the missing row, keyed at
  `currentTradingPeriod.regular.start`. It reads candles, never the quote metadata:
  `meta` carries no `regularMarketOpen`, and a bar whose open is guessed is worse
  than no bar. The fold reproduces the row Yahoo itself publishes later: on every STRL
  sample compared on 2026-09-17 the folded open, high and low matched the daily row
  exactly, and close differed only by the seconds between the two responses. Volume is
  the field that genuinely trails, because off-exchange prints
  reach the daily aggregate before the minute bars, so the forming bar's volume is a
  floor the provider's own row corrects. It stays a recovery, never a synthesis: it
  runs only while that session is open and only when the caller's window wants that
  key, so historical pagination never pays for the extra request; no prints in the
  session means no bar; and the real daily row supersedes it on the next poll that
  finds it filled, as does the settled `alpaca_sip` row later.
- **The running session's week or month is rebuilt from daily bars when Yahoo's
  period response has no row for it (2026-09-28).** Yahoo publishes that row of a
  `1wk`/`1mo` response as the same placeholder as the daily one. On a period's first
  session the row is the whole period, so the series ended on the previous period:
  VST, SPY and IWM served the 09-21 week (VST close 138.46) from the opening bell until
  09:45:18 New York while the quote traded 136-137; NASDAQ names had their week from
  the first poll. A healthy response always has a row for today's exchange day (the
  anchor row itself on the first session, a quote-time row later), so
  `recoverFormingPeriodCandles` (`upstream/stocks.ts`) runs only when that row is
  missing, while the session is open, and once the quote clock shows a print in the
  session (`regularMarketVolume` cannot say that: Yahoo carries the last session's volume
  forward until the next print).
  It fetches Yahoo `1d` for the period, which brings the daily recovery with it,
  replaces the period's rows with those days, and lets `canonicalizePeriodCandles`
  key the result at Yahoo's anchor (the first session open when the response has no
  anchor, which Yahoo's earlier-keyed row later replaces). The daily and minute
  requests share one 2.5-second deadline, and a failure costs only the forming bar.
- **Weekly and monthly candles are Yahoo-only and calendar-canonicalized.**
  Alpaca exposes no `1Week`/`1Month` timeframe, and apart from the rebuild above
  neither interval is derived from daily bars, so `1w`/`1M` come straight from Yahoo
  `1wk`/`1mo`. Yahoo does
  not return a single bar for the period currently forming: it returns the
  settled part keyed at the period open *plus* an extra row keyed by
  `regularMarketTime`, the live quote clock. Since the primary key is
  `(venue, symbol, interval, time)`, an uncanonicalized poll minted a fresh key
  every ~10s and inserted rather than restated — production accumulated 440 rows
  for one APP week, which displaced real history from the query window entirely.
  `canonicalizePeriodCandles` (`upstream/stocks.ts`) now collapses each response
  onto one bar per calendar period before persistence. The collapse is
  two-level, because duplicates inside a period have opposite arithmetic:
  successive snapshots of the same trading day are cumulative and must not be
  added, while genuinely disjoint days must be. So the last snapshot per
  exchange-local day wins, then those days merge across the exchange's calendar
  period (the day and period come from Yahoo's `meta.exchangeTimezoneName`,
  UTC when absent). The merged bar keeps the group's earliest provider
  timestamp — settled weeks sit at the exchange's own midnight (04:00 UTC under
  EDT, 05:00 under EST) and re-keying them would rewrite stored history.
  Periods anchor to Monday / the first, never `floor(time / INTERVAL_MS)`, which
  would bucket weeks on Thursday because epoch 0 was a Thursday. The exchange's
  calendar matters east of UTC, where its midnight is the previous UTC day
  (Sunday 23:00 UTC for London under BST, 22:00 for Frankfurt, 16:00 for Hong
  Kong, 15:00 for Tokyo). Grouped by the UTC day, that anchor and the period's
  live row landed in different UTC periods; the live row was stored alone at its
  quote time, and the forming-period key rule below refused every later poll, so
  the chart showed two bars for the period with the last one frozen — every
  period, not only the first (USDTRY=X 1W on 2026-09-22). The merged bar keeps
  the anchor's key, so stored history is unchanged. The lake's period index
  still buckets by UTC, which files such an anchor under the previous UTC week or
  month; that is consistent for every past period. What it hid is the stale
  live row in the next UTC period: when `upsertCandles` writes a Yahoo row keyed
  on the last UTC day of its period, it also deletes the series' rows in the
  following UTC period other than on that period's last day. Those rows are the
  same exchange period's leftovers; the last day holds the next exchange
  period's anchor and is kept, so a batch that stops at an older period cannot
  remove a newer one. The US-only stocks venue is excluded: it has no eastern
  anchors, and a thin symbol whose only Yahoo row is keyed at its last trade
  (AIIOW, 20:00 UTC) can land on a month's last day. The same "key plus one
  day" test, outside the stocks venue, marks an eastern anchor as forming for
  the forming merge below and for the data-quality auditor, so London,
  Frankfurt and Asian series get the per-field protection US ones have. It names
  the UTC period the exchange period overlaps, so a just-settled eastern period
  stays forming for the hours between its own rollover and the UTC one. Exchange
  grouping still ends in one row per UTC period, because the period index is
  UTC: a zone at UTC+0 in winter and UTC+1 in summer (London, Dublin, Lisbon)
  has two of its own periods in one UTC period at the spring switch — the last
  GMT week and the first BST week, and every year March (1st 00:00 UTC) and
  April (March 31st 23:00 UTC). Those fold as partitions into the earlier key,
  which is the row UTC grouping always stored, so March still absorbs April for
  those series. Because that key sits in the earlier UTC period, both the merge
  and the auditor treat the folded row as settled while it is forming: during
  UTC April on 1M and the first BST week on 1W it is replaced outright on every
  write, and a tail audit that sees its close move reports `repaired`. Keying
  them apart needs the index to bucket by the exchange's calendar.
  `getLakeCandles` re-applies the same collapse on read
  (over-reading first, since deduplicating after a `limit` slice cannot recover
  displaced history) because `POST /ingest` still accepts external candles at
  arbitrary timestamps. `upsertCandles` additionally drops stale in-period rows,
  so a period whose key legitimately moves — the first poll of a week may see
  only the forming row before the settled period-open bar arrives — restates
  instead of doubling. That delete and replacement share one checked-out
  PostgreSQL transaction and a per-series advisory lock; an insert failure rolls
  the deletion back, and concurrent key moves serialize before the period index
  is checked. While that lock is held and before any stale-key deletion, every
  incoming row is classified against every stored row in its calendar period.
  Lower-ranked providers cannot replace a higher-ranked row even through a key
  move. Within the current Yahoo week/month the stored key cannot move later,
  and that is the only reason a candle is refused. Field-level protection is a
  merge inside the upsert rather than a rejection: high and volume take the
  larger value, low the smaller, so a partition that has seen less of the period
  cannot narrow a richer stored bar. Open and close always take the provider's
  latest word. Refusing a candle because a field looked regressive latched the
  forming bar for the rest of the period — Yahoo restates a forming week's open
  (META, 2026-09-22: 680.380004882812 → 680.2999877929688), the old rule read
  that correction as a regression, and every later refresh was dropped, so the
  chart held a Monday-morning close of 724.33 against a 742.10 quote and a
  weekly high below its own daily highs. Gating close on volume instead is the
  same trap, because `canonicalizePeriodCandles` sums partitions across days and
  one double-counted response inflates the stored figure permanently. The
  data-quality auditor writes through this function too, so a rejected repair
  left its job on `unresolved` until the period rolled over. The merge applies
  only to an exact key: an earlier period-open key replaces a later-keyed stored
  row outright through the stale-key delete, which is how a settled anchor
  recovers a live-quote-keyed row. The upsert's change guard compares the stored
  row against the merged values rather than the raw candle, so a poorer snapshot
  that merges back to the stored bar is not a write — an identical UPDATE would
  still fire the revision, scanner-queue and series-revision triggers on every
  relay poll. The auditor's reread applies the same rule one-sided: a forming
  Yahoo bar whose stored high, low and volume already contain the provider's is
  verified, while a narrower one is still a defect. Exact equality there reported
  every landed repair as `unresolved` with `rejected = 0` whenever Yahoo's
  response had seen less of the period than the lake — the normal mid-week shape
  of its 1mo response, which omits the current week's earlier sessions until the
  weekend.
  Historical Yahoo corrections remain unrestricted. Rejected ordinals are
  removed from both the delete and insert arrays, so a mixed batch can still
  persist its safe rows. High, low and volume converge regardless of concurrent
  completion order; open and close belong to whichever accepted write the
  advisory lock serializes last (a refused later-keyed or lower-ranked candle
  changes nothing). Callers already inside a transaction (quarantine
  restoration) use the explicit
  in-transaction entry point so its audit update remains atomic too; both repair
  paths consume the detailed rejection count, which now reports only a later key
  move or a lower-ranked provider.
  Migration 023 removes rows written before this and records only the duplicate
  set found by that execution, so replaying the repository's ledgerless migration
  runner cannot delete a candle that repair later restored. Successful provider
  restatements mark their audit group complete; every outcome records its last
  attempt, so failed and empty groups stay pending without starving later work
  in bounded reruns. Migration 024 makes
  one-row-per-period a partial unique index.
- **App integration** is server-owned and fail-closed. New client
  `app/procharts/lib/market-data.ts` (`fetchLakeCandles` returns `null`
  on any error/timeout — default 14s via `MARKET_DATA_TIMEOUT_MS`;
  `fetchLakeCandlesResult` additionally exposes the lake refresh state and
  treats a missing header during a mixed-version rollout as degraded;
  `lakeVenueForSymbol`: the seed catalog (`lib/marketCatalog.ts`) first, then
  `^`-prefixed → `indices`, else `stocks`. It is seed-driven because the symbol
  shape cannot decide: `=F` is shared by `GC=F` (commodities) and `ZN=F` (bonds),
  and `DX-Y.NYB` carries no suffix. Deriving it from the symbol rather than
  passing a request parameter keeps the four independent callers — this route,
  the SSE stream, the MCP candle bridge and the Redis snapshot cache — from
  splitting one series across two storage partitions; enabled only
  when `MARKET_DATA_URL` is set). `app/api/stocks/route.ts` and
  `lib/mcp/candles.ts` use the returned persisted tuples; a missing URL, outage,
  or invalid lake response returns an application error and never serves an
  unpersisted direct provider row. Route-local provider helpers are not a candle
  serving fallback. The durable `/backtester` universe and run lifecycle also
  require the lake service.
- **Ten-second live relay** (`app/api/stocks/stream`): the browser subscribes by
  normalized `symbol+timeframe`, not symbol alone. Each poll reads 32 canonical
  rows for `1m` and ten for other timeframes through `refreshTail=true`, after
  the lake has upserted them. New clients also send the legacy `symbols`
  parameter; a new server emits the old one-minute `bar` shape only for a
  symbols-only request, so either deployment order remains compatible without
  duplicating events. A
  bounded in-process `Map` coalesces only the in-flight promise for simultaneous
  viewers without inheriting a subscriber abort signal, then deletes that entry
  when it settles. Canonical OHLCV arrays never enter Redis: a replica can retain
  an older snapshot and later overwrite a fresher same-timestamp client revision.
  Redis remains available to ordinary non-OHLCV caches elsewhere in the app.
  SSE revisions include time plus every OHLCV field, so same-timestamp
  high/low/close/volume changes emit in one batch per series and poll.
  A partial provider failure still serves the final persisted rows but emits a
  `degraded` status; only a proven fresh refresh emits `live`.
  `ChartWorkspace` exactly replaces a matching row, inserts a missing tail row
  without shifting the visible time window, appends a newer row, and never
  re-aggregates cumulative minute volume. Candle arrays remain solely in the
  existing pane state: the Zustand workspace store remains the low-frequency
  UI-control owner and does not duplicate a high-frequency market-data source
  of truth.
- **Live configuration**: `LIVE_TAIL_FETCH_TIMEOUT_MS` defaults to 8,000 and is
  clamped to at most 8,000; `TAIL_REFRESH_BUCKET_MS` defaults to 10,000 and is
  capped at 10,000;
  `TAIL_REFRESH_LEASE_MS` defaults to 20,000; and `TAIL_STALE_CAP_MS` retains its
  four-hour default for ordinary stale-tail planning. `ALPACA_API_KEY` /
  `ALPACA_API_KEY_ID` and `ALPACA_SECRET_KEY` /
  `ALPACA_API_SECRET_KEY` are the supported SIP credential aliases. The app uses
  `MARKET_DATA_URL` to enable the mandatory lake boundary and
  `MARKET_DATA_TIMEOUT_MS` for ordinary lake calls. `REDIS_URL` does not enable
  any candle cache.
- **DevOps**: `services/market-data/docker-compose.yml` joins the external
  `supabase_default` network, publishes `127.0.0.1:${MARKET_DATA_PORT:-8080}`,
  probes the database-aware `/health` endpoint, retains at most three 10 MB
  JSON log files, and builds `DATABASE_URL` from the Supabase runtime env (`postgres@
supabase-db:5432`). The root `docker-compose.yml` `include:`s it and sets
  `MARKET_DATA_URL=http://market-data:8080` on the app. Production deploys are
  automatic on merge to `main`: `deploy-vm.yml` → `scripts/deploy-vm.sh` runs
  the migrations, brings the lake container up next to the Supabase runtime
  (`--env-file <runtime>/.env`), and exports `MARKET_DATA_URL=http://market-data:8080`
  for the app container — the service name, because `127.0.0.1` inside a
  container is the container itself (appended to `/etc/procharts/app.env` only
  when writable; an admin-set host wins, though a loopback one is still
  rewritten). The deploy **pulls** both lake images, pinned to the release's
  `sha-` tag, in a separate bounded phase before Compose may touch the running
  services: three attempts by default (`PROCHARTS_MARKET_DATA_BUILD_ATTEMPTS`,
  delayed by `PROCHARTS_MARKET_DATA_BUILD_RETRY_DELAY_SECONDS`), then executes a
  networkless, read-only probe of the target lake image's Yahoo intraday
  canonicalizer before replacement, then
  `up -d --no-build --pull never --wait`, which blocks on the healthchecks the
  compose file declares. Exhausted registry or DNS failures therefore leave the
  prior healthy containers running while failing the release visibly; rollout
  never falls back to stale local images. Because the tags are immutable rather
  than the old mutable `:local`, the previous image survives and a service
  rollback has something to return to. When lake deployment is enabled, release
  readiness requires both its database-aware `/health` response and the exact
  repository `/backtests/universe` snapshot (declared total plus SHA-256-derived
  hash/version), then repeats the same validation through the deployed app proxy.
  Missing runtime/Docker prerequisites, a truncated or substituted catalog, and
  service failures all fail the release; only `PROCHARTS_MARKET_DATA_DEPLOY=off`
  explicitly bypasses both lake and proxy gates. Compose status and the last 120
  service log lines are emitted on service failure instead of publishing a false
  green result. Migration 024 is the one first-rollout exception to the generic
  migration-before-service order: its initial production release must stage the
  canonicalizing image, quiesce candle writers for 023, start and verify that
  image, quiesce again for the unique-index build, then apply 024. After that
  staged release, ordinary migration replays are safe and the standard deploy
  path resumes. **Release reuse.** Two costs used to be paid on every release
  regardless of what changed: the full migration set was replayed, and
  market-data/scanner were recreated even for an app-only commit. Both are now
  skipped when — and only when — the release target is provably what is already
  running. `infra/supabase/scripts/supabase.sh` keeps a per-phase fingerprint in
  `procharting_internal.migration_phase_fingerprints`, hashed over the SQL
  selected for that phase *plus the runner script itself*, so editing any
  historical migration or the runner replays the whole phase; the row is written
  only after every selected file **and** the PostgREST schema reload succeed, and
  each of those steps is checked explicitly rather than left to `set -e`, because
  under a skip-ledger a missed failure would change "replayed next deploy" into
  "never applied again". `scripts/deploy-vm.sh` reuses a running service only
  when its Compose config-hash still matches the rendered config *and* a content
  signature of its image (root-fs layers plus config, ignoring the revision
  label) equals the release target's, *and* the service still passes its real
  behavior probe — the ProScript compile through the python-runner for the lake,
  `/health` + `/coverage` for the engine. A failing probe on otherwise unchanged
  inputs recreates the service rather than reusing it. **Those probes are bounded
  by the app's own readiness budget** (`PROCHARTS_SHARED_HEALTH_TIMEOUT_SECONDS`,
  3s, matching `READINESS_TIMEOUT_MS` in `app/procharts/app/api/ready/route.ts`),
  because the two gates otherwise judge the same dependency on different terms:
  the lake's `/health` costs a Postgres round trip plus a python-runner call, and
  the deploy recreates the scanner — whose workers sweep that same Postgres on
  boot — immediately before starting the app slot. On 2026-09-15 an unbounded
  `curl` read a contended lake as healthy and reused it, and the new slot then
  reported `{"name":"market-data","status":"unreachable","detail":"timeout"}` and
  failed its gate; `2b60af5e` was rolled back for a contention it did not cause.
  A lake too slow for the slot now takes the recreate path above, which is both
  cheaper than a rollback and what the rollback ended up doing anyway. Reuse is refused outright
  when `PROCHARTS_IMAGE_TAG` does not match the checked-out `HEAD`, which is the
  rollback shape (`rollback-vm.sh` re-enters this script with an older tag), so a
  rollback always takes the full deploy path; because reuse reads the live
  container rather than stored state, there is no cached decision for a rollback
  to invalidate. `PROCHARTS_FORCE_DEPLOY=1` disables every fast path, and the
  existing `PROCHARTS_MARKET_DATA_DEPLOY` / `PROCHARTS_SCANNER_DEPLOY` controls
  are unchanged. Measured effect on an app-only release: **6m10s → ~3m35s**. The Docker build
  copies the repository `package.json` so NodeNext compiles shared ProScript as
  ESM, then imports the emitted module during the image build to verify its
  `compileProScript` export. CI has a dedicated Node 22 market-data job that runs
  its tests/build, the VM release-gate harness, and the production Docker build.
  For host-local dev,
  `scripts/local-env.sh` emits a `DATABASE_URL` through the Supabase pooler —
  note Supavisor publishes host port **54320** and requires the tenant in the
  username (`postgres.procharting-local`, tenant from `POOLER_TENANT_ID`).
  On the production VM, `/home/ooo/procharts-supabase/runtime` is a UUID-mounted
  dedicated 1,590 GiB ext4 filesystem (`noatime`), so the existing Postgres bind
  source and runner path stay unchanged while database growth is isolated from
  the 30 GiB root filesystem. The production Supavisor runtime publishes both
  pooler ports on localhost and rotates its JSON log at the same three-by-10 MB
  bound; this prevents an unused host-wide database listener and unbounded
  health-request logs. Docker's `unless-stopped` policies start against that
  mount after normal local-filesystem initialization.
- **Backfill CLI and US-universe runner** (`src/backfill.ts`,
  `scripts/fetch-us-symbols.mjs`, `scripts/backfill-us-market.sh`): accepts
  `--symbols` or a validated/deduplicated `--symbols-file`, walks five-calendar-
  year request windows backwards from `--to` toward `--from`, refreshes the
  mutable tail forward in provider-safe windows on reruns, and resumes older
  history via `market_ingestion_state`. Empty Yahoo suffixes cache only the
  provider-certified served range for 30 days and resume immediately behind it.
  A tail cursor marked non-contiguous is provenance only; the next run retries
  from `newest_time`, the newest candle in the certified anchor, rather than
  resuming past an unproven gap. A contiguous cursor is part of the certified
  frontier, allowing the next nonempty page to advance candle bounds through
  preceding provider-certified no-trade windows.
  `backfillSeries` reads the wall clock only through an injectable `now` in its
  dependency set, never `Date.now()` directly, because provider retention is
  measured **backwards from now** (`clampStockHistoryStart`). A test fixture
  built from fixed dates therefore changes meaning as real time passes and
  eventually stops exercising the case it was written for — the `max-windows=1`
  resume test silently expired at 2026-08-17T05:59Z, when the Yahoo 1m floor
  (`now - 30d + 6h`) overtook its start, and turned red on the next merge with
  no code change behind it. Any new backfill test must pin `now` to its own
  window; the suite is verified clock-independent from today to +10 years.
  Only a canonical default full-history probe may write the provider-tagged
  24-hour unsupported marker; explicit bounded probes cannot. Connectivity and
  schema checks happen before the symbol loop, and database failures during a
  series remain fatal. The NASDAQ Trader cross-exchange directory is normalized
  to Yahoo-safe syntax and atomically replaced; failed writes clean their temp
  file before the list is bind-mounted into one-off Compose jobs. The host
  runner requires `flock`, takes its exclusive lock in the selected Supabase
  runtime, accepts only `REFRESH=0|1`, and imports only Alpaca credentials from
  the optional app env. It builds the current image once, then processes all 11
  intervals sequentially. A fatal build status `10` is remapped to `2`; status
  `10` remains reserved for partial series failures and is aggregated across
  intervals, while every other nonzero status aborts immediately. Production
  deploys no longer publish to the mutable `procharting-market-data:local` tag
  at all — production pins `MARKET_DATA_IMAGE` to an immutable GHCR `sha-` tag,
  so a concurrent release cannot change the image a later one-off interval
  resolves. The `:local` default remains for local evaluation builds only.
  The 2026-08-07 snapshot has 12,690 symbols, or 139,590 logical series before
  multi-window work, so intraday requires `ALLOW_LARGE_BACKFILL=1` plus a
  provider-aware free-disk preflight. Yahoo is the bounded default; deeper
  Alpaca history requires explicit `USE_ALPACA=1` and credentials from
  `PROCHARTS_ENV_FILE`.
- **Quarantine repair CLI** (`src/repair-quarantined-candles.ts`): reads only
  unresolved migration-013 keys, asks the configured stock provider for the
  exact one-interval window, and restores only a valid bar whose timestamp
  exactly matches the quarantined key. Each attempt/provider/result is recorded
  on the preserved quarantine row. Missing or still-invalid provider values
  remain unresolved gaps and are never synthesized.
  Yahoo may send a null-OHLC row at the native weekly/monthly period start,
  followed by the current live snapshot at the quote timestamp. Preserve that
  raw provider timestamp as the period anchor even though the empty row cannot
  produce a candle. Otherwise each refresh moves the candle key forward and
  the database's existing period-regression guard rejects subsequent updates,
  leaving the weekly close stale. OHLCV still comes exclusively from valid
  provider rows; earlier canonical anchors recover existing moving-key rows
  without weakening the persistence guard.

## Scanner Engine (services/scanner)

A second Dockerized service on the same Supabase Postgres the lake writes to. It exists because the
scanner's stock universe used to come from two live `POST scanner.tradingview.com/america/scan`
calls on the user request path — one for the 82-column universe, one for the query's technical
columns — and the geometric conditions came from a direct Alpaca request per scan. All three are
gone. What remains of that dependency is a single background worker that refreshes fundamentals on a
fixed cadence; no user request waits on a third party.

- **Schema** (`019_scanner_metrics.sql`, `020_scanner_fundamentals.sql`,
  `021_scanner_refresh_queue.sql`): RLS on, `service_role` only, same access pattern as migration
  006. `scanner_metrics` is one row per venue/symbol/interval at the latest settled candle;
  `scanner_fundamentals` plus `scanner_fundamentals_runs` hold the fields OHLC cannot produce and a
  record of every refresh attempt; `scanner_refresh_queue` is driven by statement-level triggers on
  `market_candles`.
- **Service** (`services/scanner/`): Node 22 + TypeScript, `node:http` + `pg` as the only runtime
  dependencies, tsc build for Docker, `node --experimental-strip-types` for dev and tests.
  Endpoints: dependency-free `GET /live`, database/leadership-aware `GET /health`,
  `GET /coverage?venue=`, and `POST /scan`.

### The snapshot

Metrics live in a `values` jsonb keyed by the scanner's own canonical column names (`SMA50`, `RSI`,
`BB.upper`) with no timeframe suffix — the row's `interval` already carries that. Those keys are
generated through the shared `scannerIndicatorColumn()` rather than written as literals, so the
snapshot's key space cannot drift from the one the app's matchers read. `previous_values` carries the
same keys one bar back, which is all the `crosses up`/`crosses down` operators read.

Where an indicator is served at several parameter sets, one set owns the bare key and the rest carry
their parameters flattened into it: `BB.upper` and `BB.upper_50`, `Stoch.K` and `Stoch.K_5_3_3`.
These are TradingView's own column names, chosen deliberately so a stored value means what a reader
comparing it against a TradingView scan expects — including where the bare key is *not* the set the
filter defaults to (see the Stochastic note under the unified scanner).

Anchored VWAPs are the exception to "parameters flattened with `_`": the anchor rides after `@`
(`VWAP@Y`, `VWAP.sd@10Y`, `VWAP@E[1]|1W` in a query column), because `|` and `[` belong to the
column grammar and the bare `VWAP` already means the Session anchor. Their writer
(`scannerVwapSnapshotValues`) also stamps `VWAPOK` on every row, the readiness marker a scan reads
to tell a row the v12 rebuild has not reached from one whose history does not reach the anchor.

**Adding a metric key is additive, but it still needs a `SCANNER_ALGO_VERSION` bump — for a
different reason than a formula change does.** No existing value moves, so compatible older rows
stay readable throughout and there is no rebuild window. What the bump buys is the *rewrite*:
`enqueueStaleSeries` enqueues a series only when it has no row at the **exact** current writer
version, so a row already stamped with it is never reconsidered and never gains the new key. Left
unbumped, an added metric reaches a symbol only when that symbol's candles next change — which on
a closed market is no symbol at all, and the filter reading it ships valid, well-formed, and
silently matching nobody. Bump the version, list the previous one in
`scannerCompatibleAlgoVersions`, and the universe answers from the old rows while the worker
enriches them one by one. (This is how `scanner-v6` shipped the Commodity Channel and Directional
Movement keys; the claim that preceded it here, that no bump was needed, was wrong in exactly this
way.)

Suppressing a column while a row is older is a separate decision from compatibility.
`SCANNER_ACCURATE_EXTREME_VERSIONS` names the versions whose price extremes are the current
calendar-window definition, and `loadScannerBaseRows` withholds extremes on that basis rather than
on "not the newest" — otherwise every additive bump would take the New high / New low filters dark
for the whole of its rebuild. `SCANNER_ACCURATE_CANDLESTICK_VERSIONS` does the same for `Candle.*`.
A bump that does not change those families adds its version to both lists: `scanner-v12`
(anchored VWAP keys, v11 compatible) and the current `scanner-v13` (performance columns, v12
compatible) are in both, and leaving either out of the candlestick list would have stopped every
pattern filter matching on rebuilt rows.

Indicator settings are the chart's shipped defaults from `INDICATOR_DEFINITIONS`. That is the point
of `packages/scanner-core`: a scanner hit describes the same event the chart draws. Changing one is a
`SCANNER_ALGO_VERSION` bump. Reads accept only explicitly compatible versions through
`scannerCompatibleAlgoVersions`; unknown versions remain excluded.

**Snapshot upgrades retain compatible rows.** PR #347's v4 reader excluded v3 snapshots, and its
startup path attempted to purge them after enqueueing a rebuild. The live recovery sweep instead
failed on an unsupported forex venue: 12,569 v3 stock rows remained hidden while only 9 v4 rows
were available out of 12,578 daily snapshots. The repair writes v5 and accepts
v4/v3 baseline metrics, whose existing indicator formulas are unchanged. `enqueueStaleSeries`
queues stock/index series without an exact writer-version snapshot at startup, including quiet
markets. The worker replaces each row in place; startup never bulk-deletes previous versions.
`scanner_metrics` remains keyed `(venue, symbol, interval)`, and its candle revision watermark
still records the underlying history revision.

Old-version price extremes are excluded until each daily row has v5's corrected values. A scan
using those filters reports incomplete enrichment, while ordinary filters continue reading the
compatible universe. Queued daily series with no compatible snapshot produce a separate rebuild
warning with available/missing counts; strict export/MCP scans reject incomplete results. This
also exposes the partial state if an earlier deployment already deleted the snapshots. Recovery
then requires the refresh worker to finish; the code cannot reconstruct deleted snapshots instantly.
Completeness metadata is read in the same SQL snapshot as the base rows and cached with them;
daily queue count/latest enqueue time participate in cache identity. A finishing refresh cannot
mark an older cached result complete, and newly queued missing symbols invalidate that result.
Kubernetes applies the release without `scanner-worker`, waits for all scanner API readers to
finish rolling out, then applies the full release with the existing ApplySet pruning. This prevents
old API pods from losing rows as a newer worker starts stamping v5. VM mode changes the combined
reader/worker process together.

The price extremes are the one family with a key per *window* rather than per parameter:
`High.52W`, `High.1M`, `High.3M`, `High.6M`, `High.All` and their `Low.` twins. They carry no
timeframe suffix. Queries always read extremes from the daily base snapshot, independent of any
indicator timeframes. `52W` is 364 days; `1M`/`3M`/`6M` subtract calendar months with month-end
clamping. `computeSeriesMetrics` already holds their candle tail, so they cost no extra read. A series that does not
reach back through a window gets **no key** rather than a shorter window's answer, the same
distinction `performanceOver` draws: a listing eight months old has no 52-week high.

The performance columns (`Perf.W`, `Perf.1M`, `Perf.3M`, `Perf.6M`, `Perf.Y`) follow TradingView's
definition, verified against `america/scan` on 24 US stocks and ETFs (2026-09-25 close, all within
0.02 points): the last close against the **open** of the last bar dated on or before the last
bar's exchange-local date minus 7, 30, 90, 180 or 365 calendar days. A weekend target falls back
to the Friday before it. Dates come from `resolveExchangeDays` in the venue's zone
(`VENUE_TIME_ZONES`, New York), not from millisecond arithmetic, because a daily bar is stamped
13:30Z in summer and 14:30Z in winter and a same-date winter anchor would fall past a millisecond
cutoff. `Perf.YTD` is the last close against the open of the year's first bar. Before
`scanner-v13` the windows anchored on the close with 91 and 182 days for 3M and 6M (CRWV 3M
−9.31 against TradingView's −7.97). A young listing still gets no key where TradingView falls
back to since-inception, which the screener gap doc records. Older rows keep serving the previous
definition during the v13 rebuild; the family is not gated, because a value a few points off is
closer to right than a blank column on six filters.

`All` is the exception, and the reason is `snapshotBars`. The tail is bounded at 1,000 bars, so an
all-time high taken from it would silently be a four-year high. `selectCandleExtremes` aggregates
`max(high)/min(low)` over the whole stored series for the batch — one indexed range scan per symbol
under the `market_candles` primary key — only when refreshing daily snapshots. Other intervals
never perform this unused full-history read. A symbol the aggregate has no row for has no `All`
keys. The lake does not prove listing-inception coverage: the UI explicitly describes All Time
as the available stored daily history.

The catalog exposes only **New high** and **New low**. Their period presets stay `52W`,
`1M`, `3M`, `6M`, and `All`; Custom opens the feature-owned `scanner-extreme-editor.tsx`.
The local draft contains a calendar count/unit, direction, numeric comparison, and percentage
bounds. Changes to the draft do not render the result table. Chips keep the New high/New low
name and show period, comparator, percentage, and direction. Apply replaces an originating chip;
adding a separate custom period preserves the other conditions. Cancel leaves the submitted
filter untouched.

The shared contract additionally accepts positive integer `D`, `W`, `M`, and `Y` calendar counts,
bounded to 3,650 days, 520 weeks, 120 months, or 10 years. Days/weeks are elapsed days; calendar
months/years clamp month-end and leap-day boundaries. `All` still means available stored daily
history. `newHigh`/`newLow` compare the daily bar's high/low to the level. Custom percentages
compare the last price, so a bar touching a new high and closing below it is distinct from a
close exactly on the high.

Internal fields `percentOffHigh`, `percentAboveHigh`, `percentAboveLow`, and `percentBelowLow`
express percentage offsets; `percentOfHigh`/`percentOfLow` remain compatible with existing saved
queries. They are not separate catalog entries. `scanner-extreme-editor.ts` translates legacy
ratio comparisons into above/below controls without changing matching prices. Between can also
cross the reference (for example, 20% below through 30% above); that uses the existing ratio
contract internally as an 80–130% range. Input offsets are nonnegative; below offsets cannot
exceed 100%. Above offsets can exceed 100%. Comparisons retain signed calculated values: at
most 5% above a level includes prices below it. The UI states that the window includes the
current daily candle, so price cannot be above that high or below that low. The editor disables
Above high and Below low, keeps an existing saved selection visible with an immediate explanation,
and requires a supported direction before Apply. Saved zero-offset comparisons reopen on the
supported side with the comparator reversed. The shared API retains signed comparisons for
backward compatibility. Inclusive numeric boundaries use the existing 1e-9 tolerance.

Preset levels continue reading the v5 daily snapshots. Custom periods use
`services/scanner/src/price-extremes.ts`, before pagination and before the separate capped
technical-geometry pass. Eligible candidates are filtered by their ordinary conditions, then
`selectDailyExtremeWindows` aggregates indexed daily candle ranges for every candidate. It
binds each window to the daily snapshot's `ScannerRow.asOf`, excludes later candles, and
requires history reaching the period boundary plus a candle at the snapshot timestamp. The boundary
history check guards the range aggregate, so unavailable windows skip their candle-range scan. Coverage
also checks the requested side of every preset/All level already in the snapshot, without adding
SQL reads for those periods. Missing or invalid levels remain absent with an explicit incomplete-results
warning; strict scans/exports reject incomplete extreme coverage. Known preset nonmatches are
excluded before coverage accounting because missing values for another condition cannot change their
verdict. ScannerNotices reserves its most-traded/candidate-limit explanation for an actual truncation
warning; each service warning retains its own counts when venues are combined. Missing daily history
is reported once with its real cause. Refreshed custom windows replace their requested keys, so
unavailable history cannot reuse a stale level from an earlier enriched row. This path neither bumps the snapshot version nor deletes/rebuilds
the baseline universe. It bounds SQL batch size and shared query concurrency, not the symbol
count. A per-database four-query limiter leaves room in the default six-connection pool.
Identical in-flight selections coalesce; a 30-second cache retains at most eight selections or
100,000 symbol/window pairs. Keys include venue and sorted period/symbol/snapshot timestamps,
so paging and percentage changes reuse levels while new bars invalidate immediately. The TTL
bounds staleness for same-timestamp history repairs. Results copy technical values rather than
mutating cached baseline rows; operator row-cache resets clear custom levels too.

Percentage chip identities include period, operator and normalized bounds. Converting a saved
ratio to an offset therefore cannot silently remove a complementary condition with the same
period and field; exact equivalent duplicates remain deduplicated.

The scanner browser service checks successful response envelopes and propagates request
cancellation after JSON body reads. Cancelled or malformed responses cannot enter deferred
React row updates; malformed responses use the scanner's retryable error notice.

Two values deliberately have no stored key. `atrPercent` shares the `ATR` column upstream and is
derived as `ATR / price * 100` on both sides. Ichimoku's `spanA`/`spanB` run past the last candle
because they are displaced forward; they are trimmed so `Lead1`/`Lead2` report the cloud at the
current bar rather than the projected tip.

MACD stores three keys — `MACD.macd`, `MACD.signal`, `MACD.hist` — at the chart's shipped 12/26/9.
The filter's `line` picks between the first two (`level` and `signal`), which is why the MACD panel
states its periods in a read-only chip rather than offering them: there is exactly one
parameterization in the snapshot, and a chip that could be tuned would either cap non-default
periods at the refine candidate limit or demand a whole re-snapshot per grid point.

Indexed scalars (`quote_volume`, `change_percent`, `rsi`, `sma_50`, …) are GENERATED from `values`
rather than written beside it, so a hot column cannot drift from the metric it indexes.

The extremes ride `BASE_TECHNICAL_COLUMNS` rather than becoming named `ScannerRow` props. That is
deliberate: a named numeric prop is forced into `SCANNER_SORT_KEYS` by the exhaustiveness assertion
at `query.ts:96-106`, which would make these sortable table columns — a larger change than the
filters need, and one the results table has no column for yet.

### One filter evaluator, not two

Filtering, sorting and pagination are `applyScannerQuery` from `packages/scanner-core` — the exact
function the Next app has always used. The service supplies rows in the shape the app already
understands rather than re-expressing the filter semantics in SQL.

This is deliberate. A SQL filter compiler would be a second evaluator of the same conditions, and the
two would have to be held in agreement forever across ~96 fields, 16 operators, comparison targets,
cross conditions and percentage bands.

The condition vocabulary is per field rather than global, and both the panel and the validator read
it from the same two functions so a query can never express a condition the editor does not offer.
`scannerFilterOperatorsFor(field)` returns the field's condition list — the twelve moving-average
conditions for the comparable indicators, a five-condition list for `atrPercent`, the trend-line set,
or the plain numeric/text sets. `scannerFilterTargetsFor(field)` returns what it may be measured
against: the whole catalog for the averages and bands, and only `value` plus itself for the three
oscillators (`rsi`, `macd`, `atrPercent`), matching the reference screener. A target that names an
indicator carries its own `targetLength`, `targetLine` and `targetTimeframe`, so one chip can compare
a daily reading against the same symbol's weekly one. Oscillators may also cross a typed constant
(`isScannerConstantCrossField`) — "MACD level crosses up 0" — which reads the indicator's own
previous bar and needs no second series; an average crossing a fixed price stays refused, because it
is not a condition that means anything. The SQL layer instead does only what it cannot get wrong:
select the venue's rows, join the fundamentals, and project the named metric keys as bound
parameters — a query names at most sixteen of a row's hundred-plus metrics, so whole documents are
never moved.

The cost that design would have saved is paid by a cache. The base row set does not depend on the
query, so it is held whole and re-read only when its watermark moves; the watermark covers
`scanner_metrics`, `scanner_fundamentals` and `symbol_directory`, including their row counts,
because a fundamentals refresh changes what a scan should return even when no candle moved, the
directory supplies the market of every fund and receipt, and a delete moves a set without moving
its maximum timestamp. The queue contributes the missing-snapshot count (`MISSING_SNAPSHOTS_SQL` in
`rows.ts`, the same expression the base-row read reports) rather than `max(enqueued_at)`, which the
ingestion trigger moves on every candle write. This matters because the scanner UI pages a hundred
rows at a time and re-runs the entire query for every page.

That identity is deliberately split. *Membership* -- the metrics row count and the missing count --
decides which rows exist and whether the set is complete, and invalidates on the spot. Every other
part is a value: the metrics stamp, and the *joined* stamps of the left-joined fundamentals and
directory, which never add or remove a row. A moved value may be answered from rows read before it
moved, for up to `BASE_ROWS_MAX_STALE_MS` (60s), while one re-read runs behind them and every other
scan meanwhile rides that same in-flight read rather than opening its own (a scan whose client
leaves stops riding it without cancelling it; see "Admission and abandoned scans"). A `strict` scan
(an export, or a complete-series request) is never handed held rows at all: it refuses a set it
cannot certify, so it always re-reads. The 60s bound runs from the entry's `confirmedAt`, the last
watermark read that matched the held rows (its load, or any later scan's cache hit), so served rows
are never more than 60s behind and a scanner in use never waits on a refresh. The first scan after
an idle minute does wait: nothing has confirmed the rows recently. Until 2026-10-02 only the metrics
stamp was served stale, and the bound ran from the load; the change-only writes section records why
both changed.

The split exists because of the algo-version bump. A bump enqueues the whole universe, the snapshot
worker then rewrites `scanner_metrics` continuously, and the watermark therefore reported a new
identity on essentially every request -- so the cache hit rate fell to zero for the length of the
rebuild and every scan paid a full ~13k-row read. Measured in production on 2026-09-14 that read
cost ~4s idle and exceeded the app's 20s `SCANNER_TIMEOUT_MS`, which returned 502 from
`/api/scanner` for half an hour after a release whose contents were correct. Holding the previous
rows is the same trade `scannerCompatibleAlgoVersions` already makes: an older row still answers,
it simply lacks what the newest version had not computed yet.

The re-read behind that window is incremental. `patchBaseRows` reads only the rows stamped at or
after the held watermark and merges them into the set already in hand, riding
`scanner_metrics_watermark_idx (venue, interval, updated_at desc)`. Measured on a 13k-row table
shaped like production, one worker batch is an index scan of 60 rows touching 3 buffers (0.03 ms)
against a 13,000-row sequential scan touching 200 (2.2 ms) -- and the gap is wider in practice,
because the full read also transfers and parses ~13k `values` documents into Node, which is what
actually cost the seconds.

The bound is inclusive: `updated_at` has microsecond resolution and a worker batch shares one
transaction timestamp, so an exclusive bound would drop a row written in the same batch as the one
that set the stamp. The patch falls back to a full read whenever the merged set cannot be *proved*
equal to the snapshot -- when a joined stamp moved (fundamentals and directory rewrite what a joined
row says without touching `metrics.updated_at`), when the delta comes back empty, or when the row
count disagrees. A moved missing count does not stop a patch: the delta read computes it over the
whole queue, the same scalar a full read returns. The fundamentals stamp carries the fundamentals row count as well as `max(fetched_at)`:
the refresh's prune deletes rows without moving the timestamp. Without the count, a scan cached
between the upsert and the delete, followed by any metrics write, was patched instead of re-read,
and the deleted rows' fundamentals stayed attached to their symbols until the next refresh. A count smaller than the held set is a delete, which no `updated_at` read can ever
reveal; that case is caught before any query is issued, since a merge can only add or replace.
`upgrading` is carried as a set of symbols rather than a count, because a delta sees only part of
the universe and the figure has to describe all of it.

### The refresh worker

Triggers on `market_candles` enqueue the exact series a candle write touched; the worker drains that
queue with `FOR UPDATE SKIP LOCKED`, so more than one worker or replica can run without
coordinating. The data-quality service also audits readiness periodically and requeues missing work. The queue coalesces on the series
primary key and inherits a useful property of `upsertCandles`' `is distinct from` guard: a
byte-identical rewrite of the forming candle appears in no transition table and enqueues nothing, so
the ten-second live-tail poll cannot spin the worker.

A dirty series is recomputed from its stored tail rather than advanced from persisted recursive
state, which removes the possibility of a persisted EMA drifting from the candles behind it. Migration
021 records the reasoning and the condition — 1m/5m ingestion — that would make an incremental path
worth its complexity. The recomputation is not a few milliseconds any more: a daily row reads the
whole history for VWAP, levels and zones, and a registered 15,000-bar trend line takes about a second.
It runs on a worker-thread pool, not on the event loop that serves scans and the leadership
heartbeat; see _Snapshot calculation pool (2026-09-28)_ under _Stock price and support scanner
recovery_. A series with too little history has its snapshot row deleted rather than left stale: a
delisted symbol must stop answering scans, not keep answering with numbers nothing backs.

### Conditions rebuilt per scan

Slopes and pivot S/R are parameterized by the filter itself — a lookback, a pivot width — so there
is no finite set of values to precompute. Automatic trend lines are here only when their lookback is
above the snapshot's cap, for the reason below. `src/refine.ts` rebuilds them from lake candles,
after narrowing by every other condition first so the history read is proportional to the answer
rather than to the universe. Computed values are cached against the exact series they came from —
symbol, timeframe, bar count and last bar time — so a repeated scan or the next page recomputes
nothing.

Supertrend (`STD`/`STA`), the MACD pivot divergence (`MPD`) and the volume-scored S/R zones
(`SRVZS`/`SRVZR`, plus the legacy per-tier `SRVS`/`SRVR` keys) deliberately do **not** live here.
Supertrend and the divergence have fixed periods with no filter-facing parameter, so they are
precomputed into the snapshot under the exact keys the matchers read and reach the whole universe,
computed in `computeSeriesMetrics` from the row's own interval. The S/R Vol zones sit beside the
default SNR levels in the snapshot worker because all three are derived from the complete daily
history, and they stay there now that they expose six settings of their own, for the reason below.
This was not a performance tidy-up. Evaluated per scan they were subject to the candidate cap, which
is ordered by traded value — and that cap does not sample the market, it biases it. A bullish
divergence lives in beaten-down, thinly traded names, so "MACD Divergence buy" returned nothing
across the whole market while "sell" returned matches. Volume-scored S/R had the identical defect
for the identical reason: distance to a support level is uncorrelated with turnover, so a "within 1%
of S/R Vol support" screen returned a handful of mega-caps and hid every mid- and small-cap it
existed to find. The rule: if the filter exposes a parameter, it belongs in `refine.ts`; if it does
not, it belongs in the snapshot — unless `refine.ts` cannot answer it, which is the exception. It
now has two members, and they are exceptions for different reasons.

**Automatic trend lines: coverage.** They expose settings, and measured against
`computeSeriesMetrics` on 1,000 daily bars they cost ~3.9 ms per symbol against ~2.6 ms for
everything else combined, so `refine.ts` is where that cost was paid by the scans that want it
rather than by every refresh. It is also where the traded-value candidate cap lives, and a full pass
is 61 seconds of single-threaded work at the shipped 750-bar lookback and 135 at 1,500, so no
request-path budget ever reached the universe: a trend-line scan got a biased sample of the market
rather than the market. They moved into the snapshot per registered settings set — _Auto trend lines
reach every stock_ — and only a lookback above `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS` is still
answered per scan, capped and saying so.

**S/R Vol zones: correctness.** The zones expose six settings too (_S/R Vol zones_, below), and
could not be answered from `refine.ts` even if the cost were nothing. A zone's weekly and monthly
tiers read `lookbackBars` of their *own* bars off one daily history, so the shipped 300 monthly bars
is roughly 6,500 business days and a dialled geometry is deeper still. Nothing on the request path
can read that: every sizing helper there clamps to `SCANNER_MAX_DAILY_BARS` (1,300), and the only
unbounded daily read on the scanner's side is the snapshot worker's own — `selectCandleTails` with a
null tail on the `1d` interval. A truncated history does not return a rougher zone, it returns a
different level set. Measured over ten seeded series at 1,300 bars, the strongest zone matched a
full-history run on both sides in 3 of 10 cases at the shipped geometry and 5 of 10 at the owner's,
with prices up to 21% away — and convergence is not monotone (0.48% drift at 2,000 bars, 21.21% at
3,000, 27.99% at 6,000), so there is no "close enough" depth to settle on either. The volume-scored
levels had already moved for the sampling reason above, at ~0.18 ms per symbol for the shipped
geometry; one further geometry costs ~1.0 ms on a 1,425-bar fixture, and that is the price of
answering with the numbers the chart draws.

#### The candidate budget

Because those per-symbol costs differ by ~70×, the budget is a **latency budget, not a symbol
count**. `refine.ts` sums the measured cost of the conditions a query actually names and divides a
1.5 s interactive budget by it, clamped between a 200-symbol floor and the
`SCANNER_REFINE_MAX_CANDIDATES` ceiling (2,000) that bounds the candle read itself. A slope or pivot
scan is therefore still limited by the candidate ceiling; a trend-line scan resolves a few hundred.

The trend-line term is charged per requested bar, not per condition: past the 1,000-bar window it
was measured on, the geometry is linear in bars, so `refine.ts` scales `COST_PER_SYMBOL_MS.trendline`
by `requiredTrendlineBars(request) / TRENDLINE_COST_REFERENCE_BARS`, never below 1. A request at or
under that window costs exactly what it did; the 50 000-bar maximum costs ~50× and resolves down to
the 200-symbol floor. Charging it flat would have let one such condition hold the request path for
close to a minute. The floor is still a floor: 200 symbols of very deep history is the one case the
latency budget cannot shrink further.

History is read in batches sized by the same request. One batch holds `symbols × bars` candles per
concurrency slot, so `historyBatchSize` is `BATCH_CANDLE_BUDGET` (85,000 candles — the 100 symbols
it used to batch unconditionally, times the 850-bar default window) divided by the widest requested
bar count, clamped to 1–100. The default window still batches 100 symbols per read; a 50 000-bar
lookback batches one. Without that, a deep lookback on a minute timeframe would hold millions of
candles at once.

The previous design was a single flat 600 for all of them, inherited from `SCANNER_MAX_SLOPE_SYMBOLS`
— a budget for *per-symbol Alpaca HTTP requests*, from before the path read local Postgres in batched
lateral joins. It was wrong in both directions at once: it hid ~85% of the market from a slope scan
to save three hundredths of a second, while still letting a trend-line scan block the event loop for
two. `SCANNER_REFINE_MAX_CANDIDATES` was also dead config — defined, threaded through four files, and
never read — so the documented knob did nothing.

Truncation is reported as typed coverage (`coverage.localSeries`: `candidates`, `evaluated`,
`complete`), not only as a prose warning, and it is logged. The UI renders the shortfall with both
numbers and the results footer stops claiming "All results loaded" — it previously said exactly that
underneath a banner saying the opposite, and the footer is the line users read. A `strict` scan
(export, MCP) still refuses above the ceiling rather than under-report.

**A symbol with no series at the requested interval is excluded, not counted as pending.** The same
distinction the snapshot path draws with `symbolsByInterval`, drawn here against the lake instead:
with 51 daily series the lake held 6 native weekly ones, so a 1W scan dropped the other 45 for want
of candles and reported "Candle history is unavailable for 45 of 51 candidates. Results are
incomplete until their history is available" — a wait that never ends, and a `strict` weekly export
refused with 413 for good. `selectCandleTails` already answers presence, returning no candles for a
symbol that has no series at that interval, so `refine.ts` classifies each dropped row by interval
from the read it was going to issue anyway; no extra query. Those rows leave `coverage.candidates`
rather than counting against `evaluated`, so the scan is complete without them, and they are
disclosed instead — "The candle lake holds no 1w series for 45 of 51 candidates" — as a notice
rather than the incomplete-results banner. A row counts once however many intervals it is missing.
What remains after that subtraction keeps the old message and the old refusal: a candidate that
holds every series it was asked for and still resolved nothing is an anomaly that can clear, not
sparsity. On 1D the block is a no-op by construction — a base row exists because the snapshot worker
derived it from daily candles, so every candidate has a daily series.

### Intervals and failure behaviour

`SCANNER_SNAPSHOT_INTERVALS` defaults to all eleven canonical lake intervals. The data-quality service maintains their source coverage through bounded audits; initial ingestion and provider rate limits determine when each becomes ready. `120` (two-hour)
has no stored interval and must be derived from `1h` sources. A filter on an unmaintained timeframe
is reported as unavailable — a warning to an interactive scan, a refusal to a `strict` one — rather
than quietly matching nothing.

A failed fundamentals refresh is recorded and swallowed: the previous rows keep serving and the scan
discloses their age in `coverage.fundamentals.ageMs`. Clearing the table or letting the error reach
the scan would turn a provider blip into an empty scanner. Strict mode exists to stop a scan
answering a condition it could not evaluate, so it refuses never-loaded fundamentals but only
discloses old ones — failing a purely technical export because market caps are a quarter of an hour
behind would be a refusal with nothing wrong behind it.

### Admission and abandoned scans (2026-10-02)

`POST /scan` admits at most `SCANNER_SCAN_MAX_IN_FLIGHT` (16) scans at once and answers the rest
429 `The scanner is busy. Try again shortly.` with `retry-after: 2`. The app reports that refusal as
a 502 carrying the engine's message, because `executeScannerQuery` gives a scan whose every venue
failed the default 502 status.

A slot belongs to a scan whose client is still connected:

- The app route passes `request.signal` to `executeScannerQuery`. `lib/scanner-service.ts` already
  closed the engine request at its own 20 s `SCANNER_TIMEOUT_MS` abort.
- `server.ts` aborts the scan's `ScanOptions.signal` when the response closes before it finished.
  It listens on `res`, not `request`, because a request's `'close'` fires once its body is read.
- A scan waiting on a shared read stops waiting through `waitUnlessAborted`
  (`wait-unless-aborted.ts`). This applies to the base-row reload (`refreshBaseRows`) and the
  custom-extremes read (`cachedCustomExtremeValues`). The read itself keeps running for the other
  waiters and fills the cache.
- A scan inside its own query cannot withdraw it. It keeps the slot until that query returns, then
  stops at the next `signal.throwIfAborted()` stage boundary in `runScan`.
- The slot is released only in `handleScan`'s `finally`, never twice. The engine logs
  `scan abandoned by its client after <n>ms; slot released`.
- The custom-SNR shared calculation is not detached, because `pendingAfterMs` already answers 202
  after 8 s.

Before this, nothing listened for the disconnect. On 2026-10-02, after a VM reset, the first full
base-row read took 254 s cold. Each deploy-gate scan the app abandoned at 20 s kept its slot until
that read finished. After sixteen such scans the engine refused every remaining scan, which failed
runs 36985853665 and 36988064919. `services/scanner/tests/server.test.mts` reproduces this with real
`fetch` aborts.

The request path has no `statement_timeout`:

- The API pool runs the shared base-row read, which took 254 s cold on 2026-10-02. A pool-level
  timeout short enough to bound a slot would kill that read on every attempt, so a cold engine
  would never warm.
- With the workers off, `background === api` (`database-pools.ts`), so the timeout would also
  reach the snapshot worker.
- Refine's shared candle reads would be killed the same way.

A timeout scoped to a scan's own queries needs a dedicated client with `set local
statement_timeout`, as the lake's breadth kernel does. That is an open item in `todo.md`. The wait
for a pool connection is already bounded by `connectionTimeoutMillis` (10 s), which surfaces as a
500 that the app reports as a 502.

### Shared core

`packages/scanner-core` holds the pure indicator maths, the filter catalog, and the five geometry
modules, imported by relative path from both sides exactly as `packages/proscript` is. The app's
`lib/indicators.ts` and `lib/scanner*.ts` are explicit re-export shims, so no call site changed. The
re-exports are named rather than `export *` because a `.mts` test importing by static ESM syntax
needs the re-export to be statically enumerable.

## MCP Server (LLM Scan/Backtest Boundary)

The MCP server defines twelve tools for LLM clients. Four are self-contained — `get_scanner_capabilities` (scanner field and query metadata), `scan_market` (the scanner engine over stocks, indices, crypto spot, and crypto futures), `backtest_proscript` (candle fetch plus `runProScript`), and `validate_proscript` (compile-only checks); `scan_us_stocks_proscript` is a stateless read against the private market-data lake; and seven front the durable `/backtester` family (see "Durable multi-symbol runs over MCP" below). All tool logic lives once in `app/procharts/lib/mcp/`: `candles.ts` normalizes Binance, Bybit, and persisted stock-lake candles to epoch-millisecond `StrategyCandle[]`, `tools.ts` holds the JSON Schema definitions and handlers (including scanner-row trimming and equity/trade capping for LLM-sized responses), and `server.ts` builds a fresh low-level SDK `Server` per consumer with plain JSON Schema (no zod dependency).

### Scanner capability discovery and query parity (2026-09-29)

`get_scanner_capabilities` exposes the scanner's field catalog and query metadata without fetching
market data. Its optional `fields` array narrows field metadata; this describes supported query
syntax, not provider availability. The same tool is registered by hosted HTTP and local stdio.
`scanner-capabilities.ts` builds metadata from the scanner's shared constants and helpers;
`scanner-schema.ts` describes filter settings and `scanner-input.ts` validates MCP arguments.

`scan_market` preserves scanner filter settings through the MCP boundary, including level
strength, custom trend lines, volume zones, VWAP options, comparison target timeframes, and
published indicator identity and signal windows. It also accepts index membership restrictions.
Selected index memberships combine as a union and narrow the effective asset group to stocks.
The shared scanner validation rejects invalid or inactive filters rather than silently dropping
them and broadening the requested screen. Dynamic filter sorts use the scanner's validated sort
contract. Requests are bounded to 20 filters and 100 result rows.

Responses retain compact rows and add the normalized `appliedQuery`, `nextOffset`, and available
`localSeries` coverage. Pagination repeats a live query rather than holding a frozen result set.
The existing strict scan executor still rejects incomplete required calculations; catalog
availability does not establish historical coverage, completed custom snapshots, or provider
parity. The public endpoint remains read-only.

### Candle windowing

`backtest_proscript` resolves a candle window from `bars` plus optional
`startDate`/`endDate` (`YYYY-MM-DD` or ISO; a bare end date covers that whole
day, future end dates clamp to now, and `startDate >= endDate` is rejected).
`bars` is a maximum and always takes the most recent candles inside the window,
so the parameter means the same thing on every market.

For the MCP's `yahoo` market label, `candles.ts` reads only the private,
persisted market-data lake; it never calls Yahoo directly. An unpinned request
omits `startTime`, which keeps the service on its indexed latest-N database path
and makes all stored tail rows eligible. A caller-pinned start is preserved
unless it exceeds the window needed for the requested bar cap; in that case
`CALENDAR_MS_PER_BAR` bounds the transfer while padding for equity sessions
(intraday 6x, daily 1.6x, weekly 1.1x). Provider retention, historical gap-fill,
and tail refresh belong to the lake, so the MCP does not reapply Yahoo's 60-day
or 730-day live-fetch limits to data already persisted there. Stock/index
requests are capped at the lake endpoint's 5,000 rows. Binance futures remains
capped at 1,500 rows; Binance spot and Bybit use their actual 1,000-row upstream
ceilings. The response's actual `range` and `testedBars` continue to expose short
or symbol-specific stored coverage, and `requestedRange` is echoed when the
caller pins either date.

Binance and Bybit take the same window as `startTime`/`endTime` and
`start`/`end`. Both return the _oldest_ `limit` candles once a start bound is
set, unlike the lake's latest-N stock path, so `resolveCryptoRange` narrows the
window from the left to hold at most `bars` candles first; crypto trades 24/7, so that
conversion is exact and needs no session padding.

Two thin transports share that core. `packages/mcp` is the standalone stdio package: its esbuild `build.mjs` bundles `lib/mcp` and the scanner/strategy providers out of the Next app, resolving the app's `@/` alias into `app/procharts` and shimming `server-only` (empty) and `@/lib/redis-cache` (in-memory TTL map), so the bundle runs as plain `node packages/mcp/dist/index.js` with no app runtime. `app/procharts/app/api/mcp/route.ts` is the hosted form: a stateless streamable-HTTP endpoint (`WebStandardStreamableHTTPServerTransport`, `sessionIdGenerator: undefined`, fresh server per request) that deploys with the app and is public, matching the `/api/scanner` data posture. Public here means directly reachable by native and server-side MCP clients without authentication; the production route does not emit cross-origin browser headers, so browser JavaScript needs a server-side connector rather than calling it directly. The ProScript sandbox boundary is unchanged — source is parsed into the closed ProScript grammar and can neither execute arbitrary code nor access the filesystem, network, environment, or database API.

### Batch sweeps over the stdio transport

`scripts/mcp-backtest-sweep.mjs` is a dependency-free JSON-RPC client that
spawns `packages/mcp/dist/index.js`, pages `scan_market` for a universe, and
runs `backtest_proscript` per symbol per strategy with a bounded worker pool and
exponential-backoff retries, writing CSV plus a summary. It exists because a
universe-wide sweep is impractical through a chat transcript: every backtest
response embeds an equity curve, so hundreds of calls would exhaust an LLM
context long before the data was assembled. `scripts/verify-backtest-sweep.mjs`
re-runs a sample and recomputes the figures with independent arithmetic to
check the emitted CSVs.

For US stocks the durable tools below supersede this: the sweep happens inside
the market-data service, and the transcript sees only paged, trimmed rows. The
scripts stay useful for crypto and Yahoo symbols, which the durable service does
not cover, and for producing CSVs offline.

Two properties of the engine shape any such sweep. Indicator warm-up is
consumed _inside_ the tested window (`ema(n)` first resolves at bar `n-1`,
`rsi(n)` at bar `n`), so a short window must load extra leading history or the
strategy stays blind through the opening bars. To then report only the window
of interest, scope the run with the returned per-bar `equityCurve` rather than
the top-level metrics — `downsampleEquity` only thins above
`MAX_EQUITY_POINTS` (500), so shorter runs return one exact point per bar, and
baselining on the close _before_ the window attributes a position carried in
from warm-up to the correct period.

### Stateless arbitrary-condition US-stock scans

`scan_us_stocks_proscript` is the public, synchronous answer when the question is
“which stocks satisfy this condition now?” rather than “how did this strategy
perform?” The caller expresses any supported condition as a normal ProScript
entry/exit rule and selects `enterLong`, `exitLong`, `enterShort`, or `exitShort`.
The handler accepts an explicit symbol list or resolves an index plus optional
market-cap condition through the existing cached `screenUniverse`; Russell 3000
is the bounded default. It then sends only normalized symbols and the scan
definition through `app/procharts/lib/mcp/backtester.ts` to the private service's
`POST /screens/proscript` route (or the public app's read-only
`/api/backtester/proscript-screen` proxy). MCP users never receive the upstream
origin, SSH details, environment variables, database URL, query text, or direct
service access.

`services/market-data/src/proscript-screen.ts` compiles once and rejects missing
signals or unknown sort series before database work. Broad scans are restricted
to `1d`/`1w`/`1M`, 3,000 unique tickers, 1,500 bars per ticker, 32 KiB of source,
100 response rows, a 256 KiB request body, at most two in-flight scans per service
process, and four concurrent 100-symbol database batches per accepted scan.
`selectBestCoveredCandleTime` performs one indexed latest-row lookup per symbol
and chooses the newest timestamp having the greatest coverage. Every subsequent
tail read ends at that timestamp; a symbol is evaluated only if its last cached
bar equals it. The response therefore has one real `asOf` for every match and
reports `withHistory`, `atAsOf`, `evaluated`, `insufficientBars`, and `failed`
counts instead of silently mixing fresh and stale observations.

`evaluateCompiledProScriptSignal` in `packages/proscript` materializes OHLCV and
declared series once, reads the selected rules on the final supplied bar, and
returns matching source lines plus the last finite value of every evidence
series. It deliberately does not infer a signal from simulated trades: an entry
condition can be true while a backtest is already in a position, and position
state must not hide a current scanner match. The endpoint creates no durable run
id, writes no user input/results, and performs no provider fetch during the
request; the only database operations are parameterized reads over cached
`market_candles`.

### Durable multi-symbol runs over MCP

Seven tools front the `/backtester` service: `screen_us_stocks`,
`start_us_backtest`, `get_us_backtest`, `list_us_backtest_results`,
`list_us_backtest_trades`, `cancel_us_backtest`, and `get_us_backtest_guide`.
They are the answer to the paragraph above — the sweep runs and is stored
server-side, so a transcript reads a summary and a ranked page instead of
hundreds of equity curves.

`app/procharts/lib/mcp/backtester.ts` is the client. It is deliberately not
`lib/backtester-service.ts` (a `Response`-in/`Response`-out Next proxy that
reads its environment at module load): plain `fetch`, no `server-only`, no
`next/*`, so `build.mjs` bundles it unchanged, and the environment is read per
call because a stdio process outlives any one configuration. It resolves
`MARKET_DATA_URL` first, then `PROCHARTING_API_URL`, and **defaults to
neither** — a durable run necessarily ships `strategySource` to whichever host
answers, so the stdio transport's "code stays on your machine" promise is opted
out of explicitly rather than silently. The two bases need a path _map_, not a
prefix: the service serves `/backtests/:id/results` while the app proxies it at
`/api/backtester/runs/:id/results`.

The five ID-bearing Next proxy routes share the strict `isBacktesterRunId`
predicate exported by `app/procharts/lib/backtester-service.ts`; route modules
own only their method, suffix, and format-specific behavior. This keeps the
HTTP 400 boundary identical for the detail, results, trades, cancellation, and
export endpoints instead of allowing five copied UUID expressions to drift.
The MCP client and independently deployable market-data service retain their
own input validation at their respective transport boundaries. The path map also
covers the stateless screen (`/screens/proscript` at the service and
`/api/backtester/proscript-screen` at the app) without disclosing which private
origin the hosted MCP selected.

They also share one auth boundary. `lib/backtester-auth.ts` verifies a Supabase
bearer token; `authenticateBacktesterRequest` is the whole check for the
run-scoped routes, while `app/api/backtester/runs/route.ts` calls the two halves
separately because it interleaves its own concurrency reservations between them.
A run id used to be the entire credential — `cancel` was state-changing with no
check at all. It is worth being precise about what this does and does not buy:
it is **authentication, not authorization**. `proxyBacktesterService` never
forwards the caller's identity and `CreateBacktesterRunBody` has no user field,
so nothing anywhere records who owns a run, and an id remains a capability among
account holders. The export download is the one gap the header cannot close:
`?preflight=1` is a `fetch` and carries the token, but the download that follows
is a browser navigation from an anchor. Both want the same fix — a run → user
record plus a short-lived signed export URL.

Four details carry the design:

- **Nothing the model cannot know is a parameter.** `start_us_backtest` fetches
  `universeVersion` itself before a `scope: "full"` create (a stale one is a
  409), and generates the `requestId`. The service uses `requestId` as the run's
  primary key, so the returned `runId` _is_ the idempotency key — which is why
  it is also an optional input, making `resolveExistingBacktestRetry` reachable
  after a timeout instead of starting a duplicate.
- **Dates.** The service demands exact UTC-midnight epoch milliseconds, so
  `parseUtcMidnight` calls the existing `parseDateInput` with the `start` edge
  for _both_ bounds — the `end` edge returns midnight + a day − 1 ms and fails
  the modulo check — then adds one day to turn the inclusive Through date into
  the exclusive bound, exactly as `BacktesterClient` does.
- **Trimming.** A 500-symbol run cannot return `PublicSerializableStrategyMetrics`
  per symbol. `trimBacktestResultRow` projects eleven scalars in the same spirit
  as `trimScannerRow`, deriving `excessReturnPercent` and emitting
  `profitFactorState` in place of a `profitFactor` that would otherwise read as
  zero when it is really infinite. `verbose` returns the full objects and clamps
  the page to ten rows, since `server.ts` pretty-prints every response.
- **Gating.** `listMcpTools()` advertises the service-backed read tools only when a host is
  configured and the durable write tools only under `PROCHARTING_MCP_ENABLE_RUNS=1`
  (`scope: "full"` additionally under `PROCHARTING_MCP_ENABLE_FULL_SCOPE=1`, and
  never below a `1d` bar). A tool that is guaranteed to error is worse than an
  absent one.
- **Transport scope.** Environment gating is not enough on its own, because the
  two transports do not have the same trust. `createProChartingMcpServer` takes
  an `McpToolScope`; `app/api/mcp/route.ts` passes `{ durableBacktester: false }`
  and the stdio binary (`packages/mcp/src/index.ts`) takes the default. The
  hosted endpoint is public and unauthenticated like `/api/scanner`, while a
  durable run is addressed by a bare UUID that records no owner — so serving
  `start/cancel/get_us_backtest` and the two list tools there would hand an
  anonymous caller a path around the bearer check and the per-user/per-IP rate
  limits on `/api/backtester/runs`. Both `listMcpTools` and `callMcpTool` honour
  the scope, so an unadvertised tool is also an unreachable one.

Ranking the per-symbol results needed a service change.
`getBacktestResults` ordered by `target.ordinal` alone, so "which symbols did
this work on" meant paging the whole run. `BACKTEST_RESULT_SORTS` mirrors
`BACKTEST_TRADE_SORTS` — a fixed map from column name to SQL expression, so no
caller text is interpolated — casting the metrics out of jsonb. Two rules are
load-bearing. `profitFactor` is a `case` on `profitFactorState`, because
`normalizeStrategyMetrics` stores `null` for an infinite factor and a plain cast
would bury the best symbols; `'Infinity'::double precision` sorts them where
they belong and `'undefined'` (no trades) stays null. And `nulls last` applies
in _both_ directions, because queued targets have no result row and error rows
are constrained to `metrics is null` — without it, `maxDrawdownPercent asc`
returns a page of unfinished symbols instead of the safest ones. The sort is a
full sort of the run's target set with no usable index; that is fine at 500 to
13 000 rows, and the fix if it ever gets hot is a materialized numeric column.
Because an older deployment ignores the parameter and silently answers in target
order, the tool echoes the _service's_ `sort`/`direction` and attaches a warning
when they do not match what was asked — claiming an order that was never applied
would have a model read the first row as the best symbol.

The CSV and PDF export endpoints are deliberately not exposed: streamed binary
does not fit a JSON tool result, and the paged tools cover the analytical need.

## MACD Divergence

The `macd-divergence` built-in in `app/procharts/lib/indicators.ts` is the app's only MACD
divergence indicator: it stacks under the chart like RSI or the regular MACD, plots the same
MACD/signal/histogram triple, and prints its BUY/SELL signals inside its own pane. One
indicator belongs to exactly one pane, so the signals live where the indicator lives.

Divergence is measured on the **MACD line**, not the histogram, so the connector lands on
the plotted blue line. `calculateMacdDivergenceSignals` follows TradingView's Divergence
Indicator: `findOscillatorPivots` applies Pine's `pivothigh`/`pivotlow` (left ties
disqualify, right ties do not — the same asymmetry `calculatePivotPointsFromSeries` uses on
price) over the nullable MACD series, each pivot is compared with the immediately preceding
pivot of the same kind, and the pair must sit `period3`..`period4` bars apart. Regular
bullish is a lower price low against a higher MACD low; regular bearish is a higher price
high against a lower MACD high. Hidden divergence is deliberately not detected.

Each signal produces one `IndicatorSegment` joining the two pivots and one badge
`IndicatorMarker` on the confirming pivot — BUY below a pivot low, SELL above a pivot high.
`confirmedIndex` records the bar where the right-hand pivot window closed, so a consumer
that must not act on a forming pivot has the non-repainting bar without the chart having to
delay the drawing. Inputs reuse the shared settings vocabulary: `fastPeriod`/`slowPeriod`/
`signalPeriod` for the MACD, `period`/`period2` for the pivot lookback and
`period3`/`period4` for the lookback range, with `tertiaryColor`/`quaternaryColor` as the
BUY/SELL colors. Coverage in `tests/indicators.test.mts` compares the detector against an
independent Pine-derived reference over three parameter sets plus hand-built bullish and
bearish fixtures, and `tests/e2e/macd-divergence.spec.ts` proves the pane, the legend, the
settings dialog and the painted badge/connector pixels.

### Scanner field

The stock scanner exposes the same event as the `macdDivergence` field — the scanner's only
MACD divergence filter. Its normal serialized filter shape is `operator: "is"`,
`value: "buy" | "sell"`, plus any canonical scanner timeframe (`1`, `5`, `15`, `30`, `60`,
`120`, `240`, `1D`, `1W`, or `1M`). Identity is field plus timeframe, so changing direction
edits the same chip while another timeframe stays independent. `scannerMacdDivergenceColumn`
and `ScannerMacdDivergenceRequest` are keyed by field as well as timeframe, under the
synthetic `MPD[|timeframe]` key.

The signal is rebuilt locally in `lib/scannerMacdPivotDivergence.ts` from the scanner's own
cached Alpaca bars, on the same local-series path as Supertrend and the level filters — it
needs no external service, and it inherits that path's warm-up and candidate-limit behavior.
`requiredMacdPivotDivergenceBars` asks for the MACD warm-up plus a full `maxLookback` pivot
pair with windows on either side.

Settings track the chart indicator's shipped defaults (close, 12/26/9, EMA/EMA, pivots
5/5, 5-60 bars apart), so a scanner hit is exactly the badge the chart paints; a unit test
asserts that against `INDICATOR_DEFINITIONS` so the two cannot drift. Only the bar where
`confirmedIndex` lands reports a signal — `1` for buy, `-1` for sell, `0` for an evaluated
bar with no event — so "Buy signal now" is literal and a confirmed signal goes quiet once
newer bars arrive. `tests/scanner-macd-pivot-divergence.test.mts` walks synthetic bullish and
bearish series bar by bar against the indicator's own signal list, gated on those series
actually producing divergences, and `tests/e2e/scanner.spec.ts` proves the chip applying,
editing, and removing across timeframes.

Candidate selection strips the event filter until the local value exists, just like S/R and
Supertrend, and attaches a value only to stock candidates that already pass every non-local
condition. The catalog/editor supplies `Buy signal now` and `Sell signal now` across the complete
timeframe list. URL, preset, export-query, and MCP paths reuse the same validated
`ScannerFieldFilter` contract without a TradingView pseudo-column or client-side indicator calculation.

## Market-Data Candle Batch and Maintenance

The internal `POST /candles/batch/v2` boundary accepts at most 200 unique symbols, 500 bars, and
50,000 symbol×bar rows. It validates every field, applies a regular-US-session settlement cutoff
so Yahoo forming rows cannot become “signal now,” and returns each bounded per-symbol tail through
that cutoff in request order. The service derives a diagnostic best-covered `asOf` from the real
per-symbol `latestTime` values after the read, preferring the newest time on a coverage tie; it no
longer truncates newer minority tails to a batch-local cohort. The original `/candles/batch` route
keeps the original cohort query plus a second indexed `limit`-row read ending at its selected
`asOf`, so aligned histories remain full-length while an older app is still running during a
service-first deploy. Four distinct reads may run concurrently; identical versioned reads share
one promise and excess work receives a retryable 429. Responses are private/no-store. Both
endpoints are read-only: a missing or stale lake history is never silently replaced with a provider
result. They remain the general candle-batch contract and the rollout-compatible path for older
app versions.

`services/market-data/scripts/backfill-us-market.sh` remains the locked, resumable full-US bootstrap
path for every interval. `BUILD_IMAGE=0` lets maintenance reuse the image already produced by a
successful deployment, which avoids daily build-cache growth. The `Maintain Daily Market Data`
workflow runs only `1d` at 21:30 UTC on weekdays — after 16:15 New York settlement in both EST and
EDT — with `TAIL_ONLY=1`, a 2 GiB free-space floor, serialization against deployment, and GitHub's
360-minute maximum timeout. The runner's partial-failure exit code remains visible to GitHub
Actions. Tail-only mode never enters the
older-history loop: existing series receive at most the configured recent-tail windows, while a new
series receives one bounded window of at most 500 bars. Intraday, weekly, and monthly universe-wide
maintenance still requires an explicitly capacity-approved producer.

## Volume-Scored Support and Resistance

`calculateVolumeSupportResistanceZones`
(`packages/scanner-core/src/volume-support-resistance-zones.ts`) backs the `sr-volume` catalog entry
(formula `vwsr`), over `calculateVolumeSupportResistance` which finds one timeframe's levels.

**The indicator is anchored to the daily history, never to the chart's own bars.** Every window it
measures is counted in bars, so a 300-bar lookback is twelve days of hourly candles and 5.7 years of
weekly ones, over completely different price ranges. Measured across 11 symbols, the level sets two
timeframes drew agreed only 23.3% of the time. The `vwsr` branch therefore reads
`context.supportResistanceSources['1D']` — the same complete daily history `useSupportResistanceSources`
already loads for SNR, and the same fetch, since the hook is gated on either indicator being visible —
runs the three tiers off it, and draws the merged zones on whatever the chart happens to be showing.
Without that source it reports `noData`; there is deliberately no chart-timeframe fallback.

**Strength is a rebuilt 1-10 on a fixed market-wide scale.** The shipped score saturated (26% of
levels rated exactly 10) and did not rank: walk-forward, score and outcome correlated at r = -0.016.
Its heaviest term, `turnover / maxTurnover` at 50% of the weight, was measured at a +0.6pp quintile
spread — noise, because it is a ratio to the busiest level in the same window rather than an absolute
quantity. The zone strength is instead

```
evidence = 0.22 * volumeShare/0.06 + 0.26 * occupancy/0.20 + 0.22 * restBars/60
         + 0.18 * (1 - failureRate) + 0.12 * rejection/4      (each term clamped to 0-1)
strength = evidence * (1 + confluenceLift) * (1 + fibWeight * fibConfluence)
```

mapped linearly onto 1-10 over the **fixed** range 0.28-1.00, so two symbols' zones are comparable.
Each term was chosen by measuring it: `restBars` replaces the old recency term, whose sign was
backwards (a more recent level held *less* often, -13.2pp); `volumeShare` is turnover as a fraction
of the window's total, the volume measure that does work (+9.0pp); `occupancy` and `failureRate` are
new. `confluenceLift` is 0 / 0.05 / 0.25 for one, two and three confirming timeframes, because only
unanimity predicted anything — on supports, 77.8% against 70.0%. Level age was tested and dropped; it
carries no signal. `calculateVolumeSupportResistance` keeps its own score untouched so the v8
per-tier scanner keys do not move; it merely also reports the raw measurements the zone layer ranks
on. The method and every number are in `docs/reports/sr-volume-level-strength-2026-09-15.md`.

**Zones are bounded to reachable prices.** The monthly tier's window is 300 months, so unbounded it
contributes levels from prices the symbol left a decade ago — a support on SPY at 67 while it trades
at 760. Zones must lie inside the price range the daily and weekly windows cover, widened by a
quarter, and equal strengths are broken by proximity to the last close. Tier count deliberately does
*not* break that tie: confluence is already in the score, and sorting on it again promotes the
weekly-plus-monthly zones left behind by an old trend over the daily structure price is trading
against.

Within one timeframe, candidates come from two sources that cover each
other's blind spots, and using only the first is a design error worth not repeating:

- **Confirmed swing pivots**, via the existing `calculatePivotPointsHighLow`. These catch
  spike highs and lows that little volume ever traded at.
- **High-volume nodes of the window's volume profile.** Pivots are structurally _not_ where
  volume sits: a pivot is the extreme of a swing, while volume piles up in the middle of the
  consolidations between swings. Measured on MU daily, not one of the six heaviest volume
  nodes had a pivot within 1% of it, and the whole 471 -> 1255 run printed no 10-bar pivot at
  all, so a pivot-only candidate set could not propose a level anywhere near the price no
  matter how it was scored.

Fibonacci **confirms** these levels; it never proposes them. Retracements (0.236 / 0.382 /
0.5 / 0.618 / 0.786) and extensions (1.272 / 1.618) are taken from every significant swing,
each leg's authority scaling with its size, and a level's `fibConfluence` is the stacked
weight of the ratios landing within `SR_FIB_TOLERANCE_MULTIPLE` merge-distances of it. That
reach is deliberately looser than the turnover band: on MU the 0.382 of the dominant swing
sits 1.4% from the 942 level, which a 0.5% band would discard as a miss. Confluence enters
the score as a multiplier, `evidence x (1 + fibWeight x confluence)`, so it lifts a level
other evidence already backs and does almost nothing for a ratio in dead space. Confirmed
levels carry a trailing `·` on the legend label and the badge.

Letting ratios open levels of their own was implemented, measured, and reverted. It filled
real gaps — MU's 0.236 retracement at 1057 sits in a zone neither pivots nor volume nodes
reach — but in any range-bound market the mid-range ratios collect _more_ turnover than
either genuine turn, because price crosses the middle of a range twice per cycle and touches
its edges once. On an even oscillation between 100 and 119.5 the mid-range ratios measured
2774 against 2364 at the actual high, so no turnover threshold can separate a ratio price
paused at from one it merely passes through, and a whole class of false levels would appear
on every ranging chart. The `Fibonacci changes scores, never the set of levels` test keeps
that decision from being quietly undone.

Swings for the ratios are chained from the confirmed pivots this indicator already has,
**not** from `calculateZigZagSeries`. That helper deadlocks: once it records a pivot, its
extreme index only advances when a fresh extreme prints, so a reversal within `depth` bars
followed by a trend away leaves its separation check permanently unsatisfiable. On MU's
300-bar window it emits four pivots, stops at bar 59, and never sees the run to 1255 — the
shipped ZigZag indicator has the same defect on any trending chart.

The profile uses geometric bins so one bin means the same percentage move at $10 and $1,000.
Bins are `SR_PROFILE_BIN_MULTIPLE` merge-distances wide on purpose: at one merge-distance a
bin is the same order as the tick step, so whether it catches one price or two is decided by
where its edge falls — a 100% ripple of alignment noise that reads as a node. The profile is
then smoothed, and a node must be a peak over a neighbourhood _and_ above the average bin.
Testing only against immediate neighbours with `>=` is not enough: on a flat profile every
bin passes, and because neighbouring bins sit one merge-distance apart they chain-merge into
a single bogus level at the midpoint of the range.

Candidates are clustered into price bands by a greedy walk up the sorted prices, with a
volume-weighted centre so a level settles where the business was. Swing highs and lows
cluster **together** on purpose — a broken resistance that later holds as support is one
level — and each band is classified against the last close, so a level flips side as price
crosses it rather than being duplicated.

Each band is rated `1 + 9 x (0.50*turnover + 0.20*touches + 0.15*recency + 0.15*rejection)`,
rounded into 1-10:

- **Turnover, not share volume.** Traded value inside the band, prorated by how much of each
  bar's range overlaps it so a wide-range bar cannot donate its full volume to every level it
  spans. Share count is not comparable across a symbol that has moved 10x: MU's $121 node
  shows 1149M shares against 108M at $918, but in traded value that is $139B against $99B.
- **Touches are bar visits to the band, not pivots landing in it.** A level price respected
  without printing a swing still counts. Under the pivot-only rule every level on real data
  came back with exactly one touch, which made this term dead weight. Visits closer together
  than the pivot lookback count once, so chop is not five touches.
- **Recency** decays exponentially on the last visit, half-life a quarter of the window.
- **Rejection** is how far price left the level within `pivotBars`, in ATR, direction taken
  from which side the touch bar closed.

**Only the last `History bars` are considered.** Running over everything loaded is actively
wrong: on a chart holding decades the heaviest bands sit at prices the symbol left behind
long ago, so every strongest-rated level is untradeable — a 40-year AAPL daily chart rated
its top six at ~$0.37 against a $309 last price. The window also keeps turnover comparable
between the levels being ranked. ATR still comes from the full history so the window's
opening bars have a warmed-up unit, and returned indices are mapped back to full-history
positions because that is what the renderer draws against.

Selection is not a plain top-N. Levels within `SR_DISPLAY_SEPARATION` merge-distances of one
already taken are skipped, so `Max levels` means that many _distinct_ zones rather than a
ladder of near-identical lines inside one consolidation. Selection then alternates between
resistance and support, because ranking purely by score buries the nearest support under a
stack of resistance whenever price has just run up into a heavily traded zone; whichever side
runs out yields its slots to the other.

Rendering goes through the existing line and marker contracts, adding no renderer code. Each
level is one `IndicatorLineSeries` holding `null` before its first visit and the level price
from that bar onward, so a level is never drawn before price traded there; line width steps
1 -> 2 -> 3 at scores 5 and 8 so strength reads without the number. A `label` marker at the
last visit carries `R 9` / `S 6`. Because two levels can legitimately rate the same score,
the chart legend keys its value spans by position rather than by line label — the previous
label key collided and produced duplicate-key warnings.

## Support and Resistance Levels with Breaks

The `sr-breaks` catalog entry (formula `srbreaks`, same file) is a faithful port of LuxAlgo's
Pine v4 script of that name, and sits **beside** `sr-volume` rather than replacing it: one
ranks levels by traded value, the other tracks the latest swing and flags the bars that break
it. The scanner screens these same levels by distance — see _S/R Breaks levels: how far price
is from the break point_. Both reuse `calculatePivotPointsHighLow`, whose `>=`-left /
`>`-right asymmetry is already
Pine's.

Three Pine behaviours drive the shape of the port, and getting any of them wrong looks
plausible on a chart while being wrong:

- **`fixnan(pivothigh(L, R)[1])` is deliberately lagged.** A pivot at bar `p` is not knowable
  until `p + R`, and the `[1]` delays it one bar further, so the value at bar `i` is the most
  recent pivot with `p + R + 1 <= i`. Break detection runs against _this_ series, which is why
  it is causal — a break can never be judged against a level the chart could not have drawn yet.
- **`offset = -(rightBars + 1)` drags the level back onto the bar that formed it.** The drawn
  value at bar `j` is therefore the most recent pivot at or before `j`. The same shift is why
  the lines stop `rightBars + 1` bars short of the last candle; that right-edge gap is the
  script's own behaviour, verified at 16.14 bars against a 16-bar setting, not a bug to close.
- **`color = change(x) ? na : c` hides only the segment joining two levels.** The old run keeps
  its last bar and the new one still starts on its pivot. Nulling a value cannot express that —
  it costs a bar on each side — so `IndicatorLineSeries` gained `breakBefore?: boolean[]`, and
  `drawIndicatorSeriesLine` flushes the path on it exactly as it already does on a colour
  change. Every existing line leaves the field undefined and is unaffected.

Breaks are four `plotshape` branches, and the two wick variants carry **no** volume filter
while the two plain `B` branches require `osc > Volume Threshold`, where
`osc = 100 * (ema(volume, 5) - ema(volume, 10)) / ema(volume, 10)`. Markers anchor to the bar's
`high`/`low`, matching `location.abovebar` / `location.belowbar` — anchoring to the close
produces a chart that looks reasonable and is wrong. `IndicatorMarker` gained `textColor?`,
which turns a `label` marker into the filled badge Pine's `shape.labelup` / `shape.labeldown`
draws; markers without it keep the previous bare-text rendering.

`Show Breaks` is the first boolean in `IndicatorSettings`. It must be read with `??` and never
`||`, because `resetIndicatorSettings` wipes settings to `{}` and `||` would silently re-enable
a toggle the user turned off. It needed no persistence work — saved layouts shallow-spread
settings into JSON with no key whitelist — but it did expose that
`.indicator-settings-panel > label` applied the two-column label grid unconditionally while
only the `.indicator-settings-section` variant excluded `.indicator-settings-checkbox-row`,
which parked the label 220px from its checkbox.

Saved layout and indicator-template restoration checks every stored definition id against the
current or legacy indicator registry before applying settings migrations. Retired or unknown
catalog entries are discarded instead of falling through to the default indicator definition.

## Automatic Trend Lines

The `auto-trend-lines` catalog entry (formula `auto-trendlines`) delegates through the chart
adapter to the pure shared `calculateAutomaticTrendLines` in
`packages/scanner-core/src/indicators.ts`. The scanner calls the same calculation and defaults.
It describes currently valid support/resistance geometry, not historical trading signals.
Lines use bar indices, matching equal-width chart candles across market closures.

Candidate discovery keeps at most 40 full-strength pivots per side: the latest 24 plus 16
sampled older pivots, plus the current move's origin if sampling omitted it. A bounded supplement
of at most 24 recent shallow pivots catches steep
trends whose pullbacks never become full-strength extrema. These use
`max(2, floor(pivotBars / 2))` strength, wait the full configured confirmation delay, and can
anchor only when slope drift across the anchor pair exceeds half an ATR at the first anchor. The
drift floor spans the pair rather than one `pivotBars` window because a trend covers the same
ground on every timeframe while a lower one spreads it over proportionally more bars and a bar's
range shrinks only with the square root of that; a per-window floor is therefore about 2.2 times
harder on daily bars than on weekly ones for the same structure. A shallow pair that clears the
pair-wide floor but not the per-window one is admitted only if its price record shows no break at
all — the recovered-break tolerance below does not apply to it.
A shallow fit is discarded if an existing full-strength fit already covers that path, except
when it starts at the current move's origin. At most 65 anchors per side keep pair generation
bounded. Invalid OHLC, insufficient data, and flat data without pivots yield
no forced lines. Scaling, additive rebasing, negative prices, and calendar gaps are supported.

Move origins use the same confirmed high/low pivot calculation as the Pivot Points High Low
indicator. On subweekly bars, five times the configured pivot strength identifies larger swings;
weekly and longer bars use the configured strength. This is a coarser pivot window, not a separate
weekly data request. Walking back through the latest lower-high sequence identifies its highest
origin; higher lows identify the lowest origin. The origin must remain inside the requested
lookback and the precise line still passes through actual chart-candle wicks.

Full-strength pairs count contacts from `max(2, ceil(pivotBars / 2))` extrema; supplemental
pairs count the shallow set with the full confirmation delay. Nearby contacts form independent
clusters. Shallow clusters have bounded total width so a chain of repeated shallow pullbacks
cannot collapse into one endless cluster. Every candidate needs the configured minimum touches
(default three), and those touches must be independent at the scale of the line itself: contacts
closer together than `max(pivotBars + 1, min(15% of the touch span, 3 * pivotBars))` count once.
`pivotBars` alone is an absolute bar count, so on a long line two peaks of one consolidation pass
as separate confirmations and any two points become a three-touch line; the cap keeps a run of
genuinely separate swings from collapsing merely for sitting on a long path. The default minimum confirmed span is `4 * pivotBars`, and anchor spacing is
`2 * pivotBars`, independent of how much older history is loaded. Explicit minimum/maximum
length settings constrain first-to-last confirmed touches, excluding the projected tail.

Contacts use ATR14 with configurable tolerance (default 0.35 ATR). Break rules remain independent
of that setting: a wick beyond 1.5 ATR invalidates the line, as do more than
`min(5, pivotBars)` consecutive closes beyond the fixed 0.35 ATR recovery band. Smaller recovered
excursions reduce integrity. A descending resistance or ascending support anchored at the current
move origin may recover a larger historical break once the latest close returns within that band
on the valid side. No more than 10% of its evaluated candles may pierce the fixed wick recovery
band; the ordinary touch, distance, freshness, and detachment checks still apply. This allows a
temporary break without accepting a line repeatedly drawn through price. Validation covers every
candle from the earliest contact through
the current bar. A line also fails if more than `max(4 * pivotBars, 25% of confirmed span)` bars
within that span lie over 12 local ATR away. This rejects ancient-to-recent endpoint coincidences
without rejecting long contact gaps alone. Projection age cannot exceed the larger of its
confirmed span or `3 * pivotBars`, also capped by the existing lookback freshness limit.
Current distance must be within six times the smaller of current and last-touch ATR, preventing
a recent volatility spike from reviving a stale level; a broken line is measured against current
ATR alone, because the gap to it is the size of the move that broke it. A line beyond that is not
rejected outright but marked out of reach: it is never drawn on its own, and only the channel-rail
pass below can bring it back.

A break that lands after the last touch does not delete the structure. The line held for
everything it was fitted to and price then left it, which is the most informative thing on the
chart for a while, so it is kept for `4 * pivotBars` bars past the break that is still in force,
marked `broken` with its `breakIndex`, and drawn like any other line, still extending to the
latest candle: price standing on the far side of it is what says it broke. The break in force is
the first of the run price has not closed back from: recovery clears it, so a path price has been
on the wrong side of for months ages out instead of renewing itself every bar. A break at or
before the last touch still means the fit was never a boundary and is rejected as before. A
broken line is judged over the life it had before the break in force: the bars before it must
pass the same recovered-break share a holding line must, so a path anchored at the move's origin
that spent weeks under price cannot be rejected while it holds and accepted the bar it breaks.
Without that rule PLTR's August 2026 rally line first appeared on the chart the day it broke. Broken candidates rank behind every line still
holding, so they take only slots no valid line wanted; they never represent a family that
contains a holding fit, and consolidation never replaces a holding line with a broken one. The
scanner filters them out entirely — a break screen asks which level is in force now.

Every gate above proves a line by what did not happen to it, which is only evidence for a path
price can reach. A resistance that rises, or a support that falls, retreats from the candles it
claims to cap or hold: it survives the integrity tests by being irrelevant, and nothing else in
the calculation can reject it. Such a line — one whose drift away from price reaches one ATR
across its span — is admitted only if it shows what the others get for free: `minTouches + 2`
independent contacts, or contact within one ATR in at least five of the eight equal bins of its
own span, or an opposite side drawing the same channel (the Theil-Sen median slope of the
opposite side's contacts inside the span, with rail width drifting no more than 3 ATR across it).
Without this floor `maxLinesPerSide` is a quota to fill rather than a cap: when a real structure
breaks, its slots go to whatever geometry is left. A boundary with no direction is a horizontal
level, and the volume S/R study already draws those.

Lines within reach are selected per side exactly as described below. Afterwards, an out-of-reach
line is drawn as a **channel rail** when it runs parallel to a line the opposite side drew: the two
share at least half the longer touch span, rail width drifts no more than 3 ATR across the shared
stretch, the widest width across it is at most 1.5 times the narrowest (a wedge on a volatile
chart reads as parallel in ATR alone), and the rail is within 6 current ATR plus the channel's
end width of the last close. When price leaves a channel through one rail, the other is not a
level price failed at, only one it is now far from, and it is what a reader needs on the chart to
see the channel that just broke — on PLTR daily the descending channel's lower rails sit 9-11 ATR
under the August 2026 breakout. Rails fill only the slots the near lines left free and are
selected among themselves, so they never change which near line is drawn. A rail whose partner
is broken carries the partner's `breakIndex`: a channel breaks as one structure, both rails age
out together, and the scanner ignores both.

Valid candidates rank by candle-edge contact count, with quality and deterministic geometry
tie-breaks. The quality score weights independent touches 0.22, fit 0.15, span 0.22, candle edges
0.15, recency 0.10, integrity 0.13 and proximity 0.03. Span is logarithmic against the shortest
line worth drawing rather than linear against half the window: at a long lookback every structure
a reader actually looks at scored near zero, so duration stopped separating them at all.

Duplicate families use near-identical projections, symmetric 60% swing agreement
with half-span overlap, or local-volatility geometry agreement: at least seven of nine samples
across a shared formation span lie within one ATR, and overlap covers half the longer span.
Bounded transitive grouping still requires overlap with the winner's evidence, preserving
independent shelves, converging lines, and later accelerations. One most-supported representative
survives per family. Families containing a full-strength fit with established pair/span coverage
receive display capacity before newly discoverable short/shallow families; a move-origin fit can
also establish the path using a confirmed shallow second anchor. Quality orders each group.
An origin-based line can become the primary line only if it has more candle-edge contacts, at
least as many independent swing touches, at least the same confirmed span, and no weaker
establishment than the leading line. Other independent families keep their quality ranking.
This retains major paths while allowing short structures into available slots. Explicit
length bounds select the desired scale without changing scanner defaults.

Previously separate families receive a final consolidation pass using confirmed contacts within
1.1 times ATR14 at each contact candle. The lower support origin or higher resistance origin can
replace a nearby fit only with at least as many contacts and evidence at least as recent. The
fits must share direction, comparable strict spans, half of the longer broad contact span, and
60% of the smaller contact set. All nine geometry samples between their first shared contact and
overlap end must agree within each sampled candle's own 1.1 ATR. This pass keeps each precise
representative's anchors and fit, and compares every absorbed family directly with the extreme
origin. It does not chain through absorbed fits. The original display budget applies before
mapping to consolidated representatives, so merging duplicates reduces the visible count without
filling the released slots with weaker paths. Isolated fits, strict touch tolerance, and saved
settings remain unchanged. Frozen ON daily/weekly fixtures cover the April 2025 origin and the
daily-to-weekly chart switch alongside the existing AAOI/WDC/VST regressions.
ADBE regressions cover the February 2024 high at 638.25, mirrored support, scaling, and recovered
versus still-open breaks. Its frozen weekly fixture ends before the September recovery, so the
recovered weekly test aggregates the complete daily fixture after deduplicating trading dates.
Playwright compares the rendered trend-line start with the Pivot Points High Low label on both
daily and weekly charts. The shared calculator keeps scanner geometry consistent with the chart.
The strongest configurable number of lines per side is rendered through the existing
`IndicatorLineSeries` contract: values stay null before the earliest accepted touch and the exact
line extends only through the latest candle. Resistance uses the indicator's primary colour,
support its secondary colour, while `R3` / `S4` labels and line width expose confirmation count.
The shared trend-line option normalizer owns the calculator, legend, dialog, and persisted-input
bounds, so the UI cannot describe or save a value different from the one used in computation.
`AUTOMATIC_TREND_LINE_MAX_BARS` is 50 000 — every bar a chart pane can hold
(`MAX_CANDLE_SERIES_LENGTH`) — and bounds all three settings measured in bars (`lookbackBars`,
`minLengthBars`, `maxLengthBars`) on the chart and in the scanner alike. The window resolves to
`min(lookbackBars, candles.length)` and the length bounds filter spans inside it, so the bound
sizes the request and the loaded series sizes the work: on the chart the study reads the bars the
pane has, growing as the trader scrolls back, and no extra candles are fetched for it. The scanner reads `lookbackBars + 100` bars per candidate from
the lake, so its two budgets scale with the request instead of assuming the default window — see
_The candidate budget_.
Saved settings carry a trend-line algorithm version, and each promotion is gated on the version that
introduced it rather than on "older than current" — a blanket check would re-run every earlier
promotion on the next bump and overwrite a value the user has since chosen deliberately. Version 2
promotes the original detector's unversioned 250-bar lookback once to the current 750-bar default;
version 3 promotes its unversioned two-line-per-side budget to the current three. An explicitly
versioned user choice at either field remains unchanged. Local ingestion rewrites upgraded layouts/templates immediately,
and cloud-layout ingestion leaves upgraded rows eligible for the normal sync write-back, so the
migration does not repeat indefinitely across sessions.
The dialog keeps incomplete keyboard input as a local string draft; valid values continue to apply
live, while blur, Enter, or Ok clamps the final value and synchronizes any dependent lookback bound.
Nothing new is persisted or drawn by the canvas layer—generic active-indicator settings, layout
serialization, autoscaling, legends, and line rendering already cover the feature. Because the
output describes validity at the latest candle, a displaced line may disappear on the next
computation and a broken one ages out of its retention window; consumers must not interpret the
back-projected visual segment as a historical signal that was knowable before its confirming
touches occurred. The scanner consumes this
calculator headlessly for its `trendlineResistanceDistance` / `trendlineSupportDistance` filters —
see _Auto Trend Lines: how far price is from a sloped line_ under the scanner — which is why that
"currently valid only" contract is also what bounds how stale a break the scanner can find.

## Built-in Supertrend

The built-in Supertrend follows TradingView's Pine v6 `ta.supertrend(factor, atrPeriod)` state
machine bar for bar: true range is smoothed with Wilder RMA, raw `hl2 ± factor × ATR` bands are
carried from their prior finalized values using Pine's `nz(..., 0)` behavior, and reversals compare
the close strictly against the finalized current band. Direction retains Pine's convention of
`+1` for downtrend and `-1` for uptrend, including downtrend initialization while the prior ATR is
unavailable.

The computed output mirrors the supplied Pine plot contract rather than exposing one recolored
line. It contains null-gapped `Up Trend` and `Down Trend` series, suppresses the first dataset bar,
and retains a hidden `(open + close) / 2` `Body Middle` series solely as the boundary for separate
10%-opacity green and red fills. Hidden computed lines remain available to the generic fill painter
but are excluded from strokes, legends, autoscaling, and magnet snapping. Because fills flush every
run at a null endpoint, they have the same non-bridging behavior as Pine's `fillgaps = false`.
Supertrend alone accepts Pine's input bounds—ATR length at least `1` and factor at least `0.01` in
`0.01` steps—without inheriting the generic indicator caps. Pine `alertcondition()` declarations
register alert choices rather than calculating the plotted series; indicator-trigger alert
registration remains outside the chart's current static alerts surface.

## Custom ProScript Indicators

The standalone chart's Indicators picker owns the shared custom-indicator workflow. Its `Publish indicator` action requires a signed-in user and opens `app/procharts/features/indicators/components/IndicatorEditorDialog.tsx`, a focused ProScript v1 / Python Beta editor that validates source before `Publish and add to chart`. The same dialog is the edit surface: the pencil on a Community row the reader published reopens it as `Edit indicator`, seeded with the author's own source in the dialect they wrote it in, and commits with `Save changes`. Published entries appear in the picker's Community category for authenticated chart users, and the catalog refreshes on initial load and whenever Indicators opens. The catalog GET boundary remains public, but the picker and its built-in/community indicator UI are account-gated; publication additionally requires a valid account session. The chart's baseline Volume study is outside that picker entitlement and remains visible but read-only to signed-out visitors.

`app/procharts/lib/strategy.ts` remains the single safe ProScript runtime. In addition to strategy programs, ProScript v1 now accepts a dedicated indicator program: one `indicator "Name"` declaration, optional `overlay = true|false`, bounded named-series assignments over the same expression grammar strategies use, and two output statements: up to five ordered `plot <series>` lines and up to five `plotshape <series> <shape> [position]` markers, of which a program needs at least one of either. Indicator and strategy programs share source, line, series, lookback, bar, candle-validation, warm-up, and numeric-series behavior, while their compilers reject each other's statements. Indicator programs produce numeric plots and markers only and retain the same no-`eval` security boundary: scripts cannot access JavaScript, DOM, network, storage, wall clock, randomness, or mutable application state.

`plotshape` exists because a line cannot express a signal. The painter draws a line only where two finite points are adjacent (`drawIndicatorSeriesLine` strokes a path of length > 1), so a series that goes non-finite between signals renders as nothing at all. A shape statement therefore reads its series as a *condition* — `runProScriptIndicator` reduces it to the bar indexes where the value is finite and non-zero, the same truthiness rule order rules use — and `lib/indicators.ts` turns those into `IndicatorMarker[]`, the marker channel `drawIndicatorMarkers` already renders for built-in studies. `triangle_up`, `triangle_down`, and `cross` map onto the painter's own `triangleUp`/`triangleDown`/`cross` vocabulary. A marker's anchor is pane-dependent: a price pane uses the bar's low (`below`) or high (`above`), while an oscillator pane has no candle to hang on and rides the first plotted series, falling back to the zero line. Colour comes from the shape rather than statement order — `triangle_up` takes `quaternaryColor`, `triangle_down` `quinaryColor`, `cross` `tertiaryColor` — so a buy and a sell read correctly with no configuration while staying settings-editable.

`app/procharts/lib/indicators.ts` exposes one internal `proscript` definition as the rendering adapter without adding it to the built-in `INDICATOR_DEFINITIONS` catalog. Each active custom instance stores an immutable script id, title, source, and resolved price/oscillator pane beside its normal colors and visibility. Series computation recompiles and evaluates that snapshot against the pane's current candles, then maps up to five plots into the existing line renderer and color settings and up to five shapes into the marker channel. `getIndicatorPane` is the shared placement boundary for autoscale, renderer selection, oscillator sizing, and legend portals; `overlay = true` uses the price pane and `overlay = false` uses an oscillator pane. A defensive evaluation failure returns no data instead of taking down the chart.

Reusable scripts are stored in `public.proscript_indicators`, created by `infra/supabase/migrations/005_proscript_indicators.sql` and extended by `033_proscript_indicators_authoring.sql` with `language`, `authored_source` and `updated_at`. Direct `anon` and `authenticated` table access is revoked: public `GET /api/indicators` reads through the server-only Supabase service role, while `POST /api/indicators` first validates a Supabase bearer token and recompiles the submitted source with the same bounded ProScript runtime. The server derives title, pane, and schema version rather than trusting client metadata. A database-generated SHA-256 source hash suppresses identical publications, each account is limited to 50 unique publications, and the API returns at most the newest 100 valid entries. The client recompiles every response and skips malformed records defensively.

**Ownership, editing and deletion.** `PATCH /api/indicators/[id]` rewrites a published study in place: the row is the library entry everyone reads, so an edit updates it rather than forking a copy. `DELETE /api/indicators/[id]` takes it out of the library outright (`034_proscript_indicators_delete.sql` grants the service role `delete`, and nothing grants it `truncate`). The row is deleted rather than flagged: a soft delete would have to be filtered out of every read, and the one thing it buys — undo — is not offered, so it would only leave a hidden row still holding the source hash and still blocking anyone from publishing that study again. Both writes share `authorizeOwnerWrite()`, which proves the bearer and checks `creator_user_id` before the body is read. The route proves the bearer and checks `creator_user_id` *before* it compiles anything, answers 404 for both a missing row and someone else's (an id-guesser does not get to enumerate what an account published), and turns the unique-hash collision into a 409 rather than a 503. `app/api/indicators/_lib.ts` holds everything publish and edit share — the admin client, the optional-bearer reader, and `prepareIndicatorProgram()`, which lowers Python under the same admission gate and compiles the ProScript. Ownership reaches the browser as a boolean: `GET` takes an *optional* bearer and marks each row `mine`, and `creator_user_id` never leaves the server. The picker draws its owner controls on `mine` rows only, and the routes check again, because a control the browser chose not to draw is not a guard. Ownership is also a *place*: the picker's Personal rail carries a **My scripts** category beside Favorites, listing the reader's own studies with the edit and delete controls, because "where do I edit mine" should be answered by a category rather than by noticing that two rows in a list of everybody's studies have extra buttons. Community marks the same rows with a `Yours` pill. An edit also rewrites the snapshot inside every active chart instance of that script, so a renamed or re-paned study does not leave the chart drawing the old one under the new name; a delete removes those instances outright. What neither reaches is *other people's* charts, which carry their own copy of the source — the confirm dialog states that rather than implying a reach the server does not have.

Active chart instances continue carrying the full source snapshot through the existing saved-layout spread/copy path, so a refreshed layout renders exactly what was added even if catalog availability changes. The retired `procharting.proscript.indicators.v1` browser key is no longer read or written; old private scripts are deliberately not auto-published because that would disclose data created under a local-only contract. Moderating someone else's study, importing Pine, alerts, optimization, and live execution remain separate product workflows.

**A study is named by its declaration and by nothing else.** There is no name field beside the editor: two names for one study is one too many, and a field would have to win or lose against `indicator "Name"` on every save. The editor's footer instead reads the declaration back on every keystroke (`features/indicators/indicatorName.ts`, display only — the compiler remains the authority), so the author sees what the library will call the study while they can still change it, and an unnamed buffer is told which line to write.

## Strategy Lab and ProScript Backtesting

The standalone chart owns a docked Strategy Lab opened by the Pine-shaped right-rail control. The control is labeled `Strategy tester`; the product surface and language deliberately do not claim Pine Script compatibility. TradingView does not publish an embeddable Pine compiler/runtime and explicitly excludes Pine from its own Advanced Charts / Trading Platform libraries, so exact Pine import remains a separate licensing and conformance project rather than an implicit app feature.

`packages/proscript/src/index.ts` is the shared, deterministic strategy boundary;
`app/procharts/lib/strategy.ts` is a compatibility re-export for the
chart app and MCP callers. The core parses versioned, line-oriented ProScript v1
source into a typed AST and evaluates only enumerated market series, indicators,
conditions, and order actions. It never evaluates JavaScript or grants script
access to the DOM, network, wall clock, storage, randomness, or mutable
application state. Source length, indicator count, rule count, and lookback
length are bounded, and compile errors retain their source line for editor
feedback. Full, precompiled, and compact execution share the same engine;
compact execution remains available to metric-only callers, while the durable
backtest worker uses one full execution per symbol so it can persist both the
normalized metrics and the closed-trade ledger without rerunning a strategy.

ProScript exposes raw `open`, `high`, `low`, `close`, `volume`, and `bar_index` series; long/short market entries and exits; and optional protective exits. Strategy properties cover initial capital, percent-of-equity position size, percentage commission, and adverse percentage slippage. Limit, stop-limit, pyramiding, multi-symbol/timeframe requests, optimization, and live trading are intentionally outside this version because they require materially wider execution and data contracts.

Values and conditions share one expression grammar, parsed loosest-binding-first as `?:` → `or` → `and` → comparison → `+ -` → `* /` → unary `-`/`not` → `[offset]` → primary. A condition is an expression read for truthiness — finite and non-zero — and comparisons evaluate to 1 or 0, so a named gate such as `trend = close > sma50` is an ordinary series that later rules can reuse. Any operand may carry a constant bar offset (`close[1]`, `high[10]`). A non-finite operand makes a comparison false rather than raising, so warm-up bars simply do not fire rules, and division by zero yields `na` rather than infinity. The `na` literal masks a bar out of a rolling window. Available functions are `sma`, `ema`, Wilder-style `rsi`, Wilder `rma`, `highest`, and `lowest` over `(source, length)`; `atr(length)`, which smooths true range with `rma`; and `percentile(source, length, rank)`, which uses the nearest-rank convention over the ascending window, requires the window to have fully elapsed, and skips `na` entries so masked bars drop out instead of poisoning the result. Lengths and ranks must be literal numbers, matching the constraint that lookbacks be compile-time constants. Expressions are materialised once per run and cached by AST node identity, so a series referenced from several rules is computed a single time. Rolling extrema use monotonic windows and percentile uses a coordinate-compressed rank index; neither rescans or re-sorts the full lookback for every bar, keeping the public 5,000-bar MCP envelope bounded even at the compiler's series and lookback ceilings.

The broker model accepts validated, strictly ascending, unique OHLCV candles. Indicators use only the current and earlier bars and remain unavailable through their warm-up period. Rules evaluate after a historical bar closes; a generated market action fills at the next bar's open, so the result cannot trade on the same close that created its signal. One position can be open at a time, an opposite entry reverses it, every executed side pays the configured costs, and any position still open at the dataset boundary is closed at the final available close and identified as an end-of-data action.

`stop_loss` and `trailing_stop` add resting protective exits, written as `<multiple> * <series>` or `<percent>%`. Unlike rules, they trigger inside the bar rather than at the next open, and a bar that gaps through the level fills at the open instead of the unreachable stop price, which is reported as a `stop` exit. `stop_loss` measures from the fill price and `trailing_stop` from the best close since entry; when both are declared the tighter level governs, so the trail takes over once it passes the initial stop. The unit series is sampled once, at the bar _before_ the fill — the signal bar — because the order is placed at the fill bar's open and that bar's own value is not yet knowable; reading it would be lookahead. Results contain the equity/drawdown series, completed trade ledger, direction-neutral performance metrics, buy-and-hold comparison, exposure, tested bar count, and the exact strategy properties needed to interpret the run.

If a sampled series distance is unavailable, non-finite, or not greater than
zero, that individual risk control is disabled for the entry; the engine does
not invent a fallback distance or reject the otherwise valid trade.

`app/procharts/features/strategy/components/StrategyLab.tsx` is deliberately a
single-symbol chart boundary again. It receives the active `ChartPaneState`
symbol, timeframe, and loaded candles; removes an unelapsed newest candle; and
auto-runs only when the completed-candle snapshot changes, so live ticks do not
continually rerun the engine. Scrolling far enough to backfill older candles
expands the history available to the next run without altering chart or provider
state. The dock identifies closed versus loaded bar scope, renders overview and
trade-ledger results, and links to `/backtester` for advanced work without owning
universe selection or batch state.

### Dedicated advanced backtester

`app/procharts/features/backtester/` is the selected/full-universe product
surface. It keeps the ProScript editor and a bounded comparison workspace on a
dedicated route, uses mobile Editor/Results tabs below 680px, and reaches the
service only through `/api/backtester/*` proxy routes. Universe search accepts
one-character tickers, opens with the first 50 symbols already visible, and
renders at most 50 browse/search matches; result pages request and render at most
100 rows.

**Universe screening.** The picker also filters by index membership (S&P 500,
Nasdaq 100, Nasdaq, Russell 2000, Russell 3000) and market-cap band. The service
catalog is symbols-only, so this path bypasses the proxy: `/api/backtester/screen`
(`lib/backtesterScreen.ts`) queries the same TradingView scanner `/scanner`
already depends on — a `symbolset` per index, an exchange filter for Nasdaq, and
a `market_cap_basic` range for the band, which compose in one request. Bands are
the screener's own, shared through `lib/universeFilters.ts` so the two pages
agree. Results are cached per index × band (10 min, in-process map in front of
Redis, stale-on-error) and sorted by market cap descending; the query filters
them in memory over symbol and company name. TradingView writes class shares
with a dot (`BRK.B`) while the catalog and the upstream candle provider are
Yahoo-normalized, so symbols are rewritten to `BRK-B` on the way out. Screened
sets are returned whole rather than paged — the picker renders 100 at a time so
"Add all" can act on every match — and bulk-add stops at the 500-symbol run cap,
which sorted-by-cap results make the largest 500 rather than an arbitrary slice.
Membership is present-day; runs do not reconstruct index composition during the
backtest window, which the dialog states. With no filter active the picker still
uses the proxied `/api/backtester/universe` path unchanged.

**CSV selection import.** `features/backtester/csvSymbols.ts` is a pure,
client-safe parser for scanner CSV exports and common Symbol/Ticker header
aliases. `UniverseSelectorDialog` rejects files above 50 MiB before reading,
then consumes parsed rows incrementally within the scanner's 128-column and
50,000-row export bounds. It normalizes TradingView class shares such as
`BRK.B` to Yahoo's `BRK-B`, deduplicates valid symbols in file order, and
replaces only the dialog's local draft; page-level selection still changes
solely through Apply. Optional name/exchange cells appear in the review list,
and duplicate, invalid, and over-limit counts appear in the import receipt.
Failures preserve the prior draft. Import never uploads the file or changes an
API contract: `BacktesterClient` sends the same ordered `symbols` array to
`/api/backtester/runs`, with the existing 500-symbol selected-run cap.

**Editor and local diagnostics.** The source field is
`features/strategy/components/ProScriptEditor.tsx`, the design system's `code-editor`: a
non-wrapping textarea on a fixed 21px row height, over a scroll-synced line-number
gutter and a single positioned row wash. Both are moved by writing a `translateY`
straight to the DOM on the textarea's `scroll` event — re-rendering 400 gutter rows
per scroll frame is the one thing that would make it feel cheap — and the row height
is an integer precisely because the gutter and the wash place rows by multiplying it.

Syntax errors are found in the browser, not on the server: `lib/proscriptDiagnostics.ts`
runs the same `compileProScript` the service does, catches the `ProScriptError` the
compiler already carries a 1-based `line` on, and the editor marks that line and
names it in a strip that jumps the caret there. The pass is debounced 220ms and
suppressed while a run is in flight. It is a _diagnostic_, not a gate — the Run
button stays live and the service remains the authority on what compiles, so a
false clean or a false error can never block a run. The inline Strategy Lab on `/`
still uses the plain textarea in `StrategyLab.tsx`; the editor reads its geometry
from CSS custom properties so adopting it there is a swap, not a port.

**Sandboxed Python beta.** `/backtester` also exposes Python for selected-symbol
runs, and the chart's Publish indicator dialog exposes it for chart studies. This
is intentionally not a general Python runtime: the dedicated
`services/python-runner` process parses source with Python's `ast`, accepts only
the documented direct-import `procharting` SDK and bounded literal/series/rule
grammar, then renders ProScript. User source is never passed to `exec`, `eval`,
bytecode compilation, an import loader, a shell, or a subprocess. Attributes,
subscripts, arbitrary calls/imports, functions, classes, loops, comprehensions,
async syntax, reflection, filesystem/network APIs, and dunder names have no
accepted AST path. Source characters/lines/nodes, expression depth, lookbacks,
series, rules, request bodies, and responses are independently bounded.

The compiler receives only source text—never candles, credentials, database
access, user identity, or host paths. In Compose it has `network_mode: none` and
no published port. It serves HTTP over a Unix-domain socket in a dedicated named
volume; market-data mounts that volume read-only, so the compiler has no route to
market-data's HTTP mutation surface. It runs as UID 10001 with a read-only root
filesystem, a small `noexec` tmpfs, every Linux capability dropped,
`no-new-privileges`, an init process, and CPU, memory, PID, concurrency, and log
limits. The named-volume directory is `0770` and its socket is `0660`, both owned
by GID 10001. The VM Compose service grants market-data only supplemental GID
10001; Kubernetes expresses the same invariant through `runAsGroup`/`fsGroup`.
This keeps the compiler inaccessible to an ordinary UID/GID 1000 process without
making the socket world-accessible. Market-data is the only client: it uses a
short abort timeout, bounds and
validates the Unix-socket HTTP response, pins `python-ast-v1`, and recompiles the
lowered source with the authoritative ProScript compiler before accepting it.
Compiler validation errors are 400s; a busy, unavailable, incompatible, or
semantically invalid compiler response is a retryable 503 before insertion.

The public Next.js create route is an authenticated admission boundary, not
just a UI proxy. It verifies the browser's Supabase bearer token server-side,
but first reserves a bounded per-IP/global authentication-attempt and
authentication-concurrency slot, so invalid bearer traffic cannot create an
unbounded number of Supabase requests. Client-supplied forwarding headers are
ignored by default: `BACKTESTER_TRUSTED_CLIENT_IP_HEADER` must name the single
header a deployment's trusted edge overwrites, otherwise all traffic shares the
fail-closed `unknown` bucket. Despite its historical name, admin login and
scanner export use the same selection. The VM deploy selects Cloudflare's
sanitized `cf-connecting-ip` because the app is loopback-only behind Cloudflare Tunnel.
After verification the route applies one-active-create-per-account plus bounded
per-account, per-IP, process-concurrency, and global-window limits before
market-data or the Python compiler can be reached. Expired or invalid sessions
return 401, while an authentication-service timeout or outage is a retryable 503.
Both the Next proxy and market-data independently
stream and cap create bodies at 128 KiB; a forged `Content-Length` cannot bypass
the streaming limit. The proxy's request deadline covers the incoming body read
as well as the upstream call, cancels a stalled reader on abort, and releases the
reserved create slot in all outcomes. The verified bearer token is never
forwarded to market-data. MCP clients that use a public
`PROCHARTING_API_URL` may supply the same account credential through
`PROCHARTING_ACCESS_TOKEN`; the app-mode client sends that credential only over
HTTPS or loopback HTTP. Trusted deployments can continue to use the private
`MARKET_DATA_URL` service path directly.

`strategy_language` is frozen durable identity and participates in idempotency.
Python admission stores both the original Python and the exact, authoritatively
validated ProScript lowering in the same transaction as the run and targets.
Workers and cancellation recovery compile only that frozen lowering; they never
contact the Python compiler, so compiler outages or upgrades cannot change an
already queued run. Python runs use `python-ast-v1+proscript-v2`, while their
actual candles, USD capital allocation, broker simulation, metrics, trades,
exports, and recovery remain the existing ProScript v2 path. The API rejects
Python full-universe requests, and migration `014_strategy_backtest_python.sql`
enforces the language allowlist, selected-only Python scope, and source shape
(Python requires a lowering; ProScript forbids one) in PostgreSQL. Readiness
requires the canonical validated constraints plus the exact text/nullability/
default contracts of both language columns. Migration 014 repairs nullable or
wrong-default drift before setting `strategy_language` back to non-null
`proscript` by default. `/health` also performs a real pinned Python-to-ProScript
compile whenever the compiler is configured, so a dead or incompatible socket
marks market-data unready instead of leaving only Python creates broken. The
worker fails a run whose frozen language and engine version disagree. ProScript
remains the default; browser storage keeps independent language drafts, and
restored runs restore their frozen language. MCP durable tools explicitly submit
ProScript and do not expose the beta Python surface.

**Python-authored indicators.** The Publish indicator dialog
(`features/indicators/components/IndicatorEditorDialog.tsx`) carries the same
`ProScript | Python Beta` switch the Backtester does, with an independent buffer
per language. The two paths differ in where they are validated. ProScript
compiles in the browser before a request is made, so a typo never costs a round
trip. Python cannot: its compiler is the isolated AST-only service, so the
publish request itself is the validation and its error lands in the same
diagnostic strip.

The compiler surface is split by program kind rather than by a request field.
`compile_indicator()` sits beside `compile_strategy()` in
`python_runner/compiler.py` behind a second route, `POST /compile/indicator`, so
the runner's request schema stays exactly `{"source": "..."}`. The two SDKs are
disjoint: an indicator imports `indicator` and `plot` and cannot import
`strategy`, the order calls, or the risk calls, and a strategy cannot import
`plot`. `indicator`, `overlay`, `plot`, `true` and `false` are reserved series
names in indicator mode only, mirroring ProScript's own
`INDICATOR_RESERVED_NAMES`. `plot()` takes a defined or built-in series name, not
an expression, because ProScript's `plot` statement takes a bare identifier.

`PythonRunnerClient.compileIndicator()` recompiles the lowered source with
`compileProScriptIndicator` before returning it, so a runner that answered with
something that is not an indicator is a 503, not a stored row. Market-data
exposes it at `POST /indicators/compile`, admitting two concurrent compiles
(under the runner's own four) and returning the lowered source with its title and
pane. The app reaches that route only server-side through
`lib/indicator-python-service.ts`; the browser has no path to the compiler.

**Python is authoring input, not a second stored dialect.** `POST /api/indicators`
and `PATCH /api/indicators/[id]` take an optional `language`, lower a Python body
before they compile anything, and store the ProScript. The source hash, the row,
and every reader therefore see one language, so a Python-authored study renders,
restores, dedupes and is shared exactly like a hand-written one, and displaying it
never depends on the compiler being up.

**Authorship is kept beside the lowering, not instead of it.** The row also
carries `language` and, for Python, `authored_source` — the shape
`014_strategy_backtest_python.sql` already uses for backtests, inverted: there the
lowered ProScript needed the extra column, here it is the Python, because `source`
must stay the ProScript every reader compiles. A CHECK keeps the pair honest
(`python` implies a non-blank authored source; `proscript` implies none), and the
client drops a row that claims Python and carries none rather than labelling it
Python over a ProScript buffer. This is what lets the picker say what a study was
written in and the editor reopen it in that dialect — without it a Python author
saw their study labelled `ProScript` and could never read their own source back.

**ProCharting documentation.** The shared user-facing documentation lives with
the app at `/docs`; it is not a second deployment. The landing page is a neutral
hub for the public MCP integration and the virtual Python Strategy SDK, while
`/docs/mcp-server` documents the hosted Streamable HTTP endpoint and
`/docs/python-sdk` owns the SDK overview. The latter does not turn `procharting`
into an installable Python package. `app/procharts/next.config.ts`
wraps the existing Next.js configuration with Nextra 4.2.17 while preserving the
Turbopack monorepo root, external server packages, and Supabase rewrites.
`app/procharts/app/docs/[[...mdxPath]]/page.tsx` is the App Router MDX catch-all,
`app/procharts/app/docs/layout.tsx` owns only the nested Nextra docs theme, page
map, search, sidebar, table of contents, repository links, and footer, and the
root app layout continues to own global fonts, analytics, and application CSS.
The route-local `docs.css` supplies Nextra's primary/background variables only
while the docs shell exists, including for portaled desktop search results and
the fixed mobile navigation. `DocsThemeBoundary` removes Nextra's HTML theme
class and color-scheme style when navigation leaves `/docs`, preventing the
docs preference from leaking into the Backtester or chart shell.
The shared `app/procharts/mdx-components.tsx` bridge supplies the docs-theme MDX
components. `contentDirBasePath: '/docs'` maps source files in
`app/procharts/content/` to the public documentation paths; `_meta.ts` is the
ordered navigation contract. Pagefind builds the static search index into
`public/_pagefind` during the app's `postbuild` lifecycle, so the Docker build
generates it before copying `public` into the runtime image rather than storing
generated search artifacts in Git.

The exact Nextra theme/core pin avoids the 4.6.1 layout-schema regression that
rejects valid App Router children. Nextra's transitive Headless UI dependency is
pinned directly at 2.2.8 because 2.2.9 and later forward a ref into a React
Fragment when the search result set is frozen, producing React 19 console errors;
the older compatible release keeps the same accessible Combobox contract without
that invalid ref. These pins require browser search and theme regression testing
before they are changed.

The documentation is split first by product surface: the MCP guide covers the
public, unauthenticated client connection contract already maintained in the
repository README, while the Python area is split by user task into an SDK
overview, getting started, complete reference, execution model, indicators,
language/safety boundary, and compiler-checked examples. The compiler and engine remain
authoritative:
`services/python-runner/python_runner/compiler.py` defines accepted imports,
grammar, arity, ranges, and limits; `packages/proscript/src/index.ts` defines
bar timing, fill priority, costs, stops, and trade behavior. Documentation changes
must be reviewed against those two sources whenever either contract changes.
`BacktesterClient` exposes the general `/docs` hub through the existing workbench
secondary-link control next to the run action, and the Nextra navigation links
back to `/backtester`, making the route discoverable in both directions without
adding a new auth or API boundary.

The browser stores the source and current durable run id, polls compact
progress/results, and requests the separate closed-trade ledger only while the
Trades tab is active. Trade pages are capped at 100 rows, support symbol search,
and preserve target order plus each symbol's execution order. The browser never
receives every symbol's candles, derived series, or equity curve. Interactive
browsing never receives an unbounded result or trade collection. Terminal runs
with at least one processed symbol expose CSV and PDF controls; queued/running and
terminal zero-data runs do not, while cancelled, partial, and
failed-after-progress reports remain downloadable. A lightweight preflight on the
same route surfaces readiness or service errors before the browser starts the
download.

**Visual layer.** The route is the design system's first _page-level_ surface, so
`design/DESIGN.md § Workbench` (drawn in `design/gallery/components/workbench.html`,
`data-table.html`, `metrics.html`, `code-editor.html`) specifies the vocabulary it
consumes: one 48px
`command-bar` carrying brand, page title and the single filled accent action; a
`rail` whose controls are grouped into clusters split by `divider`; `data-table`
with a sticky first column that casts its own hairline; `metric-tile` with exactly
one `-primary` emphasis band per pane; `code-editor` for the source pane; and
`empty-state` / `error-banner` / `pager`.
`features/backtester/backtester.module.css` implements that spec and overrides
`features/strategy/components/StrategyLab.module.css` by import order — the shared module is
never edited, because `/`'s inline Strategy Lab loads it too. Three token groups
were promoted for this surface: `--positive-dense`/`--negative-dense`/`--warn-dense`
(ledger luminances that hold 4.5:1 at 11px on paper, aliasing the chart tones on
dark), `--scrim`, and the radius/spacing/elevation scales the app had never declared
even though `design/tokens.css` defined them.

The route also carries the design system's **workbench type density**
(`DESIGN.md § Typography, "Two densities"`). The dense tier has two settings: the
_canvas_ setting (10/11/12) that chart chrome is pixel-matched to TradingView with,
and the _workbench_ setting (12/13/14) for a page that is read rather than glanced
at — measured off TradingView's own screener and financials pages, where table cells
are 14/400, headers 14/700 sentence case and 11px appears only on chart axes. The
setting is applied by restating the three canvas `-size` tokens on the page root
(`.page` in `backtester.module.css`), so no individual rule knows which density it
is in, the chart at `/` is untouched, and the components borrowed from the inline
Strategy Lab re-type by inheritance without editing that shared module. Roles the
reading tier needed and the scale lacked — `--type-cell-label` (14/600),
`--type-mono-cell` (13/500), `--type-eyebrow-cap` (12/600 caps) — were promoted with
it. `/scanner` is still on the canvas setting.

`GET /backtests/:id/export/:format`, proxied by
`/api/backtester/runs/:id/export/:format`, streams reports end-to-end without
assembling them in browser or proxy memory. Terminal result/trade relations are
immutable, so the service reads deterministic 1,000-row keyset batches through the
shared pool and releases each database connection between batches; slow clients do
not reserve a pool connection. The stream verifies the expected symbol and stored
trade row counts so retention races or corrupt storage terminate the export rather
than silently producing a report labelled complete. Disconnect cancellation stops
further queries. Preflight keeps the normal bounded JSON-response timeout; the
actual file proxy bounds only the wait for upstream response headers and does not
impose an absolute deadline on a valid, backpressured transfer.

The CSV is the complete machine-readable artifact: one UTF-8 union-schema stream
whose `record_type` distinguishes run metadata, summary metrics, every symbol
result, and every stored closed trade. Metadata includes strategy hash, engine and
universe versions, run error, time bounds, and lifecycle timestamps. Untrusted text
is escaped and neutralized against spreadsheet formula execution even after
leading control whitespace; raw Unicode is preserved. Legacy summaries that
predate detailed trade persistence are labelled `unavailable_legacy` instead of
claiming an empty ledger. The printable landscape PDF embeds DejaVu fonts, includes
the same identifying metadata, summary, run error, trade-ledger count/status, and
every symbol result with repeated headers and page numbers. It intentionally does
not print potentially millions of trade rows and directs the reader to CSV for the
complete trade-level ledger.
Every run renders an always-visible operational tape directly below the execution
controls. Its Processed, Progress, Successful, and Failed values read from the
same polled durable run snapshot, remain visible on every results tab and after a
terminal state, and do not create a second backend or aggregation path.
One timeframe control serves both Selected and All scopes and preserves its value
while switching scope. The route exposes all 11 lake intervals and supplies
retention-aware recommended bar counts (`30m` 500, `8h` 900, `12h` 500, `1w`
520, `1M` 120; otherwise 1,000) until the trader manually edits the bar count.
An optional paired **From / Through** control freezes a UTC calendar window:
From is inclusive on candle timestamps and Through is inclusive to the trader but
stored as the following exclusive UTC midnight. Both fields are required together;
leaving both blank preserves the latest-N-bars workflow. Bars remains the
per-symbol maximum inside a chosen window, and requested dates stay distinct from
each result's actual cached history bounds.
The route root explicitly uses the shared light terminal token set and native
light color scheme by default. While mounted it also scopes the document canvas to
the light palette so short-height scrolling and elastic overscroll cannot reveal
the application's dark root background, then restores the prior document theme on
unmount. This ownership is route-local: it neither reads nor writes the chart
workspace's persisted light/dark theme preference. Route-local positive, negative,
and warning tones remain WCAG-AA readable in the 10px result ledger.

The authoritative v1 universe is the repository snapshot at
`services/market-data/symbols/us-stocks.txt`, produced from NASDAQ Trader's
cross-exchange `nasdaqtraded.txt`. It currently contains 12,690 deterministic,
Yahoo-normalized symbols, keeps ETFs and other compatible listed securities, and
therefore appears in product copy as **US-listed symbols**, not a common-stock-only
or point-in-time universe. The service hashes the validated snapshot into a stable
version; every full run must submit that exact version so membership cannot change
mid-run. This present-day membership necessarily carries survivorship bias.
The market-data build copies the snapshot into
`dist/services/market-data/symbols/`, matching the compiled module's
`import.meta.url`-relative lookup; local production starts and the runtime image
therefore consume the same build artifact.

Migration `infra/supabase/migrations/008_strategy_backtests.sql` adds durable
`strategy_backtest_runs`, ordered `strategy_backtest_targets`, and compact
`strategy_backtest_results`; migration
`009_strategy_backtests_all_timeframes.sql` removes the original full-run daily
constraint so both scopes use the lake's canonical 11-interval set. Migration
`010_strategy_backtest_date_windows.sql` adds nullable paired `start_time` /
`end_before` boundaries; legacy rows keep both null. `as_of` remains a separate,
server-frozen completion cutoff, so a Through date includes its full historical
calendar day without allowing unfinished candles from today. Migration
`011_strategy_backtest_trades.sql` adds `strategy_backtest_trades`, keyed by
`(run_id, symbol, trade_ordinal)`, with one compact JSONB engine payload per closed
trade and cascading ownership through the per-symbol result. Legacy runs have no
rows in this table and therefore expose an honest empty trade ledger. Migration
`014_strategy_backtest_python.sql` adds the non-null `strategy_language` identity
and nullable `lowered_strategy_source`, defaults historical and omitted-language
rows to `proscript`, and enforces the language allowlist, Python's selected-only
scope, and the one-source-versus-two-source shape described above. Migration
`015_strategy_backtest_large_bar_windows.sql` replaces the original 1,000-bar
database check with the ProScript runtime's existing 100,000-bar absolute ceiling;
the versioned constraint name lets readiness reject a service/schema mismatch. A
market-data-service worker atomically leases queued
or stale-running jobs, compiles the frozen ProScript source once, resumes by
skipping
idempotently persisted `(run_id, symbol)` rows, and writes each result plus all of
its trades in the same lease-fenced SQL statement before updating progress. The
service exposes those rows through bounded `GET /backtests/:id/trades` pages; the
Next app forwards them at `/api/backtester/runs/:id/trades`. Those pages accept
`sort` + `direction`, so clicking a Trades column header reorders the **whole**
ledger rather than the hundred rows already downloaded. `sort` must name one of
the eleven columns in `BACKTEST_TRADE_SORTS`, which maps each to a fixed SQL
expression (`symbol`/`trade_ordinal` are columns; the other nine are cast out of
the `trade` JSONB) — nothing else reaches an `order by`, and an unknown column is
a 400 rather than a silently unsorted page. Every ordering ends in
`target.ordinal, trade_ordinal`, making it a total order so equal values cannot
appear on two pages. The paging subquery still reads only the primary-key columns
unless a JSONB column is the sort key, so the default page costs what it always
did. Cancellation stops scheduling after the active symbol and preserves
completed rows. Cancellation recovery treats corrupt frozen
language/engine/source metadata as a bounded integrity failure for that row and
continues scanning later cancellations, so one poison record cannot starve the
recovery queue. A partial unique index permits only one queued/running full-US job
across service replicas. Redis is not used because production Redis persistence is
disabled. Selected admission uses a transaction-scoped PostgreSQL advisory lock and
defaults to eight queued/running jobs across replicas; excess requests receive 429,
and the app proxy preserves the service's `Retry-After` guidance.
Terminal runs default to 30-day retention and are deleted in bounded, hourly batches
with target/result/trade cascades.
Market-data readiness checks the durable table/column contract, the versioned
large-window constraint, and that the retired daily-only constraint is absent, so
a skipped/stale migration fails `/health` before a job can reach PostgreSQL as a
raw constraint error.

Full-universe runs support `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `8h`, `12h`,
`1d`, `1w`, and `1M`, remain capped at 100,000 bars per symbol, and are cache-only:
the worker reads `market_candles` directly and records missing/insufficient cached
history as a symbol failure instead of invoking request-time Yahoo/Alpaca gap-fill.
Legacy latest-N runs require 90% of the requested bar count. Date-window runs use
90% of the smaller requested cap and a deterministic scheduled US regular-session
estimate for the frozen window, including ordinary holidays, observed holidays,
early closes, Eastern DST, partial-today completion, and derived-hour bucket
alignment. The compact calendar is a scheduled-session heuristic and does not model
exceptional exchange closures. Short windows are therefore not compared with an
unrelated maximum-bar request. This estimate sets only a minimum total cached-row
admission floor: ProScript executes every completed provider candle already stored
in `market_candles`, including off-session rows. It neither filters or normalizes
sessions nor proves regular-session completeness. Provider/session composition can
vary across symbols—especially intraday—so aggregate comparisons may contain
different session mixes. Actual per-row bar counts and history bounds expose, but
cannot remove, that limitation. Intraday provider retention and completed cache
depth can also be materially shorter than daily/weekly history; insufficient rows
remain explicit symbol failures outside the aggregates.
For epoch-bucketed `4h`/`8h`/`12h` stock aggregates, the worker conservatively
waits one extra hourly-source-bar width, filters every row whose safe close exceeds
the frozen `asOf`, and reads two guard rows. This prevents a later-restated hourly
constituent from leaking past the cutoff while still delivering the requested
completed-bar depth.
Selected runs use the same durable path with at most 500 symbols. All inputs freeze
the universe version, strategy source/hash, timeframe, bar count, optional UTC
window, and `asOf` cutoff. A window is filtered before the trailing per-symbol Bars
cap, and ProScript receives no hidden pre-window warm-up rows, so it cannot create
trades before From. The UI and durable API admit up to 100,000, which is the engine's
absolute compatibility guard; it is intentionally not higher because execution
materializes per-bar series and equity arrays in worker memory. In date-window mode,
daily rows become safe at the next UTC
midnight, weekly rows at Saturday 00:00 UTC, and monthly rows at the next month
boundary; derived hourly aggregates retain the extra one-hour constituent guard.
Legacy null-window runs retain their original completion rules so an active durable
run cannot mix engine semantics across a deployment. Dated weekly/monthly reads
canonicalize and deduplicate provider rows by period before execution.
For current `proscript-v2` runs, `initial_capital` is one total USD portfolio
budget. The worker divides it by the frozen requested-target count and runs every
symbol with that equal slice; `position_size` is then applied inside the slice.
Failed, cancelled, or unprocessed slices remain idle cash with zero P&L. Aggregates
pool profit/loss and wins/trades from successful rows, report exact median symbol
return and worst single-symbol drawdown, and form a static equal-allocation model,
not a synchronized combined equity curve. Per-row bars and history bounds remain
visible because listings and cache coverage may differ.

#### External execution oracle

The engine has also been checked independently against
`kernc/backtesting.py==0.6.6` at tag commit
`9c2b8e1c99f3a860883222ba8d6d5b5cac3a932d`. The next upstream commit changes
shared-memory sizing only, so its broker and statistics behavior is identical to
current master as of that comparison. A disposable Python environment consumed
the exact same strictly ascending OHLCV bytes and UTC timestamps as ProScript.
With fixed whole-unit sizing, next-open market fills, explicit pre-final-bar exits,
and aligned commission, long and short fixtures matched on entry/exit bars and
times, prices, quantity, gross/net P&L, fees, holding duration, full per-bar equity,
normalized drawdown, final equity, return, trade count, and win rate. The same
contract held for a 15,000-daily-bar window from 1980-01-01 through 2021-01-24 and
a 100,000-hourly-bar window from 2000-01-01 through 2011-05-29 15:00 UTC. In every
case the reported window endpoints were the first and last supplied candles, and
each trade timestamp was exactly the timestamp at its reported bar index.

A stricter repeat over that 15,000-bar daily window produced 750 alternating
long/short trades. All 750 sides, entry/exit indexes, UTC timestamps, and holding
periods were exact. The largest absolute differences were `1.53e-8` units of
fractional quantity, `$3.53e-7` per-trade net P&L, and `$5.42e-5` across the full
15,000-point equity curve (`2.53e-9` relative); final equity was
`21381.94668696481` versus `21381.94663284001`. Return differed by `5.42e-7`
percentage points and P&L-normalized profit factor by `5.73e-9`. A separate
commission-bearing 12-trade audit, supplied the same per-entry fractional
quantities, reduced the maximum equity-curve difference to `5.82e-11` and final
equity difference to `2.91e-11`. These are floating-point/quantity-quantization
residue, not different fills or accounting outcomes.

The reference is an oracle, not a runtime dependency: its AGPL package, integer
sizing model, and several deliberate semantic differences do not define this
engine. ProScript sizes fractionally from balance and configured position percent;
the reference floors relative sizing to whole units. ProScript applies adverse
slippage at both entry and exit, while reference `spread` adjusts entry only.
ProScript closes an open position at the final close; the reference omits it by
default and its optional finalization follows next-open rules. ProScript exposure
uses the half-open interval `[entryBar, exitBar)`, while the reference includes the
exit bar. Reference max drawdown is negative rather than positive, and reference
profit factor is return-weighted while ProScript pools dollar P&L (an all-winning
sample is respectively `NaN` and JSON `null`). Comparisons must normalize those
definitions explicitly rather than treating their expected differences as engine
regressions.

#### Completed-results Overview contract

The advanced Overview is one canonical scorecard rather than a second progress
view. Its information order follows the questions made explicit by the pinned
`backtesting.py` report—outcome, benchmark/risk, trade quality, detail—without
copying that library's visuals or adopting metrics the durable result model does
not calculate. The emphasized Outcome band separates aggregate `Net profit` from
`Capital-weighted return` on the one frozen USD initial-capital budget and keeps
successful/failed symbol coverage beside them. The always-visible operational
tape still owns live Processed and Progress state; the terminal coverage in
Overview makes the saved result self-contained.

`Universe outcome & risk` is explicitly a per-symbol distribution. Overview owns
only `Profitable symbols`, exact `Median symbol return`, and `Worst single-symbol
drawdown`. The Symbols ledger owns the benchmark comparison and actual data
coverage for each row: `Bars used`, `Actual history (UTC)`, `Strategy return`,
`Buy & hold return`, `Excess vs buy & hold`, and `Max drawdown`.
Daily, weekly, and monthly history endpoints are date-only; intraday endpoints
include UTC time so bars and history remain distinguishable. Narrow layouts keep
both columns in the accessibility tree and scroll the ledger within its panel. No
aggregate buy-and-hold return, excess return, final/peak equity, exposure,
combined equity curve, portfolio drawdown, annualized return, volatility,
Sharpe/Sortino/Calmar, alpha/beta, SQN, or Kelly metric is implied. `Run & data
window` labels the UTC dates and bar count as requested bounds/cap; only Symbols
reports the actual history consumed by a security.

If every symbol fails, Overview keeps symbol coverage but marks net profit and
capital-weighted return unavailable, replaces distribution/trade/direction
sections with an all-failed explanation, and does not call a schema-v2 empty-set
summary "legacy." Directional P&L stays compact in the dense comparison while
its exact two-decimal value remains the accessible name and hover title.

All trade-quality aggregates pool closed trades from **successful symbols only**.
Failed symbols contribute to run status and keep their allocation as idle cash in
the capital-weighted-return denominator, but do not enter symbol or trade ratios.
End-of-data liquidations remain closed trades. A zero-P&L trade counts in Total trades, counts
as neither a winner nor a loser, and remains in the win-rate, average-return,
median-return, expectancy, holding-period, and side denominators. The scorecard
uses these definitions:

| Measure                         | Definition and scope                                                                                                                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Net profit                      | `sum(netPnl)` across all pooled trades, displayed in account currency.                                                                                                                                                 |
| Capital-weighted return         | `sum(netPnl) / initial_capital * 100`, where `initial_capital` is the full frozen USD budget and failed/unprocessed allocations remain cash.                                                                           |
| Total / winning / losing trades | Count every closed trade; winner means `netPnl > 0`, loser means `netPnl < 0`, and flat means `netPnl = 0`.                                                                                                            |
| Win rate                        | `winningTrades / totalTrades * 100`; flat trades therefore remain in the denominator.                                                                                                                                  |
| Average winner / loser          | `sum(positive netPnl) / winningTrades` and `sum(negative netPnl) / losingTrades`. The loser remains negative. Percentage details use the same subsets' arithmetic mean trade returns.                                  |
| Largest winner / loser          | Maximum positive and minimum negative `netPnl`; each percentage detail is the return of that same monetary-extreme trade, not a separately selected percentage extreme.                                                |
| Average return / trade          | Arithmetic mean of every pooled trade's net `returnPercent`.                                                                                                                                                           |
| Median return / trade           | Median of every pooled trade's net `returnPercent`, never a median of per-symbol medians. It is exact while the bounded sketch is uncompressed and visibly marked approximate (`≈`) once compression has occurred.     |
| P&L profit factor               | `grossProfit / grossLoss`, where gross profit is summed positive net P&L and gross loss is the absolute sum of negative net P&L. Positive profit with no loss is `∞`; no profit and no loss is unavailable.            |
| Expectancy / trade              | `sum(netPnl) / totalTrades`, equivalent to probability-weighted winner, loser, and flat outcomes; displayed in account currency.                                                                                       |
| Average R multiple              | Arithmetic mean of eligible trades' `netPnl / initialRiskAmount`; the eligible-trade count is shown because trades without valid initial risk are excluded.                                                            |
| Max consecutive wins / losses   | Maximum same-outcome run observed within any one symbol. Flat trades reset both counters, and independent symbol timelines are never concatenated.                                                                     |
| Average holding period          | Trade-weighted `sum(exitIndex - entryIndex) / totalTrades` in bars, with trade-weighted `sum(exitTime - entryTime) / totalTrades` wall-clock duration as secondary context.                                            |
| Long vs short performance       | Two disjoint partitions of the same pooled ledger, each showing trades, net P&L, win rate, average return/trade, and profit factor. Directional trade counts and net P&L must reconcile exactly to the overall values. |

Initial risk is frozen when the entry fills. It is quantity multiplied by the
adverse price distance from the fill to the tightest effective protective level
available at entry (`stop_loss`, `trailing_stop`, or whichever is tighter). The
protective unit uses the already-closed signal bar, preserving the existing
no-lookahead rule; later trailing-stop movement never rewrites initial risk. A
missing, non-finite, zero, or non-adverse distance makes the trade ineligible for
Average R instead of assigning it zero risk or zero R.

Trade medians use a deterministic, mergeable quantile sketch capped at 33
centroids. A small ledger stays exact; a larger per-symbol ledger or merged run
is compressed and carries an `estimated` flag through subsequent merges. The
flag drives the visible approximation marker. Centroids are aggregation internals:
they may remain in result JSONB while a run is resumable, are removed from every
finalized per-symbol metrics document in the same finalization transaction, and
are never exposed by result APIs. The terminal summary persists only the median
value and whether it is estimated.

ProScript metrics and durable summaries retain JSONB schema version 2, and the
existing tables and columns remain valid. The total-USD allocation changes durable
execution semantics, so new runs use `BACKTEST_ENGINE_VERSION = proscript-v2`.
The worker recognizes active `proscript-v1` jobs and resumes them with their
original independent per-symbol capital and successful-row return denominator;
this preserves already-written rows instead of mixing capital models. Completed
historical summaries remain unchanged, unsupported versions still fail safely, and
no SQL migration is required. Queued cancellations persist a terminal summary
immediately, and stale cancellation recovery rebuilds counters and the summary from
stored rows before removing internal sketches, so worker loss cannot bypass the
versioned capital denominator. A missing metrics version is legacy v1. If even one
successful row in a run lacks the complete v2 sufficient statistics,
v2-dependent return distribution, extrema, R, streak, holding-period, and
directional fields are unavailable (`null`, rendered `—`) rather than reported
as zero or as a misleading partial aggregate. Values derivable from v1 rows—Net
profit, trade/win/loss counts, win rate, P&L profit factor, average winner/loser
money, and expectancy / trade—remain readable, as do the existing per-symbol distribution
fields.

## Price Scale Settings

Price-scale width ownership is numeric: visible price ticks, the current formatted price, and an optional symbol badge determine the shared column width. Countdown subtext never widens the scale; its secondary font reduces only when necessary to keep the full time readable inside the price-driven badge.

Each standalone chart pane owns its price-scale behavior in `ChartPaneState` and persists it through `SavedChartPaneSnapshot`. The pane-local price-scale settings gear exposes a mutually exclusive TradingView-style mode group (`Regular`, `Percent`, `Indexed to 100`, and `Logarithmic`) above Auto, price-to-bar-ratio, `Scale price chart only`, and `Invert scale`. It also owns a normalized `PriceScaleAppearance` snapshot for the scale side, price-axis labels and lines, and label collision handling. Older saved layouts default the optional mode to Regular and hydrate the appearance layer with the current right-side/current-price defaults; unknown historical appearance keys are ignored during normalization.

Candles, price indicators, OHLC legends, and drawing anchors remain in raw price units. The main Canvas renderer transforms values only at its shared price-coordinate boundary: Regular is linear price, Percent is `(price / firstVisibleClose - 1) * 100`, Indexed to 100 is `price / firstVisibleClose * 100`, and Logarithmic uses `log10(price)` for geometry while formatting ticks as ordinary prices. Percent and Indexed modes take the close of the first candle rendered at the visible range's left edge, including a partially visible candle, so horizontal pan and zoom intentionally rebase them. Axis ticks, drawing price-axis labels, the live-price marker, and the crosshair price label use the active formatter; pointer and drawing interactions use the matching inverse transform so stored anchors remain raw. Pixel-derived Volume Footprint and TPO row steps are converted back to local raw-price deltas before their profile builders run, while Point & Figure sizes each X/O from adjacent transformed box prices. Session Volume Profile needs no such conversion: its rows are a fixed 24-way split of the session's own high-low in raw price, so mapping each row's bounds through the shared price transform gives unequal pixel heights in Logarithmic and Percent modes, which is what TradingView draws.  this keeps specialized styles visually consistent in every mode without changing their raw data contracts.

Automatic and manual vertical ranges plus locked price-to-bar ratios are expressed in the active mode's scale units. Changing mode clears a manual range and ratio lock before autoscaling, preventing a dollar range from being reinterpreted as percentage, index, or logarithmic units. Non-positive overlay values are excluded from logarithmic autoscale and break indicator paths/fills because they have no logarithmic coordinate; positive market candles remain authoritative. Symbol and timeframe changes retain the selected per-pane mode.

`Scale price chart only` changes automatic bounds only: visible candle highs/lows remain the source of the main price range while visible price-overlay indicator values are excluded. Indicators continue to render and manual price ranges are not rewritten. `Invert scale` reverses the main price pane's shared price-to-pixel transform; rendering, axis ticks, crosshair/drawing anchors, magnet snapping, drawing movement, wheel anchors, and vertical panning use the matching inverse transform. Oscillator panes keep their normal independent scale direction.

Moving the price scale mirrors the shared main/indicator canvas geometry, axis badges, tick alignment, crosshair labels, and main-pane price-scale hit testing. Plot-owned DOM legends move to the mirrored plot boundary so they do not occupy the left-axis strip, while the gear follows the selected side. Raw candle, indicator, and drawing values are unchanged. `Alt+I`, `Alt+P`, and `Alt+L` route through the same pane state as the menu's Invert, Percent, and Logarithmic actions.

The price-axis strip follows TradingView's measured canvas geometry. Its width is the widest active formatted label plus an 8px inset on each side, bounded by a 52px minimum and the existing desktop/compact maximums, so short-price symbols contract while longer values remain unclipped. Ordinary gray ticks and badge text align 8px from the outside edge (mirrored on a left scale); the measured width supplies the corresponding divider-side room for the widest value. The plot and axis are contiguous, and current-price, crosshair, and drawing badges span from the plot divider to the outside edge without a trailing white gutter. The main canvas, detached indicator canvases, plot geometry, time axes, and indicator hit testing all consume the same pane-derived measurement so their vertical dividers remain aligned. The animation loop caches the next measured width and applies one shared width to every canvas in a frame, avoiding an additional visible-history scan.

Right-axis price typography also follows the inspected TradingView canvas contract rather than the broader purple interface text palette. Ordinary price and indicator-scale ticks render at regular `400` weight with `#0F0F0F` in light mode and `#B8B8B8` in dark mode. The last-price value stays regular `400` and `#FFFFFF` on the shared TradingView bull/bear fills (`#089981` / `#f23645`) in both themes. ProCharting intentionally retains its prior readability sizing of 14px desktop and 13px compact; this parity rule changes color and emphasis only, not scale geometry or responsive sizing. The main canvas publishes the resolved tick and last-price tokens through `data-price-scale-*` diagnostics so Playwright and browser DevTools can verify the canvas-only styling.

The Labels and Lines flyouts expose only non-indicator values the current chart can derive: last price, the latest loaded candle close from an earlier UTC calendar day, visible-window high/low, countdown, and collision avoidance. Extended-hours and bid/ask rows remain focusable but `aria-disabled` with an unavailable-feed description because the candle providers do not supply those quotes. Axis labels are priority-laid out within the pane and truncated to the bounded measured axis width; lower-priority labels are omitted when every requested badge cannot fit without overlap. The moving crosshair badge owns the highest visual priority, so static badges intersecting its reserved axis slot are omitted while overlap avoidance is enabled.

Every boxed value on the price and time scales is one band — `drawAxisBadge` in
`features/chart/lib/painters/axis-badge.ts`, which replaced six near-duplicate
`fillRect` + `fillText` pairs across `painters/chrome.ts` and `ChartWorkspace.tsx`.
The band is `AXIS_BADGE_HEIGHT` 22px in every role, spanning the full measured scale
width flush to the outer edge with the existing 8px inset. The live-price badge used
to be the one outlier at 30px (38px with the countdown); it is now 22px like the
crosshair, drawing, symbol, previous-close and high/low badges it sits beside, and the
countdown variant is `AXIS_BADGE_TALL_HEIGHT` 36px — a 22px value row plus a 14px timer
row at 11px/84%.

The value is centred on its own ink rather than on a per-call baseline offset. The old
`label.top + Math.min(18, label.height - 7)` landed the digits ~2px above the band's
centre, and the band's centre is exactly where the dashed last-price line enters it, so
the line appeared to pass under the digits it labels. `textBaseline: 'middle'` alone
still reads ~0.8px high because it centres the em box, which carries descender room a
line of digits never uses; the painter therefore offsets by half the measured digit
height. That measurement comes from a constant reference glyph and not from the value,
because `78,790.95` has a comma below the baseline and `78790` does not — measuring the
real string would bounce the price up and down as it ticks. It is cached per resolved
font string, but only once `document.fonts.status` is `loaded`, since the cache key does
not change when the webfont swaps in over the fallback face.

Ticks are omitted under badges rather than overprinted. `drawPriceAxisLabels` paints
before `drawAxisFrameAndTicks` and both align to the same outer inset, so a tick whose y
fell inside a badge printed its `PRICE_SCALE_TEXT_COLORS` digits directly onto the
badge's white ones — intermittently, as price drifted against the tick grid (measured at
746 overprinted pixels in one frame). `drawPriceAxisLabels` now returns the bands it
painted and `drawAxisFrameAndTicks` takes them as a second argument, the same shape as
`drawReplayMarks(chromeEnv, activeReplay)`, skipping any tick they cover. The crosshair
badge needs no entry: it paints after the ticks and covers them itself.

`layoutPriceAxisLabels` gained an optional `anchorOffset` — the distance from a badge's
top to the point that lands on `targetY`. It defaults to half the height, and the
countdown badge passes half the *value row* instead, so the price stays on the line and
the timer hangs below rather than the block centring and pushing the price off it. The
badge geometry is published as `data-price-scale-badge-height`,
`data-price-scale-last-price-height`, `data-price-scale-last-price-top` and
`data-price-scale-axis-font-size` so parity is assertable from the DOM.

### The last-price line is colour- and thickness-adjustable

`PriceScaleAppearance` carries `lastPriceLineColor: string | null` and
`lastPriceLineWidth: number` beside the existing `showLastPriceLine` toggle, so the
dotted rule at the last trade answers all three of TradingView's adjustments — on/off,
colour, thickness — per pane. `null` colour means "follow the candle", which is the
shipped default and keeps the line on `palette.green` / `palette.red` by the last bar's
own direction. A custom colour claims the line only: the price-axis badge stays on the
bull/bear pair, because a badge that stopped reporting direction costs more than the
override buys.

Two details in `drawPriceReferenceLines` make the thickness real rather than nominal.
The dash is `[w * 1.5, w * 3]` instead of a fixed `[1.5, 3]` — identical at the 1px
default, and still dots rather than dashes at 4px, where a fixed gap would collide with
the crosshair's dashed grammar. And the stroke is snapped to the pixel grid the way
`drawChartGrid` already snaps: odd widths at `round(y) + 0.5`, even widths at
`round(y)`. Without the snap a 1px stroke at a raw fractional `y` spreads over two
device rows at half intensity and reads the same as 2px, which makes the setting look
inert. Measured on the shipped canvas at dpr 2: 1px lights exactly 2 device rows, 2px
lights 4, 4px lights 8, every row at full intensity.

The dialog rows live in the existing `Scales and lines` tab under the `Price line`
checkbox and disable with it (and with the all-panes master) rather than disappearing,
each naming the switch that would bring it back through `aria-describedby`. The colour
well is never disabled by its own mode select: picking a colour flips the select to
`Custom`, and `Follow candle` is the way back. `LAST_PRICE_LINE_WIDTHS` in
`features/chart/data/price-scale-options.ts` is the single ladder both the dialog and
`createPriceScaleAppearance`'s clamp read, so an out-of-range persisted width falls back
to 1 instead of reaching `ctx.lineWidth` and erasing the line.

Price-overlay indicators never create price-scale badges. Their latest values remain in the chart legend, while their strokes, fills, visibility, settings, and automatic-range contribution remain unchanged. This invariant is enforced once in the main price-axis renderer for every built-in and custom indicator, rather than through per-indicator or per-line exceptions.

`Countdown to bar close` defaults **off**, matching TradingView. The timer is drawn as a subtext line under the last-price badge, growing it from 22px to 36px; leaving it on by default put an unexplained `H:MM:SS` on the price line. Because `createSavedPaneSnapshot` persists the whole `priceScaleAppearance`, every layout saved under the old default carries `showCountdown: true` and would keep drawing the timer regardless — so `stripLegacySavedCountdownPreference()` deletes that key from stored layouts once, guarded by `procharting.migrations.countdownDefaultOff`, letting those panes fall back to the current default. The migration never runs twice, so a deliberate re-enable saved afterwards persists normally. The migration runs against `localStorage`, which every layout passes through — a signed-in account copy is merged into that same store on load, so it is still complete coverage.

The legacy saved `ChartSettingsState.showCurrentPriceLine` value remains the all-pane master gate for the current-price label and line. Pane-level last-price label/line switches refine that gate and are synchronized into the existing Settings dialog's `Scales and lines` tab. When the master is off, the dependent label, line, and countdown controls stay checked according to their saved pane intent but become disabled with an accessible explanation. `More settings…` deliberately opens this presentation-only tab for signed-out users even though the top account-level Settings entry remains gated; the route changes only chart appearance and does not expose account data or account tools. This preserves older user intent instead of reviving a globally disabled current-price display during migration.

Price-scale menus are portaled to the chart root and positioned against the trigger and viewport instead of remaining inside an overflow-clipped pane. The main menu and flyouts choose an available side, scroll within the visible area below the command bar, and expose a compact Back action when the flyout cannot sit beside its parent. Tabbing away closes the floating layer, while Arrow/Home/End navigation operates only on visible rows.

Crosshair movement and canvas focus do not create DOM controls beside the price line. Price-scale overlays are limited to canvas-rendered labels and lines plus the settings gear; horizontal lines remain available through the drawing toolbar's normal drawing lifecycle.

## Chart Pane Stack Controls

Each standalone chart cell models its visible price/oscillator stack by stable row id rather than DOM position. `price` is the fixed main-row id and oscillator ids remain the ids of their `ActiveIndicator` records. `ChartWorkspace` derives the visual order from the complete oscillator list plus a transient price-row insertion index, then filters hidden oscillators without losing their position. Rows and their divider handles use CSS `order`; saved pane percentages remain keyed to the same row ids while rendering, and `orderPaneStackSizes` defensively applies a visual order only when it contains the exact same id set once each. Crossing two indicators still uses the existing indicator-order mutation, while crossing the price row changes only its transient insertion index.

Pane move, delete, collapse/restore, and maximize/restore controls live in `features/chart/components/pane-controls.tsx`. Legal move arrows are derived from visual position; the price row never exposes Delete or Collapse. Collapse is a fixed 32px indicator header and maximize assigns the whole stack to one row while zeroing other tracks and gaps. The bottom time axis follows the maximized row or the last expanded visible row, and divider drags resolve their two visually adjacent row ids instead of relying on array indexes. Bottom-anchored navigation, its hover trigger, and the price-scale entry are offset by the exact collapsed-row-and-gap tail below that owner; otherwise their transparent 72px trigger covers the collapsed headers and prevents `:hover` from exposing Restore. The shared maximized Restore control uses the canonical `--text-strong` background against its `--surface-0` glyph so price and indicator panes retain visible contrast in either theme.

Price-row order, collapsed oscillator rows, and the maximized row persist in each pane's `paneStackState`. Like pane percentages, the record is positional: it stores the price insertion index, oscillator indexes, and either `price`, an oscillator index, or `null`, because indicator instance ids are regenerated on restore. `createSavedPaneStackState` and `restoreSavedPaneStackState` sanitize that boundary against the restored indicator list; invalid indexes drop, duplicates collapse, and maximize wins over a contradictory collapsed flag. Collapse/maximize/price-row moves use the same post-render commit token as divider resizing so the saved-layout writer observes committed React state. Applying a template intentionally clears the chrome and commits that reset.

Plain pane double-click toggles maximize and Command-double-click toggles indicator collapse. Control clicks, active drawing/eraser/zoom tools, drawing hits, and a replay start-point pick suppress the row-level double-click action so one gesture cannot trigger two chart modes. Entering collapse or maximize closes drawing selection/editor/drag UI for surfaces that are becoming unavailable without deleting their drawings; deleting an indicator still removes the indicator-owned drawings. Hidden or collapsed canvases are skipped by the animation loop, stale indicator bounds are discarded, and legends render only for rows that are actually expanded and visible.

## Time-Axis Label Hierarchy

The standalone chart app creates its timeline ticks in
`app/procharts/features/chart/components/chart-workspace.tsx` and renders them onto the main price
canvas or the final indicator pane's shared bottom axis. Each tick carries a
calendar-aware emphasis level: year labels at annual/January boundaries and
month labels at the first displayed day of a month. Both canvas paths render
those boundary labels with the existing brighter axis color and semibold font;
ordinary ticks retain the default axis treatment. Tick selection, label text,
spacing, grid lines, and viewport behavior remain unchanged.

## Ratio Expression OHLC Addendum

TradingView-style ratio expressions use matching-field ratios (`open/open`, `high/high`, `low/low`, `close/close`) normalized into a valid candle range. They intentionally do not use cross-extreme bounds such as numerator low divided by denominator high.

## Mixed Crypto Stock Expression Note

Ratio expression parsing accepts user-friendly mixed legs such as `BTC/AAPL` by resolving common crypto asset shorthands to Binance spot USDT pairs and equity-looking bare tickers (any length, including 1–2 character tickers such as `MU`, `F`, or `T`) to the Yahoo-backed stock route. Explicit TradingView-style stock exchanges such as `NASDAQ:AAPL` and `NYSE:TSLA` also map to internal `STOCK:` symbols, and Yahoo index legs work via `INDEX:^GSPC` or a bare `^GSPC`. Bar alignment depends on timeframe: crypto-only expressions intersect exact timestamps; expressions with a Yahoo leg align daily-or-longer bars by UTC calendar date (Binance daily candles at midnight vs Yahoo session-timestamped daily candles) and forward-fill intraday bars, taking the latest denominator bar at or before each numerator bar within one timeframe step so `:30`-offset stock bars still match `:00` crypto bars while weekend/holiday gaps stay gaps. The rendered ratio candle keeps the numerator candle timestamp.

## Recent Ratio Expression Chart Note

Standalone chart app supports TradingView-style two-leg ratio symbols typed into Symbol search, for example `BINANCE:ETHUSDT/BINANCE:SOLUSDT`. This is an app-local synthetic chart path in `app/procharts/features/chart/components/chart-workspace.tsx` backed by pure helpers in `app/procharts/lib/symbolExpressions.ts`. Expression legs normalize `BINANCE:` to the existing Binance spot route and preserve existing internal venue prefixes for Bybit, Binance futures, Binance COIN-M, and Bybit futures/inverse. Initial history loads fetch both legs through the existing same-origin candle routes, intersect candles by timestamp, and render derived OHLC ratio candles. Synthetic ratio volume is zero because no real traded volume exists for the expression. Expression panes use internal `expression` venue classification so single-instrument quote, asset-details, WebSocket stream, and older-history backfill paths do not treat the expression as a real exchange symbol. No server route, provider credential, `.env`, saved-layout schema, or lower-level renderer package changed.

## Asset Detail Standards

The standalone chart app models right-widget instrument metadata with the
typed stock, crypto spot, and futures standards in
`app/procharts/lib/assetDetails.ts`. That module owns asset-type
classification, the ordered fields promised for each type, display labels,
and value formats. Venue is authoritative: Yahoo-backed symbols are stocks,
Binance/Bybit spot symbols are crypto, and Binance USD-M/Coin-M plus Bybit
linear/inverse symbols are futures. Crypto futures remain searchable under
both the Futures and Crypto tabs, but their details are contract details and
are never labeled as spot.

`ASSET_DETAILS_VENUES` in the same module lists the venues the route has a
provider for: stocks, Binance/Bybit spot and the four crypto futures venues. The
route rejects every other venue with 400, and the client uses the same set twice:
the details effect in `chart-workspace.tsx` sends no request (and clears its
loading flag) for any other venue, and `watchlist-page.tsx` draws the key-stats
band only for these venues. Forex, commodities and bonds are Yahoo-charted and
typed `stock` for their Day high/low labels, but no provider serves their stats.
Before the shared set they polled `/api/asset-details` every 60s for a 400 and
rendered `Stock key stats` full of em dashes. Indices, market breadth and ratio
expressions have no provider either and show only `Market data`.

`app/procharts/app/api/asset-details/route.ts` is the same-origin
provider boundary and owns upstream requests plus response caching. Its
testable normalizers live in `app/procharts/lib/assetDetailsProviders.ts`;
they convert Finnhub stock profile/basic
metrics (including Finnhub's million-unit market cap and share counts),
CoinGecko market/tokenomics data, and Binance/Bybit derivative ticker and
contract payloads into the shared `AssetDetails` shape. Yahoo chart metadata is fetched in the
same parallel batch and is authoritative for the listing currency because Yahoo also supplies the
rendered price. Finnhub fundamentals are retained only when the profile ticker and any populated
metric response symbol both match the requested Yahoo symbol through the shared class-share-aware
matcher, and the listing currencies match exactly. This rejects both cross-market collisions such
as `SKHY`/`000660.KS` and same-currency share-class collisions such as `BRK-B`/`BRK.A`; dot/dash
aliases for the same class remain equivalent. The route's symbol pattern
accepts Yahoo's dash class form, which is what the chart sends for
`STOCK:BF-B`; before 2026-09-27 it had no `-`, so every dash-class stock got `400` and an all-em-dash
key-stats table. The symbol reaches Finnhub unchanged: Finnhub answers the dash and dot forms
identically and echoes the dot form (`BF-B` -> `BF.B`), which the matcher accepts. For some issuers
Finnhub keeps one listing and resolves every class to it (`BRK-B` -> `BRK.A`, `LEN-B` -> `LEN`,
`HEI-A` -> `HEI`, measured 2026-09-27), so those symbols now get `200` with empty `fields` from the
guard above. That is intended: the Class A figures are not the Class B chart's. Dash keys were never
written before the pattern change, so the cache version did not move. The pattern also admits
`\p{Lo}` under the `u` flag for Binance's CJK listings:
six spot pairs on bases `币安人生` and `牛来`, and five USD-M perpetuals (`哈基米USDT`, `币安人生USDT`,
`我踏马来了USDT`, `牛来USDT`, `龙虾USDT`), which got `400` before 2026-09-27. `Lo` letters are
caseless, so `.toUpperCase()` still folds every accepted string (`牛来usdt` -> `牛来USDT`); `\p{L}`
would admit 777 lowercase letters it cannot fold. Both providers take the symbols as they are,
measured 2026-09-27: CoinGecko lists `币安人生` and `牛来` under those symbols (ids `bianrensheng`,
`niu-lai`, one coin each, prices within 0.1% of Binance's), and fapi answers the percent-encoded
symbol from `ticker/24hr`, `premiumIndex` and `openInterest`, with `exchangeInfo` carrying the same
string the normalizer matches. The candle and quote routes and the chart's `?symbol=` deep link
admit them the same way (see "Binance's CJK listings on the crypto routes" below). If Yahoo rejects the lookup or omits the listing
currency, the route fails closed: it serves an already cached canonical result when available and
otherwise returns `502` instead of trusting Finnhub alone. Currency identifiers remain
case-sensitive so quote subunits such as Yahoo's `GBp` are never treated as equivalent to `GBP`.
One Yahoo daily request over `ASSET_PERFORMANCE_LOOKBACK_MS` (1826 + 14 days) supplies both the
listing currency and the performance tiles; valid listing metadata still resolves the currency when
the window contains no candles, and the performance block is then omitted. Stock data is cached
for 15 minutes, crypto tokenomics for 60 seconds, and futures metadata for 15
seconds; a stale cached value is returned on a transient upstream failure.
The server-side in-memory and Redis asset-details keys carry an explicit version so a deployment
does not reuse entries normalized under older provider-identity rules; shared HTTP caching remains
bounded by the advertised TTL.
Binance COIN-M symbols contain an underscore (`BTCUSD_PERP`; the chart lists only COIN-M
perpetuals), and the pattern had none, so every COIN-M details request got `400` and the panel
got no contract details until 2026-09-28. The pattern is now
`^[A-Z0-9\p{Lo}][A-Z0-9\p{Lo}._-]{0,29}$`. `_` is in the continuation class only, so `_PERP` is
rejected like `-B` and `.B`. No COIN-M key was ever written, so the cache version did not move. dapi
answers `ticker/24hr` and `premiumIndex` for one symbol with a one-element array, and the
normalizer unwraps both. The COIN-M funding rate, next funding time and mark price come from the
unwrapped `premiumIndex`.
Futures details are labelled with `currency`, except `priceCurrency`-format fields (the minimum
tick), which use `priceCurrency`, the contract's quote coin (Bybit `quoteCoin`, Binance
`quoteAsset`). `currency` is the settlement asset on every venue except Binance COIN-M, where it is
the quote asset (USD). The COIN-M normalizer computes volume as `baseVolume` times the mark price and
open interest as contracts times the contract size (100 USD for `BTCUSD_PERP`), so both are USD
notional, and the contract size is quoted in USD. The `Settlement asset` row still reads BTC. Bybit
inverse keeps the settle coin because Bybit reports `turnover24h` and `openInterestValue` in BTC:
Bybit BTCUSD shows volume and open interest in BTC with a `0.10 USD` tick, while Binance
`BTCUSD_PERP` shows all of them in USD. Each label follows how its number is produced, so the two
inverse venues are not meant to match. A contract with an expiry gets no funding rate, because
Binance reports `lastFundingRate` as `0` for delivery contracts. This has no visible effect today:
the Binance catalogs list only perpetuals, and Bybit already sends an empty `fundingRate` for dated
contracts (measured 2026-09-28). Stocks and spot crypto set no `priceCurrency`, so their prices keep
`currency`.
Missing provider fields remain absent and render as an em dash rather than an
estimate. The browser treats these details as supplementary, so metadata
failure does not interrupt candles, streaming, watchlist quotes, or chart
interaction.

**Performance / Returns tiles.** For the `stocks` venue the route adds `details.performance =
{ kind, price, total }` (its own field, not `fields`, which renders as the key-stats table). The
Yahoo read above is shared by two consumers: the currency still fails the route closed, while
`computeAssetPerformance` (`lib/asset-performance.ts`) degrades on its own and the field is omitted
when there are no usable bars. `price` reproduces TradingView's `Perf.*` (verified against its
scanner on 757 cases across eight markets): `last close / open(anchor) − 1`, on exchange-local
session dates
(`meta.exchangeTimezoneName`, integer day numbers, never ms, because Yahoo's session-open stamps
move by an hour across DST). With L the last bar's date, 1W/1M/3M/6M/1Y/3Y anchor on the last bar
on or before L − 7/30/90/180/365/1095 days; 5Y on the first bar on or after L − 1826 (the US
majority and the SOXX tile in the user's recording; TradingView is not consistent here); YTD on
the first bar of L's year. A listing younger than the window reports since-inception, and a
single-bar history gives nulls except YTD, both as TradingView does. The numerator is Yahoo's
`meta.regularMarketPrice`, as TradingView divides by its last price. When `regularMarketTime` falls
on the last bar's session it replaces that bar's close (Yahoo can round the close: CHIP 25.39 against
25.395 moved every tile by 0.02). When it falls on a later session, whose row Yahoo leaves
null-filled while it trades, it becomes a new last bar with no open: L moves to its date, and YTD on
the year's first session reads as missing rather than guessed. A price older than the last bar, or
not a positive finite number, is ignored and the last close stands. It is still served behind the
15-minute cache, so the tiles are not live. The kind follows TradingView's
classification, not Yahoo's: `getTradingViewPerformanceKind(type, typespecs)` mirrors the widget's
`isEtf` (`fund` with `etf` or `mutual`, `stock` with `fund` and `etf`, `structured` with `etn` →
`returns`; everything else, closed-end funds and unit trusts included → `performance`), from the
directory row described under the symbol directory below. Yahoo's `meta.instrumentType`
(`ETF`/`MUTUALFUND`) decides only when the directory has no row, the lookup failed, the scanner
predates the type fields, or the row's typespecs are not written yet (`null`); Yahoo alone
mislabels about 4% of TradingView's ETFs as `EQUITY` and the OTC stock MRWAS as `MUTUALFUND`.
`total` exists only for `returns`: TradingView's `nav_total_return.*`, a NAV series with
distributions reinvested that no candle series can reproduce, relayed by the same directory row.
The scanner's Perf filter columns (`services/scanner/src/metrics.ts` `performanceOver`, #521) use
the same open anchor on exchange dates, duplicated there; they differ in using the last daily close,
in having no 3Y/5Y, and in returning null rather than since-inception for a listing younger than the
window.

Price precision is per instrument, not per magnitude. `getPriceDecimals(symbol, value)`
derives a symbol's decimals from the values its feed delivers — exchanges send prices
already aligned to the instrument's tick size — and remembers the maximum seen per
symbol so a tick that lands round cannot flicker the display narrower. This replaced a
magnitude bucket (`>= 1` meant 2 decimals) that rendered XRP's `1.0802` as `1.08`,
LINK's `8.276` as `8.28` and DOGE's `0.07011` as `0.0701`: those rows changed only when
a move crossed a whole cent, so live prices looked frozen. Deriving from the data rather
than a tick-size endpoint keeps one rule across the crypto and equity venues. The three
non-equity Yahoo venues are the deliberate exception: forex, commodities and bonds declare
their tick in the seed catalog and `getPriceDecimals` returns it directly, because their
precision is known up front and learning gets it wrong in both directions — Yahoo serialises
float32, so `EURUSD=X` arrives as `1.1654876470565796` and would learn six decimals, while
`1.3534` would learn four. A learned value also cannot pad, and TradingView shows `1.35340`.
`isEquityVenue` exists to keep the regulated-equity cap ($0.01 tick) off those venues while
`isYahooFinanceVenue` continues to select the lake/SSE transport for all five. The same value feeds
the price axis, the last-price badge, the crosshair, drawing labels, the OHLC legend,
the buy/sell buttons and every watchlist cell, so no two surfaces can disagree — and the
axis width is measured with it, so wider labels are not clipped.

Two feed traits would otherwise defeat that derivation, so both are handled where the
decimals are counted. Yahoo serialises its candles as float32, so NVDA's `190.01` arrives
as `190.00999450683594`; every value is therefore re-read at float32's ~7 significant
digits before its digits are counted, which drops that tail (and float64 artefacts such as
`1857.2299999999999`) instead of mistaking it for precision. And equities are the one
venue whose precision is not learned: they trade on a regulated tick — $0.01 at or above
$1, $0.0001 below it — yet odd-lot and price-improved prints arrive finer than it (Alpaca
sends NVDA closes like `211.105`), so `stocks`/`indices` symbols cap the learned value the
way TradingView's per-symbol pricescale does. Crypto venues stay uncapped: they send
prices as exact decimal strings, and the learned maximum is what keeps XRP at `1.0802`.

Quotes are venue-routed. `/api/crypto/quotes?venue=&symbols=` is the single quote
endpoint for all six crypto venues: Binance spot takes an explicit symbol list, Binance
futures/COIN-M and all three Bybit categories only serve one symbol or the whole book,
so those fetch the book once and filter behind the same 4s cache. Bybit's fraction
`price24hPcnt` and `prevPrice24h` are normalised into the Binance `priceChange` /
`priceChangePercent` shape. The browser groups the **active watchlist's** symbols (plus
the charted one) by venue and polls each group independently, so one venue failing
cannot blank the others. Previously the watchlist fetched a hardcoded Binance-spot list,
which meant user-added symbols and every non-spot venue — Binance futures, COIN-M, all
Bybit categories — had no refresh source at all and sat frozen at their first value;
the `/tickers` routes could not fill that role because they are exchangeInfo symbol
catalogs, not prices. `resolveWatchlistQuote` additionally falls back to the streamed
price for a charted symbol that has no quote yet, so a chart is never paired with an em
dash.

Watchlist rows and the details block poll `/api/binance/ticker24` every 5s behind
a 4s server cache, so their quote can trail the chart by ~9s — while the price
line draws the kline socket's `latestCandle.close` on every trade. That let one
symbol show two different prices in a single viewport. `resolveWatchlistQuote()`
closes the gap: `liveLastBySymbol` maps each charted pane's symbol to the exact
close the price line uses, and any watchlist quote for a charted symbol is served
with that `last`, with `change`/`changePercent` recomputed against the 24h open
(`polledLast - polledChange`) so the change column stays consistent. Symbols that
are not on a chart keep the untouched polled quote — nothing on screen contradicts
them, so they do not justify extra sockets.

### Live Chart Browser Title

The chart route's browser-tab title is client-owned by `ChartWorkspace`. It derives one
primitive title string from the active symbol plus `resolveWatchlistQuote()`, so the price
matches the newest streamed candle while the signed percentage remains anchored to the
provider's daily/24-hour quote baseline. `features/chart/lib/document-title.ts` removes
internal venue prefixes, reuses the chart's tick-precision rules, and formats rising,
falling, and flat moves as `▲ +1.24%`, `▼ -1.24%`, and `• 0.00%`; incomplete quote data
degrades to ticker and price rather than inventing a daily move.

Because the title is page-level UI, the existing selected-symbol poll now remains active
for the lifetime of every real chart instrument, independent of whether the watchlist
widget is open. Yahoo-backed stocks/indices use `/api/stocks/snapshots`; all six crypto
venues use the normalized `/api/crypto/quotes` boundary. Synthetic expressions have no
single-instrument quote and therefore keep the ticker/price fallback. The title effect
depends only on the derived string and restores the route metadata title when the
workspace unmounts; no duplicate React state, saved-layout field, or server endpoint is
introduced.

The right widget's shared market block continues to show live price/change,
session status, and day/24h range. Its second block is selected from the typed
standard: stock fundamentals, crypto market/tokenomics values, or futures
contract/derivatives values. The current `futures` implementation covers the
app's crypto contracts; the same schema has optional contract size and expiry
fields so a later traditional-futures provider can use it without changing the
panel contract. This boundary does not affect saved layouts, Supabase, auth,
renderer packages, or `.env`; it only reuses the existing server-side Finnhub
key when stock fundamentals are requested.

## Shared API Cache

`app/procharts/lib/redis-cache.ts` owns the app's optional shared
Redis JSON-cache boundary. It reads only the server-side `REDIS_URL`, prefixes
keys with `procharting:v1:`, and gives each key a Redis expiry. Connection,
read, serialization, and write failures are treated as cache misses, so Redis
does not become an availability dependency for the chart app.

Existing route-local caches remain the L1 cache and stale fallback. The Redis
L2 cache shares the same TTLs for Binance/Bybit instrument catalogs, asset
details, Finnhub profiles, Yahoo stock search, Binance 24-hour ticker batches,
and Yahoo stock snapshots. `/api/stocks/events` (VWAP's corporate event dates) keeps its
Yahoo and SEC lists there too, with its own freshness and stale window; see the VWAP section at
the top of this file. Historical candle, live quote-stream/SSE, admin,
auth, user-tracking, and request-specific endpoints intentionally do not use
Redis because their data is live, private, or request-bound.

The in-process L1 `Map`s are bounded through `setBoundedCacheEntry`
(`lib/redis-cache.ts`), which evicts in insertion order. Several are keyed by
caller-controlled strings — the crypto quotes key is the entire requested symbol
list — so without a cap the key space, and the process's memory, grew without
limit.

`app/api/stocks/stream` is an exception to the "live data is not cached" rule
above. It polls Yahoo every 15s _per SSE connection per symbol_, so upstream load
scaled with the number of viewers rather than the number of symbols. It now
shares a short-TTL in-process cache that also holds the in-flight promise, so
concurrent pollers coalesce onto one request instead of stampeding. The cached
value is the chart response only; each caller still derives its session quote
from its own clock.

Root Docker Compose runs a private, non-persistent `redis:7-alpine` service
and provides `redis://redis:6379` to the app by default. VM and managed
deployments opt in through the private `REDIS_URL` runtime value; it must never
be a browser-exposed `NEXT_PUBLIC_` variable.

## Unified Multi-Asset Scanner

The standalone app exposes a dedicated `/scanner` workbench from the existing
`rail-screener` widget-bar control. The scanner is intentionally separate from
the chart canvas so its dense, sortable result table, filters, continuous loading, and
saved presets do not add state or rendering work to chart panes. Stocks are the
default selected asset group; users can combine stocks, indices, spot crypto,
and perpetual crypto futures in one query. Selecting a row returns to `/` with
the existing internal symbol id in the `symbol` query parameter, and the chart
applies that symbol to the first pane after saved-layout hydration. Provider
prefixes therefore remain owned by the chart's established routing model.

The scanner client keeps state, effects, auth/session coordination, preset persistence,
filter editing, abort/reset, and pagination orchestration in
`features/scanner/components/ScannerClient.tsx`. Stateless header, notice, view-bar, and
result-table rendering lives beside it as focused components. Static labels, filter
catalogs, table views, preset definitions, and pure display helpers live in
`features/scanner/lib/scanner-config.ts`; filter migration/search-param helpers live in
`features/scanner/lib/scanner-client.ts`; and browser request/export transport lives in
`features/scanner/services/scanner-client-service.ts`. Dynamic earnings-date presets
remain lazy and are calculated only when their filter editor requests them.

Manual numeric inputs follow the same metadata boundary. `scanner-config.ts` keeps the neutral
`Enter value` prompt and supplies a trailing field-specific unit or scale: percentages use `%`,
USD-denominated market/price/technical values use `USD`, quantities identify units or shares,
ratios use `x`, RSI/ADX show `0–100`, and analyst rating shows `1–5`. The technical-indicator map is
exhaustive at the `ScannerIndicatorField` type boundary, so adding an indicator requires an explicit
unit decision. Contextual input help follows a separate allowlist: the K/M/B/T compact-number hint is
shown only for traded/financial totals, share counts, and employee counts, never merely because a
field is numeric. These labels and hints are presentational; raw values, accessible input names,
filter serialization, provider requests, and numeric parsing remain unchanged.

Index selection is an isolated boundary: `ScannerIndexSelector.tsx` owns the
TradingView-style picker, while `lib/scannerIndexes.ts` owns the ordered canonical
`exchange:symbol` catalog, labels, type guard, and optional logo paths. Genuine
TradingView source marks are vendored under `public/scanner-indexes` and served locally,
so the selector does not depend on the upstream logo host at runtime. Saved-filter
migration de-duplicates index ids and drops unknown or retired catalog entries while
keeping the rest of an older preset usable.

`app/procharts/app/api/scanner/route.ts` is the browser's paginated scanner-data
boundary. It parses the legacy price, daily/24-hour change, and traded-value
ranges plus a validated structured filter list, server-side sort, and pagination,
loads only the selected asset groups, and returns normalized `ScannerRow` values.

Stocks and indices come from the **scanner engine** (`services/scanner`, below), which answers
from the market-data lake's precomputed snapshot. No scan request reaches a third party. Crypto
still loads directly in `lib/scannerProviders.ts` — Binance 24-hour ticker plus exchange-info
payloads for spot/USD-M/COIN-M, and Bybit ticker plus instrument payloads for spot/linear/inverse —
because those groups always read the exchanges directly, never TradingView, and the lake
deliberately does not hold their candles. A stock or index row's chart id is its lake key as stored
(`STOCK:BRK.B`, `STOCK:AAC.U`, `STOCK:F5SIE.DE`), so the chart opens the series the row was scanned
from. Until 2026-09-28 it was the key with every `.` turned into `-`. That opened `AAC-U` and
`F5SIE-DE`, which Yahoo does not serve, and gave the separate `BRK.B` and `BRK-B` rows one id, so
the client's load-more dedupe could drop one of them. A failed provider or asset group is reported as a warning while
successful groups remain usable, and the engine's own message is preserved rather than flattened
into "temporarily unavailable", because "the snapshot does not maintain `RSI|5`" is actionable and
the generic text is not. Five-second crypto caches use the existing resilient Redis L2 helper with a
process-local stale fallback; the query-specific response remains private and uncached.

`lib/scannerServer.ts` remains the single server query executor. It asks the engine for every
matching lake row rather than a page (`limit: 0`), merges them with any crypto rows, and applies one
global `applyScannerQuery` — sort order and page boundaries can only be decided once both sides are
in hand. `lib/mcp/tools.ts` routes `scan_market` through the same executor, so the MCP path cannot
drift from the browser one.

TradingView's upstream `indexes` column is normalized from each constituent object's
canonical `proname` into the catalog-backed `ScannerIndexId` set. Selecting multiple
indexes uses OR-union semantics: a stock remains when it belongs to any selected index.
An active index filter executes the stock provider only; it neither loads irrelevant
non-stock groups nor permits expired TradingView membership or the curated Yahoo
fallback to stand in for current constituents. A stock universe with no recognized
membership is rejected as unavailable instead of being reported as an empty match set.
Membership is internal query metadata:
`lib/scannerServer.ts` filters with it before sorting and pagination, then strips it from
every `ScannerRow` returned to browser and export clients.

The browser requests that server-sorted result in 100-row offset batches. The
first batch replaces the current table; an intersection sentinel near the result
footer requests and appends each later batch, de-duplicated by normalized row id,
until the reported total is loaded. Filters, sort changes, saved-screen loads,
resets, and manual refreshes clear the accumulated rows and restart at offset zero.
This keeps the complete matching universe on one continuously growing scanner page
without downloading or rendering every row before the initial results are usable.

CSV/PDF downloads use the account-authenticated `POST
/api/scanner/export/:format` boundary. The browser sends its bearer session plus
a snapshot of the same validated filters, sort, selected table view, and bounded
column description; it never sends result rows. The route limits attempts and
concurrent work per account/IP. `lib/scannerServer.ts` is the
single server query executor shared by the paginated JSON and export routes, so
exports apply the same provider normalization, local technical-series enrichment,
filtering, and sorting to the complete candidate set. Export execution is strict:
if a selected provider group cannot load or any required local series cannot be
resolved completely, the request fails instead of returning an artifact that
looks complete but contains partial results. CSV rejects result sets above 50,000
rows or two million formatted cells, while the more memory-intensive PDF path
rejects sets above 2,000 rows or 80,000 drawn cells; the effective row cap falls
for wide custom views and neither format silently truncates. Historical-series
candidate and provider-request budgets are preflighted before any local S/R or
slope export work begins. PDF additionally rejects more than 16 columns so A4
tables remain readable and directs wider views to CSV. PDF
generation is serialized to one in-flight report per application process, and
request cancellation propagates through provider, historical-series, CSV, and
PDF work.
`lib/scannerTable.ts` owns the shared column
validation and value formatting, including reconnecting serialized S/R columns
only to matching validated filters. CSV is a UTF-8, formula-hardened table and PDF
is a server-generated, multi-page landscape table using the same PDFKit/DejaVu
Unicode stack as backtester reports. Both are returned as private, `no-store`
attachments; the client only manages cancellation, pending/error status, and the
final Blob download.

Stock technical filters use canonical fields instead of encoding a period in
the field name: `sma`, `smaCross`, `ema`, `emaCross`, `hma`, `vwma`, `vwap`,
`bollingerBands`, `donchianChannels`, `keltnerChannels`, `ichimokuCloud`, `psar`,
`rsi`, `macd`, `adx`, `atr`, and `atrPercent`, plus timeframe-aware
`relativeVolume`. `ScannerFieldFilter` carries optional validated `length` and
`timeframe` parameters; SMA Cross and EMA Cross also use `length2` for the slow
average, while a multi-line overlay uses `line` to select its source plot. `vwap` has the lines
`vwap`, `upper` and `lower` and carries its chart settings in `vwapOptions` (anchor, bands mode,
multiplier); see the VWAP section at the top of this file.

Selectable lengths are bounded by what TradingView serves, not by preference.
`MOVING_AVERAGE_LENGTHS` in `lib/scanner.ts` mirrors the provider's full moving-average
grid — `2 3 5 6 7 8 9 10 12 13 14 15 20 21 25 26 30 34 40 50 55 60 75 89 100 120 144 150
200 250 300` — which is identical for SMA and EMA and on every indicator timeframe. Any
other length (33, 175, above 300) comes back `null`, there is no parameterized column
syntax (`SMA(33)`, `SMA#33`, and `{name, params}` column objects are all rejected), and
history offsets stop at `[2]`, so an unsupported length cannot be derived from the served
columns either. That single constant feeds the `<select>` options, `isScannerFieldFilter`
validation, and the `scan_market` MCP tool, so it is the one place to change if the
provider grid ever moves. Supporting arbitrary integers would require computing moving
averages locally from bar history (Alpaca for stocks) rather than reading provider
columns. The other averages have narrower grids for the same reason: Hull is served only
at `9 20 200` (`HullMA9`), while VWMA and VWAP have no length variants at all and are sent
as the bare `VWMA` and `VWAP` columns. The bare `VWAP` is the Session anchor; other anchors and
the band deviations are local snapshot keys (`VWAP@Y`, `VWAP.sd@Y`). Bollinger Bands exposes the served 20- and
50-period variants: 20 uses `BB.upper`, `BB.basis`, and `BB.lower`, while 50 adds
the `_50` suffix before any history or timeframe modifier. Donchian 20, Keltner,
Ichimoku, and Parabolic SAR are fixed provider calculations and therefore expose no
invented length control. RSI is likewise pinned to `2 3 4 5 7 9 10 14 20 21 30`
(14 is sent as the bare `RSI` column), ADX is TradingView's fixed native `ADX` series,
and ATR is 14-only. Daily values
already present in the base TradingView
stock payload are read directly; an active non-base calculation is mapped to its
TradingView column (for example `SMA50|60` or `RSI21|1W`) and fetched in one slim
secondary scan containing only `name` plus the required columns. The response is
normalized into a symbol-keyed `technicals` map and merged with the base stock
rows before filtering. ADX uses `ADX` with the same optional timeframe suffix (`ADX|1W`),
has no invented length selector, and remains provider-backed rather than being mixed with
the chart's separately configurable DMI calculation. ATR uses TradingView's standard 14-period column, and
ATR percent is derived as `ATR / price × 100`. Relative Volume keeps
TradingView's fixed 10-session calculation, exposes timeframe only, reads daily
`relative_volume_10d_calc` from the base row, and requests suffixed columns such
as `relative_volume_10d_calc|60` for other intervals. Legacy
`relativeVolume10d` filters remain valid at the API/MCP boundary and migrate to
canonical daily Relative Volume when a saved UI preset is loaded.
Change % is the one non-indicator field that also takes a timeframe: the default
daily change reads the row's own `changePercent`, while any other interval is
requested as TradingView's `change|<tf>` scan column (for example `change|1W`)
through the same technicals merge, and the filter dialog exposes the standard
timeframe selector for it. An active non-default Change % chip also contributes
its own column to the custom table view, keyed `change|<tf>`; that key is one
computed sort identity that orders by the merged technicals value, and the column
is accepted by the CSV/PDF export parser only while the matching filter is active,
mirroring the Supertrend columns. The shared `ScannerSort` contract covers every
numeric `ScannerRow` property at compile time plus validated computed identities
for non-default Change % (`change|<tf>`), Supertrend age (`STA` for daily or
`STA|<tf>` otherwise), and parameterized support/resistance levels
(`level:<filter identity>`). Computed
sorts reconnect to the same resolver that renders their cell, so display and
ordering cannot drift; their producing filter must remain active, otherwise
`normalizeScannerSort` restores `quoteVolume desc`. Sorting applies to the
complete filtered result set before pagination, and missing or non-finite numeric
values stay last in both ascending and descending directions.

SMA Cross and EMA Cross are latest-bar signals rather than persistent
above/below states. Each active calculation requests fast and slow values for
both the current and previous bar (for example `SMA9`, `SMA21`, `SMA9[1]`, and
`SMA21[1]`, or the equivalent `EMA` columns, with the same optional timeframe
suffix). The shared query engine reports Crossed up
only when the fast-minus-slow difference moves from zero-or-negative to positive,
and Crossed down only for the inverse transition. This matches the chart's
built-in `ma-cross` and `ema-cross` marker semantics, including a cross that
departs from exact equality, while excluding a pair that merely remains above
or below. The stable chart id remains `ma-cross` for saved-layout compatibility,
while its user-facing name and line labels identify the calculation as SMA Cross.

The five moving averages plus Bollinger Bands, Donchian Channels, Keltner Channels,
Ichimoku Cloud, and Parabolic SAR form the comparable-indicator family. Each can compare
against a **target series** rather than only a typed number, mirroring TradingView's own
technical-filter builder. `ScannerFieldFilter.target` selects the other side (`value`, the
bar's `open`/`high`/`low`/`price`, or one of `bollingerBands`, `donchianChannels`, `ema`,
`hma`, `ichimokuCloud`, `keltnerChannels`, `psar`, `sma`, `vwap`, `vwma`), with
`targetLength` for the parameterized averages and `targetLine` choosing which line of a
multi-line target (`BB.upper/basis/lower`, `DonchCh20.Upper/Middle/Lower`,
`KltChnl.upper/basis/lower`, `Ichimoku.CLine/BLine/Lead1/Lead2`). The source's `line`
and the target's `targetLine` are independent, so a rule such as Bollinger upper against
Bollinger lower cannot overwrite either side. Alongside `gt/gte/lt/lte/eq/between` the
comparable indicators accept `outside`, `crosses`, `crossesUp`,
`crossesDown`, `abovePercent` and `belowPercent`. Crosses request the `[1]` history offset
for both sides and fire only on the bar the difference changes sign, the same rule the
`smaCross`/`emaCross` fields use. The percentage conditions measure the one-sided deviation
against the target (`(source − target) / |target| × 100`) between a required `value` floor
and an optional `valueTo` ceiling, where an empty ceiling means "or more"; because a
percentage deviation from a fixed number is just `between`, they require a non-`value`
target. Both bounds are **typed freely** rather than picked off a fixed list — TradingView
exposes only seventeen canned bands, ProCharting takes any number, fractions included.
Price targets on the default
timeframe read straight off the already-normalized row, so only other timeframes and the
previous bar cost an extra column. `matchesScannerFieldFilter` in `lib/scanner.ts` is the
single evaluator, shared by `applyScannerQuery`, the `scan_market` MCP handler and the e2e
route mock, so no surface can drift from another. These provider-backed technical fields
remain stock-only: scans that select only crypto groups cannot resolve them, and the query
path never substitutes a local approximation.

The scanner UI opens a moving-average filter on TradingView's preset list — a searchable
set of sixteen named conditions (`Below Price` / _Bullish bias_ through `Below SMA, 100` /
_Bearish alignment_), where the two comparison averages are the nearest standard lengths
that are not the one being configured. `Manual setup` switches to the raw
condition/percentage/target/value controls, and editing an existing filter reopens on
whichever of the two views produced it. Inside Manual setup `Above %` / `Below %` render a
typed `From %` / `To %` pair — the same `.valueFields` recipe the numeric `between` already
draws — under a hint naming the direction and the open-ended case. The preset list keeps
its own one-click percentage conditions (`Below Price by 0% to 10%`, `… by 20% or more`),
so the common bands stay one tap away while any other band is typed. VWMA, which has no length
grid, lists only the ten price-relative presets. VWAP has its own eight (price against VWAP and
against its upper and lower bands, from `scanner-vwap-editor.ts`), then Manual setup with a Plot
select and the VWAP settings disclosure.

Bollinger Bands uses the same preset-first flow with the 20/50 length, source Plot, and
timeframe controls kept visible above the list. Its curated rules mirror the supplied
TradingView scanner flow: upper/basis/lower comparisons with Price, percentage proximity,
crosses, and upper-versus-lower width bands. `Manual setup` exposes the shared condition,
target, target length, and independent target-plot controls. Donchian, Keltner, Ichimoku,
and Parabolic SAR are searchable in the Technicals catalog and open directly in that manual
editor because the reference supplies no preset vocabulary for them. Reopening a chip
restores every source and target parameter from the same serialized filter contract.

Stochastic, Stochastic RSI and Money Flow Index follow the same flow with the reference's own
vocabulary. Stochastic offers its five input sets (`5,3,3` / `6,3,3` / `8,3,3` / `14,1,3` /
`14,3,3`, defaulting to 14,1,3) and its `%K` / `%D` plots; Stochastic RSI states a fixed
`3,3,14,14` and plots `K` / `D`; Money Flow states a fixed `14` and has no plot control because
it draws one line. All three are oscillators, so their target list is themselves or a typed
value, they cross a typed level as well as their own other plot, and their one-tap lists are the
reference's own eight-rule and six-rule sets.

**Their snapshot keys are TradingView's, verbatim, and the bare key is not the filter default.**
TradingView's `Stoch.K` / `Stoch.D` columns are its 14,3,3 oscillator while its screener defaults
the *filter* to 14,1,3, served as `Stoch.K_14_1_3` — two different questions under two different
names. `SCANNER_INDICATOR_BARE_COLUMN_LENGTH` in `packages/scanner-core/src/query.ts` records
which parameter set an indicator's unsuffixed column names when that is not the set the filter
opens on, and `indicatorParameterSuffix` flattens every other set's parameters into the key
(`Stoch.K_5_3_3`). Bollinger's former `_50` special case is the same rule. Keeping our key space
identical to the reference's means a value stored under `Stoch.K` means what a reader comparing it
against a TradingView scan expects; `scripts/verify-oscillator-parity.mts` relies on exactly that
to compare column for column.

Commodity Channel Index and Directional Movement Index join them under the same rules, and bring
the Average Directional Index with them as a comparison target. The index states a fixed `20` and
draws one line, so it has no plot control; its one-tap rules read ±100 and the zero line rather
than the 20/80 of a bounded oscillator, because it has no ceiling. The directional index states a
fixed `14` and plots `Positive` / `Negative` — `ADX+DI` and `ADX-DI` — and is the only filter whose
target list reaches a second indicator: `Value`, `Average directional index`, or its own other
plot, which is what makes `DMI positive ≥ ADX` expressible. Its four one-tap rules are the
reference's own crossover and bias pair.

`SCANNER_CCI_LENGTH` and `SCANNER_DMI_LENGTH` in `packages/scanner-core/src/query.ts` are the
single statement of those two periods: `SCANNER_TARGET_LENGTHS` builds the target row's one-entry
control from them, the panel's `INDICATOR_FIXED_PARAMETERS` prints the same constant, and
`services/scanner/src/metrics.ts` computes from it — so a period the panel states cannot drift
from the period the worker computed. The average is smoothed from the pair it is stored beside:
one `calculateDmiSeries` call writes `ADX`, `ADX+DI` and `ADX-DI` together, and the directional
lines it always produced are no longer discarded.

The curated stock-screening subjects in the Add filter catalog use the same preset-list surface
but own field-specific definitions rather than falling through to one generic editor.
Price, daily change, market capitalization, P/E, diluted-EPS growth, dividend yield,
one-month performance, revenue growth, ROE, and one-year beta expose only meaningful
numeric bands and display their fixed reporting period in the dialog header. Sector is the
exception to the preset list: a searchable checklist that matches any ticked sector (see
"Scanner Sector checklist (2026-09-30)" above); analyst rating maps its named bands to the provider's numeric
score and emits a validated `missing` condition for `No rating`; recent and upcoming
earnings choices generate calendar-date equality or inclusive whole-day range filters when
the menu opens. Earnings timestamps retain their release time, so the shared evaluator
expands a selected date through the end of that UTC calendar day instead of requiring an
impossible midnight timestamp match. Each choice still becomes a normal
`ScannerFieldFilter`, so URL persistence, saved
screens, API validation, MCP queries, and `matchesScannerFieldFilter` keep one contract,
including the Sector checklist's `values` list.
The catalog is the only creation path: inactive starter shortcuts are not rendered. A separate
applied-filter lane contains only committed filters, with one edit control and one remove control
per serialized filter identity; removing a chip returns focus to Add filter so the condition can be
created again without traversing the page.

The filter builder is a fixed overlay owned by `ScannerClient`, not a child-sized absolute menu.
It measures the control that actually opened it and clamps the 340px, 560px-high shell into a 20px desktop or
12px compact viewport gutter, preferring below the opener and flipping above when that side has more
room. Width and height use the same visual-viewport gutter contract and shrink further for short windows
or on-screen keyboards; catalog/editor content scrolls inside the shell,
so long summaries and short viewports never create document-level overflow or horizontal panning.
Transient opener and dialog geometry lives in refs and is corrected on resize, ancestor scroll, and
panel-size changes without re-rendering the scanner table. Escape closes the builder and restores
focus to the opener, falling back to Add filter if that opener was removed.

### Slope: an average against its own past

An SMA or EMA filter can carry a **second condition on the same chip**: the average now
against its own value `slopeLookback` bars back (`slopeOperator` `gt`/`lt` for higher/lower
than it was, `abovePercent`/`belowPercent` with `slopeValue`/`slopeValueTo` for a typed
band of the move). The lookback is any whole number of daily bars up to
`SCANNER_MAX_SLOPE_LOOKBACK` (400). It stacks on the chip's own condition — "SMA 150 sits
5–10% under price **and** is higher than it was 10 bars ago" is one filter — and can also
stand alone, in which case the main condition stays empty.

TradingView's scanner serves an average at the current bar and at `[1]`/`[2]` only:
`SMA20[3]` and beyond come back `null`, on daily and on every other timeframe, so there is
no column for "the same average N bars back". The exact window identity
(`SMA_L(t−k) = ((L+k)·SMA_{L+k}(t) − k·SMA_k(t)) / L`) reproduces TradingView's own values
but needs both `k` and `L+k` on its served length grid — SMA 150 with a 10-bar lookback
would need `SMA160`, which is not served — and has no EMA equivalent. So both ends of a
slope are rebuilt locally, in `lib/scannerSlope.ts`, from Alpaca daily closes
(`timeframe=1Day`, `adjustment=split`, SIP with an IEX fallback) using the very
`simpleMovingAverageValues` / `exponentialMovingAverageValues` the chart draws with. On
the same universe those land within a cent of TradingView's `SMA150` column; where a
corporate action makes them disagree, the comparison is still sound because **both ends
come from the same series** and are never mixed with a fetched column. The values ride in
`row.technicals` under synthetic `SMA150@0` / `SMA150@10` keys, which cannot collide with a
TradingView column, and cost no column budget.

`lib/scannerBars.ts` is the bar store: a process-local LRU of complete, index-aligned
time/open/high/low/close/volume candles
per symbol (one hour, 8k symbols, negative results cached so symbols without history are not
re-asked), filled through Alpaca's multi-symbol bars endpoint in page-budgeted chunks. One-minute
chunks are capped at five symbols because their fixed market-closure slack can return thousands
of extended-hours bars per symbol; that keeps the request inside the four-page safety budget. A
bar missing any leg is dropped whole so slope, pivot, and volume-level calculations
cannot read different bar indices. An
SMA needs `length + lookback` closes, an EMA three lengths more because it has no finite
window, capped at 1300. `resolveScannerLocalSeries` runs after the rest of the query has
already chosen its rows: it re-filters with the locally rebuilt conditions stripped, ranks
the survivors by traded value, waits for at most `SCANNER_MAX_SLOPE_SYMBOLS` (600) uncached
symbols, and warms the remainder in the background so the next scan covers more. That warming
is deliberately silent — it used to raise a coverage banner, which fired on essentially every
large scan and read as an error; provider outages still surface through the asset-group
warnings the route raises. A slope filter counts as an indicator filter, so it keeps the
stocks-only guard.

### Supertrend: direction alignment and candles since the flip

The scanner's `supertrend` field reuses `calculateSupertrendSeries` from
`lib/indicators.ts`, so the scanner and built-in chart overlay have one Pine-compatible state
machine. Scanner direction is normalized for filter ergonomics: chart/Pine `-1` (the lower,
uptrend line) becomes `+1` / `up`, while chart/Pine `+1` becomes `-1` / `down`. The scanner
uses the overlay's shipped ATR 10 and factor 3 settings; there is no second formula or
scanner-only parameter surface.

`ScannerFieldFilter.value` selects `up` or `down`. A single-timeframe filter carries the normal
`timeframe` value and may carry an exact `trendAge` from 1 through 100; the current bar counts,
so age 1 is the first candle after a direction flip. With no age it matches an established trend
of any age. `allTimeframes: true` omits both timeframe and age and requires the selected direction
on all ten scanner timeframes. Missing data on any requested timeframe fails the match rather than
quietly weakening the alignment. Direction and age do not participate in filter identity, so
editing either replaces the existing condition for that timeframe; the all-timeframe condition
has its own `supertrend:all` identity.

TradingView's public scanner returns null for its Supertrend fields, so
`lib/scannerSupertrend.ts` calculates the values inside `resolveScannerLocalSeries` after
provider-backed filters have narrowed the candidates. It requests 210 native Alpaca candles per
timeframe: ATR history, the complete 100-candle exact-age window, and conservative Wilder warm-up.
Age is exact only when the prior opposite direction is visible in that history. A trend older than
100 candles, or a short/new listing whose flip predates available bars, stores the `101` overflow
sentinel; the UI renders that as `100+`, and exact-age filters never match it. Values live in
`row.technicals` as `STD` / `STA` on daily bars and use the standard suffix elsewhere (for example
`STD|60` / `STA|60`). They share the existing timeframe-aware cache, request batching, candidate
limits, background warming, strict export preflight, retry, and cancellation behavior with other
local-series filters, and consume no TradingView dynamic-column slots.

The filter editor exposes Direction, a single timeframe or All timeframes, and Current trend /
First candle / Exact candles since flip. In the Custom table, each distinct requested timeframe
adds a memo-stable Supertrend direction column and trend-age column; all-timeframe alignment thus
shows the evidence for every timeframe. `lib/scannerTable.ts` owns `Up` / `Down` and age formatting,
positive/negative direction tones, and export reconstruction. Serialized synthetic columns are
accepted only when a matching validated Supertrend filter requested their timeframe; wide
all-timeframe views remain CSV-exportable, while the existing 16-column PDF readability limit
continues to direct them to CSV.

The MCP `scan_market` path uses the same validation, local-series enrichment, and matching flow.
Its returned row includes a `supertrend` object keyed by requested timeframe, with normalized
`up`/`down` direction and `candlesSinceFlip`; an older or unobservable flip is reported as `100+`.

### S/R Breaks levels: how far price is from the break point

Verification on 2026-09-06 found that the live stock paths cannot evaluate the offered
1m/5m/15m/30m choices: Breaks reports missing candle-lake coverage, and Vol reports
unmaintained snapshot keys. Both returned no auditable 4h support for AAPL or NVDA.
A broad daily 15/15 Breaks query evaluated 2,000 of 12,552 candidates and correctly
reported partial coverage; the hard ceiling still applies to cheap pivot calculations.
All six numeric comparisons can misclassify exact decimal boundaries because signed
distances use floating-point arithmetic followed by strict comparison. Nonempty invalid
numeric input can also be committed and then ignored as an inactive condition. These
are observed limitations, not changed contracts; see
[the option-by-option QA report](docs/qa/scanner-support-filters-2026-09-06.md).


`srResistanceDistance` and `srSupportDistance` bring the `sr-breaks` levels into the
scanner, so a setup can be found **before** it fires rather than only seen on a chart already
open. Each is the gap between the last price and the level, as a signed percentage of price —
`(resistance − price) / price` and `(price − support) / price`. Positive means the break is
still ahead, negative that price has already crossed it, so "within 2% of breaking out" is
`between 0 and 2` and "just broke out" is `between -1 and 0`. Both carry the indicator's
pivot inputs as Left/Right bars in the existing `length` / `length2` slots, typed rather than
picked off a served grid (1–`SCANNER_MAX_PIVOT_BARS`, default 15/15), because the numbers are
ours to compute, and `timeframe` picks the bars the levels are rebuilt on — the full
`SCANNER_INDICATOR_TIMEFRAMES` list, 1m through 1M, defaulting to 1D. They take the plain
numeric operators only: no target and no percentage bands — the value already _is_ a
percentage.

TradingView has no pivot column at all, so the levels are rebuilt in `lib/scannerLevels.ts`
from the same daily bars the slopes use, through the very
`calculatePivotPointsFromSeries` the chart's `sr-breaks` draws with — which is why
`calculatePivotPointsHighLow` now delegates to it rather than owning the loop. The level in
force is the most recent pivot with `index + rightBars + 1 <= last`, matching Pine's
`fixnan(pivothigh(…)[1])` lag, so the scanner quotes the level the chart actually draws and
not the newest pivot the search can still find. `requiredLevelBars` asks for six pivot
windows of history (196 bars at 15/15). The levels ride in `row.technicals` under synthetic
`SRR@15:15` / `SRS@15:15` keys — with the same `|1W` timeframe suffix `scannerIndicatorColumn`
uses, left off the daily default — and cost no column budget; the percentage itself is derived
at match time, against the live scanner price, in `resolveScannerLevelValue`.

Every timeframe is fetched natively (`ALPACA_TIMEFRAMES` maps the scanner's list onto
Alpaca's `1Min`…`4Hour`, `1Day`, `1Week`, `1Month`) and cached under `symbol|timeframe`, so a
weekly pivot can never read a daily bar. `resolveScannerLocalSeries` groups its requests by
timeframe and fetches once per group; slopes stay daily because they are defined on daily
closes alone. `CALENDAR_DAYS_PER_BAR` sizes each fetch window from the 6.5-hour regular
session even though Alpaca also returns extended-hours bars, so intraday windows are
deliberately generous — over-fetching costs bandwidth, under-fetching would quietly compute a
pivot off a short series — and `PAGE_HEADROOM` shrinks the symbols-per-request accordingly.

Two robustness properties the bar store needs once several timeframes are in play. A cached
entry records the bar count its fetch **asked for**: a shorter answer is the provider's whole
history, not a partial one, and without that the store would re-ask forever and never serve
1M at all (Alpaca's tape starts in 2016, so a 196-bar monthly request cannot be filled). And
a rate-limited request is retried with backoff, honouring `Retry-After`; a chunk that still
will not answer is simply left unfilled for a later scan to retry, rather than failing the
whole query — only a group where _nothing_ came back throws. A response that still has a page
token after the four-page cap is likewise rejected as incomplete, so symbols beyond a truncated
page can never be mistaken for no-history symbols and negative-cached for an hour.

`tests/scanner-levels.test.mts` runs the same bars through `scannerLevelValues` and through
`computeIndicatorSeries('sr-breaks')` across four geometries and three histories and asserts
they agree — the claim the whole filter rests on. Verified live on 2026-08-10 against the
chart's own Yahoo history: ANET daily 189.82 / 135.13 vs 189.817 / 135.130, and AAPL weekly
288.62 / 243.42 exactly. **One caveat at 1M**: Alpaca's monthly history reaches back further
than the chart's Yahoo feed (which starts ~5 years back), so the scanner can confirm a monthly
pivot the monthly chart has no room to draw — AAPL's 182.94 is a real bar high in both, but
only Alpaca carries the 15 months to its left that confirm it.

### S/R Vol zones: the strongest volume-ranked support and resistance, on one level set

`srVolumeResistanceDistance` and `srVolumeSupportDistance` apply the same signed-distance contract
to the chart's `sr-volume` indicator, with two differences from every other level filter: the
distance is measured to the **strongest** zone on the chip's side rather than the nearest, and the
level set does not depend on any timeframe.

**Why strongest, not nearest.** The nearest level is whatever price happens to be drifting toward,
and it was only worth screening on if the old 1-10 score could tell a strong level from a weak one.
Measured walk-forward over 11 symbols it could not: score and outcome correlated at r = -0.016, and
on supports the score ranked outcomes at AUC 0.498 — a coin flip (`docs/reports/
sr-volume-level-strength-2026-09-15.md`). The rebuilt zone strength does rank (AUC 0.556-0.582 on
held-out symbols), so the useful question became how far price is from the level worth acting on.

**One level set, no tiers.** `calculateVolumeSupportResistanceZones`
(`packages/scanner-core/src/volume-support-resistance-zones.ts`) runs the unchanged
`calculateVolumeSupportResistance` on the daily, weekly and monthly aggregations of one daily
history, then merges their levels into shared zones within `zoneMergePercent` (1.5%, wider than the
0.5% merge distance because three timeframes never measure the same structure at the same price).
The snapshot stores the strongest zone per side in the daily row: `SRVZS` / `SRVZR` with
`.score` (1-10) and `.tiers` (a bitmask, D=1 W=2 M=4). No key carries a *timeframe* suffix, which is
the point — see "Volume-Scored Support and Resistance" for the strength model itself. A key can carry
a **geometry** suffix, which is two paragraphs down.

**The chip's control is a strength floor, 1-10**, carried as `minStrength`. It qualifies the row
rather than choosing the level: the filter always measures to the strongest zone, and the floor
decides whether that zone is strong enough for the screen to return the symbol at all. A chip saved
against the old tier floor reopens on the strength that floor stood for (`1D`->1, `1W`->5, `1M`->8,
`scannerVolumeLevelStrengthFloor`). **Every timeframe the field has ever carried stays valid at
validation**, the intraday ones from before the tiers included: the field once picked the bars the
levels were rebuilt on, so saved chips carry `60` and `240`, and a value that is not a tier reads as
no floor at all. Refusing one screens nothing out — `isScannerFieldFilter` rejecting a chip drops it
from the query, and `isScannerFilterState` requires every filter to validate, so it also takes down
the whole saved screen holding it. `collectScannerVolumeLevelRequests` still returns one request
however many chips are active, because every chip reads the same merged set;
`collectScannerVolumeZoneRequests` returns one request per distinct **geometry** those chips name — a
resistance chip and a support chip on the same settings are one piece of work, and two different
settings are two.

**The geometry is adjustable, and the shipped one stays implicit.** The six settings the chart's
`sr-volume` dialog dials — pivot lookback, max zones, min strength, history bars per timeframe, fib
confirmation %, merge distance % — ride on the filter as `volumeZoneOptions`, so a zone filter
screens the level set its owner is looking at rather than one fixed constant. Two constants stand
behind that and are not interchangeable. `VOLUME_SUPPORT_RESISTANCE_DEFAULTS` (10 / 8 / 1 / 300 bars
/ 0.5 merge / 30 fib) is the **shipped** geometry: the server's baseline for an absent
`volumeZoneOptions`, the empty signature behind the bare `SRVZS` / `SRVZR` keys, and the chart
study's own defaults, so moving it would re-point every saved scan that stored no geometry and
change what the chart draws. `SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS` (20 / 8 / 2 / 300 / 30 fib / 3.31
merge) only decides what a new /scanner editor is pre-filled with when this browser has no
`sr-volume` study to read. A filter on the shipped geometry stores no `volumeZoneOptions` at all,
writes the bare keys, registers nothing and sweeps nothing; anything else carries its settings
explicitly and its keys take the suffix
`@pivotBars:maxLevels:minScore:lookbackBars:fibWeightPercent:mergePercent` —
`SRVZS@20:8:2:300:30:3.31` for the editor's opening geometry.

**Only a registered geometry gets a ready marker, and that is what avoids an algo version bump.**
`scannerVolumeZoneReadyColumn` returns null for the shipped geometry and `SRVZOK<suffix>` for every
other, so the writer's key set on a default row is exactly the set it already had and the pinned
list in `tests/snapshot-keys.test.mts` does not move. That is why this needed no
`SCANNER_ALGO_VERSION` bump, and so none of the brown-out a bump causes: the base-row cache keys off
`max(updated_at)`, so a rebuild invalidates it on every write, scans then blow their timeout, and
the scanner answers 503 until the universe settles. A dialled geometry does need the marker: its
values are on no row until its sweep lands, and without one the filter would be valid, well-formed
and silently matching nobody, which is the shape of defect this project has now shipped three times.
`services/scanner/src/volume-zone-settings.ts` is the registry, keyed `(venue, signature)` with **no
interval column** — a zone has no timeframe and its values live on the daily row only, where
`scanner_trendline_settings` is keyed per interval as well. `SCANNER_VOLUME_ZONE_MAX_SETS` (4) caps
active geometries per venue, evicting least recently used; `SCANNER_VOLUME_ZONE_SETTINGS_TTL_MS` (7
days) drops geometries nothing scans with.

**The zone coverage count is taken with the zone conditions removed — it cannot reuse the shared
candidate pass.** `stripScannerLocalFilters` drops the conditions that have no value on the row yet:
a slope's extra half, pivot S/R, multi-timeframe S/R, trend lines and — since the ProScript signal
filter — published studies. It deliberately keeps the rest, zone filters included, because the
candidate pass is also what the traded-value cap ranks, and a condition stripped from it lets the cap
fill its budget with rows chosen without that condition applied (see _Conditions rebuilt per scan_:
that bias is why these conditions left `refine.ts` in the first place). So the memoized
`candidatesWithoutLocalFilters` pass in `scan.ts` still applies the zone filters — and a geometry
whose sweep has not run resolves to `undefined` on every row, so that pass returns nothing,
`zonePending` is 0, coverage reports `complete`, and no sweep is claimed. Since the claim is the only
trigger, the geometry would then never be computed: a valid, well-formed filter matching nobody,
silently, forever. `scan.ts` therefore builds `zoneCandidates` from its own `filterScannerRows` call
with `isScannerVolumeLevelField` filters removed as well — the same shape `price-extremes.ts` uses
for its own field, and a coverage-only removal that leaves `refine.ts` and `price-extremes.ts`
narrowing by the zone condition as before. The regression is pinned in `tests/scan.test.mts` ("a zone
geometry nothing has computed yet asks for its sweep, not for an empty table").

**A dialled geometry is also excluded from the shared candidate pass, or it takes every other
condition's sweep down with it.** The removal above fixes the zone count; it does not fix what a zone
filter does to everyone else's. `candidatesWithoutLocalFilters` is the one pass the SNR, trend-line
and ProScript counts are all taken over, and a dialled geometry answers `undefined` on every row
until its own sweep lands — so one such chip empties that set and drives all three pending counts to
zero. Those counts are what claim the other sweeps, and a claim is the only thing that starts one, so
a scan pairing a dialled zone chip with a freshly registered trend-line geometry or a newly published
ProScript study would leave the second one uncomputed and unmentioned until a later scan without the
zone chip happened to ask. The pass therefore drops zone filters whose `scannerVolumeZoneReadyColumn`
is non-null — dialled ones only. The shipped geometry stays in: its keys are on every daily row
already, so it narrows honestly, and a scan carrying no dialled geometry counts exactly what it
counted before adjustable zones existed. Pinned by "a dialled zone geometry does not suppress another
condition's sweep" in `tests/scan.test.mts`.

**Zones do not use `snapshotConditionCoverage`.** That helper stops a sparse interval reporting a
wait that never ends, and it is keyed on a request's `timeframe`. A zone has none — it is merged from
the daily, weekly and monthly aggregations of one daily history and written on the daily row only —
so it has no sparse interval to correct, and giving its request a synthetic timeframe to reach the
helper would contradict the property the condition rests on.

**A geometry the registry cannot keep is dropped from the query, not approximated.** When
registration is refused because the cap is full, `runScan` warns — and a strict scan refuses — and
the filters naming that signature are removed from the query. There is deliberately no `refine.ts`
fallback for zones at all, unlike trend lines above the bar cap: a zone rebuilt from the history a
request path can read is a different level set rather than a rougher one, so a quiet answer would
disagree with the chart instead of approximating it. That is the correctness argument from
_Conditions rebuilt per scan_ in the one place where it decides behaviour.

**The chip opens on one-tap conditions, like Auto Trend Lines.** `srVolumeResistanceDistance` and
`srVolumeSupportDistance` carry a `STATIC_FILTER_PRESET_SETS` entry, so the menu leads with the
eight bands of the signed distance — near the zone either side, approaching it, just past it, and
still ahead — and **Adjust condition** reaches the typed condition behind them. The strength floor
sits above the list and applies to whichever band is tapped, because it qualifies the row rather
than the condition. The bands are the Auto Trend Line list minus the two a zone cannot answer: no
`crossesUp` / `crossesDown`, because no bar-level cross column is written for a zone, and no
`near` / `touches`, which `isScannerFieldFilter` accepts only on a trend-line field — so "either
side within 1%" is the symmetric range `-1` to `1` instead. A preset the field does not validate
would be dropped from the query and take any saved screen holding it down with it, which is why the
list is built from `SCANNER_NUMERIC_OPERATORS` alone.

**The per-tier keys are still written and still read.** `scannerVolumeLevelSnapshotValues` and the
`SRVR@W` / `SRVS@M` / `SRVR.score@W` keys are untouched, so a row stamped `scanner-v8` keeps
answering a default chip from its nearest tier level while the v9 rebuild enriches the universe
(`resolveScannerVolumeLevel` reads the zone keys first and falls back). **The fallback is gated on
the row carrying no zone on either side**, not on the side being read: a current row with a
resistance zone and no support has no support, and reaching past that for the `SRVS@W` written
beside it would quote a level the chart has stopped drawing. A raised floor withholds a legacy row
rather than guessing, because its stored score is on the old unrankable scale. The zones
shipped under `scanner-v9` with v8 compatible.

The results table carries the strength beside the distance: each S/R Vol chip adds a `Level
strength` column reading `8 DWM`, `6 DW`, `9 D` (strength, then the timeframes that found the zone),
sortable through `levelStrength:<identity>`, encoded as `score x 100 + tierMask` so the sort orders
**strength first** and confirming timeframes second. That inverts the v8 encoding (`tier x 100 +
score`, where `M8` outranked `W10`), because the tier on its own turned out not to predict anything:
a monthly-only zone held 65.1% against 65.8% for a daily-only one. Only unanimity paid, and that is
priced into the score.

The parity cases in `tests/scanner-levels.test.mts` run identical seeded OHLCV through
`scannerVolumeZoneSnapshotValues` and `computeIndicatorSeries('sr-volume')`, assert the stored
strongest zone and its strength are the chart's, assert the chart draws the same zones on a weekly
and a monthly chart as on a daily one, and assert the legacy per-tier keys still equal the unchanged
indicator run on each aggregation.

### Auto Trend Lines: how far price is from a sloped line, and the bar it breaks

The shared detector and its selection/validity rules are documented under **Automatic Trend
Lines** above. Chart and scanner share the same pure math; custom chart settings do not silently
change scanner filters.

The chart exposes `automaticTrendLineMinLength` and `automaticTrendLineMaxLength`, mapped to
`minLengthBars`/`maxLengthBars`. Both default to zero: automatic minimum and no maximum. Positive
bounds filter first-to-last confirmed touch distance inclusively, excluding projection. A maximum
below the minimum is raised to it. Bounds filter whole structures rather than cropping an older
line into an artificial short segment. Lookback remains the separate search horizon. Existing
saved layouts use zero defaults without migration; what the scanner opens a filter on is covered
under _Adjustable scanner Auto Trend Lines_ and the two sections after it.

Frozen AAOI regressions and the initial nine-stock audit remain under
`docs/benchmarks/auto-trend-consensus-2026-09-12/`. The broader WDC/VST generalization audit is under
`docs/benchmarks/auto-trend-generalization-2026-09-12/`, with 60 symbols on daily/weekly charts,
SMA/EMA 7/20/150/200 regime context, source-quality limitations, and visual checks. These are
algorithm regressions and diagnostics, not a claim of perfect discretionary-line matching or
point-in-time investment backtests.

`trendlineResistanceDistance` and `trendlineSupportDistance` extend the same signed-distance
contract to the chart's `auto-trend-lines` overlay, so a trend-line setup can be screened for
rather than only recognised on a chart already open. Positive means the line is still ahead of
price, negative that price is through it. This was written when the scanner exposed **no geometry**
and ran `calculateAutomaticTrendLines` on `AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS` alone; a filter now
carries its seven settings and opens on the chart's study or on the scanner's own default — see
_Adjustable scanner Auto Trend Lines_ and the two sections after it. Everything below still holds
for whichever geometry a filter names. The one place the two diverge is a broken structure: the chart keeps it on
screen dashed because the exit is what a reader is looking at, and the scanner drops it before any
column is written, because a break screen is asking which level is in force now. The indicator can
draw several lines per side; the scanner measures the one **nearest the last close** — nearest in absolute terms, because unlike a horizontal level a still
valid trend line may sit on either side of price after a fresh break.

These are the first level fields to take `crosses`, `crossesUp` and `crossesDown`, because a
distance alone cannot say _when_ a sloped line was broken. The rule is the one
`matchesScannerTargetFilter` already applies to `price crosses SMA50`: the difference `price − line`
changing sign between the previous bar and now. Both sides subtract in that order, so `crossesUp` on
the resistance line is the breakout and `crossesDown` on the support line is the breakdown, and a
cross carries no typed value. Two numbers therefore ride per side in `row.technicals`: `ATLR`/`ATLS`
is the line's price at the last bar, against which the percentage is derived from the **live**
scanner price at match time, and `ATLRX`/`ATLSX` is the previous bar's `close − line`, stored already
differenced because that side owns both numbers and only its sign is read. Both carry the usual
`|1W` suffix off the daily default.

The reach of "already broke through" is set by the indicator, not the filter. A line is deleted once
any wick passes more than `1.5 × ATR` through it or more than `min(5, pivotBars)` consecutive closes
sit beyond the fixed `0.35 × ATR` recovery band, and a line more than `1.5 × ATR` on the wrong side of
the current close is dropped outright. A negative distance is therefore always a _fresh_ break —
roughly 1.5 ATR and about five bars past the line — and never a stale one. Finding a breakout that
has already run would need the detector re-run as of an earlier bar; that is deliberately not built.

Each requested timeframe fetches the indicator's 750-bar lookback plus 100 warm-up bars so ATR is
settled before the eligibility window opens. Detection costs orders of magnitude more than a pivot
scan — it enumerates every pair among up to forty anchors per side and validates each survivor bar by
bar — so `scannerBars.ts` memoizes the four derived numbers per `symbol|timeframe|barCount|lastBarTime`;
without it the scanner's hundred-row pagination would re-run the detector on every page. Measured at
about 2 ms per symbol on 850 daily bars, which `tests/scanner-levels.test.mts` asserts an upper bound
on beside the parity cases against `computeIndicatorSeries('auto-trendlines')`.

Exact duplicate calculations are collapsed, inactive filters do not request
data, and each query/provider request is capped to sixteen distinct non-base
indicator columns — a flat allowance rather than one slot per field, because a
cross against another average costs four (both sides, current and previous bar).
Built-in daily columns do not count toward that cap, which
keeps complete legacy presets with different moving-average periods valid
without allowing arbitrary custom-column expansion. Dynamic column
combinations use an eight-entry process-local LRU with identical in-flight
requests deduplicated; they intentionally bypass Redis so arbitrary parameter
combinations cannot create an unbounded shared cache. If required technical data
cannot be fetched or merged, the stock loader does not substitute Yahoo rows
that lack those values: the API returns its normal provider warning or 502
boundary instead of a misleading successful empty scan. The same explicit
unavailable behavior applies when stock-only technical filters are combined with
indices or crypto groups, including legacy fixed-period moving-average filters.

`services/scanner` also owns the searchable symbol directory behind that dialog. A
`SymbolDirectoryWorker` refreshes `public.symbol_directory` every six hours (a listing directory
changes by the hour at most, so the fundamentals worker's one-minute cadence would be pure provider
traffic), writing ticker, company name, exchange, instrument type and TradingView typespecs,
currency, country, logo URL, market cap and, for funds, NAV total returns for every `stock`, `fund`
and `dr` in the US universe. It is a separate table from
`scanner_fundamentals` on purpose: that snapshot filters to `type = 'stock'` and would hide every
ETF, and it answers scans rather than keystrokes. Failure semantics match the fundamentals worker --
recorded in `symbol_directory_runs`, previous rows keep serving -- and the post-refresh prune that
removes delisted symbols is skipped below `symbolDirectoryMinPruneRows`, so a truncated provider
response cannot empty the directory. `GET /symbols?q=&limit=` serves it with the relevance tiers
above expressed in SQL and ordered by market cap; it is a single indexed query, so it sits outside
the `/scan` in-flight admission counter rather than queueing behind full-universe scans.
`lib/symbol-directory-service.ts` is the Next boundary, with its own two-second timeout because a
slow directory must fall through to Yahoo rather than stall the search box.

Sector and industry ride the same table on a **separate two-day cadence**. A
`SymbolClassificationWorker` refreshes `symbol_directory.sector` / `.industry` every
`SCANNER_SYMBOL_CLASSIFICATION_REFRESH_MS` (48h), fetching only `name`, `type`, `sector` and
`industry` from the same America scan. The split is the point: a listing's name, venue and market
cap turn over in hours, but a company's sector effectively never changes, so re-asking six times a
day would be provider traffic buying nothing -- and keeping the passes apart means a slow
classification scan can never delay a listing correction reaching search. The two cadences share a
table without fighting because `upsertSymbolDirectory` names its columns explicitly: an
`INSERT ... ON CONFLICT DO UPDATE SET <explicit list>` never touches a column absent from both
lists, so the 6h identity pass leaves classification alone, and `classification_fetched_at` records
the second cadence's freshness independently of `fetched_at`. The write is an `update ... from
unnest(...)` joined on the primary key -- never an upsert -- so classification cannot resurrect a
symbol the directory's prune has removed, and a blank upstream field coalesces to the stored value
rather than erasing it. Runs are recorded in `symbol_classification_runs`; a failure is swallowed
and the previous rows keep serving.

The 6h identity pass also owns two columns the details pane needs for funds (migration
`041_symbol_directory_fund_details.sql`). `instrument_typespecs text[]` holds TradingView's subtype
tokens (funds `{etf}` 6,080, `{closedend}` 395, `{unit}` 194, `{reit}` 1; stocks `{common}` or
`{preferred}`; depositary receipts arrive as `['']` and are stored as `{}`), because `type =
'fund'` alone would count closed-end funds and unit trusts as ETFs. The upsert sends each row's
tokens comma-joined and splits them with `string_to_array(x, ',')`, the `index_ids` encoding, since
`unnest` flattens a 2-D array; the parser drops comma-bearing tokens. NULL in the column means only
that no v2 pass has written the row, and the lookup returns it as `typespecs: null` so the app falls
back to Yahoo instead of reading every unwritten fund as a non-ETF. `nav_total_return jsonb` holds
the six NAV total-return periods (`1M 3M YTD 1Y 3Y 5Y`); it is SQL NULL when all are blank (every
stock and depositary receipt, and funds such as CHIP) and the writer never sends the JSON text
`null`. Both columns are overwritten rather than coalesced: the returns move every trading day, so
a stale value is a wrong number, while null only hides the pane's Price | Total switch, as
TradingView does. Adding them raised the directory response from 2.59 MB to 3.79 MB decoded, so no
second, fund-only request was added. ETNs (`structured`) and mutual funds never reach the directory
(it carries only `stock`, `fund` and `dr`, and the scan leaves mutual funds out), so their block is
Yahoo's call. `SYMBOL_DIRECTORY_SOURCE_VERSION` moved to `tradingview-directory-v2`; the bump cannot
shrink the directory, because the prune deletes rows of another version only after a successful
upsert of at least `symbolDirectoryMinPruneRows` has restamped every live listing.

`GET /symbols/classification?symbols=A,B,C` serves a bounded batch of exact symbols (indexed
primary-key probes, so it sits outside `/scan`'s admission control like `/symbols`). It returns one
row per requested symbol the directory lists, classified or not, shaped `{ symbol, instrumentType,
typespecs, sector, industry, classificationFetchedAt, navTotalReturn }`; unclassified rows come
back because the pane needs their type to choose between Performance and Returns, and only a symbol
the directory does not list is absent. The route attaches `classification` only when the row has
a sector or an industry. `/api/asset-details` fetches it through `fetchSymbolClassification` **beside** the
Finnhub/Yahoo fan-out rather than inside `loadStockDetails`: that loader throws when Finnhub is
unconfigured or failing, and a provider outage must not hide a sector already sitting in our own
database. When `SCANNER_URL` is set and the lookup fails with anything but a 4xx (a 5xx, a timeout,
a refused connection), the answer is built without the row, so it has Yahoo's block kind and no
sector, and it is cached for 60 seconds in that process only: no Redis write and `s-maxage=60`. A
scanner blip therefore cannot show an ETF such as CHIP as "Performance" for the 15-minute TTL. An
unset `SCANNER_URL` (a steady state) and a 4xx (the scanner's final answer for that ticker) cache
normally. It merges onto `AssetDetails.classification` -- deliberately not into `fields`, which
renders as the key-stats table -- and the cache version is `v5`: `v4` added `classification` so no
`v3` entry could serve the pane a fallback for its whole 15-minute TTL, and `v5` adds `performance`
so no `v4` entry can hide the Performance / Returns block for a TTL. The details pane renders `sector · industry` under the
company name, falling back to the per-asset-class description (`Stocks · Equity`, `Crypto · Spot`)
for crypto, forex, futures and anything the directory does not carry. See
`design/DESIGN.md` § Symbol classification and § Symbol performance.

The scanner renders in the chart's theme. `useChartTheme`
(`features/chart/lib/use-chart-theme.ts`) reads `theme` from the
`procharting.chartPresentation:v1` cache, the same cache the chart restores its first
paint from, and subscribes to `storage` so a layout saved in another tab repaints the page.
The key lives in `chart-presentation-storage-key.ts` so the hook, which the root layout's
`EmailConfirmationGuard` also loads, does not pull the chart's timezone and style catalogues
into every route.
The server snapshot is `DEFAULT_CHART_THEME` (light), which the chart's own default also
references. `ScannerClient` passes the theme to `AuthGate` and puts `.chart-terminal` plus
`data-theme` on its root for the design tokens; `.shell` then undoes the terminal's canvas
layout (flex column, `overflow: hidden`, viewport height on mobile) so the document scrolls
under the sticky topbar. `scanner.module.css` has no palette of its own.

The scanner UI owns a searchable TradingView-style filter catalog and
operator/value editor. Common market, currency, price, change, high/low, volume,
and traded-value fields remain usable across normalized asset groups. The stock
provider additionally supplies optional classification, liquidity, extended-hours,
performance, technical, company-size, valuation, growth, profitability,
balance-sheet, dividend, analyst-rating, and earnings-date metrics. These fields
are grouped and marked `Stocks` in the catalog rather than widening the compact
default table. `lib/scanner.ts` shares the numeric and date field definitions with
the UI, validates up to 100 structured filters, and applies numeric/date
comparison and range operators or text equality/contains operators after provider
normalization. A row missing a selected optional metric is excluded; missing
fundamentals are never normalized to zero. TradingView earnings epoch values are
normalized to milliseconds and edited with browser date inputs. Older preset JSON
without `fieldFilters` remains valid and is migrated into the structured list when
loaded.

All scanner numeric query paths use the same `parseScannerNumber` boundary. In
addition to regular decimal and scientific notation, it accepts case-insensitive
`K`, `M`, `B`, and `T` suffixes (including decimal forms such as `1.5B`) and comma
grouping. This applies to legacy price/change/traded-value ranges and both sides of
every structured numeric range. The editor uses text inputs so suffix letters are
preserved in active chips and saved presets; date and text filters keep their
separate parsing paths.

The scanner's presentation layer mirrors TradingView's high-density stock-screener
hierarchy without copying its brand shell. A curated starter rail keeps frequently
used filters visible before selection and routes each chip into its subject preset menu
when one exists, otherwise into the validated shared editor; an applied starter becomes a
dark editable/removable chip. The
table has client-owned data views for Custom, Overview, Performance, Technicals,
Extended hours, Valuation, Dividends, Profitability, and Income statement. These
views select columns from the already-normalized `ScannerRow` returned for the
continuously accumulated server-paginated result set; they do not introduce a second query or data
contract. Market Cap and P/E headers in the Custom and Valuation views use the
shared server-side sort contract, so sorting occurs before pagination. Optional
fundamental values stay at the end in both directions instead of allowing blank
cells to lead the result set. Missing stock-only cells display an em dash.
TradingView's optional `logoid` is normalized into a source SVG URL for company
identity. Binance and
Bybit rows resolve their base asset through the same CoinCap icon rules used by
chart symbol search and watchlists. `lib/assetIcons.ts` owns those URL rules and
the shared two-character fallback label. Scanner and chart renderers keep that
fallback beneath each provider image and hide only an image that fails, so stocks,
indices, crypto, futures, expressions, and unknown symbols always retain an icon.
The table's first identity column stays sticky and filters/table views scroll
independently on narrow screens.

The technical catalog exposes one TradingView-style `Full Name (SHORT)` entry
per indicator, including both Average True Range variants. SMA, EMA, RSI, ATR,
and ATR percent editors expose their supported Length list; every technical
editor exposes 1 minute, 5 minutes, 15 minutes, 30 minutes, 1 hour, 2 hours,
4 hours, 1 day, 1 week, and 1 month. Applied chips display the short name plus
the selected length and timeframe. SMA Cross and EMA Cross expose Fast length,
Slow length, Timeframe, and Crossed up/down Direction controls, defaulting to
the chart's 9 / 21 periods, and their chips include both periods and direction. Saved presets
retain those parameters, and
legacy `sma20`/`sma50`/`sma200` and `ema20`/`ema50`/`ema200` preset fields migrate
to canonical fields without changing their period. The MCP `scan_market` path
uses the same validation, dynamic-column collection, and provider requirements.

Crypto normalization includes only USD-equivalent quote markets (`USD`, `USDT`,
`USDC`, `FDUSD`, `TUSD`, and `DAI`) so traded-value filters and ordering remain
comparable across crypto venues and Yahoo assets without inferred FX conversion.

`lib/marketCatalog.ts` owns the stock and index seeds shared by chart symbol
search and the scanner. This removes duplicate catalog definitions without
changing dynamic Yahoo search or exchange catalog behavior. Crypto search is not a stored
allowlist: the browser hydrates Binance and Bybit spot/perpetual rows from same-origin `/tickers`
routes backed by live exchange instrument catalogs. Binance USD-M discovery accepts active
`PERPETUAL` and `TRADIFI_PERPETUAL` contracts, so a newly listed market enters search after the
catalog cache refresh without a code release. The scanner covers
every venue the chart currently routes, but it does not claim feeds for forex,
bonds, options, traditional futures, or a licensed whole-market US equity
universe. Those require new provider boundaries rather than inferred rows.

Scanner presets use `procharting.scannerPresets` in localStorage so they work
when Supabase is absent or the user is signed out. Signed-in sessions merge and
upsert the same preset ids through `public.scanner_presets`, introduced by
`infra/supabase/migrations/004_scanner_presets.sql`. A selected screen remains
attached while its markets, search, filters, sort, name, reset state, or data
view changes; Save updates that same id instead of creating a duplicate. The
saved definition contains the filter state and selected table-view id, while
pagination, refresh state, and open dialogs stay transient. The JSON column also
accepts the previous filters-only account shape, and local preset objects without
a table-view id default to Custom, so this expansion needs no database migration.
Row-level policies remain responsible for owner-only select, insert, update, and
delete. Sync completion messages are revision-guarded so an in-flight account
operation cannot hide newer unsaved changes. A sync failure never removes the
local copy or blocks market scanning.

## Recent Stock Symbol Note

Standalone chart app stock symbols are app-local `SymbolSearchOption` entries prefixed with
`STOCK:` in `app/procharts/features/chart/components/chart-workspace.tsx`. Symbol search,
snapshots, and extended-session quotes remain Yahoo-backed server operations, while historical
and regular-session candle reads are authoritative only after the market-data lake persists them in
Postgres; HTTP, SSE, and MCP fail closed rather than serving a direct row when the lake is missing or
unavailable. Alpaca-compatible US equity history uses consolidated SIP rather than IEX;
live/forming candles remain Yahoo whole rows until SIP is both entitled and calendar-complete.
Regular-session hourly construction is anchored at 09:30 New York and respects early closes, while
higher aggregates retain their existing Yahoo-compatible keys. Indices and international symbols
remain Yahoo. The browser candle tuple shape is unchanged, Yahoo 4H/8H/12H aggregation remains
available, and the stock SSE relay now polls canonical per-timeframe lake rows every ten seconds
because Yahoo exposes no supported public stock WebSocket. Its process-local map shares in-flight
promises only; Redis never stores candle arrays, and Zustand remains limited to low-frequency
workspace controls while pane state owns the candles. Active stock identity enrichment
follows every transition, including initial saved-layout restoration: a safe stock-only fallback is
inserted synchronously, exact symbol search restores the current issuer (including international
symbols), stale requests are aborted, and optional Finnhub logos are accepted only when the profile
name and logo path both match that issuer. This prevents reused tickers such as current `NYSE:P`
from inheriting stale Pure Storage/Pandora artwork while still updating every logo surface together
when a trusted image exists. The asset-details boundary continues using Finnhub profile/basic
metrics for the standardized fundamentals panel. Stock display formatting intentionally treats
empty quote assets as plain equity tickers (`AAPL`, not `AAPL/`) and labels stock instruments as
equity. Presentation copy uses neutral `Stocks`, `Indices`, and `Indices · Market` labels, and
browser-visible stock API errors do not expose upstream provider branding; provider names remain
internal routing/documentation details. This does not change saved-layout, Supabase,
renderer-package, or crypto-market routing boundaries.

The Symbol search dialog keeps its full mixed instrument catalog in the browser and asks two
endpoints for what the catalog cannot answer. `/api/symbols/search` comes first, after a 120 ms
debounce: it reads the local `symbol_directory` snapshot through the scanner service and returns
ranked US equities, ETFs and depositary receipts with a market-cap weight. `/api/stocks/search`
(Yahoo) is a second hop, taken only when the directory returns fewer than
`SYMBOL_SEARCH_SUFFICIENT_RESULTS` rows, and it remains the authority for indices, international
listings and exact single-symbol identity. Both merge into the same catalog under the internal
`STOCK:`/`INDEX:` routing prefixes, while the dialog and command bar expose only the public ticker.
Each request carries an `AbortController` so a superseded keystroke frees its socket, and a query
already resolved this session is skipped outright -- its rows are still in the catalog, so re-asking
would only flip the status back to "Searching...". A query that already has an exact non-equity
ticker match, such as a typed `BTCUSDT`, issues no request at all.

Both entry points open the dialog on an empty query. An empty query lists the last 20 symbols
picked in the dialog, newest first and filtered by the active category tab, and the status row
reads "Recent searches"; with no recent pick for the tab it falls back to the curated catalog.
`handleSymbolSearchSelect` records every pick, in chart and watchlist mode, through
`features/chart/lib/symbol-search-recents.ts` (`addRecentSymbol`: dedupe, newest first, cap
`MAX_RECENT_SYMBOLS`) and stores the whole `SymbolSearchOption` under
`procharting:symbol-search-recents:v1` in localStorage, because live search rows are kept in memory
only and a reload could not otherwise restore their names and logos. The list is per browser; it is
not synced to the account and is kept on sign-out.

Search ranking lives in `features/chart/lib/symbol-search-ranking.ts` and is unit tested. Tiers, in
order: exact ticker or base, exact name, **ticker prefix**, name-initials acronym, name prefix,
name-word prefix, ticker substring, name substring, metadata. Ticker prefix deliberately outranks
name prefix -- the previous inline scorer had these inverted, so `aa` ranked every company merely
*named* "Aa..." above `AA` and `AAPL`. Inside a tier the order is: the exchange half of an
`EXCHANGE:TICKER` query, then `popularity`, then the shorter ticker, then catalog order.
`popularity` is log-scaled so one comparator orders every asset class -- `log10(marketCap)` for
directory rows, a positional weight for the curated crypto and stock seeds. Queries are
diacritic- and punctuation-normalized. For crypto rows, TradingView's terminal `.P` syntax is
normalized to the underlying ticker and restricts matches to futures, so `SKHYNIXUSDT.P` resolves a
live-catalog perpetual without allowing a same-ticker spot row to win. Non-crypto tickers ending in
`.P` keep their literal suffix and remain searchable. The visible list is capped at
`SYMBOL_SEARCH_RESULT_LIMIT`
(50) while the status row reports the full match count, so a one-character query no longer paints
thousands of DOM nodes. While a lookup is in flight the result area reads "Searching..." rather than
"No symbols found", which previously contradicted the status row directly above it for the whole
request window.

Stock search keeps Yahoo Finance as the discovery and relevance source, then
performs one best-effort TradingView global-scanner request containing only the
returned stock tickers and the `name`/`logoid` columns. Yahoo exchange labels and
international suffixes are translated only at this identity boundary (for example,
`APC.DE` on XETRA becomes `XETR:APC`); market-data symbols remain unchanged. Valid
logo ids become direct TradingView CDN SVG URLs only when their distinctive slug
tokens match the current company name or nontrivial ticker; mismatched reused-ticker
artwork is omitted. Search-cache keys are versioned so earlier regional misses and
unvalidated logos are not reused after deployment. The
client enriches existing seed rows that lack an image while preserving any stronger
Finnhub/provider logo, so an already-curated ticker such as `AAPL` gains its logo as
soon as search returns rather than only after selection.

## Main Chart Brand Overlay

The primary price pane's instrument legend owns the chart brand mark. In
`renderInstrumentLegend`, the supplied
`public/procharts_logo_transparent_vector.svg` replaces the former Buy/Sell
action row with a non-interactive, accessibility-hidden image; split-layout
secondary panes keep their instrument legends but do not repeat the logo. The
`showChartLogo` chart setting controls this row in both the legend context menu
and chart settings. Restoring an older saved layout maps its legacy
`showBuySellButtons` preference to `showChartLogo` and removes the retired key,
so existing visibility choices survive without restoring trading actions.

`.chart-brand-badge` keeps the former control row's 34px footprint (32px on
small screens) but is visually transparent: it has no background, border,
radius, backdrop blur, or card shadow. The image adds a compact navy
alpha-following contour and cyan edge highlight, while the one-shot gloss uses
the same SVG as a CSS mask so the sheen is painted only inside the letters and
icon. Reduced-motion mode removes the masked sweep while retaining the static
contour. `.chart-brand-row` fixes the indicator-legend collapse/expand chevron
immediately after the badge, so changing legend values and hover-revealed row
actions cannot move the control. Price-indicator legend clearance reserves the
extra row only in pane zero; mobile breakpoints add clearance when the full OHLC/change line wraps to
two or three rows. This prevents duplicate branding, empty vertical gaps in
split layouts, and collisions at 360px without hiding chart data. The overlay
change does not alter renderer, candle, or trading-panel boundaries.

## Market Session and Extended-Hours Quote

Yahoo-backed instruments carry a trading session. `app/api/stocks/_lib.ts` parses
`meta.currentTradingPeriod` into `tradingWindows` (pre/regular/post, epoch ms) and
`meta.hasPrePostMarketData`, then `getMarketSession()` resolves the current window
into `'pre' | 'regular' | 'post' | 'closed'`. Symbols Yahoo gives no windows for
stay `'regular'` rather than being reported shut. `deriveMarketSessionQuote()` adds
the extended-hours print: the last candle inside the active pre/post window, with
its change measured against the **last regular close** (`meta.regularMarketPrice`,
falling back to the newest non-extended candle) — the same base TradingView quotes
pre/post moves against.

`fetchYahooChartData` takes an `includePrePost` option. Both of its consumers reach it
through `app/api/stocks/session-chart.ts`, whose `loadSessionChartShared` is the one
place an extended chart is fetched: a 9-second module-level cache that also serves the
in-flight promise, so a burst of concurrent callers collapses onto one upstream request
and a symbol that is both charted and watchlisted costs one, not two. The SSE relay
(`app/api/stocks/stream`) emits one `session` event per symbol every ten-second poll
alongside one batched set of revised canonical lake rows per symbol/timeframe.
Extended prints are used only by `deriveMarketSessionQuote()` and never enter the
persisted regular-session candle series.

`/api/stocks/snapshots` carries the session field always, and the extended *move*
(`extendedChangePercent`, not the price) only under `extended=1`, which the watchlist
sends only while its Ext% column is on. Even then the extra intraday request is issued only for the symbols whose *daily*
snapshot already resolved to `pre`/`post` — during regular hours and when closed the
endpoint costs exactly what it did before — and runs in bounded waves rather than fifty
at once. A failed extended lookup degrades to a snapshot with no extended fields, never
to a failed response. The `extended` flag is part of both the in-process and Redis cache
keys, so the two response shapes can never serve each other.

In the browser, `stockSessions` (keyed by bare ticker) holds the relay's readout.
The instrument legend renders the session glyph in place of its old always-green
dot plus a `Pre-market 312.15 +2.77 (+0.90%)` chip, the right-bar details block
repeats the extended quote under the regular one and reports the real session in its
status line, and watchlist rows show the glyph in their leading 12px marker column
for non-regular sessions — plus, with the ⋯ menu's Ext. hours change % column on, the
move itself in the opt-in Ext% column, fed by `extended=1` snapshots rather than by the
relay, since the relay only covers charted symbols. Continuously-traded venues are untouched: with no session
entry they read as `'regular'`, which is the same green dot as before. The visual
spec is `design/DESIGN.md` → "Market session" (`session-glyph`, `session-quote`,
`watchlist-extended-column`),
drawn in `design/gallery/components/market-session.html`. Plotting extended-hours
candles (TradingView's ETH session toggle) is deliberately not part of this: the
readout is live, the history is not.

### Pane freshness (`session-stale`)

The session glyph reports the **market**, not the feed, so on its own it cannot
distinguish a pane painting the current bar from one still painting the previous
session's. That gap was the user-visible half of the opening-bell bug fixed in
PR #454: a green *Market open* dot beside a legend reading the prior session's OHLC.

`isPaneTailStale` (`features/chart/lib/candle-series.ts`) closes it, and the instrument
legend renders a `Stale` chip beside the symbol when it does. The pane is stale when
**two facts hold, tested in this order**:

1. **The feed has reported that it is not vouching for the series, and has for at least
   one delivery grace.** The pane carries `feedUnconfirmedSince`, a `{ seriesKey, since }`
   stamp maintained by the single `setChartPanes` fold through
   `reconcileFeedUnconfirmedSince`: it starts on the first tick `feedStatus` is
   `degraded` or `offline`, or `live` over a relay `tailState` of `fresh-unverified`
   (`pane.tailUnverified`); carries through `connecting`; clears on a verified `live`;
   and drops with the series identity, exactly like `settledHorizon`. No writer sets it,
   which is the point -- there are some twenty `feedStatus` writers.
2. **The newest bar's interval closed more than one grace ago** (`selectOpenBarClose`,
   asked about a clock shifted back by the grace plus the hourly-aggregation lag), and
   **no more than seven days ago** (`PANE_STALE_MAX_TAIL_AGE_MS`, floored at two
   intervals).

Why positive evidence first, and why this shape:

- **A healthy feed can never light it, with no calendar anywhere.** The first cut was
  keyed off the relay's market session and the clock alone, and it lit on perfectly
  healthy panes routinely: 234 consecutive minutes on PBJ 1m (no print), 43 minutes after
  the bell on PBJ 1D (no print yet), every weekday 21:00-22:00Z on every commodity and bond
  future (the CME halt that Yahoo's 24-hour `regular` window does not model), and all
  weekend on any pane whose session had not been reported. All of those score `fresh` in
  the lake -- its tail correction window is anchored to the stored newest bar
  (`tailCorrectionStart` in `gapfill.ts`) and always returns it -- so the relay says
  `live`, the stamp never starts, and the clock is never consulted.
- **Not the market session.** The relay's `session` event comes from
  `loadSessionChartShared`, the same Yahoo request whose failure the chip exists to
  report. Gating on it kept the chip dark through exactly that outage, and a report stuck
  at `closed` from before an outage kept it dark through the following session. The glyph
  still reads the session -- and `session-chart.ts` now passes `allowEmptyCandles`, so an
  empty chart that carries `currentTradingPeriod` reports a real session instead of
  nothing -- but the chip does not.
- **Not `candlesConfirmed`.** That flag is authority: cleared the moment a socket drops,
  restored on reconnect, and already spoken for as the candle-alert gate. The chip needs a
  lapse that persists and ages, which is what the stamp is.
- **The empty-chart outage is visible only through `tailState`.** Yahoo's empty-chart
  shape returns `[]` rather than throwing (`upstream/stocks.ts`), so the lake scores it
  `fresh-unverified`, collapses that onto `fresh` for the legacy `x-market-data-refresh`
  header, and the relay's `state` is therefore `live` -- by design, since for a delisted
  symbol that is the correct answer and `state` gates alerts and the toolbar dot. The
  relay carries `tailState` **beside** `state` on the `status` event (never as a third
  `state` token), and the stamp treats `live` + `fresh-unverified` as not vouching.
- **The receipt in the lake is what makes `fresh-unverified` trustworthy per-request.**
  `procharting-app` runs two replicas, `STOCK_STREAM_POLL_MS` equals
  `tailRefreshBucketMs` (10s), and poll phases are stable, so with two relays charting one
  series the same one loses the tail claim on every bucket and scores `deferred` for ever
  -- never observing the empty answer. `getLakeCandles` therefore consults
  `wasWindowFetchedRecentlyWithBars` on a deferred refresh of a populated series: if no
  completion of the shared `(0, 0)` claim obtained a bar in three buckets, the deferral is
  reported as `fresh-unverified`. Bars, not completions -- `wasWindowFetchedRecently` has
  no `bars` predicate and would read the outage's own zero-row completion as a fetch. Both
  tokens are already in the app's `UNPROVEN_TAIL_STATES` and both collapse onto `fresh`,
  so no other consumer moves and either image may deploy first. A relay on an older lake
  simply never sees `fresh-unverified` on the losing replica.
- **The grace, spent twice.** `PANE_STALE_GRACE_MS` is three `STOCK_STREAM_POLL_MS`
  (30s). The lapse must be that old because `MAX_STREAM_DURATION_MS` closes every relay
  stream after 14 minutes and `handleStreamError` drops every stock pane to `offline` for a
  second or two, roughly a hundred times a night. The bar must have closed that long ago
  because stock bars arrive on a poll, not a push; without it a 1m pane would be stale for
  the first seconds of every minute and `WIDGETBAR_QUOTE_POLL_MS` would make it blink.
- **The age cap separates an outage from a series that ended.** A delisted symbol, or one
  halted past Yahoo's seven-day 1m retention, answers `fresh-unverified` for ever and its
  chart is correct (`docs/findings-delisted-symbols-confirmed-fresh.md`). On the wire that
  is byte-identical to a dark upstream; the tail's own age is the discriminator, so the chip
  self-extinguishes instead of decorating a correct chart for months.
- **Only panes with a transport that can vouch are judged.** A Yahoo venue on the relay;
  a crypto venue (the allow-list is derived from `CRYPTO_WEBSOCKET_VENUES`) on its own
  socket, whose activity watchdog and `onVenueState` feed the same `feedStatus`. A symbol
  *expression* has neither -- and its only `degraded` writer is the bootstrap's
  expression-only branch, with nothing that ever writes `live` back, so judging it would
  light every ratio chart that once failed confirmation, permanently.
- **Never on a replay-truncated series**, via `isReplayTruncating` rather than
  `replay !== null`: an armed picker is still painting live candles.
- **The hourly-aggregation lag** (`getAggregationLagMs`, +1h on 4h/8h/12h Yahoo venues),
  because the lake aggregates session-anchored hourly rows into epoch-aligned buckets.
- **Derived at render, never stored.** The legend keeps a 30s tick of its own so a lapse
  that produces no candle and no event still crosses the grace on screen.

What it does not catch, stated so this document does not overclaim a third time: a lake
whose upstream keeps answering with rows that are merely old -- the shape of PR #454
itself -- vouches every tick and reads exactly like a quiet symbol; only an independent
price could tell them apart, and that is not built. A Yahoo-only outage on a US equity
with Alpaca credentials is masked while the Alpaca leg keeps returning settled rows
(`fetchStockCandlesForPersistence`). And the lake scores `degraded` when either provider
leg rejects, so an Alpaca-only fault lights every closed-bar stock pane after a grace -- an
infrastructure fault, not a healthy-feed false positive, and the toolbar dot already
reports it.

The word changed from *Delayed* to *Stale* with the condition: the chip can now light
beside a grey *Market closed* glyph when the feed dies overnight, and "delayed" would be
false there. Scope is the instrument legend. Watchlist rows are untouched on purpose: they
read the quote plane, which stayed *correct* throughout that bug -- the report was the two
planes disagreeing -- so marking them would invert the signal. Spec in
`design/DESIGN.md` -> "Market session" (`session-stale`); covered by
`tests/candle-series.test.mts` (selector and fold, one failing case per guard),
`tests/stock-stream-route.test.mts` (`tailState` on the wire; a `session` event for an
empty chart), `services/market-data/tests/gapfill.test.mts` (the receipt), and
`tests/e2e/pane-stale.spec.ts` (the wiring, under a fake clock).

## Price Tick Flash

Polled quotes flash their direction when the number changes: `PriceFlash` in
`features/chart/components/chart-workspace.tsx` wraps the value, remembers the previous one in a ref, and sets an
`is-up`/`is-down` class on change. A component rather than a hook, so it works inside
the watchlist row map and a re-render that does not move the price costs nothing.
Applied to watchlist row prices (table and compact) and the right-bar details quotes
including the extended-hours one; **not** to the chart legend or price-scale label,
which retick many times a second on crypto.

Two guards keep it a pulse: the first paint never flashes (a mounted value has not
changed), and a change arriving while a flash is still running is absorbed rather than
restarting it — the charted symbol's row is fed by the live socket, not the 5s poll, so
without that ceiling it would strobe. `PRICE_FLASH_MS` mirrors `--motion-flash` (520ms).

The visual is a tint layer behind the digits (`.price-flash::before`) whose **opacity**
animates; the colour lives in a normal rule. That split is required, not stylistic:
`color-mix()` inside `@keyframes` does not survive the CSS build — Lightning CSS drops
the `from` frame and the flash silently renders as nothing. Animating opacity is also
the compositor-friendly path. `prefers-reduced-motion: reduce` removes the animation.
Spec: `design/DESIGN.md` → "Price flash", drawn in
`design/gallery/components/price-flash.html`; `--motion-flash` joins `--motion-fast`
and `--motion-ui` on `:root` (motion is theme-independent, like the type tokens).

## Yahoo Finance Index Catalog

Yahoo Finance index symbols use the app-local `INDEX:` prefix and share the same
same-origin Yahoo candle, snapshot, and SSE polling routes as `STOCK:` symbols.
The shared route validation permits the Yahoo index forms used by the provider,
including caret-prefixed symbols such as `^GSPC` and international symbols such
as `000001.SS`; it remains character-restricted before a request URL is built.
`/api/stocks/search` preserves Yahoo `INDEX` results as `kind: 'index'`, so any
index that Yahoo search returns is placed in the Indices tab. The browser also
ships a verified 43-index global starting catalog for discovery without a query.
Indices have their own category, public label, and market description, but do
not request stock fundamentals or Finnhub logo/profile enrichment. They retain
the Yahoo transport rather than introducing a second provider, and no saved
layout, credentials, auth, Redis schema, or renderer-package boundary changes.

## Recent Volume Footprint Note

The standalone chart app now includes a `volume-footprint` chart style in `app/procharts/features/chart/components/chart-workspace.tsx`. Rendering remains app-local on the main price canvas: `app/procharts/lib/volumeFootprint.ts` converts existing OHLCV klines into approximate per-candle price rows, buy/sell volume estimates, delta, POC, value area, and diagonal imbalance markers. This is intentionally not a native exchange bid/ask footprint feed; no server route, `.env`, saved-layout schema, auth, or lower-level renderer package changed.

## Recent Session Volume Profile Note

The standalone chart app includes a `session-volume-profile` chart style, matching
TradingView's chart type of the same name. It replaces the price series outright:
the pane paints one volume-by-price histogram per trading session and no candles.

`app/procharts/lib/sessionVolumeProfile.ts` holds the math — sessions cut on the
exchange-local calendar day (`VENUE_TIME_ZONE`, not the chart's display zone),
24 equal-price rows across each session's high-low, each source bar's volume spread
across the rows its high-low touches, and TradingView's documented value area: 70%
expanded one row at a time from the POC, stopping *before* the running total would
pass the target, which is why a finished value area covers slightly under its
percentage rather than over. Up and down volume follow TradingView's documented
rule — the whole of a source bar's volume goes up when it closed at or above its
open. Deliberately **not** the footprint's taker-buy calibration: that would diverge
from TradingView and would make Binance behave unlike every venue that cannot
report aggressor volume.

A session needs more bars than a coarse pane has. TradingView's own lower-timeframe
table sends every chart resolution of 241 minutes and up to 60-minute source bars,
so `use-session-volume-profile-sources.ts` fetches an hourly series for `4h`, `8h`,
`12h` and `1d` panes, independently of the pane's own timeframe and shared through
the existing `CandleRequestPool`. Panes at `1h` and below profile their own bars.
Pages land progressively and stop at 250 sessions, TradingView's ~6,000-row cap.

Above `1d` a bar spans several sessions, so there is nothing for a per-session
profile to attach to — the structural reason TradingView's chart type stops working
above 1D. The chart-type menu marks the row unavailable at `1w` and `1M` through
`MenuOption`'s new `getUnavailableReason` prop (inert, unlike `locked`, which stays
clickable to open the sign-in dialog), and the painter falls back to candles if a
persisted layout restores the style there, rather than leaving an empty canvas. The
selection survives the round trip, so dropping back to `1d` restores the profiles.

The style is **not** in `NON_STANDARD_CHART_STYLES`: price indicators still overlay
the profiles, as they do on TradingView. The top-left legend swaps its OHLC block
for the hovered row's up, down and total volume, coloured like the two bar segments.
Geometry was measured off a TradingView recording of BINANCE:BTCUSDT;
`tests/session-volume-profile.test.mts` pins the math to that render's own rows, and
`tests/e2e/session-volume-profile.spec.ts` is the first spec in the suite that
switches chart style at all.

Colours are TradingView's factory values rather than the recording's, which came from
a customised chart: Material Cyan 400 `#26c6da` for up volume and Material Pink 400
`#ec407a` for down, at 0.75 inside the value area and 0.5 outside, with the session
box the up hue at 0.05. The point of control takes the theme's own foreground
(`palette.textBright`), matching TradingView's `#0F0F0F` on light — the row it marks
is already the longest one, so it needs no signal colour.

## Recent Chart Interaction Note

Oscillator indicator panes are separate stacked canvases below the main
price canvas. Their mouse hover events feed the same ref-backed pane hover
state as the main chart canvas, keeping the TradingView-style vertical
crosshair synchronized across the full pane stack while horizontal value
guides remain scoped to the hovered canvas.

Visible oscillator indicator legend rows are portalled into each chart pane
stack and positioned from their lower-pane row refs. This keeps the compact
TradingView-style name/value/action label pinned to the top-left of the
indicator pane instead of floating inside the price pane legend layer.

## Chart Render Loop Contract

`ChartWorkspace` owns one `requestAnimationFrame` loop, and it is the only
caller of `drawChart` and `drawIndicatorPaneCanvas`. The loop repaints **only
when the canvas is marked dirty** — it previously repainted every pane on every
frame unconditionally, which kept a core busy on a chart nobody was touching.

Anything that changes what the canvas shows must mark it dirty. There are three
routes, and new code has to use one of them:

1. **A React render.** The component body sets the flag unconditionally. This is
   the catch-all, and it is why replay steps, live bars and indicator recomputes
   repaint correctly even though none of them appear in the render effect's
   dependency array.
2. **A pointer move.** `updatePaneHoverAtPoint` and its indicator-pane twin write
   `paneHoverStatesRef` with no render at all, so they call `markChartDirty()`
   directly. Note the split: the crosshair follows the pointer continuously,
   while `requestLegendRender()` re-renders React only when the hovered _bar_
   changes. Those are two different cadences and must not be collapsed.
3. **Wall-clock drift.** "Countdown to bar close" is painted from `Date.now()`
   inside `drawChart`, so it is the one thing that goes stale with neither a
   render nor a pointer move. The loop ticks it at `COUNTDOWN_FRAME_INTERVAL_MS`
   (250ms), and only while some visible pane actually enables the setting.

A repaint that depends on none of the three will not happen. If a future feature
animates from a timer or a stream without touching state, it must call
`markChartDirty()` itself.

Phase 6.5 may group this state and its effects into custom hooks only when those
hooks are invoked directly inside `ChartWorkspaceContent`. A custom-hook setter
still schedules the workspace render and therefore trips route 1; moving the
same state into `ChartStage` or another child does not. The rolling extraction
order and completion gates lived in `PHASE6_ROADMAP.md`, closed 2026-08-19
(`git show f822765f:PHASE6_ROADMAP.md`).

The phase-6.5a price-scale extraction has a causal proof of that contract. A
keyboard `ArrowDown` route through `setScaleSettingsPaneIndex` produced two
setter-driven canvas paints before any pointer movement (first paint 16.4 ms in
the initial run and 33.8 ms after restoration). Severing only the unconditional
component-body dirty assignment reduced that route to zero paints while real
pointer movement still produced ten; restoring the exact extracted source
returned the setter route to two paints and pointer movement to 21. This proves
the custom-hook setter still relies on — and reaches — the parent-render dirty
route rather than adding a hidden repaint path.

Phase 6.5b repeated the causal proof through the extracted width setter. With
the marker intact, a `window` pointermove changed the widget bar to 420px and
produced two setter-driven paints, the first after 22.2 ms; a real canvas move
produced two further paints. Severing only the unconditional component-body
dirty assignment still changed the DOM width to 420px but produced zero setter
paints over 225 ms, while a real canvas move still produced one paint. Restoring
the exact parent source returned the intact result. The resize hook therefore
preserves route 1 without adding a private repaint path.

## Dismiss Layer Contract

"Click outside or press Escape to close" is owned by one shared stack in
`lib/useDismissLayer.ts`, not by per-surface `document` listeners. Registering a
layer takes a priority:

- `base` — the workspace-wide Escape sweep in `ChartWorkspace` (closes menus and
  panels, disarms the active drawing tool, clears the quick-search query).
- `popup` — a menu or flyout, such as the legend context menu or the price-scale
  settings menu.
- `modal` — a dialog that must win outright, such as `IndicatorEditorDialog`.

**Escape is routed, not broadcast.** Only the frontmost layers receive it: the
stack finds the highest priority currently registered and calls every layer at
that priority. Two open popups therefore both close, but an open popup stops the
base sweep from running underneath it. Before this existed, three independent
Escape handlers acted on one keypress, so dismissing a legend context menu also
disarmed your drawing tool and deselected the current drawing.

**Outside-pointer is deliberately still broadcast** to every layer. Those
handlers already scope themselves to their own container, and closing several
unrelated surfaces on a single outside click is the intended behavior.

A modal no longer needs `stopImmediatePropagation()` to outrank the workspace —
priority does that. Handlers are held in a ref, so a new closure each render does
not re-register the layer mid-keypress. `tests/e2e/dismiss-layer.spec.ts` pins
both halves of the split.

Wheel zoom is bound as a **native** `wheel` listener with `{ passive: false }`,
not as React's `onWheel` prop. React attaches `wheel`, `touchstart` and
`touchmove` to the root as passive listeners, so `preventDefault()` inside a
React wheel handler is silently a no-op and the page scrolls anyway. Touch
panning is the opposite case and is intentionally left on React's handlers: it
never calls `preventDefault()` and relies on `touch-action: none` in the CSS.

Status/OHLC and indicator legend left alignment is owned by
`app/procharts/app/globals.css`; both overlays use a tight
pane-edge inset to mirror TradingView's chart-relative legend placement.

Indicator gear actions keep only the target indicator id and pane index in
legend state. The selected indicator's shared settings fields render once in a
root-level `header-modal-backdrop` dialog, outside the height-capped legend
overlay. The dialog owns TradingView-style Inputs, Style, and Visibility tabs:
Inputs and color edits still apply live to the active indicator, while the
output-value and timeframe-visibility controls are dialog-local because those
options are not part of `ActiveIndicator` persistence. Opening captures a
shallow settings snapshot; Cancel, Escape, backdrop, and close restore it,
while Ok commits the live-applied values. Defaults applies the registry
defaults but remains reversible until Ok. The compact More actions menu remains
anchored to its legend row.

Pane separation lives in `chart-pane-stack` as a real grid gutter track
controlled by `--chart-pane-gap-height`. The gutter row doubles as resize
handle, so price and oscillator canvases stay separate rows with visible
TradingView-style divider instead canvas-drawn whitespace.

Initial chart loads, symbol/timeframe changes, and the Reset action share the
same app-local view-range initializer in `app/procharts/features/chart/components/chart-workspace.tsx`.
That initializer derives its right-side future slots from the loaded candle
count so the newest candle's center opens at approximately 80% of the logical
plot width, leaving about 20% working space on the right in every pane and at
every canvas size. While the full history and proportional offset fit, the
history backfill effect keeps requesting older pages and expands the same range.
At the 50,000-visible-slot hard limit, 10,000 slots remain reserved on the right
and the newest 40,000 loaded bars stay visible; older loaded bars remain
reachable by panning and continue to backfill on demand.
The half-pixel minimum bar spacing still caps manual wheel/touch zoom, and a
narrower range that backfills during leftward panning still shifts forward so
the user's visible dates do not jump. Saved custom ranges and subsequent
manual zoom/pan state otherwise remain independent of default/reset behavior.

## Bar Replay

Bar replay rewinds the chart to a chosen bar and steps forward through history.
Pure logic lives in `app/procharts/lib/replay.ts` (unit-tested by
`app/procharts/tests/replay.test.mts`); state, chrome and canvas marks live in
`app/procharts/features/chart/components/chart-workspace.tsx`.

**Truncate on read, never on write.** `pane.candles` is read by roughly two hundred
call sites and written by a bounded set — the initial fetch, the history backfill, and
the seven live-feed socket handlers. Replay leaves every writer alone and inserts one
derived layer instead: a `displayPanes` memo feeds `paneStatesRef`, `paneIndicatorSeries`,
`activePane`, the legend snapshot, the pane overlays and the layout map. Because replay
truncates from the **right**, index space is preserved — a view range, a drawing's
`logicalIndex` anchor and an indicator series all keep their meaning, and only
`candles.length` changes. Nothing below that seam knows replay exists.

The cursor is a **timestamp**, not an index: history backfill prepends older pages and
shifts every index, and the user can change timeframe mid-replay. `findReplayCursorIndex`
resolves the timestamp to the last bar at or before it.

Live socket bars keep arriving and keep appending to the untruncated array, which is
invisible behind the cursor. The one thing they must not do is scroll the chart, so all
seven feeds route their "is the newest candle in frame" check through
`shouldFollowLatestCandle`, which returns false while replay is active.

Picking a replay start point reuses the default latest-candle positioning invariant: the
cursor candle opens at approximately 80% of the logical plot even when the truncated
series contains fewer than the 18-slot minimum. Forward steps preserve that right margin
while the cursor remains pinned. If the trader scrolls away, replay leaves the range alone
until the cursor reaches the right edge, then resumes following.

**Intrabar update interval.** Selecting an interval shorter than the chart's own replays
each bar as it forms. For chart interval `I`, update interval `u` and a bar opening at
`T`, the sub-bars are fetched through
`features/chart/services/market-data.ts#fetchMarketCandles` with
`endTime = T + I - 1` and `limit = I / u`, cached per `symbol|timeframe|interval|barTime`,
and the next bar is prefetched so playback does not stall at bar boundaries. Each step
folds one more sub-bar into a partial candle: the open stays pinned, high and low are
running extremes, the close is the latest sub-bar's, volume accumulates. The final
sub-step returns the real bar rather than a re-aggregation, so no rounding drift is
introduced against the feed's own OHLC. With no sub-interval the sub-step count is 1 and
the same code path yields whole bars, so there is no second branch to keep in sync. A feed
that cannot serve the finer interval falls back to whole bars rather than blanking.

While a start point is being picked, truncation is suspended and the whole series is shown
with the future veiled — matching the reference, and making any bar pickable.

Replay is account-only. The header cluster that carries the button renders only for a
signed-in user, so for a guest the entry point is absent rather than inert.

## Overview

ProCharting is a next-generation financial charting library built for extreme performance. It leverages WebGPU compute shaders, multi-threading, and GPU-accelerated data processing to achieve 10x better performance than existing solutions.

## Core Architecture

### 1. Monorepo Structure

```
ProCharting/
├── packages/
│   ├── core/          # Main API and renderer orchestration
│   ├── prices/        # Provider-based market price client
│   ├── webgpu/        # WebGPU renderer with compute shaders
│   ├── webgl/         # WebGL 2.0 fallback renderer
│   ├── data/          # Data management and streaming
│   ├── types/         # TypeScript type definitions
│   └── utils/         # Shared utilities
├── app/
│   ├── procharts/     # The Next.js chart application (App Router)
│   ├── mcp-adaptive-swing-2026/   # MCP sweep output
│   └── mcp-backtest-2026-07/      # MCP sweep output
├── services/
│   └── market-data/   # OHLCV cache service (node:http + Postgres)
└── benchmarks/        # Performance tests
```

The application directory was `TEST/binance-chart-test` until 2026-08-10; it is now
`app/procharts`. The nesting depth is unchanged, so relative escapes out of the app
(`../../../packages/proscript`, `packages/mcp`'s `@/*` alias, and `next.config.ts`'s
pinned `turbopack.root`) resolve exactly as before.

The runnable product app is `app/procharts`, a standalone Next.js
live-market chart application outside the pnpm workspace. It owns the browser
UI used for local QA and for the public VM deployment. The old
Vite package demo has been removed so it cannot be mistaken for the product
app.

The App Router segment slots are populated as of 2026-09-04. Before that the app had no
`error.tsx`, `global-error.tsx`, `not-found.tsx` or `loading.tsx` anywhere, so an uncaught
render fault dropped the reader onto Next's unstyled default screen outside the terminal
frame. Now:

- `app/error.tsx`, `app/scanner/error.tsx`, `app/backtester/error.tsx`, `app/admin/error.tsx`
  and `app/auth/error.tsx` are per-segment boundaries, so a fault is contained to its route
  and `reset()` re-renders only that subtree.
- `app/global-error.tsx` is the last boundary for a throw in the root layout itself. It
  renders its own `<html>`/`<body>` and imports `globals.css` directly, because the layout
  that normally supplies both is what failed. It offers no retry: a root-layout fault usually
  reproduces, and a button that visibly does nothing is worse than a link that works.
- `app/not-found.tsx` uses the dashed `empty-state` card rather than the negative
  `route-error` one — a 404 is an absent page, not a failure (`design/DESIGN.md` § States).
- `app/scanner/loading.tsx` and `app/backtester/loading.tsx` mount the existing
  `WorkbenchShellSkeleton`. **`/` deliberately has no `loading.tsx`**: one there shifts
  hydration timing enough to break roughly eleven chart specs. The terminal keeps doing its
  loading state inside `AuthGate`, where it gates on `getSession()` rather than on route
  streaming.

All of them render through `components/route-error-screen.tsx`, which wraps its content in
`.chart-terminal`. That wrapper is load-bearing rather than cosmetic: the semantic colour
tokens (`--negative`, `--text-muted`, `--border-strong`) are declared on that class and not on
`:root`, so a screen rendered outside it resolves none of them and paints unstyled.

The standalone app's root Next.js layout owns the browser analytics boundary.
It loads Google Analytics through Next's `Script` lifecycle with measurement ID
`G-HW6ZYLMS7C`, so site-wide page loads initialize `gtag` from the app shell
without coupling analytics to chart rendering or market-data code.

The standalone app also owns Symbol search metadata for Binance spot pairs.
Curated pairs and dynamically fetched `/api/binance/tickers` pairs are
normalized into `SymbolSearchOption` records in `features/chart/components/chart-workspace.tsx`. The
`/api/binance/tickers` route joins Binance exchangeInfo symbols with Binance's
public asset metadata so fetched pairs carry the base asset's official
`logoUrl`/`fullLogoUrl` when Binance publishes one. Those Binance image URLs
are exposed to the browser through the same-origin `/api/binance/asset-logo`
proxy, which only accepts `https://bin.bnbstatic.com/*` image sources. The
Symbol trigger and Symbol search result rows render that proxied logo when
available. Crypto instruments then try TradingView's base-currency CDN SVG and the
shared `lib/assetIcons.ts` CoinCap slug rules; stock, index, and expression rows do
not issue crypto-logo requests. Missing or failed publisher images reveal a compact
venue-aware vector glyph, so every symbol surface retains a visible icon without
claiming that a generic mark is an official asset logo. The fallback ladder itself lives in
`features/chart/components/symbol-logo.tsx`: `SymbolLogo` builds a deduplicated
source list (the option's own `iconUrl`, then the TradingView CDN SVG, then the
CoinCap slug — the last two only for venues that have crypto logos), renders the
first, and walks to the next on `onError` through a `data-icon-source-index`
attribute, hiding the image once the list is exhausted so the venue glyph behind
it shows through. It is rendered from four places across two modules — the
instrument header badge, the symbol-search result rows, the watchlist rows and
the details widget — which is why it is a module rather than a closure.

The Symbol search exchange
column is separate from those asset-logo rules: the local
`features/chart/components/exchange-logo.tsx` component renders a decorative mark
beside the visible exchange name. The user-owned files in `public/exchanges` provide
the Binance, Bybit, Nasdaq, and NYSE SVGs, and the component maps each brand's spot,
futures, index, and display-label aliases onto the same file. Every other Yahoo or
future provider label receives a deterministic inline two-character SVG monogram and
palette. No exchange mark depends on a third-party favicon.

Canvas drawings in the standalone app are browser-local chart annotations, not
saved-layout state. `features/chart/components/chart-workspace.tsx` persists the `ChartDrawing[]` collection under
the standalone `procharting.drawings` localStorage key, hydrates it on page load,
and flushes the latest state during normal edits and browser refresh/pagehide.

Drawing saves reconcile against a fresh read of that key using
`features/chart/lib/drawing-storage.ts`. Each mounted workspace retains its last
acknowledged storage snapshot and applies only its local changes to the current
collection. A deletion on either side wins over an edit to that same drawing;
unrelated additions (including images) and edits survive. A saved deletion can
still be deliberately undone. Clean tabs do not rewrite an unchanged collection,
and the debounce reads the latest drawing ref when it fires. Failed reads/writes
do not advance the saved baseline.

`procharting.drawings.deletedIds.v1` separately stores deleted drawing IDs. The
in-memory baseline alone cannot distinguish an old release's resurrected record
from a new addition after the deleting tab reloads. Local deletions and observed
remote deletions therefore update this journal before the array write or baseline
advance. Hydration, including legacy-layout migration, and every merge exclude
journaled IDs even when an older client overwrites the entire drawing array.
Unrelated new drawings still merge normally. Undo/redo explicitly marks restored
IDs and retains that intent until both writes succeed, including when a prior
deletion's journal write succeeded but its drawing-array write failed. Deleted
IDs are not expired merely because the drawing no longer exists in the array.
Synchronization reads the journal before the array. It writes new deletion markers
first, publishes the drawing array, then clears markers for explicit restores;
storage-event reconciliation only adds markers until the array can be saved.

The browser `storage` event watches both drawing keys and reconciles other tabs'
changes with pending local edits.
It reads the current value rather than replaying potentially delayed event payloads.
Refresh/pagehide uses the same reconciliation and updates the local ref and state,
including when a page later returns from the back/forward cache. External changes
clear whole-collection undo history and remove selection of deleted drawings, so
an unrelated undo cannot restore another tab's deletion. Storage remains a plain
array compatible with existing installations. Updated clients protect journaled
deletions from legacy writes; old clients themselves require a refresh to read
the journal. Deletions already overwritten before any updated client observes
them cannot be inferred retroactively. These synchronous localStorage writes do
not provide a transaction across truly simultaneous array or journal writers.


Every drawing carries the `symbol` it was drawn on, copied from that pane's
`ChartPaneState.symbol` at creation. `shouldRenderDrawingForSymbol()` gates rendering,
hit-testing, the object tree, and the pane drawing counts, each against _its own_ pane's
symbol, so a multi-pane layout showing different instruments keeps every drawing on the
chart it belongs to. Switching a pane's symbol therefore hides its drawings instead of
re-anchoring them onto unrelated candles, and also clears `selectedDrawingId` and any
half-placed `pendingDrawing`. The per-drawing `syncGlobally` flag — surfaced as
"Show on all symbols" in the drawing's ⋯ menu, default off — opts a single drawing back
into rendering on every symbol; the anchors stay in raw price, so a globally synced
drawing can sit outside another instrument's visible range. A single storage key is kept
rather than namespacing per symbol: the debounced whole-array autosave picks its
destination at flush time, so a namespaced key would misfile writes that land within
250ms of a symbol change.

Drawings saved before symbol scoping have no `symbol`. They are treated as a wildcard
(visible on every symbol) so nothing disappears, and are stamped lazily by the same
`[chartPanes]` effect that back-fills anchor timestamps. That effect waits for
`pane.candles.length`, which is the earliest point the pane's symbol is known to be
settled — the drawings hydrate effect runs _before_ the layout and `?symbol=` restore,
where `pane.symbol` is still the initial default. The `symbol === ''` test is
self-limiting, so no migration flag is needed.
Drawing anchors store price plus a market timestamp when candle data is
available; rendering and hit-testing remap that timestamp into the active
timeframe's candle index so annotations stay on the same levels when switching
intervals. Legacy anchors without timestamps still fall back to their saved
logical index and are upgraded once pane candles load.
Inside the loaded candle range that remap interpolates real bar times, but past
either end it has to extrapolate, and there the nominal interval is the wrong
rate: closed sessions never become slots on the logical-index axis, so a US
equity `1d` bar really advances ~34.8h and a `4h` bar ~17.2h, not 24h/4h.
Extrapolating at the nominal rate stretched the projection by a different factor
per timeframe (x1.45 on `1d` against x4.29 on `4h`), which pulled a drawing's
future anchor off its levels — a trend line read 15 points apart between the two.
`getEffectiveBarSpacingMs` therefore measures the rate off a trailing window of
the loaded bars, and `getTimeAtVirtualIndex`/`getLogicalIndexAtTime` share that
one value so they stay exact inverses across the drag and duplicate round-trip.
A continuous 24/7 market returns exactly the nominal interval, so crypto is
unaffected. Anchors that already sat outside the loaded range re-position once
under the corrected rate; the creating timeframe is not recorded on a drawing,
so there is nothing to migrate them from.
The `4h`/`8h`/`12h` stock series are aggregated from Yahoo 60m bars, which lack
the exact extreme tick, so they undershoot the daily high/low by roughly a
point. A line drawn to touch a `1d` extreme sits marginally off the same candle
on those intervals — an upstream data limit, not an anchoring one.
Magnet mode is browser-local drawing interaction preference under
`procharting.drawingMagnetMode`. It does not create drawing records; it
snaps newly placed or edited anchors to visible candle OHLC values before
those anchors enter the existing `ChartDrawing` model. Weak magnet only snaps
near price bars, Strong magnet snaps to the nearest visible candle OHLC value,
and Ctrl/Cmd temporarily toggles magnet behavior while drawing or editing.
Saved chart layouts continue to own panes, symbols, intervals, indicators,
settings, theme, and view ranges, but they do not write or apply drawings. Older
layout JSON may still contain a legacy `drawings` snapshot; the app migrates
those drawings into `procharting.drawings` only when the standalone key does not
already exist, so deleted drawings are not resurrected from old layouts.

Active saved layout id is stored separately under
`procharting.activeChartLayoutId` so refresh restores same saved layout
snapshot. Layout indicators may carry optional `paneIndex`; missing
`paneIndex` remains legacy/global and renders on every pane, while newly
added indicators attach to active chart pane and are saved back into the
active layout immediately.

### 1.0 Continuous Integration

`ci.yml` runs on pull requests to `main` and pushes to `main`. Trusted pushes and same-repository pull requests run on the repository-scoped `procharts-ci` runner, or on `ubuntu-latest` for the heavy jobs while GitHub-hosted minutes remain (see **Runner placement** below); fork pull requests resolve to `ubuntu-latest` before any job starts, so fork-controlled workflow code cannot execute on the persistent guest. It is **change-gated**:
a leading `changes` job diffs the push range (or the PR merge base) with plain `git` and
emits one boolean per area — `packages`, `market_data`, `scanner`, `app`, `python_runner`,
`kubernetes`, `mobile`, `migrations` — and every downstream job is `if`-gated on its area. Filters are resolved
with parallel indexed arrays rather than `declare -A`, so the logic behaves identically
under the bash 3.2 shipped with macOS.

Filters map to consumers, not just to directories: `market_data` includes
`infra/supabase/**` and `infra/proxy/**` because its tests validate those fixtures,
`services/*.ts` maps to all three service jobs because all three Dockerfiles `COPY` it, and
`mobile` includes `app/procharts/features/auth/lib/**` and `app/procharts/types/**`
because `app/mobile` imports those sources by relative path. `app` includes
`packages/scanner-core/**` because the app imports it by relative path, the root `Dockerfile`
copies it into the app image, and `test:scanner` in `admin-security` covers its filter
validation, URL parsing and saved-preset round trips. `migrations`
(`infra/supabase/migrations/**`) gates `admin-security` alongside `app`, because
`test:multi-asset-venues` there reads every migration; it is its own area rather than part of
`app` so a migration-only change does not also build the app image. `scanner` includes
`packages/scanner-core/**` and `packages/proscript/**` because `services/scanner` imports both
by relative path and `services/scanner/Dockerfile` copies both `src` folders, so a change there
runs the scanner's Postgres-backed suite, its build and its image build. `market_data` includes
`packages/proscript/**` for the same reason: `python-runner.ts`, `proscript-screen.ts` and
`backtests.ts` import it by relative path, `services/market-data/tsconfig.json` includes it, and
`services/market-data/Dockerfile` copies it and smoke-imports the compiled `compileProScript`.
`app` includes `packages/proscript/**` because `lib/strategy.ts` re-exports it and
`lib/indicators.ts` imports a type from it by relative path, and the root `Dockerfile` copies it.
A proscript change therefore runs `build` and `data-quality` (both match `packages/**`),
`market-data`, `scanner`, `admin-security` (whose `tsc --noEmit` covers proscript through the
app's imports) and `app-image`.

The root `package.json` maps to `packages` and to all three service jobs, because all three
service Dockerfiles copy it. Under `module: NodeNext` its `"type": "module"` decides whether tsc
emits `packages/proscript`, `packages/scanner-core` and `services/graceful-shutdown.ts` as ESM or
CommonJS, since none of them has a `package.json` of its own. Without the field tsc still exits 0,
but it emits CommonJS, and the compiled files then fail with `exports is not defined in ES module
scope` because the service's own `package.json` above `dist/` marks them ESM. The `npm test` steps
miss this: they run the sources through `--experimental-strip-types`, where Node detects the ESM
syntax and only warns. So all three service Dockerfiles import compiled shared files right after
`npm run build`: market-data checks `compileProScript`, scanner checks `applyScannerQuery`, and
data-quality checks `runGracefulShutdown` and `parseScannerTrendlineOptions` (it does not import
its own `index.js`, which starts the server). A broken root manifest then fails the image build in
the service's CI job instead of the container start. The file rarely changes (4 of the 1421
commits on `main` between June and September 2026), so the extra runs cost little. Without them a
change to that file alone would first reach those image builds in `deploy-vm.yml`, which builds
every image on each push to `main` and still fails before any release.

Every failure mode falls **open** — a new branch, a force-push, an unfetchable base, or any
`.github/workflows/**` edit runs the full matrix.

Because a skipped job never satisfies a required status check, **`ci-required` is the
single required context**: it always runs, `needs` every other job, and treats `skipped`
as a pass. Branch protection should depend on that job alone, never on the gated ones.

Two invariants worth preserving:

- The **packages** typecheck (`pnpm typecheck:packages`) is enforcing. The app half is
  deliberately *not* run here — `app/procharts` is a separate npm project outside
  `pnpm-workspace.yaml`, so its dependencies are absent in that job. Running it there
  produced ~8.6k phantom `TS7026`/`TS2307` errors that a `|| true` swallowed, gating
  nothing. The app is typechecked for real in `admin-security`, after `npm ci`.
- `pnpm lint` remains non-gating pending ~109 genuine violations
  (`explicit-function-return-type`, `no-unsafe-return`); see `todo.md`.
- The **mobile** job runs its end-to-end specs inside
  `mcr.microsoft.com/playwright`, pinned by manifest-list digest to the
  `@playwright/test` version in `app/mobile/package.json`. `playwright install
  --with-deps` is not an option: it shells out to `sudo apt-get`, and the `gha`
  account has no sudo grant. The container runs as the runner's own uid so the
  artifacts it writes stay removable by the next job's checkout. Everything else in
  that job — install, typecheck, lint, the Node suite — runs directly on the runner;
  `app/mobile` is its own pnpm workspace root, so its install is rooted there.
- **`admin-security`** runs one `app/procharts` Playwright spec, `pane-stale.spec.ts`, in
  the same image and digest, because `app/procharts/package-lock.json` pins
  `@playwright/test` to the same version; the two move together. It is the only web e2e
  spec in CI; the rest of `tests/e2e` still runs locally only. CI runs it against a
  production build (`E2E_NEXT_SERVER=production`: `next build` then `next start`) to fit
  the runner's memory; local runs keep `next dev`.

**Runner placement.** The nine heavy jobs read the `CI_RUNNER` repository variable in
`runs-on`: `github-hosted` sends them to `ubuntu-latest`, and any other value, or none, keeps
them on `procharts-ci`. `changes` and `ci-required` always run on `procharts-ci`: GitHub bills
every job at least one minute, and those two finish in about ten seconds, so on GitHub they would
cost ~2 minutes per run (~1,100 a month at September 2026's 544 runs).

`ci-runner.yml` sets the variable. It runs on `procharts-ci`, never on GitHub, because it has to
run exactly when GitHub-hosted minutes are gone: hourly, after every CI run while CI is on GitHub,
after failed CI runs otherwise, and on dispatch. `scripts/ci-runner-budget.mjs` decides:

- It reads the account-wide Actions minutes for the UTC calendar month from
  `/users/{owner}/settings/billing/usage/summary`. The account's included minutes reset on the
  1st. At `CI_GITHUB_MINUTES_QUOTA - CI_GITHUB_MINUTES_RESERVE` used (defaults 1000 and 100), or
  on any paid usage, CI moves to VM 104.
- It scans the last 24 hours of failed CI runs for hosted jobs GitHub refused to start: no runner,
  no steps, and `failure`, the shape of a job blocked because the account is out of minutes and
  paid usage is off. A `cancelled` job of that shape counts only when its check-run annotation
  names billing, because GitHub also cancels jobs it cannot place during a hosted-runner outage
  ("not acquired by Runner of type hosted"). One refusal in the current month sets
  `CI_RUNNER_EXHAUSTED_MONTH` and keeps VM 104 until the month changes, even if the usage report
  lags. The newest same-repository run of that branch and event is re-run through
  `rerun-failed-jobs`. A re-run reads repository variables at re-run time (verified on PR #542: a
  job re-run after `CI_RUNNER` changed to `self-hosted` ran on `procharts-ci`), so the refused jobs
  land on VM 104. An older run is skipped, because its re-run would cancel the newer run through the
  concurrency group. A run past its second attempt is skipped too. A run refused under the previous
  month is re-run whichever side CI is on, since the reset gives it minutes again.
- Every failure to read usage or to parse the settings picks VM 104 and fails the job.
- `CI_RUNNER_MODE` is the owner's switch: `auto` (default), or `github-hosted` / `self-hosted` to
  pin one side.

The usage read and the variable writes need the `CI_RUNNER_BUDGET_TOKEN` secret, a fine-grained
token with account **Plan: read** and this repository's **Variables: read and write**;
`GITHUB_TOKEN` cannot read billing or write variables, so nothing else can move `CI_RUNNER`. If
the token is missing, expired, revoked, or lacks Variables access, `CI_RUNNER` stays where it is:
the job warns while that already means VM 104, and fails every run while it is `github-hosted`,
naming the manual fallback `gh variable set CI_RUNNER --body self-hosted`. Fine-grained tokens
expire, so its expiry is the date the owner has to replace it. The workflow has no `pull_request`
trigger: scheduled and `workflow_run` runs execute the default branch's script, and a dispatch runs
the ref it names. The job shares VM 104 and the `gha` account with the self-hosted CI jobs, so a
compromise of that guest exposes the token; revoke and reissue it whenever the guest is rebuilt.

Measured on PR #542's full run (every area): the nine heavy jobs took 15-213 s each on
`ubuntu-latest` and ran in parallel, about 22 billable minutes in total, against ~28 job-minutes
run one at a time on VM 104. `market-data`, `app-image` and `admin-security` were each ~25-30%
faster than on VM 104.
`deploy-vm.yml`'s image build stays on `procharts-ci`: it is not a check, and its ~200 runs a month
would spend the included minutes on releases. The Kubernetes workflows are GitHub-hosted by design
and draw on the same minutes; they are dispatch-only and had no runs in September 2026.

The `app-image` job builds through Buildx with a GitHub Actions layer cache under a
`ci-app` scope, kept distinct from `deploy-vm.yml`'s `app` scope because the two bake
different `PROCHARTS_SUPABASE_PROXY_TARGET` values and would otherwise thrash the shared
`npm run build` layer. The `npm ci` layer keys only off `package-lock.json` and precedes
both build ARGs, so it survives across runs.

### 1.1 VM Deployment

The public app deployment for `procharts.thefiscalwire.com` serves the
standalone `app/procharts` Next.js app from the VM. **Caddy** owns
`127.0.0.1:3000` and reverse-proxies to whichever app container is live;
Cloudflare Tunnel publishes that same local port to the subdomain without
requiring inbound VM ports, so the edge is unchanged by the release mechanism.
The Caddy site label is host-agnostic (`http://:3000`) because cloudflared
preserves `Host: procharts.thefiscalwire.com`; `bind 127.0.0.1` constrains the
listener itself to loopback. A label of `http://127.0.0.1:3000` is not an
equivalent bind: it creates a `Host: 127.0.0.1` route matcher, which returns an
empty 200 for the real tunnel Host. Setup and deploy Caddy-path probes therefore
send the configured `PROCHARTS_PUBLIC_HOST` (defaulting to the production
hostname) and reject empty success bodies, so that mismatch cannot pass a
cutover again. Direct pm2 and release-slot probes remain host-independent.

Releases are **blue-green and health-gated**. The VM builds nothing: the app,
market-data, scanner and python-runner images are built in GitHub Actions,
tagged `sha-<commit>` and pushed to `ghcr.io/rabinovich101/*`. The VM only
pulls. Separating build from release is what removes the outage — the previous
release keeps serving for the entire duration of the new one's preparation.

CI/CD is one workflow, `.github/workflows/deploy-vm.yml`. Its `build` job runs
on the isolated self-hosted `procharts-ci` runner; its `deploy` job runs on the self-hosted
`procharts-vm` runner and `needs: build`, so **an image that failed to build
never reaches the VM**. `scripts/deploy-vm.sh` then, in order:

1. Sources `/etc/procharts/app.env` and wires the service URLs.
2. Confirms the persisted Caddy backend matches its live admin configuration
   and that any referenced release slot is running. It then renders that same
   backend through the current template and proves `/api/health` plus a non-empty
   root document with the production Host. An older Host-specific config is
   therefore repaired before migrations without changing traffic targets; a
   failed refresh restores the exact prior file. This preflight happens before
   migrations or service containers, so ambiguous state cannot partially mutate
   a release.
3. Renders the same temporary environment file the app container will receive
   and requires a non-empty public Supabase URL and publishable/anon key there.
   Ambient runner variables do not satisfy this check, and configured values
   are never printed.
4. Applies ordinary, non-deferred Supabase migrations, verifies the target lake
   image has the Yahoo intraday canonicalization capability before replacement,
   then brings the lake to its pinned image tag with `docker compose up -d --wait`,
   which blocks on its declared healthchecks. Only after that canonical writer
   is healthy does the
   deploy apply migrations named `*.post-market-data.sql`; these are replay-safe
   data repairs whose correctness depends on new provider behavior. The scanner
   rollout occurs after both phases and reads the repaired lake; an already-live
   scanner may continue draining its queue, so the repair fails fast rather than
   waiting on a queue-row lock. Disabling market-data deployment also withholds
   the post-market-data phase instead of running a repair behind an old writer.
5. Pulls the app image. A registry failure aborts here before an app slot,
   traffic, or release state is touched.
6. Starts the new image on the **idle** slot — `procharts-app-blue` on
   `127.0.0.1:3001` or `procharts-app-green` on `:3002`. The one persisted
   Caddy backend must match the backend reported by Caddy's local admin API;
   that confirmed port is the source of truth for the live slot. This matters
   because both containers intentionally coexist during the drain window. If a
   job is interrupted there, the next release still replaces the idle container
   rather than whichever slot happens to sort first. Any file/runtime mismatch
   fails closed before Docker is touched.
7. **Gates** it: `/api/ready` must pass `PROCHARTS_APP_READY_CONSECUTIVE` times
   in a row (Next answers 200 while still lazily compiling, so one probe is not
   enough), and `/api/health` must report the SHA being released — which proves
   the probe is talking to the new container and not something stale on that
   port.
   With the market-data service enabled, confirmed AAPL daily and MNST five-minute
   requests must also return nonempty finite candle arrays with
   `X-Candle-Confirmed: true`; stale display-only snapshots cannot pass. Pending failures,
   empty data, and error JSON stop the candidate before app cutover. The public
   cutover probe repeats these reads. Shared services may already have changed; deployment failure now restores the
   captured prior release through the guarded recovery path described below.
   That candle read is **retried** (`gate_stock_candles`,
   `PROCHARTS_CANDLE_PROBE_ATTEMPTS` five attempts,
   `PROCHARTS_CANDLE_PROBE_RETRY_DELAY_SECONDS` apart) rather than taken once.
   It is the only gate step that reaches past the app into Redis, the lake and
   Postgres, so it is the one that fails for reasons which clear on their own: a
   slot recreated seconds ago holds no warm snapshot for the symbol, and
   `app/procharts/app/api/stocks/route.ts` answers 502 exactly then — no cached
   snapshot plus a lake answer that is not `fresh`. Run 34769015077 lost a good
   release and its rollback to a single such 502 eighteen seconds after the
   container started, with `/api/ready` reporting every dependency ok.
   With the scanner engine enabled, the slot must also serve a real scan --
   `/api/scanner?assets=stocks&limit=20`, returning a nonempty page of rows with
   a symbol and a finite price (`gate_scanner_scan`). This is the one gate step
   that measures cost rather than liveness. `/api/ready`'s scanner dependency
   asks only the engine's `/health`, which reports leadership and database
   connectivity, so a scan that has become too expensive to serve passes it: on
   2026-09-14 the scanner-v8 algo bump shipped with a green "Deploy VM" and
   `{"name":"scanner","status":"ok"}` throughout while `/api/scanner` answered
   502 for half an hour. The scan must return 200 within
   `PROCHARTS_SCANNER_PROBE_BUDGET_SECONDS` (12s), under the app's own
   `SCANNER_TIMEOUT_MS` abort (20s, `app/procharts/lib/scanner-service.ts`),
   which is also the probe's `PROCHARTS_SCANNER_PROBE_CEILING_SECONDS`. The two
   thresholds split the failure in half: between them the scan is **slow**,
   beyond the ceiling -- or refused, 202 "still building", or malformed -- it
   **errored**, and the gate says which, because a slow engine is a release that
   would have worked on a quiet one. A third answer, **busy**, is counted apart
   from both. It is an HTTP 429, or the app's 502 carrying the engine's
   `The scanner is busy` message. Every verdict names the busy count, and a run
   of nothing but busy answers gets its own verdict. The probe does not use
   `curl -f`, which discarded the body of every 4xx and 5xx. Each failed attempt
   prints its status and a one-line body excerpt, and a curl timeout is reported
   as no answer inside the ceiling (see "Admission and abandoned scans").
   An algo-version bump degrades scan latency
   until its rebuild drains (PR #419 shortened that window without closing it),
   so the ladder is longer and wider-spaced than the candle one --
   `PROCHARTS_SCANNER_PROBE_ATTEMPTS` eighteen attempts,
   `PROCHARTS_SCANNER_PROBE_RETRY_DELAY_SECONDS` apart -- and only a slot that
   never serves one good scan is refused. Eighteen, not six, because the deploy's
   own restarts brown scans out too: recreating the lake and data-quality
   seconds before the gate held scans past 20s for about five minutes on
   2026-09-29 (data-quality was rewriting ~64k series after #549), and six
   attempts refused d641a550 and then its automatic rollback to 03079ced. The scan runs here and not in the
   public cutover probe, which is re-run on every cutover attempt and again
   after the drain; refusing the candidate before the flip leaves the old
   container serving, so there is nothing to roll back.
8. Renders and syntax-checks a candidate `infra/proxy/Caddyfile.tmpl`, preserves
   the exact old file through the complete public gate, and runs `caddy reload`.
   Caddy's reload is graceful: in-flight requests finish against the old
   configuration. A failed reload restores the prior file. If the post-reload
   Host-aware gate fails, failback reloads that exact snapshot and re-proves its
   public health and root document before the candidate can be removed; otherwise
   both backends remain running for recovery. The public path must serve the
   expected release SHA before state is written or legacy pm2 is removed.
9. Keeps the old app and exact Caddy snapshot through
   `PROCHARTS_DRAIN_SECONDS` (default 90), then requires
   `PROCHARTS_CUTOVER_HEALTH_CONSECUTIVE` complete public checks (default 3,
   bounded by `PROCHARTS_CUTOVER_HEALTH_ATTEMPTS`). Invalid probe counts fail
   before mutation. A late failure restores the prior Caddy configuration while
   the old app is still available. Only after successful final checks is release
   state written, the prior app stopped, and old images pruned.

The deploy captures and validates the immutable tag on the actual Caddy-selected
app before migrations or shared-service replacement. Once Compose has started
replacing a shared stack, a failed deployment invokes `rollback-vm.sh` for that
captured tag, restoring the previous app/lake/scanner images with forced service
recreation. The child disables migrations after loading runtime settings and
cannot recursively recover again. The original deployment retains its failure
status even when recovery succeeds. INT/TERM initiate this same recovery path;
a hard kill or host failure cannot guarantee its completion.

Database migrations are not undone. They must remain compatible with the prior
runtime, and no first-deployment recovery is possible without a valid prior tag.
The late-gate, before-app, post-service migration, termination, and failed-recovery
sequences are covered in `scripts/tests/deploy-vm.test.sh`. See
`docs/qa/stock-deployment-recovery-2026-09-08.md` for the observed failure.

Rollback is the same code path: `scripts/rollback-vm.sh` releases the previously
recorded tag through the identical gate, so rollback is exercised by every
deploy rather than being a path that runs for the first time during an incident.
The displaced tag is recorded in `$HOME/.procharts/release`. `rollback-vm.sh`
defaults `PROCHARTS_SUPABASE_MIGRATIONS=false`: schema changes are not un-applied,
which is why the migration rule below is mandatory rather than advisory. A
workflow `image_tag` dispatch retains the normal `auto` migration mode because
the same input is also used to retry an already-built release after a safe
pre-migration stop; supplying a tag alone cannot distinguish those intentions.
Every market-data rollback must pass the image capability probe before Compose
can replace the active lake. An older app-only rollback must explicitly set
`PROCHARTS_MARKET_DATA_DEPLOY=off`, which also withholds post-market-data repairs.
Manual workflow dispatch accepts only the immutable `sha-` tag followed by the
full 40-character commit SHA, and passes that input to the runner through an
environment variable rather than interpolating it into shell source.

**Migrations must be backward compatible with the previous release.** Migrations
run while the old version is still serving, and both versions serve concurrently
through the drain window. Add columns nullable; never rename or drop in the same
release that stops using them; ship destructive changes one release after the
code that stopped depending on them.

**The public Supabase browser config is resolved per request, not baked in.**
`features/auth/components/SupabasePublicConfigScript.tsx` is a Server Component
in the root layout: it reads `process.env` when the route renders and publishes
`{url, publishableKey}` to `window.__PROCHARTS_SUPABASE_PUBLIC_CONFIG__` ahead of
the React bundle. `getSupabaseBrowserClient()` reads that lazily on first call,
falling back to whatever the build inlined so local dev, the e2e harness and the
Docker evaluation image keep working unchanged. When neither is present it still
returns null and the UI reports that accounts are not connected — the failure
stays closed.

This is why `/`, `/scanner` and `/backtester` carry
`export const dynamic = 'force-dynamic'`. They were the only statically
prerendered app routes, and prerendering would freeze the build-time value into
their HTML. Their server shells are a few hundred bytes with no data fetching and
the pages are account-personalized anyway, so the cost is negligible;
`/docs/[[...mdxPath]]` keeps its static generation because it needs no auth.

The consequence is that the app image contains **no public Supabase URL or
publishable key**. `/etc/procharts/app.env` is the single source of truth for
those values, reaching the container through the `--env-file` described below,
and rotating the publishable key no longer requires a rebuild. Both the
unprefixed `SUPABASE_PUBLIC_URL` / `SUPABASE_PUBLISHABLE_KEY` names and the
existing `NEXT_PUBLIC_*` ones are accepted, so no environment file needs
renaming.

One value genuinely is **build-time**: `PROCHARTS_SUPABASE_PROXY_TARGET`, which
backs the `/auth/v1`, `/rest/v1`, `/storage/v1`, `/functions/v1` and
`/realtime/v1` rewrites. `rewrites()` is evaluated during `next build` and its
destinations are frozen into `.next/routes-manifest.json`, so a run-time value
cannot move them. It is a Docker build argument (`http://kong:8000` in
production) carried into the runtime image so `/api/ready` probes the gateway the
manifest actually uses. The deploy deliberately does **not** set it on the
container, because that would only desync the probe from the proxies. Production
Kong runs as `supabase-kong` on `supabase_default` with the `kong` and `api-gw`
aliases; a probe from another container on that network resolves `kong` and
reaches Auth. The image's `http://kong:8000` target is therefore the verified
container route, not a guessed service name. Kong protects `/auth/v1/health`
with key auth: `/api/ready` sends the already-public anon/publishable key as the
`apikey` header only on that dependency probe. It does not forward the key to
market-data or scanner and never includes it in the readiness response.

`.dockerignore` excludes `**/.env*`, not just the context root. The anchored
patterns alone left `app/procharts/.env.local` reachable by the build, and Next
then inlined a developer's local values into the image. The old pm2 deploy moved
those files aside for exactly this reason; the `**` forms are what replace that
safeguard now that the build happens elsewhere.

The runtime image stays non-root. Its application tree is read-only to the
`node` user except for `app/procharts/.next/cache`, which Next updates while
serving dynamic and prerendered routes. The Docker build creates that one cache
directory as `node:node` and asserts it is writable after switching users; this
keeps runtime caching functional without granting write access to application
code or static assets.

Inside a container `127.0.0.1` is the container itself, not the VM, so
`ensure_market_data_url_env` and `ensure_scanner_url_env` rewrite loopback URLs
to the Compose service names `market-data:8080` and `scanner:8090` — including
values an administrator set, since those were written for the old pm2
deployment. A deliberate non-loopback host is preserved untouched. The app
container joins the external `supabase_default` network for the same reason
`services/market-data` does. A loopback `REDIS_URL` is rewritten to
`host.docker.internal`, since Redis runs on the VM rather than on that network.

`/etc/procharts/app.env` remains server-local, owned `root:ooo` mode `0640` so
the runner can source it. pm2 inherited the whole sourced environment, but a
container receives only what it is given, so the deploy re-emits every run-time
key the file defines into a mode-`0600` temporary `--env-file` using the value
bash already parsed — quoting therefore behaves exactly as it did under pm2,
nothing added to the file later is silently dropped, and no other runner
environment variable (the Actions token included) reaches the container. The
deploy user deliberately cannot modify this source-of-truth file. Computed
service defaults that must survive a later release therefore require a
privileged, atomic edit which retains `root:ooo` ownership and mode `0640`;
loosening the file permissions is not part of the recovery path. Production
now persists exactly one `SCANNER_URL=http://scanner:8090` assignment under
that contract, so subsequent releases source the scanner network address
before `ensure_scanner_url_env` runs instead of relying on per-container
injection.

The
sole filtered key is `PROCHARTS_SUPABASE_PROXY_TARGET`: production still had a
pm2-era loopback copy in `app.env`, which overrode the image environment and made
`/api/ready` probe itself even though the frozen rewrites pointed at Kong. The
image must remain authoritative for both halves of that build-time contract.
The deploy's own computed run-time values are passed as `--env` flags after the
file, which is how they override the loopback service addresses it still holds.
`NEXT_PUBLIC_*` reaching the container matters only for the server-side reads in
admin, indicators and user-tracking; the browser bundle was given its copy at
build time. `BACKTESTER_TRUSTED_CLIENT_IP_HEADER` still
defaults to `cf-connecting-ip`: Caddy listens on loopback only, so `cloudflared`
remains the sole client and the header is still edge-sanitised. Caddy neither
adds nor rewrites it. Admin login, backtester admission, and scanner export all
derive their protected client identity from that single deployment selection.

Supabase migrations run when a runtime exists at
`PROCHARTING_SUPABASE_RUNTIME_DIR` (default
`/home/ooo/procharts-supabase/runtime`); set `PROCHARTS_SUPABASE_MIGRATIONS`
to `required` to fail the deploy when it is missing, or `false` to skip. The
standalone `supabase.sh migrate` command still applies all phases for local
setup; `pre-market-data` and `post-market-data` are explicit operator phases.
Phase ordering supersedes numeric ordering across phases, so a pre migration
must remain compatible with every pending post repair and cannot depend on its
data side effects. The disposable PostgreSQL migration fixture waits for
`127.0.0.1:5432` and executes `psql` through that same TCP listener. The
official image briefly exposes a Unix socket from its temporary initialization
server before restarting into the final server; a socket-only readiness check
can therefore pass during a shutdown window and is not a valid CI readiness
contract.

The app no longer runs under pm2. `restart: unless-stopped` on the container
replaces pm2's boot persistence, and the deploy removes any surviving
`procharts-app`/`procharts-demo` pm2 process once, since it would contend with
Caddy for the public port. The dotenv files the old VM build had to move aside
can no longer reach the image at all: `.dockerignore` excludes `.env*`, and the
build happens in CI from a clean checkout.

One-time VM prerequisites are scripted in `scripts/setup-vm-caddy.sh`, run as
root from a checkout. It installs Caddy, renders
`/etc/caddy/procharts.caddyfile` (`root:ooo` mode `0664`, since the deploy
rewrites it on every cutover) and installs a systemd override pointing at it.
The ordering is the point: before the Caddy override is armed, the script starts
a second pm2 process as the runner user, sources the same
`/etc/procharts/app.env`, persists it for reboot, proves it on the migration
port, and confirms that its listener PID descends from that named pm2 process.
Only then does one guarded operation stop the old port-3000 process and start
Caddy; a failed public probe restores and persists the original pm2 process.
Rollback keeps Caddy enabled against the proven migration backend until the
original pm2 process is started and probed, and only then writes that process to
the reboot dump. It disables Caddy and retires the migration process only after
that persistence succeeds. A failed or unhealthy restoration is discarded from
memory without ever replacing the known-good dump, and Caddy reclaims port 3000.
If that fallback Caddy restart cannot prove the production Host, it is stopped
and an unpersisted emergency pm2 process is recreated on port 3000 rather than
discarding both live paths; the reboot dump still retains the proven 3003 app.
If the later boot-state change cannot be confirmed, both healthy pm2 processes
remain persisted so either possible port owner still has a working backend.
Node and Caddy cannot own the same loopback port simultaneously, so the initial
owner swap has a tightly bounded bind interval; all later release cutovers are
graceful Caddy reloads with no listener gap.

The root-run setup syntax-checks candidate Caddyfiles with `caddy adapt`, not
`caddy validate`: full validation provisions configured log outputs and would
otherwise create `/var/log/caddy/procharts.log` as root before the `caddy` service
can open it. Setup also repairs that exact file's ownership on rerun, making a
failed first attempt recoverable without a manual filesystem change. The repair
is a top-level prerequisite rather than part of fresh rendering, so stopped or
fallback Caddy recovery paths cannot bypass it when reusing an existing backend.
The file repair opens with `O_NOFOLLOW` and changes ownership/mode through the
open descriptor; root never follows a pathname that the log-rotating service can
replace.

Setup checks idempotency before rendering. If Caddy already owns port 3000, the
existing healthy 3001/3002 backend is retained while its config is refreshed
through the current template and publicly proved; this repairs the old
Host-matcher incident without a release. If Caddy is stopped after a release,
the same persisted slot is rendered through the current template before restart.
The script never resets a released deployment to the retired migration port.

That migration port is `127.0.0.1:3003`, deliberately **not** a slot port.
Parking the outgoing app on the blue slot would make the first blue-green
release pick blue, try to publish a port pm2 already held, and fail. From 3003
it keeps serving through Caddy until the first release starts on blue, passes
its direct and public-SHA gates and takes the traffic; only then does the deploy's
pm2 cleanup remove it. A failed first cutover restores Caddy to 3003 and leaves
the fallback process intact.
`start_app_container` also refuses outright if anything foreign is listening on
the slot it is about to take, so this fails with an explanation rather than a
bind error. The workflow logs the runner into GHCR with its scoped Actions token
on every release, so the setup script does not need or persist a personal token.

The root `Dockerfile` is now the production packaging boundary, not just a local
evaluation one. It builds `app/procharts` with the app's existing package
scripts and emits Next's `output: "standalone"` server — a traced runtime plus a
minimal `node_modules` rather than the full dependency tree, which took the
image from 1.01 GB to 333 MB. `outputFileTracingRoot` is pinned to the monorepo
root for the same reason `turbopack.root` is: file tracing otherwise infers it
from `app/procharts/package-lock.json` and drops everything above it. Because
the standalone tree mirrors the repo layout, the entrypoint is nested at
`app/procharts/server.js`, and `.next/static` and `public` — which tracing
deliberately excludes — are copied alongside it.

`dejavu-fonts-ttf` is copied explicitly and asserted present at build time.
`lib/scannerReport.server.ts` reads its TTFs through a run-time
`path.join(process.cwd(), 'node_modules', ...)`, which static tracing cannot
follow, so the package is silently dropped and the PDF export route throws
ENOENT at module load. The build now fails instead of shipping that.

`docker-compose.yml` maps the app to host port `3000` for local evaluation or
self-hosted deployment. The container boundary is app-only: it does not replace
the internal `packages/*` library boundaries. Compose passes through only public
Supabase browser configuration variables so the app keeps the existing
signed-out behavior when account infrastructure is not connected.

The public README now documents Docker as the only setup path for repository
evaluation and self-hosting. Iframe embedding targets either the hosted
`https://procharts.thefiscalwire.com` app or an HTTPS URL in front of the
Docker-served app, and remains governed by the proprietary license.

#### VM 102 storage topology

VM 102 separates latency-sensitive container state from capacity-heavy durable data. Its 32 GiB
root disk and 1.59 TiB `/dev/sdb1` capacity disk are backed by the same physical Seagate
rotating/SSHD device; only the 50 GiB `scsi2` disk is NVMe-backed. The whole `scsi2` disk is the
LVM physical volume for `vg_fast`. Its `container_runtime` logical volume is a 24 GiB ext4
filesystem (UUID `d31401ab-42d8-428a-b528-db764ef1e8f1`) mounted at
`/srv/container-runtime`. Bind mounts expose `/srv/container-runtime/containerd` at
`/var/lib/containerd` and `/srv/container-runtime/docker` at `/var/lib/docker`, preserving the
standard daemon paths. Systemd `RequiresMountsFor` guards stop containerd or Docker from starting
against empty fallback directories on the root filesystem when the fast filesystem is absent.

PostgreSQL tables/indexes and Supabase uploads remain on `/dev/sdb1` under
`/home/ooo/procharts-supabase/runtime`. PostgreSQL WAL uses a separate 8 GiB ext4
logical volume, `/dev/vg_fast/postgres_wal`, on the same NVMe-backed volume group.
Its filesystem UUID is `a1053d62-558f-4ea6-9537-f6e824a77b7a`; `/srv/postgres-wal`
is bind-mounted at the existing data directory's `pg_wal` path. Both mounts are
persisted in `/etc/fstab` and required by a WAL-specific Docker systemd drop-in.
About 18 GiB remains unallocated in `vg_fast`. The September 21 cutover preserved
the cluster identity and durability settings, with a clean database interruption
of 1 minute 57 seconds. See [the WAL storage runbook](docs/runbooks/postgres-wal-storage.md)
for mount checks, retained migration evidence, capacity constraints, and rollback
using current WAL. Proxmox presents `scsi2` with discard and SSD
hints, and the guest's periodic trim returns unused blocks to the thin pool. The backing
`local-lvm` pool remains a shared capacity boundary: host-side autoextension and utilization
monitoring still depend on free extents in the Proxmox volume group, so operators must verify both
thin-pool data and metadata headroom before extending the guest logical volume.

### GitHub Actions runner isolation

Proxmox VM 104 (`procharts-ci`) is the build boundary: Ubuntu 24.04, four vCPUs, 4 GB guaranteed / 8 GB maximum ballooned RAM, a 40 GB thin-provisioned root disk, DHCP on `vmbr0`, QEMU guest agent, and no application data. The GitHub service runs from `/opt/actions-runner` as non-login user `gha`. That account has Docker Engine, Buildx, and Compose v2 access because CI builds and tests images, but it has no `sudo` grant. Guest UFW denies inbound connections except SSH from the Proxmox bridge gateway; Actions communication is outbound HTTPS. The VLAN has no routed IPv6, so the guest disables IPv6 and filters AAAA answers through loopback `dnsmasq`; this also covers BuildKit's independent resolver path. Repository Actions policy requires every `uses:` reference to be pinned to a full commit SHA.

CI Docker state is disposable at each job boundary. The runner's synchronous
`ACTIONS_RUNNER_HOOK_JOB_COMPLETED` invokes root-owned scripts from
`infra/github-runner/` as `gha`, with a three-minute timeout and a shared lock.
Cleanup removes unused Docker resources, anonymous test volumes, action-created
Buildx volumes, and abandoned action-created builder containers. Other named
volumes and ordinary running containers remain. The newest `mcr.microsoft.com/playwright`
image also remains, held by a created, never-started container labelled
`procharts-ci.keep`, which the prune's `label!=procharts-ci.keep` filter spares; a newer
Playwright image takes over the hold and the old one is pruned. Before this, every job
re-pulled the 2.7 GB image (60-70 s), and the pull grew dockerd's RSS by 0.36-0.56 GiB,
which it kept for the rest of the job, during the memory-bound stale-chip step. The single-runner VM has no
durable application data; registry/GitHub Actions caches remain outside this
cleanup boundary. A systemd startup hook covers interrupted jobs that never
reach teardown. The daily fallback only runs while both the listener and worker
are absent, preventing an idle-check race with a newly accepted job. The former
seven-day prune omitted volumes and running orphaned builders, which filled the
root filesystem on 2026-09-20. Installation, recovery, and verification procedures
are tracked in `infra/github-runner/README.md`.

The runner service must survive memory exhaustion in a job. The runner marks job
step processes `oom_score_adj=500`, so the kernel kills a job process in the
runner's own cgroup first. The generated unit inherited `DefaultOOMPolicy=stop`
and `Restart=no`. On 2026-09-27, OOM kills during the `admin-security`
Playwright step took the only CI runner offline twice, the first time for four
hours. The tracked `30-restart.conf` drop-in, installed that day, sets
`OOMPolicy=continue`: an OOM fails the step it hit, and the listener keeps
running. `Restart=on-failure` after 30 seconds covers
a dead listener parent or a failed start. `TimeoutStartSec=200s` lets every
restart finish the startup cleanup (up to 190 seconds). The guest's usable memory
is its 4 GB balloon floor, because the Proxmox host runs above its 80% ballooning
target.

Which process an OOM kills is set per step. Docker starts a container's processes
at `oom_score_adj=0`, below the step's own 500, so both 2026-09-27 OOMs first
killed the step's 8 MB `docker` client. That freed nothing, and the container
kept running after its step had failed. The two Playwright steps in `ci.yml`
(the `admin-security` stale-chip spec and the `mobile` specs) therefore run their
container with `--oom-score-adj=1000`. An OOM now kills the container's largest
process (the `next build` worker or `next start` in the stale-chip step, `expo start`
in the mobile step, or Chromium), and the still-attached client ends the step only
after the container has been removed. Chromium can no longer lower its renderers to
200/300 and logs the EACCES, which is harmless.

The stale-chip step also holds less memory. Under `next dev` it held about 2.3 GiB for
the whole spec, most of it the dev server's resident compiler (2.24 and 2.52 GiB at the
two 2026-09-27 OOMs). It now sets `E2E_NEXT_SERVER=production`, and
`app/procharts/playwright.config.ts` then builds the app and serves it with `next start`,
so the compile ends before Chromium starts. That build needs `NEXT_WEBPACK_BUILD_WORKER=1`:
nextra's custom `webpack` hook otherwise keeps Next compiling in the build's main process,
which holds that memory through the type check. Production builds leave the variable
unset and are unchanged. `infra/github-runner/memory-report.sh` wraps the step and prints
the guest's lowest `MemAvailable`, dockerd's RSS, the container's largest anonymous memory
and the guest's OOM kills during the step. The measurements are in "What the stale-chip
step holds" in `infra/github-runner/README.md`.

While the account has included GitHub-hosted minutes, `ci.yml`'s heavy jobs run on `ubuntu-latest` instead of this guest; §1.0 **Runner placement** covers the switch back. `changes`, `ci-required`, `ci-runner.yml` and `deploy-vm.yml`'s build always run here.

VM 102 keeps the separate `procharts-vm` label and remains the production deployment boundary. It runs the live service containers, so ordinary CI never schedules there. Kubernetes image publication and cluster deployment remain GitHub-hosted: publication deliberately verifies provenance with `--deny-self-hosted-runners`, and deployment writes the production kubeconfig into its transient job environment. The operational inventory and recovery procedure live in `infra/github-runner/README.md`.

### 1.2 Supabase Microservice Boundary

ProCharting now has a Docker-only Supabase infrastructure boundary under
`infra/supabase`. This is intentionally separate from the chart runtime so the
standalone Next.js app can keep its existing behavior until save/load calls are
explicitly migrated.

The Supabase runtime is generated into `infra/supabase/runtime`, which is
gitignored because it contains upstream Docker Compose files and generated local
secrets. The project-owned control surface is
`infra/supabase/scripts/supabase.sh`; it fetches the official Supabase
self-hosted Docker bundle, generates local secrets, and delegates operation to
the generated runtime's `run.sh`. Every lifecycle command layers the committed
`docker-compose.auth-policy.yml` after the generated Compose files. This keeps
the credential policy reviewable without committing or hand-editing the
generated runtime or its secret-bearing `.env`.

Project schema lives outside the generated runtime in
`infra/supabase/migrations`. The migration helper applies these SQL files to the
selected runtime database and sends `notify pgrst, 'reload schema';` afterward
so PostgREST refreshes table metadata after DDL. The first migration creates
`public.chart_layouts` for authenticated user-owned chart state. Layout
snapshots are stored as `jsonb` so the existing chart layout shape can evolve
without prematurely normalizing every UI setting. Candles and live feed data
remain outside this table and continue to come from the market-data flow.

Supabase Auth owns signup, login, credentials, identity-provider records,
sessions, password reset, and email verification in the `auth` schema. The
project-owned public auth surface is `public.user_profiles`, created by the
second migration. Each profile row is keyed to `auth.users(id)`, is created
automatically by an `auth.users` insert trigger, and stores only minimal
application profile data: display name, avatar URL, and timestamps.
Registration, invite, password recovery, and email-change messages are sent by
the Supabase Auth container through its `GOTRUE_SMTP_*` environment boundary.
Production uses Resend SMTP (`smtp.resend.com`, user `resend`, API key as the
SMTP password) with a verified `@thefiscalwire.com` sender. The Resend API key
is operational runtime state in the ignored Supabase `.env` as `SMTP_PASS`; it
is not exposed to the Next.js browser app or committed to the repository.

The `user_profiles` table enables Row Level Security and allows authenticated
users to select, insert, and update only their own profile row. User deletion
continues to be driven by Supabase Auth; public profile rows cascade when the
owning `auth.users` row is deleted.

The `chart_layouts` table references `auth.users(id)`, enables Row Level
Security, and adds owner-scoped select, insert, update, and delete policies.
The table also supports one `is_autosave` row per user for future current-state
autosave while still allowing named saved layouts.

The `user_session_activity` table records admin-visible session telemetry for
authenticated chart users. It references `auth.users(id)`, enables Row Level
Security, revokes direct browser-role grants, and is written only by the
server-side `/api/user-tracking` route after Supabase bearer-token validation.
It stores request IP/user-agent metadata, limited browser context, session
timestamps, and a HMAC fingerprint hash derived from a clearable browser device
marker instead of storing the raw marker.

The standalone `app/procharts` app has a narrow browser auth entry boundary for
this Supabase-owned identity model. A server component reads the production
`SUPABASE_PUBLIC_URL` and `SUPABASE_PUBLISHABLE_KEY` values at request time and
publishes only those intentionally public values before hydration. Local and
test deployments retain the `NEXT_PUBLIC_*` fallbacks. The chart, scanner, and
backtester then share one memoized persistent Supabase client for ordinary
sessions. When no public configuration is present, the app remains safely
signed out and the auth dialogs report that accounts are not connected on that
deployment.

For the public VM deployment, the app domain also acts as the browser-facing
Supabase gateway. `app/procharts/next.config.ts` rewrites
`/auth/v1/*`, `/rest/v1/*`, `/storage/v1/*`, `/functions/v1/*`, and
`/realtime/v1/*` to the local Supabase Kong service at
`PROCHARTS_SUPABASE_PROXY_TARGET`, defaulting to `http://127.0.0.1:8000`.
This lets Cloudflare Tunnel continue publishing a single
`https://procharts.thefiscalwire.com` origin while Supabase Auth callbacks use
the same public domain. `PROCHARTS_PUBLIC_ORIGIN` explicitly names that
application origin for recovery-policy checks; development may derive it from
the current loopback request, but it never falls back to the distinct Supabase
gateway origin. Production Supabase must set its browser-facing public auth URL
values to that HTTPS app origin, and Google/GitHub OAuth must allow
`https://procharts.thefiscalwire.com/auth/v1/callback`.
If `/auth/v1/settings` reports `external.github: true` and `/auth/v1/authorize`
redirects to GitHub with that callback URL, GitHub's
`redirect_uri is not associated with this application` page is owned by the
GitHub OAuth App callback setting, not by the Next.js auth dialog or the
Supabase runtime.
The generated production Supabase runtime lives outside the GitHub Actions
runner checkout at `/home/ooo/procharts-supabase/runtime`. Keeping Docker-owned
volumes out of the repository worktree prevents `actions/checkout` cleanup from
touching root-owned runtime files during VM deploys.
Social provider enablement for that production runtime is operational state in
`/home/ooo/procharts-supabase/runtime/.env` plus the generated runtime's Auth
container environment passthrough. A production
`Unsupported provider: provider is not enabled` response from
`/auth/v1/authorize` means the same-domain Supabase proxy is reachable, but the
requested provider is disabled or missing inside the Auth container. The
repository helper `infra/supabase/scripts/supabase.sh oauth-status` checks the
non-secret `/auth/v1/settings` payload so VM changes can verify that Google or
GitHub is enabled before browser OAuth testing.

The shared `AuthDialog` supports email/password plus Supabase OAuth entry points
for Google and GitHub. Social signup and login continue through
`signInWithOAuth`; email signup/login use the same Supabase identity and session
lifecycle, so every existing chart, scanner, and backtester gate observes one
`SIGNED_IN` event regardless of provider. Login intentionally accepts legacy
passwords. Signup and password reset share a client policy of at least 15
characters and at most 72 UTF-8 bytes, plus contextual/common-term, character
variety, repetition, and sequence checks. The password generator uses Web
Crypto rejection sampling and a cryptographically secure shuffle. Passwords
and generated values are never sent through application analytics or stored by
ProCharting. The same-origin Next middleware applies that complete report to
public `POST /auth/v1/signup` and password-bearing `PUT /auth/v1/user`
requests, with a streamed 16 KiB request ceiling; it intentionally does not
apply the new-password policy to password login so legacy credentials remain
usable.

The OAuth `redirectTo` is the current page minus `error`, `error_code` and
`error_description` (`buildOAuthReturnUrl` in `features/auth/lib/oauth-redirect.ts`).
GoTrue returns a failed callback to the page with those keys in the query and
again as the whole fragment. auth-js lets the query override the fragment, so a
later successful callback to a URL that still carried them had its session
discarded. On 2026-10-02 a 504 during Postgres crash recovery left one tab unable
to sign in until the query was removed by hand. `useSupabaseAuthUser`, which the
root-layout `EmailConfirmationGuard` runs on every page a sign-in can return to,
also removes them from the address bar (`stripOAuthError`) once `getSession()`
has settled. A failed OAuth callback still shows the user no message.

Email/password signup now has an explicit pending-confirmation state. A signup
that returns no session, a session whose email-provider user has no
`email_confirmed_at`, or a password-login `email_not_confirmed` response writes
only `{ version: 1, email: <normalized address> }` to
`procharting:pending-email-confirmation:v1` and enters
`/auth/confirm-email`. The signup and resend `emailRedirectTo` value is that
same route, so a confirmation link opened in either the original browser or a
new browser returns through one canonical checkpoint.

`EmailConfirmationGuard` wraps the ordinary app beneath the request-time
Supabase config script. It reads the marker, then reconciles it with the shared
Supabase client's initial session and every later auth event. A stored marker
or an unconfirmed email-provider session redirects normal application routes
to `/auth/confirm-email`; only a session with an authoritative
`email_confirmed_at` whose normalized email matches the stored address clears
the marker and returns the user to `/`. A confirmed session for a different
account stays at the checkpoint until it is explicitly signed out. The guard
also listens for browser `storage` events so marker changes synchronize across
open tabs. It waits for session resolution while a marker exists, so auth-js
can consume a confirmation callback before navigation removes its callback material.
`/admin`, `/docs`, and the isolated `/auth/reset-password` recovery route keep
their independent access contracts and are not intercepted by this account
checkpoint.

The confirmation page can resend the signup message, open a prefilled login
dialog after the user confirms, and sign out. Sign-out deliberately preserves
the marker, so browser back, reload, and a later visit remain at the checkpoint
until a confirmed session is observed. The marker is a durable UX/navigation
state, not an authorization token: it contains no password or session token,
can never grant access, and does not replace Supabase Auth, RLS, or server-side
bearer-token validation as the security boundary.

Forgot-password requests stay inside the dialog and use enumeration-safe
completion copy: the UI never confirms whether an address exists. Supabase is
configured with `<SITE_URL>/auth/reset-password` in its URI allow-list. Because
GoTrue accepts same-host redirects more broadly than an exact path match, the
same-origin Next middleware also gates `/auth/v1/recover` and recovery
`/auth/v1/verify` to the canonical reset URL. The dedicated reset page captures
implicit-flow credentials and removes all recognized hash/query callback
material with `history.replaceState` before constructing any auth client. It
then uses a separate Supabase client with URL detection, persistence,
auto-refresh, and cross-tab storage disabled. Consequently a recovery
access/refresh token cannot overwrite the user's ordinary tab session, enter
local storage, or broadcast to another tab.

The reset page validates the recovery session explicitly, updates the password,
and reports completion only after global sign-out successfully revokes refresh
sessions. A failed sign-out is a distinct retry-only state and never repeats the
password update. Before the first sign-out, the validated recovery client's current
access token is retained in memory, including any refresh during password update.
The SDK clears its local session even when remote revocation fails; retry therefore
calls the same global logout endpoint with that retained user token instead of
silently succeeding without a request. It uses no service key, restores no session,
and clears the token on completion or unmount.
Already-issued access JWTs can remain valid until their expiry
(the supported runtime defaults to 3,600 seconds), so operators must keep that
expiry bounded and use signing-key rotation only for incident response. The
`/auth/*` boundary is no-store/no-referrer, excludes analytics, denies framing
and unnecessary browser capabilities, and restricts network connections to the
same origin plus the exact configured HTTPS Supabase origin. Its CSP still
requires `unsafe-inline` for Next.js hydration and the request-time config
script; it is defense in depth rather than a nonce-backed complete XSS boundary.
Site-wide HSTS remains an edge responsibility. Analytics never loads on
`/auth/*` or while callback keys remain in a non-auth URL; a bounded client
recheck enables it only after auth-js has scrubbed an ordinary OAuth callback.

The committed GoTrue override pins `supabase/gotrue:v2.189.0`, enables email
signup with confirmation, enforces its 15-byte minimum and fail-closed Have I
Been Pwned screening, bounds access JWT and recovery-email validity to one hour,
requires reauthentication for ordinary password changes, sends password-change
notifications, disables the unused phone-login/autoconfirm surface, and keys
`/token` rate limiting from the Cloudflare-owned `CF-Connecting-IP` header. The
project wrapper also pins the reviewed upstream Docker bundle, recreates rather
than merely restarts containers when policy may have changed, and verifies the
live Auth image, environment, and Kong loopback bindings. The richer Unicode,
context, and 72-UTF-8-byte application policy is owned by the same-origin Next
proxy; direct external Supabase browser deployments are unsupported because
they would bypass it. The rate-limit header is trusted only in the supported
Tunnel-to-loopback-Caddy topology; Kong/Auth must not have a public bypass.
CAPTCHA requires a real provider secret and a corresponding browser site-key
integration and therefore remains an explicit pre-public-launch operator gate
rather than a fabricated default.
The standalone app also has a server-rendered owner admin boundary. `/admin`
renders the visible username/password entry page. `/admin/login` validates
credentials server-side, rate-limits repeated failures by trusted client IP, and
sets a signed HTTP-only admin session cookie scoped to `/admin` on success. The
limiter accepts only the deployment-selected, proxy-sanitized client-IP header
(ingress-nginx `x-real-ip` or the supported VM's `cf-connecting-ip`) and hashes
that bounded address before creating a fixed-cardinality per-IP Redis key;
attacker-controlled usernames never allocate additional keys. When
`REDIS_URL` is configured, an atomic Lua increment makes failed-attempt state
shared across replicas; Redis read/write/clear failure denies login, and a
successful login clears the shared key before issuing a session. A bounded
in-process fallback exists only for non-Kubernetes development without Redis.
`PROCHARTS_ADMIN_USERNAME` and `PROCHARTS_ADMIN_PASSWORD` remain the bootstrap
credential source. After an admin changes the password from
`/admin/settings`, the app writes a salted scrypt password hash to a
server-only credential file, defaulting to
`$HOME/.procharts/admin-credentials.json` unless
`PROCHARTS_ADMIN_CREDENTIALS_FILE` points elsewhere. Once that file exists, it
is the active password source and the env password is no longer accepted by the
login form. Private admin pages and admin route handlers verify the signed
session server-side against the active credential source, while middleware only
adds no-store cache headers for `/admin/*`; this keeps mutable password state in
Node server code instead of middleware. `/admin/settings` provides the
authenticated password-change form and refreshes the session cookie after a
successful change. `/admin/users` lists Supabase Auth users through
`supabase.auth.admin.listUsers` with a server-only service-role key, then joins
matching `public.user_profiles`, `public.chart_layouts`, and recent
`public.user_session_activity` rows for profile, saved-layout, and login/session
activity. `user_session_activity` is created by the third project migration and
records Supabase session identifiers, login IP, last IP, IP header source,
user-agent, limited browser context, sign-in/sign-out timestamps, and a
server-side HMAC fingerprint hash. The browser sends a clearable local device
marker to `/api/user-tracking`; that route validates the Supabase bearer token,
captures IP/user-agent metadata on the server, hashes the marker with
`PROCHARTS_TRACKING_SALT` when configured or the service-role key fallback, and
writes through the service-role boundary. The raw device marker is not stored in
Postgres, and the tracking table has RLS enabled with direct anon/authenticated
grants revoked. If the telemetry table is missing from PostgREST's schema cache,
the admin users page keeps account rows visible and shows a migration-needed
warning instead of raw Supabase internals. The users route is disabled until the app runtime has valid
admin credentials, `SUPABASE_SERVICE_ROLE_KEY`, and either `SUPABASE_URL` or
`NEXT_PUBLIC_SUPABASE_URL`. The privileged key remains server runtime state; it
must not be copied into `NEXT_PUBLIC_*` variables or exposed to browser code.
`/admin/database` is the database studio: a Supabase-Studio-class console rendered
inside the same admin boundary. It reads the running database through
`postgres-meta`, the introspection service already shipped by the Supabase Docker
runtime, which Kong publishes at `${SUPABASE_URL}/pg/*` behind `key-auth` plus the
`admin` ACL group; the server-only service-role key the admin panel already holds is
what satisfies that group. The studio therefore adds no runtime dependency, opens no
Postgres port, and never exposes the self-hosted Supabase Studio container.
`app/procharts/lib/admin-pg-meta.ts` is the only transport: a server-only fetch
wrapper carrying the service-role key, a 20s timeout, `no-store`, and React `cache`
dedupe, wrapping the `tables`, `schemas`, `policies`, `indexes`, `triggers`,
`functions`, `views`, `types`, `extensions`, `publications`, `roles` and `query`
endpoints. `app/procharts/lib/admin-supabase-config.ts` resolves the shared
`SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` pair for both the users page and the studio,
so a missing key degrades to the same configuration panel rather than a stack trace.
Foreign keys are deliberately **not** read from `postgres-meta`'s
`table.relationships` field: that field reports both directions on every table and
expands a composite key into the cross-product of its columns. `listForeignKeys` reads
`pg_constraint` directly instead, returning one row per constraint with the column
pairs in their real order plus the update/delete rules, which is what the column FK
badges, the relations tables, and the diagram all consume.
Row counts follow the planner where it is cheap and the table where it is not: the
overview counts every table at or under 64 MB in one batched `union all` statement
(bounded to 60 tables) and keeps `live_rows_estimate` for anything larger, because a
never-analyzed database reports zero for every table.
All SQL is built by the pure, unit-tested `app/procharts/lib/admin-studio-sql.ts`:
identifiers are quoted and validated against live introspection rather than
interpolated from request parameters, page/limit values are clamped, and the console
guard masks comments and string literals before checking that the statement is a single
read (`select`, `with`, `table`, `values`, `explain`, `show`), rejecting writes, DDL,
session changes, `into`, and host-reading functions, then wrapping the statement in a
500-row cap. `app/procharts/lib/admin-studio-erd.ts` turns the constraint graph into
deterministic SVG geometry so the relations diagram is server-rendered with no client
layout library. Password hashes and one-time token columns render as a placeholder in
every grid. The SQL console is a server action that re-verifies the admin session
itself, because server actions are their own endpoints and cannot inherit the page's
gate.
The admin panel presentation now uses a shared server-component shell in
`app/procharts/app/admin/admin-shell.tsx`. Authenticated admin pages
compose that shell with a reusable top navigation and page hero, while the
login page reuses the same visual design tokens without rendering protected
navigation. This keeps future admin sections aligned to the same chrome without
moving admin auth or Supabase service-role logic into client-side code.
On the production VM, `/etc/procharts/app.env` may keep the admin route's
server-only `SUPABASE_URL` pointed at a host-local Supabase Kong address. The
immutable app now runs in a container, where host loopback and private host
addresses are not reliable routes to Kong. `start_app_container` therefore
passes `http://kong:8000` after the container env file, using Kong's alias on
the shared `supabase_default` network and matching the image's frozen Supabase
proxy target. A nonstandard topology can set
`PROCHARTS_SUPABASE_CONTAINER_URL` explicitly. The env file and host process
environment are not mutated.
Browser auth continues to use the public same-domain Supabase URL through the
`NEXT_PUBLIC_*` variables.
For the local Docker Supabase runtime, the browser app reads
`NEXT_PUBLIC_SUPABASE_URL` plus `NEXT_PUBLIC_SUPABASE_ANON_KEY` or
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from the standalone app's ignored
`.env.local`, while Google/GitHub provider credentials stay in the ignored
`infra/supabase/runtime/.env` file and are passed into the Supabase Auth
container through the matching `GOTRUE_EXTERNAL_*` Docker Compose environment
entries.
Provider brand icons for those auth buttons are static public app assets under
`app/procharts/public/auth`, served by Next.js as `/auth/*.svg`.
They are presentation-only assets and do not change the Supabase auth boundary
or provider configuration.

The product auth dialog offers email/password login and signup alongside the
existing Google and GitHub Supabase handshakes. Signup exposes the shared
password-readiness checks and Web Crypto generator; login preserves legacy
credential compatibility; forgot-password uses enumeration-safe copy and the
dedicated reset route. The separate `/admin` login remains a server-validated,
HTTP-only-cookie form and is not part of the public Supabase account flow.

Signed-out users are allowed to use the public chart exploration surface:
loading charts, changing/searching pairs, using the `1d` timeframe, switching
chart type, using and persisting drawings, viewing the read-only baseline Volume study,
panning/zooming, fullscreen, and resetting view. Other timeframes, the indicator
picker, and every non-Volume study require an account. Guest normalization is
deny-by-default and view-only: the first render starts with a fresh Volume instance,
saved layouts are projected to Volume-only after a signed-out session resolves, and
the legend omits hide, settings, remove, favorite, duplicate, and move actions. The
account layout remains intact in storage, and its complete indicator list is restored
when a session signs in on the same page. Indicator mutation and active-layout
persistence also verify the live session so stale dialogs, context menus, pane chrome,
or asynchronous callbacks cannot overwrite that saved account state after sign-out.
Account-dependent productivity and sharing actions remain gated behind a
Supabase session: indicator templates, layout setup and saved layouts, chart
settings, snapshots, alerts, bar replay, save, broker trading, and publishing.

**Waiting for that session must not cost the first paint.** The saved-layout
restore is gated on `authResolved` because `projectSavedChartLayoutForGuest`
has to know whether to strip account indicators and force the free interval --
but `getSession()` is a round trip, and until it landed the workspace rendered
its factory defaults: `DEFAULT_ACCOUNT_LAYOUT_SYMBOL` (BTCUSDT), the light
theme, and the single default indicator. The 2026-09-01 recording caught that
whole state on screen while the URL already said `STOCK:STRL`. Nothing in it is
an entitlement, though: the guest projection rewrites only `indicators` and
`timeframe`. `readStoredChartPresentation` therefore reads the active layout's
symbol, interval, theme and chart style straight out of `localStorage` and
applies them in a mount-time layout effect, which runs after hydration commits
and before the browser paints -- so the default markup is never rasterised and
hydration still matches the server exactly. A `?symbol=` deep link outranks
storage here as it does everywhere else, so a deep-linked visitor also gets
their first paint on the right symbol. Entitlements still wait for the session,
and a visitor who resolves to signed out is corrected by the guest projection.

### 1.3 Repository Licensing

ProCharting is proprietary software and is not open-source or free-to-use. The
root repository license is the source-of-truth all-rights-reserved notice.
The root GitHub install facade and each distributable `@procharting/*`
workspace package use `SEE LICENSE IN LICENSE` package metadata and carry a
package-local `LICENSE` file so packed artifacts retain the proprietary terms.
Private harness packages, such as the standalone Next.js QA app and benchmarks,
use `UNLICENSED` metadata to avoid implying public reuse rights.

Installation instructions describe package mechanics only. Production use,
commercial use, redistribution, SaaS use, hosted use, or embedding ProCharting
inside another product or service requires prior written permission and a valid
paid license from Oleg Rabinovich.

### 2. Verification Tooling

The root TypeScript config is a solution-style project that references the package
projects and does not include generated outputs as root source files. Root verification
uses package-level TypeScript configs for library packages, the standalone Next test app
config for `app/procharts`, and typed ESLint only over package `src` folders
plus the test app `app` folder.

GitHub Actions pins pnpm to the repository package-manager version. Install, build, and
test are blocking CI checks. Typecheck and lint currently run as audit checks because
the legacy source has known issues that are tracked in `todo.md`.

Source typechecking resolves workspace package imports to `packages/*/src` through
the root TypeScript path aliases. Generated `dist/` outputs and `.tsbuildinfo` files
are build artifacts, not source-of-truth architecture inputs. The current source
baseline passes `pnpm typecheck`; lint still surfaces broader legacy cleanup debt.

Workspace packages are local source packages until they are explicitly published.
As of May 31, 2026, npm registry lookups for `@procharting/core` and
`@procharting/prices` return `E404`, so public registry install commands are
post-publication instructions rather than the current development path.
Authenticated publish attempts also require the `@procharting` npm scope to
exist and be writable by the publishing account; npm currently returns
`E404 Scope not found` for package publish attempts and `E403` for org/team
inspection with the current `.env` npm token.

The repository root also acts as a narrow GitHub-install facade named
`procharting`. Package managers install the repository root for a dependency
like `github:rabinovich101/ProCharting`, so the root package builds a
self-contained ESM chart facade under `dist/` for `procharting` and exposes the
built price client at `procharting/prices`. This facade is intentionally
separate from the internal workspace package names: workspace development and
eventual npm publishing still use the `@procharting/*` package boundaries, while
direct GitHub consumers use the root `procharting` import. Installing only
`#path:/packages/core` is not a supported direct GitHub path because the
subpackage depends on sibling workspace packages through `workspace:*`.

`@procharting/core` builds its runtime ESM output with Vite and then removes the
package `.tsbuildinfo` file before emitting TypeScript declarations with
`tsc --emitDeclarationOnly`. This keeps Vite's cleaned runtime output and the
package `types` entry in sync for npm publication.

The core renderer factory lazy-loads WebGPU and WebGL packages when those
renderers are explicitly requested. The wrappers do not expose the concrete
renderer to the render loop until their async `initialize(canvas)` call
completes, so explicit GPU renderers cannot be called while their
device/context fields are still unset.

The standalone `app/procharts` app owns its own Playwright e2e
harness under `tests/e2e`. The harness runs the Next dev server on
`127.0.0.1:3100`, mocks `/api/binance` candle responses, and replaces
the browser Binance WebSocket with a local no-op socket before the app boots.
This keeps signup/login entry tests and public chart-control tests independent
from live Binance and external Supabase projects.

Auth in the harness is per-spec rather than per-deployment. The dev server sets
`NEXT_PUBLIC_SUPABASE_URL` to the app's own origin with a dummy publishable key,
so `getSupabaseBrowserClient()` returns a real GoTrue client whose every request
is same-origin and interceptable; the server-side `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` stay empty, so `/api/*` and `/admin` continue to
report Supabase as unconfigured. `tests/e2e/support/session.ts` exports
`signInAsTestUser(page)`, which writes a session into the GoTrue storage key
before the page loads and route-mocks `**/auth/v1/**`. Specs that drive
account-only surfaces — `/backtester` and `/scanner` behind `AuthGate`, and the
chart page's non-daily timeframes and indicators — call it; specs that cover the
guest tier simply do not, and get a signed-out visitor with no network calls.
Focused auth specs drive the email signup, login, forgot-password, and recovery
forms against intercepted GoTrue requests. Session seeding remains the faster
fixture for specs whose subject is an already-authenticated product surface.

The Playwright web server
starts plain `next dev` directly rather than the app's Turbopack `npm run dev`
script because local Turbopack startup can fail before tests with transient
`.next` manifest files missing.

As of May 31, 2026, the automatic renderer path selects Canvas2D because it is
the complete package-rendering path used by the runnable chart app. The WebGPU
and WebGL packages remain available behind explicit renderer selection while
their full data upload and draw paths continue to mature.

### 3. Renderer Architecture

The library uses a pluggable renderer architecture with three implementations:

#### WebGPU Renderer (Primary)

- Compute shaders for data decimation
- GPU-based viewport culling
- Multi-sample anti-aliasing (MSAA)
- Parallel data processing

#### WebGL 2.0 Renderer (Fallback)

- Instanced rendering
- Transform feedback
- Vertex array objects
- Texture atlases
- Multisample color renderbuffers match the default framebuffer alpha/format
  choice so MSAA resolves can blit without WebGL format-mismatch warnings.

#### Canvas2D Renderer (Compatibility)

- Software rendering fallback
- Draws candlestick, line/area, and bar/volume series from the render scene's
  source data.
- Draws a TradingView `grid3`-style single-pane chart grid using an 80px
  preferred right price axis that can compact to 72px, a 28px bottom time axis,
  32-40px target horizontal gridline spacing, nice price/time ticks, clipped
  plot-pane series drawing, candle volume overlay, current-price dotted line
  with right-axis marker, plot-only crosshair price/time axis labels, a
  top-left OHLC/volume legend, and hover-revealed bottom
  zoom/scroll/reset/latest controls.
- Uses shared grid geometry in `packages/core/src/grid-layout.ts` so Canvas2D
  drawing and pointer hit-testing agree on plot, price-scale, time-scale,
  bottom-control, and axis-corner areas.
- Plot and time-axis drags pan the time range without mutating pane geometry.
  Price-axis vertical drags scale the Y range without resizing the chart pane.
- Honors light, dark, and custom chart theme tokens when building the render
  scene for the Canvas2D path.
- Maximum compatibility

`tradingview_grid3.json` is the current external reference for TradingView-like
chart-grid behavior and now drives the Canvas2D single-pane runtime contract for
the measured areas: right price-scale auto sizing between 72px and 80px,
horizontal no-op price-axis drags, mouse-anchored vertical price-axis scale
drags, plot-only crosshair labels, denser horizontal gridline spacing, candle
body sizing from logical bar spacing, volume overlay height, current-price
marker alignment, and pixel/price/time formulas.

`ChartOptions.grid` exposes the implemented grid knobs for consumers:
`priceScaleWidth`, `minPriceScaleWidth`, `timeScaleHeight`, minimum plot
dimensions, `rightOffsetBars`, `horizontalGridLineSpacing`, bottom controls,
and legend visibility. The defaults follow the verified `tradingview_grid3.json`
single-pane measurements. Multi-pane splitters and pane maximize/minimize
remain intentionally outside the runtime contract until the JSON's
live-inspection-only areas are verified.

### 4. Data Pipeline

```
Raw Data → Binary Encoding → GPU Buffer → Compute Shader → Decimation → Rendering
```

**Key Components:**

1. **Binary Encoding**: Compact data representation (< 100 bytes/point)
2. **Ring Buffers**: Zero-copy streaming updates
3. **GPU Decimation**: Douglas-Peucker algorithm in compute shaders
4. **LOD System**: Automatic level-of-detail based on zoom

The public chart `CandlestickData` contract uses six numeric fields: `time`,
`open`, `high`, `low`, `close`, and `volume`. The binary chart pipeline writes
all six fields into fixed-width candle records, so consumers should pass
`volume: 0` when their market data source has no volume.

Canvas2D time-axis rendering accepts millisecond Unix timestamps as the primary
contract and still normalizes legacy second-based timestamps for compatibility.
The standalone chart app consumes millisecond timestamps from its Binance data
flow so the public data contract is exercised directly.

`@procharting/core` render scenes currently carry both `sourceData` and binary
series buffers. Canvas2D renders directly from `sourceData` to preserve
timestamp precision and keep the runnable chart app usable, while the binary
buffer remains the handoff shape for GPU-oriented renderer work.

### 5. Price Data Package

`@procharting/prices` is a publishable package boundary for market data access.
It is intentionally separate from the rendering packages and from
`@procharting/data`, which remains focused on binary buffers, decimation,
encoding, and streaming internals.

The public API is centered on:

```typescript
import { createPriceClient } from '@procharting/prices';

const client = createPriceClient({
  symbol: 'AAPL',
  provider: 'default',
});

const candles = await client.getPrices({ interval: '1d', limit: 30 });
```

Provider architecture:

- `CustomPriceProvider` wraps user-supplied `pricesApi` functions.
- `DefaultPriceProvider` uses a no-key Stooq CSV adapter for daily, weekly, and
  monthly historical candles.
- `TradingViewMcpProvider` is an adapter-only integration. TradingView MCP tools
  may exist in Codex or another MCP runtime, but they are not a stable npm
  runtime dependency for all end users.

The default provider keeps its public fetch override portable by passing request
URLs as strings. This avoids leaking DOM-only `URL` or `RequestInit` globals into
the published TypeScript declarations, so Node-style consumers can import the
package without enabling DOM libs just for package types.

All providers normalize to:

```typescript
type PriceCandle = {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

type LatestPrice = {
  symbol: string;
  price: number;
  timestamp: number;
  source: string;
};
```

The package builds ESM, CommonJS, and TypeScript declaration outputs under
`packages/prices/dist`. The CommonJS output includes a nested package metadata
file so `require('@procharting/prices')` works even though the package root is
`type: module`.

When verifying repacked local tarballs with Yarn 1, use a fresh tarball path or
clear the Yarn cache. Yarn 1 may reuse a cached `file:` tarball when the package
name, version, and filename are unchanged, which can make declaration checks read
stale package contents even after `npm pack` produced a correct tarball.

### 6. Chart Test App

`app/procharts` is a standalone Next.js app used for visual browser
verification of a live Binance market chart. Its main chart route lives in
`app/procharts/features/chart/components/chart-workspace.tsx`, the Binance REST candle proxy lives in
`app/procharts/app/api/binance/route.ts`, and the live spot ticker
universe is exposed through `app/procharts/app/api/binance/tickers/route.ts`.

As of May 31, 2026, this app draws its chart directly with Canvas 2D inside the
client component. It does not instantiate `@procharting/core` or the WebGPU/WebGL
renderer factory path. The app is therefore a live chart UX and QA harness rather
than a direct example of the packaged renderer architecture.

The standalone app's TradingView-style desktop Layout setup control is also a
local QA-harness feature. Grouped split definitions are pure chart configuration
in `features/chart/lib/chart-layout-options.ts`; the right-side panel in
`features/chart/components/chart-workspace.tsx` applies the selected grid definition to the
chart stage. Every visible layout cell renders through the shared `ChartPane`
component and owns an indexed chart session: symbol, timeframe, candles,
loading/error state, live-feed status, crosshair, drag state, logical view
range, and manual price range. Clicking any pane makes it the active pane; the
top command-bar symbol and timeframe controls then update that pane only unless
the corresponding layout sync toggle is enabled. New panes still start as copies
of the active pane, then diverge independently after selection. A single Binance
websocket subscribes to the unique streams required by visible panes and routes
incoming klines to matching pane sessions. Indicator legend menus and the
root-level indicator settings dialog remain targeted by pane index and
indicator id so shared overlay controls do not open the same control in every
pane. These split-pane behaviors remain local to the QA harness and do not
change packaged renderer contracts.

The chart app supports:

- Binance spot symbols loaded from Binance `exchangeInfo`, filtered to trading
  spot symbols, with curated favorites retained as labels/colors and offline
  fallback.
- Binance spot symbols selected from a compact top command-bar dropdown.
- Timeframes `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`, `1w`, and `1M`,
  exposed through a compact custom toolbar dropdown that keeps the selected
  value short on mobile.
- Candlestick, line, and area drawing modes, exposed through a compact custom
  toolbar dropdown with icon-style glyphs. Unsupported chart types are not
  shown.
- A TradingView-style Indicators picker with search, built-in category filters,
  active count, and support for the app's local technical-indicator registry:
  Volume, SMA, EMA, Bollinger Bands, VWAP (anchored, with bands), RSI, MACD, Stochastic,
  Donchian Channels, WMA, Momentum, Rate of Change, Accumulation/Distribution,
  ATR, Bollinger %B, and Bollinger BandWidth.
- Header command SVG icons are registered in the local `HeaderIcon` map in
  `features/chart/components/chart-workspace.tsx`; shared toolbar, left-rail, and icon-picker styling in
  `app/globals.css` standardizes stroke weight, hover plates, and active states
  around that local map plus `lucide-react` controls. Chart-style selector
  glyphs remain CSS-drawn per option in `app/globals.css`.
- The drawing Icons tab catalogs in `features/chart/data/icon-data.ts` and
  `features/chart/data/icon-picker-data.ts` are generated together by
  `scripts/gen-icon-data.mjs` from `@phosphor-icons/core` regular SVG assets.
  The generator scales Phosphor's 256 viewBox paths into the app's existing
  0 0 24 SVG contract and preserves stable `icon:` glyph ids for saved
  drawings; the synchronous file owns their lookup/rendering while the lazy
  file owns category grouping and stickers.
- Header modals, including Symbol search, are fixed descendants of the top
  command bar. The top bar's stacking context intentionally sits above
  chart-stage controls so modal backdrops cover the authenticated drawing-tool
  rail instead of allowing left-side tools to paint over dialogs.
- The chart stage owns a TradingView-style top-left DOM instrument/OHLC overlay
  synced to the latest candle or the candle under the crosshair. The canvas no
  longer paints that instrument row directly, which keeps the white-rectangle
  OHLC area crisp and readable over the dark grid. The canvas plot/grid begins
  at the top of the chart stage behind this overlay instead of reserving a blank
  legend strip, matching TradingView's floating-legend layout. The overlay
  mirrors TradingView's status line exactly: plain `{typography.body-dense}`
  text (no pill/background), a market-status dot, a `{typography.body-strong}`
  symbol/timeframe title, and
  muted O/H/L/C letters with values colored by bar direction from the active
  candle palette. Optional inline items (bar change, compact `Vol`, last-day
  change vs the previous UTC day's close) remain toggleable. The primary pane's
  optional ProCharts logo sits beneath the title in the former action-row
  footprint; it is non-interactive and secondary split panes do not repeat it.
- Right-clicking the instrument legend opens a TradingView-parity context menu
  (portal at the cursor, 32px rows, left check cell, separators, gear-icon
  `Settings…` item that opens the chart settings dialog on the Status line tab).
  Every toggle applies immediately and closes the menu. The toggles live in
  `ChartSettingsState` (`showSymbolTitle`, `showStatusLine` = Chart values,
  `showBarChangeValues`, `showVolumeValue`, `showLastDayChange`,
  `showChartLogo`, `showIndicatorLegendTitles`,
  `showIndicatorLegendInputs`, `showIndicatorLegend` = Indicator values) and are
  normalized over `DEFAULT_CHART_SETTINGS` when saved layouts apply, including
  migration of the former Buy/Sell visibility preference, so older layouts keep
  working. Indicator legend rows honor the titles/inputs/values toggles
  independently (title-only, values-only, or hidden), and the price-pane
  indicator legend reflows its top offset based on legend-line and primary-logo
  visibility.
- The main price plot owns a separate TradingView-style chart context menu in
  `features/chart/components/chart-context-menu.tsx`. Its trigger is attached only through
  `ChartStage`'s price-canvas `canvasProps.onContextMenu`; oscillator canvases intentionally have no
  custom context-menu handler. Non-left mouse-downs and macOS Control-click return before
  chart/drawing drag logic, preserving Windows Ctrl-based drawing magnet behavior. Empty panes and
  panes without a live price range never create price-bearing menu state; the event-time guard reads
  the current canvas bounds rather than a render-time snapshot.
  `ChartStage` resolves the current plot hover into the clicked raw price, formatted price, symbol,
  last price, and pane-local drawing/indicator counts, then keeps only the transient fixed-position
  menu state. Domain actions remain in `ChartWorkspace`: reset and price copy reuse navigation and
  clipboard paths; the displayed clicked price seeds the existing alert editor; broker entry,
  Object Tree/Data Window, template save, chart settings, and scoped remove-all actions route through
  their existing state owners. Pane indicator removal records one history snapshot for the whole
  command. A legacy shared `ActiveIndicator` may persist `excludedPaneIndexes`; removing it from one
  split chart adds that pane to the exclusion set instead of deleting the indicator from sibling
  charts. Pane-owned indicators and indicator drawings on the clicked pane are removed normally.
  The order rows open the safe broker-selection boundary and never simulate an execution. The Chart
  template flyout and main menu are viewport-clamped portals, use the installed icon set and theme
  tokens, expose synchronized submenu ARIA state, dismiss on Tab without trapping normal focus,
  support arrow-key focus, and register as one `popup` in the shared dismiss-layer stack. Focused
  Playwright coverage in `tests/e2e/chart-context-menu.spec.ts` pins price-canvas activation,
  oscillator non-activation, empty-pane and macOS context gestures, shared-indicator pane scoping,
  atomic undo, flyout behavior, action routing, and Escape/outside-pointer dismissal.
- Chart canvas layout keeps an internal left plot gutter inside the chart layer
  so moving candle, grid, drawing, volume, indicator, and crosshair lines start
  away from the drawing-tool rail boundary, matching TradingView's visual
  separation without making the outer rail/chart CSS layers overlap.
- The chart stage also owns the authenticated TradingView-style drawing-tool
  rail. As of June 23, 2026, that rail is a dedicated chart-stage CSS grid
  column: signed-in chart grids render beside it instead of underneath it,
  while signed-out chart grids keep a single full-width column. Its chart-facing
  edge mirrors the top command bar's subtle border and accent-tinted one-pixel
  powered edge, preserving the same control-to-plot boundary in both axes.
  Logged-in users
  get the recorded Cursor group with Cross/Dot modes and
  the Trend Line Tools group with implemented Trendline, Ray, Info line,
  Extended line, Trend angle, Horizontal line, Horizontal ray, Vertical line,
  Cross line, Parallel channel, Regression trend, Flat top/bottom, and Disjoint
  channel tools, plus a Brushes/Arrows/Shapes group with Brush, Highlighter,
  Arrow marker, Arrow, Arrow mark up/down, Rectangle, Rotated rectangle, Path,
  Circle, Ellipse, Polyline, Triangle, Arc, Curve, and Double curve. Enabled
  drawing tools can also be activated from their advertised keyboard shortcuts
  when focus is not in an editable field. Drawing anchors are stored as logical
  bar index plus price plus an optional candle timestamp; timestamped anchors are
  remapped to the active timeframe before drawing, hit-testing, statistics,
  VWAP/profile calculations, and coordinate labels. Horizontal line,
  Horizontal ray,
  Vertical line, and Cross line use one anchor; Trendline, Ray, Info line,
  Extended line, Trend angle, and Regression trend use two anchors; Parallel
  channel and Flat top/bottom use three anchors; Disjoint channel uses four
  anchors. Shape tools use the same anchor model: Brush/Highlighter sample
  anchors while dragging, Path/Polyline collect variable anchors until Escape,
  double-click, or their cap, marker arrows use one anchor, Arrow,
  Rectangle/Circle/Ellipse use two anchors, Rotated rectangle/Triangle/Arc/Curve
  use three anchors, and Double curve uses four anchors. Ray renders from its
  origin through the second anchor and extends to
  the chart boundary in that direction without storing an extra synthetic
  endpoint. Extended line renders the same two anchors infinitely in both
  directions, while one-anchor line tools render full-width/full-height guide
  segments from their anchor. Channel drawings render their rails from shared
  segment geometry (the parallel channel's width is a vertical offset, and the
  regression trend draws a fitted model instead) and shape drawings use shared
  canvas-space polygon, curve, ellipse, and polyline hit-test helpers so canvas
  drawing, hit-testing, text placement, and body drag agree on the same visible
  shape.
  The left drawing rail also has a TradingView-style Icons group after the Text
  and notes / Content annotation tools. Its menu keeps the emoji-first
  bottom-tab pattern for Emojis, Stickers, and Icons, and creates a one-anchor
  `emoji` drawing whose selected glyph is stored in the existing drawing `text`
  field. Emoji drawings reuse the text drawing render, hit-test, selection,
  floating-toolbar, and browser-local persistence paths rather than introducing
  a separate storage boundary.
  A standalone Measure ruler button follows the Icons group in the left
  rail. A same-slot Zoom in button follows Measure, enters a one-shot
  marquee mode, zooms the active pane to the dragged box on release, clears
  its active state, then shows a left-rail Zoom out button underneath while
  a pre-zoom view is available to restore. Magnet mode follows Zoom in on the
  left rail and opens a menu with Off, Weak magnet, and Strong magnet choices
  without changing selected drawing tool.
  Measure creates a two-anchor
  `measure` drawing that reuses the same logical-index,
  price, timestamp, persistence, hit-test, and drag infrastructure as the other
  drawing objects, while rendering with a TradingView-like blue measured range:
  translucent rectangle, dashed endpoint guides, price/time axis labels, and a
  compact readout for price change, percent, bar/time span, and range volume.
  Drawings are rendered in the main price-pane canvas pass, and selected
  drawings show a DOM floating toolbar with working TradingView-like quick
  controls for templates, line color, opacity, text, line width, line style,
  arrow ends, settings, local alert state, lock/unlock, delete, and more
  actions. For two-anchor drawings, the Settings action opens a TradingView-like
  floating object dialog with Style, Text, Coordinates, and Visibility tabs; the
  Style tab owns Trendline extension, midpoint, price-label, and stats controls,
  while Coordinates edits anchor price before bar to match TradingView's
  property dialog. Drawing text uses the saved vertical alignment as a
  line-relative placement: Top and Bottom offset the label along the rendered
  segment's perpendicular direction and clamp it inside the plot area, so text
  entered in the Text tab can sit above a sloped Trendline or Ray instead of
  only moving upward on the screen. Pointer hover state also records unlocked
  drawing body and handle hits, showing a hand cursor over a movable line body,
  a pointer over movable handles, and a grabbing cursor during the active move.
  The abstract
  selected-toolbar glyphs use Lucide React icons so actions like lock, delete,
  alert, settings, and overflow read as familiar tool icons instead of bespoke
  CSS drawings. The More action opens a TradingView-style context menu with
  grouped rows for visual order, interval visibility, clone/copy shortcuts,
  mutually exclusive sync scope, and hide/show; visual order and interval
  visibility use flyout submenus so the top-level dots menu stays compact. The
  selected-object toolbar is positioned near the top of the plot pane by
  default, can be moved by dragging its far-left handle, and does not follow the
  selected drawing as it is dragged or resized. Drawing objects store
  visibility, interval and per-timeframe visibility, line style, opacity,
  Trendline extension, arrow-end choices, formatted text, middle-point,
  price-label, stats-label, alert configuration, and local sync flags in
  addition to anchors/color/width. Hidden or interval-filtered drawings
  do not render or participate in hit-testing, while the currently selected
  object can still keep its toolbar open for correction. Locked drawings stay
  visually solid and remain selectable, but do not respond to drag/resize
  gestures and cannot be deleted until unlocked again. Drawing tools, pixels,
  selected-object controls, hit-testing, and local persistence remain available
  to signed-out users as part of the free `1d` chart. Drawings are scoped to pane
  index and do not alter candle, indicator, or renderer package contracts.
- Active indicators are stored as registry-backed instances with mutable
  settings. HTML legend/action rows mirror the canvas visual layout: price
  overlays sit under the instrument/OHLC row, volume controls sit over the
  main price pane's lower volume overlay band, and oscillator controls sit
  over their lower panes. Rows stay
  compact by default and expand on desktop hover/focus/open states to expose
  controls for hide/show, settings, remove, duplicate, and ordering actions.
  Ordering actions are scoped to the row's current visible legend group, so
  lower-pane indicators move relative to other oscillator panes instead of
  stepping invisibly through price/volume indicators. The price-overlay legend
  stack is height-bounded and scrollable so many active overlays cannot cover
  lower-pane indicator controls.
  Settings such as length, source, standard deviation, MACD fast/slow/signal,
  MACD oscillator/signal MA type, primary/secondary/tertiary series colors,
  Bollinger fill color, Stochastic %D color, volume down color, and MACD
  histogram positive/negative colors update the active instance and redraw the
  chart. With the definition's default histogram colors, the MACD presentation
  adapter emits TradingView's four per-bar states before the canvas boundary:
  strong/light teal for a non-negative histogram growing/fading, and light/strong
  red for a negative histogram recovering/falling. Zero belongs to the teal side:
  a negative-to-zero/positive crossing is strong teal, while a
  non-negative-to-negative crossing is strong red. The comparison is the strict
  `previous < current` rule,
  so equality and the first valid bar use the non-rising shade; an actual user
  color override deliberately retains the two-color positive/negative contract.
  Indicator series are cached per pane by candle-array reference and
  active-indicator state, so hover-only `mousePos` updates can refresh legend
  values for the snapped candle without recomputing every indicator from the full
  candle history.
- RSI uses the shared multi-line indicator model: the primary RSI line is
  calculated from the selected source, and a TradingView-style RSI-based
  moving average line is calculated from that RSI series using the existing
  `period2`/`oscillatorMaType` settings and secondary color.
- Selected price overlays participate in automatic Y-range fitting and draw on
  the main price pane. Volume draws in a TradingView-style bottom overlay band
  inside the main price pane and does not reserve a separate row; oscillator
  indicators draw in compact lower panes with guide lines and right-side value
  labels. Lower-pane headers are DOM legend/action rows that reuse the same
  per-candle legend-value extraction, so MACD line, signal, and histogram
  values update to the candle under the crosshair without recalculating the
  indicator series during hover.
- Oscillator indicators now render as separate stacked indicator canvases
  below the main price canvas inside each standalone chart layout cell. Thin
  row-resize handles adjust adjacent stack percentages, so lower indicators can
  be resized TradingView-style without changing chart drawing storage or package
  renderer contracts. Those percentages persist through
  `SavedChartPaneSnapshot.paneStackPercents`; row order, collapse, and maximize
  persist through its positional `paneStackState` (see "Saved layout persistence
  and account sync"). Lower-pane
  indicator canvases reuse the main chart time scale and draw the shared time
  axis on the bottom indicator pane when oscillator panes are present.
- Dark/light UI themes.
- TradingView-style chart scale behavior: interval-specific default bar density,
  a small right-side future offset, semantic time-axis ticks, pixel-targeted
  nice price ticks, a dotted current-price guide with a right-axis marker,
  latest-candle-anchored wheel zoom (a visible newest candle stays at its
  current x-coordinate while history expands/contracts; an off-screen newest
  candle retains the historical right-edge anchor), center-anchored left-rail
  zoom button, horizontal/Shift-wheel timeline pan, reset, crosshair,
  DOM-rendered high-contrast OHLC overlay, and responsive
  desktop/tablet/mobile layouts.
- TradingView-style right price-scale interaction: the right axis is a distinct
  pointer hit area, vertical axis drags create a manual Y range anchored to the
  pointer price, and plot drags can pan that manual price range vertically until
  reset or market reload re-enables automatic Y fitting.
- The standalone pane owns price-scale mode beside that same viewport state:
  `manualPriceRange === null` means continuous visible-data Auto fitting, while
  nullable `lockedPriceToBarRatio` captures price units per visible logical bar.
  Time zooms resize the manual Y range around its center while the ratio is
  locked; direct price-axis scaling establishes a new locked ratio. The
  bottom-right DOM settings menu is only a controller for this pane state and
  does not introduce a second renderer viewport.
- TradingView-style two-sided time panning: the chart view is modeled as logical
  bar slots rather than only `candles.slice(start, end)`, so horizontal pan and
  wheel zoom can preserve empty slots both to the right of the latest candle and
  before the earliest loaded candle while candles, gridlines, crosshair labels,
  and time labels stay aligned. Logical start indices are finite but otherwise
  unbounded; the existing older-history backfill still prepends available data
  without moving the visible time window, then leaves virtual pre-history slots
  available after the provider's history is exhausted.
  Wheel and drag gestures may leave the logical range on fractional slots, so
  timeline tick generation converts slot positions into interpolated candle
  timestamps instead of indexing the candle array directly.
- TradingView-style mobile touch navigation: the chart canvas owns touch
  gestures with `touch-action: none`. One-finger touches on the plot or bottom
  time scale pan the existing logical `viewRange` horizontally, while
  two-finger pinches update a fractional `candlesPerView` around the moving
  pinch midpoint so candles scale continuously without handing the gesture to
  page scroll or browser zoom. The closest semantic view is 10 bars; nearly
  overlapping fingers must first reach 24 CSS px of separation so the initial
  scale is stable. Each direct-manipulation frame rebases the ref-backed camera
  snapshot to the current midpoint, distance, and committed logical range. This
  preserves the candle under the moving midpoint, makes the first reverse motion
  respond immediately after a min/max zoom overshoot, and gives a remaining
  finger the exact current range when a pinch becomes a pan. A stationary
  one-finger hold is arbitrated against pan
  in ref-backed gesture state: 333 ms activates crosshair/value tracking, while
  5 px of pre-activation Manhattan travel cancels the timer and stays on the pan
  path. Tracking uses relative finger deltas so the finger does not cover the
  inspected candle, remains pinned after release, resumes immediately on the
  next drag, and exits on a stationary tap. Two-finger input cancels any pending
  hold and retains the existing pinch path. Mouse movement emitted by the browser
  immediately after touchend is ignored for 750 ms so a compatibility hover
  cannot recreate a crosshair that the tap just dismissed. The persisted
  **Values tooltip on long press** preference gates this tracking mode and
  defaults on.
- Autoscale min/max never uses spread arguments: the arrays `drawChart` reduces
  for price, volume, and oscillator autoscale grow with the visible bar count
  (two entries per candle plus one per visible indicator line per candle), so
  `Math.min(...arr)` overflows the call stack on dense timeframes. The
  `minOf`/`maxOf` loop helpers in `features/chart/lib/math.ts` are mandatory for any min/max
  over a per-bar array; the remaining spread calls are all over bounded arrays
  (layout options, text lines, drawing anchors).
- Pane-aware crosshair geometry: `drawChart` records the main price pane,
  volume band, oscillator panes, and bottom time scale in each pane's
  interaction bounds. Pointer hit testing treats visible lower panes as chart
  plot areas, so the dotted vertical crosshair follows the cursor through every
  visible canvas pane while the horizontal price guide and price label remain
  scoped to the main price pane.
- TradingView-style magnet hover: raw pointer coordinates are kept in a
  ref-backed pane hover state, then re-snapped against the latest chart
  bounds/view range when the canvas or DOM legends read them. The canvas
  animation loop reads that ref directly for crosshair drawing, while React
  receives a coalesced legend refresh only when the snapped candle index
  changes. This keeps crosshair movement fast and lets the OHLC row, indicator
  legend, and volume-pane label use the same candle under the crosshair without
  mutating `chartPanes` on every pointer event. Pan, wheel zoom, and price-scale
  drag continue to use continuous pointer deltas because those gestures change
  chart view/range state. Cleanup of the coalesced legend animation frame must
  both cancel the frame and clear its ref; otherwise React development strict
  mode can leave a cancelled frame id blocking every later finger/mouse legend
  refresh.
- The canvas exposes non-visible `data-*` diagnostics for browser QA/devtools
  inspection of pointer area, drag/touch gesture mode, crosshair logical index,
  logical view range, and manual price bounds. These attributes are not part of
  the end-user visual surface, and logical range counters are not painted into
  the chart canvas.

As of June 4, 2026, the chart test app uses a TradingView-style single top
command bar rather than separate instrument and control blocks. That command
bar owns the symbol search trigger/dialog, live-feed dot, timeframe dropdown,
chart-style icon dropdown, Indicators menu, indicator-template button, Alert/Replay
buttons, functional undo/redo history controls, and a desktop right-side control
cluster for layout, save/menu, quick search, settings, fullscreen, snapshot,
Trade, and Publish. The header no longer duplicates latest price/change data;
market values live in the chart legend and current-price axis marker. There is
no separate market status strip below the command bar; chart diagnostics remain
in non-visible `data-*` attributes for QA/devtools inspection.

The command bar's desktop icon tools implement TradingView-like local behavior:
the symbol trigger opens a centered TradingView-style symbol search dialog with
focused query input, category pills, Binance-market rows, and click-to-select
updates against the active chart pane's `symbol` state; indicator templates first
open the compact TradingView-style Save/Open menu and
then route to persisted template save/apply surfaces, layout setup is a fixed
right-side panel with chart-count/sync options, the save caret opens a layout
management menu with local saved chart layouts, quick search opens a command
dialog that can route to toolbar menus and actions, chart settings expose local
status-line/grid/current-price/crosshair/theme/volume toggles, a working Timezone
picker, and static Symbol rows for candle body/borders/wick/data/precision/
template, fullscreen is a
direct document fullscreen toggle, and snapshot opens a menu for download,
clipboard, link, new-tab, and Tweet actions. Alert and Replay open
TradingView-like feature/sign-in dialogs, Save opens a persisted chart-layout
dialog, Trade opens a broker-selection dialog, and Publish opens the compact
idea/video/note menu. Undo and redo remain disabled only while their respective
history stacks are empty.

### Chart display time zone

Every stamp the app stores is a UTC epoch millisecond; a time zone only changes how one
is spelled on the axis, in a badge, or in the data window. `features/chart/lib/timezones.ts`
owns the catalogue (`UTC`, an `exchange` sentinel, and 97 IANA cities, matching the
reference terminal's picker) and one primitive, `getZonedParts`, that reads a stamp's
wall-clock fields in a given zone through a cached `Intl.DateTimeFormat`. The `(UTC+2)`
prefix on a row is computed when the picker opens, never stored, so a zone relabels itself
across a DST changeover. `exchange` is resolved per charted symbol through
`VENUE_TIME_ZONE` in `features/chart/lib/symbol-venue.ts` — crypto books keep UTC, the
Yahoo-fed equity/index/forex/commodity/bond venues keep New York.

Every label formatter lives in `features/chart/lib/time-format.ts` and takes the zone
explicitly, defaulting to UTC. This closed a latent bug: the axis used to decide a label's
*form* from UTC getters (`getUTCHours() === 0` ⇒ "show the date") while rendering its *text*
with the viewer's own clock, so for anyone outside UTC the date boundary fired on the wrong
bar and the month/year emphasis bolded the wrong tick. Branch and text now read the same
`getZonedParts`.

Persistence is two-tier, and the tiers have different jobs. The preference is written
straight to `procharting.chartTimezone:v1` on every change — the device copy, which is what
survives a reload for a signed-out visitor, whose layout autosave never runs. For a
signed-in reader it also rides in `SavedChartLayout.timezone` into `chart_layouts.snapshot`,
which is what carries it to another device. On restore a layout overrides the device copy
**only when it actually names a zone**: a snapshot written before the picker existed, and
the factory default layout, carry nothing, and must leave the reader's choice alone rather
than resetting it to UTC on every load.

One surface sets it: the Timezone row in Chart settings → Symbol, a native `<select>`
carrying all 99 options, styled with the approved `text-input` grammar (`.setting-select`).
An on-chart clock docked beside the price-scale gear was built and then deliberately
removed — the preference belongs in settings, and a second entry point for it was chrome
the time axis did not need.

### Chart edit history

Chart edit history is browser-session state owned by `ChartWorkspace`. The pure
`features/chart/state/chart-history.ts` engine keeps immutable, labeled undo and
redo stacks with a maximum depth of 100. Each entry stores the snapshot from
immediately before one committed user action. Undo moves the current snapshot to
redo and applies the stored predecessor; redo mirrors that transfer. Recording a
new edit after undo discards the redo branch. The current entry labels drive the
header's contextual accessible names and tooltips (`Undo create trendline`,
`Redo create trendline`) without subscribing React to the full stacks: history
objects stay in a ref and only the four availability/label fields enter state.

A history snapshot contains the complete browser-local drawing collection,
active indicators, chart style, theme, global chart settings, each pane's symbol,
and each pane's price-scale appearance flags/position. It deliberately excludes
candles and feed state, timeframe and time-range navigation, replay, chart pan/zoom,
pane sizes, selection, hover/crosshair, active tools, menus, dialogs, and in-progress
drawing state. A real symbol selection records one `change symbol` entry; a
same-symbol selection is a no-op, and symbol-synced layouts capture and restore the
affected panes together. Applying a symbol snapshot clears the departed symbol's candle
view plus stale hover, loading-error, selection, and manual-price-range state, then changes
the pane identity so the normal market-data effect fetches fresh candles instead of storing
candle payloads in history.
Other snapshot fields use the same drawing autosave and active-layout indicator
persistence seams as an ordinary edit, then clear transient drawing/indicator UI.
Hydration, legacy drawing migrations, live updates, history application itself, and
saved-layout restore never record entries; replacing a layout or changing authenticated
user identity clears both stacks and discards any open indicator-settings transaction so
account-only indicator state cannot cross sign-out/account boundaries.

Action boundaries follow user intent rather than React update frequency. Drawing
creation, deletion, duplication, order, lock/visibility, indicator actions, and
chart appearance changes each record once. Rapid changes to the same drawing
property are briefly coalesced; if a coalesced group returns to its starting
value, the pre-group history state (including its redo branch) is restored rather
than retaining a no-op action. Drawing-array commands also reject reference-equal
sequences, so sending an already-back drawing backward (or bringing an already-front
drawing forward) does not create an entry. A drawing move/resize records once when the
pointer gesture ends; inline text records once when editing commits (and an empty
discarded Text object records nothing). Invoking Undo or Redo first commits any
open inline-text, indicator-settings, or drawing-drag transaction, then traverses
history, so the visible in-progress edit is always the first state reversed.
`Ctrl/Cmd+Z` undoes, TradingView's `Ctrl/Cmd+Y` redoes, and
`Ctrl/Cmd+Shift+Z` is accepted as an additional redo convention. Editable
text controls retain the browser's native text history; focused checkboxes,
radios, ranges, buttons, and selects still route these shortcuts to chart history.
The one-time document listener reaches the current pane collection through
`livePaneStatesRef`, so keyboard traversal cannot retain a first-render symbol or
miss panes added by a later layout change.

Saved chart layouts in the standalone QA app persist to browser `localStorage`
under `procharting.chartLayouts`. Each saved layout stores the selected split
grid, active pane index, layout sync toggles, chart style, theme, chart settings,
active indicator instances, authenticated drawing objects, and per-pane symbol,
interval, price-scale mode, manual price range, optional locked price-to-bar ratio, and logical
view range. Authenticated drawing
snapshots include anchors, lock/visibility, line color/opacity/width/style,
arrow ends, text formatting, price-label and stats-label settings, alert
configuration, interval/per-timeframe visibility, and local sync flags. Candles,
live feed status, pointer/crosshair state, drawing rail/menu/cursor mode,
selected-toolbar popover state, drawing-toolbar position, pending drawing state,
and drag state are intentionally excluded so restoring a layout recreates fresh
pane sessions and reloads market data through the existing Binance REST and
websocket pipeline. This keeps the client-side store small.
When the saved-layout store is missing or corrupt, the app seeds a first-run
saved layout named `Default` and makes it active. That default snapshot uses the
single-chart grid, the light canvas theme, candlestick style, existing indicator
and chart-setting defaults, `BTCUSDT`, and the `1d` timeframe.

### Saved layout persistence and account sync

Each pane snapshot carries `paneStackPercents` — the pane-stack row heights as
`[pricePercent, oscillator0, …]` — plus `paneStackState`, which stores the price-row
insertion index, collapsed oscillator indexes, and the maximized price/oscillator row.
Both are stored **positionally**, not keyed by `ActiveIndicator.id`, because
`restoreSavedChartLayout` regenerates every indicator id on restore; an id-keyed map
would fall back to defaults on each reload. Indicator array order survives a save/restore
round trip, so position is the durable key. `paneStackSizesFromPercents` and
`restoreSavedPaneStackState` in `app/procharts/lib/paneStackSizes.ts` zip them back onto
the live row ids, and a pane whose indicator count changed keeps the state that still
lines up while invalid surplus indexes drop. Divider drags, collapse/maximize, and price
row moves save through a commit token plus effect rather than from inside their handlers,
whose closures still hold pre-update state. The local-storage layout marker is v2 and the
account-sync diagnostic schema marker is v3; older optional-field snapshots restore to
price-first, expanded, non-maximized defaults without a destructive rewrite.

Layouts sync to `public.chart_layouts` automatically whenever a Supabase session exists —
there is no toggle, and the pre-existing `Autosave` switch remains a separate,
localStorage-only concern. Migration `012_chart_layouts_client_sync.sql` adds `client_id`
(the browser's own `layout-…` id, since the table PK is a uuid and `DEFAULT_ACCOUNT_LAYOUT_ID`
is a load-time fallback constant that must not be rewritten) and `deleted_at`. The
`(user_id, client_id)` unique index is deliberately **not** partial: `ON CONFLICT` can only
infer a partial index when the statement carries a matching `WHERE`, which PostgREST does
not emit, so a partial index fails the upsert with `42P10`. Pure mapping and merge logic
lives in `app/procharts/lib/chartLayoutSync.ts`; the page owns only the effects. Access is
through the browser client under the existing owner-scoped RLS policies, mirroring the
scanner-preset sync — no API route.

Conflicts resolve last-write-wins on the layout's own `updatedAt`, never on the row's
`updated_at` column: the `set_chart_layouts_updated_at` trigger rewrites that column to
`now()` on every UPDATE, so it records server write time and would rank a mechanical
re-push above a genuinely newer edit made elsewhere. Deletes write a tombstone rather than
removing the row, because a hard delete is resurrected the next time another machine pushes
the copy it still holds; a tombstone loses only to a local copy edited after the delete
landed, which is what lets a machine that re-seeded the default layout keep it.
`is_autosave` marks the layout the account currently has open, so another machine opens the
same one; its partial unique index means the old marker is cleared in a separate statement
before the upsert.

Two rules keep the sync from surprising a working user. The account's active layout is
re-applied **only on the first sync of a page session**, and only when the remote copy is
strictly newer — self-disarming, since any local edit has already bumped `updatedAt` to
now. And a first-run **seeded** default is excluded from the merge entirely: it carries
`updatedAt = now`, so without that guard a signed-in browser with empty storage would rank
a placeholder above every real layout on the account and overwrite them. Any sync failure
degrades silently to the previous localStorage-only behavior.

### The `?symbol=` deep link and the address bar

`?symbol=` outranks every layout that restores itself. It is read **once** per page session
(`requestedChartSymbol`, a lazy `useState` initializer) and re-applied to pane 0 after both
automatic restores: the localStorage hydrate — from a `finally`, so the four seed-and-return
paths honour it too — and the account sync, which lands seconds later and used to overwrite
the deep-linked symbol with the layout's own. The account site re-applies it only while
pane 0 is still showing it, so a symbol the user picked in the meantime is kept. Applying a
layout **by hand** from the layouts menu is a fresh decision and its symbol wins, which is
why this is not folded into `restoreSavedChartLayout` itself.

The param is validated against `VENUE_PREFIXES`, not just shape: `getSymbolVenue` falls back
to `binance-spot` for an unknown prefix, so `FOO:AAPL` would otherwise be charted as a
Binance pair named `FOO:AAPL`.

One effect mirrors the charted symbol back with `history.replaceState`, which covers every
symbol change (search, watchlist, layout restore, undo) without touching each call site and
keeps the chart out of the back stack. It holds its first write until the deep link is
actually charted — until then the URL is ahead of the app, not behind it — and a symbol that
cannot round trip (a ratio expression) removes the param instead of leaving a stale one.
Because the URL therefore almost always carries a symbol, a **reload** is a deep link: it
outranks the saved layout. Tests that rewrite the stored layout and reload must clear the
param (see `restoreStockSymbol` in `tests/e2e/stock-symbols.spec.ts`).

Historical candles are loaded through the local API route, which validates symbol
and interval inputs before proxying Binance klines. Live updates use a persistent
Binance websocket with `SUBSCRIBE` and `UNSUBSCRIBE` messages so changing symbols
or timeframes does not churn browser websocket connections.

#### Binance's CJK listings on the crypto routes

Binance lists 11 instruments with CJK names: spot `币安人生U`, `币安人生USD1`, `币安人生USDC`,
`币安人生USDT`, `牛来USDC`, `牛来USDT`, and USD-M `哈基米USDT`, `币安人生USDT`, `我踏马来了USDT`,
`牛来USDT`, `龙虾USDT`. Bybit and COIN-M list none. Every symbol check on the crypto chart path, and
the MCP candle tool, adds `\p{Lo}` under the `u` flag and keeps its own length bounds:

| Check | Pattern |
|---|---|
| `/api/binance` (spot klines) | `^[A-Z0-9\p{Lo}]{3,16}$` |
| `/api/binance/futures` (USD-M klines) | `^[A-Z0-9\p{Lo}]{3,24}$` |
| `/api/crypto/quotes` (every crypto venue) | `^[A-Z0-9_\p{Lo}]{3,30}$` |
| `/api/binance/ticker24` (the mobile watchlist) | `^[A-Z0-9\p{Lo}]{3,20}$` |
| `DEEP_LINKABLE_SYMBOL_PATTERN` (`?symbol=`) | `^(?:([A-Z_]+):)?[\^A-Z0-9\p{Lo}._=-]{1,40}$` |
| `lib/mcp/candles.ts` (`backtest_proscript`) | spot as `/api/binance`, futures as `/api/binance/futures` |

`Lo` letters are caseless, so each route's `.toUpperCase()` still folds every accepted string
(`牛来usdt` -> `牛来USDT`). Without `u`, `\p{Lo}` matches the literal text `p{Lo}`. All CJK letters
here are in the BMP, so the bounds count the same with or without `u`.

The upstreams take the symbols percent-encoded (measured 2026-09-27): api.binance.com and fapi
`klines`, spot `ticker/24hr?symbols=["牛来USDT",...]`, and fapi's full `ticker/24hr` book all
return the CJK string unchanged. The spot socket streams `牛来usdt@kline_1m`, and the coordinator
matches its `s` field lower-cased. fapi's socket delivered nothing from the test network, BTCUSDT
included, so a futures pane's live bar comes from the quote-poll fallback
(`reviseFormingCandleFromQuote`). That makes `/api/crypto/quotes` the only live source for
`BINANCE_FUTURES:牛来USDT` there.

These routes call Binance directly. `services/market-data` has no Binance code, so the symbol is
never persisted. It appears only in route-local `Map` keys and in the Redis keys
`crypto:quotes:<venue>:<list>` and `binance:ticker24:<list>`, which node-redis stores as UTF-8.

**Length bounds.** The spot bounds come from exchangeInfo, not from the usual `BASEQUOTE` shape.
Counted with `[...s].length` over TRADING symbols (2026-09-27), spot runs from 3 to 15 code points
and USD-M from 4 to 17. 81 of the 1,368 spot pairs are shorter than 6: `REU` (3), 34 of 4
(`BTCU`, `ETHU` and `SOLU` on Binance's `U` quote asset, `WTRY`, `SEUR`, `UIDR`), and 46 of 5
(`TUSDT`, `GUSDT`, `币安人生U`). Until 2026-09-27 the spot klines floor was 6 and ticker24's was 5.
The catalog (`/api/binance/tickers`) lists all 81, so picking one opened a chart with "No candles
returned" and "Feed degraded", while `/api/crypto/quotes` answered `200` for the same symbol. Both
spot floors are now 3. The caps (16, 20) stay above the longest spot pair (`BROCCOLI714USDT`, 15).
The futures route's 3-24 already covered USD-M, including the 17-character `LGELECTRONICSUSDT`.
`lib/mcp/candles.ts` checked both markets against the ASCII `^[A-Z0-9]{6,16}$`, which refused CJK
symbols, the short spot pairs, the 16 USD-M perpetuals under 6 and the three of 17. It now applies
each route's pattern. Remeasure against exchangeInfo before tightening any of these bounds.

The reusable browser QA flow for this app is the verify-procharting skill,
`.agents/skills/verify-procharting/SKILL.md`, and its `features/` maps.

The test app owns a local ESLint config so `next build` resolves its TypeScript
project from `app/procharts` instead of inheriting root workspace
parser paths relative to the wrong working directory.

`app/procharts` does not list ESLint among its own dependencies, so `next build` lints only where
it can resolve ESLint from a parent folder. In a local checkout it finds the root pnpm install
and lints Next's default folders (`app`, `lib`, `components`, `pages`, `src`, not `features`), and
an ESLint error there fails the build. The root `Dockerfile` installs only the app's own
dependencies, and the e2e production server builds with `--no-lint`, so neither CI nor the image
runs that step. An unused import that #450 left in `lib/indicators.ts` therefore failed only local
builds until it was removed on 2026-10-01.

### 7. Multi-Threading Strategy

```
Main Thread          Render Thread         Data Thread         Network Thread
    │                     │                     │                    │
    ├─ UI Events          ├─ GPU Commands       ├─ Processing       ├─ WebSocket
    ├─ API Calls          ├─ Draw Calls         ├─ Aggregation      ├─ Streaming
    └─ Coordination       └─ OffscreenCanvas   └─ Decimation       └─ Compression
```

### 8. Memory Management

- **SharedArrayBuffer**: Zero-copy data sharing between threads
- **Memory Pools**: Object recycling to minimize GC pressure
- **Ring Buffers**: Efficient streaming data management
- **GPU Memory**: Direct buffer management with resource pooling

## Performance Optimizations

### 1. GPU Compute Shaders

```wgsl
// Example: Parallel data decimation
@compute @workgroup_size(64)
fn decimate(@builtin(global_invocation_id) id: vec3<u32>) {
  // Process data points in parallel
  let index = id.x;
  if (index >= params.inputSize) { return; }

  // Apply decimation algorithm
  // ...
}
```

### 2. Data Structures

- **Columnar Storage**: Cache-friendly memory layout
- **Binary Format**: Compact representation
- **Typed Arrays**: Direct memory access
- **Bit Packing**: Maximize data density

### 3. Rendering Pipeline

1. **Frustum Culling**: Skip off-screen data
2. **Occlusion Culling**: Skip hidden elements
3. **Batch Rendering**: Minimize draw calls
4. **Instancing**: Render repeated elements efficiently

## API Design

### TypeScript-First

```typescript
// Perfect type inference
const chart = createChart<MyDataType>(container, {
  series: [
    {
      type: 'candlestick',
      data: [] as CandlestickData[], // Full type safety
    },
  ],
});

// Event handling with discriminated unions
chart.on('click', (event) => {
  event.series; // Fully typed based on series type
});
```

### Developer Experience

- Zero configuration required
- Automatic renderer selection
- Progressive enhancement
- Tree-shakeable architecture

## Future Enhancements

### Phase 1: Core Features (Current)

- ✅ Functional Canvas2D renderer for the chart app
- [ ] Complete WebGPU/WebGL2 data upload and draw paths
- ✅ Basic chart types
- ✅ Type-safe API
- ✅ Performance benchmarks

### Phase 2: Advanced Features

- [ ] Real-time WebSocket integration
- [ ] AI pattern recognition
- [ ] Advanced gesture support
- [ ] Custom series API

### Phase 3: Optimization

- [ ] WebAssembly modules
- [ ] SIMD optimizations
- [ ] Advanced caching
- [ ] Predictive rendering

### Phase 4: Ecosystem

- [ ] Plugin system
- [ ] Theme marketplace
- [ ] Cloud integration
- [ ] Mobile SDKs

## Technical Decisions

### Why WebGPU?

- Compute shaders enable GPU-based data processing
- Direct memory access reduces overhead
- Parallel processing for millions of points
- Future-proof technology

### Why TypeScript?

- Type safety prevents runtime errors
- Better developer experience
- Self-documenting code
- Tree-shaking optimization

### Why Monorepo?

- Shared dependencies
- Atomic commits
- Easier refactoring
- Consistent tooling

### Why Zero Dependencies?

- Smaller bundle size
- No version conflicts
- Better performance
- Full control

## Benchmarking

Current performance vs TradingView lightweight-charts:

| Operation      | ProCharting | lightweight-charts | Improvement |
| -------------- | ----------- | ------------------ | ----------- |
| Initial Render | < 16ms      | ~80ms              | 5x          |
| Pan/Zoom       | < 0.5ms     | ~5ms               | 10x         |
| Updates/sec    | 10,000      | 1,000              | 10x         |
| Memory/point   | < 100B      | ~200B              | 50%         |

## Security Considerations

- No eval() or Function() usage
- Content Security Policy compatible
- CORS-aware networking
- Sandboxed worker execution

## Canvas Rasterization Note

`app/procharts/features/chart/components/chart-workspace.tsx` sizes chart canvas backing stores with ceiling device-pixel dimensions and derives draw-space dimensions from that backing store. Plot clips are aligned to device pixels, vertical time-grid/crosshair strokes are filtered away from plot edges, and the crosshair is suppressed while chart-pan dragging is active so fractional horizontal panning cannot expose a one-pixel boundary flash.

## Recent Time Price Opportunity Note

standalone chart app now includes `time-price-opportunity` chart style in `app/procharts/features/chart/components/chart-workspace.tsx`. Rendering remains app-local on main price canvas: `app/procharts/lib/timePriceOpportunity.ts` groups visible OHLCV candles into automatic TPO profile periods, marks time-at-price rows with TradingView-style A-Z/a-z block letters, and calculates POC, 70% value area, midpoint, initial balance, single prints, and poor high/low flags. This is a candle-based approximation of Market Profile because current app data is OHLCV klines rather than paid/native tick-level TPO feed data; no server route, `.env`, saved-layout schema, auth, or lower-level renderer package changed.

## Design System Layer (design/)

UI work is **design-first**: every visual element is drawn and approved in the repo-root
`design/` layer before it is implemented in the app. The layer has four parts:

- `design/DESIGN.md` — source of truth. YAML frontmatter holds machine-readable tokens
  (colors dark+light, typography roles, radius, spacing, component specs with `-hover`/
  `-active`/`-focused` state entries); the body documents color roles, type hierarchy,
  elevation levels (flat docked chrome; `--shadow-menu`/`--shadow-modal` only on floating
  layers), the universal state grammar, do's/don'ts, and responsive rules.
- `design/tokens.css` — canonical CSS custom properties, **same variable names the app
  defines on `.chart-terminal` in `app/procharts/app/globals.css`**
  (`--surface-0…3`, `--text-strong/-muted`, `--accent`, `--accent-soft`, `--positive`,
  `--negative`, `--warn`, `--focus-ring`, …) plus scale tokens (`--radius-*`, `--space-*`,
  `--shadow-*`). Dark is default, `[data-theme="light"]` overrides. The two files must
  hold identical values; changes land in design/ first, then the app.
- `design/gallery/` — the drawing board. `index.html` (open directly in a browser, no
  build step) embeds one spec page per foundation/component from
  `gallery/components/*.html`. Pages are token-pure (`var(--token)` only), render every
  state statically via `.is-hover`/`.is-active`/`.is-focus`/`.is-disabled` forced classes,
  and share `.pc-*` recipes in `gallery/preview.css` — those recipes are the acceptance
  reference the app CSS must match. `preview.js` handles the dark/light toggle
  (postMessage into iframes because `file://` frames are opaque origins).
- `design/proposals/` — in-flight specs copied from `_TEMPLATE.md`; deleted once promoted
  into DESIGN.md.

The process (Propose → Draw → Review → Promote → Implement → Verify → Sync) with the
per-stage rules, the AI-session rules, and the definition of done lives in
`design/WORKFLOW.md`. Verification is Playwright screenshot parity (app ↔ gallery ↔
reference, both themes) plus a no-hardcoded-colors grep gate on changed CSS.

### Loading subsystem (`skeleton`)

`DESIGN.md § States` specifies four members, not three: `skeleton` sits beside
`empty-state`, `error-banner` and `notice-warn`, drawn in
`gallery/components/loading-states.html`. Two colour tokens carry it —
`--skeleton-base` and `--skeleton-sheen` — and both are **aliases** of the
surface ladder (the hover fill, and the rung above it) rather than new values.
They exist as named roles so a surface with its own palette can re-point them
locally instead of forking the recipe. Because a custom property substitutes in
the scope where it is *declared*, both must be declared in every block that declares the
ladder — `:root`/`[data-theme="light"]` in `tokens.css`, and `.chart-terminal`
plus `.chart-terminal[data-theme="light"]` in `globals.css`.

Two motion tokens complete it: `--motion-skeleton` (1400ms linear sweep, the
system's slowest motion — a flash is an event, a skeleton is a condition) and
`--motion-skeleton-in` (160ms ease after a 140ms delay). The delay with
`animation-fill-mode: both` is the anti-strobe rule: a fetch that resolves
faster than 140ms never paints a placeholder. Colour never animates — the sheen
is a fixed gradient on a pseudo-element that *translates*, because `color-mix()`
inside `@keyframes` does not survive the CSS build (the same constraint that
shapes `.price-flash`). `prefers-reduced-motion: reduce` hides the sheen and
drops the fade-in, leaving a static block that appears immediately.

`tests/e2e/loading-states.spec.ts` is the regression gate. Loading states are
invisible at full speed, so it holds `/auth/v1/*` or `/api/*` open with route
interception — an expired session token is what forces `getSession()` through a
network refresh and holds the auth gates open from outside the app.

### Typography subsystem (Sentry scale)

Type is a **token system**, not literals. 24 roles × 4 properties are declared as
`--type-<role>-{size,weight,leading,tracking}` in `design/tokens.css` and mirrored in
`app/procharts/app/globals.css`. The scale is the Sentry design analysis
(`getdesign.md/sentry`); `design/DESIGN.md § Typography` holds the hierarchy tables and
the three documented deviations (an added 11/12/13px dense tier, `body-lg` leading 1.6
instead of 2.0, a clamped `display-hero`).

Two invariants the whole app depends on:

- **Weights are only 400/500/600/700**; **sizes are only whole px**. The pre-Sentry code
  had 17 weights and fractional sizes (10.4/11.5/12.2/12.5px) that rasterised soft.
- **Type tokens live on `:root`, not `.chart-terminal`** — unlike the color tokens.
  Typography does not change with theme, and portaled menus/modals render outside the
  terminal subtree, so `:root` is the only scope that reaches them.

Font loading has a scoping constraint worth knowing: `next/font/google` exposes each
family as a CSS variable on whichever element carries its generated class. Because
`globals.css` composes `--font-ui`/`--font-mono` at `:root`, those classes are applied to
`<html>` in `app/layout.tsx` — on `<body>` they would be out of scope and every
`var(--font-ui)` would resolve to nothing. Canvas-painted text (price/time axis labels,
text drawings) cannot read CSS variables, so `getUiFontStack()` in `page.tsx` reads the
resolved `--font-ui` string off `:root` once and memoises it, keeping canvas and DOM on
the same face.

Grep gate for this subsystem, alongside the color one:
`grep -nE "font-(size|weight): [0-9]" <changed css>` must return nothing.

### Mobile chart shell (≤ 767px)

The chart page has one alternate frame, and viewport selection still lives entirely in
`app/procharts/app/globals.css` — no component calls `matchMedia` or branches its tree on
width. The transient mobile-drawer flag records an explicit menu or command-palette
action, not the viewport; CSS decides whether that page is a desktop panel or drawer. Two frame tokens on `.chart-terminal`
carry it: `--chart-topbar-height` (38px at every width — the *whole* bar,
hairline included) and `--chart-rail-width` (52px, redeclared 44px in the mobile
block). Everything that has to line up with the frame reads those tokens rather
than repeating the number: the drawing rail and its flyout's `left`, the
viewport-clamped `position: fixed` menus' `top`, and the legend `max-width`
clamps.

The mobile frame and account-navigation `@media (max-width: 767px)` blocks follow
their base rules to override equal specificity. Source order makes the mobile display rules
win; the only `!important` declarations override the widget widths that are necessarily
inline because desktop users can resize the panel.

What the block changes:

- `.chart-terminal` becomes `height: 100dvh` + `overflow: hidden` — an app shell
  that never scrolls. `dvh`, because mobile Safari resolves `vh` against the
  URL-bar-expanded viewport and `100vh` buries the last ~60px of chart. The base
  rule keeps a `100vh` line first as the fallback, and adds
  `overscroll-behavior: none` so a drag on the canvas cannot become a
  pull-to-refresh.
- `.chart-stage` drops to a **single** grid track and `.wb-container` is hidden by
  default. The drawing rail leaves the grid: it is absolutely positioned, translated
  fully off the left edge, and slides back over the canvas when
  `data-mobile-rail="open"` — so the plot has the whole width in both states and never
  reflows when the tools appear. `mobileRailOpen` in `chart-workspace.tsx` is the only
  state behind it, deliberately not persisted: every load starts with the full canvas.
  A 14 × 48 `.mobile-rail-tab` inside the stage is what the rail leaves on screen, riding
  the rail's right edge when open.
  A widget destination chosen from the menu sets `data-mobile-drawer-open="true"`; the
  same page tree then spans the stage, hides its desktop resizer/rail, and gains a labeled
  42px drawer header with a 44px Close control. Focus moves to Close when the drawer opens;
  Escape or Close returns focus to the menu button. A persisted desktop selection alone
  never opens the drawer.
- The command bar is one nowrap 37px row inside the 38px frame, and **the row itself is
  the scroller** (`overflow-x: auto`, children `flex: 0 0 auto` — a shrinking child would
  squeeze itself to fit and the row would never overflow). Labels still drop to glyphs;
  what still does not fit is swiped to. The `≤1200px` compact block that hides secondary
  commands behind **More chart actions** is scoped `(min-width: 768px)`, so at phone width
  nothing is hidden and `.mobile-more-command` is `display: none`. Because
  `overflow-x: auto` makes the other axis a scrollport too, every panel anchored in the row
  (`.header-panel`, `.toolbar-menu`) is lifted to `position: fixed` with 10px insets — the
  same treatment the rail's flyouts already had.
- Two things do not scroll with the row: `.mobile-menu-command`, pinned
  `sticky; left: 0`, and — for guests only — `.signed-out-auth-cluster`, pinned
  `sticky; right: 0` so Log in / Sign up never needs a swipe. The signed-in
  `.header-right-cluster` is some 700px wide; pinning it blanketed the row, so it scrolls
  and its account actions live in the menu as well. A scroll listener on the row writes
  `data-scroll-start` / `data-scroll-end` onto `.chart-topbar` (not the row — a fade
  anchored inside the scroller would scroll away from the edge it marks), and those drive
  12px gradient pseudo-elements on the pinned menu, the bar's right edge, and the guest
  cluster.
- **There is no bottom navigation.** `MobileNavigation` is gone; Watchlist, Chart, Explore
  and Community are rows in `AccountMenu` under a **Go to** group, above the account rows,
  with the current destination marked `aria-current="page"`. That menu is now the single
  phone navigation surface for guests and signed-in users alike — a guest sees Log in and
  Sign up rows where a signed-in user sees identity and Log out — and the chart keeps the
  56px plus safe area the bar used to hold.
- The rail scrolls vertically and pads its bottom with
  `env(safe-area-inset-bottom)`, which resolves only because `app/layout.tsx`
  exports `viewport.viewportFit: "cover"`. That same export sets
  `userScalable: false`: the canvas implements its own pan/pinch over
  `touch-action: none`, so browser zoom would fight it rather than add to it.
- Drawing menus use `position: fixed` below 768px, beside the rail and 8px below
  the command bar. An absolutely positioned menu inside the scrolling rail is
  clipped: `overflow-y: auto` also computes horizontal overflow to `auto`.
  Fixed positioning escapes that clip while retaining the menu DOM inside
  `drawingToolsRef` for outside-click handling. Menu height clears the safe area and 8px
  gaps — nothing sits below the chart any more; widths fit beside the rail, including
  tool families with larger desktop minimum widths.
  `tests/e2e/mobile-chart-shell.spec.ts` covers all nine menus at six mouse/touch
  viewports, including rail/menu scrolling, hit testing, and drawing creation.
- `.chart-layout-cell` owns the finger-only browser boundary for the chart:
  selection, tap highlight, and the iOS touch callout are disabled across the
  pane while inputs, textareas, and editable drawing content explicitly restore
  text selection and the normal callout. Touch-active/recent canvas metadata
  suppresses the desktop chart context menu and compatibility hover tail during
  a phone gesture without changing normal desktop mouse or finger drawing taps.

#### Finger drawing (the rail's modes on touch)

Every left-rail mode — an armed drawing tool, a drawing already in progress, the eraser,
the marquee zoom, the replay bar picker — is implemented once, in `handleMouseDown` /
`handleMouseMove` / `handleMouseUp`. The touch handlers used to know nothing about any of
them, so a one-finger gesture on the plot always became a pan. Tapping still half-worked
by accident: a tap emits compatibility mouse events, so tap-then-tap reached
`handleMouseDown` and placed anchors. A *drag* does not — `touchmove` suppresses the
compatibility tail — so the gesture a finger actually makes panned the chart and drew
nothing.

`handleTouchStart` now routes a one-finger touch on the plot into the mouse pipeline
whenever `isTouchDrawingMode()` holds, and the gesture stays there (`data-touch-gesture="drawing"`)
until it lifts. It is a replay, not a second implementation: `replayTouchAsMouse` builds a
`ChartPointerMouseEvent` — the named subset of `React.MouseEvent` those handlers actually
read — from the `Touch`, so all 80 tools, the magnet, and the history entries behave
identically to the desktop.

Three details make the replay faithful:

- **The compatibility tail is now suppressed on the way down as well as the way across.**
  `touchDrawingReplayRef` is set only while a replay runs; `isTouchDrawingReplayTail()`
  closes `handleMouseDown` to the mouse events the same tap emits afterwards, which would
  otherwise place a second anchor on top of the one the touch just placed. A tap that did
  *not* draw never sets the ref, so tap-to-select is unchanged.
- **A drag commits its anchor on release.** With a mouse the model is click, click; a
  finger that travelled past `CHART_TOUCH_MOVE_TOLERANCE_PX` gets `handleMouseDown` replayed
  at the release point, so drag-to-draw and tap-tap both work. Tools that own the whole
  drag — measure, freehand, marquee zoom — already hold their own state and are skipped.
- **Two fingers still pinch.** The pinch branches run first and call
  `endTouchDrawingGesture()`, which releases the stroke through `handleMouseUp` rather than
  leaving a freehand path pending while the camera moves. Zoom stays reachable mid-drawing.

Only `area === 'plot'` is intercepted; the scales and the time axis keep the touch pan/pinch
model untouched. `tests/e2e/mobile-chart-shell.spec.ts` pins both directions: a trusted
finger drag draws without panning, and a trusted two-finger spread zooms without leaving an
anchor behind.

#### Mobile navigation and account access

There is no bottom navigation bar. The phone's single navigation surface is the lazily
loaded `features/chart/components/account-menu.tsx`, opened by `.mobile-menu-command` —
the ☰ pinned to the left end of the command row, rendered at every width but shown only
at ≤767px. `MOBILE_DESTINATIONS` in that module (Watchlist, Chart, Explore, Community) is
what the bottom bar used to hold; the menu renders it as `.account-row`s under a **Go to**
group with `aria-current="page"` on the destination already showing. Watchlist and
Community reuse the existing widget destinations, including their current availability;
Explore uses `/scanner`. `ChartWorkspace` records the menu button in
`mobileWidgetReturnFocusRef` so closing a drawer returns focus to it.

The Menu flag is transient state in `ChartWorkspace`, and the same dialog serves both
audiences: a native modal with the destinations, Chart settings and Help center, then
account identity and Log out for a signed-in user, or Log in and Sign up rows for a guest.
Native modality makes the chart inert; explicit Tab wrapping and unmount cleanup keep
keyboard focus in the menu and restore the initiating control. The guest rows open the
existing `features/auth/components/AuthDialog.tsx` with `presentation="menu"`; its welcome
chooser offers the supported Google and GitHub providers, then Email and Sign up.
Email, registration, and recovery use the same form logic as the website dialog,
including its existing focus isolation and restoration.

Both presentations reuse the Supabase browser singleton, the same-origin auth
gateway, callbacks, and account database. This interface adds no database or
configuration changes. A successful sign-in closes Menu on an identity transition;
repeated `SIGNED_IN` events on window focus keep an already-open account menu open.
Successful logout with Menu open swaps the account rows for the guest's Log in / Sign up. Logout failures follow
the shared client's actual session state: a retained session keeps the account
menu and error visible. Supabase SDK 2.114 can remove the persisted local session
even when server logout returns 503; that state shows the guest rows with
"You are logged out on this device. Other sessions could not be signed out."
The interface never restores removed tokens or maintains parallel authentication.
An in-flight guard prevents duplicate logout requests.

`app/procharts/tests/e2e/mobile-chart-shell.spec.ts` pins the default frame at 393×852 —
no document scroll, a ≤40px bar whose row scrolls sideways with the menu staying pinned,
a rail that is off-screen until its tab is tapped and then 44px over an unchanged canvas,
no bottom navigation and a menu that carries its destinations, a hidden widget bar, a
canvas equal to the whole remainder, both auth
buttons on screen, a viewport-contained menu, a working touch pan, trusted
off-center multi-step pinch input with midpoint anchoring and a 10-bar close-up,
immediate reversal after zoom-limit overshoot, continuous pinch-to-pan handoff,
persistent long-press crosshair scrubbing, the preference-off pan path, and
native selection/context-menu suppression. The spec is the regression net for the
things that are otherwise invisible: chrome that grows a row or a column
silently steals the phone's only screen, and gesture arbitration can hide the
finger cursor while coordinates continue changing underneath it.
`app/procharts/tests/e2e/production-main-page-repairs.spec.ts` separately opens the
responsive command palette and asserts that an explicitly selected widget drawer remains
inside the phone viewport.

## Access Tiers (free tier vs account)

The app is publicly browsable. A visitor who has never signed in lands on `/` and gets a
**free tier**: the **1D chart of any symbol** (all venues — crypto, stocks, indices — via
the normal symbol search), any chart type, and the **full drawing toolset**, persisted to
`localStorage` exactly like a signed-in user's. Everything else needs an account.

**Accounts use Supabase email/password or social OAuth** — the public dialog
supports email signup/login plus Google and GitHub, with a dedicated
forgot-password and recovery flow.

| Surface                                                                                       | Signed out                                        |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `/`, symbol search, chart type, drawing tools + their persistence                             | free                                              |
| Timeframe                                                                                     | `1d` only; every other interval is a _locked_ row |
| Indicators dropdown                                                                           | locked trigger                                    |
| Right widget bar (watchlist / alerts / object tree) and every rail extra                      | prompts                                           |
| Toolbar: templates, layouts, alerts, replay, settings, snapshot, trade, publish, quick search | prompts (pre-existing gate)                       |
| `/scanner`, `/backtester`                                                                     | blurred page behind an account wall               |

### How a gate is expressed

Three mechanisms, all funnelling into one dialog:

- `openAuthPanel(mode, actionLabel)` in `features/chart/components/chart-workspace.tsx` sets `authMode` and renders
  `features/auth/components/AuthDialog.tsx`, whose copy reads _"Sign up to use {actionLabel}."_
  `requireAuthenticatedAction` (toolbar panels/quick actions, keyed by
  `ACCOUNT_ONLY_HEADER_PANELS` / `AUTH_ACTION_LABELS`) and `requireWatchlistAuth`
  (watchlist mutations) are the two named wrappers; everything else calls `openAuthPanel`
  inline with a literal label.
- **Locked, not disabled.** `MenuOption.locked` on `ToolbarDropdown` (and the `locked` prop
  on `IndicatorsDropdown`) dims the copy to 45%, appends a lock glyph, and keeps the row
  clickable — the click is what opens the dialog. `pointer-events: none` would swallow the
  prompt. Spec: `design/DESIGN.md § Menus → menu-item -locked`.
- **`AuthGate`** (`features/auth/components/AuthGate.tsx`) wraps a whole route. It renders the real
  page behind `filter: blur(6px)` + `inert` + `aria-hidden` and floats a card over it. Its `theme`
  prop (default light) sets the wall's and the loading frame's polarity; `/scanner` passes the chart's.
  Route-level middleware is not an option: the Supabase session lives in `localStorage`
  (plain `createClient`, no `@supabase/ssr` cookies), so the server cannot see it —
  `middleware.ts` stays scoped to `/admin`.

### Shared auth modules

Extracted so the three pages agree:

- `lib/auth/supabaseBrowserClient.ts` — `getSupabaseBrowserClient()`, a **module singleton**.
  Two GoTrue clients on one page make Supabase warn about duplicate storage listeners.
- `lib/auth/authProviders.ts` — `AuthMode`, `AuthOAuthProvider`, `AUTH_OAUTH_PROVIDERS`.
- `lib/auth/useSupabaseAuthUser.ts` — `{ user, resolved, supabase }` for pages outside the
  chart terminal. `features/chart/components/chart-workspace.tsx` keeps its own richer session effect because it also emits
  analytics events.
- `features/auth/lib/pendingEmailConfirmation.ts` — the versioned browser marker,
  email-provider confirmation predicates, and canonical confirmation route.
- `features/auth/components/EmailConfirmationGuard.tsx` — app-route reconciliation and
  redirect state machine; admin, docs, and isolated recovery remain exempt.
- `features/auth/components/EmailConfirmationPage.tsx` — resend, post-confirmation login,
  and sign-out controls for `/auth/confirm-email`.
- `features/auth/components/AuthDialog.tsx` / `features/auth/components/AuthGate.tsx`.

### The `authResolved` rule

`getSession()` is async, so for the first tick after mount every page looks signed out.
Two different behaviours hang off that:

- **Presentation** (locks, the Log in / Sign up buttons) keys off `isAuthenticated`
  directly — a brief locked flash on a signed-in reload is harmless.
- **State normalization** — forcing panes back to `1d`, resetting `activeIndicators` to the
  defaults, closing the widget bar — keys off `authResolved && !isAuthenticated`. Running
  it before the session resolves would clobber a signed-in user's restored layout.
  `AuthGate` applies the same rule by rendering `null` until `resolved`.

That normalization is **view-only**: it never calls the persisting setters
(`setAndPersistActiveIndicators`, layout autosave is `isAuthenticated`-gated), so
`procharting.chartLayouts` survives a sign-out intact and signing back in restores it.
Drawings likewise survive sign-out — `handleSignOut` no longer tears down drawing state,
because drawing is free.

## Chart Alerts

Chart alerts are a client-resident, versioned subsystem mounted inside
`features/chart/components/chart-workspace.tsx`. The header command, watchlist menu, and
Alerts widget all open the same lazily loaded `ChartAlertDialog`; the dialog owns draft
typing and sub-screen navigation so editing a condition or message does not repaint the
chart workspace on every keystroke. `WidgetbarAlertsPage` renders the persisted Alerts
and Log collections and delegates create, edit, pause/resume, delete, and clear actions
back to the mounted runtime.

`features/chart/lib/chart-alerts.ts` is the pure domain boundary. It defines the v1 alert,
condition, comparator, notification, schedule, and log schemas; strictly parses bounded
storage; formats human-readable conditions and message placeholders; and evaluates
comparison, crossing, channel, and absolute/percentage movement operators. Multiple
conditions are ANDed. Once-only alerts stop after their first trigger; repeating alerts
are throttled to at most once per minute while their condition remains true. Expiration
and weekly schedule checks use the browser's local calendar/time.

`features/chart/lib/use-chart-alerts.ts` owns lifecycle and delivery. It hydrates and
persists `procharting.chart-alerts:v1:user:<encoded-user-id>`, retaining at most 100 alerts
and 500 log entries. An account transition clears the in-memory runtime before hydrating
the next account, so alert messages, webhook URLs, logs, and pending deliveries never cross
the account boundary. The complete serialized payload is capped at one million characters:
alert definitions are preserved, oldest logs are trimmed to fit, and a create/update that
would make the definitions alone exceed the limit is rejected instead of writing a payload
the next load cannot parse. Mutations serialize and write synchronously before React reports
success; quota/privacy failures leave the prior state intact and surface a durable-storage
error in the editor or Alerts widget instead of creating a session-only alert.

Open tabs synchronize the account-scoped payload through the browser `storage` event. A receiving
tab re-reads the current localStorage value instead of applying the event's possibly stale
`newValue`. Every tab may evaluate alerts for the symbol/timeframe/source snapshots it has locally,
so a BTC tab cannot strand an ETH alert that only another tab can observe. The complete
read/evaluate-or-mutate/write operation is serialized by a short account-scoped Web Lock when
available, with a confirmed, expiring localStorage lease as the fallback. Trigger count/checkpoint
and log entries persist before delivery while that transaction is held; the next evaluator reads
the checkpoint and therefore cannot emit a duplicate toast, browser notification, sound, log, or
webhook. User mutations use the same transaction boundary, preventing concurrent tabs from
overwriting one another's changes. The fallback rechecks lease owner and expiry immediately before
every write. Rapid market renders coalesce behind at most one evaluation transaction, which reads
the newest committed snapshot when it acquires coordination instead of accumulating stale lease
waiters.

`ChartWorkspace` supplies memoized snapshots from the candles and indicator series it
already computes for every loaded pane. Duplicate panes for the same symbol/timeframe are
merged rather than last-pane-wins. Price, volume, visible indicator lines, and plotted
histograms receive stable source IDs; indicator IDs derive from definition + value-bearing
label + line index, so a layout restore can recover the source while an input change makes
the alert explicitly unmonitored instead of silently switching calculations. The runtime
uses the last observed live source values as the prior evaluation frame, which preserves
intrabar crossing direction; a newly observed source seeds prior=current so it never emits
a retrospective crossing. No alert code opens another socket, polls a second feed, or
recomputes indicators.

Alerts evaluate only while this browser chart is open and their symbol/timeframe/source is
present in a loaded pane. The widget labels missing sources `Not monitored` and tells the
trader what to open. Bar Replay deliberately supplies no runtime snapshots, preventing
historical replay steps from emitting wall-clock alerts or webhooks; monitoring resumes
from a fresh live baseline after replay closes. Ordinary truth flips stay in refs and do
not rewrite React state or localStorage; only actual triggers and user mutations persist.

Working delivery paths are the in-app toast, the Alerts Log, permission-aware browser
notifications, WebAudio sound, and best-effort HTTPS webhook POSTs. Webhook URLs are
restricted to HTTPS, requests omit credentials and referrer data, and the editor discloses
that a destination must allow browser CORS. Browser/sound selections are accepted only when
the browser grants/starts the capability; both capability requests start inside the same save
gesture before either promise is awaited. In-app notifications use a bounded FIFO so
simultaneous triggers are announced in order instead of overwriting one another. Email and
alternate email remain visible as unavailable: reliable off-tab/global evaluation,
recipient verification, abuse protection, retries, and email delivery require a durable
server-side worker, none of which this client subsystem pretends to provide.

## Repository Knowledge Graph

`graphify-out/` is a generated, non-runtime architecture map for the complete
repository corpus. The 2026-09-02 baseline covers 604 code files, 104 documents,
and 48 images. `graph.json` contains 8,174 unique nodes and 17,497 undirected
relationships organized into 357 named communities; `GRAPH_REPORT.md` records
the hubs, inferred bridges, community cohesion, and suggested investigations.

Because the full graph exceeds 5,000 nodes, `graph.html` intentionally renders
the community-aggregated view (357 community nodes and 578 cross-community
edges). `manifest.json` plus the semantic cache support later incremental
updates. These artifacts do not participate in application builds or runtime
data flow. The semantic layer validates with no dangling endpoints; raw AST
extraction may identify unresolved external/import endpoints, which the final
Graphify build excludes while collapsing duplicate same-endpoint edges.

## Production Kubernetes boundary

`infra/kubernetes` is the production, provider-neutral delivery boundary for a managed or
multi-node Kubernetes cluster. It supplements rather than replaces the existing Docker/VM path;
the current VM is not mutated by this package. The live host has no cluster and three CPUs. Moving
its Docker and containerd state to the dedicated fast filesystem relieved the previous root-disk
pressure, but installing a Kubernetes runtime there would still add a single-node failure domain,
duplicate image storage, and force loopback-only Supabase networking through a risky in-place
migration. Cutover therefore follows the blue/green runbook in `infra/kubernetes/README.md`.

### Workload ownership and scaling

- The Next.js standalone image remains the only public workload. Its HPA owns 2–8 replicas. The
  writable surface stays limited to bounded `emptyDir` mounts for `.next/cache` and `/tmp`; the
  traced application tree is read-only.
- Market-data and scanner each split the existing process image into a horizontally scalable API
  Deployment (2–6 replicas) and one un-routed worker Deployment. Existing environment switches
  disable all background loops in API pods. Worker Deployments use `Recreate` and remain exactly
  one replica so a normal rollout cannot overlap provider refresh loops; database leases and
  idempotent persistence remain the correctness boundary for process/node failure. Scanner worker
  readiness stays degraded until that pod actually acquires leadership, so a leftover VM holder
  cannot produce a green Kubernetes rollout with no refresh loops.
- Each market-data API/worker pod owns one Python compiler as a Kubernetes native sidecar. The
  containers share only a group-readable `emptyDir` Unix socket. The compiler never exposes a TCP
  port and performs AST validation/lowering rather than user-code execution. Native sidecar start
  and reverse-shutdown ordering require Kubernetes 1.29 or newer, keeping compilation available
  while the Node process drains.
- Redis is a one-replica, bounded-memory, non-persistent cache. Ordinary response-cache loss is
  expected and those caches retain per-process fallbacks; the admin-login limiter instead fails
  closed so lockout state never silently becomes replica-local. Redis uses `noeviction`: disposable
  cache writes may fail at the memory ceiling, but active lockout, rate, and admission keys cannot
  be evicted early. Only app pods may reach port 6379. Admin login fails closed when its shared
  limiter is unavailable. Backtester creation and scanner export likewise acquire atomic Redis
  admission across user, trusted-client-IP, and global rate/concurrency dimensions; sorted-set
  leases expire after a crashed pod, and Kubernetes never falls back to replica-local limits. A
  scanner export has a nine-minute request-plus-server abort deadline, so query and CSV/PDF work
  unwind before its ten-minute admission lease expires.
  Deployments that require those protected operations during a Redis restart should replace this
  ephemeral instance with a managed/high-availability service rather than adding a PVC here.

API Deployments omit `spec.replicas` so their `autoscaling/v2` HPAs are the sole replica owner.
Container-resource CPU metrics scale market-data on both its Node process and native Python
compiler sidecar, so compiler saturation cannot hide behind low Node CPU. Scale-down is stabilized
for five minutes, requests/limits make scheduling explicit, PDBs allow one unavailable API replica,
and preferred zone/hostname spreading avoids making a two-node cluster unschedulable during a
surge. The configured pool ceilings are 70 logical application slots at steady HPA maxima and 80
during one surge per API. API/market-data traffic can use transaction pooling, but scanner-worker
receives a separate direct or session-mode URL because its advisory leadership lock, heartbeat,
and unlock must stay on one PostgreSQL backend session. Its six-slot pool is therefore real database
capacity; provider limits also need room for Supabase internals, migrations, admin work, and failure
headroom.

### Health, rollout, and security contract

The app's `/api/health` is its local startup, readiness, and liveness probe; `/api/ready` remains the
stricter public release gate over market-data, scanner, Supabase, and immutable image identity. A
shared downstream outage therefore degrades data features without withdrawing every frontend pod
from the Service. Market-data and scanner use database-aware `/health` only for readiness and a
dependency-free HTTP `/live` endpoint for startup and liveness. Unlike a TCP handshake, `/live`
requires the Node event loop to answer while still avoiding restarts for PostgreSQL, provider, or
worker-leadership outages. Every container has a startup probe. App termination reserves 120
seconds, including a 90-second `preStop`, so ingress
stops selecting the endpoint while existing SSE connections receive the same drain window as the
VM release path. nginx ingress buffering/request buffering is disabled and read/send timeouts are
one hour; TLS is issued through the `letsencrypt-prod` cert-manager ClusterIssuer. A second exact-
path Ingress applies nginx's 10-request-per-minute limit to `/admin/login` before requests reach the
shared application limiter. Scanner provider calls are capped at 15 seconds, below the worker's
20-second shutdown deadline, so leadership cleanup retains time to stop loops and release its
database session.

The separately applied bootstrap layer creates the namespace and pins the restricted Pod Security
Standard to v1.29; application releases contain no cluster-scoped Namespace object. Workloads use
numeric non-root users, RuntimeDefault seccomp, no privilege escalation, no capabilities, read-only
roots, bounded writable mounts, dedicated ServiceAccounts, and no mounted Kubernetes API tokens.
The Python socket uses `fsGroup: 10001`, allowing the Node container to read it without making the
socket world-writable. Every Pod declares Linux in both `spec.os` and its node selector; release
preflight rejects any schedulable Linux kubelet older than 1.29 so native-sidecar lifecycle ordering
cannot silently degrade into a never-ending ordinary init container.
Default-deny NetworkPolicies expose only ingress-nginx→app, app→API/cache, DNS, public HTTPS, and
publicly routed PostgreSQL/pooler destinations on TCP 5432/6543. The database rules subtract
private, loopback, link-local, carrier-grade NAT, benchmarking, documentation, multicast, and other
non-public ranges from their IPv4/IPv6 peers. A private VPC database requires a separately reviewed
additive policy with exact destination CIDRs; an owned in-cluster database requires a combined
namespace-and-pod selector in one peer. The provider-neutral base never grants either exception.
It also does not admit or isolate an in-namespace Supabase Kong Service: a public HTTPS gateway is
the supported contract, avoiding both a plaintext exception and accidental disruption of a
pre-existing stack.
The CNI must actually enforce NetworkPolicy. The Kubernetes ConfigMap selects only `X-Real-IP` for
admin login, backtester creation, and scanner export, so the ingress controller is part of that
security boundary: it must overwrite client-supplied forwarding data and trust only the exact
load-balancer/CDN CIDRs. The supported loopback-only Cloudflare/Caddy VM instead selects the
edge-sanitized `CF-Connecting-IP`; the app never inspects both headers or accepts a forwarding
chain. Treating all ingress traffic as one proxy IP would turn protection into a shared global
bucket.

### State, configuration, and release identity

Supabase/PostgreSQL remains the sole durable database and is never installed by these manifests.
Schema migration is a separately approved, backed-up pre-deploy gate using expand/contract changes;
application rollback never down-migrates the database. Runtime values come from pre-provisioned
`procharting-app-secrets`, `procharting-database`, optional provider credentials, and `ghcr-pull`.
No Secret or Secret generator is committed, and the release credential has no direct Secret verbs;
preflight rejects read, write, or delete permission on them. Workload creation can
still reference namespace Secrets, so protected immutable release source and environment approval
remain part of the trust boundary. Missing objects or required keys fail the pod rollout/readiness gates. Runtime ConfigMaps are
Kustomize-generated with content hashes, so an `envFrom` change rewrites the pod template and rolls
only its consumers. Replicated app pods set `PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY=1`; admin
credential mutation remains an external Secret rotation concern rather than per-pod filesystem
state.

The app image still freezes `PROCHARTS_SUPABASE_PROXY_TARGET` during `next build`. After the build,
the image validates every expected destination in `.next/routes-manifest.json` and writes the baked
target plus Git SHA to a root-owned, read-only release contract. `/api/health`, `/api/ready`, and
the Kubernetes startup guard read that fixed image file rather than mutable environment values.
Kubernetes supplies `PROCHARTS_EXPECTED_SUPABASE_PROXY_TARGET` through an explicit ConfigMap-backed
environment entry; the container refuses to start when it differs from the immutable contract.
Consequently a broadly populated application Secret cannot forge the build SHA or make readiness
vouch for a gateway the rewrites do not use. `NODE_ENV=production` is likewise explicit, preventing
a colliding Secret key from disabling the secure attribute on admin session cookies. Kubernetes
publishes all four multi-architecture artifacts in dedicated
`procharting-kubernetes-*` repositories, separate from VM publishing, so the same commit never
overwrites an immutable SHA tag with a different baked origin or platform set. The protected
publisher builds from a digest-addressed remote Git context at the selected protected-main commit,
captures candidate digests once, and validates exact platforms, revision labels, BuildKit maximum
provenance, SPDX SBOMs, source/build inputs, and trusted builder identity. GitHub keyless artifact
attestations bind those digests to the protected workflow before digest-only smoke testing and
promotion; an existing immutable SHA tag may only match the verified digest. Release source
contains only synthetic host/digest placeholders. The protected deploy workflow and
`scripts/deploy-kubernetes.sh` pair an explicitly selected immutable manifest revision with an
existing signed `sha-<40hex>` tag and four resolved registry digests. The deployer verifies its
clean checkout and kubectl/server skew, requires ingress/cert-manager/metrics APIs, renders a
temporary Kustomize layer, and performs server-side dry-run/apply through an exact Kubernetes
ApplySet whose metadata-only parent is `configmaps/procharting-release`. `kubectl diff` previews
additions and updates; the ApplySet dry-run reports owned deletions because kubectl does not expose
ApplySet inventory through `diff`. It then verifies rollout image references and requires the
health/readiness SHA through the new Ingress load-balancer address while preserving production
Host/SNI; an optional second gate verifies public DNS after cutover. Rollback reapplies the previous
manifest revision with its recorded image tag/digests, restoring configuration and policies as
well as images.

## Adjustable scanner Auto Trend Lines (2026-09-12)

The scanner keeps its existing support/resistance filter fields and shared chart detector.
`features/scanner/components/scanner-trendline-editor.tsx` owns temporary input state;
`features/scanner/lib/scanner-trendline-editor.ts` validates drafts and formats summaries.
This follows the feature-local component/pure-helper split used by the scanner's other editors.
The parent commits only valid applied filters. Closing discards drafts; presets retain settings.

`ScannerFieldFilter.trendlineOptions` carries the seven chart calculation settings: pivot bars,
lookback, minimum touches, lines per side, ATR tolerance and minimum/maximum confirmed length.
The shared chart defaults, limits and minimum-lookback rule define validation. API/preset parsing
rejects malformed settings instead of silently clamping them. Default settings stay implicit, and
existing default synthetic columns and saved filter identities remain compatible.

Custom geometry participates in request deduplication, synthetic columns, service value-cache keys,
filter identities, result sorting and export resolution. History requests allow the requested
lookback plus 100 ATR warmup bars, up to 50,100 candles at the shared 50,000-bar maximum. The
latency budget and the history batch size both scale with that request — see _The candidate budget_
— so a deep lookback costs candidate coverage rather than request-path time or memory. Existing
candidate limits and incomplete-history coverage notices still apply; custom settings do not imply
complete market history.

The `touches` condition tests the latest requested-timeframe candle's high-low range against every
retained line on the selected side. The `near` condition compares live scanner price with every
retained line on that side and includes the boundary of the chosen percentage. Up to eight bounded
candidate-level columns per side let matching, displayed distance, sorting and exports use the same
nearest live-price line. Legacy rows without candidate columns fall back to their original level.
Signed numeric comparisons and crossing conditions retain their previous nearest-close-line behavior.

The dedicated editor offers all existing scanner timeframes, progressive geometry settings,
reset-to-defaults and inline validation. Legacy quick conditions remain available beside Touching
line and Near presets. Different geometries can coexist on one side/timeframe; result columns use
the filter identity as their React key and show the calculation parameters to distinguish them.
The promoted reference is `design/gallery/components/scanner-trendline-editor.html`.

Focused tests cover geometry parity, input limits, touch/near distinctions, live-price line selection,
cache isolation, sort/preset round-trips and draft validation. Scanner Playwright tests cover all
seven inputs, local saved presets, cancellation, coexistence and compact viewports, with CDP runtime
and unexpected-error checks. The pre-existing missing `mdx/types` application type dependency and
six pre-existing query-file ESLint non-null assertions remain outside this change.

## Auto trend lines: the contact still in progress (2026-09-13)

A contact counts only once a pivot confirms it, which needs `contactBars` candles after the
contact. The newest contact therefore never counts, and on a weekly chart that removes the very
contact price is making: the same structure on a daily chart has five times the bars and keeps it.
AVGO showed the gap — 1D drew the support price was resting on while 1W drew a steeper fit through
a region price had already left.

`calculateAutomaticTrendLines` now appends one unconfirmed touch cluster when the last candle is
itself contacting the line. It is deliberately narrow: the candle must sit within
`AUTO_TRENDLINE_LIVE_VISIT_BAND` (half) of the contact tolerance rather than merely inside a band
that volatility has widened, price must have been holding the line for `AUTO_TRENDLINE_LIVE_VISIT_BARS`
candles, and the visit must start more than a pivot width past the last confirmed contact. Nothing
else changes: the confirmation delay, the tolerance, the integrity checks and the scoring stand.
The cluster is dated at the last index so alternate fits of one path date it identically, and
`touchIndices` keeps only confirmed clusters so duplicate and family detection still compares
confirmed swings.

Candle-edge consensus then decides which fit of a family is drawn, and that count rewards a line
for riding price — the steepest fit through a region collects the most edges. A candidate now
carries `live`, and a family is represented by a live member with at least as many touches as the
seed, falling back to the seed. The touch requirement is what keeps a currently-touched minor fit
from displacing a longer structure; the preference applies inside one family only, so the choice
between different paths still rests on their own evidence.

Measured over the frozen 60-instrument corpus on both timeframes: 699 to 698 displayed lines, the
same 18 empty contexts and 201 of 244 contexts unchanged. AVGO weekly moves from 390.54 to 358.45,
matching its own daily value of 357.37. AAOI daily moves from 99.32 to 103.89, the fit its last
low of 104.08 rests on. Every other frozen expectation — ON daily and weekly, WDC daily and weekly,
VST daily and weekly — is unchanged.

## Auto trend lines reach every stock (2026-09-13)

Auto Trend Line conditions were rebuilt per request in `services/scanner/src/refine.ts`, under a
1.5-second CPU budget divided by the measured per-symbol cost. That cost scales with the requested
lookback — 4.72 ms/symbol at the shipped 750 bars and 10.44 ms at 1500, measured on the frozen
61-symbol daily corpus — so a scan reported "evaluated on the 284 most-traded of 12,956 candidates"
and the figure moved with the settings. No request-path budget reaches the universe: a full pass at
those settings is 61–135 seconds of single-threaded work plus a candle read proportional to it.
The candidate order is traded value, which biases the market rather than sampling it.

Trend lines therefore join Supertrend, the MACD pivot divergence and the volume-scored S/R levels
in the snapshot. They differ from those three in exposing settings, so the snapshot holds the sets
scans ask for rather than one value: `public.scanner_trendline_settings` (migration 031) records a
`(venue, interval, signature, options)` set, `runScan` registers what its filters name, and the
refresh worker computes every registered set for each series it touches. The signature is
`scannerTrendlineOptionsSuffix()` — empty for shipped defaults — which is already part of the stored
column key, so a registry row names exactly the keys it produces and default-settings scans keep the
bare `ATLR`/`ATLS` columns and saved filter identities they had.

Three bounds keep the worker's per-series cost finite. `SCANNER_TRENDLINE_MAX_SETS` (4) caps active
sets per venue/interval, evicting least recently used; `SCANNER_TRENDLINE_SETTINGS_TTL_MS` (7 days)
drops sets nothing scans with; `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS` (15,100) refuses a lookback whose
sweep would cost hours — the chart's 50,000-bar maximum is ~300 ms/symbol — and leaves it on the
per-scan path with its existing candidate cap and notice. A newly registered set re-queues every
series of its interval from `scanner_metrics`, because on a closed market the series whose candles
move next is no series at all. The worker reads the widest history any registered set needs and each
set computes from its own `requiredTrendlineBars` slice, so a stored value is identical to the one a
per-scan rebuild produced.

`scannerTrendlineValues` writes a ready marker (`ATLOK<signature>`) whenever the geometry ran, lines
or none — including a series too short to hold a line at all. A stock with no valid trend line and a
stock the sweep has not reached both store no level, and without the marker a filling set would read
as "no matches" instead of "not searched yet". The short-series case has to be marked for the same
reason: the worker deliberately keeps a row for a daily series of one candle, a line needs two
points, and an unmarked row of that kind would hold `complete` false for a scan over the entire
universe and make strict exports refuse — permanently, on the strength of one stock listed
yesterday.
`runScan` counts candidates missing the marker and discloses fill progress; strict exports and jobs
refuse while filling, as they do for SNR. The truncation warning no longer applies to trend lines at
all.

## A Community indicator's signals are scannable (2026-09-17)

The scanner can screen the buy/sell `plotshape` markers of a **published ProScript study** — one of
the Community indicators in `public.proscript_indicators`, chosen by id at scan time. One filter
field, `proscriptSignal`, carries the study's id, its source fingerprint, a Buy/Sell side, a
timeframe and a calendar window: "stocks where *Boris Roitbreg 50/150* drew a buy marker in the last
30 days".

This is the first condition whose *subject* is user data rather than shipped code, and everything
below follows from that. `ScannerFilterField` is a compile-time union, so a row id cannot be a field;
the id rides on the filter the way `trendlineOptions` carries an Auto Trend Line's geometry.

**It is precomputed, not refined.** Measured on 51 real stock series (114,689 daily bars), the
50/150 study fires a buy on 14 of them ever and on none inside 90 days: its gates want a 30% pole
with contracting volatility, which is a small and mid-cap setup by construction. `refine.ts` orders
its candidates by traded value, so it would offer this filter precisely the end of the market where
the study never fires — the failure `refine.ts` already records for "MACD Divergence buy". Cost is
not the constraint: one pass is ~0.33 ms per symbol at the median (p99 3.04 ms on full tails), about
a seventh of one Auto Trend Line set.

**The registry is the trend-line mechanism, generalized.** `public.scanner_proscript_signals`
(migration 035) records a `(venue, interval, indicator_id, source_hash)` row; `runScan` registers
what its filters name, the refresh worker runs every registered study for each series it touches,
and the values land in `scanner_metrics.values` under `PSSB@<id>:<hash>` / `PSSS@<id>:<hash>` plus a
`PSOK@` ready marker. Bounds mirror the trend lines': `SCANNER_PROSCRIPT_MAX_SETS` (8, higher
because a study is ~7× cheaper than a geometry), a seven-day idle prune, and a claim-based sweep.
**No `SCANNER_ALGO_VERSION` bump is needed**, and this is why: the sweep re-queues from
`scanner_metrics` with no `algo_version` predicate, reaching rows already stamped with the current
version — which `enqueueStaleSeries` by design never does.

**The stored value is a bar time, not a flag.** The window is typed by the person scanning, so one
stored value answers every lookback they can name. The window ends at the row's own daily `asOf`,
whatever timeframe the signal is read on: "30 days" is 30 days on a weekly chip too.

**Deletion is a foreign key.** `indicator_id references proscript_indicators(id) on delete cascade`,
so deleting a study from the Community library takes its registrations with it — the worker stops
computing it and nothing refreshes its keys. The screen completes the guarantee: `ScannerClient`
loads the library once and drops any chip naming a study that is gone. It drops **only that chip**,
because `isScannerFilterState` accepts a saved set only when every filter in it validates, so a rule
that rejected a deleted study's id in `query.ts` would throw away the person's whole preset. For the
same reason `query.ts` validates the id's *shape* only: it is synchronous, pure and shared with
`services/scanner`, and can never ask whether a row exists.

**Editing is what the fingerprint is for.** `PATCH /api/indicators/[id]` rewrites `source` under a
stable id, where no foreign key can see it. The first 12 characters of the generated `source_hash`
are part of every stored key, so an edited study reads keys nothing carries yet and the scan reports
it as still being calculated — true — instead of answering from values computed off source it no
longer has. Registration rewrites the row's hash and clears `swept_at`; the screen rewrites the
saved chip's fingerprint to the current one rather than dropping it.

**The marker decides the side, not the series name.** A study may call its series anything, so
`triangle_up` is a buy and `triangle_down` a sell — the same thing the chart paints. Several markers
of one kind merge: the most recent is when that side last fired.

**Warm-up is filtered by agreement, not by a constant.** `compareValues` returns a finite `0`, not
NaN, for a non-finite operand, so a condition built on averages that have not filled yet is
false-but-finite and `crossover(state, 0.5)` fires at a fixed offset from the *start of the array*
— a different calendar day for every window. Each study is therefore run twice, seven bars apart,
and only bars both passes agree on are kept. That tests the signal rather than the study, so it
needs to know nothing about which averages a script uses.

**Only 1D and 1W are offered.** A `plotshape` is worth nothing until its inputs are finite, and the
50/150 study needs 179 bars: under nine months of daily bars, ~3.4 years of weekly ones, and fifteen
years of native monthly ones. Monthly and the intraday intervals are left out rather than offered
and left to match nobody.

`/coverage` reports `indicatorSignals` beside `trendlines`, with `missing` per study and
`readable: false` when a registered study was edited after registration.

### Strategies in the scanner (2026-09-26)

The screen calls these studies **strategies**: a Community script from the chart's Indicators menu
that draws a `triangle_up` (buy) or `triangle_down` (sell) marker. The field is still
`proscriptSignal`, labelled **Strategy signal**; saved presets and service keys are unchanged.

- **One marker contract.** `scannerProScriptSignalOfShape` moved from
  `services/scanner/src/proscript-signals.ts` to `packages/scanner-core/src/query.ts`; the service
  re-exports it. `features/scanner/lib/scanner-strategies.ts` (`isScannerStrategySource`) compiles
  each library study with it, and `ScannerClient` keeps only the studies that can fire. A study that
  only plots lines is not offered, and a saved chip naming one is dropped by
  `repairProScriptSignalFilters`, the same way a deleted study's chip is.
- **Two entry points, one list.** `scanner-strategy-list.tsx` renders the `Strategies · Stocks`
  group: one row per strategy in the Add filter catalog, and the same group alone when the
  **Strategies** control in the first lane opens the filter panel (opener `strategies`). A row opens
  the existing editor with `editingIndicatorId` set to that strategy; Back returns to the list it
  came from. A failed `/api/indicators` request sets `signalLibraryFailed`, so the list and picker
  say "unavailable" instead of loading forever.
- **Preset repair reads a ref.** `applyPreset` used the library from its render closure. A preset
  picked after the library request resolved but before React re-rendered saw `null`, seated its
  chips unrepaired and overwrote the repair the loading effect had queued, so a deleted study's chip
  survived (3 of 10 e2e runs on the old code). `signalIndicatorsRef` is set before the state update
  and `applyPreset` reads it.

### A trend-line filter opens on the chart's own geometry (2026-09-16)

The seven settings are the chart's `auto-trend-lines` study, so a new `trendlineSupportDistance` or
`trendlineResistanceDistance` filter opens on what that study is set to rather than on the shipped
constant. `lib/chart-auto-trend-line-settings.ts` reads the layout cache the chart already writes on
every settings change — the identity-scoped `procharting.chartLayouts:user:<id>` key, whose reader
moved from `features/chart/lib/` to `lib/chart-layout-storage.ts` so `/scanner` reads it without
importing across features — takes the study on the active layout's active pane, migrates the
snapshot and resolves its sparse settings through `automaticTrendLineOptionsFromSettings`, the one
definition of the `period…`-slot mapping that `lib/indicators.ts` and the settings dialog now share.
`ScannerClient` reads it when the editor opens, not during render, so no hydration depends on
`localStorage` and a change made on the chart a moment ago is picked up.

Three properties keep this from touching anything already saved. Only a NEW filter takes it, and the
discriminator is whether `editingExistingFilter` exists rather than whether it carries options — a
chip saved against the defaults carries none, and must keep screening the defaults rather than
falling through to the chart. So reopening a chip reads its own geometry and a scan saved last month
answers the question it was saved as. The seed is still read for a saved chip, because "Reset
defaults" inside the editor means the chart's geometry wherever it is pressed. Geometry equal to the
shipped defaults stays implicit — `isCustomTrendlineGeometry` gates the attachment — so a chart left
on the defaults saves the bare filter it saves today and registers no settings set. And geometry
that differs is a genuine custom set with everything that implies below: the chip reads "Custom
settings", the filter registers against the cap of four, its first scan sweeps the interval, and a
chart lookback above `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS` puts the filter on the per-scan path with
its traded-value candidate cap. It is not clamped: a scanner that silently searched a geometry the
chart is not drawing is the failure this removes.

The cache is this browser's, so a trader who configured the study on another machine and has not
opened the chart here gets the shipped defaults; the Supabase `chart_layouts` row is the
cross-device source and is not read here, because an async seed would land after the editor opened.

Registration does not decide whether to sweep, and the attempts to make it do so are what the next
section is about. The conflict rewrites `options`, so a row whose stored settings no longer derive
their own signature — a change to the shipped defaults is enough to cause it — becomes readable
again instead of being skipped for a week, and skipped rows are logged rather than vanishing.

Verified against the local lake: a custom 1500-bar set reported 0 of 51 candidates on registration,
then 51 of 51 complete once the sweep drained, with no partial-search notice at any point. All 516
stored values across 51 symbols matched a from-scratch rebuild of the same series exactly. A stock
seeded with a single daily candle is marked searched and does not hold the scan's coverage open. A
3,000-bar request registers nothing and stays on the per-scan path. Browser verification drove the
scanner UI end to end at those settings: 44 of 44 results and "All results loaded", no Partial
search banner; a freshly registered set showed the fill notice and cleared to complete on the next
poll.

### One filter, two sides, and a default of its own (2026-09-17)

The catalog listed the same question twice — "Distance to the resistance trend line" and "Distance
to the support trend line". It now lists it once, as `Distance to support/resistance (Auto Trend
Lines) %`, and the side is a control: a `Side` select in the one-tap sheet's `Auto Trend Lines
parameters` row and a second one at the top of the manual editor. The one-tap sheet's select sets
`editingField`, so the heading, the preset list (`Breaking out now` against `Breaking down now`)
and the hint copy follow it; the manual editor's sets its own `draft.field` and calls back through
`onFieldChange`, and the editor is keyed without the side so changing it does not remount and lose
settings being typed. `FILTER_LABELS` names both fields the same, which is what makes one catalog
row and one dialog name; `FILTER_RAIL_LABELS` still says `Trend % to R` or `Trend % to S`, so a
chip and its column keep their side.

Only the second way in is gone. `trendlineResistanceDistance` and `trendlineSupportDistance` are
still two fields with two `ATLR`/`ATLS` column families, two saved shapes and two rail labels, so
every saved scan means what it meant. Flipping the side on a saved chip swaps it rather than
leaving two, because `commitFieldFilter` already removes by `editingFilterIdentity` — the chip
being edited — before adding the applied one.

A new filter opens on `SCANNER_TRENDLINE_DEFAULT_OPTIONS` — pivot 8, 15,000 lookback, 2 touches,
3 lines per side, 0.4 ATR, 0 to 15,000 bars — when the chart has no `auto-trend-lines` study to
read. That is deliberately a second constant rather than a move of
`AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS`, which is the server's baseline for an absent
`trendlineOptions`, the empty snapshot signature behind the bare column keys, and the chart study's
own defaults: moving it would re-point every saved scan that stored no geometry and change what the
chart draws. The chart's study still wins when there is one, so on a configured browser nothing
about the previous section changes.

Because that geometry is not the shipped constant, a filter opened from /scanner carries it
explicitly. That is right for the server and wrong for a chip, which would then announce "Custom
settings" about settings the screen had just handed over — so display asks its own question.
`showsCustomTrendlineGeometry` compares against the scanner's opening geometry and decides the chip
suffix, the parameter summary and whether reopening a chip lands on the settings or the one-tap
list; `hasCustomTrendlineOptions` keeps comparing against the shipped constant and keeps deciding
what is stored. A filter carrying no geometry is plain to both. The editor's `Defaults`/`Custom`
badge reads against what "Reset defaults" would restore, while the settings panel still starts open
whenever a filter carries a geometry at all, because then there are numbers worth showing.

The seven inputs are now ordered as the chart's dialog renders them — pivot, lookback, touches,
lines per side, the two lengths, ATR tolerance last — which `tests/scanner-trendline-editor.test.mts`
pins against `indicator-settings-fields.tsx` rather than against the previous order.

The original 2,000-bar snapshot cap sent the 15,000-bar chart default to request refinement and partial coverage. The continuous data-quality change raises the default cap to 15,100 bars including warm-up, so this geometry now uses durable snapshots. A newly registered geometry remains pending until its initial sweep finishes.

## A trend-line sweep is a claim, not a side effect (2026-09-14)

A settings set could go permanently dark. The registry row is durable and the sweep that fills it is
not, and the sweep was fired from the one scan whose registration inserted the row — so any scan
after that saw the row, concluded the snapshot carried the set, and never swept again. `refine.ts`
drops a request whose signature the snapshot claims to carry, so there was no per-scan fallback
either. The filter then returned **zero rows with "Auto trend lines are being calculated" forever**,
for every scan, on a set that had worked the first time. Reproduced against the local lake: a
registry row with no values anywhere answered 0 of 51 candidates on five consecutive scans, and
nothing in the system would ever have repaired it.

Three ordinary events lost that one sweep. A restart between the registry insert and the enqueue.
A worker lease: `claimRefreshBatch` leases a queue row in place, so `enqueueTrendlineSweep`'s
`do nothing` recorded the request nowhere and `completeRefresh` then deleted the row, taking it with
it — the series a worker happened to be holding never gained the set. And the drain loop's
five-second settings cache, which writes a batch of rows without the new keys; `scanner_metrics.values`
is replaced wholesale on every refresh, so that is a deletion, not an omission.

`swept_at` (migration 032) replaces the inference with a claim. `claimTrendlineSweep` stamps and
returns a signature in one statement — so of two scans racing, exactly one sweeps — and `runScan`
calls it with the sets whose ready marker is missing from rows it just read. The trigger is the
observed state of the snapshot, never the age of a registry row, which makes the repair automatic:
a lost sweep leaves rows unmarked, the next scan past `SCANNER_TRENDLINE_SWEEP_RETRY_MS` (5 min,
comfortably longer than a real sweep) claims it again, and a set the snapshot already carries
everywhere never sweeps at all. Repairing a drifted `options` clears the stamp too, because the
values stored under those keys came from the other geometry.

**Progress is counted over the rows that can gain a value, not the whole universe.** An interval
the snapshot maintains is still sparse across symbols: with 51 daily series the lake held 6 native
weekly ones, so 45 stocks have no `1w` row and no weekly key can ever land on them. Counting those
as pending is what made a finished sweep report "51 of 51 candidates are being calculated … until
the snapshot refresh finishes" on 1W permanently, while `/coverage` said `interval 1w, symbols 6,
missing 0` about the same set. Worse than the wording: `unready` is what `claimTrendlineSweep` and
`claimProScriptSweep` are handed, so rows that could never be marked re-claimed and re-enqueued a
full-interval sweep every `*_SWEEP_RETRY_MS`, forever — measured at 3 claims over 3 scans with the
window shortened, and 0 afterwards. `loadScannerTechnicals` now returns `symbolsByInterval`, the
symbols each interval's read actually saw, collected before the value check so a maintained row
with no keys yet still counts as present; `snapshotConditionCoverage` in `scan.ts` takes both
counts over it for the trend-line and ProScript-signal conditions alike. The rows outside it are
disclosed rather than refused — "does not maintain a 1w series for 45 of 51 candidates" — because
unlike a filling sweep the gap is permanent, and failing every weekly export in strict mode would
be the same never-ending wait in a different costume. On 1D the check is a no-op by construction:
the base read and the daily technicals read are the same table at the same interval under the same
version predicate, so every base row has a daily row.

The queue's own completion rule was the other half, and it was never specific to trend lines.
`claimRefreshBatch` leases rather than deletes, and every producer re-raises a request by moving
`enqueued_at` on exactly the leased row — the ingestion trigger on each new candle, `enqueueStaleSeries`
on a version rollout, `enqueueTrendlineSweep` on a new set. Deleting on completion regardless threw
all of them away: **a candle that arrived while its series was being snapshotted was never
snapshotted**, until the next candle for that series happened to land outside a claim. The claim now
carries `enqueued_at` and `completeRefresh` deletes only when it still matches, so a request raised
during a claim survives it. `enqueueTrendlineSweep` moves `enqueued_at` on leased rows only, leaving
waiting work in its existing queue position rather than letting a filter edit reorder the backlog.

Verified end to end. With the fix, the state that answered 0 rows on five consecutive scans healed
on the first scan and held at 33 of 51 thereafter; a scan combining the S/R Vol and Auto Trend Line
support filters, which the dark set had been zeroing, returned 31. Browser verification drove the
scanner UI at custom settings (`P7 · 750 bars · 3 touches`) seeded into the permanently-dark state:
"No assets match" with the fill notice, then 35 of 35 results with real values in both the
`Trend % to S` and `Vol % to S` columns and no banner. `tests/refresh-queue-postgres.test.mts` and
`tests/trendline-settings-postgres.test.mts` pin the completion guard, the claim's exclusivity under
a real race, and the lease-surviving conflict action against PostgreSQL, because all three are rules
the database enforces and no fake can prove.

## A filter matching nobody is now a number (2026-09-14)

Three scanner incidents have shared one shape: a filter that is valid, well-formed, and matches
nobody, with no error anywhere. A metric key added without bumping `SCANNER_ALGO_VERSION` (PR #361)
— `enqueueStaleSeries` matches rows on the *exact* writer version, so no existing row ever gains
the key. The volume-scored S/R levels moving into the snapshot, for the same reason. And a
trend-line settings set whose sweep was lost (above). Each time the only evidence was somebody
noticing an empty screen, so each was found by a user rather than by the system.

Four checks now cover that shape, at the two moments something can be noticed — the diff and
production.

**CI runs the PostgreSQL suites.** The `scanner` job had no database, so all four
`*-postgres.test.mts` suites skipped themselves: the green check on PR #410 never ran the two
suites proving the rules that bug was about. The job now carries a `postgres:15-alpine` service —
the major version Supabase serves — and four databases, one per suite, because two of them build
`public.market_candles` and two build `public.scanner_refresh_queue` inside a rolled-back
transaction and the test runner is file-concurrent. `212 pass / 0 skipped` where it was `205 / 2`.

**`/coverage` reports each registered trend-line set.** `coverage` answers how much of the market
the snapshot describes; every row can be present and current and a filter still see nothing.
`trendlines` answers the other question per set: `{interval, signature, sweptAt, readable, symbols,
missing}`. **`missing` above zero on a set whose `sweptAt` is older than one sweep (one to two
minutes for the US universe; `SCANNER_TRENDLINE_SWEEP_RETRY_MS` defaults to five) is a defect, not
a transient.** The ready marker is built with `scannerTrendlineReadyColumn`, the function the
writer builds it with, rather than by concatenating `ATLOK` in SQL — a checker that re-derives the
rule it is checking can agree with a broken writer. A row whose stored `options` no longer derive
its signature names no keys at all and is reported `readable: false` rather than counted against
keys it does not own.

**A claimed sweep says so.** `runScan` logs the venue, interval, signature and the missing count
whenever `claimTrendlineSweep` hands one back. The repair is otherwise silent, and a silent repair
teaches nobody anything: a set appearing in that log repeatedly is a sweep being lost rather than a
set filling up.

**The writer's key set is pinned to the algo version.** `tests/snapshot-keys.test.mts` runs the
writer over 1,200 deterministic bars — real fixture bars tiled with a drift, because a key is only
written when there is enough history to compute it — and asserts the resulting key set against a
literal list carrying the version it was captured at. Changing the keys means changing that list,
and changing the list in the same commit as the version stamp is exactly the pairing that was
forgotten twice. It also asserts that every column in `BASE_TECHNICAL_COLUMNS`, read off every row
regardless of query, is a column the writer emits: a name there that nothing writes is not a slow
rollout, it is a column empty forever. Verified by adding a key to the writer and watching the test
name it and quote the bump rule. The trend-line level, cross, touch and candidate keys are
deliberately excluded — whether a line exists on a given series is geometry tuned against its own
benchmarks (`npm run test:indicators`), and pinning it here would make this an accidental second
gate on that tuning. `ATLOK`, the unconditional ready marker, is pinned.

Verified end to end against the dev lake: a set seeded into the permanently-dark state reported
`missing: 51/51` with a `sweptAt` an hour old, one claim was logged, the sweep drained, `missing`
went to `0/51`, the scan returned 28 rows, and no second claim was logged while the set stayed
healthy.

## Scanner readiness is not a maintenance wait (2026-09-13)

A VM deploy failed with `container scanner-scanner-1 is unhealthy`, and the automatic rollback to
the previous release failed the same way on an image that had been serving. The scanner's own logs
showed it starting normally and reaching `acquired worker leadership`; the container was reported
unhealthy at 32 seconds.

`/health` answers 503 `leadership: waiting` until `workerLeadershipReady` is set, and that flag was
set last in `onLeadershipStart`. Two unbounded waits sat in front of it. `pg_advisory_lock` blocks
until the outgoing container's session ends, which is its whole graceful shutdown (20s), and the
stale-series sweep then groups the entire candle lake — a parallel sequential scan measured at 36ms
over 233,145 local rows, against a production lake two orders of magnitude larger. The compose
healthcheck had `interval: 5s`, `timeout: 3s`, `retries: 5` and **no `start_period`**, so probing
began immediately and the container was condemned at roughly 25–30 seconds. `docker compose up
--wait` treats the first `unhealthy` as terminal and does not wait for recovery, so a process that
became healthy seconds later still failed the release — and failed the rollback identically,
because the code path is the same in both images.

Readiness means this process owns the workers and can answer scans. It does not mean maintenance
has finished: the sweep only adds rows to a queue the worker is already draining.
`worker-activation.ts` owns the order — start workers, publish readiness, then sweep — and the
sweep stays awaited inside the callback rather than detached, because `ScannerWorkerLeader` starts
its heartbeat only once that callback settles and both run on the one advisory-lock session; a
detached multi-second scan would queue ahead of a heartbeat that times out in three seconds, and a
missed heartbeat reads as lost leadership. The compose healthcheck also gains `start_period: 90s`,
so lock handover from an outgoing container cannot spend the retry budget.

Verified locally: the log order is now `listening` then `acquired worker leadership`, with the
sweep behind it, where the failing deploy logged the sweep first. A second instance started against
a held lock reports `leadership: waiting` and flips to `acquired` within three seconds of the
holder exiting — the deploy's own handover, and the reason the start period is measured against the
20-second shutdown budget rather than the probe interval.

## A killed scanner leader's lock outlived it (2026-10-01)

The deploy of #569 (Deploy VM run 36896383990, attempt 1) failed with `container scanner-scanner-1
is unhealthy` and rolled back. The #569 image never ran its workers. It logged `listening` and never
`acquired worker leadership`, because the outgoing #568 leader's advisory lock was still held:

- The outgoing container took 10.45 s to stop. That is Docker's default 10 s stop timeout and then
  SIGKILL. The compose file sets no `stop_grace_period`, so the scanner's own 20 s shutdown budget
  (the figure the section above relies on) never applies under Docker.
- It was 22 minutes into activation's stale-series sweep (`enqueueStaleSeries`, an `insert ... select`
  over `market_candles`), which runs on the lock session. `stop()` cannot interrupt activation, so
  the workers kept running after SIGTERM. Fundamentals run 49443 started 6 s after it and never
  finished.
- After the SIGKILL, PostgreSQL kept executing the orphaned statement. A backend notices a dead
  client only when it next reads the socket, and `client_connection_check_interval` was 0. The
  statement ended, and the lock was freed, at 17:13:00, 171 s after the kill and past the incoming
  container's ~115 s healthcheck budget (90 s `start_period`, then 5 retries at 5 s).
- `pg_stat_statements` since 05:03Z that day: 3 sweeps of 1,493 s, 2,412 s (mean) and 3,581 s, each
  inserting 0 rows. The shortest, from the #568 leader's start at 16:48:07, ends at exactly 17:13:00.

The deploy history shows this was not new. Since 2026-09-13 there were 23 SIGKILL stops, 5 of them
followed by a handover over 60 s; none of 40 graceful stops took more than 31.5 s. The #565 deploy on
2026-09-30 became healthy at 105 s of its ~115 s budget.

The fix is in `leader-lock.ts`. Before queueing in `pg_advisory_lock`, the lock session sets
`client_connection_check_interval = '2s'` and server TCP keepalives (10 s idle, 5 s interval, 3
probes). PostgreSQL 14+ then polls the socket during statements and lock waits, so a dead leader's
backend exits within about 2 s of the FIN and frees the lock. A killed waiter also leaves the queue
instead of being granted the lock first. All four settings are user-settable. A refusal logs a
warning and does not cost leadership, since the check is a safeguard, not a precondition.

`tests/database-pools.test.mts` proves it against PostgreSQL 15 (CI's `SCANNER_API_POOL_TEST_DATABASE_URL`).
The test runs `pg_sleep(60)` on the lock session and destroys the client socket, which is what a
SIGKILL does. Without the settings the lock was still held 6.1 s later; with them it is free.

Still open:

- The sweep takes 25–60 minutes to insert nothing.
- `stop()` still cannot interrupt activation, so an outgoing leader mid-sweep keeps working until
  Docker kills it.
- This fix protects only handovers whose outgoing container already runs it. Until then, check that
  the leader's lock session is idle before a deploy:

  ```sql
  select a.state, left(a.query, 60) from pg_locks l join pg_stat_activity a using (pid)
   where l.locktype = 'advisory' and l.classid = 1347568456 and l.objid = 1396919890 and l.granted;
  ```

## An S/R Vol filter opens on the chart's own zones (2026-09-17)

The two S/R Vol distance filters screened one fixed level set while the chart drew whatever its
`sr-volume` study was dialled to. They now carry that study's six settings the way Auto Trend Lines
carry their seven, through the same three pieces: `lib/chart-sr-volume-settings.ts` reads the layout
cache when the editor opens rather than during render, an `S/R Vol settings` panel inside **Adjust
condition** edits them, and `runScan` registers what a filter names so the snapshot worker
precomputes it. The storage rules, the two constants and the ready marker are under _S/R Vol zones_
above. What is worth recording here is why the snapshot is the only place this can live, and what a
sweep costs.

**Why not `refine.ts`.** Trend lines left the request path for coverage — cost per symbol against a
traded-value cap. Zones can never go there for correctness: a zone's monthly tier reads
`lookbackBars` of monthly bars, so the shipped 300 is ~6,500 business days, and every sizing helper
on that path clamps to `SCANNER_MAX_DAILY_BARS` (1,300). A shallower read answers with a different
level set, not a coarser one, and there is no depth that settles — see the ten-series measurement
under _Conditions rebuilt per scan_.

**Cost.** One extra zone geometry is ~1.0 ms per symbol on a local fixture whose median symbol holds
1,425 daily bars — 0.583 ms under 1,500 bars, rising to 3.73 ms past 8,000 — against ~6.7 ms for one
trend-line set. Cheap per symbol; the sweep is not. A full pass of a 12,956-symbol daily universe on
that fixture is ~1.1 minutes with nothing registered, 2.5 minutes with one trend-line set and 7.8
minutes at the registry cap, measured with the per-symbol work inline on one leader-elected thread.
It now runs on `SCANNER_SNAPSHOT_CPU_WORKERS` threads, one by default, so the pass takes about as long
while no longer blocking the event loop; `snapshotConcurrency` overlaps awaits only.
`SCANNER_VOLUME_ZONE_SWEEP_RETRY_MS` is therefore 30 minutes where the trend-line one is 5. The
retry window has to exceed a real sweep: a scan run while one is draining sees its own pending rows,
and if it read that as a lost sweep it would re-fire onto the same bottleneck, re-inserting rows
`completeRefresh` had already finished.

**Consequence, stated not hidden.** `SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS` is not the shipped
geometry, so every new zone filter opened from /scanner registers a set and triggers a full sweep of
the daily universe. Until that sweep lands the scan says so — `S/R Vol zones are being calculated
for these settings on N of M candidates`, with `complete` false and strict exports refusing — rather
than returning the silent empty screen. A filter left on the shipped geometry reads the bare keys
every row already carries and sweeps nothing.

**Drive-by, an observation rather than a change.** `SCANNER_TRENDLINE_SWEEP_RETRY_MS` (5 min) was
calibrated against trend-line CPU alone, in `bd352ee`. Two further `1d` costs have joined the same
sweep since: `scannerVolumeLevelSnapshotValues` (`f59adf4`) and `scannerVolumeZoneSnapshotValues`
(`a3187df`), both landing after that constant was set. A sweep now takes longer than the figure the
five minutes was chosen against, so that window deserves the same re-derivation this one got.
Nothing was changed for it here.


## Project verification skills

The shared project skills live in `.agents/skills/`. Repository-relative directory
symlinks in `.claude/skills/` and `.cursor/skills/` expose the same files to Claude Code
and Cursor; Codex discovers `.agents/skills/` directly. Only these two Claude skill
links are allowed through `.gitignore`; personal Claude settings remain ignored.

`create-verification-skill` preserves Cursor pstack's generator and feature-map examples
byte for byte, with pinned provenance in its `ORIGIN.md`. Its separate Codex metadata
preserves explicit invocation without rewriting the upstream frontmatter.
`verify-procharting` owns the project launch instructions, a four-area feature map, and
a documentation smoke helper that uses the app's Playwright dependency and Chromium
DevTools Protocol. The feature map covers chart/symbol selection, watchlists, scanner,
and documentation; it is a seed map, not exhaustive product coverage.

The app is outside the root pnpm workspace and installs from
`app/procharts/package-lock.json` with `npm ci --prefix app/procharts`. Existing suites
use `app/procharts/playwright.config.ts`, local test authentication, port 3100, and
`.next-e2e`. The standalone docs smoke uses the same port with `.next-verification`,
no account, and a disposable browser context. These modes run sequentially. Network
mocks belong to each spec; there is no global promise that all providers are mocked.

The smoke records actions, ARIA transcripts, theme persistence, and Console/Network
diagnostics under `.cache/verification/`. Images are inspected then removed, preserving
textual evidence and the task review in accordance with the project's cleanup rule.
The original generator's separate maintenance skill is linked but not installed.

## Candle history loading — known gap (2026-09-21)

A historical chart page (`/api/stocks` with `endTime`) that the candle lake cannot satisfy
performs the provider fetch, canonicalize, upsert and re-read **synchronously inside the HTTP
request**. `services/data-quality` exists to do exactly that work out of band and has a
`mode='history'` lane plus a `priority_until` fast path, but `prioritizeActiveSeries`
(`services/data-quality/src/db.ts`) filters on `job.mode = 'tail'` — so a live chart waiting
on deep history never promotes the history lane, and the request path fills the gap itself.

Measured consequence: a lake-warm page answers in ~0.2 s; a cold one takes 11.5–12.8 s or
502s at the app's own `LAKE_TIMEOUT_MS` (14 s), and a timed-out fill can be discarded before
`upsertCandles` runs, leaving the symbol equally cold on retry.

Full analysis, findings and recommendations: [docs/reviews/candle-loading-performance.md](docs/reviews/candle-loading-performance.md).


## Stock price and support scanner recovery (2026-09-21)

Quotes, persisted OHLCV, and scanner snapshots have separate freshness. A live quote
does not establish that stored candles or scanner support calculations are current.
The data-quality health endpoint reports process/schema availability; its coverage
and issues endpoints report incomplete audits and pending scanner calculations.

Production's PostgreSQL data volume is on a rotational disk. On September 21, WAL
writes and checkpoint flushes blocked candle persistence, scanner refreshes, and
data-quality maintenance; the exact 15,000-bar support-distance scan timed out.
`infra/supabase/scripts/market-data-wal.sql` configures reloadable WAL compression
and smoother, less frequent checkpoints outside schema migrations. It preserves
`fsync` and full-page writes. Measurements: `git show f822765f:todo-live-price-diagnosis.md`.
The same day, WAL moved to a separate NVMe logical volume; tables and indexes stay
on the rotational disk. See "VM 102 storage topology" and
[the WAL storage runbook](docs/runbooks/postgres-wal-storage.md).

While full stock history is being confirmed, canonical streamed candles can paint
immediately. The chart retains the repair buffer, rejects older opening responses,
and keeps candle-alert authority unconfirmed until the repair completes. An empty
pane resets its viewport around those first canonical rows.

Scanner snapshot persistence skips identical rows, including their unchanged
source revision and indicator values. Custom trend-line sweep retries enqueue only
snapshots lacking the requested completion marker, current algorithm, or current
source revision. A completed
calculation with no support line is complete and does not restart the sweep.

### Snapshot calculation pool (2026-09-28)

Moving WAL to NVMe cleared the storage stall, but the scanner still ran each 50-symbol snapshot
batch synchronously on the thread that serves HTTP scans, `/health` and the advisory-lock
leadership heartbeat (every 5 s, 3 s timeout). A daily unit reads full histories and computes VWAP,
S/R levels, zones and trend lines per symbol, so one unit could hold the event loop for seconds
during a re-seed.

- `services/scanner/src/snapshot-calculation.ts`: `calculateSnapshotMetrics`, the per-symbol step
  of `drainSnapshotQueue`, as a pure function of plain data (candles, venue, interval, extremes,
  the US-session flag, the complete-VWAP-history flag, the earnings time, and the registered trend
  line, zone and ProScript sets). Everything that needs the database is resolved by the drain first.
  Its output is byte-identical to the old inline loop, so `SCANNER_ALGO_VERSION` did not change.
- `snapshot-calculation-pool.ts` / `snapshot-calculation-worker.ts`: a `worker_threads` pool.
  Threads start on the first calculation, so taking leadership costs nothing. A thread that crashes
  is replaced on the next job, and a failed calculation rejects only its own job. Running plus queued
  jobs are capped at `snapshotConcurrency`, which is the most `mapConcurrent` ever has in flight.
- Size: `SCANNER_SNAPSHOT_CPU_WORKERS`, default 1, clamped to 1..`SCANNER_SNAPSHOT_CONCURRENCY`. One
  thread keeps the calculation on one core, as before, and frees the event loop. The Kubernetes
  worker pod is limited to one CPU and pins it to 1. Raise it on the VM only after checking `nproc`
  and the load from Postgres and the app slots.
- The drain keeps claims, revisions, candle reads, row writes and queue completion on the main
  thread. `SnapshotWorker.stop()` aborts the drain, closes the pool (terminating running
  calculations) and then waits for the drain, which releases unfinished claims with the note
  `released: snapshot worker stopped`. A leadership handover no longer waits for a long batch.
- `SnapshotWorker.loop` sleeps `SCANNER_SNAPSHOT_IDLE_POLL_MS` when every claimed series failed. A
  release clears the lease and the claim orders by `enqueued_at`, so a worker that fails every job
  would otherwise re-read the same 200 histories as fast as Postgres serves them.
- The image build runs one calculation through the compiled pool after `tsc`
  (`services/scanner/Dockerfile`), because a missing worker entry leaves `/health` and scans green
  while every snapshot job fails. The smoke check runs under `node --input-type=module -e`, and
  Node refuses to start a file worker under `--input-type`, so when the parent carries that flag
  the pool passes the other flags as an explicit `execArgv`. Otherwise it passes none and threads
  inherit the parent's flags: Node rejects V8 and per-process flags such as
  `--max-old-space-size` in an explicit list, so passing one always would fail every thread of a
  scanner started with a heap flag.
