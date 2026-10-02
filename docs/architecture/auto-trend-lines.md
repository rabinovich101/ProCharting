# Automatic trend lines

The `auto-trend-lines` chart study, its shared detector, and the scanner's Auto Trend Lines filters
(fields, settings, opening geometry, snapshot coverage). Paths starting `features/`, `lib/` or
`tests/` are relative to `app/procharts/`; other paths are relative to the repository root.

## Ownership

- `packages/scanner-core/src/indicators.ts`: pure `calculateAutomaticTrendLines`, the option
  defaults/limits/normalizer, `automaticTrendLineOptionsFromSettings`, settings migration and every
  `AUTO_TRENDLINE_*` constant named below.
- `lib/indicators.ts`: catalog entry `auto-trend-lines` (formula `auto-trendlines`).
- `packages/scanner-core/src/trendlines.ts`: `scannerTrendlineValues`, `scannerTrendlineColumns`,
  `scannerTrendlineSnapshotValues`, `requiredTrendlineBars`. `lib/scannerTrendlines.ts` re-exports
  only `requiredTrendlineBars` and `scannerTrendlineValues`; the other two are used only by
  `services/scanner`.
- `packages/scanner-core/src/query.ts`: column keys, `parseScannerTrendlineOptions`,
  `scannerTrendlineOptionsSuffix`, `collectScannerTrendlineRequests`, `scannerFilterIdentity`.
- `services/scanner/src/`: `refine.ts` (per-scan path), `snapshot-worker.ts` (loads registered
  sets, reads the widest history), `snapshot-calculation.ts` (calls
  `scannerTrendlineSnapshotValues`), `trendline-settings.ts`, `scan.ts` (`runScan`), `config.ts`.
- `infra/supabase/migrations/031_scanner_trendline_settings.sql` and
  `032_scanner_trendline_sweep_state.sql`.
- Scanner UI: `features/scanner/components/scanner-trendline-editor.tsx` (draft input state),
  `features/scanner/lib/scanner-trendline-editor.ts` (validation, summaries, opening defaults),
  `features/scanner/lib/scanner-config.ts` (labels), `lib/chart-auto-trend-line-settings.ts`.

## Output contract

- Output is geometry valid at the latest candle, not a historical signal. A displaced line can
  vanish on the next computation and a broken one ages out; the back-projected segment was not
  knowable before its confirming touches. Lines use bar indices (equal-width candles across gaps).
- Invalid OHLC, too little data, or flat data without pivots yield no lines. Scaling, additive
  rebasing, negative prices and calendar gaps are supported.
- Chart and scanner run the same calculation. Chart settings never change a saved scanner filter;
  they only seed a new one (see Opening geometry).

## Settings, defaults and limits

| Setting (chart slot) | Key | Default | Limits | Scanner opening |
| --- | --- | --- | --- | --- |
| Pivot strength (`period`) | `pivotBars` | 5 | 2-20 | 8 |
| Lookback bars (`period2`) | `lookbackBars` | 750 | minimum-50,000 | 15,000 |
| Minimum touches (`period3`) | `minTouches` | 3 | 2-8 | 2 |
| Lines per side (`period4`) | `maxLinesPerSide` | 3 | 1-8 | 3 |
| Min length (`automaticTrendLineMinLength`) | `minLengthBars` | 0 | 0-50,000 | 0 |
| Max length (`automaticTrendLineMaxLength`) | `maxLengthBars` | 0 | 0-50,000 | 15,000 |
| ATR tolerance (`multiplier`) | `atrTolerance` | 0.35 | 0.1-3, step 0.05 | 0.4 |

- Minimum lookback (`getAutomaticTrendLineMinimumLookbackBars`):
  `max(30, pivotBars + 1 + max(4 * pivotBars, (minTouches - 1) * (pivotBars + 2)))`.
- `AUTOMATIC_TREND_LINE_MAX_BARS` = 50,000 = `MAX_CANDLE_SERIES_LENGTH`, on chart and scanner. The
  window is `min(lookbackBars, candles.length)`: the bound sizes the request, the loaded series
  sizes the work. The chart reads what the pane holds and fetches nothing extra for the study.
