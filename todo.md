# TODO: Support & Resistance (Touch Count) Indicator

Goal: price-pane indicator that draws horizontal S/R lines at the levels touched the most
times across the entire loaded chart history, ranked by touch count, shown in the
Indicators tab of the main chart page.

## Checklist

- [x] 1. `lib/indicators.ts`: add `'srtouches'` to `IndicatorFormula` union
- [x] 2. `lib/indicators.ts`: add `calculateTouchSupportResistance` helper + types
  - candidates: `calculatePivotPointsHighLow(candles, pivotBars, pivotBars)`
  - cluster prices within `tolerancePercent` of running mean
  - count touches over ALL candles (bar range overlaps `center ± tolerance`, visits < pivotBars apart = 1 touch)
  - filter `touches >= minTouches`, rank by touches desc (tie: recency), keep top `maxLevels`
- [x] 3. `lib/indicators.ts`: add `case 'srtouches'` in `computeIndicatorSeries`
  - full-width horizontal line per level, width stepped 1→2→3 at 3/6 touches
  - label marker at the level's LAST TOUCH bar: `R <touches>` / `S <touches>` (kind vs last close)
  - `noData: true` when nothing qualifies
- [x] 4. `lib/indicators.ts`: registry entry `sr-touches` in `TECHNICAL_DEFINITIONS`
- [x] 5. `lib/indicators.ts`: legend suffix + `SETTING_LABEL_OVERRIDES` + `COLOR_LABEL_OVERRIDES`
- [x] 6. `tests/indicators.test.mts`: fixture test (41-bar square wave 100↔110, exact touch counts)
- [x] 7. `npx -y tsx tests/indicators.test.mts` — PASSED (111,434 checks); tsc --noEmit clean;
      shared-indicators + scanner-levels suites pass
- [x] 8. Browser verify (Playwright, e2e session-bypass on 127.0.0.1): indicator listed in the
      Indicators tab, adds to chart, draws full-width levels on BTC 1D (9.05K/9.17K/9.3K/9.47K
      support + 62.39K/64.95K resistance), settings dialog shows custom labels, Min touches=100
      live-empties the chart
- [x] 9. `ARCHITECTURE.md`: added "Touch-Count Support and Resistance" section
- [x] 10. Cleanup: screenshots + session .playwright-mcp artifacts removed, dev server stopped

## Review

Implementation and verification completed on 2026-08-14.

- New indicator `sr-touches` (formula `srtouches`) in `app/procharts/lib/indicators.ts`:
  candidates are every pivot high/low of the loaded history, clustered by a running-centre
  merge within `Touch tolerance %`; each cluster's touches are counted over ALL candles (a bar
  whose [low, high] overlaps the band, visits closer than the pivot lookback count once), then
  ranked by raw count. Settings: Pivot lookback bars (10), Max levels (6), Min touches (2),
  Touch tolerance % (0.5), resistance/support colors.
- Levels are drawn as full-width horizontal lines (width steps with touch count) with the
  count badged at the bar of the level's last touch (`R 10` / `S 25`).
- Fix found during browser verification: badges anchored at the final bar are half-clipped by
  the price axis (renderer centre-aligns label text on the bar), so the count was unreadable.
  Anchored to `level.lastIndex` instead — the same pattern `vwsr` uses — confirmed readable on
  chart (`S 25` at the 2020 touch of the 9K support).
- Tests: square-wave fixture asserts both levels, exact touch counts (11 troughs / 10 peaks),
  marker text/position/index, and the min-touches noData path; registry smoke test covers the
  new definition automatically. `tsc --noEmit` clean; shared-indicators and scanner-levels
  suites pass.
- Files: `app/procharts/lib/indicators.ts`, `app/procharts/tests/indicators.test.mts`,
  `ARCHITECTURE.md`, this file.
