# Indicators

How built-in and custom indicators are computed, drawn and screened: shared indicator math, VWAP,
MACD divergence, Supertrend, the scanner slope condition, Custom ProScript indicators and their
scanner signals, and the footprint, session volume profile and TPO chart styles.

## Ownership

- `app/procharts/lib/indicators.ts`: chart catalog (`INDICATOR_DEFINITIONS`) and series
  computation. Pure math lives in `packages/scanner-core/src/` (`indicators.ts`, `vwap.ts`,
  `supertrend.ts`, `macd-pivot-divergence.ts`, `slope.ts`), shared verbatim with `services/scanner`
  so a scanner hit is the event the chart draws. The scanner-core re-exports (`lib/indicators.ts`,
  `lib/scannerSlope.ts`, `scannerSupertrend.ts`, `scannerMacdPivotDivergence.ts`) are named, never
  `export *`, so `.mts` tests import them statically.
- `app/procharts/lib/strategy.ts` re-exports the ProScript runtime from
  `packages/proscript/src/index.ts` with `export *`.
- Supertrend and MACD divergence have no parameters and are precomputed into the snapshot
  (`services/scanner/src/metrics.ts`), so they reach the whole universe; per scan they would fall
  under the traded-value-ordered candidate cap, which hides thin names. VWAP has a finite anchor
  set: the anchor keys are precomputed (`services/scanner/src/snapshot-calculation.ts`) and bands
  are built at evaluation time (`calculateVwapBand`, called from
  `packages/scanner-core/src/query.ts`). Slope has a lookback parameter and is rebuilt per scan in
  `services/scanner/src/refine.ts`. See [scanner-engine.md](scanner-engine.md) and
  [scanner-fields.md](scanner-fields.md).

## VWAP

Follows TradingView's built-in `STD;VWAP` (Pine v6 source in
`design/qa/2026-09-26-vwap/tv-vwap-builtin.pine`): Hide on 1D or Above, Anchor Period (Session,
Week, Month, Quarter, Year, Decade, Century, Earnings, Dividends, Splits), Source, Offset, Bands
Calculation Mode, three bands, Timeframe, Wait for timeframe closes. One engine,
`packages/scanner-core/src/vwap.ts` (no runtime imports outside the package), serves the chart and
the `/scanner` VWAP filter's anchored keys and bands; the bare Session `VWAP` key is built outside
it (see Scanner VWAP filter).

### Engine

- **Exchange-time anchors.** `resolveExchangeDays` dates bars in the exchange zone (one cached
  `Intl.DateTimeFormat` per zone, offset cached per 15-minute bucket; UTC skips Intl; no zone means
  UTC). `getCalendarPeriodKey`: Session by day, Week by its Monday, Month/Quarter/Year by calendar.
  `markPeriodStarts` is Pine's `isNewPeriod`: the first bar opens a calendar period; Decade/Century
  reset when the year enters a multiple of 10/100; an event anchor opens a period on the first bar
  whose close date reaches the next pending event (several events between two bars open one). The
  first bar never opens an event period; with no event dates VWAP never resets.
- **Pine's literal arithmetic is load-bearing** (other forms miss TradingView in the low bits):
  `sumSquaredPriceVolume += price * price * volume`; band basis `(vwap + stdev * 1) - vwap`
  (Standard Deviation) or `vwap * 0.01` (Percentage), then `vwap ± basis * multiplier`
  (`calculateVwapBand`).
