# S/R Breaks levels as a scanner filter

Bring the chart's LuxAlgo *Support and Resistance Levels with Breaks* levels into the scanner,
so a scan can find stocks whose price is within N% of the break point — above (resistance) or
below (support).

Two new numeric fields, both stocks-only and daily-only, both carrying the indicator's pivot
inputs as Left/Right bars (default 15/15):

| Field | Value | Reading |
|---|---|---|
| `srResistanceDistance` | `((resistance − price) / price) × 100` | % price must rise to break out |
| `srSupportDistance` | `((price − support) / price) × 100` | % price must fall to break down |

Positive = not broken yet, negative = already through the level.

## Checklist

- [x] 1. `lib/indicators.ts` — extract `calculatePivotPointsFromSeries(highs, lows, left, right)`,
      leave `calculatePivotPointsHighLow` as a delegate.
- [x] 2. `lib/scannerLevels.ts` — new pure module: `requiredLevelBars`, `scannerLevelValues`.
- [x] 3. `lib/scanner.ts` — field ids, `SCANNER_LEVEL_FIELDS`, `parseScannerPivotBars`,
      `scannerLevelColumn`, `collectScannerLevelRequests`, `resolveScannerLevelValue`,
      matcher + validator arms, `stripScannerLocalFilters`.
- [x] 4. `lib/scannerBars.ts` — cache highs/lows/closes; `resolveScannerSlopes` →
      `resolveScannerLocalSeries` serving both slope and level requests in one fetch.
- [x] 5. `app/scanner/page.tsx` — labels, catalog, rail chips, Left/Right bars editor arm,
      chip summary, explainer, `% to R` / `% to S` results column.
- [x] 6. `lib/mcp/tools.ts` — swap the resolve call, describe the pivot bars, emit the distance.
- [x] 7. Tests — `tests/scanner.test.mts` cases + new `tests/scanner-levels.test.mts` parity
      test against `computeIndicatorSeries('sr-breaks')`; register the script.
- [x] 8. `ARCHITECTURE.md` — document the locally computed level family.
- [x] 9. Verify — unit tests, tsc, lint, Playwright on `/scanner`, chart parity check, MCP call.

## Review

### What changed

Two numeric scanner fields, `srResistanceDistance` and `srSupportDistance`, each the signed
percentage gap between the last price and the corresponding S/R Breaks level.

The scanner is normally a bulk-column screener over TradingView columns, and TradingView has
no pivot column. Rather than invent a second data path, the work followed the precedent
already in the codebase: **slope filters**, which rebuild SMA/EMA locally from Alpaca daily
bars for the same reason. The bar store now keeps highs and lows alongside closes, and the
single resolve pass — renamed `resolveScannerSlopes` → `resolveScannerLocalSeries` — serves
both kinds from one fetch, sized by whichever needs deeper history. Two separate passes would
have double-fetched and fought over the cache's `length >= bars` check.

The levels themselves come from `calculatePivotPointsFromSeries`, extracted out of
`calculatePivotPointsHighLow` so the scanner and the chart provably share one pivot rule, and
the one-bar Pine lag (`fixnan(pivothigh(…)[1])`) is reproduced so the scanner quotes the level
the chart actually draws.

### Verification

- 107,223 indicator checks, all scanner unit tests, and 21 scanner e2e tests (one new) pass;
  `tsc` and `lint` clean.
- `tests/scanner-levels.test.mts` cross-checks `scannerLevelValues` against
  `computeIndicatorSeries('sr-breaks')` over four geometries and three histories.
- Live: 146 US stocks within 0–2% of resistance, 86 within 1% of support, every returned
  distance inside its band. **Cross-provider parity** — for ANET the scanner's Alpaca levels
  (189.82 / 135.13) matched the levels computed from the chart's own Yahoo history
  (189.817 / 135.130).
- MCP `scan_market` returns the distance per row (ANET `srResistanceDistance: 0.6079`).
- A crypto-only scan carrying the filter returns nothing (stocks-only, as slopes behave); a
  plain scan is unchanged — no warnings, no Alpaca, 2.9s.

### Notes / follow-ups

- Stocks and daily bars only, dictated by the Alpaca bar store. Crypto would need a separate
  klines path.
- Cache entries now hold three arrays instead of one. Typical scans request a few hundred
  bars so the LRU stays modest; `DAILY_BAR_CACHE_MAX_SYMBOLS` is the knob if it ever bites.
- Deliberately out of scope (confirmed with the user): detecting breaks that already fired —
  the indicator's volume-confirmed `B` and wick badges. That would need volume in the bar
  cache plus the EMA-5/10 volume oscillator, and a second field family.
