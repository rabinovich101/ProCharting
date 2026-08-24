# Add MACD Divergence (pivot) to the scanner with BUY/SELL filtering

## Context

The scanner already ships **MACD 4-Bar Divergence** (`macdFourBarDivergence`), a
histogram-wave signal computed in `packages/proscript` and served full-universe by the
external market-data lake (`/screens/macd-divergence`).

Commit 0568246 added a **different** indicator, `macd-divergence` ("MACD Divergence"):
regular price divergence measured on the MACD line at Pine-style pivots, drawing BUY/SELL
badges. That one is not in the scanner. This task adds it.

Two distinct algorithms, so this is a **second, separate scanner field** — not a rename.

## Decisions (made per CLAUDE.md, no approval needed)

- **Field id** `macdDivergence`, label "MACD Divergence", rail label "MACD Div".
- **Compute path: local bars**, mirroring `scannerSupertrend.ts` — not the lake. The lake
  path exists because the 4-bar screen needs canonical full-universe coverage; extending
  the external Python service is out of scope and unnecessary. Local bars is the
  established pattern for every other signal filter (supertrend, levels, trendlines).
- **Semantics: current-bar confirmation**, exactly matching the shipped 4-bar filter
  (`latestMacdFourBarDivergenceValue`: signal only when `confirmedIndex === lastIndex`).
  Keeps "Buy signal now" / "Sell signal now" honest and consistent across both chips.
- **Settings: the indicator's shipped defaults** (12/26/9, pivots 5/5, lookback 5..60),
  same convention `SCANNER_SUPERTREND_ATR_PERIOD` follows.
- All 10 indicator timeframes, like the existing divergence chip.

## Checklist

- [x] Investigate both algorithms + full end-to-end scanner path
- [x] `lib/scanner.ts`: widen `ScannerMacdDivergenceField` union; add `macdDivergence` to
      `SCANNER_FILTER_FIELDS`; key column/request/resolver by field, not just timeframe;
      split collectors (lake vs local)
- [x] `lib/scannerMacdPivotDivergence.ts`: new local computation from bars
- [x] `lib/scannerBars.ts`: thread the local request through the bars orchestration
- [x] `features/scanner/lib/scanner-config.ts`: labels, group, rail
- [x] Verify `ScannerClient.tsx` needs no logic change (generic via `isScannerMacdDivergenceField`)
- [x] Unit tests for the new resolver + computation
- [x] Typecheck, lint, unit suite
- [x] E2E / browser verification
- [x] Update ARCHITECTURE.md
- [x] Review section

## Review

### What changed

**New scanner field `macdDivergence` ("MACD Divergence")**, screening the BUY/SELL badges of
the `macd-divergence` chart indicator, filterable by Buy/Sell on all 10 timeframes.

- `lib/scanner.ts` — `ScannerMacdDivergenceField` became a two-member union.
  `isScannerMacdDivergenceField` stays generic (so the shared UI, validation and
  normalization needed no logic change), with `isScannerMacdPivotDivergenceField` /
  `isScannerMacdFourBarDivergenceField` routing each signal to its own backend.
  `scannerMacdDivergenceColumn`, `ScannerMacdDivergenceRequest` and
  `resolveScannerMacdDivergenceSignal` are now keyed by field as well as timeframe, so the
  two signals can never collide in `technicals`.
- `lib/scannerMacdPivotDivergence.ts` (new) — the computation, mirroring `scannerSupertrend.ts`.
- `lib/scannerBars.ts` — the pivot request rides the local-bars path; the four-bar keeps the lake.
- `features/scanner/lib/scanner-config.ts` — labels, rail entry, and a per-field help hint.
- `features/scanner/components/ScannerClient.tsx` — three hardcoded "MACD 4-Bar Divergence"
  strings (two aria-labels, the chip summary) now read `FILTER_LABELS[field]`, so the new
  chip names itself correctly. The four-bar strings are byte-identical, so nothing regressed.

### Verification

- Typecheck and lint clean.
- Full unit suite green, including 115,120 indicator checks.
- New `tests/scanner-macd-pivot-divergence.test.mts`: concrete BUY/SELL detection on
  synthetic divergent series, a bar-by-bar parity walk against the indicator's own signal
  list, a defaults-vs-`INDICATOR_DEFINITIONS` drift guard, column separation, and the full
  filter/identity/matching surface.
- New e2e test proving both chips coexist and are independently editable/removable; the
  whole scanner spec passes at 39/39.
- Live browser check against real market data: daily buy returned 5 stocks, daily sell 41,
  weekly sell 2, all carrying the right `MPD` values, no warnings.

### Notes

- The four-bar filter returns "Canonical MACD screening is temporarily unavailable" locally.
  That is pre-existing and unrelated: `MARKET_DATA_URL` is not set in `.env.local`, so the
  lake screen it depends on cannot be reached. The new pivot filter has no such dependency.
- Semantics are current-bar only, matching the shipped four-bar chip: a signal shows on the
  bar its pivot window closes and not after. That is what makes "Buy signal now" literal,
  but it does mean the filter is selective by design — a wider "signalled within N bars"
  window would be a follow-up, and would want a `trendAge`-style control like Supertrend's.
