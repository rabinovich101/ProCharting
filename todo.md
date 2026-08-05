# "Between %" condition for the SMA / EMA scanner filters

## The ask

> add `between %` to my SMA and EMA — it should act like `above %` and `below %` in the
> scanner's manual setup. The goal is a **range between percentages**, dynamic: choose
> exactly from *N*% to *M*%.

## What already exists (verified in `TEST/binance-chart-test/lib/scanner.ts`)

- `abovePercent` / `belowPercent` are already moving-average operators
  (`SCANNER_MOVING_AVERAGE_OPERATORS`, line 593) and the matcher **already** evaluates a
  two-sided band: `deviation >= from && (to === null || deviation <= to)` (line 1106).
- So the engine can already do ranges. The limit is the **UI**: the "Percentage" control
  is a `<select>` locked to the 17 canned pairs in `SCANNER_PERCENT_RANGES`
  (`app/scanner/page.tsx:1991`) — `0–3`, `0–5`, `0–10`, `0–20`, `0–30`, then
  `3+ … 90+`. Nothing lets you type `2%` to `7%`.
- Percent operators are only valid against a **target series** (price, another average, a
  band) — `isScannerTargetedFilter`, line 1017. A percentage of nothing is meaningless.

## Decisions (taken as the domain call, not asked)

1. **`betweenPercent` is a signed band.** `deviation = (source − target) / |target| × 100`;
   positive = the average is **above** the target, negative = **below**. Match when the
   deviation lands inside `[min(from,to), max(from,to)]`. This one operator then covers
   every case with exact typed numbers:
   - `2 → 7` = 2–7 % above the target
   - `−7 → −2` = 2–7 % below
   - `−3 → 3` = hugging the target within ±3 %
   It is a strict superset of the `Above %` / `Below %` bands, which is exactly "act as
   above % and below %".
2. **Free-typed bounds, not a preset list.** That is the "dynamic" half of the ask. Reuses
   the existing `.valueFields` + `.editorField` From/To recipe already drawn for `between`
   — no new visual element, no new token, so the design flow has nothing new to draw.
3. **Bounds are order-insensitive** (`min`/`max`), matching the numeric `between` operator.
4. **Both bounds required** before the filter counts as active — an incomplete range is a
   no-op rather than silently matching nothing.
5. Keeps the existing target requirement: `Value` is excluded from the target list, exactly
   like `Above %` / `Below %`.

## Not built (flagged to the user instead)

- "At least X % away from price on **either** side" is the *complement* of a band. The
  scanner ANDs its filters, so it cannot be stacked out of two filters — it would need a
  separate `Outside %` operator. Out of scope for this ask; offered as a follow-up.

## Checklist

- [x] `lib/scanner.ts` — add `betweenPercent` to `SCANNER_FILTER_OPERATORS`
- [x] `lib/scanner.ts` — add it to `SCANNER_MOVING_AVERAGE_OPERATORS`
- [x] `lib/scanner.ts` — `isScannerPercentOperator` covers it; add
      `isScannerPercentRangeOperator` for the "needs two typed bounds" branches
- [x] `lib/scanner.ts` — `isScannerFieldFilterActive` requires both bounds for it
- [x] `lib/scanner.ts` — `matchesScannerTargetFilter` signed-band branch
- [x] `app/scanner/page.tsx` — `Between %` operator label
- [x] `app/scanner/page.tsx` — From % / To % inputs instead of the preset `<select>`
- [x] `app/scanner/page.tsx` — sign-convention hint under the inputs
- [x] `app/scanner/page.tsx` — sensible defaults when switching to the condition
- [x] `app/scanner/page.tsx` — chip summary wording + Apply-button guard
- [x] `tests/scanner.test.mts` — validation, activeness, matching (above / below / straddling)
- [x] `pnpm test:scanner` green
- [x] Playwright: drive the real editor, confirm the rows returned match the band
- [x] `ARCHITECTURE.md` sync

## Review

### What changed

**`TEST/binance-chart-test/lib/scanner.ts`**

- `betweenPercent` joins `SCANNER_FILTER_OPERATORS` and `SCANNER_MOVING_AVERAGE_OPERATORS`,
  so it validates and renders wherever `Above %` / `Below %` already do.
- `isScannerPercentOperator` now covers all three percent conditions — that one predicate is
  what already gates "needs a target series", "keeps a second bound" and "needs a typed
  value" — and a new `isScannerPercentRangeOperator` marks the one needing *two* bounds.
- `isScannerFieldFilterActive` requires both bounds to parse for `betweenPercent`.
- `matchesScannerTargetFilter` gained a signed-band branch: deviation measured once,
  positive above / negative below, compared against `min`/`max` of the two bounds.

**`TEST/binance-chart-test/app/scanner/page.tsx`**

- `Between %` label; the "Percentage" preset `<select>` stays for `Above %` / `Below %`,
  while `Between %` renders **From % / To %** text inputs in the existing `.valueFields`
  recipe, under a `.numericHint` spelling out the sign convention.
- Switching to `Between %` seeds `-5 → 5`; the Apply button stays disabled (and
  `applyFieldFilter` refuses) until both bounds are typed; the chip reads
  `SMA 20 1D between 2% and 7% of price`.

**Tests** — `tests/scanner.test.mts` gained shape validation (with and without a target),
activeness with a missing bound, and matching for a band above, below, straddling the
target and with reversed bounds. `tests/e2e/scanner.spec.ts` gained
*"screens a moving average by a typed percentage band"*, which drives the real editor.

### Verification

- `pnpm test` — all six suites pass.
- `npx playwright test tests/e2e/scanner.spec.ts` — 15/15 pass, including the new one:
  mock rows AAPL (SMA20 189 vs price 210 = -10%) and NVDA (178.2 vs 180 = -1%);
  `-12 → -8` returns AAPL only, `-3 → 3` returns NVDA only, the request carries
  `{operator: 'betweenPercent', value: '-12', valueTo: '-8', target: 'price'}`, and a
  half-typed band disables Apply.
- Screenshots of the editor confirmed the new fields match the existing `between` From/To
  chrome; screenshots deleted afterwards.
- No CSS touched, so no new hardcoded colors — the grep gate is vacuously clean.

### Left out deliberately

"At least X% away from price on **either** side" is the complement of a band. Filters are
ANDed, so it cannot be stacked from two filters; it would need a separate `Outside %`
operator. Flagged to the user rather than built.