- Length 0 means automatic minimum (`4 * pivotBars`) and no maximum. Positive bounds filter the
  first-to-last confirmed touch span inclusively, excluding the projected tail; a maximum below the
  minimum is raised to it; whole structures are filtered, never cropped. Lookback stays the search
  horizon. Old layouts get 0 without migration.
- `automaticTrendLineOptionsFromSettings` is the only `period…`-slot mapping (indicator adapter,
  dialog, scanner reader). The shared normalizer owns calculator, legend, dialog and persisted
  bounds, so the UI cannot show or save a value other than the one computed with.
- `AUTOMATIC_TREND_LINE_SETTINGS_VERSION` = 3. Each promotion is gated on its own version, never
  "older than current", so a later bump cannot overwrite a value the user chose since: v2 lifts
  the unversioned 250-bar lookback to 750, v3 lifts two lines per side to three. Local ingestion
  rewrites upgraded layouts/templates at once; cloud ingestion leaves upgraded rows eligible for
  the normal sync write-back, so the migration does not repeat.
- The dialog keeps incomplete input as a string draft; valid values apply live; blur, Enter or Ok
  clamps and syncs the dependent lookback bound.

## Detector: pivots, anchors and move origins

- Up to 40 full-strength pivots per side (latest 24 plus 16 sampled older, plus the move origin if
  sampling dropped it). At most 65 anchors per side bound pair generation.
- Shallow supplement: up to 24 recent pivots of strength `max(2, floor(pivotBars / 2))` for steep
  trends whose pullbacks never become full pivots. They wait the full confirmation delay and anchor
  only when slope drift across the pair exceeds half an ATR at the first anchor. The floor spans
  the pair because a per-`pivotBars`-window floor is about 2.2x harder on daily than weekly bars for
  the same structure. A pair passing the pair-wide floor but not the per-window one needs a price
  record with no break at all. A shallow fit is dropped when a full-strength fit already covers the
  path, unless it starts at the move origin.
- Move origins use the Pivot Points High Low pivots: 5x the configured strength on subweekly bars,
  the configured strength on weekly and longer (a coarser window, not a weekly request). Walking
  back the latest lower highs gives the highest origin, higher lows the lowest. The origin must lie
  inside the lookback and the line still passes through real candle wicks.

## Detector: touches and validity

- Contacts come from `max(2, ceil(pivotBars / 2))` extrema (shallow pairs: the shallow set). Nearby
  contacts cluster; shallow clusters have bounded width so repeated pullbacks cannot chain.
- `minTouches` independent touches are required. Contacts closer than
  `max(pivotBars + 1, min(15% of touch span, 3 * pivotBars))` count once: `pivotBars` alone lets one
  consolidation confirm a long line twice; the cap keeps separate swings separate on long lines.
- Minimum confirmed span `4 * pivotBars`, anchor spacing `2 * pivotBars`, independent of history.
- Contact tolerance is `atrTolerance` x ATR14. Breaks ignore it: a wick over 1.5 ATR through, or
  more than `min(5, pivotBars)` consecutive closes beyond the fixed 0.35 ATR recovery band,
  invalidates the line; smaller recovered excursions lower integrity. Validation runs from the
  earliest contact through the current bar.
- A descending resistance or ascending support anchored at the move origin may recover a larger
  break once the last close is back inside the band, if at most 10% of its candles pierce it; the
  other checks still apply.
- The line fails when more than `max(4 * pivotBars, 25% of span)` bars in the span lie over 12
  local ATR away, which rejects ancient-to-recent endpoint coincidences but not long contact gaps.
  Projection age is capped at `max(span, 3 * pivotBars)` and by
  `max(3 * pivotBars, 25% of the loaded window)`.
- An unbroken line more than 1.5 current ATR on the wrong side of the last close is dropped.
- Reach: within 6 x `min(current ATR, last-touch ATR)` of the last close, so a recent volatility
  spike cannot revive a stale level. A broken line uses current ATR alone, because the gap to it is
  the size of the move that broke it. Beyond reach a line is never drawn alone, only revived as a
  channel rail.
