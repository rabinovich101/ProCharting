# Remove the MACD 4-Bar Divergence indicator

Reported: "i asked few sessions before to remove MACD 4-bar-Divergence ... i still
see this indicator in my indicators".

## Root cause

The earlier request was only carried out on the **scanner** side. `1892258
feat(scanner): remove the MACD 4-Bar Divergence filter` deleted the scanner field,
its adapter and the `/screens/macd-divergence` endpoint (`b19bbc9`), but the
**chart** built-in was never touched. `app/procharts/lib/indicators.ts:2650` still
registers `{ id: 'macd-four-bar-divergence', name: 'MACD 4-Bar Divergence' }`, so it
still shows up in the indicator picker. ARCHITECTURE.md even records that the
scanner half of the proscript core "now has no caller" — the chart half kept it alive.

Not to be confused with `macd-divergence` ("MACD Divergence", the oscillator-pane
pivot indicator with BUY/SELL labels). That one stays.

## Blast radius (verified — the only caller of the proscript core is the chart)

- `app/procharts/lib/indicators.ts` — 8 sites
- `app/procharts/features/chart/components/indicator-settings-fields.tsx` — 1 site
- `packages/proscript/src/macd-four-bar-divergence.ts` — whole file (401 lines), plus
  its `export *` in `packages/proscript/src/index.ts`
- `packages/scanner-core/src/indicators.ts` — one `IndicatorFormula` union member
- `packages/scanner-core/src/macd-pivot-divergence.ts:51` — stale doc comment
- `app/procharts/tests/indicators.test.mts` — imports + the four-bar section
- `app/procharts/tests/e2e/custom-indicators.spec.ts` — one whole test
- `ARCHITECTURE.md` — the "MACD Four-Bar Divergence" section

Saved layouts are safe: `ChartWorkspace.tsx:642` filters active indicators through
`hasIndicatorDefinition`, so an instance saved against the removed id is dropped
instead of crashing.

## Checklist

- [x] 1. `lib/indicators.ts`: drop the `calculateMacdFourBarDivergenceEvents` import
- [x] 2. `lib/indicators.ts`: drop the signal/marker helpers and their types
- [x] 3. `lib/indicators.ts`: drop the formula from the `signalPeriod` max ternary
- [x] 4. `lib/indicators.ts`: drop the `computeIndicatorSeries` case
- [x] 5. `lib/indicators.ts`: drop the catalog definition
- [x] 6. `lib/indicators.ts`: drop the legend-suffix case and the colour labels
- [x] 7. `indicator-settings-fields.tsx`: drop the formula from `canEditMacd`
- [x] 8. `packages/scanner-core`: drop the union member, fix the stale comment
- [x] 9. `packages/proscript`: delete the module and its re-export
- [x] 10. Tests: drop the unit section, the exemption and the e2e test
- [x] 11. ARCHITECTURE.md: delete the section, fix the cross-references
- [x] 12. Typecheck + unit tests + e2e
- [x] 13. Browser check: the picker no longer offers it

## Review

Done. `MACD 4-Bar Divergence` no longer exists anywhere in the codebase — the catalog
entry, its compute case, its markers helper, its settings/legend/colour plumbing, the
401-line proscript core behind it, the `IndicatorFormula` union member, both test suites
and the ARCHITECTURE section are all gone. The picker now offers exactly two MACD entries,
`MACD` and `MACD Divergence` (verified in the browser on a `divergence` search).

Notes worth keeping:

- The shared `makeDivergenceCandles` fixture builder lived inside the four-bar test
  section but is used by the regular-divergence tests, so it was re-seated under the
  surviving section header rather than deleted with the block.
- Deleting the whole `## MACD Four-Bar Divergence` section would have taken three
  paragraphs about `POST /candles/batch/v2` and `backfill-us-market.sh` with it — they had
  simply accreted under that heading and are documented nowhere else. They now sit under
  `## Market-Data Candle Batch and Maintenance`. The paragraph about the app pinning one
  `endTime` across MACD timeframes went with the section: it documented the lake screen
  client that was already removed with the scanner field. The "candidate selection strips
  the event filter" paragraph is still true of the surviving pivot field, so it moved into
  that field's own subsection.
- Saved layouts holding the removed indicator degrade cleanly: `ChartWorkspace.tsx:642`
  filters active indicators through `hasIndicatorDefinition` before rendering.

Verification:

- `npx tsc --noEmit` clean.
- Full `pnpm test` chain green — `tests/indicators.test.mts` reports 92 technical + 26
  fundamental definitions (was 93), 115,100 checks passed.
- `custom-indicators.spec.ts` + `macd-divergence.spec.ts`: 3 passed, 1 failed. That
  failure (`macd-divergence.spec.ts:147`, two console 503s) reproduces identically on a
  stashed clean tree when the two specs run together, so it is pre-existing cross-spec
  interference, not a regression from this change. Both specs pass when run alone.
- Browser: indicator picker searched for `MACD` and for `divergence` returns only
  `MACD` and `MACD Divergence`; no page errors.
