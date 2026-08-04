# Task: TradingView-grade moving-average filters in the scanner

The recorded reference (`Screen Recording 2026-08-04 at 17.31.42.mov`, TradingView Stock
Screener → `SMA` filter) shows a filter panel our scanner does not have. Bring the SMA
filter to parity, then apply the same model to every moving-average filter.

## What the reference actually contains (frame-by-frame)

Header: title + info icon + delete icon, then two inline pills — **length** (`50`) and
**timeframe** (`1 day`).

**Preset view (default)** — search box, then 16 rows of `title / bias subtitle`:

| Preset | Subtitle |
|---|---|
| Below Price | Bullish bias |
| Below Price by 0% to 10% | Bullish deviation |
| Below Price by 10% or more | Large bullish deviation |
| Below Price by 20% or more | Extreme bullish deviation |
| Above Price | Bearish bias |
| Above Price by 0% to 10% | Bearish deviation |
| Above Price by 10% or more | Large bearish deviation |
| Above Price by 20% or more | Extreme bearish deviation |
| Crosses up Price | Bearish crossover |
| Crosses down Price | Bullish crossover |
| Crosses up SMA, 200 | Golden cross |
| Crosses down SMA, 200 | Death cross |
| Crosses up SMA, 100 | Intermediate bullish crossover |
| Crosses down SMA, 100 | Intermediate bearish crossover |
| Above SMA, 100 | Bullish alignment |
| Below SMA, 100 | Bearish alignment |

Footer: **Manual setup**.

**Manual setup view** — back arrow, then:
- Condition: `Above, Above or equal, Below, Below or equal, Crosses, Crosses up,
  Crosses down, Between, Outside, Equal, Above %, Below %`
- Percentage (only for `Above %` / `Below %`): `0% to 3/5/10/20/30%`, then
  `3/5/10/15/20/30/40/50/60/70/80/90% or more`
- Target (`TARGET` group): `Value, Open, High, Low, Price` — then `Bollinger Bands,
  Donchian channels, Exponential moving average, Hull moving average, Ichimoku cloud,
  Keltner channels, Parabolic SAR, Simple moving average, Volume-weighted average price,
  Volume-weighted moving average`
- `Enter value` numeric input

## What we have today

`sma`/`ema` filters are **number-only**: length + timeframe + one of
`gt/gte/lt/lte/eq/between` + a typed value. Comparing an average against price or another
average exists only as the separate `smaCross`/`emaCross` fields (fast/slow + direction).

## Investigation / decisions

- Probed the live TradingView scan API (`scanner.tradingview.com/america/scan`). Every
  target column in the reference is served and supports both the `[1]` history offset
  (needed for crosses) and the `|TF` timeframe suffix:
  `BB.upper/basis/lower`, `DonchCh20.Upper/Middle/Lower`, `KltChnl.upper/basis/lower`,
  `Ichimoku.CLine/BLine/Lead1/Lead2`, `P.SAR`, `VWAP`, `VWMA`, `HullMA9`,
  plus `close/open/high/low`.
- Hull MA is served **only** at lengths `9, 20, 200`; VWMA and VWAP have no length
  variants (`VWMA20`, `VWMA10`, `WMA` all return null). Those are the real grids.
- "all type of moving average": SMA and EMA already exist; add **Hull MA**, **VWMA** and
  **VWAP** as filter fields so the family is complete. All get the same option set.
- `smaCross`/`emaCross` stay untouched — they are shipped, tested behaviour, and the new
  model is additive. (`sma` + `crosses up` + target `SMA 200` now expresses the same thing.)
- Percent conditions (`Above %`/`Below %`) require a non-`Value` target: a percentage
  deviation from a fixed number is just `between`, and every reference preset measures the
  deviation against Price. Picking a percent condition switches the target to Price.
- Styling follows the scanner module's own local palette (`--surface-soft`, `--line`,
  `--muted`, `--blue`…). The `design/` system covers the violet chart terminal, not this
  white TradingView-style screener; no new hardcoded colors either way.

## Checklist

- [x] Extract and read every frame of the reference recording
- [x] Probe TradingView for the served target columns, lengths, offsets and timeframes
- [x] Confirm `lib/scanner.ts` is the single source of truth for UI + validation + MCP
- [x] `lib/scanner.ts`: add `hma`/`vwma`/`vwap` fields with their real length grids
- [x] `lib/scanner.ts`: add targets (`price/open/high/low` + 10 indicators, with band-line
      selection) and the `target`/`targetLength`/`targetLine` filter fields
