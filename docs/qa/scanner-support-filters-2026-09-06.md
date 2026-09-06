# Scanner support filters: all-option verification

Tested 2026-09-06. Scope: **Distance to support (S/R Breaks) %** and **Distance to support (S/R Vol) %** only.

**Result: ordinary supported-data filtering works, but neither filter is fully reliable across every offered option.** Two numerical/input defects were reproduced. Four short timeframe choices are explicitly unsupported by live stock data. Four-hour accuracy could not be verified. Broad S/R Breaks scans cover only part of the stock universe.

## Every comparison option

Both filters offer exactly these six conditions. All passed normal UI cases and live include/exclude requests. Each can fail at an exact decimal boundary because the computed percentage has floating-point error.

| Condition | Ordinary comparisons, both filters | Exact decimal boundary, both filters |
|---|---|---|
| Greater than | Pass | Can incorrectly include an equal value |
| Greater than or equal | Pass | Can incorrectly exclude an equal value |
| Less than | Pass | Can incorrectly include an equal value |
| Less than or equal | Pass | Can incorrectly exclude an equal value |
| Equal to | Pass | Can incorrectly exclude an equal value |
| Between | Pass, inclusive endpoints | Can incorrectly exclude an endpoint |

The live checks passed 28 operator assertions using the exact raw numeric values returned by the API. This does not contradict the deterministic decimal defect below: serializing the already-computed floating-point number reproduces its error in the threshold too.

## Every timeframe option

With controlled fixture data, every UI choice submitted the correct timeframe, rendered its corresponding series, and restored the selection when reopened. Live accuracy was checked independently against raw support keys and prices with `query=AAPL`; NVDA was also checked for 1 minute and 4 hours.

| Timeframe | S/R Breaks live stock result | S/R Vol live stock result |
|---|---|---|
| 1 minute | Unsupported: explicit warning | Unsupported: explicit warning |
| 5 minutes | Unsupported: explicit warning | Unsupported: explicit warning |
| 15 minutes | Unsupported: explicit warning | Unsupported: explicit warning |
| 30 minutes | Unsupported: explicit warning | Unsupported: explicit warning |
| 1 hour | Pass: support and percentage verified | Pass: support and percentage verified |
| 2 hours | Pass: support and percentage verified | Pass: support and percentage verified |
| 4 hours | No support for AAPL or NVDA; unverified | No support for AAPL or NVDA; unverified |
| 1 day | Pass: support and percentage verified | Pass: support and percentage verified |
| 1 week | Pass: support and percentage verified | Pass: support and percentage verified |
| 1 month | Pass: support and percentage verified | Pass: support and percentage verified |

The short-timeframe warnings identify a backend limitation, not a failed comparison:

- Breaks, 1 minute: “The candle lake does not cover the 1 timeframe, so those conditions cannot be evaluated.”
- Vol, 1 minute: “The scanner snapshot does not maintain SRVS|1, SRVR|1. Choose a timeframe the snapshot covers.”
- Equivalent warnings name 5, 15, and 30 for the other unsupported choices. NVDA reproduced the 1-minute warnings.
- Four-hour requests returned no results even with wide bounds, without a warning. This does **not** prove the calculated level is wrong; there was no level to audit.

## S/R Breaks pivot inputs

| Check | Result |
|---|---|
| Default Left/Right Bars | 15 / 15 restored correctly |
| Every integer 1–100 in each UI input | All 200 input values accepted |
| Invalid blank, 0, −1, 1.5, 101, abc, Infinity | Apply disabled for each input |
| Every left/right pair 1–100 × 1–100 | All 10,000 validated; lookup, matching, URL roundtrip passed |
| Chart parity | 8 pivot geometries × 4 candle histories passed |
| Live AAPL 1/1, 5/5, 15/15, 100/100 | Correct keys; distances 2.240835%, 6.063068%, 6.241210%, 47.116915% |

S/R Vol exposes timeframe only and correctly uses its built-in volume-ranked level settings. Existing chart-versus-scanner volume support parity tests passed.

## Reproduced defects

### Exact decimal boundaries are unreliable in both filters

Both calculate `(price - support) / price * 100`, then use strict numeric comparisons without a tolerance.

