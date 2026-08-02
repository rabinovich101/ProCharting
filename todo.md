# Task: Add "EMA + MA" and "EMA Cross" indicators

Add two moving-average indicators to the built-in catalog in
`TEST/binance-chart-test/lib/indicators.ts`:

1. **EMA + MA** — one indicator that plots **both** an EMA line and an SMA line, each with
   its own length and color. Lets the user add a single item and get the two most common
   moving averages on the chart together.
2. **EMA Cross** — two EMAs (short/long) with crossover markers. This is the EMA twin of
   the existing `MA Cross` (which uses two SMAs) and is a real gap vs TradingView, whose
   built-in Technicals list carries both.

## Current state (investigated)

Already present, so **not** part of this task: `Moving Average Exponential` (single EMA),
`Moving Average Simple` (single SMA), `Moving Average Weighted`, `Moving Average Ribbon`
(4 SMAs), `MA Cross` (2 SMAs + markers), DEMA, TEMA, HMA, LSMA, ALMA, McGinley, VWMA,
SMMA, VWAP, Median. Catalog is 86 technical + 26 fundamental definitions.

## Design-system note

`design/WORKFLOW.md` governs **UI elements** (chrome, components, tokens). This task ships
no new UI element: the two indicators appear as rows in the existing Indicators picker
(existing menu recipe) and their settings render through the existing data-driven settings
dialog. Line colors are chart **series** colors stored in `settings`, not CSS chrome
tokens — same as every existing indicator. So no gallery page / DESIGN.md promotion is
required. Confirm in step 8 that no new hardcoded colors enter app CSS.

## Design decisions

| Concern | Decision | Rationale |
|---|---|---|
| `EMA + MA` id / formula | `ema-ma` | matches `ma-cross` / `ma-ribbon` naming |
| `EMA + MA` fields | `period` = EMA length (9), `period2` = MA length (21) | reuses existing sanitized period plumbing |
| `EMA Cross` defaults | mirror `ma-cross` exactly (9 / 21, same 3 colors) | consistency with its SMA twin |
| Cross computation | share the `ma-cross` case, pick EMA vs SMA by formula | 3-line change beats duplicating a 30-line case |
| Legend suffix | `{period} {period2}` for both | matches `ma-cross` / `ma-ribbon` (source omitted) |
| Pane / category | `price` / `Trend` | overlays, like every other MA |

## Checklist

- [x] 1. Investigate the indicator catalog, compute switch, legend, settings dialog, tests
- [x] 2. Add `'ema-ma'` + `'ema-cross'` to the `IndicatorFormula` union
- [x] 3. `computeIndicatorSeries`: share `ma-cross` case with `ema-cross`; add `ema-ma` case
- [x] 4. `getIndicatorLegendSuffix`: add both to the `{period} {period2}` group
- [x] 5. Add the two `INDICATOR_DEFINITIONS` entries
- [x] 6. Add `SETTING_LABEL_OVERRIDES` + `COLOR_LABEL_OVERRIDES` so the settings dialog
      reads "EMA length" / "MA length" / "Short EMA" / "Long EMA" / "Crosses"
- [x] 7. Add math assertions to `tests/indicators.test.mts` (EMA+MA lines, EMA-cross
      markers vs an independent reference)
- [x] 8. Verify: `tsc --noEmit`, indicator test suite, `pnpm test`, no new hex in app CSS
- [x] 9. Test in the real app with Playwright + devtools (add both, check legend, lines,
      settings dialog, console errors)
- [x] 10. Review section below; commit, push, clean up artifacts

## Review

### Changes made

Production code is confined to one file — `TEST/binance-chart-test/lib/indicators.ts`
(+46 / −5) — plus test coverage in `tests/indicators.test.mts` (+67). **No app, UI, CSS,
or architecture changes were needed**: the picker, legend, and settings dialog are all
data-driven off `INDICATOR_DEFINITIONS`, so both indicators surfaced with zero UI edits.
ARCHITECTURE.md needed no update (it documents the indicator system, not its catalog).

1. **`IndicatorFormula` union** — added `'ema-ma'` and `'ema-cross'`.
2. **`computeIndicatorSeries`**
   - `case 'ma-cross'` now also serves `'ema-cross'`: it picks
     `exponentialMovingAverageValues` vs `simpleMovingAverageValues` and the `EMA`/`MA`
     line label from the formula. The crossover-marker loop is untouched — sharing the
     case was a 5-line change against duplicating a 30-line block.
   - New `case 'ema-ma'` returns two lines: `EMA {period}` and `MA {period2}`.
3. **`getIndicatorLegendSuffix`** — both formulas joined the existing `'ma-cross'` group
   returning `` `${period} ${period2}` ``.
4. **`INDICATOR_DEFINITIONS`** — two `Trend` / `price` entries. `EMA + MA` defaults to
   9 / 21, blue + orange; `EMA Cross` mirrors `MA Cross` defaults exactly.
5. **Labels** — `SETTING_LABEL_OVERRIDES` gives `EMA + MA` "EMA length" / "MA length" and
   `EMA Cross` "Short length" / "Long length"; `COLOR_LABEL_OVERRIDES` names the swatches
   "EMA" / "MA" and "Short EMA" / "Long EMA" / "Crosses".

### Verification

- `npx tsc --noEmit` — clean, exit 0.
- `npx tsx tests/indicators.test.mts` — **all 94,461 checks passed**; registry now reports
  **88 technical + 26 fundamental** definitions (was 86 + 26). New assertions recompute
  both indicators against the file's independent naive `refEMA` / `refSMA` references, and
  check that `ema-cross` emits markers at exactly the bars where short-minus-long changes
  sign — matching the reference bar-for-bar — and that it genuinely differs from `ma-cross`.
- `pnpm test` — 4/4 suites pass (strategy, strategy-expressions, shared-indicators,
  symbol-expressions).
- **Playwright against `next dev`** (BTCUSDT 1D):
  - Both entries appear in the Indicators picker when searching "ema".
  - Legends render `EMA+MA 9 21` and `EMA Cross 9 21` (legends use `shortName`, as every
    indicator does).
  - Canvas pixel sampling confirms real painting: 2,700 px of `#2962ff` (EMA) and 2,801 px
    of `#ff6d00` (MA) for EMA + MA; 1,843 px of `#ff9800` cross markers for EMA Cross.
  - Settings dialog → Inputs shows "EMA length 9 / MA length 21 / Source Close";
    EMA Cross → Style shows "Short EMA / Long EMA / Crosses" with the right swatches.
  - Only two console/network errors, both captured **before** touching indicators, so
    pre-existing and unrelated: `googletagmanager.com` DNS failure and `/api/indicators`
    503 (community catalog needs Supabase config, absent locally).
- No CSS was touched, so no new hardcoded hex/rgba could enter app styles.
- Temp Playwright script and screenshots deleted; dev server stopped.

### Notes

- Definition array order does not affect the picker (it sorts alphabetically at render),
  so entries sit next to their siblings for readability only.
- `EMA + MA` intentionally has no crossover markers — that is what `EMA Cross` is for.
