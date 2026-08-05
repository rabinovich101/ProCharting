# Typed percentage bounds for the SMA / EMA scanner filters

## The ask

> Remove `Between %` from SMA and EMA. I only want to be able to type the percentage
> manually in `Above %` and `Below %`.

(Supersedes the previous pass, which added a `Between %` operator. The real need was never
a new condition — it was that the existing percentage bands were not typeable.)

## What was wrong

`Above %` / `Below %` already evaluate a `from`–`to` band in
`matchesScannerTargetFilter`, but the Manual-setup control was a `<select>` locked to the
seventeen canned pairs in `SCANNER_PERCENT_RANGES` — `0–3`, `0–5`, `0–10`, `0–20`, `0–30`,
then `3+ … 90+`. Nothing let you ask for `8.5%` to `12.25%`.

## Plan

1. Revert `betweenPercent` completely — operator, matcher branch, validation helper, label,
   summary wording, editor branch, tests.
2. Replace the percentage `<select>` with a typed `From %` / `To %` pair, reusing the
   existing `.valueFields` + `.editorField` recipe the numeric `between` already draws
   (no new visual element, no new token — nothing for the design flow to draw).
3. `From %` is required, `To %` optional — an empty ceiling keeps the engine's existing
   "or more" semantics, so no capability is lost when the preset list goes.
4. Delete `SCANNER_PERCENT_RANGES` and the `percentRangeKey` / `percentRangeLabel` helpers,
   now dead.
5. Switching the condition to a percentage clears both boxes — a value carried over from
   `gt` (a price, an indicator level) would read as a nonsense percentage.
6. Keep the preset conditions list untouched: `Below Price by 0% to 10%` and friends are
   one-click shortcuts that write the same `value`/`valueTo`, so the common bands stay fast.

## Checklist

- [x] `lib/scanner.ts` — drop `betweenPercent` from `SCANNER_FILTER_OPERATORS`
- [x] `lib/scanner.ts` — drop it from `SCANNER_MOVING_AVERAGE_OPERATORS`
- [x] `lib/scanner.ts` — revert `isScannerPercentOperator`, delete
      `isScannerPercentRangeOperator`
- [x] `lib/scanner.ts` — revert `isScannerFieldFilterActive` and the matcher branch
- [x] `lib/scanner.ts` — delete the now-dead `SCANNER_PERCENT_RANGES`
- [x] `app/scanner/page.tsx` — drop the label, summary and editor branch
- [x] `app/scanner/page.tsx` — typed `From %` / `To %` replacing the preset `<select>`
- [x] `app/scanner/page.tsx` — delete `percentRangeKey` / `percentRangeLabel`
- [x] `app/scanner/page.tsx` — clear both boxes when switching to a percentage condition
- [x] `tests/scanner.test.mts` — fractional bounds, an unlisted band, open-ended, wrong side
- [x] `tests/e2e/scanner.spec.ts` — type `8.5` → `12.25`, then clear the ceiling
- [x] `pnpm test` green
- [x] `npx playwright test tests/e2e/scanner.spec.ts` green
- [x] `ARCHITECTURE.md` sync

## Review

### What changed

**`TEST/binance-chart-test/lib/scanner.ts`** — back to two percentage conditions. The
`betweenPercent` operator, its signed-band matcher branch, `isScannerPercentRangeOperator`
and the both-bounds-required rule are all gone, and `SCANNER_PERCENT_RANGES` went with them
since nothing reads it any more. `matchesScannerTargetFilter` is byte-for-byte its original
one-sided form, plus a comment naming the open-ended case.

**`TEST/binance-chart-test/app/scanner/page.tsx`** — Manual setup renders `From %` and
`To %` text inputs (`inputMode="decimal"`, placeholders `0` and `Any`) in the same
`.valueFields` row the numeric `between` uses, under a `.numericHint` that names the
average and the direction — *"How far EMA sits above the target. Leave To empty to keep the
band open-ended."* Apply stays disabled until `From %` is filled; `To %` never blocks it.
Switching the condition to a percentage clears both boxes.

**Tests** — `tests/scanner.test.mts` covers fractional bounds (`0.5`–`1.5`), a band no
preset ever offered (`8`–`12`), an empty ceiling, and the opposite side returning nothing.
`tests/e2e/scanner.spec.ts` replaced the `Between %` test with *"types the percentage bounds
of a Below % moving-average filter"*.

### Verification

- `pnpm test` — all six suites pass.
- `npx playwright test tests/e2e/scanner.spec.ts` — 15/15 pass. The new one types
  `8.5` → `12.25` on SMA 20 vs price, asserts the request carries
  `{operator: 'belowPercent', value: '8.5', valueTo: '12.25'}` and the chip reads
  `SMA 20 1D below price by 8.5%–12.25%` (AAPL at −10% matches, NVDA at −1% does not), then
  clears the ceiling to `0.5% or more` and both rows return.
- Screenshots confirmed the empty state (placeholders, Apply disabled), a typed band, an
  open-ended band and the untouched preset list; deleted afterwards.
- No CSS touched, so the no-new-hardcoded-colors gate is vacuously clean.
