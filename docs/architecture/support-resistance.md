# Support and resistance

The three horizontal S/R studies (multi-timeframe SNR, S/R Vol zones, S/R Breaks), the daily
history they share, and the scanner filters that screen distance to their levels.
Paths starting `features/`, `lib/` or `tests/` are relative to `app/procharts/`.

## Shared daily source

- `features/chart/lib/use-support-resistance-sources.ts` loads complete daily history for every
  pane with a visible `sr-multi-timeframe` or `sr-volume` study; one fetch through the chart's
  candle request pool serves both.
- `features/chart/services/support-resistance-history.ts` pages backward (1,000 bars) until an
  empty read; a short page does not prove inception. The latest page must be confirmed; historical
  pages carry `confirmed: false` on purpose and are accepted.
- Weekly (Monday-based) and monthly bars come from those dailies via
  `aggregateSupportResistanceCandles` in
  `packages/scanner-core/src/multi-timeframe-support-resistance.ts`, the aggregator the scanner
  also uses. Native lake W/M rows are never used: they cover only a small fraction of the symbols
  with dailies.
- Visible sources refresh every 60 s and on tab focus by suffix replacement. A failed refresh
  deletes the symbol's sources, so the legend shows no data rather than a stale reading.
- The stock API accepts any positive safe-integer historical timestamp, including early-1970 rows.

## Multi-timeframe SNR indicator (`sr-multi-timeframe`)

- Chart (`lib/indicators.ts`) and scanner (`levels.ts`) share one calculation; do not fork it.
  `packages/scanner-core/src/multi-timeframe-support-resistance.ts` owns
  `calculateSupportResistanceSeries`, `calculateSupportResistanceSnapshot` and
  `calculateMultiTimeframeSupportResistance`.
- Pine retained-extreme (`valuewhen`) semantics: a qualifying high/low event stays the level until
  another qualifies, even after it leaves the window. Equal extremes qualify; young listings use
  the history they have. Default lookback `SNR_DEFAULT_PERIOD` = 34; six line series (D/W/M
  resistance and support), each with its own colour and visibility, on the existing indicator
  settings and canvas rendering.
- A historical higher-timeframe value appears on the final chart bar of its period. Replay passes
  the revealed sub-bar close as the cutoff (`asOfTime`), substitutes the rendered forming candle
  for a matching timeframe, excludes unrevealed periods, and keeps the last completed value where
  a partial higher period cannot be rebuilt. Live values may use the terminal candle's extremes
  only within the same source period.
- Plot styles: `IndicatorSettings.lineStyles` and the Price line toggle `linePriceLines`, keyed by
  the six colour keys, map onto `IndicatorLineSeries` (`priceLine`) and never change levels or
  filtering. `INDICATOR_LINE_STYLES` (`packages/scanner-core/src/indicators.ts`) lists eleven
  styles; `normalizeIndicatorLineStyle` falls back to `line`. Continuous variants connect gaps,
  `-breaks` variants split them. A finite positive baseline keeps area/bar styles correct on log
  and inverted scales. Price line extends the latest value as a dashed stroke even offscreen; a
  hidden plot draws neither.
- `features/chart/components/indicator-plot-style-menu.tsx` owns only placement and focus. It is
  portaled into the settings dialog, not `document.body`, so it keeps the dialog's theme tokens
  and containment while escaping the scrolling body. It clamps to the viewport, has radio/checkbox
  semantics and keyboard navigation, and restores trigger focus. Changes flow through
  workspace-owned settings, so repaint, Cancel, Defaults and persistence reuse the existing
  lifecycle. Recipe: `design/gallery/components/menus.html#snr-plot-style-menu`. Guarded by
  painter geometry tests and `tests/e2e/snr-multi-timeframe.spec.ts`.

## SNR scanner filters

- `srMultiTimeframeResistanceDistance` / `srMultiTimeframeSupportDistance`: lookback 1-500
  (`SCANNER_MAX_MULTI_TIMEFRAME_PERIOD`), timeframe D/W/M; field, period and timeframe identify
  independent filters and sort columns. Keys `SNRR@<period>` / `SNRS@<period>` plus `|1W`/`|1M`.
