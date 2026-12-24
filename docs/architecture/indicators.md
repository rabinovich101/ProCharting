# Indicators

How built-in and custom indicators are computed, drawn and screened: shared indicator math, VWAP,
MACD divergence, Moving Average Distance, ATR %, Supertrend, the scanner slope condition, Custom ProScript
indicators and their scanner signals, and the footprint, session volume profile and TPO chart styles.

## Ownership

- `app/procharts/lib/indicators.ts`: chart catalog (`INDICATOR_DEFINITIONS`) and series
  computation. Pure math lives in `packages/scanner-core/src/`, shared verbatim with
  `services/scanner` so a scanner hit is the event the chart draws. Its app re-exports (this file,
  `lib/scannerSlope.ts`, `scannerSupertrend.ts`, `scannerMacdPivotDivergence.ts`) are named, never
  `export *`, so `.mts` tests import them statically.
- `app/procharts/lib/strategy.ts` re-exports `packages/proscript/src/index.ts` with `export *`.
- Supertrend and MACD divergence have no parameters, so they are precomputed into the snapshot
  (`services/scanner/src/metrics.ts`): per scan they would fall under the traded-value-ordered
  candidate cap, which hides thin names. VWAP has a finite anchor set, so its anchor keys are
  precomputed (`services/scanner/src/snapshot-calculation.ts`) and bands built at evaluation time
  (`packages/scanner-core/src/query.ts`). Slope takes a lookback, so it is rebuilt per scan
  (`services/scanner/src/refine.ts`). See [scanner-engine.md](scanner-engine.md) and
  [scanner-fields.md](scanner-fields.md).

## VWAP

Follows TradingView's built-in `STD;VWAP` and its inputs (Pine v6 source in
`design/qa/2026-09-26-vwap/tv-vwap-builtin.pine`). One engine serves the chart and the scanner's
anchored keys and bands: `packages/scanner-core/src/vwap.ts` (runtime imports stay in the package).

### Engine

- Bars are dated in the exchange zone (no zone means UTC). An event anchor opens a period on the
  first bar whose close date reaches the next pending event; the first bar never opens an event
  period, and with no event dates VWAP never resets.
- Pine's literal arithmetic is load-bearing (`sumSquaredPriceVolume += price * price * volume`,
  band basis `(vwap + stdev * 1) - vwap`): other forms miss TradingView in the low bits.
- Calculation timeframe: only nesting pairs aggregate (`getCalculationTimeframeStatus`); 8h→12h
  and 1w→1M are refused because a chart bar would straddle two buckets. Buckets match how
  `app/api/stocks/_lib.ts` and market-data build bars. No lookahead (`lookahead_off`): a bucket's
  value sits on its last chart bar; the last chart bar shows its forming bucket.
- Offset is Pine's plot `offset`, clamped ±500. 1w/1M bars are keyed at period open, so event
  anchors date them by their close; that reset is not checked against TradingView.
- Hide on 1D or Above judges the calculation timeframe when one applies, else the chart's; the
  seven series come back empty so the legend shows blanks, not "No data".
- Settings are flat, independently optional `IndicatorSettings` fields because edits shallow-merge
  and a reset stores `{}`. `indicators.ts` imports only types from `vwap.ts` (no runtime cycle).
- Oracle: `tests/vwap-tradingview.test.mts` (`npm run test:vwap`) compares all seven columns with
  `===` against TradingView's NVDA 1D output for 13 settings combinations
  (`tests/fixtures/tradingview-vwap-nvda-1d.json`; Decade by behaviour only).

### Chart integration (`lib/indicators.ts`, `chart-workspace.tsx`)

- Seven lines at fixed indexes (`VWAP_PLOTS`). A disabled band keeps its index with `hidden: true`
  so alert sources and fills stay aligned; legend, Data window, autoscale and alerts skip hidden
  lines. Fills end on every empty bar (Pine `fillgaps` false), so a Timeframe that waits for
  closes leaves the bands unfilled (expected).