- A rising resistance or falling support drifting 1 ATR or more away from price across its span
  needs `minTouches + 2` independent contacts, or contact within 1 ATR in 5 of 8 equal bins, or an
  opposite side drawing the same channel (Theil-Sen slope of opposite contacts, width drift at most
  3 ATR). Otherwise the line is rejected; without this floor `maxLinesPerSide` would act as a quota
  filled by leftovers after a real break. Directionless levels are left to the volume S/R study
  ([support-resistance.md](support-resistance.md)).

## Contact in progress

The newest contact never confirms as a pivot, which on weekly bars loses the contact price is
making. So one unconfirmed cluster is appended when the last candle is within
`AUTO_TRENDLINE_LIVE_VISIT_BAND` (0.5) of the tolerance (half, so a candle merely inside a
volatility-widened band does not count), price has held the line for
`AUTO_TRENDLINE_LIVE_VISIT_BARS` (3) candles, and the visit starts more than a pivot width after the
last confirmed contact. Nothing else is loosened for it: confirmation delay, contact tolerance,
integrity checks and scoring stand. It is dated at the last index, so alternate fits of one path
date it identically; `touchIndices` keep confirmed clusters only, so duplicate and family detection
still compare confirmed swings. Candidates carry `live`; a family is represented by a live member
with at least the seed's touches, else by the seed. The touch floor stops a currently touched minor
fit from displacing a longer structure (candle-edge consensus alone rewards the steepest fit riding
price). The preference never crosses families.

## Broken lines

- A break after the last touch keeps the line for `4 * pivotBars` bars past the break in force,
  flagged `broken` with `breakIndex` and drawn solid through the latest candle like any other line.
  The break in force is the first of the run price has not closed back from; recovery clears it.
- A break at or before the last touch rejects the fit. A broken line must pass the recovered-break
  share over its life before the break in force, so a move-origin path that spent weeks under
  price is not rejected while it holds and then accepted on the bar it breaks. Reach is not
  symmetric: when current ATR exceeds last-touch ATR, a line out of reach while holding can first
  be drawn once it breaks.
- Broken lines rank behind every holding line, never represent a family with a holding fit, and are
  never chosen over a holding line in consolidation. The scanner drops them before writing any
  column, because a break screen asks which level is in force now. (A comment in `trendlines.ts`
  says the chart draws them dashed; the adapter draws them solid.)

## Channel rails

An out-of-reach line is drawn as a rail when it parallels a line the opposite side drew: shared
stretch at least half the longer touch span, width drift at most 3 ATR, widest width at most 1.5x
the narrowest (rejects wedges), and within 6 current ATR plus the channel's end width of the last
close. When price leaves a channel through one rail, the other rail is far away but is what a
reader needs to see the channel that just broke; that is why an out-of-reach line comes back only
as a rail, and why rail reach adds the channel width to the 6 ATR near-line reach. Rails are
selected among themselves after the near lines and fill only slots those left, so they never change
which near line is drawn. A rail whose partner is broken carries its `breakIndex`; both age out
together and the scanner ignores both.

## Ranking, families and consolidation

- Rank by candle-edge contacts, then quality, then deterministic geometry. Quality weights: touches
  0.22, fit 0.15, span 0.22, candle edges 0.15, recency 0.10, integrity 0.13, proximity 0.03. Span
  is logarithmic against the shortest drawable line, so long lookbacks still separate structures
  by duration.
- Families: near-identical projections, symmetric 60% swing agreement with half-span overlap, or 7
  of 9 samples within 1 ATR over a shared span covering half the longer one. Grouping must overlap
  the winner's evidence, keeping shelves, converging lines and accelerations apart. One
  representative per family.
- Families with an established full-strength fit get display slots before short/shallow ones; a
  move-origin fit may establish itself with a confirmed shallow second anchor. An origin line
  becomes primary only with more edge contacts and no fewer touches, span or establishment.
- Consolidation (contacts within 1.1 ATR14): the lower support or higher resistance origin may
  replace a nearby fit with at least as many and as recent contacts, same direction, comparable
  spans, half the longer contact span, 60% of the smaller contact set, and all nine samples within
  1.1 ATR. The survivor keeps its own anchors and fit, and each absorbed family is compared
  directly with the extreme origin (no chaining). The display budget applies first, so merging
  frees slots without refilling. Isolated fits, strict touch tolerance and saved settings are
  unchanged by this pass.