- Every level filter shares one signed distance, derived at match time by
  `resolveScannerLevelValue` (`packages/scanner-core/src/query.ts`) against the row's live scanner
  price (`row.price`), not a bar close: resistance `(level - price) / price * 100`, support
  `(price - level) / price * 100`.
- Period 34 is precomputed: `scannerDefaultMultiTimeframeLevelValues`
  (`packages/scanner-core/src/levels.ts`) writes all six levels on the daily snapshot row from the
  full daily tail. First-day listings get a daily OHLC/SNR snapshot; changes and averages stay
  absent. A row without the keys counts as pending in `services/scanner/src/scan.ts`, and strict
  exports and jobs fail rather than treat it as a non-match.
- Other periods run in `services/scanner/src/multi-timeframe-levels.ts` (from `refine.ts`) over the
  whole eligible universe, with no traded-value cap:
  - Daily tails and database-aggregated UTC week/month windows
    (`selectSupportResistanceCandleTails`) start at `max(64, 2 x period)` bars and grow x4 until
    both retained extremes are certified by events with complete windows, or history runs out.
    An incomplete first aggregated week/month cannot certify. Only the shared Pine code computes
    levels; `services/scanner/tests/support-resistance-postgres.test.mts` checks PostgreSQL
    first/last OHLCV and calendar grouping against the shared aggregator.
  - Identical work is coalesced across pages and edits; at most 4 calculations run at once; the
    30,000-entry cache keys on venue, daily candle revision, symbol and request signature.
  - After `refinePendingAfterMs` (8 s) the scanner answers 202 with `Retry-After: 2`. Finished
    pending work stays deliverable for 30 s, so a moving revision cannot starve polls or restart
    an export. `features/scanner/services/scanner-client-service.ts` polls by GET, keeping the
    existing loading state and honouring cancellation, within a 5-minute total deadline; a
    non-default export prewarms through GET before its single POST. Pending venues never produce
    partial combined-market rows (`lib/scannerServer.ts`).

## S/R Vol zones (`sr-volume`)

`calculateVolumeSupportResistanceZones` (formula `vwsr`), in
`packages/scanner-core/src/volume-support-resistance-zones.ts`, runs the per-timeframe engine on
the D, W and M aggregations of one daily history and merges their levels into one zone set.

- **Anchored to daily history.** Windows count bars (300 is twelve days of 1h, 5.7 years of 1w),
  so per-timeframe level sets agreed only 23% of the time. The `vwsr` branch in
  `app/procharts/lib/indicators.ts` reads `context.supportResistanceSources['1D']` and reports
  `noData` without it; no chart-timeframe fallback. Every timeframe draws the same zones.
- **Merge.** Each tier contributes every level it sees (up to 20, `minScore` 1). Price-sorted
  levels group within `zoneMergePercent` 1.5% (`VOLUME_SR_ZONE_DEFAULTS`), wider than the 0.5%
  merge distance because timeframes never place one structure at one price. Not user-dialled;
  chart and scanner both pin it.
- **Strength 1-10 on a fixed scale.** Member evidence = 0.22 x volumeShare/0.06 + 0.26 x
  occupancy/0.20 + 0.22 x restBars/60 + 0.18 x (1 - failureRate) + 0.12 x rejection/4, each term
  clamped to 0-1. The zone takes its best member, multiplies by `1 + CONFLUENCE_LIFT` (0 / 0.05 /
  0.25 for one, two, three timeframes) and `1 + fibWeight x fibConfluence`, and maps 0.28-1.00
  linearly onto 1-10. `minScore` filters zone scores.
- **Inputs** (from the per-timeframe engine): `volumeShare`, the band's share of all traded value
  in the window, absolute so comparable across symbols and timeframes; `occupancy`, share of
  window bars entering the band; `restBars` since the last visit; `failureRate`, closes straight
  through per touch; `rejection`, the largest departure after a touch, in ATR.
