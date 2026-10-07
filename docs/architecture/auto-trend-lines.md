# Automatic trend lines

The `auto-trend-lines` chart study, its shared detector, and the scanner's Auto Trend Lines filters
(fields, settings, opening geometry, snapshot coverage). Paths starting `features/`, `lib/` or
`tests/` are relative to `app/procharts/`; other paths are relative to the repository root.

## Ownership

- `packages/scanner-core/src/indicators.ts`: the pure detector `calculateAutomaticTrendLines`,
  option defaults, limits, normalizer, settings mapping and migration.
- `lib/indicators.ts`: catalog entry `auto-trend-lines` (formula `auto-trendlines`).
- `packages/scanner-core/src/trendlines.ts`: scanner values, columns and snapshot values
  (`lib/scannerTrendlines.ts` re-exports what the app uses).
- `packages/scanner-core/src/query.ts`: column keys, option parsing, signatures, filter identity.
- `services/scanner/src/`: `refine.ts` (per-scan path), `snapshot-worker.ts` and
  `snapshot-calculation.ts` (snapshot path), `trendline-settings.ts`, `scan.ts`, `config.ts`;
  migrations `031_scanner_trendline_settings.sql` and `032_scanner_trendline_sweep_state.sql` in
  `infra/supabase/migrations/`.
- Scanner UI: `features/scanner/components/scanner-trendline-editor.tsx` (drafts),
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
- The chart draws the top `maxLinesPerSide` per side through `IndicatorLineSeries` from the earliest
  accepted touch to the latest candle: resistance in the primary colour, support in the secondary,
  labelled `R<touches>`/`S<touches>`, wider with more touches. The canvas persists nothing new.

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

- The lookback minimum comes from `getAutomaticTrendLineMinimumLookbackBars`; the maximum equals
  `MAX_CANDLE_SERIES_LENGTH`. The chart reads what the pane holds and fetches nothing extra.
- Length 0 means automatic minimum (`4 * pivotBars`) and no maximum. Positive bounds filter the
  confirmed touch span; a maximum below the minimum is raised to it; whole structures are filtered,
  never cropped. Lookback stays the search horizon; old layouts read 0 without migration.
- `automaticTrendLineOptionsFromSettings` is the only `period…`-slot mapping, and the shared
  normalizer owns every bound, so the UI cannot show or save a value other than the one computed.
  The dialog keeps incomplete input as a string draft and applies valid values live; blur, Enter or
  Ok clamps and syncs the dependent minimum lookback.
- `AUTOMATIC_TREND_LINE_SETTINGS_VERSION` = 3 (v2: lookback 250 to 750; v3: lines per side 2 to 3).
  Each promotion is gated on its own version, never "older than current", so a later bump cannot
  overwrite a value the user chose since. Local ingestion rewrites upgraded layouts/templates at
  once; cloud rows wait for the normal sync write-back, so the migration does not repeat.

## Detector rules

- Anchors are confirmed pivots plus a half-strength set for steep trends whose pullbacks never
  become full pivots; a shallow fit yields to a full-strength fit on the same path unless it starts
  at the move origin. Move origins are Pivot Points High Low pivots inside the lookback, at 5x the
  configured strength below weekly bars.
- `minTouches` independent touches are required (nearby contacts count once, so one consolidation
  cannot confirm a long line twice). Minimum confirmed span is `4 * pivotBars`.
- Contact tolerance is `atrTolerance` x ATR14; breaks ignore it. A wick over 1.5 ATR through, or
  more than `min(5, pivotBars)` consecutive closes beyond a fixed recovery band, breaks the line.
  Exception: a descending resistance or ascending support anchored at the move origin may recover a
  larger break once the last close is back inside the band, if at most 10% of its candles pierce it;
  the other checks still apply (`automatic-trend-origin.test.mts`). Further checks reject
  ancient-to-recent endpoint coincidences and cap projection age.
- Reach: within 6 x `min(current ATR, last-touch ATR)` of the last close, so a recent volatility
  spike cannot revive a stale level. A broken line uses only current ATR, as the gap to it measures
  the move that broke it, so a line out of reach while holding can first appear when broken.
