# Task: Add a "3 EMAs" indicator to the chart

Give the chart a single indicator that plots **three exponential moving averages** (fast /
medium / slow) on the price pane. This is what users reach for when they ask for "triple
EMA" and are surprised that the built-in **Triple EMA (TEMA)** — correctly, and exactly
like TradingView — draws only one line.

## Investigation and design

- `TEST/binance-chart-test/lib/indicators.ts` is the whole chart-side indicator engine.
  `ma-ribbon` (4 SMAs) and `ema-cross` (2 EMAs) prove the multi-line pattern; a 3-line
  indicator needs no new rendering, legend, or settings-dialog code.
- The settings dialog in `app/page.tsx` is generic: it derives every input from the
  definition's `defaults` keys (`canEditPeriod2/3`, `secondaryColor`, `tertiaryColor`…).
  Declaring `period/period2/period3 + source + 3 colors` therefore yields the full
  Inputs/Style UI for free. No new UI component → the `design/` gallery flow does not apply.
- The picker searches `name`, `shortName` and `description` and sorts by `name`. Putting
  "triple" in the description makes the new indicator surface for the exact search that
  caused the original confusion, right beside Triple EMA (TEMA).
- Naming: call it **3 EMAs** (`shortName` "3 EMA"), *not* "Triple EMA Lines", so it can
  never be mistaken for TEMA. Internal id/formula `ema-triple`.
- Defaults: 9 / 21 / 50 on close — the standard fast/medium/slow set, consistent with
  `ema-cross`'s existing 9 / 21. Colors reuse the palette already in the file:
  `#2962ff` blue → `#ff6d00` orange → `#f23645` red (fast → slow).
- No cross markers: the ask is three lines, and `EMA Cross` already covers markers.
- Scope is the chart only. The scanner's EMA-cross filters are a separate subsystem and are
  deliberately left untouched.

## Checklist

- [x] 1. Add `'ema-triple'` to the `IndicatorFormula` union.
- [x] 2. Add the `case 'ema-triple'` branch to `computeIndicatorSeries` returning three EMA lines.
- [x] 3. Add the `ema-triple` entry to `INDICATOR_DEFINITIONS` (name, description, defaults).
- [x] 4. Add `ema-triple` to the `${period} ${period2} ${period3}` legend-label group.
- [x] 5. Add `SETTING_LABEL_OVERRIDES` (Fast / Medium / Slow length).
- [x] 6. Add `COLOR_LABEL_OVERRIDES` (Fast / Medium / Slow EMA).
- [x] 7. Extend `tests/indicators.test.mts` with an `ema-triple` case checked against the
      independent naive EMA reference.
- [x] 8. Run the indicator test suite and TypeScript check.
- [x] 9. Verify in the running app with the browser + devtools: picker entry, three lines
      render, legend shows three values, settings dialog shows three lengths and three
      colors, editing a length re-renders.
- [x] 10. Fix the pre-existing autoscale stack-overflow crash found during verification.
- [x] 11. Update `ARCHITECTURE.md` with the autoscale min/max invariant.
- [x] 12. Clean up browser artifacts and the dev server, complete the review, commit.

## Review

### Changes made

**1. The feature — `3 EMAs` (`ema-triple`), entirely in `lib/indicators.ts`.**
Six small additions following the existing `ma-ribbon` / `ema-cross` pattern:

| Site | Addition |
| --- | --- |
| `IndicatorFormula` union | `'ema-triple'` |
| `computeIndicatorSeries` | three lines, labelled `EMA 9` / `EMA 21` / `EMA 50` |
| `INDICATOR_DEFINITIONS` | name "3 EMAs", shortName "3 EMA", Trend, price pane, 9/21/50 close |
| legend settings label | `${period} ${period2} ${period3}` |
| `SETTING_LABEL_OVERRIDES` | Fast / Medium / Slow length |
| `COLOR_LABEL_OVERRIDES` | Fast / Medium / Slow EMA |

No app-code, CSS, or design-token changes were needed: the renderer, legend, and settings
dialog are all data-driven off the definition, so the indicator picks up the existing UI
verbatim. Because "triple" appears in its description, searching "triple" now lists
**3 EMAs** above **Triple EMA (TEMA)** — the confusion that prompted this task.

**2. A pre-existing crash found while verifying, in `app/page.tsx`.**
Switching to 1H (≈70k bars) and zooming threw
`RangeError: Maximum call stack size exceeded` at `drawChart` →
`Math.min(...rangePrices)`. Root cause: the autoscale arrays grow with the visible bar
count (two per candle, plus one per visible indicator line per candle), and spreading
them as call arguments overflows the engine's ~65k argument limit. **Reproduced on a
clean chart with only the default Volume + SMA 20, so it predates this task** — but the
new indicator contributes three values per bar instead of one, so it lowers the
threshold. Added loop-based `minOf`/`maxOf` helpers and routed all eight per-bar min/max
sites through them (price autoscale, both oscillator autoscale paths, both volume maxima,
baseline midpoint, visible high/low). Behaviour is identical, including the empty-array
and `, 1` seed cases. The remaining spread calls operate on bounded arrays (layout
options, text lines, drawing anchors) and were left alone.

### Verification

- `npx tsx tests/indicators.test.mts` — 96,578 checks pass, including a new `ema-triple`
  case: three lines, exact match against the independent naive EMA reference for 9/21/50,
  three distinct colors, no markers, custom lengths 12/26/200 flowing into both math and
  labels, and an assertion that it differs from the single TEMA line.
- `pnpm test` (strategy, expressions, shared indicators, symbol expressions, scanner) — all pass.
- `npx tsc --noEmit` clean; `npx eslint app/page.tsx lib/indicators.ts` clean;
  `pnpm build` succeeds.
- Browser: added **3 EMAs** on BTC/USDT. Three lines render (blue 9 / orange 21 / red 50),
  legend reads `3 EMA 9 21 50` with three values, Settings → Inputs shows Fast/Medium/Slow
  length + Source, Style shows the three named colors with visibility and width controls.
  Slow length 50 → 200 re-rendered live; Cancel restored 50; the indicator survives reload.
- Crash fix confirmed: the 1H switch + zoom that previously threw now renders cleanly with
  the three EMAs active, and the console reports no errors.
- The first `pnpm build` failure (`Cannot find module for page: /api/mcp`) was the known
  `.next` corruption from building while the dev server runs — it passed after
  `rm -rf .next` with the dev server stopped.

### Deliberately not done

No scanner filter and no cross markers (`EMA Cross` already covers crossovers). Triple EMA
(TEMA) is untouched: it remains a single line, which is correct and matches TradingView.