- **Calculation timeframe.** `getCalculationTimeframeStatus` returns `chart`, `available`,
  `not-above-chart`, `not-nesting` or `unsupported`. Only nesting pairs aggregate (intraday target a
  whole multiple of the chart's length, a day divisible by it, 1d builds 1w and 1M); 8h→12h and
  1w→1M are refused because a chart bar would straddle two buckets. `aggregateTimeframeCandles`
  takes `CandleBucketRule { timeZone, sessionOpenMinutes }`: crypto UTC floors; US stocks 1h from
  09:30 and 4h-12h as UTC floors of that hour, as `app/api/stocks/_lib.ts` and market-data build
  bars. Native 4h/8h chart bars are floored directly.
- **No lookahead.** `mapTimeframeSeries` is `request.security` with `lookahead_off`: a bucket's
  value sits on its last chart bar; earlier bars are empty (Wait on) or hold the previous bucket
  (Wait off). The last chart bar shows its own forming bucket (no exchange calendar).
- **Offset.** `shiftSeries` is Pine's plot `offset`: positive shifts right and grows the series,
  negative shifts left leaving the last bars empty; clamped ±500 (`VWAP_MAX_PLOT_OFFSET`).
- **Hide on 1D or Above** judges the calculation timeframe when one applies, else the chart's; the
  seven series come back empty so the legend shows blanks, not "No data".
- **1w/1M close dates.** Native bars are keyed at period open; for event anchors
  `resolveBarCloseDays` gives a weekly bar its Friday and a monthly bar its last weekday
  (`VwapBarPeriod`), so a release restarts the bar holding it. Aggregated buckets carry
  `bucketCloseDays`. This reset is not checked against TradingView (oracle has Earnings on 1D only).
- `vwap-snapshot.ts` reuses `calculateAnchoredVwap`, `getCalendarPeriodKey`, `markPeriodStarts`,
  `resolveBarCloseDays` and `resolveExchangeDays`, so chart and scanner agree on every restart.
- **Settings** are flat, independently optional `IndicatorSettings` fields (`vwapAnchor`,
  `vwapBandsMode`, `isVwapBand{1,2,3}Enabled`, `vwapBand{1,2,3}Multiplier`, `plotOffset`,
  `calculationTimeframe`, `shouldWaitForTimeframeCloses`, `isHiddenOnDailyPlus`, `plotColors`)
  because edits shallow-merge and a reset stores `{}`. `resolveVwapSettings` fills and sanitises
  from `VWAP_DEFAULT_SETTINGS`. `IndicatorComputedSeries` carries `plotOffset`. `hlcc4`
  ((H + L + C + C)/4) is an `IndicatorSource` for every indicator. `indicators.ts` imports only
  types from `vwap.ts` (`vwap.ts` imports runtime helpers from `indicators.ts`), so the import
  cycle disappears at runtime.
- **Oracle.** `tests/fixtures/tradingview-vwap-nvda-1d.json` holds TradingView's output on NVDA 1D
  for 13 settings combinations; `tests/vwap-tradingview.test.mts` (`npm run test:vwap`) compares all
  seven columns with `===` (Decade by behaviour only), plus calendar, DST, bucket-rule, nesting,
  offset and close-date cases.

### Chart integration (`lib/indicators.ts`, `chart-workspace.tsx`)

- `VWAP_PLOTS`: seven lines at fixed indexes (VWAP, Upper/Lower Band #1-#3); `VWAP_FILLS`: three. A
  disabled band keeps its index with `hidden: true` so alert sources and fills stay aligned; legend,
  Data window, line probe, autoscale and alerts skip hidden lines. A fill is dropped with its band
  or when its own Style checkbox is cleared.
- Lines join across empty bars (`connectNulls` unless the style ends in `-breaks`);
  `drawIndicatorFills` ends a fill on every empty bar (Pine `fillgaps` false). With a Timeframe that
  waits for closes only bucket-close bars hold values, so the bands have no fill (expected).
- `getVwapPlotColor`: the VWAP line keeps the legacy `color` slot; bands and fills read
  `plotColors[key]` (TradingView defaults; fills, including a new hue, at 5%). Style rows persist
  in `lineVisibility`, `lineStyles`, `linePriceLines` (`hasPersistedPlotStyles`,
  `indicator-settings-fields.tsx`); other indicators' row checkboxes stay dialog-local. The Style
  tab lists only enabled bands.
- Legend: title `VWAP`, anchor as input (`getIndicatorLegendSuffix`), so the default alert source
  id is `VWAP Session · VWAP`; another anchor changes the id. `getIndicatorLegendTitle` appends the
  calculation timeframe (`VWAP · 1W`) only when values come from it (status `available`, or the
  chart's own timeframe chosen); one the chart can no longer build computes on chart bars under the
  plain title. The pane legend passes the pane's timeframe, Object tree and Data window the active.
- Without a crosshair, legend, Data window and alerts read `getIndicatorComputedValueIndex`
  (`candleIndex + plotOffset`); a hovered bar shows the value drawn on it (`getPaneLegendSnapshot`
  `isHoveringBar`). Alerts compare each bar's price with the value computed on that bar, since
  Pine's plot `offset` only moves the plot.
- Not a singleton; the legacy `vwap-session` id still resolves. No extra warmup
  (`getIndicatorsWarmupBars`, `features/chart/lib/indicator-warmup.ts`): the first period opens at
  the first loaded bar and shifts as history pages in.
- `IndicatorSeriesContext` carries `timeZone` (`getSymbolExchangeTimeZone`), `sessionOpenMinutes`
  (`getSymbolSessionOpenMinutes`: 570 for stocks and indices; none for forex, commodities and
  bonds, whose trading day opens the evening before) and `vwapEventDates`. The event dates are
  part of the pane series cache identity; zone and session derive from the pane's symbol, which the
  candles check covers.
- Dialog: `features/chart/components/vwap-settings-inputs.tsx` (TradingView order and wording; a
  third 24px column of info buttons, `settings-info-tip.tsx`, a fixed-layer tooltip re-placed on
  scroll and resize). Unavailable timeframes sit under an `optgroup` naming the reason, and the
  chart's own timeframe stays selectable. The dialog shell and backdrop are in
  [chart-controls.md](chart-controls.md#indicator-settings-dialog). Gallery:
  `design/gallery/components/dialogs.html#vwap-settings`.

### Corporate events for the event anchors

- `GET /api/stocks/events?symbol=` (`app/api/stocks/events/route.ts`): `{ symbol, timeZone,
  earnings, dividends, splits, unavailable? }`, ascending unique `YYYY-MM-DD` in `VENUE_TIME_ZONE`.
  Takes `STOCK:NVDA` or a bare Yahoo ticker; non-stock venues get empty lists. 400 for a bad symbol,
  502 only when every list failed uncached. `admitAnonymousRequest` group `stock-events`, 100/min
  per IP; an unknown address is admitted. A list that failed is named in `unavailable` and sent
  empty. A partial or stale answer is `no-store`; a fresh one gets `s-maxage` = remaining freshness,
  `stale-while-revalidate=60`.
- `app/api/stocks/stock-events.ts` (`server-only`): dividends and splits from Yahoo's chart API on
  daily bars from 1900-01-01 (`events=div,splits`); never `range=max`, which drops events, and no
  bars wider than a day, which merge them. Each entry's `date` is read, not the map key. A 404 dot
  key retries via `yahooDotSuffixAlternative` (`app/api/stocks/_lib.ts`; `BRK.B` → `BRK-B`, `AAC.U`
  → `AAC-UN`); the SEC lookup uses the hyphen form (`BRK-B`, `AAC-U`).
- Earnings: SEC EDGAR form `8-K` (not `8-K/A`) with item `2.02`. CIK by exact ticker from
  `efts.sec.gov/LATEST/search-index`; filings from `data.sec.gov/submissions` plus at most five
  archive pages back to 2004-08-23, when Item 2.02 took effect. Date is `reportDate` when items are
  only 2.02 and 9.01 and it is not after `filingDate`, else `filingDate`, because with other items
  `reportDate` is the earliest event in the filing and may be unrelated to the release. Acceptance
  time misdates filers and is not used. Future events are skipped.
- Cache per upstream: in-process map over `redisJsonCache` (`CACHE_VERSION` `v2`), shared in-flight.
  Fresh 1 h (`STOCK_EVENTS_FRESH_MS`; 5 min after an archive-page failure), stale up to 7 days while
  failing, failed upstream left alone 60 s. SEC calls are spaced 150 ms per process; a call that
  would wait over 15 s for its slot fails (`SEC_MAX_QUEUE_WAIT_MS`); request timeout 10 s.
- `SEC_EDGAR_USER_AGENT` (default `ProCharting/1.0`): production should set `<App name> <contact
  email>`; `data.sec.gov` and `efts.sec.gov`, the only SEC hosts called, accept the default. Set in
  `/etc/procharts/app.env` (VM) or `procharting-app-secrets` (Kubernetes).
- Client `features/chart/lib/use-vwap-event-dates.ts`: asked only for `stocks` panes with a visible
  event-anchored VWAP. `syncVwapEventDates` keeps `complete` and `latest` per symbol; failures and
  partials retry at 90 s (past the route's 60 s backoff), 3, 6, 12 min; complete answers refresh
  hourly (`VWAP_EVENT_DATES_REFRESH_MS`) so an 8-K filed after the chart opened still reaches it. A
  partial is used at once but never replaces complete dates; unchanged dates keep their object so
  panes do not recompute; a request cancelled by a change of the requested set is re-sent at once.

### Scanner VWAP filter

- **Keys** (`packages/scanner-core/src/vwap-snapshot.ts`, run on the snapshot tail), source
  (H + L + C)/3 only. Bare `VWAP` is the Session average, built by `calculateVwapValues`
  (`packages/scanner-core/src/indicators.ts`, UTC-day sessions, called from `computeSeriesMetrics`),
  not by the `vwap.ts` engine; a Session chip without a Standard Deviation band reads only this key,
  so engine changes do not reach it. The writer adds `VWAP.sd`, `VWAP@<W|M|Q|Y|10Y|100Y|E>` and
  `VWAP.sd@<…>`, each with `[1]`. Bands are built at evaluation time by `calculateVwapBand`. `|`
  and `[` belong to the column grammar (`parseTechnicalColumn`), `@` does not. On regular-session
  intraday bars the UTC day is the New York session. `VWAPOK` is written on every row the writer
  ran on, whether or not any anchor was reachable, so a scan tells "computed, out of reach" from
  "not rebuilt yet" (checked by `services/data-quality/src/scanner-audit.ts`).
- **Honest absence.** A value is written only when its period start is inside the tail (index ≥ 1)
  or the tail is the whole history, per bar. `isCompleteVwapHistory`
  (`services/scanner/src/snapshot-worker.ts`): 1d yes (the stored daily series is taken as the
  listing's history, as All-time high/low take it); intraday never (provider retention); 1w/1M only
  when the read was short and its first bar's New York week or month is the period of the symbol's
  first daily bar (`selectFirstDailyCandleTimes` in `db.ts`, one primary-key probe per symbol, 1w/1M
  batches only). The test is "same period", not "precedes", because the daily series is not always
  the whole history either. A short read alone proves nothing: 1w/1M backfill in five-year windows.
- **Earnings** from `scanner_fundamentals.earnings_date` (`selectLatestEarningsTimes`, once per
  batch), stocks only. The report bar is the first whose close date reaches the release's New York
  date. Only the latest release is known, so the report bar omits its previous-bar value. A new
  release reaches the snapshot on the symbol's next candle change.
- **Version.** The anchored keys exist on rows from `scanner-v12` on
  (`packages/scanner-core/src/version.ts`). Every new `SCANNER_ALGO_VERSION` must join
  `SCANNER_ACCURATE_EXTREME_VERSIONS` and `SCANNER_ACCURATE_CANDLESTICK_VERSIONS`, or candlestick
  filters stop matching rebuilt rows.
- **Query.** `vwapOptions { anchor, bandsMode, bandMultiplier }` and `line` `vwap | upper | lower`.
  `vwap` must stay first: a chip saved without a line takes the first entry and screens the average.
  `parseScannerVwapOptions` rejects unknown keys, negatives and Dividends/Splits
  (`SCANNER_VWAP_ANCHORS`); absent options mean defaults, so old chips stay valid. Identity:
  `VWAP@Y`, bands `upper@stdev*2`; a Session chip keeps the bare identity, with no `@` suffix. The
  deviation column is requested only for a Standard Deviation band. A VWAP target is the bare
  Session VWAP.
- **Readiness** (`services/scanner/src/scan.ts`). New-key filters also load `VWAPOK|<tf>`
  (`scannerVwapReadyColumn`; null, skipping the check, when the chip reads only the bare `VWAP` key:
  Session anchor, no Standard Deviation band). Unmarked rows are counted in a candidate pass
  without those chips: with them in, the waiting rows are the ones filtered away and the "N of M
  being calculated" count reads zero. Interactive scans warn and mark coverage incomplete, strict
  scans refuse. A computed row without a value gets one permanent warning per chip (Earnings on
  indices its own). MCP `scan_market` passes `vwapOptions` through.
- **Editor** (`features/scanner/lib/scanner-vwap-editor.ts`,
  `features/scanner/components/ScannerClient.tsx`): eight presets worded from the price's side,
  stored as plot against price (Price above VWAP is `lt`, Price crosses up VWAP is `crossesDown`),
  then Manual setup with a Plot select. Anchor Period shows Dividends and Splits disabled and
  Earnings only while stocks are selected; Source is stated as (H + L + C)/3, not offered; Bands
  Multiplier dimmed while Plot is VWAP; a Defaults/Custom badge and Reset defaults; chips read
  `VWAP Year upper ×2 1D below price`; defaults are not stored. New filters seed from the
  active pane's first VWAP in the browser's layout cache (`readChartVwapOptions`,
  `lib/chart-vwap-settings.ts`; Dividends/Splits fall back to Session). Gallery:
  `design/gallery/components/scanner-vwap-editor.html`.

### Known limitations

- No indicator-output Source; no tick/second timeframes or timeframes below the chart's.
- Decade/Century assume complete daily history. Non-US indices (^N225, ^HSI) use New York dates.
- SEC dates are wrong or missing for non-quarterly 2.02 filers, bad `reportDate` filers, 6-K
  issuers, pre-2004-08-23 releases, and frequent filers (five pages ≈ 18 months).
- Scanner Source is fixed and lacks Dividends/Splits (no such history in the lake). A short
  intraday load leaves the first anchored period partial.

## MACD Divergence

`macd-divergence` (`lib/indicators.ts`) is the only MACD divergence indicator: its own pane, the
MACD/signal/histogram triple, BUY/SELL signals. Signals print in its own pane because one
indicator belongs to exactly one pane. Divergence is measured on the MACD line, not the histogram,
so the connector lands on the plotted line. `calculateMacdDivergenceSignals` follows
TradingView's Divergence Indicator: `findOscillatorPivots` applies Pine `pivothigh`/`pivotlow`
(left ties disqualify, right ties do not, as `calculatePivotPointsFromSeries` does on price); each
pivot pairs with the previous one of its kind `period3`..`period4` bars back. Regular bullish:
lower price low, higher MACD low; regular bearish: higher price high, lower MACD high. Hidden
divergence is deliberately not detected. Each signal yields an `IndicatorSegment` joining the two
pivots and an `IndicatorMarker` badge on the confirming pivot (BUY below a low, SELL above a high);
`confirmedIndex` is the non-repainting bar where the right window closed. Inputs: `fastPeriod`,
`slowPeriod`, `signalPeriod`, `period`/`period2` (pivots), `period3`/`period4` (range),
`tertiaryColor`/`quaternaryColor` (BUY/SELL).
`tests/indicators.test.mts` checks the detector against an independent Pine-derived reference
(three parameter sets plus hand-built fixtures); `tests/e2e/macd-divergence.spec.ts` checks the
pane, legend, settings dialog and the painted badge and connector pixels.

**Scanner field `macdDivergence`**: `operator: "is"`, `value: "buy" | "sell"`, timeframes `1` to
`1M`; identity is field plus timeframe. Key `MPD[|timeframe]` (`scannerMacdDivergenceColumn` in
`query.ts`, keyed by field and timeframe through `ScannerMacdDivergenceRequest`), precomputed by
`macd-pivot-divergence.ts` (needs `SCANNER_MACD_PIVOT_DIVERGENCE_MINIMUM_BARS`). Its constants track
the chart defaults (close, 12/26/9, EMA/EMA, pivots 5/5, 5-60 apart);
`tests/scanner-macd-pivot-divergence.test.mts` asserts them against `INDICATOR_DEFINITIONS` and
walks synthetic bullish and bearish series bar by bar, asserting the scanner value equals the
indicator's own signal list (`assertCurrentBarParity`, gated on the series producing divergences).
This parity is what makes a scanner hit the badge the chart paints. Only
the `confirmedIndex` bar reports `1`/`-1` (else `0`), so "Buy signal now" is literal; if both
confirm on one bar the later pivot wins. The editor offers `Buy signal now` / `Sell signal now` on
every timeframe. URL, preset, export and MCP reuse `ScannerFieldFilter`; `tests/e2e/scanner.spec.ts`
covers applying, editing and removing the chip.

## Supertrend

Pine v6 `ta.supertrend` bar for bar (`calculateSupertrendSeries`): Wilder RMA, `hl2 ± factor × ATR`
bands carried with `nz(..., 0)`, strict close-vs-band reversal, Pine direction (`+1` down, `-1` up,
down while ATR is unavailable). Output: null-gapped `Up Trend`/`Down Trend` (first bar suppressed)
and a hidden `Body Middle` `(open + close) / 2`, used only as the 10%-fill boundary; hidden lines
skip strokes, legends, autoscale and magnet snapping. Fills end at nulls (Pine `fillgaps = false`).
Only Supertrend takes Pine's bounds (ATR ≥ 1, factor ≥ 0.01 step 0.01). Alert conditions are not
registered (no indicator-trigger alerts).

**Scanner field `supertrend`** (`packages/scanner-core/src/supertrend.ts`): ATR 10, factor 3, no
scanner-only parameters; direction normalized (Pine `-1` → `+1`/`up`). Precomputed as bare
`STD`/`STA` on each interval's snapshot row; requested as `STD|<tf>`/`STA|<tf>` (bare on 1D), which
`parseTechnicalColumn` (`services/scanner/src/rows.ts`) splits into interval and key. `value`
`up`/`down`; optional `trendAge` 1-100 (current bar counts, so 1 is the first candle after a
flip); with no age any established trend matches. `allTimeframes: true` (no timeframe or age)
needs the direction on all ten timeframes, and missing data fails. Identity `supertrend:<tf>` or
`supertrend:all`; direction and age are not part of it, so editing replaces the condition. An
unobserved flip stores sentinel `101`, shown `100+`, never matching an exact age. The editor offers
Direction, one timeframe or All, and Current trend (no age) / First candle after flip (age 1) /
Exact candles since flip. The Custom table adds direction and age columns per timeframe
(`lib/scannerTable.ts` formats and exports; synthetic columns are accepted only for a matching
validated filter; wide views export to CSV, past the 16-column PDF limit). MCP rows carry a
`supertrend` object keyed by requested timeframe, with `up`/`down` and `candlesSinceFlip`
(`scannerSupertrendEvidence`); an older or unobservable flip is the string `100+`, not the stored
`101`.

## Slope (scanner)

An SMA or EMA filter can add the average now against itself `slopeLookback` daily bars back
(`slopeOperator` `gt`/`lt`, or `abovePercent`/`belowPercent` with `slopeValue`/`slopeValueTo`), up
to `SCANNER_MAX_SLOPE_LOOKBACK` (400), stacked on the chip's condition or alone. Both ends come from
the same daily closes (`packages/scanner-core/src/slope.ts`, the chart's SMA/EMA functions) as
`SMA150@0` / `SMA150@10` in `row.technicals`. `requiredDailyBars`: SMA `length + lookback + 5`, EMA
`3 × length + lookback + 5` (no finite window), cap 1,300 (`SCANNER_MAX_DAILY_BARS`). Rebuilt per
scan in `refine.ts` from lake candles, most-traded first under a time budget; truncation warns and
marks coverage incomplete. `lib/mcp/scanner-schema.ts` documents `slopeLookback`. Test:
`tests/scanner-slope.test.mts`.

## Custom ProScript Indicators

**Workflow.** The chart's Indicators picker owns it. `Publish indicator` (signed in) opens
`features/indicators/components/IndicatorEditorDialog.tsx` (ProScript v1 or Python Beta), which
validates before `Publish and add to chart`; the pencil on the reader's own row reopens it as `Edit
indicator` / `Save changes` in the authored dialect. Community entries show to signed-in users and
refresh on load and when Indicators opens. Catalog GET is public; the picker is account-gated; the
baseline Volume study stays visible, read-only, when signed out.

**Language.** One `indicator "Name"`, optional `overlay = true|false`, bounded named-series
assignments over the strategy grammar, up to five `plot <series>` and five
`plotshape <series> <shape> [position]` (at least one). Indicator and strategy programs share one
runtime for source, line, series, lookback, bar, candle validation, warm-up and numeric-series
behaviour, so a runtime change affects both; their compilers reject each other's statements. No
`eval`: no JavaScript, DOM, network, storage, clock, randomness or app state.

**Shapes.** A line draws only between adjacent finite points (`drawIndicatorSeriesLine`), so signals
need markers. `runProScriptIndicator` reduces a shape series to bars where it is finite and
non-zero, the truthiness rule order rules use; `lib/indicators.ts` maps them to `IndicatorMarker[]`
for `drawIndicatorMarkers`. Price pane: bar low (`below`) or high (`above`); oscillator pane: the
first plot, else zero. Colour by shape: `triangle_up` `quaternaryColor`, `triangle_down`
`quinaryColor`, `cross` `tertiaryColor`.

**Rendering.** An internal `proscript` definition (not in `INDICATOR_DEFINITIONS`). Each instance
stores an immutable script id, title, source and pane, recompiled against the pane's candles and
carried in saved layouts. `getIndicatorPane` is the shared placement boundary for autoscale,
renderer, oscillator sizing and legend portals (`overlay = true` price pane, else oscillator).
Evaluation failure yields no data. The browser key `procharting.proscript.indicators.v1` is
neither read nor written, and local-only scripts are never auto-published (that would disclose
data made under a local-only contract).
Not supported: moderating others' studies, Pine import, alerts, optimization, live execution.

**Storage and API.** `public.proscript_indicators` (`005_proscript_indicators.sql`;
`033_proscript_indicators_authoring.sql` adds `language`, `authored_source`, `updated_at`); `anon`
and `authenticated` access revoked. `GET /api/indicators` uses the service role, newest 100
(`SHARED_PROSCRIPT_INDICATOR_LIMIT`). `POST` checks the bearer, recompiles, derives title, pane and
schema version. A generated SHA-256 source hash blocks duplicates; 50 per account
(`MAX_PUBLISHED_INDICATORS_PER_USER`). The client recompiles responses and skips bad records.
`app/api/indicators/_lib.ts`: admin client, optional-bearer reader, `prepareIndicatorProgram()`
(Python lowering under an admission gate, then compile).

**Ownership, editing and deletion.** `PATCH /api/indicators/[id]` edits in place, because the row is
the library entry everyone reads; `DELETE` removes the row (`034_proscript_indicators_delete.sql`
grants `delete`, never `truncate`). Hard delete, because a soft-deleted row would keep its hash
blocking republication and there is no undo. `authorizeOwnerWrite()` checks the id, bearer and
`creator_user_id` before compiling: 404 for a malformed id or missing row, 403 for another account's
row (the code comment there claims the same answer for both; the code returns 403). `PATCH` maps a
source-hash collision to 409. `GET` marks rows `mine`; `creator_user_id` never leaves the server.
The picker draws owner controls only on `mine` rows, and the routes check again, because a hidden
control is not a guard. The picker's **My scripts** category holds edit/delete; Community marks them
`Yours`. Edits rewrite and deletes remove the editor's active instances; other people's charts keep
their copy, as the confirm dialog says.

**Naming.** Only the `indicator "Name"` declaration names a study; there is no name field.
`features/indicators/indicatorName.ts` echoes it in the editor footer on every keystroke (display
only; the compiler decides) and tells an unnamed buffer which line to write.

## Community indicator signals and strategies in the scanner

`proscriptSignal` (UI: **Strategy signal**) screens a published study's `plotshape` markers: study
id, source fingerprint, Buy/Sell, timeframe, calendar window. The id rides on the filter because
`ScannerFilterField` is a compile-time union.

- **Registry, not refine** (refine favours liquid names, where such setups rarely fire).
  `public.scanner_proscript_signals` (migration 035) holds `(venue, interval, indicator_id,
  source_hash)`; `runScan` registers studies, the refresh worker runs them, and
  `scanner_metrics.values` gets `PSSB@<id>:<hash>` / `PSSS@<id>:<hash>` plus `PSOK@` on every
  completed series. Bounds mirror the auto trend line registry: `SCANNER_PROSCRIPT_MAX_SETS` 8
  (higher, as a study costs about a seventh of a trend-line geometry), seven-day idle TTL
  (`SCANNER_PROSCRIPT_SETTINGS_TTL_MS`), claim-based sweep. No `SCANNER_ALGO_VERSION` bump: the
  sweep re-queues from `scanner_metrics` with no `algo_version` predicate.
- The value is a bar time, so one value serves any typed window, which ends at the row's daily
  `asOf` on every timeframe.
- Deletion cascades from `proscript_indicators`, so the worker stops computing the study and
  nothing refreshes its keys. `ScannerClient` loads the library once and drops only that chip,
  since `isScannerFilterState` rejects a whole saved set over one bad filter. `query.ts` checks id
  shape only: it is synchronous, pure and shared with `services/scanner`, so it cannot ask whether
  a row exists.
- The first 12 hash characters (`PROSCRIPT_INDICATOR_SOURCE_HASH_LENGTH`,
  `lib/sharedIndicators.ts`) are in every key, so an edited study reads as still calculating.
  Registration rewrites the hash and clears `swept_at`; the screen updates the chip's fingerprint.
- `triangle_up` is buy, `triangle_down` sell (`scannerProScriptSignalOfShape` in `query.ts`,
  re-exported by `services/scanner/src/proscript-signals.ts`); same-side markers merge to the
  latest.
- `compareValues` returns `0` for non-finite operands, so warm-up can fire phantom crossovers; each
  study runs twice, seven bars apart, keeping only agreed bars. That tests the signal, not the
  study, so it works for any script without knowing which averages it uses.
- 1D and 1W only (`SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES`): a `plotshape` fires only once its inputs
  are finite, and a 50/150 average study needs 179 bars: under nine months of daily bars, about 3.5
  years of weekly and 15 years of native monthly ones. Monthly and intraday intervals are left out
  rather than offered and left to match nobody. `/coverage` reports `indicatorSignals` (`missing`
  per study, `readable: false` after an edit).
- UI: `features/scanner/lib/scanner-strategies.ts` (`isScannerStrategySource`) offers only studies
  that can fire; `repairProScriptSignalFilters` drops chips naming others.
  `scanner-strategy-list.tsx` renders `Strategies · Stocks` in Add filter and alone behind the
  **Strategies** control (opener `strategies`); a row opens the existing editor with
  `editingIndicatorId` set. `signalLibraryFailed` shows "unavailable". `applyPreset` must read
  `signalIndicatorsRef`, not its closure, or a preset picked mid-load keeps a deleted study's chip.

## Volume footprint, session volume profile and TPO

Chart styles painted on the main price canvas (`chart-workspace.tsx`).

- **`volume-footprint`** (`lib/volumeFootprint.ts`): per-candle price rows (max 64) with a heuristic
  buy/sell split, delta, POC, 70% value area, 300% diagonal imbalances. With `takerBuyVolume`
  (Binance klines field 9 / WS `V`) the split is calibrated to exact totals. Not a bid/ask feed.
- **`session-volume-profile`** (`lib/sessionVolumeProfile.ts`): replaces candles with one profile
  per exchange-local day (`VENUE_TIME_ZONE`), 24 rows, each bar's volume spread over the rows it
  touches. Value area grows from the POC to 70%, stopping before passing it. A bar's volume is all
  up when it closed at or above its open (TradingView's rule). Not the footprint's taker-buy
  calibration: that would diverge from TradingView and make Binance unlike every venue without
  aggressor volume. `use-session-volume-profile-sources.ts` fetches hourly bars for `4h`-`1d` panes
  (TradingView uses 60-minute source bars for resolutions of 241 minutes and up) via
  `CandleRequestPool`, paged progressively up to 250 sessions (TradingView's ~6,000-row cap); `1h`
  and below profile their own bars. Unavailable at `1w`/`1M` (`ToolbarDropdown`'s
  `getUnavailableReason` prop, inert unlike `locked`); a restored layout draws candles there and
  keeps the selection for `1d`. Not in `NON_STANDARD_CHART_STYLES`, so price indicators overlay it.
  The legend swaps OHLC for the hovered row's up/down/total volume. TradingView factory colours,
  not those of the customised reference chart: `#26c6da` up, `#ec407a` down (0.75 in value area,
  0.5 out), session box up hue at 0.05. POC takes the theme foreground `palette.textBright`
  (TradingView `#0F0F0F` on light), since its row is already the longest.
  `tests/session-volume-profile.test.mts` pins the math to the rows of a TradingView
  BINANCE:BTCUSDT render; `tests/e2e/session-volume-profile.spec.ts` covers the UI.
- **`time-price-opportunity`** (`lib/timePriceOpportunity.ts`): automatic TPO periods from visible
  candles, A-Z/a-z letters, POC, 70% value area, midpoint, initial balance, single prints, poor
  high/low. A candle-based approximation, not tick-level data.