- VWAP Style rows persist (`indicator-settings-fields.tsx`); other indicators' row checkboxes stay
  dialog-local. The VWAP line keeps the legacy `color` slot; bands and fills use `plotColors`.
- The legend shows the anchor as input, so the default alert source id is `VWAP Session · VWAP`
  and another anchor changes the id. `getIndicatorLegendTitle` adds the calculation timeframe
  (`VWAP · 1W`) only when values come from it; one the chart can no longer build silently computes
  on chart bars under the plain title. Without a crosshair, legend, Data window and alerts read
  `candleIndex + plotOffset`; alerts compare each bar's price with the value computed on that bar,
  since Pine's `offset` only moves the plot.
- Not a singleton; the legacy `vwap-session` id still resolves. No extra warmup
  (`features/chart/lib/indicator-warmup.ts`): the first period opens at the first loaded bar and
  shifts as history pages in. Event dates are part of the pane series cache identity; zone and
  session open derive from the pane's symbol, which the candles check covers.
- Dialog: `features/chart/components/vwap-settings-inputs.tsx`; shell in
  [chart-controls.md](chart-controls.md#indicator-settings-dialog). Gallery:
  `design/gallery/components/dialogs.html#vwap-settings`.

### Corporate events for the event anchors

- `GET /api/stocks/events?symbol=` (`app/api/stocks/events/route.ts`): earnings, dividends and
  splits as dates in `VENUE_TIME_ZONE`, empty for non-stock venues. A failed list is named in
  `unavailable` and sent empty; 502 only when every list failed uncached. A partial or stale
  answer is `no-store`, so no shared cache serves an incomplete list. Rate-limited per IP.
- `app/api/stocks/stock-events.ts`: dividends and splits from Yahoo's chart API on daily bars; never
  `range=max`, which drops events, and no bars wider than a day, which merge them. A 404 dot key
  retries via `yahooDotSuffixAlternative` (`BRK.B` → `BRK-B`, `AAC.U` → `AAC-UN`; SEC: `AAC-U`).
- Earnings: SEC EDGAR `8-K` (not `8-K/A`) with item `2.02`, at most five archive pages, back to
  2004-08-23. Date is `reportDate` when items are only 2.02 and 9.01 and it is not after
  `filingDate`, else `filingDate`, because with other items `reportDate` is the earliest event in
  the filing. Acceptance time misdates filers and is not used.
- Each upstream's cache is fresh for 1 h (5 min after an archive-page failure, so an incomplete
  earnings list is not held for an hour) and served stale up to 7 days while failing.
- `SEC_EDGAR_USER_AGENT` (default `ProCharting/1.0`): production should set `<App name> <contact
  email>`; `data.sec.gov` and `efts.sec.gov`, the only SEC hosts called, accept the default. Set in
  `/etc/procharts/app.env` (VM) or `procharting-app-secrets` (Kubernetes).
- Client `features/chart/lib/use-vwap-event-dates.ts` asks only for `stocks` panes with a visible
  event-anchored VWAP, retries past the route's 60 s backoff and refreshes hourly so a new 8-K
  reaches an open chart. A partial answer is used at once but never replaces complete dates.

### Scanner VWAP filter

- Keys: `packages/scanner-core/src/vwap-snapshot.ts` reuses the engine's period helpers, so chart
  and scanner agree on every restart; source is (H + L + C)/3 only. Bare `VWAP` is the Session
  average from `calculateVwapValues` (`packages/scanner-core/src/indicators.ts`), not the engine,
  and resets on UTC days, not exchange days: it matches the chart's Session VWAP on US
  regular-session intraday bars but not where a session crosses UTC midnight. A Session chip
  without a Standard Deviation band reads only it, so engine changes do not reach it. `@` in
  anchored keys is not part of the column grammar (`parseTechnicalColumn`).
