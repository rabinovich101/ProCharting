# Remove price-scale badges from every indicator

## Root cause

The previous Bollinger Bands fix added an optional `showPriceScaleLabel` property to each
computed indicator line and opted out only Bollinger's three plots. The shared price-axis
renderer still builds a badge for every other visible price-pane indicator line, so the
default moving average—and every other overlay that does not set that special flag—continues
to place its latest value on the price scale.

The renderer is the complete shared boundary for built-in and custom price overlays. Fixing
the behavior there guarantees that current and future indicators cannot add price-scale
badges, without changing indicator math, plot strokes, fills, legends, visibility, or
autoscale contribution.

## Plan

- Remove indicator name/value price-scale options from the appearance model and price-scale
  Labels menu so the UI no longer offers controls for a display that must stay disabled.
- Remove the shared renderer loop that converts price-indicator line values into axis badges.
- Retire the obsolete `IndicatorLineSeries.showPriceScaleLabel` contract and Bollinger-only
  annotations now that all price indicators follow one renderer-level rule.
- Expand the browser regression around the user's moving-average example and a composite
  Bollinger overlay, proving that indicator changes do not increase the price-scale badge
  count while their chart legends remain present.
- Update the architecture note to document that indicator values belong to chart legends,
  never the price scale.
- Run focused and project verification, inspect the live UI with Playwright/devtools, clean
  generated artifacts, then commit and push the scoped change.

## Checklist

- [x] 1. Remove indicator price-scale label state, menu rows, and rendering.
- [x] 2. Remove the obsolete per-line opt-out from the indicator contract and Bollinger output.
- [x] 3. Update automated coverage for moving-average and composite price indicators.
- [x] 4. Update `ARCHITECTURE.md` with the renderer-level invariant.
- [x] 5. Run typechecking, indicator tests, and focused Playwright coverage.
- [x] 6. Verify the live chart and browser console with Playwright/devtools.
- [x] 7. Complete this Review, clean artifacts, commit, push, and confirm a clean worktree.

## Review

### What changed

- `TEST/binance-chart-test/app/page.tsx`
  - Removed indicator name/value fields from the normalized price-scale appearance model.
    Older saved snapshots may still contain those keys, but hydration now ignores them, so
    legacy state cannot restore indicator badges.
  - Removed the two indicator-label rows from the price-scale Labels flyout.
  - Removed the renderer loop that converted visible price-overlay line values into axis
    badges. Current price, previous close, high/low, crosshair, and drawing labels are
    unchanged.
- `TEST/binance-chart-test/lib/indicators.ts`
  - Removed the obsolete per-line `showPriceScaleLabel` hint and the Bollinger-only
    annotations. All built-in and custom price indicators now inherit the renderer-level
    no-badge behavior automatically.
- Regression coverage
  - The focused browser scenario changes the default moving average to SMA 200, confirms
    that hiding and showing it does not change the price-scale label count, then repeats
    the assertion after adding the three-line Bollinger overlay.
  - The price-scale appearance scenario now verifies the reduced Labels menu without the
    two retired indicator rows.
- `ARCHITECTURE.md` records the shared invariant and keeps indicator strokes, fills,
  legends, settings, and autoscale contribution explicitly in scope.

### Verification

- `pnpm run typecheck:test` — passed.
- `pnpm test` in `TEST/binance-chart-test` — strategy, shared-indicator catalog, and symbol
  expression suites passed.
- `npx -y tsx tests/indicators.test.mts` — all 91,641 checks passed across the registry,
  including all 86 technical and 26 fundamental definitions.
- Focused Playwright Chromium run — both the indicator/scale scenario and price-scale
  appearance scenario passed.
- Live in-app browser/devtools check against BTC/USDT — SMA 200 and Bollinger strokes plus
  legend values were present, while the main price scale retained only one symbol-price
  badge before and after the SMA change; console warnings/errors: zero.
- Temporary Playwright failure trace/result metadata, the final browser tab, and the local
  development server were removed/stopped after verification.

### Scope

No indicator math, drawing behavior, autoscale inputs, provider/server route, database,
credential, `.env`, or lower-level renderer package changed.