## Chart rendering

The top `maxLinesPerSide` per side render through `IndicatorLineSeries`, null before the earliest
accepted touch and ending at the latest candle. Resistance takes the primary colour ("Resistance
color"), support the secondary ("Support color"). Labels are `R<touches>`/`S<touches>`; width is
1, 2 at three touches, 3 at four or more. The canvas persists nothing new.

## Detector tests

- Frozen fixtures under `docs/benchmarks/auto-trend-generalization-2026-09-12/fixtures/`:
  `tests/automatic-trend-consensus.test.mts` (ON daily and weekly fixtures separately, April 2025
  origin; AAOI, WDC, VST), `tests/automatic-trend-origin.test.mts` (ADBE: February 2024 high
  638.25, mirrored support, scaling, recovered vs open breaks; the recovered weekly case aggregates
  the daily fixture because the weekly one ends before the recovery),
  `tests/automatic-trend-channel-rails.test.mts` (PLTR daily channel rails).
- `tests/chart-auto-trend-line-settings.test.mts` covers the opening-geometry reader against mock
  layout storage: active-pane choice, hidden study, migration, null when nothing to read.
- `tests/e2e/auto-trend-lines.spec.ts` matches the line start to the Pivot Points High Low label on
  daily and weekly charts and switches ON between daily and weekly views.
- `docs/benchmarks/auto-trend-consensus-2026-09-12/` and `auto-trend-generalization-2026-09-12/`
  (60 symbols) are regressions and diagnostics, not claims of discretionary-line parity or of
  point-in-time backtests.

## Scanner fields and conditions

- `trendlineResistanceDistance` / `trendlineSupportDistance`: signed % from the live price to the
  non-broken line nearest the last close in absolute terms (a valid trend line can sit on either
  side of price after a fresh break, so "lowest resistance" would pick the wrong one;
  `tests/scanner-levels.test.mts` pins it). Positive: line ahead; negative: through.
- Columns per settings set: `ATLR`/`ATLS` line price at the last bar (the % uses the live price at
  match time); `ATLRX`/`ATLSX` previous `close - line`, stored already differenced because its side
  owns both numbers; only its sign is read (by the cross conditions), the magnitude is not a
  contract; `ATLRT`/`ATLST` latest candle range touches any retained line; `ATLRC<i>`/`ATLSC<i>` one
  per retained line (up to 8); `ATLOK` ready marker. Custom geometry adds `@<seven values>`; a
  non-daily timeframe adds `|1W` etc.
- `crosses`/`crossesUp`/`crossesDown`: `price - line` changes sign between the previous bar and now
  (the `matchesScannerTargetFilter` rule for price crossing SMA50). `crossesUp` on resistance is the
  breakout, `crossesDown` on support the breakdown. No typed value.
- `touches` checks the latest candle against every retained line; `near` compares the live price
  with every retained line, boundary inclusive, and matching, displayed distance, sort and export
  use that same candidate. Legacy rows without candidates use the base level; signed comparisons
  and crosses use the nearest-close line.
- A negative distance is always a fresh break (1.5 ATR, `min(5, pivotBars)` closes). Finding an
  older breakout needs an as-of re-run; deliberately not built.
- Each request reads `lookbackBars + 100` warm-up bars (`TRENDLINE_WARMUP_BARS`, so Wilder ATR
  settles before the pivot-eligibility window opens), up to 50,100. On the per-scan path the
  1.5 s latency budget charges trend lines 3.3 ms per symbol per 1,000 bars, so a deep lookback
  lowers the candidate count down to a floor of 200 symbols (`MIN_INTERACTIVE_SYMBOLS`); every
  lookback above the snapshot cap is on that floor, so it costs request time (the cost model gives
  about 10 s just above the cap). Memory stays bounded by `BATCH_CANDLE_BUDGET`. See
  [scanner-engine.md](scanner-engine.md).
- `tests/scanner-levels.test.mts`: parity with `computeIndicatorSeries('auto-trendlines')` and a
  loose cost guard (under 120 ms per symbol on 850 bars).

## Scanner settings (`trendlineOptions`)

- `ScannerFieldFilter.trendlineOptions` carries the seven settings. `parseScannerTrendlineOptions`
  rejects unknown keys, non-numbers, out-of-range or non-integer values (only `atrTolerance` is
  fractional) and anything normalization would change; it never clamps. Default geometry stays
  implicit, so default columns and saved identities are unchanged.
- Geometry is part of request dedup (one per timeframe + signature), synthetic columns, value-cache
  keys, filter identity (`field:timeframe@signature`), sorting and export resolution.
- Component owns drafts, pure helper validates (the scanner editors' usual split). The parent
  commits only valid filters; close discards drafts; presets keep settings. The editor offers every
  scanner timeframe, reset-to-defaults and inline validation, with legacy quick conditions beside
  the Touching line and Near presets. A new filter opens on `near` 1. Different geometries coexist
  on one side and timeframe; result columns are keyed by filter identity and show their parameters.
  Design: `design/gallery/components/scanner-trendline-editor.html`.
- Custom settings do not imply complete history: candidate limits and incomplete-history notices
  still apply on the per-scan path.
- Inputs use the chart's labels and order (pivot, lookback, touches, lines, the two lengths, ATR
  last). `tests/scanner-trendline-editor.test.mts` pins them to a fixed list matching
  `SETTING_LABEL_OVERRIDES['auto-trendlines']` and the dialog order (it does not import the
  dialog, so a dialog reorder alone does not fail it). It also guards draft validation (typed text
  kept, shared minimum lookback, reversed lengths, `near` tolerance 0 allowed) and the storage and
  display contracts below: defaults stay implicit, a chart seed is explicit only when it differs
  from the shipped defaults, the `/scanner` opening geometry is not announced as custom, one
  filter has two sides.
- `tests/scanner-trendline-options.test.mts` guards the identity and cache contracts: stable
  distinct columns, filter identities, sorts and deduplicated requests; input limits at every
  scanner boundary; near vs touch; signed distance and crosses with independent custom keys;
  lookback + warm-up history, failing closed when short; service history and cache isolation of
  several geometries on one symbol/timeframe; preset round-trips resetting stale geometry sorts;
  live-quote line choice for `near`. `tests/e2e/scanner.spec.ts` (`addTrendlineFilter`) covers
  inputs, the Side control, presets, cancel, coexistence and compact viewports.

## One filter with a side control

The catalog lists one `Distance to support/resistance (Auto Trend Lines) %`; a `Side` select sits
in the one-tap sheet's `Auto Trend Lines parameters` row (sets `editingField`, so heading, presets
`Breaking out now`/`Breaking down now` and hints follow) and atop the manual editor (sets
`draft.field`, calls `onFieldChange`; keyed without side so typed settings survive).