- **Why.** The scale is fixed because a term relative to the busiest level in the window
  saturates and does not rank. Recency is not a zone term because it predicts the wrong way (a
  recently visited level holds less often); level age carries no signal; only three-timeframe
  agreement predicts. Weights are a logistic fit on 8 symbols, validated on 3. Method:
  `docs/reports/sr-volume-level-strength-2026-09-15.md`.
- **Reachable prices.** A zone must lie in the price range of the weekly window (`lookbackBars`
  weeks, containing the daily one) widened by a quarter, or the 300-month monthly window surfaces
  prices left decades ago (SPY support at 67 with price at 760).
- **Selection.** Score descending, ties to the zone nearest the last close; tier count is not a
  tie-break (it would promote stale W+M zones). Zones within 2x the zone merge distance of a taken
  one are skipped. Sides alternate, opening on the strongest zone's side so `Max levels: 1`
  returns that zone; a side that runs out hands its slots to the other. Above the last close is
  resistance. `strongestVolumeZone` (scanner) breaks score ties toward the nearer zone.
- **Rendering.** One `IndicatorLineSeries` per zone, `null` before the first chart bar at or after
  its first daily visit (left edge if older than loaded history). Width 1/2/3 below 5, from 5,
  from 8. Label `R9· DWM`: side, score, `·` when `fibConfluence >= SR_FIB_CONFIRMED` (0.3), and
  the timeframes that found it; a `label` marker repeats it at the last visit. The legend keys
  value spans by position because labels can repeat.

## Per-timeframe level engine

`calculateVolumeSupportResistance` (`packages/scanner-core/src/indicators.ts`) finds one
timeframe's levels and reports the raw measurements the zones rank on. Its own score stays fixed
so the legacy per-tier scanner keys do not move.

- **Candidates from pivots and volume nodes.** Pivots (`calculatePivotPointsHighLow`) catch thinly
  traded spikes; volume-profile nodes catch consolidations, where volume sits and pivots never
  land. Pivots alone miss whole price runs.
- **Profile.** Geometric bins `SR_PROFILE_BIN_MULTIPLE` (4) merge distances wide, so tick
  alignment noise is not a node. A node must peak over a smoothed neighbourhood and beat the
  average bin; a plain neighbour `>=` test chain-merges a flat profile into one midpoint level.
- **Fibonacci confirms, never proposes.** Retracements 0.236-0.786 and extensions 1.272/1.618 from
  every significant swing, weighted by leg size; `fibConfluence` stacks ratios within
  `SR_FIB_TOLERANCE_MULTIPLE` (3) merge distances, deliberately looser than the 0.5% merge band
  because real confluences sit beyond it. Ratios never open levels: mid-range ratios out-trade
  real turns in any range. Guarded by `Fibonacci changes scores, never the set of levels`
  (`app/procharts/tests/indicators.test.mts`).
- Swings chain from confirmed pivots, not `calculateZigZagSeries`, which deadlocks when a reversal
  within `depth` bars is followed by a trend. The shipped ZigZag indicator has that defect too.
- **Clustering.** Greedy walk up sorted prices, volume-weighted centre. Highs and lows cluster
  together (broken resistance turned support is one level); the side flips as price crosses.
- **Score** = round(1 + 9 x min(evidence x (1 + fibWeight x fibConfluence), 1)), evidence = 0.50
  x turnover/maxTurnover + 0.20 touches + 0.15 recency + 0.15 rejection. Turnover is traded value
  prorated by bar range overlap (share counts are not comparable after a 10x move). Touches are
  bar visits, deduplicated within the pivot lookback (cap 5). Recency half-life is a quarter of
  the window, at least 20 bars. Rejection is ATR moved within `pivotBars` (cap 4).
- **Window.** Only the last `lookbackBars` count, or decades of history rank untradeable prices
  first. ATR warms up on full history; indices map back to full-history positions.