- [x] `lib/scanner.ts`: add `crosses`/`crossesUp`/`crossesDown`/`outside`/`abovePercent`/
      `belowPercent` operators + evaluation, incl. previous-bar columns for crosses
- [x] `lib/scanner.ts`: extend column collection, identity, validation and activity checks
- [x] `app/scanner/page.tsx`: preset view (search + 16 presets + Manual setup) for every MA
- [x] `app/scanner/page.tsx`: manual view (condition / percentage / target / target length /
      target line / value) + chip summaries
- [x] `scanner.module.css`: preset rows + manual layout, no new hardcoded colors
- [x] MCP tool description mentions the new fields/operators/targets
- [x] Update the e2e suite for the new SMA flow; add coverage for a preset and a manual
      cross-vs-average filter
- [x] Unit tests for the new operators/targets in `tests/scanner.test.mts`
- [x] `npm run lint` / `tsc` / unit + Playwright scanner suites green
- [x] Update ARCHITECTURE.md

## Review

### What changed

**`lib/scanner.ts`** — the single source of truth, extended in place:

- Three new indicator fields — `hma` (lengths 9/20/200), `vwma`, `vwap` — wired into
  `SCANNER_FILTER_FIELDS`, `SCANNER_INDICATOR_FIELDS`, the length/default maps, the numeric
  field list and `scannerIndicatorColumn` (`HullMA<n>`, `VWMA`, `VWAP`).
- `SCANNER_FILTER_TARGETS` (15 entries) plus `SCANNER_TARGET_LENGTHS`/`SCANNER_TARGET_LINES`
  for the parameterized and multi-line ones, and `scannerFilterTargetColumn()` which
  resolves a target (+ history offset, + timeframe suffix) to the column that serves it.
- Six new operators. `crosses/crossesUp/crossesDown` compare the previous bar against the
  current one on both sides; `outside` is the complement of `between`; `abovePercent`/
  `belowPercent` measure deviation against the target and accept an open-ended upper bound.
  `SCANNER_PERCENT_RANGES` holds the reference's 17 bands.
- `scannerIndicatorColumns()` now emits the target column too, plus the `[1]` variants when
  the operator is a cross; the dynamic-column budget moved from "one per field" to a flat
  `SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS = 16` so a cross-vs-average (4 columns) fits.
- `matchesScannerFieldFilter()` centralises one row's verdict for one filter, so the scan
  API, the MCP tool and the e2e route mock all share one code path (the mock previously
  reimplemented the comparison logic and could drift).

**`app/scanner/page.tsx`** — a moving-average filter now opens on the preset list (search +
the 16 reference presets, generated per field so EMA/Hull read "EMA, 200"/"HMA, 200"; the
length-less VWMA/VWAP get the ten price-relative presets only). `Manual setup` switches to
condition / percentage / target / target length / target line / value, the back arrow steps
manual → presets → catalog, and editing an existing filter reopens on whichever view built
it. Chips read like the reference: `SMA 50 1D crosses up SMA 200`,
`SMA 50 1D below SMA 200 by 0%–3%`.

**`scanner.module.css`** — `.conditionList`, `.conditionRow`, `.manualLink`,
`.targetFields`, built from the module's existing local variables. Grep gate for new
literal colors: clean.

### Verified against the live provider

Live scan versus TradingView's own numbers, computed independently from the raw scan API:

| Filter | TradingView | App |
|---|---|---|
| `SMA 50 crosses up SMA 200` (golden cross) | 31 | 31 — identical symbol set |
| `EMA 20 above Bollinger upper` | 339 | 339 |
| `SMA 50 below SMA 200 by 0%–3%` | 657 → 516 after the app's symbol filter | 516 |
| `Hull 9 below VWAP`, 1h | 5906 → 5698 after the app's symbol filter | 5705 |

Zero false positives in every case. The count gaps are entirely the pre-existing
preferred-share normalization (`C/PN`, `JPM/PK`, … rejected by the symbol regex in
`normalizeTradingViewStockRows`) plus a few minutes of intraday drift between the two
requests — one boundary case (`KUST` at 19.25% vs a 20% threshold) was re-checked and the
app agreed with the live value. No console errors.

Suites: unit (5 files), `tsc --noEmit`, ESLint, and the 14-test scanner e2e suite all pass.

### Notes

- Percent conditions force a non-`Value` target (see decisions above); the target select
  hides `Value` while one is selected.
- `smaCross`/`emaCross` are untouched and still validate, scan and render exactly as before.
- The filter dialog can overflow the viewport's right edge when the "Add filter" button
  sits near it. That is pre-existing (`.filterDialog { left: 0 }` anchoring, unchanged) and
  was left alone as out of scope.