- A rising resistance or falling support drifting away from price needs extra corroboration, else it
  is rejected; without this floor `maxLinesPerSide` would act as a quota filled by leftovers after a
  real break. Directionless levels belong to [support-resistance.md](support-resistance.md).
- Contact in progress: the newest contact never confirms as a pivot, so one unconfirmed cluster is
  appended while the last candles hold near the line. Nothing else is loosened and `touchIndices`
  keep confirmed clusters only. A live member represents its family only with at least the seed's
  touches (the preference never crosses families), so a currently touched minor fit cannot displace
  a longer structure.
- Forming contact: a contact needs `contactBars = max(2, ceil(pivotBars / 2))` candles after it,
  so a swing that price has already turned on is otherwise invisible for that long. The extreme of
  those candles counts as one more touch for strict pairs once 2 candles follow it (the last may
  still be forming, as for every pivot) without reaching past it, it is within the contact
  tolerance, and the last close is clear of the line by more than that tolerance. It yields to a
  live visit and stays out of `touchIndices`. At pivot strength 2-4 it never applies. Lines
  typically appear `contactBars - 2` candles before their swing confirms. When a later candle takes
  the swing out, or the last close falls back inside the tolerance, the line loses the touch and
  disappears instead of turning broken; a line already broken before the swing is rejected a couple
  of candles sooner. Measured in `docs/benchmarks/auto-trend-forming-contact-2026-10-07/`. A
  one-candle version failed three ON consensus tests.
- Broken lines: a break after the last touch keeps the line, flagged `broken` with `breakIndex`, for
  `4 * pivotBars` bars past the break in force; recovery clears it. A break at or before the last
  touch rejects the fit. A broken line must pass the recovered-break share over its life before the
  break in force, so a path rejected while it holds is not accepted on the bar it breaks. Broken
  lines rank behind every holding line, never represent a family with a holding fit and never beat a
  holding line in consolidation. Gotcha: a comment in `trendlines.ts` says the chart draws them
  dashed; the adapter draws them solid.
- Channel rails: an out-of-reach line is drawn only as a rail parallel to an opposite-side line
  (wedges rejected). Rail reach adds the channel width to the 6 ATR, because after price leaves
  through one rail the far rail is what shows the channel that broke. Rails are chosen after the
  near lines and fill only slots those left, so they never change which near line is drawn. A rail
  whose partner is broken carries its `breakIndex`, ages out with it and is ignored by the scanner.
- Ranking: candle-edge contacts, then quality, then deterministic geometry; one representative per
  family, and established full-strength families get display slots first. Consolidation may let the
  extreme move-origin fit replace a comparable nearby one; merging frees slots, never refills.
  The cap is applied before that merge, so a merged member uses up a slot and `maxLinesPerSide` 3
  can draw 2 while a valid fourth line waits (COST weekly: one more slot shows it).
- Known gap, family merging: `duplicate()`'s geometry vote (7 of 9 samples within each sample's
  ATR) passes for two lines that share an anchor and cross there, because the samples straddle the
  crossing, and `eligible` chaining extends the family. Projected on COST weekly by appending flat
  synthetic weeks: the 874.26 line (slope 0.72 per bar) is absorbed about three weeks out by a
  steeper live member (1.65) through the same 2025-12-15 low. A plain rotation guard changed the
  line set on about 40% of corpus charts and failed two ON consensus tests, so it needs its own
  design.
- Tests on frozen fixtures (`docs/benchmarks/auto-trend-generalization-2026-09-12/fixtures/`):
  `tests/automatic-trend-consensus.test.mts`, `tests/automatic-trend-origin.test.mts` (the recovered
  weekly case aggregates daily bars; the weekly fixture ends before the recovery),
  `tests/automatic-trend-channel-rails.test.mts`, `tests/automatic-trend-forming-contact.test.mts`
  (its own fixture folder), all in `test:indicators`, which CI runs since 2026-10-07.
  `tests/e2e/auto-trend-lines.spec.ts` matches the
  line start to the Pivot Points High Low label on daily and weekly charts and switches ON between
  them. `docs/benchmarks/auto-trend-consensus-2026-09-12/` and the generalization folder are
  regressions and diagnostics, not claims of discretionary-line parity or point-in-time backtests.