- **Selection.** Skip levels within `SR_DISPLAY_SEPARATION` (3) merge distances of a taken one.
  Alternate sides starting with resistance, because ranking by score alone buries the nearest
  support under a stack of resistance after a run-up; a side that runs out hands its slots to the
  other.

## S/R Vol scanner filters

`srVolumeResistanceDistance` / `srVolumeSupportDistance` measure the signed distance to the
**strongest** zone on the chip's side, not the nearest, because strength ranks outcomes and
nearness does not. The level set has no timeframe.

- **Keys**, daily row only, from `scannerVolumeZoneSnapshotValues` (`levels.ts`, called by
  `services/scanner/src/snapshot-calculation.ts`): `SRVZS` / `SRVZR`, `.score` (1-10), `.tiers`
  (bitmask D=1 W=2 M=4). A dialled geometry adds
  `@pivotBars:maxLevels:minScore:lookbackBars:fibWeightPercent:mergePercent`.
- **Strength floor** `minStrength` (1-10) qualifies the row, never picks the level. A saved chip
  with a tier timeframe and no `minStrength` reads `1D`->1, `1W`->5, `1M`->8
  (`scannerVolumeLevelStrengthFloor`, `query.ts`). Every timeframe the field ever carried stays
  valid; a non-tier one (`60`, `240`) reads as no floor. Refusing it would drop the chip and
  invalidate the saved screen (`isScannerFieldFilter`, `isScannerFilterState`).
- `collectScannerVolumeLevelRequests` returns one request for any number of chips;
  `collectScannerVolumeZoneRequests` one per distinct geometry signature.
- **Two constants.** `VOLUME_SUPPORT_RESISTANCE_DEFAULTS` (`indicators.ts`, 10/8/1/300/0.5
  merge/30 fib) is the shipped geometry: baseline for absent `volumeZoneOptions`, the bare keys,
  and the chart study's defaults; moving it re-points saved scans and changes the chart.
  `SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS` (`features/scanner/lib/scanner-volume-zone-editor.ts`,
  20/8/2/300/30/3.31) seeds a new editor, and a saved chip's **Reset defaults**, when the browser
  has no `sr-volume` study; `showsCustomVolumeZoneGeometry` compares a chip against it to decide
  whether the chip shows its geometry.
- `lib/chart-sr-volume-settings.ts` reads the chart study from the layout cache when the editor
  opens; **Adjust condition** has an `S/R Vol settings` panel. `parseScannerVolumeZoneOptions`
  refuses malformed values. A shipped-geometry filter stores no options and sweeps nothing; any
  other registers a set and triggers a full daily sweep, and until it lands the scan warns `S/R
  Vol zones are being calculated...`, reports `complete: false`, and strict exports refuse.
- **Registry** `services/scanner/src/volume-zone-settings.ts`, table `scanner_volume_zone_settings`
  keyed `(venue, signature)` with no interval. `SCANNER_VOLUME_ZONE_MAX_SETS` (4) per venue, LRU;
  `SCANNER_VOLUME_ZONE_SETTINGS_TTL_MS` (7 days) drops idle sets. A sweep enqueues daily rows from
  `scanner_metrics` into `scanner_refresh_queue`.
- **Ready markers.** `scannerVolumeZoneReadyColumn` is `SRVZOK<suffix>` for a dialled geometry and
  null for the shipped one, so a dialled geometry requires no `SCANNER_ALGO_VERSION` bump (a bump
  browns the scanner out). Without it an unswept geometry would silently match nobody. The writer
  also sets a bare `SRVZOK = 1` on every daily row; it is pinned in
  `services/scanner/tests/snapshot-keys.test.mts` and read by
  `services/data-quality/src/scanner-audit.ts`, but scans never gate on it.
- **Snapshot only.** The monthly tier reads 300 monthly bars (about 6,500 business days); the
  request path clamps to `SCANNER_MAX_DAILY_BARS` (1,300) and would yield a different level set.