- One row: `FILTER_LABELS` (`features/scanner/lib/scanner-config.ts`) gives both fields the same
  label and the catalog group lists only `trendlineResistanceDistance`; the support field is
  reached through `Side`. Distinct labels or listing both fields would bring back two rows.
- Both fields, column families and saved shapes remain; `FILTER_RAIL_LABELS` keeps `Trend % to R`
  and `Trend % to S`. Flipping a saved chip's side swaps it, because `commitFieldFilter` removes by
  `editingFilterIdentity` first.

## Opening geometry

- A new filter opens on the chart's study: `readChartAutomaticTrendLineOptions` reads the
  identity-scoped layout cache (`procharting.chartLayouts:user:<id>`, or `:guest` when signed out)
  through `lib/chart-layout-storage.ts` (shared so `/scanner` does not import across features;
  `features/chart/lib/` re-exports it), picks the instance on the active layout's active pane
  (else any; hidden counts), migrates and resolves it.
  `ScannerClient` reads it when the editor opens, never during render, so hydration never depends
  on `localStorage` and a change just made on the chart is picked up.
- With no study, it opens on `SCANNER_TRENDLINE_DEFAULT_OPTIONS`. That is a separate constant on
  purpose: `AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS` is the server baseline for an absent
  `trendlineOptions`, the empty signature behind bare `ATLR`/`ATLS`, and the chart default; moving
  it would re-point every saved scan without geometry.
