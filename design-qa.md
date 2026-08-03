# Scanner Indicator Filter Design QA

## Comparison target

- Source visual truth: `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-02 at 20.24.07.mov`.
- Recording dimensions and duration: 1914 × 1000 px, 117.8 seconds.
- ATR search reference: `/tmp/procharting-scanner-reference.FJi07x/frame-68.png`.
- RSI Length reference: `/tmp/procharting-scanner-reference.FJi07x/frame-84.png`.
- RSI Timeframe reference: `/tmp/procharting-scanner-reference.FJi07x/frame-88.png`.
- Browser-rendered implementation captures: `/tmp/procharting-scanner-reference.FJi07x/implementation-atr-search.png`, `/tmp/procharting-scanner-reference.FJi07x/implementation-rsi-editor.png`, and `/tmp/procharting-scanner-reference.FJi07x/implementation-atr-editor.png`.
- Combined source/implementation comparisons: `/tmp/procharting-scanner-reference.FJi07x/comparison-atr-search.png` and `/tmp/procharting-scanner-reference.FJi07x/comparison-rsi-editor.png`.
- Implementation browser viewport: 1253 × 705 CSS px at device scale factor 1.
- Responsive verification viewport: 390 × 844 CSS px.

## Required fidelity surfaces

- Copy and naming: every technical indicator appears once using `Full Name (SHORT)`. No discoverable RSI, SMA, or EMA entry contains a hardcoded period. Both `Average True Range (ATR)` and `Average True Range Percent (ATR %)` are discoverable by searching ATR.
- Information hierarchy: the selected indicator name leads the editor; Length and Timeframe appear before Condition and Value, matching the recording's calculation-first order.
- RSI periods: 2, 3, 4, 5, 7, 9, 10, 14, 20, 21, and 30, with 14 selected by default.
- Timeframes: 1 minute, 5 minutes, 15 minutes, 30 minutes, 1 hour, 2 hours, 4 hours, 1 day, 1 week, and 1 month, with 1 day selected by default.
- ATR: the standard TradingView 14-period calculation is shown with Length 14 and the full Timeframe selector. ATR percent is presented as a separate filter.
- Applied state: chips expose the short name, calculation length, timeframe, condition, and value. Reopening a chip restores every selected parameter.
- Visual system: the implementation keeps ProCharting's existing light scanner surface, compact borders, typography, and filter-panel anchoring while matching the reference control density and order. No new image assets, generated artwork, custom SVGs, or emoji were introduced.
- Accessibility: dialogs, searchable catalog, comboboxes, buttons, labels, expanded state, and disabled Apply state remain semantic and keyboard-addressable.

## Interaction and data verification

| Area                    | Verification                                                                                                               | Result                        |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Canonical catalog       | Inspected the open filter catalog and asserted one exact button for SMA, EMA, RSI, MACD, ATR, and ATR percent              | Passed                        |
| Numbered duplicates     | Searched catalog button text for numbered SMA, EMA, and RSI forms                                                          | Passed; none found            |
| ATR discovery           | Searched `ATR` and received exactly the two Average True Range variants                                                    | Passed                        |
| RSI parameters          | Inspected all 11 Length options and all 10 Timeframe options                                                               | Passed                        |
| ATR parameters          | Confirmed fixed Length 14 and all 10 Timeframe options                                                                     | Passed                        |
| Request serialization   | Applied RSI 21 / 1 hour / less than 70 and observed the encoded API filter `{field: "rsi", length: "21", timeframe: "60"}` | Passed                        |
| Edit restoration        | Reopened the applied RSI chip and verified Length 21, Timeframe 1 hour, Less than, and Value 70                            | Passed                        |
| Live provider path      | Applied RSI 21 / 1 hour together with ATR 14 / 1 hour and received HTTP 200 with 10,885 matching stocks                    | Passed                        |
| Mobile layout           | Playwright exercised the full scanner at 390 × 844                                                                         | Passed                        |
| DevTools console        | Checked after catalog, editor, apply, restore, ATR, and combined-filter interactions                                       | Passed; no errors or warnings |
| Legacy compatibility    | Loaded separate SMA20 and SMA50 constraints and retained both as canonical parameterized chips                             | Passed                        |
| Automated browser suite | Ran all scanner Playwright cases, including canonical names, request payload, restoration, legacy migration, and mobile    | Passed; 9/9                   |

## Findings

No actionable P0, P1, or P2 visual or interaction differences remain for the requested indicator naming, ATR discovery, period selection, timeframe selection, serialization, or restoration flow.

### Follow-up polish

- [P3] TradingView places its filter popover at the left edge of its own branded screener shell. ProCharting keeps the established panel anchored to the selected filter control; changing the product-wide scanner shell was outside this indicator-focused change and does not alter the requested workflow.

final result: passed