- **Cost.** About 1.0 ms per symbol per extra geometry (6.7 ms per trend-line set). A sweep at the
  registry cap is about 8 minutes locally, 15-25 minutes worst case on the VM, on
  `SCANNER_SNAPSHOT_CPU_WORKERS` threads (default 1). `SCANNER_VOLUME_ZONE_SWEEP_RETRY_MS` is 30
  minutes so a retry never re-fires a sweep that is still draining.

### Zone coverage in `scan.ts`

- `stripScannerLocalFilters` drops conditions with no row value yet (slope extra half, pivot S/R,
  SNR, trend lines, ProScript studies) but keeps zone filters, because that pass also feeds the
  traded-value cap.
- `zoneCandidates` uses its own `filterScannerRows` call with all S/R Vol filters removed;
  otherwise an unswept geometry counts zero pending, claims no sweep, and stays dark forever. The
  removal is for coverage counting only: `refine.ts` and `price-extremes.ts` keep narrowing by the
  zone condition (`price-extremes.ts` uses the same pattern for its own field).
- The shared `candidatesWithoutLocalFilters` pass (SNR, trend-line, ProScript counts) drops
  dialled zone filters only, so one dialled chip cannot suppress other sweeps' claims.
- Both are pinned in `services/scanner/tests/scan.test.mts` ("a zone geometry nothing has computed
  yet asks for its sweep..." and "a dialled zone geometry does not suppress another condition's
  sweep"). Zones skip `snapshotConditionCoverage`, which is keyed on a timeframe they lack.
- `registerVolumeZoneSettingSets` upserts every dialled set, then evicts by `last_used_at`. A
  signature evicted in the same call (more dialled geometries than the cap at once, in one scan or
  concurrent scans) makes `runScan` warn (strict refuses) and drop its filters. No `refine.ts`
  fallback: a zone rebuilt from request-path history is a different level set, not a rougher one.

### Presets, strength column, legacy keys

- `STATIC_FILTER_PRESET_SETS` (`features/scanner/lib/scanner-config.ts`) opens both fields on eight
  one-tap distance bands; **Adjust condition** reaches the typed condition, and the floor applies
  to any band. No `crossesUp`/`crossesDown` or `near`/`touches` (not valid on zone fields), so
  "within 1% either side" is -1 to 1. Presets use `SCANNER_NUMERIC_OPERATORS` only, because a
  preset the field does not validate is dropped and takes any saved screen holding it down.
- Each chip adds a `Level strength` column (`8 DWM`), sortable as `levelStrength:<identity>` and
  encoded `score x 100 + tierMask` so strength sorts first; tier alone does not predict.
- `scannerVolumeLevelSnapshotValues` also writes the per-tier keys (`SRVS`, `SRVR@W`,
  `SRVS.score@M`, ...). `resolveScannerVolumeLevel` reads zone keys first and falls back to the
  nearest tier level only when the row has no zone on either side: a row with a resistance zone
  and no support has no support, and the `SRVS@W` beside it would quote a level the chart does
  not draw. A raised floor withholds a fallback row, because its stored per-tier score is on a
  scale that does not rank. A dialled geometry never falls back.
- `tests/scanner-levels.test.mts` asserts the stored strongest zone and strength match
  `computeIndicatorSeries('sr-volume')`, the chart draws the same zones on 1W and 1M as on 1D, and
  the per-tier keys equal the engine on each aggregation.

## S/R Breaks indicator (`sr-breaks`)

Port of LuxAlgo's Pine v4 "Support and Resistance Levels with Breaks" (formula `srbreaks`,
`app/procharts/lib/indicators.ts`), beside `sr-volume`. `calculatePivotPointsHighLow` delegates to
`calculatePivotPointsFromSeries` (`>=` left, `>` right, as in Pine).

- `fixnan(pivothigh(L, R)[1])`: the level at bar `i` is the latest pivot with `p + R + 1 <= i`,
  and breaks are judged against it, so detection is causal.
- `offset = -(rightBars + 1)` draws a level from the bar that formed it, so lines stop
  `rightBars + 1` bars before the last candle. That gap is the script's, not a bug.
