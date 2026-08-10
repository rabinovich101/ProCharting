# S/R Breaks levels as a scanner filter

## Follow-up: a timeframe to choose

The first cut locked both fields to daily because the bar store only held daily bars, so the
editor showed no Timeframe select while every other indicator filter has one. Alpaca's
multi-symbol bars endpoint serves every timeframe the scanner offers (`1Min`…`4Hour`,
`1Day`, `1Week`, `1Month`), so the fix is to key the bar store by timeframe rather than
restrict the field.

- [x] A. `lib/scanner.ts` — `ScannerLevelRequest.timeframe`; `scannerLevelColumn` suffixes
      non-daily keys (`SRR@15:15|1W`) the way `scannerIndicatorColumn` already does; validation
      accepts any `SCANNER_INDICATOR_TIMEFRAMES` value on a level field; `scannerFilterIdentity`
      now includes the geometry and timeframe so editing one chip cannot reopen another.
- [x] B. `lib/scannerBars.ts` — cache keyed `symbol|timeframe`; per-timeframe Alpaca timeframe
      and fetch-window maps; `resolveScannerLocalSeries` groups its requests by timeframe and
      fetches once per group (slopes stay daily).
- [x] C. `app/scanner/page.tsx` — Timeframe select in the level editor arm, timeframe in the
      chip summary, the explainer and the results column sublabel.
- [x] D. `lib/mcp/tools.ts` — document the timeframe for these fields; key the emitted distance
      by it when chips disagree.
- [x] E. Tests + docs, then verify every timeframe live.

### Editor layout + the coverage banner

- `.parameterField` styled `select` but never `input`, so the typed pivot-bar fields kept their
  intrinsic width, held the three-field row open past the 340px popover, and `overflow: hidden`
  sliced the labels and the hint. One shared rule for both controls; the row now measures the
  same width and inset as the EMA Cross editor it sits beside, verified by an e2e test that
  compares the two and asserts nothing reaches past the popover's clipped edges.
- The yellow coverage banner ("…covers the N most-traded matches so far") is gone at the user's
  request: it fired on essentially every large scan and read as an error. Background warming is
  unchanged, just silent. Genuine provider outages still surface through the route's
  asset-group warnings.

### Two bugs the sweep across timeframes turned up

Both were found by actually running all ten, not by the unit tests:

1. **A rate limit killed the whole scan.** Asking for several timeframes multiplies the
   requests, and Alpaca answered 429; the only retry in the code was 403 → IEX, so the query
   502'd. Now retried with backoff (honouring `Retry-After`), and a chunk that still will not
   answer is left unfilled for a later scan to retry instead of failing this one. Only a group
   where nothing at all came back throws.
2. **1M resolved nothing.** The store only counted an entry complete at `closes.length >= bars`,
   and Alpaca's tape starts in 2016, so a 196-bar monthly request could never be satisfied —
   every symbol looked missing forever. Entries now record the bar count their fetch asked for,
   so a short answer is understood as the provider's whole history. This also fixes young
   listings on any timeframe.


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

- US stocks only, dictated by the Alpaca bar store. Crypto would need a separate klines path.
  Every timeframe from 1m to 1M is served (see the follow-up section above).
- At 1M the scanner sees further back than the chart does: Alpaca's monthly history reaches
  ~2016 while the chart's Yahoo feed starts ~5 years back, so the scanner can confirm a
  monthly pivot the monthly chart has no room to draw.
- Cache entries now hold three arrays instead of one. Typical scans request a few hundred
  bars so the LRU stays modest; `DAILY_BAR_CACHE_MAX_SYMBOLS` is the knob if it ever bites.
- Deliberately out of scope (confirmed with the user): detecting breaks that already fired —
  the indicator's volume-confirmed `B` and wick badges. That would need volume in the bar
  cache plus the EMA-5/10 volume oscillator, and a second field family.