- Only a new filter takes the seed (`editingExistingFilter` absent); a reopened chip keeps its own
  geometry, though "Reset defaults" restores the seed. The test is whether `editingExistingFilter`
  exists, never whether the filter carries `trendlineOptions`: a chip saved on the defaults carries
  none and must keep screening the defaults.
- Storage: `isCustomTrendlineGeometry` / `hasCustomTrendlineOptions` compare with the shipped
  constant; equal geometry stays implicit and registers no set, anything else is a real custom set.
  It is never clamped: a scanner that silently searched a geometry the chart is not drawing is the
  failure the chart seed removes. The scanner opening geometry is not the shipped constant, so a
  filter opened with no chart study (or on any non-default chart study) stores its geometry. When
  its lookback fits the snapshot cap and its interval is maintained (see Snapshot coverage), it
  registers a `scanner_trendline_settings` row, counts against the cap of four, and its first scan
  sweeps the interval. A chart lookback above the cap stores its geometry but registers nothing and
  runs on the per-scan path with its traded-value candidate cap and notice; do not clamp it to fit.
  Display therefore asks its own question: `showsCustomTrendlineGeometry`
  compares with `SCANNER_TRENDLINE_DEFAULT_OPTIONS`, so a chip does not announce geometry the
  screen handed over, and decides the "Custom settings" suffix, the summary and whether a reopened
  chip lands on settings or the one-tap list. The editor's `Defaults`/`Custom` badge reads against
  what Reset would restore; the settings panel opens whenever a filter carries geometry.
- Gap: the cache is per browser; the Supabase `chart_layouts` row is not read (an async seed would
  land after the editor opened), so another device's study is not seen.

## Snapshot coverage for every stock

- A per-scan rebuild in `refine.ts` fits only a few hundred traded-value-ordered candidates in its
  1.5 s budget, so trend lines live in the snapshot beside Supertrend, MACD divergence and S/R Vol.
- `public.scanner_trendline_settings` (migration 031) holds `(venue, interval, signature, options)`.
  `runScan` registers what its filters name, limited by `snapshotTrendlineRequests` to maintained
  intervals within the bar cap; the refresh worker computes every registered set per series.
  Signature = `scannerTrendlineOptionsSuffix()`, empty for defaults. Snapshot keys carry no
  timeframe suffix.
- `config.ts`: `SCANNER_TRENDLINE_MAX_SETS` 4 per venue/interval (LRU eviction),
  `SCANNER_TRENDLINE_SETTINGS_TTL_MS` 7 days, `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS` 15,100 (the
  15,000-bar opening geometry plus warm-up). A larger lookback registers nothing and stays on the
  per-scan path with its traded-value candidate cap and notice. Cost grows with lookback: the
  `refine.ts` model charges 3.3 ms per symbol per 1,000 bars, about 50 ms at 15,000 bars and
  165 ms at the 50,000-bar maximum
  ([scanner-engine.md](scanner-engine.md#per-scan-conditions-refinets)).
- A new set re-queues every series of its interval from `scanner_metrics` (on a closed market no
  candle would). The worker reads the widest history any set needs and each set computes from its
  own `requiredTrendlineBars` slice, so stored values equal a per-scan rebuild.
- `ATLOK<signature>` is written before any candle is read, whenever the geometry ran, lines or not.
  A stock with no valid line and a stock the sweep has not reached both store no level; without
  the marker a filling set would read as "no matches" instead of "not searched yet". It is written
  even for a one-bar series, otherwise one new listing would hold every scan incomplete.
  `runScan` reports fill progress and
  a new set stays pending until its first sweep; strict exports and jobs refuse while filling (as
  for SNR). No truncation warning applies.
- Sweeps are claimed (`swept_at`, migration 032, `SCANNER_TRENDLINE_SWEEP_RETRY_MS` 5 min), see
  [scanner-engine.md](scanner-engine.md). Registration rewrites `options`, so a row whose settings
  no longer derive its signature becomes readable again; skipped rows are logged.