- `color = change(x) ? na : c` hides only the joining segment: `IndicatorLineSeries.breakBefore`
  makes `drawIndicatorSeriesLine` (`features/chart/lib/painters/indicators.ts`) restart the path.
- Four break branches: wick variants have no volume filter; plain `B` requires `osc > Volume
  Threshold`, `osc = 100 * (ema(vol, 5) - ema(vol, 10)) / ema(vol, 10)`. Markers anchor to the
  bar's high/low, not its close. `IndicatorMarker.textColor` draws a filled badge.
- `Show Breaks` is a boolean: read it with `??`, never `||`, because `resetIndicatorSettings`
  wipes settings to `{}`. Saved layouts shallow-spread `IndicatorSettings` into JSON with no key
  whitelist, so a new setting needs no persistence work. `.indicator-settings-checkbox-row` must
  stay out of the label grid.
- Layout and template restore checks each definition id against the current or legacy
  (`LEGACY_INDICATOR_IDS`) registry before migrations and discards unknown ones.

## S/R Breaks scanner filters

- `srResistanceDistance` / `srSupportDistance`: positive means the break is ahead ("within 2% of
  breaking out" is `between 0 and 2`, "just broke out" `between -1 and 0`); numeric operators only.
- Left/Right bars in `length` / `length2`, typed 1-`SCANNER_MAX_PIVOT_BARS` (100), default 15/15;
  `timeframe` is any of `SCANNER_INDICATOR_TIMEFRAMES` (1m-1M), default 1D.
- `scannerLevelValues` (`levels.ts`, re-exported by `app/procharts/lib/scannerLevels.ts`) takes the
  latest pivot with `index + rightBars + 1 <= last`, the level the chart draws.
  `requiredLevelBars` asks for six pivot windows plus 10 (196 at 15/15).
- Levels are stored in `row.technicals` under `SRR@15:15` / `SRS@15:15` (with a `|1W`-style
  suffix, none on daily) and cost no column budget; the distance is derived at match time.
- Rebuilt per scan in `services/scanner/src/refine.ts` from lake tails (`selectCandleTails`) at
  each timeframe's own interval, cached by series stamp, the same candles the chart draws. An
  unmaintained interval returns no rows with a warning (`RefineLimitError` when strict).
- Budget: 1,500 ms per interactive scan, at least 200 symbols, at most
  `SCANNER_REFINE_MAX_CANDIDATES` (2,000), most-traded first; truncation is warned and logged. A
  strict export with more candidates than that ceiling refuses (SNR requests skip this check).
- `tests/scanner-levels.test.mts` asserts `scannerLevelValues` equals
  `computeIndicatorSeries('sr-breaks')` across four geometries and three histories.

## Known gaps

- Breaks on 1m/5m/15m/30m cannot run (the lake does not maintain them); broad daily Breaks scans
  read only 2,000 of about 12.5k candidates. todo.md: "Broad S/R Breaks scans read only 2,000",
  which also asks why 4h S/R returns no AAPL/NVDA supports.
- Level comparisons use floating-point distances with strict comparison, so exact decimal
  boundaries can misclassify; invalid numeric input can be committed and ignored. todo.md: "Add
  decimal tolerance to S/R distance comparisons"; QA report
  `docs/qa/scanner-support-filters-2026-09-06.md`.
- A current row with no zone at all falls back to per-tier keys. todo.md: "v9+ rows with no S/R
  Vol zone fall back".
- todo.md: a live non-default geometry scan plus `SCANNER_VOLUME_ZONE_TEST_DATABASE_URL` in CI;
  mapping the chart's `case 'vwsr'` through `volumeZoneOptionsFromSettings`; an owner decision on
  defaulting chart `sr-volume` to 20/8/2/300/30/3.31.
- `SCANNER_TRENDLINE_SWEEP_RETRY_MS` (5 min, `services/scanner/src/config.ts`) is calibrated on
  trend-line cost alone (one to two minutes per sweep), while the 1d sweep also runs per-tier S/R
  Vol and zone work. Not in todo.md.
