# Task: Add EMA Cross up/down filters to the scanner

Bring the chart's built-in **EMA Cross** signal into the stock scanner with the same
crossover semantics: the short EMA crosses from at/below the long EMA to above it for
**Crossed up**, or from at/above to below it for **Crossed down**.

## Investigation and design

- The chart's `ema-cross` indicator defaults to 9 / 21 and emits a marker when the two EMA
  differences change sign, including a move away from exact equality.
- Scanner technicals already support length/timeframe parameters, on-demand TradingView
  columns, preset persistence, API/MCP validation, and stock-only provider enforcement.
- TradingView's scanner was verified live to return current and previous values for both
  daily (`EMA9`, `EMA9[1]`) and intraday (`EMA9|60`, `EMA9[1]|60`) EMA columns.
- Model EMA Cross as a canonical technical field with `length` (fast), `length2` (slow),
  `timeframe`, `operator: "is"`, and `value: "up" | "down"`. This preserves the existing
  filter operator contract while giving the UI a dedicated Direction selector.
- Fetch all four values atomically for each active EMA Cross filter and evaluate the signal
  locally. Never substitute “fast is above/below slow,” because that would match an ongoing
  trend instead of a crossover on the latest bar.

## Checklist

- [x] 1. Trace the chart EMA Cross math and the scanner UI/API/provider/preset/MCP flow.
- [x] 2. Verify TradingView current/prior EMA column syntax for daily and intraday data.
- [x] 3. Extend the shared scanner model with EMA Cross parameters, validation, identity,
      dynamic-column collection, and exact up/down evaluation.
- [x] 4. Extend the provider dynamic-column budget and MCP filter schema for the second EMA
      length without weakening existing request bounds.
- [x] 5. Add EMA Cross to the Technicals catalog and quick rail with Fast length, Slow length,
      Timeframe, and Direction controls plus a clear applied-filter summary.
- [x] 6. Add focused unit coverage for column names, normalization, validation, deduplication,
      and crossover direction/equality behavior.
- [x] 7. Add focused Playwright coverage for discovery, defaults, request serialization,
      applied summary, edit/restore behavior, both directions, and mobile containment.
- [x] 8. Update `ARCHITECTURE.md` with the two-series, prior-bar signal path.
- [x] 9. Run scanner tests, full unit tests, TypeScript, lint/build checks, Playwright, and
      DevTools console/network inspection against the real app.
- [x] 10. Remove temporary browser artifacts, review the diff, complete the review below,
      commit, push, and confirm a clean worktree.

## Review

### Changes made

- Added canonical `emaCross` scanner filters with the chart's 9 / 21 defaults, configurable
  fast/slow lengths and timeframe, and `up` / `down` direction values.
- Added exact latest-bar signal evaluation from fast/slow EMA values on the current and prior
  bar. Ongoing above/below relationships do not match; departures from exact equality match
  the chart indicator's marker behavior.
- Extended dynamic TradingView column collection to request all four values atomically, kept
  whole-filter admission within a bounded nine-column budget, and retained existing base-column
  reuse, cache bounding, in-flight deduplication, and stock-only failure behavior.
- Added `length2` validation and serialization at the browser API, saved-preset, and MCP
  `scan_market` boundaries. Exact duplicate calculations remain collapsed by filter identity.
- Added EMA Cross to the scanner quick rail and Technicals catalog. Its editor presents Fast
  length, Slow length, Timeframe, and Crossed up/down Direction controls; equal periods are
  rejected in validation and disabled in the UI. Applied chips show both lengths, timeframe,
  and direction.
- Updated `ARCHITECTURE.md` with the current/prior-bar signal path and column budget.

### Verification

- Live TradingView probe confirmed `EMA9`, `EMA21`, `EMA9[1]`, and `EMA21[1]`, plus intraday
  history syntax such as `EMA9[1]|60`.
- Scanner unit suite passed with new coverage for mapping, validation, deduplication, request
  normalization, up/down crosses, equality, and rejection of an ongoing trend.
- Full app unit suite passed.
- App TypeScript check passed with no errors.
- ESLint passed for every changed production and Playwright TypeScript file. The standalone
  `.mts` scanner test is intentionally outside the ESLint tsconfig and is executed directly by
  the passing scanner test script.
- Next.js production build passed.
- Standalone MCP bundle build passed.
- Full scanner Playwright suite passed, including the new desktop/mobile EMA Cross flow.
- Real local scanner API returned 201 EMA 9/21 daily cross-up matches and 271 cross-down
  matches with no provider warnings; the two directions returned different leading symbols.
- In-app Playwright/DevTools verification confirmed the real editor defaults and controls,
  applied both live directions, found no horizontal page overflow, and recorded no console or
  runtime warnings/errors.
- Generated Playwright artifacts were removed. No `.env` file was modified.