## Scanner fields and conditions

- `trendlineResistanceDistance` / `trendlineSupportDistance`: signed % from the live price to the
  non-broken line nearest the last close (after a fresh break a valid line can sit on either side,
  so "lowest resistance" would pick the wrong one). Positive: line ahead; negative: through.
- Columns per settings set: `ATLR`/`ATLS` line price at the last bar; `ATLRX`/`ATLSX` previous
  `close - line`, only its sign is read; `ATLRT`/`ATLST` touch; `ATLRC<i>`/`ATLSC<i>` one per
  retained line (up to 8); `ATLOK` ready marker. Custom geometry appends `@<seven values>`, a
  non-daily timeframe `|1W` etc.
- `crosses`/`crossesUp`/`crossesDown`: `price - line` changes sign since the previous bar (the
  `matchesScannerTargetFilter` rule for price crossing SMA50). `crossesUp` on resistance is the
  breakout, `crossesDown` on support the breakdown; crosses take no typed value.
- `touches` matches when the latest candle touches any retained line. `near` compares the live price
  with every retained line, boundary inclusive, and uses the line nearest the live price for match,
  distance, sort and export (rows without `ATLRC<i>`/`ATLSC<i>` fall back to the base level). Every
  other operator, `touches` included, reads distance, sort and export from the nearest-close line,
  which signed comparisons and crosses test.
- Broken lines are dropped before any column is written, because a break screen asks which level is
  in force now. A negative distance is therefore always a fresh break; finding an older breakout
  needs an as-of re-run, deliberately not built.
- Each request reads `lookbackBars + 100` warm-up bars (`TRENDLINE_WARMUP_BARS`) so Wilder ATR
  settles before the pivot window opens. `tests/scanner-levels.test.mts` pins the nearest-close
  choice, parity with `computeIndicatorSeries('auto-trendlines')` and a loose cost guard.

## Scanner settings and side control

- `ScannerFieldFilter.trendlineOptions` carries the seven settings. `parseScannerTrendlineOptions`
  rejects anything invalid or that normalization would change; it never clamps. Default geometry
  stays implicit, so default columns and saved identities are unchanged. Geometry is part of dedup,
  columns, cache keys, filter identity (`field:timeframe@signature`), sorting and export.
- The component owns drafts, the pure helper validates, the parent commits only valid filters; close
  discards drafts and presets keep settings. A new filter opens on `near` 1; different geometries
  coexist on one side and timeframe; result columns are keyed by filter identity and show their
  parameters. Custom settings do not lift per-scan candidate limits or notices. Design:
  `design/gallery/components/scanner-trendline-editor.html`.
- One catalog row with a `Side` select: `FILTER_LABELS` gives both fields one label and the catalog
  lists only `trendlineResistanceDistance`; distinct labels or listing both would bring back two
  rows. Both fields, column families and saved shapes remain; `FILTER_RAIL_LABELS` keeps
  `Trend % to R` and `Trend % to S`. The manual editor is keyed without the side, so typed settings
  survive a flip; flipping a saved chip's side swaps it, because `commitFieldFilter` removes by
  `editingFilterIdentity` first.
- `tests/scanner-trendline-editor.test.mts` pins labels and order to the chart dialog's without
  importing it (a dialog reorder alone does not fail it) and guards drafts and the storage/display
  rules. `tests/scanner-trendline-options.test.mts` guards identity, dedup, cache isolation,
  short-history fail-closed, preset round-trips and the live-quote line choice for `near`;
  `tests/e2e/scanner.spec.ts` (`addTrendlineFilter`) the editor UI.

## Opening geometry

