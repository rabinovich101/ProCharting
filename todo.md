# Screen the Auto Trend Lines indicator from the scanner

Goal: bring the chart's `auto-trend-lines` geometry into `/scanner` as two stock filters —
`trendlineResistanceDistance` and `trendlineSupportDistance` — so a trend-line setup can be found
before it fires instead of only being seen on a chart already open. Each is the signed percentage
gap between the last price and the nearest currently valid trend line, plus cross operators for the
bar the line is actually broken.

Decisions taken with the user before starting: timeframe is the only chip parameter (the filter uses
`AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS` exactly as the chart ships them), the nearest line to price
wins when the indicator draws two per side, and only fresh breaks are screened — the detector
deletes a line once price sustains a break, so "already crossed" reaches ~1.5 ATR past the line and
no further.

## Checklist

- [x] 1. Add the two fields to the scanner vocabulary in `lib/scanner.ts`: field ids, the
  `SCANNER_TRENDLINE_LEVEL_FIELDS` family folded into `SCANNER_LEVEL_FIELDS`, synthetic column keys,
  request collection, and `resolveScannerLevelValue`.
- [x] 2. Teach the shared evaluator the cross operators: `SCANNER_TRENDLINE_OPERATORS`, the sign-change
  branch in `matchesScannerFieldFilter`, the no-value-needed case in `isScannerFieldFilterActive`,
  and the validation branch in `isScannerFieldFilter`.
- [x] 3. Add `lib/scannerTrendlines.ts`: a pure `scannerTrendlineValues` over the shipped defaults,
  nearest-line selection, and the previous-bar difference the cross rule reads.
- [x] 4. Join the existing local-series pass in `lib/scannerBars.ts`, with a process-local memo so
  scanner pagination cannot re-run the detector per page.
- [x] 5. Export and MCP surfaces: `lib/scannerTable.ts` column formats and the `scan_market` field
  documentation in `lib/mcp/tools.ts`.
- [x] 6. Scanner UI: labels, catalog entry, rail chips, one-click presets, timeframe-only editor, the
  cross conditions in the operator select, and hidden value inputs for a cross.
- [x] 7. Tests: parity against `computeIndicatorSeries('auto-trendlines')` in
  `tests/scanner-levels.test.mts`, validation/evaluator cases in `tests/scanner.test.mts`, a per-symbol
  cost bound, and the chip flow in `tests/e2e/scanner.spec.ts`.
- [x] 8. Update `ARCHITECTURE.md` with the new filter family and its boundaries.
- [x] 9. Run the unit suites, TypeScript, targeted ESLint and the production build; fix every
  task-related failure at its root cause.
- [x] 10. Verify live in a browser against `/scanner`, cross-check one hit on the chart, clean up
  browser artifacts, record the review below, commit and push.

## Notes / boundaries

- The signed contract is the one the two existing S/R level families already use: positive means the
  break is still ahead, negative that price has crossed it. Reusing it is what lets the table column,
  CSV/PDF export, chip summary and value placeholder work without new branches.
- A cross is evaluated as `price − line` changing sign between the previous bar and now, the same
  rule `price crosses SMA50` uses. Both sides use that difference, so `crossesUp` on resistance is the
  breakout and `crossesDown` on support is the breakdown.
- Out of scope: a break-lookback that re-runs the detector as of N bars ago, exposing pivot strength
  or lookback on the chip, and crypto/indices support.

## Review

Two new stock filters, `trendlineResistanceDistance` and `trendlineSupportDistance`, added as a
third member of the existing locally-computed level family. Folding them into `SCANNER_LEVEL_FIELDS`
meant the results column, CSV/PDF export, chip summary, value placeholder and the
`stripScannerLocalFilters` narrowing pass all picked them up without new branches — every one of
those already keys off `isScannerLevelField`.

`lib/scannerTrendlines.ts` is the only new file: a pure `scannerTrendlineValues` that runs
`calculateAutomaticTrendLines` on `AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS` and emits, per side, the
nearest line's price at the last bar (`ATLR`/`ATLS`) plus the previous bar's `close − line`
(`ATLRX`/`ATLSX`). `indicators.ts` was not touched — the calculator was already pure and already
run headlessly by the indicator tests.

The one genuinely new capability is the cross operators, which no level field had before: a
distance cannot say *when* a sloped line was broken. They reuse the sign-change rule
`matchesScannerTargetFilter` already applies to `price crosses SMA50`, so `crossesUp` on the
resistance line is the breakout and `crossesDown` on the support line is the breakdown, and a cross
carries no typed value. That required one exemption in `isScannerTargetedFilter`: a cross normally
demands a target series, and for a trend line the second series is the line the field already names.

`scannerBars.ts` gained a process-local memo keyed `symbol|timeframe|barCount|lastBarTime`.
Detection measures ~2 ms per symbol on 850 daily bars — fine once, but the scanner re-runs the whole
query for each 100-row page, so without the memo pagination would pay for it repeatedly.

Verified end to end against live data rather than only fixtures. On the real `/scanner`, "Within 2%
of the line" returned 63 US stocks, all with distances inside 0–2%. DELL was quoted at
`ATLR = 491.293` against a 490.81 price (+0.10%); opening DELL on the chart with Auto Trend Lines at
defaults draws two resistance lines, **491.29** and 485.90 — the scanner picked the nearer one, which
is the rule. The cross conditions returned 66 breakouts and 23 breakdowns, and every sampled row had
the previous close on the opposite side of the line from the current price. Parity is also asserted
mechanically in `tests/scanner-levels.test.mts` against `computeIndicatorSeries('auto-trendlines')`
across three histories and three seeds, beside an upper bound on per-symbol cost.

Suites run: the full `npm run test` aggregate, plus `test:scanner-levels` and `test:scanner-slope`
(neither is in that aggregate today — a pre-existing gap, left alone as unrelated). All 29 scanner
Playwright tests pass, including a new one for the chip flow. TypeScript, ESLint on every changed
source file, and the production build are clean. Console errors seen during live verification were
all the local Supabase gateway on port 8000 being down and asset-icon CDNs unreachable; no
exception came from this code.

Known boundary, agreed before starting: "already crossed and up a few percent" reaches about
1.5 ATR and five bars past the line, because the indicator deletes a line once price sustains a
break. Beyond that the setup no longer exists on the chart either. Catching a breakout that has
already run would need the detector re-run as of an earlier bar, which is deliberately not built.
