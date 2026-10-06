# Support and resistance

The three horizontal S/R studies (multi-timeframe SNR, S/R Vol zones, S/R Breaks), the daily
history they share, and the scanner filters that screen distance to their levels.
Paths starting `features/`, `lib/` or `tests/` are relative to `app/procharts/`.

## Shared daily source

- Ratio panes (`AAPL/SPY`, `IBM/KO`) use the same source: each page fetches both legs with one
  `endTime`, and the first page where the legs share no date comes back empty and ends the walk
  ([chart-data-loading.md](chart-data-loading.md#series-authority)). Until 2026-10-06 that page
  threw for any ratio with a Yahoo leg, because stock history pages are unconfirmed, so S/R Vol
  and SNR drew nothing on those ratios.
- `features/chart/lib/use-support-resistance-sources.ts` loads complete daily history once for every
  pane with a visible `sr-multi-timeframe` or `sr-volume` study.
- `features/chart/services/support-resistance-history.ts` pages backward until an empty read (a
  short page does not prove inception). Only the latest page must be confirmed; older pages carry
  `confirmed: false` on purpose.
- Every listing older than 1970 is stored from 1970-01-02 (IBM, KO, GE, PG, ^GSPC and others), so
  its last request is `endTime=138599999`. `/api/stocks` and the lake's `GET /candles` both accept
  any positive time and answer that page with an empty array. Until 2026-10-06 the lake required
  10 digits, rejected the page with 400, and S/R Vol and SNR drew nothing on those symbols.
  `services/market-data/tests/server.test.mts` pins the 1d, 1w and 1M values and the app side is
  pinned in `tests/stock-route.test.mts`; CI runs both.
- W (Monday-based) and M bars come from those dailies via `aggregateSupportResistanceCandles`,
  shared with the scanner. Native lake W/M rows are never used: they cover too few symbols.
- Visible sources refresh every 60 s and on tab focus. A failed refresh deletes them, so the legend
  shows no data rather than a stale reading. A failure the lake caused is in the app log as
  `lake_candles_failed` with the symbol, `endTime`, lake status and lake message. Client-only
  causes (an unconfirmed latest page, pagination that does not move back, a candle the browser
  rejects) are not logged anywhere.

## Multi-timeframe SNR indicator (`sr-multi-timeframe`)

- Chart and scanner share `packages/scanner-core/src/multi-timeframe-support-resistance.ts`; do not
  fork it. Pine `valuewhen` semantics: a qualifying extreme stays the level until another qualifies,
  even after leaving the window. Default lookback 34; D/W/M resistance and support.
- A historical higher-timeframe value appears on the final chart bar of its period. Replay cuts off
  at the revealed sub-bar close and keeps the last completed value where a partial period cannot be
  rebuilt; live values use the terminal candle only within the same source period.
- Plot styles (`INDICATOR_LINE_STYLES`) and the Price line toggle change rendering only, never
  levels or filtering. Price line extends the latest value dashed even offscreen; a hidden plot
  draws neither. `features/chart/components/indicator-plot-style-menu.tsx` owns only placement and
  focus, portaled into the settings dialog (not `document.body`) to escape the scrolling body yet
  keep its theme tokens; changes go through workspace-owned settings, so repaint, Cancel, Defaults
  and persistence reuse the dialog's lifecycle. Recipe:
  `design/gallery/components/menus.html#snr-plot-style-menu`. Guarded by painter geometry tests and
  `tests/e2e/snr-multi-timeframe.spec.ts`.

## SNR scanner filters

- `srMultiTimeframeResistanceDistance` / `srMultiTimeframeSupportDistance`: lookback 1-500
  (`SCANNER_MAX_MULTI_TIMEFRAME_PERIOD`), timeframe D/W/M; field, period and timeframe identify
  independent filters and sort columns. Keys `SNRR@<period>` / `SNRS@<period>` plus `|1W`/`|1M`.
- Every level filter shares one signed distance from `resolveScannerLevelValue`
  (`packages/scanner-core/src/query.ts`) against the live `row.price`, not a bar close: resistance
  `(level - price) / price * 100`, support `(price - level) / price * 100`.
- Period 34 is precomputed from the full daily tail on the daily snapshot row
  (`packages/scanner-core/src/levels.ts`); first-day listings get OHLC/SNR keys but no changes or
  averages. A row without the keys counts as pending in `services/scanner/src/scan.ts`; strict
  exports and jobs fail rather than treat it as a non-match.
- Other periods run in `services/scanner/src/multi-timeframe-levels.ts`, uncapped by traded value
  and cached per daily candle revision. PostgreSQL only aggregates week/month candles (checked by
  `services/scanner/tests/support-resistance-postgres.test.mts`); the shared Pine code computes
  every level, and an incomplete first week/month never certifies a retained extreme.
- After `refinePendingAfterMs` (8 s) the scanner answers 202 with `Retry-After: 2`; finished pending
  work stays deliverable for 30 s so a moving revision cannot starve polls or restart an export.
  `features/scanner/services/scanner-client-service.ts` polls by GET within a 5-minute deadline, and
  a non-default export prewarms through GET before its single POST. Pending venues never produce
  partial combined-market rows (`lib/scannerServer.ts`).

## S/R Vol zones (`sr-volume`)

`packages/scanner-core/src/volume-support-resistance-zones.ts` (formula `vwsr`) merges the
per-timeframe engine's levels on the D, W and M aggregations of one daily history into one set.

- **Daily-anchored.** Windows count bars, so per-timeframe level sets agreed only 23% of the time.
  `lib/indicators.ts` reads `context.supportResistanceSources['1D']` and reports `noData` without
  it, with no chart-timeframe fallback; every chart timeframe draws the same zones.
- **Merge** within 1.5% (`VOLUME_SR_ZONE_DEFAULTS`), wider than the 0.5% level merge because
  timeframes never place one structure at one price. Not user-dialled; chart and scanner pin it.
- **Strength 1-10 on a fixed scale**, because a term relative to the busiest level saturates and
  does not rank. Recency is not a term (a recently visited level holds less often); only
  three-timeframe agreement predicts (`docs/reports/sr-volume-level-strength-2026-09-15.md`).
- A zone must lie in the weekly window's price range widened by a quarter, or the monthly window
  surfaces prices left decades ago.
- **Selection.** Score descending, ties to the zone nearest the last close (the scanner's
  `strongestVolumeZone` too); tier count is not a tie-break (it would promote stale W+M zones).
  Above the last close is resistance. Sides alternate from the strongest zone's side, so `Max
  levels: 1` returns that zone; a side that runs out hands its slots to the other.
- Zone labels such as `R9· DWM` can repeat, so the legend keys value spans by position.

## Per-timeframe level engine

`calculateVolumeSupportResistance` (`packages/scanner-core/src/indicators.ts`) finds one timeframe's
levels; its own score stays fixed so the legacy per-tier scanner keys do not move.

- Candidates come from pivots and volume-profile nodes, since pivots never land in consolidations. A
  plain neighbour `>=` node test chain-merges a flat profile into one level. Highs and lows cluster
  together: broken resistance turned support is one level, its side flipping with price.
- **Fibonacci confirms, never proposes**, because mid-range ratios out-trade real turns. Its
  tolerance (3 merge distances) is deliberately looser than the 0.5% merge band because real
  confluences sit beyond it. Guarded by `Fibonacci changes scores, never the set of levels`
  (`tests/indicators.test.mts`).
- Swings chain from confirmed pivots, not `calculateZigZagSeries`, which deadlocks when a reversal
  within `depth` bars is followed by a trend; the shipped ZigZag indicator has that defect too.
- Volume is traded value (share counts are not comparable after a 10x move). Only the last
  `lookbackBars` bars rank, or decades of history put untradeable prices first. Sides alternate from
  resistance so a run-up cannot bury the nearest support.

## S/R Vol scanner filters

`srVolumeResistanceDistance` / `srVolumeSupportDistance` measure distance to the **strongest** zone
on the chip's side, not the nearest, because strength ranks outcomes and nearness does not.

- **Keys** (daily row only, `scannerVolumeZoneSnapshotValues` in `levels.ts`): `SRVZS` / `SRVZR`,
  `.score` (1-10), `.tiers` (bitmask D=1 W=2 M=4). A dialled geometry adds
  `@pivotBars:maxLevels:minScore:lookbackBars:fibWeightPercent:mergePercent`.
- **Strength floor** `minStrength` (1-10) qualifies the row, never picks the level. A saved chip
  with a tier timeframe and no floor reads `1D`->1, `1W`->5, `1M`->8 (`query.ts`); a non-tier one
  (`60`, `240`) reads as no floor. Past timeframes stay valid so saved screens survive.
- **Two constants.** `VOLUME_SUPPORT_RESISTANCE_DEFAULTS` (`indicators.ts`, 10/8/1/300/0.5/30) is
  the shipped geometry behind absent `volumeZoneOptions`, the bare keys and the chart defaults;
  moving it re-points saved scans and changes the chart. `SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS`
  (`features/scanner/lib/scanner-volume-zone-editor.ts`, 20/8/2/300/30/3.31) seeds a new editor and
  **Reset defaults** when `lib/chart-sr-volume-settings.ts` finds no chart `sr-volume` study, and a
  chip shows its geometry only when it differs from this one.
- A shipped-geometry chip stores no options and sweeps nothing; a dialled one registers a set and
  triggers a full daily sweep. Until it lands the scan warns `S/R Vol zones are being
  calculated...`, reports `complete: false`, and strict exports refuse.
- **Registry** `services/scanner/src/volume-zone-settings.ts`, table `scanner_volume_zone_settings`
  keyed `(venue, signature)` with no interval, because the level set has no timeframe:
  `SCANNER_VOLUME_ZONE_MAX_SETS` (4) per venue, LRU; idle sets drop after
  `SCANNER_VOLUME_ZONE_SETTINGS_TTL_MS` (7 days).
- **Ready markers.** Each dialled geometry has its own `SRVZOK<suffix>` column, so an unswept
  geometry reports incomplete coverage. The writer also sets bare `SRVZOK = 1` on every daily
  row. Scans project it to distinguish a completed default calculation with no zones from a legacy
  row: a completed empty calculation must not fall back to older per-tier levels. Legacy rows
  without the marker retain that fallback. The default accessor still returns no required marker,
  so compatible old snapshots remain readable. Data-quality audits require the bare marker on
  current rows; no writer-key or algorithm-version change is needed.
- **Snapshot only**: requests clamp to `SCANNER_MAX_DAILY_BARS` (1,300), too few for the M tier.
- **Cost.** A sweep at the registry cap takes about 8 min locally, 15-25 min worst case on the VM,
  on `SCANNER_SNAPSHOT_CPU_WORKERS` threads (default 1). `SCANNER_VOLUME_ZONE_SWEEP_RETRY_MS` (30
  min) never re-fires a sweep that is still draining.
- **Coverage in `scan.ts`.** `stripScannerLocalFilters` keeps zone filters because that pass feeds
  the traded-value cap. `zoneCandidates` counts with all S/R Vol filters removed, or an unswept
  geometry claims no sweep and stays dark forever; that is coverage counting only (`refine.ts` and
  `price-extremes.ts` still narrow by zone). `candidatesWithoutLocalFilters` drops only dialled zone
  filters, so one chip cannot suppress other sweeps. Zones skip the timeframe-keyed
  `snapshotConditionCoverage`. Pinned in `services/scanner/tests/scan.test.mts` ("a zone geometry
  nothing has computed yet asks for its sweep..." and "a dialled zone geometry does not suppress
  another condition's sweep").
- `registerVolumeZoneSettingSets` upserts every dialled set, then evicts by LRU; a geometry evicted
  in that call (over the cap in one scan or across concurrent scans) makes `runScan` warn (strict
  refuses) and drop its filters. No request-path fallback: that is a different level set.
- Presets (`features/scanner/lib/scanner-config.ts`) use `SCANNER_NUMERIC_OPERATORS` only: a preset
  the field does not validate is dropped and takes any saved screen holding it down.
- Each chip adds a `Level strength` column, sorted as `score x 100 + tierMask` so strength sorts
  first; tier alone does not predict.
- `scannerVolumeLevelSnapshotValues` still writes per-tier keys (`SRVS`, `SRVR@W`, ...), read only
  when the row has no zone on either side: beside a one-sided zone a per-tier key would quote a
  level the chart does not draw. A raised floor withholds that fallback (its per-tier score is on a
  scale that does not rank), and a dialled geometry never falls back.
- `tests/scanner-levels.test.mts` asserts stored zones match `computeIndicatorSeries('sr-volume')`,
  the chart draws the same zones on 1W and 1M as on 1D, and per-tier keys equal the engine.

## S/R Breaks (`sr-breaks`)

Port of LuxAlgo's Pine v4 "Support and Resistance Levels with Breaks" (formula `srbreaks`,
`lib/indicators.ts`); pivots are `>=` left, `>` right, as in Pine.

- The level at bar `i` is the latest pivot with `p + R + 1 <= i`, so detection is causal. Lines stop
  `rightBars + 1` bars before the last candle; that gap is the script's, not a bug.
- `Show Breaks` is a boolean: read it with `??`, never `||`, because `resetIndicatorSettings` wipes
  settings to `{}`. `.indicator-settings-checkbox-row` must stay out of the label grid.
- Saved layouts store `IndicatorSettings` with no key whitelist, so a new setting needs no
  persistence work. Layout and template restore drop ids absent from the current and
  `LEGACY_INDICATOR_IDS` registries before migrations.
- Scanner `srResistanceDistance` / `srSupportDistance`: positive means the break is ahead; numeric
  operators only. Left/Right bars 1-`SCANNER_MAX_PIVOT_BARS` (100), default 15/15; timeframe any of
  `SCANNER_INDICATOR_TIMEFRAMES`, default 1D. Keys `SRR@15:15` / `SRS@15:15` (`|1W`-style suffix off
  daily) live in `row.technicals` and cost no column budget.
- Rebuilt per scan in `services/scanner/src/refine.ts` from the same lake candles the chart draws;
  an unmaintained interval returns no rows with a warning (`RefineLimitError` when strict).
- Budget: 1,500 ms per interactive scan, at least 200 symbols, at most
  `SCANNER_REFINE_MAX_CANDIDATES` (2,000), most-traded first; truncation is warned and logged. A
  strict export over that ceiling refuses (SNR requests skip this check).
- `scannerLevelValues` (`levels.ts`, re-exported by `lib/scannerLevels.ts`) equals
  `computeIndicatorSeries('sr-breaks')` in `tests/scanner-levels.test.mts`.

## Known gaps

- Breaks on 1m/5m/15m/30m cannot run (the lake does not maintain them); broad daily Breaks scans
  read only 2,000 of about 12.5k candidates. todo.md: "Broad S/R Breaks scans read only 2,000",
  which also asks why 4h S/R returns no AAPL/NVDA supports.
- Distances compare as floats with strict comparison, so exact decimal boundaries can misclassify;
  invalid numeric input can be committed and ignored. todo.md: "Add decimal tolerance to S/R
  distance comparisons"; QA report `docs/qa/scanner-support-filters-2026-09-06.md`.
- Zoneless rows still use per-tier keys. todo.md: "v9+ rows with no S/R Vol zone fall back".
- todo.md: a live non-default geometry scan plus `SCANNER_VOLUME_ZONE_TEST_DATABASE_URL` in CI;
  mapping the chart's `case 'vwsr'` through `volumeZoneOptionsFromSettings`; an owner decision on
  defaulting chart `sr-volume` to 20/8/2/300/30/3.31.
- `SCANNER_TRENDLINE_SWEEP_RETRY_MS` (5 min, `services/scanner/src/config.ts`) is calibrated on
  trend-line cost alone, but the 1d sweep also runs per-tier S/R Vol and zone work. Not in todo.md.
