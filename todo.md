# Remove the "MACD 4-Bar Divergence" filter from the scanner

## Goal

Drop the `macdFourBarDivergence` scanner filter end to end in the Next app. The newer
`macdDivergence` (pivot divergence, `MPD`) chip stays and becomes the scanner's only MACD
divergence filter.

## Scope decisions

- **Chart indicator stays.** `macd-four-bar-divergence` in `lib/indicators.ts`,
  `packages/proscript/src/macd-four-bar-divergence.ts` and the `strategy.ts` re-exports are
  the chart overlay, not the scanner. The request was scanner-only.
- **`services/market-data` `/screens/macd-divergence` stays.** It is a separately deployed
  service; removing the app's client leaves the route orphaned but harmless. Flagged as a
  follow-up rather than deleted here.
- **Generic scanner `warnings` plumbing stays** (`ScannerNotices`, API route, export route).
  Only the MACD-specific empty states inside `ScannerResultsTable` go.
- **`fetchLakeCandleBatch` stays.** It is a generic lake candle client mirroring a live
  service route, not MACD-specific — but its only test coverage lives in the MACD test file,
  so that coverage moves to its own spec instead of being deleted with it.

## Checklist

- [x] Investigate every `macdFourBarDivergence` / "MACD 4-Bar Divergence" reference
- [x] `lib/scanner.ts` — drop the field from `SCANNER_FILTER_FIELDS` and
      `SCANNER_MACD_DIVERGENCE_FIELDS`, drop `isScannerMacdFourBarDivergenceField` /
      `isScannerMacdPivotDivergenceField`, drop the `M4D` column prefix
- [x] `lib/scannerBars.ts` — remove the lake screen path (`resolveMacdScreenValues`,
      `ResolvedMacdScreenValues`, `FetchMacdScreen`, `fetchMacdScreen` option, `macdTimeframes`,
      `canonicalSymbols`, the coverage warning) and route the pivot requests off the generic
      predicate
- [x] Delete `lib/scannerMacdDivergence.ts`
- [x] `lib/market-data.ts` — remove the MACD screen client, parser, request matcher, types and
      timeout constant
- [x] `features/scanner/lib/scanner-config.ts` — remove the label, catalog entry, rail order
      entry, rail short label and hint
- [x] `features/scanner/components/ScannerResultsTable.tsx` — remove the MACD coverage empty
      states
- [x] Tests — delete `tests/scanner-macd-resolver.test.mts`, replace
      `tests/scanner-macd-divergence.test.mts` with `tests/lake-candle-batch.test.mts`
      (batch-parser coverage only), update `package.json`
- [x] E2E — remove the two MACD coverage-warning specs and the four-bar filter spec; rewrite
      the pivot spec so it no longer pairs with a four-bar chip
- [x] `ARCHITECTURE.md` — update the scanner MACD section
- [x] Verify: typecheck, lint, unit chain, scanner e2e
- [x] Review section

## Review

Removed end to end; `macdDivergence` (pivot, `MPD`) is now the scanner's only MACD divergence
filter.

**App types & resolution**
- `lib/scanner.ts`: `SCANNER_MACD_DIVERGENCE_FIELDS` is now the single-member
  `['macdDivergence']`, so `ScannerMacdDivergenceField` narrowed and the two routing predicates
  (`isScannerMacdFourBarDivergenceField` / `isScannerMacdPivotDivergenceField`) were deleted —
  the generic `isScannerMacdDivergenceField` is now unambiguous. `M4D` dropped from the column
  prefixes.
- `lib/scannerBars.ts`: the whole lake round trip is gone — `resolveMacdScreenValues`, the
  `fetchMacdScreen` injection point, the `macdTimeframes` / `canonicalSymbols` bookkeeping, the
  per-timeframe coverage warning and the `canonicalSymbol` join in the row loop. Pivot requests
  now come from the plain `collectScannerMacdDivergenceRequests(query.fieldFilters)`, and the
  function returns `warnings: []`.
- `lib/scannerMacdDivergence.ts` deleted; the MACD screen half of `lib/market-data.ts`
  (client, strict payload parser, request matcher, types, timeout env var) deleted with it.
  `fetchLakeCandleBatch` and `fetchLakeCandles` are untouched.

**UI**
- `scanner-config.ts`: label, catalog entry, rail ordering, `MACD 4-Bar` short label and the
  four-bar hint removed. `MACD_DIVERGENCE_HINTS` is now a one-entry record.
- `ScannerResultsTable.tsx`: the "Technical histories unavailable" / "No evaluated assets
  match" empty states keyed off the four-bar coverage warning are gone; an empty scan falls
  through to the normal empty state. The generic `warnings` prop and `ScannerNotices` banner
  stay, since the API and export routes still carry that channel.

**Tests**
- `tests/scanner-macd-resolver.test.mts` deleted (it existed only to drive the lake screen).
- `tests/scanner-macd-divergence.test.mts` replaced by `tests/lake-candle-batch.test.mts`,
  keeping the `/candles/batch` parser and request-matcher assertions that were the only
  coverage `fetchLakeCandleBatch` had. `package.json` test chain updated in both places.
- E2E: the two coverage-warning specs and the four-bar filter spec removed; the pivot spec is
  now "filters MACD pivot divergence buy and sell signals confirming now" and exercises the
  chip on its own (apply, edit, remove) instead of pairing it with a four-bar chip. The
  `fulfillEmptyScanner` helper is still used by the normal empty-state spec.

**Verification**
- `pnpm typecheck`, `pnpm lint`, the full `pnpm test` chain, and `scanner.spec.ts` were run;
  results are reported in the final message.

**Deliberately left in place**
- The chart indicator `macd-four-bar-divergence` (indicators, proscript, strategy helpers).
- `services/market-data` `/screens/macd-divergence` — now orphaned, worth a separate cleanup.