1. Price **210**, support **201.6**: mathematically **4%**, computed **4.000000000000003**. Greater than 4 incorrectly matches; Equal to 4, Less than or equal to 4, and Between 0–4 incorrectly reject.
2. Price **100**, support **98.9**: mathematically **1.1%**, computed **1.0999999999999943**. Less than 1.1 incorrectly matches; Greater than or equal to 1.1, Equal to 1.1, and a range starting at 1.1 incorrectly reject.

The two-field boundary matrix produced 20 incorrect results out of 32 assertions. The local browser also reproduced the existing Apple volume-support fixture displaying +4.00% under a wider range and disappearing under Equal to 4. This is a calculation/comparison defect, separate from ordinary two-decimal display rounding.

Relevant functions: `resolveScannerLevelValue`, `matchesScannerFieldFilter` in `packages/scanner-core/src/query.ts`.

### Invalid numeric text can silently remove the condition

Reproduction for **either** filter:

1. Select Between.
2. Enter `abc` in From and `0` in To.
3. Apply remains enabled.
4. Apply the filter: the invalid condition is treated as inactive, so rows pass without that restriction.

Both local browser reproductions returned Apple and NVIDIA. A live-data UI run also submitted a Vol condition with `value: "abc"`, received HTTP 200 without warnings, and retained AAPL under the remaining valid Breaks condition. The Vol chip lost its numeric condition text. Invalid upper bounds with a valid lower bound have the opposite behavior in the matcher: they reject every row. Blank fields are correctly blocked by the UI; nonempty invalid text is not.

Root cause: the editor's Apply guard checks nonempty strings, while `isScannerFieldFilterActive` treats unparsable numeric values as inactive and matching skips inactive conditions.

Relevant code: `applyFieldFilter` and Apply disabled expression in `features/scanner/components/ScannerClient.tsx`; numeric parsing and active-filter handling in `packages/scanner-core/src/query.ts`.

## Live coverage limitation

A daily S/R Breaks 15/15 stock scan evaluated **2,000 of 12,552 candidates (15.9%)**, reported `complete: false`, and warned that the search was partial. It therefore cannot establish all matching stocks in the market. The API exposes this limitation explicitly.

| Broad daily range | Reported matches | Returned rows independently audited | Coverage |
|---|---:|---:|---|
| Breaks 0–2% | 130 | 20 | Partial |
| Breaks −2–0% | 129 | 100 | Partial |
| Vol 0–2% | 4,883 | 100 | Complete reported |
| Vol −2–0% | 94 | 94 | Complete reported |

All audited rows satisfied their requested ranges. All 94 negative-range Vol results were exactly zero, which is allowed by inclusive endpoints. Narrow AAPL scans and combined AND conditions reported complete coverage.

## Evidence and limits

- Existing `tests/scanner.test.mts` and `tests/scanner-levels.test.mts` passed.
- The expanded core matrix passed 50,118 assertions covering all pivot pairs and all timeframe mappings. These verify filter plumbing and validation; they are not 10,000 separate live market-data calculations.
- Chart parity passed 32 Breaks geometry/history cases plus the existing Vol parity cases.
- Eight positive browser cases passed, covering both filters' ordinary comparisons, editing, clearing, independent removal, AND behavior, missing series, all ten timeframe choices, and pivot inputs. Additional browser cases reproduced invalid input and the decimal failure.
- Chromium DevTools Runtime and JavaScript Log diagnostics were empty during the completed comparison/removal tests and the live-data UI session.
- Initial live audit: 12 filtered requests plus baseline, 319 returned rows, 320 per-condition checks, zero mismatches. Expanded audit: 56 narrow requests, 20 filter/timeframe combinations, 28 operator assertions, four live pivot configurations, supplementary NVDA checks.
- Production API: `https://procharts.thefiscalwire.com/api/scanner`. Production page required login. Browser checks used the local scanner with the repository's local test session, controlled fixtures for exact cases, and an additional session forwarding scanner requests unchanged to the live API. No production sign-in was bypassed.
- Live prices/levels are observations at test time, not guarantees of market-data freshness or future values. Timeframe rows marked unverified must not be treated as passing accuracy checks.
- Source and live deployment were assessed separately. Concurrent oscillator changes did not alter the inspected support-filter paths.
- No product fixes or deployments were made. Temporary browsers, scripts, screenshots, and Playwright outputs were removed; these report/evidence files are intentional deliverables.

Structured live evidence: [initial audit](support-filter-live-qa.json), [all-option audit](support-filter-all-options-live.json).