- `VWAPOK` is written on every row the writer ran on, so a scan tells "computed, out of reach" from
  "not rebuilt yet" (audited by `services/data-quality/src/scanner-audit.ts`).
- A value is written only when its period start is inside the tail or the tail is the whole history
  (`isCompleteVwapHistory`, set in `services/scanner/src/snapshot-worker.ts`). A tail is whole when
  it is everything stored back to the daily series' start (`isWholeStoredVwapHistory`) and the
  stored daily series reaches the listing's first bar by the lake's [listing inception
  marker](market-data-lake.md#listing-inception-marker), as for All-time high/low; older weekly or
  monthly trades disprove that. The first part holds for 1d always, for intraday never (provider
  retention), and for 1w/1M only when a short read also starts in the period of the first daily bar.
  A short read alone proves nothing: 1w/1M backfill in five-year windows. Daily rows carry
  `FROMLISTING` (`SCANNER_FROM_LISTING_KEY`): 1 when the daily series reaches inception, 0 when the
  lake has not proven it yet, -1 when it never can (a listing from before 1970). Other intervals
  carry none. VWAP readiness reads the `VWAPWAIT` marks below, not this key.
- Where the tail is everything stored but the daily series is not proven to reach inception
  (`markHistoryWaits`), the snapshot marks each bar whose anchor period opens at or before the
  tail's first bar: `VWAPWAIT` plus the anchor's suffix (`scannerVwapWaitKey`: `VWAPWAIT@Y`,
  `VWAPWAIT@10Y`, `VWAPWAIT@E`; Session's is the bare `VWAPWAIT`), in `values` for the latest bar
  and in `previous_values` for the bar before it. That is a daily row, or a 1w/1M row that passes
  `isWholeStoredVwapHistory`; never an intraday row or a 1w/1M read cut by its limit, which no
  lake history extends. A pre-1970 listing is marked too, since deeper history can still close
  its gap, unless the walk verified the provider has nothing before its first stored bar.
  Earnings waits only when its release is on or before the first bar; the bar before the report
  never waits.
- Earnings (stocks only) from `scanner_fundamentals.earnings_date`: only the latest release is
  known, so the report bar has no `[1]` value; a new release arrives with the next candle change.
- Every new `SCANNER_ALGO_VERSION` must join `SCANNER_ACCURATE_EXTREME_VERSIONS` and
  `SCANNER_ACCURATE_CANDLESTICK_VERSIONS` (`packages/scanner-core/src/version.ts`), or candlestick
  filters stop matching rebuilt rows. Anchored keys exist from `scanner-v12`, `FROMLISTING` and
  `VWAPWAIT` from `scanner-v14`.
- Query `line` is `vwap | upper | lower`, and `vwap` must stay first: a chip saved without a line
  takes the first entry. `parseScannerVwapOptions` rejects unknown keys, negative multipliers and
  Dividends/Splits; absent `vwapOptions` mean defaults, so old chips stay valid. A Session chip
  keeps the bare identity, with no `@` suffix; a VWAP target is the bare Session VWAP.
- Readiness (`services/scanner/src/scan.ts`): only a chip reading more than the bare `VWAP` key
  (another anchor, or a Standard Deviation band) checks `VWAPOK|<tf>`. Unmarked rows are counted
  in a candidate pass without those chips, or the "N of M being calculated" count reads zero.
  Interactive scans warn and mark coverage incomplete; strict scans refuse. A computed row
  (`VWAPOK` 1) is incomplete the same way when the value the chip reads is missing and its
  `VWAPWAIT` mark is set, or, for a cross, when the previous bar's value is missing and that bar's
  mark in `previous_values` is set (`awaitsListingHistory`): "Anchored VWAP values need daily
  history the lake does not hold yet for N of M candidates. Results are incomplete." The scan
  checks this on every timeframe; only 1d, 1w and 1M rows carry the marks. Any other computed row
  without a value gets one warning per chip ("VWAP <Anchor> <tf> has no value for N of M
  candidates: … The condition cannot match them."), never a refusal: a zero-volume period, a read
  limit, provider retention, no earnings date.
- Editor (`features/scanner/lib/scanner-vwap-editor.ts`): presets are worded from the price's side
  but stored as plot against price (Price above VWAP is `lt`); defaults are not stored. New filters
  seed from the active chart pane's first VWAP (`lib/chart-vwap-settings.ts`; Dividends/Splits
  fall back to Session). Gallery: `design/gallery/components/scanner-vwap-editor.html`.

### Known limitations

- No indicator-output Source; no tick/second timeframes or timeframes below the chart's.
- On the chart, Decade/Century assume complete daily history (the first loaded bar opens the
  period). In the scanner, a period opening before a series' first stored bar has a value only when
  the lake's reader contract proves the daily series starts at the listing: its inception marker,
  and no weekly or monthly trade before that bar. Non-US indices (^N225, ^HSI) use New York dates.
- SEC dates are wrong or missing for non-quarterly 2.02 filers, bad `reportDate` filers, 6-K
  issuers, pre-2004-08-23 releases, and frequent filers (five pages ≈ 18 months).
- Scanner Source is fixed and lacks Dividends/Splits (no such history in the lake). A short
  intraday load leaves the first anchored period partial.

## MACD Divergence

`macd-divergence` (`lib/indicators.ts`) is the only MACD divergence indicator, with BUY/SELL
signals in its own pane (one indicator belongs to one pane). Divergence is measured on the MACD
line, not the histogram, so the connector lands on the plotted line. It follows TradingView's
Divergence Indicator with Pine `pivothigh`/`pivotlow` tie rules; hidden divergence is deliberately
not detected. Tests: `tests/indicators.test.mts`, `tests/e2e/macd-divergence.spec.ts`. The scanner
field `macdDivergence` reads the precomputed key `MPD[|timeframe]` (`macd-pivot-divergence.ts`);
`tests/scanner-macd-pivot-divergence.test.mts` asserts its constants match the chart defaults and
that it agrees bar by bar with the indicator's signals, which makes a scanner hit the badge the
chart paints. Only the non-repainting `confirmedIndex` bar reports a signal, so "Buy signal now"
is literal; if both confirm on one bar the later pivot wins. Chip: `tests/e2e/scanner.spec.ts`.

## EMA 20/50/100/200

The `ema-ribbon` price overlay runs `exponentialMovingAverageValues` independently for
each length on the same source, initially close. Each line starts with the average of
its first complete window. The legend shows the current lengths separated by slashes.
The existing `ma-ribbon` shares the four-line layout and uses simple averages.

## Moving Average Distance

`ma-distance` (`lib/indicators.ts`) plots in its own pane how far the source is from its moving
average, in percent: `(source - MA) / MA * 100`, one value per bar of the pane's timeframe.
Defaults are Length 20, Source close, MA type SMA. A zero average plots a gap; PPO plots 0 there.

- The MA type is the `smoothingType` key (RMA, SMA, EMA, WMA through `smoothedAverageBy`), shared
  with ATR. The dialog labels it per formula through `getIndicatorSettingLabel`: `MA type` here,
  `Smoothing` for ATR.
- `oscillatorMaType` stays EMA/SMA. `calculateMovingAverageValues` reads anything but `'SMA'` as
  EMA, and PPO and Envelope read anything but `'EMA'` as SMA, so a third value would silently
  change RSI, MACD, MACD Divergence, PPO and Envelope.
- Series compute on `pane.candles`, so on Heikin Ashi the distance uses real closes, and on Renko,
  Line break, Kagi, Point & figure and Range the pane stays on time bars, as every oscillator does.
- Values print without a `%` suffix, like ROC and PPO: `formatIndicatorNumber` has no unit.

Tests: `tests/indicators.test.mts`, `tests/e2e/ma-distance.spec.ts`.

## ATR %

`atr-percent` (`lib/indicators.ts`) is a main-chart indicator that shows one value in the legend:
the ATR as a percent of the close, `ATR / close * 100`, computed per bar of the pane's timeframe.
The legend shows the hovered bar's value, and the last candle's with no crosshair. It opens no pane
and draws nothing. Defaults are Length 14, Smoothing RMA, the same as the ATR indicator; with them the
value equals the scanner's `ATR %` column (`ATR / price * 100`, `services/scanner/src/metrics.ts`).
A zero close plots a gap.

- The ATR is the ATR indicator's own expression: `smoothedAverageBy(trueRangeValues, period,
  smoothingType)`, so Smoothing offers RMA, SMA, EMA and WMA and is labelled `Smoothing`.
- Series compute on `pane.candles`, so the true range and the close come from the real bars on
  every chart type.
- The line is `hidden` with `legendOnly` (`IndicatorLineSeries`, `packages/scanner-core`):
  `hidden` keeps it out of drawing, the price-scale range, the magnet and alert sources;
  `legendOnly` lets the legend and data window still show its value. A percent on the price scale
  would flatten the candles.
- The value prints with a `%` sign (`1.02%`): the line's `valueSuffix: '%'` reaches the legend
  and data window through `IndicatorLegendValue.suffix`. No `%` is printed when there is no value.

Tests: `tests/indicators.test.mts`, `tests/e2e/atr-percent.spec.ts`.

## Persons Market Catcher and Person's Pivot Study

John L. Person's thinkorswim studies `PMC` and `PPS` (`pmc`, `pps` in `lib/indicators.ts`; math in
`packages/scanner-core/src/persons-studies.ts`). thinkorswim protects both sources and documents
no inputs, so every rule here was fitted to its output: the user's SKHY 1D chart of 2026-10-21
(frozen with SPY in `tests/fixtures/thinkorswim-persons-skhy-1d.json`) and, for PMC, the GOOG
example on thinkorswim's PMC reference page. A "PPC" by Person does not exist; the request meant
PPS.

**PMC** (oscillator pane):

- Diff = `100 * (C / C[20] - 1) - 100 * (SPY / SPY[20] - 1)`; DiffMA = an EMA(7) of Diff
  (smoothing 2/8). Over SKHY's 52 plotted bars (21-72) the Diff fits the screenshot's pixels to
  0.5.
- The benchmark is SPY, `PMC_BENCHMARK_SYMBOL`, not the S&P 500 index. Fed thinkorswim's own last
  Diff, SPY reproduces its DiffMA to four decimals (-21.66027 against -21.6603); `^GSPC` gives
  -21.678. thinkorswim has no input for it, and the app adds none.
- The average is thinkorswim's `ExpAverage`, seeded on the first Diff, not the repo's SMA-seeded
  EMA. Neither plot is drawn on that seed bar: thinkorswim's SKHY Diff starts on bar 21, though
  bar 20 already has one.
- Histogram stage against DiffMA, not against the previous bar: above zero and >= DiffMA
  outperforming (cyan), above zero below it weakening (blue), below zero and <= DiffMA lagging
  (red), otherwise improving (magenta). DiffMA is yellow when above its previous value, else blue,
  and the segment into each point takes that point's colour (`joinColorChanges`). Both rules
  match every bar of the screenshot (52 stages, 51 segments).
- `IndicatorSeriesContext.benchmarkCandles` carries SPY at the pane's timeframe, fetched by
  `features/chart/lib/use-benchmark-candles.ts` only for panes with a visible PMC. It pages back
  to the pane's oldest bar and keeps loaded pages while history backfills, so PMC never blanks.
  The tail refreshes as soon as the pane has a bar newer than SPY's newest (an intraday live bar
  would otherwise read nothing until the next poll), and every 60s for SPY's forming bar. A tail
  page that does not reach the held bars restarts the series from it. The pane series cache keys
  on it. In replay the workspace drops SPY bars not closed by the replay cutoff, so a forming
  cursor bar shows a gap instead of SPY's settled close.
- Alignment (`alignBenchmarkCloses`): daily, weekly and monthly bars match the period each
  provider key names, not the raw UTC date: SPY days are keyed 13:30Z/14:30Z, crypto 00:00Z, Yahoo
  FX at London midnight (23:00Z the evening before under BST), Tokyo weeks Sunday 15:00Z, Tokyo
  months the previous month's last day 15:00Z. Keys shifted 6h (days) or 12h (weeks, months) land
  on their period's UTC day. Shorter bars take the newest SPY bar opened after the previous chart
  bar. A chart bar with no SPY bar is a gap in Diff, and DiffMA resumes after it. Without SPY bars,
  or when none aligns, the pane shows No data.

**PPS** (price pane):

- slowAvg = SMA(close, 7), cyan; fastAvg = SMA((H + L + C) / 3, 4), gold. Both start on bar 6,
  where the slower first exists, as on thinkorswim. Legend values match (144.58, 141.15).
- Signals: thinkorswim publishes no rule and the forum replicas (Mobius, apdusp, the Gann HiLo
  approximation) do not reproduce it. The rule shipped: a close above SMA(high, slow length)
  turns the study bullish, a close below SMA(low, fast length) turns it bearish, anything between
  keeps the side; an arrow marks each turn. It reproduces all 11 SKHY arrows and is the only one of
  2,400 rules built from the study's two lengths that does (the runner-up, 7/7, scores 10). One
  chart cannot prove it; a second thinkorswim chart is the open check.
- A close within 1e-10 of a band is a tie. The averages are running sums whose last bits depend on
  where the loaded history starts, so an exact comparison printed arrows in flat O=H=L=C runs that
  appeared or vanished as the chart backfilled.
- BuySignal sits at the bar's low and SellSignal at its high: thinkorswim's price-axis bubbles
  read 182.68 and 191.84, the low and high of its last two arrow bars. The markers are the new
  `arrowUp` / `arrowDown` shapes (shaft and head).

Tests: `tests/persons-studies.test.mts` (in `test:indicators`), `tests/indicator-plot-styles.test.mts`,
`tests/e2e/persons-studies.spec.ts`.

## Supertrend

Pine v6 `ta.supertrend` bar for bar (`calculateSupertrendSeries`), with Pine's direction (`+1`
down, `-1` up); only Supertrend takes Pine's input bounds. A hidden `Body Middle` line is only the
fill boundary. No alert conditions are registered. Scanner field `supertrend`
(`packages/scanner-core/src/supertrend.ts`): ATR 10, factor 3, direction normalized (Pine `-1` →
`up`). `trendAge` 1-100 counts the current bar (1 is the first candle after a flip); with no age
any established trend matches. `allTimeframes: true` (no timeframe or age) needs the direction on
all ten timeframes, and missing data fails. Identity excludes direction and age, so editing
replaces the condition. An unobserved flip stores sentinel `101`, shown `100+` and never matching
an exact age; MCP rows send the string `100+`. Its synthetic table columns (`lib/scannerTable.ts`)
need a matching validated filter.

## Slope (scanner)

An SMA or EMA filter can compare the average now against itself `slopeLookback` daily bars back
(max `SCANNER_MAX_SLOPE_LOOKBACK`, 400), stacked on the chip's condition or alone, with the chart's
SMA/EMA functions (`packages/scanner-core/src/slope.ts`). Rebuilt per scan from lake candles,
most-traded first under a time budget; truncation warns and marks coverage incomplete.
`lib/mcp/scanner-schema.ts` documents `slopeLookback`. Test: `tests/scanner-slope.test.mts`.

## Custom ProScript Indicators

- Workflow: the chart's Indicators picker. `Publish indicator` (signed in) opens
  `features/indicators/components/IndicatorEditorDialog.tsx` (ProScript v1 or Python Beta), which
  validates before publishing; the pencil on the reader's own row reopens it as `Edit indicator` /
  `Save changes` in the authored dialect. Catalog GET is public; the picker is account-gated.
- Language: one `indicator "Name"`, the only thing that names a study (the editor footer's echo,
  `features/indicators/indicatorName.ts`, is display only), optional `overlay`, and up to five
  `plot` and five `plotshape` statements, at least one. Indicator and strategy programs share one
  runtime, so a runtime change affects both; their compilers reject each other's statements. No
  `eval`: no JavaScript, DOM, network, storage, clock, randomness or app state.
- A line draws only between adjacent finite points, so signals need `plotshape` markers, placed on
  bars where the shape series is finite and non-zero (the truthiness rule order rules use).
- An internal `proscript` definition (not in `INDICATOR_DEFINITIONS`); `getIndicatorPane` is the
  shared placement boundary. Each instance stores an immutable script id, title, source and pane,
  is recompiled against the pane's candles and is carried in saved layouts; a failed evaluation
  yields no data. The browser key `procharting.proscript.indicators.v1` is neither read nor
  written, and local-only scripts are never auto-published (that would disclose data made under a
  local-only contract). Not supported: moderating others' studies, Pine import, alerts,
  optimization, live execution.
- Storage: `public.proscript_indicators` (`005_proscript_indicators.sql`;
  `033_proscript_indicators_authoring.sql` adds `language`, `authored_source`, `updated_at`), `anon`
  and `authenticated` access revoked, so `GET /api/indicators` reads the newest 100 with the
  service role. `POST` checks the bearer, recompiles and derives title, pane and schema version
  itself (`app/api/indicators/_lib.ts`). A source hash blocks duplicates; 50 per account. The
  client recompiles and skips bad records.
- `PATCH /api/indicators/[id]` edits in place, because the row is the library entry everyone reads,
  and maps a source-hash collision to 409. `DELETE` is a hard delete
  (`034_proscript_indicators_delete.sql` grants `delete`, never `truncate`), because a soft-deleted
  row would keep its hash blocking republication. `authorizeOwnerWrite()` runs before compiling, so
  a non-owner never gets a compile: 404 for a malformed id or missing row, 403 for another
  account's row (its code comment claims the same answer for both). `creator_user_id` never leaves
  the server; `GET` marks rows `mine`.
- The picker shows owner controls only on `mine` rows, and the routes check again, because a hidden
  control is not a guard. Edits and deletes reach only the editor's own active instances.

## Community indicator signals and strategies in the scanner

`proscriptSignal` (UI: **Strategy signal**) screens a published study's `plotshape` markers. The
study id rides on the filter because `ScannerFilterField` is a compile-time union.

- Registry, not refine, because refine favours liquid names, where such setups rarely fire.
  `public.scanner_proscript_signals` (migration 035) lists the studies `runScan` registered
  (`services/scanner/src/proscript-signals.ts`); the refresh worker writes their keys to
  `scanner_metrics.values`, with `PSOK2@` on every completed series. Bounds mirror the auto trend
  line registry (seven-day idle TTL, claim-based sweep), but `SCANNER_PROSCRIPT_MAX_SETS` is 8, not
  4, because a study costs about a seventh of a trend-line geometry. No `SCANNER_ALGO_VERSION`
  bump: the sweep re-queues from `scanner_metrics` with no `algo_version` predicate.
- A bar-time value serves any typed window. Daily and weekly signals use the inclusive interval
  from the scan timestamp minus N times 24 hours through that timestamp. Each service scan and
  app executor captures its clock once before asynchronous work; every shared filtering pass
  receives it. The row's daily `asOf` only bounds which signals its snapshot could have observed.
  Invalid timestamps and signals after the scan time or row timestamp cannot match. The internal
  clock is not a request field. Cached rows are filtered again, so signal expiry needs no snapshot
  rebuild or date-dependent cache key.
- Deletion cascades, so nothing refreshes the study's keys; `ScannerClient` drops only that chip,
  since `isScannerFilterState` rejects a whole saved set over one bad filter. `query.ts` checks id
  shape only: it is pure and shared with `services/scanner`, so it cannot ask whether a row exists.
- Keys carry a source-hash prefix (`lib/sharedIndicators.ts`); registration rewrites the hash and
  clears `swept_at`, so an edited study reads as calculating until it is recomputed.
- `triangle_up` is buy, `triangle_down` sell; same-side markers merge to the latest. The worker
  runs the published source once on its latest 1,500 bars with the chart's indicator runtime.
  It preserves every emitted marker, including the source's own warm-up behavior. Dropping bars
  and intersecting a second run changes SMA readiness and recursive ATR seeds, rejecting valid
  signals. Matching a chart therefore requires the same source, candle history, and timeframe;
  a longer chart history can produce different recursive indicator values.
- `PSOK2@` versions signal calculation separately from the source hash. Legacy `PSOK@` rows stay
  pending until the existing missing-readiness sweep recomputes the requested study/interval.
  This avoids rebuilding unrelated metric families. The normal sweep retry can defer a repeat
  claim for up to five minutes; `/coverage` counts legacy readiness as missing.
- 1D and 1W only (`SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES`) rather than intervals that match nobody: a
  50/150 average study needs about 15 years of monthly bars. `/coverage` reports `indicatorSignals`.
- `features/scanner/lib/scanner-strategies.ts` offers only studies that can fire. `applyPreset`
  (`ScannerClient.tsx`) must read `signalIndicatorsRef`, not its closure, or a preset picked
  mid-load keeps a deleted study's chip.

The published `Boris Roitbreg 50/150` study is authored in Python and stored as ProScript. Its buy
state requires SMA50 >= SMA150, SMA150 > its 30-bar SMA, highest close over 15 bars >= 1.3 times
the lowest low over 40 bars, ATR20 / ATR100 <= 0.9, and close >= SMA150. A buy marker occurs when
that conjunction crosses from false to true; a sell marker occurs when close crosses below
0.9 times SMA150. These are independent indicator events, not a position ledger. A recent buy
does not establish that the setup still holds or that a later sell has not occurred. Signal age
uses the current scan time, so an inactive symbol cannot keep an old event inside a recent window.
This does not determine listing status. Separately, every scan leaves out a row whose last bar is
more than 14 days before the snapshot's session
([scanner-engine.md](scanner-engine.md#inactive-listings)).

## Volume footprint, session volume profile and TPO

Chart styles painted on the main price canvas (`chart-workspace.tsx`).

- `volume-footprint` (`lib/volumeFootprint.ts`): a heuristic buy/sell split per price row,
  calibrated to exact totals when Binance `takerBuyVolume` is present. Not a bid/ask feed.
- `session-volume-profile` (`lib/sessionVolumeProfile.ts`): one profile per exchange-local day. A
  bar's volume is all up when it closed at or above its open (TradingView's rule), not taker-buy
  calibrated, which would diverge from TradingView and make Binance unlike every venue without
  aggressor volume. `4h`-`1d` panes profile hourly bars (`use-session-volume-profile-sources.ts`),
  as TradingView does from 241 minutes up, for at most 250 sessions (TradingView's ~6,000-row cap).
  Colours are TradingView's factory defaults, not the customised reference chart's. Unavailable at
  `1w`/`1M`; a restored layout draws candles there and keeps the selection for `1d`. Not in
  `NON_STANDARD_CHART_STYLES`, so price indicators overlay it. Tests:
  `tests/session-volume-profile.test.mts` (pinned to a TradingView render) and
  `tests/e2e/session-volume-profile.spec.ts`.
- `time-price-opportunity` (`lib/timePriceOpportunity.ts`): candle-based, not tick-level data.
