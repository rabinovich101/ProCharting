# Hide Bollinger Bands line prices from the price scale

## Root cause

The main chart price-axis renderer in `TEST/binance-chart-test/app/page.tsx` creates a
price-scale badge for every computed line of every visible price-pane indicator whenever
indicator value labels are enabled. Bollinger Bands returns three lines (`Basis`, `Upper`,
and `Lower`) from `TEST/binance-chart-test/lib/indicators.ts`, so adding it produces three
extra price badges by design. There is currently no per-line way for a composite indicator
to opt out of those badges.

## Plan

Keep the fix local to the indicator rendering contract:

- Add an optional `showPriceScaleLabel` flag to `IndicatorLineSeries`; existing indicator
  lines remain visible on the price scale unless they explicitly set it to `false`.
- Set that flag to `false` on all three Bollinger Bands lines only. This leaves their chart
  strokes, fill, legend values, settings, and contribution to automatic price scaling intact.
- Make the main price-axis label loop skip opted-out lines.
- Add a focused indicator-engine assertion and a browser regression assertion proving that
  Bollinger Bands does not increase the main canvas's price-scale label count.
- Document the per-series label-visibility boundary in `ARCHITECTURE.md`.

## Checklist

- [x] 1. Extend the indicator line contract with per-line price-scale label visibility.
- [x] 2. Opt the Bollinger Basis, Upper, and Lower lines out of price-scale badges.
- [x] 3. Respect the visibility flag in the main chart price-axis renderer.
- [x] 4. Add focused automated regression coverage.
- [x] 5. Update `ARCHITECTURE.md` and complete this Review section.
- [x] 6. Run TypeScript, unit tests, Playwright, and browser/devtools verification.
- [x] 7. Clean generated browser artifacts; commit and push the scoped change.

## Review

### What changed

- `IndicatorLineSeries` now has an optional `showPriceScaleLabel` rendering hint. Existing
  lines retain the previous default behavior; only an explicit `false` suppresses a badge.
- Bollinger Bands marks its Basis, Upper, and Lower lines with that opt-out.
- The main price-axis loop ignores opted-out lines. Chart strokes, envelope fill, legend
  values, settings, and autoscale inputs are unchanged.
- The indicator suite asserts that all three Bollinger plots carry the opt-out, and the
  existing price-scale Playwright scenario now verifies that adding Bollinger Bands does
  not increase the rendered main-canvas label count.
- `ARCHITECTURE.md` documents the per-series label-visibility boundary.

### Verification

- `pnpm run typecheck:test` — passed.
- `pnpm test` in `TEST/binance-chart-test` — all existing strategy, shared-indicator, and
  symbol-expression suites passed.
- `npx -y tsx tests/indicators.test.mts` — all 91,642 indicator checks passed.
- Focused Playwright Chromium scenario — passed.
- In-app browser/devtools check with live BTC/USDT data — Bollinger strokes and all three
  legend values rendered; price-scale label count stayed at 2 before and after adding it;
  console warnings/errors: none.
- Generated Playwright result metadata and the browser verification tab were cleaned.

### Scope

No indicator math, saved-layout shape, provider/server route, credential, `.env`, or lower-level
renderer package changed.