- A new filter opens on the chart's study: `readChartAutomaticTrendLineOptions` reads the
  identity-scoped layout cache through `lib/chart-layout-storage.ts` (in `lib/` so `/scanner` does
  not import from `features/chart`, whose `lib/` re-exports it), prefers the active pane's instance
  (hidden counts) and migrates it. `ScannerClient` reads it when the editor opens, never during
  render, so hydration never depends on `localStorage` and a chart change just made is picked up.
  `tests/chart-auto-trend-line-settings.test.mts` covers the reader against mock layout storage:
  active pane, hidden study, migration, null when nothing to read.
- With no study it opens on `SCANNER_TRENDLINE_DEFAULT_OPTIONS`, separate on purpose:
  `AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS` is the chart default and the server baseline for an absent
  `trendlineOptions`; moving it would re-point every saved scan without geometry.
- Only a new filter takes the seed; a reopened chip keeps its geometry ("Reset defaults" restores
  the seed). The test is whether `editingExistingFilter` exists, never whether the filter carries
  `trendlineOptions`: a chip saved on the defaults carries none.
- Storage (`isCustomTrendlineGeometry`) compares with the shipped constant; anything else is a real
  custom set, never clamped, because a scanner silently searching a geometry the chart is not
  drawing is the failure the seed removes. The scanner opening geometry is not the shipped constant,
  so a filter opened with no chart study is stored as custom and, within the snapshot cap on a
  maintained interval, registers a settings row counted against the cap of four. A lookback above
  the cap stores its geometry but registers nothing and runs per-scan; do not clamp it to fit.
- Display (`showsCustomTrendlineGeometry`) compares with `SCANNER_TRENDLINE_DEFAULT_OPTIONS`, so a
  chip does not announce geometry the screen handed over. It decides the "Custom settings" suffix,
  the summary and whether a reopened chip lands on settings or the one-tap list; the editor's
  `Defaults`/`Custom` badge reads against what Reset would restore. The settings panel opens
  whenever a filter carries geometry.
- Gap: the cache is per browser; the Supabase `chart_layouts` row is not read (an async seed would
  land after the editor opened), so another device's study is not seen.

## Snapshot coverage for every stock

- A per-scan rebuild fits only a few hundred candidates in the 1.5 s budget (3.3 ms per symbol per
  1,000 bars), so trend lines live in the snapshot. A lookback above the snapshot cap runs per-scan
  on the 200-symbol floor (`MIN_INTERACTIVE_SYMBOLS`), so it is slow (about 10 s per request just
  above the cap); memory stays bounded by `BATCH_CANDLE_BUDGET`
  ([scanner-engine.md](scanner-engine.md#per-scan-conditions-refinets)).
- `public.scanner_trendline_settings` holds `(venue, interval, signature, options)`. `runScan`
  registers what its filters name, limited by `snapshotTrendlineRequests` to maintained intervals
  within the bar cap; the worker computes every registered set per series. The signature is
  `scannerTrendlineOptionsSuffix()`, empty for defaults; snapshot keys carry no timeframe suffix.
- Env (`config.ts`): `SCANNER_TRENDLINE_MAX_SETS` 4 per venue/interval (LRU eviction),
  `SCANNER_TRENDLINE_SETTINGS_TTL_MS` 7 days, `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS` 15,100 (the
  opening geometry plus warm-up), `SCANNER_TRENDLINE_SWEEP_RETRY_MS` 5 min.
- A new set re-queues every series of its interval (on a closed market no candle would). Each set
  computes from its own `requiredTrendlineBars` slice, so stored values equal a per-scan rebuild.
- `ATLOK<signature>` is written before any candle is read, whenever the geometry ran, even for a
  one-bar series; otherwise a filling set reads as "no matches" and one new listing would hold every
  scan incomplete. As for SNR, `runScan` reports fill progress, a new set stays pending until its
  first sweep, strict exports and jobs refuse while filling, and no truncation warning applies.
- Sweeps are claimed (`swept_at`, migration 032), see [scanner-engine.md](scanner-engine.md).
  Registration rewrites `options`, so a row whose settings no longer derive its signature becomes
  readable again; skipped rows are logged.
