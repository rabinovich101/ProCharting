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

## Relative Volume follow-up — 2026-08-03

### Evidence and normalization

- Source visual truth: `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-02 at 20.24.07.mov`, specifically the Relative Volume editor and interval menu at 25–31 seconds.
- Source captures: `/tmp/prochart-relvol.F9akXM/m25.png` (default editor) and `/tmp/prochart-relvol.F9akXM/m29.png` (all interval choices), each 1914 × 1000 px.
- Browser-rendered implementation captures: `/tmp/prochart-relvol.F9akXM/implementation-default.jpg` (matching default state, 1265 × 712 px) and `/tmp/prochart-relvol.F9akXM/implementation-desktop.jpg` (applied/restored 1-hour state, 1253 × 705 px).
- Full-view comparison input: `/tmp/prochart-relvol.F9akXM/comparison-default.jpg`, with the source normalized to 705 px high beside the implementation.
- Focused filter-region comparison input: `/tmp/prochart-relvol.F9akXM/comparison-focused.jpg`, with both source and implementation panels cropped from their real captures and normalized to a common comparison canvas.
- Implementation browser viewport: 1280 × 720 CSS px. Browser device scale factor was 2; the in-app browser returned a CSS-density screenshot. Source and implementation browser shells differ, so the focused panel comparison was used for readable control-level judgment rather than claiming pixel-identical page chrome.
- Responsive verification viewport: 390 × 844 CSS px in the scanner Playwright test.
- Matching state: Relative Volume editor open, 1 day selected, no value entered, Apply disabled. The interaction pass also applied `1 hour / greater than or equal / 1.5`, then reopened the chip and confirmed all three values were restored.

### Required fidelity surfaces

- Fonts and typography: the editor continues to use ProCharting's established scanner type scale and weights. `Relative volume`, `Timeframe`, the selected interval, Condition, and Value remain readable with no clipping or unexpected wrapping.
- Spacing and layout rhythm: Timeframe appears immediately below the filter title and above Condition and Value, matching the recording's calculation-first hierarchy. The panel remains aligned to the selected rail filter and stays within the 390 px mobile viewport.
- Colors and visual tokens: existing light-surface, border, focus, disabled, and primary-action tokens are preserved. No unrelated scanner styling changed.
- Image quality and asset fidelity: this control contains no source imagery. No generated assets, placeholder art, custom SVGs, CSS art, or replacement icons were introduced.
- Copy and content: the discoverable/editor name is exactly `Relative volume`, with no `10D`. The compact rail/table label remains `Rel vol`. The interval list matches the recording: 1 minute, 5 minutes, 15 minutes, 30 minutes, 1 hour, 2 hours, 4 hours, 1 day, 1 week, and 1 month.
- Behavior and accessibility: there is no Length control. Timeframe, Condition, Value, Apply, Remove, and close/back actions are semantic controls. Apply remains disabled until a value is entered; the applied chip exposes the chosen timeframe, and reopening restores it.

### Comparison history

1. Earlier production finding — P1: the live editor was still labeled `Relative volume (10D)` and exposed no timeframe selector, so users could not reproduce the TradingView Relative Volume flow.
2. Fix: introduced canonical timeframe-aware `relativeVolume`, retained legacy `relativeVolume10d` compatibility, migrated saved presets to daily Relative Volume, and routed non-daily intervals to TradingView columns such as `relative_volume_10d_calc|60`.
3. Post-fix evidence: the combined default-state and focused comparisons show the corrected name, 1-day default, and calculation-first control order. Browser interaction verified all ten interval options, applied/restored the 1-hour state, and returned no console warnings or errors. Automated mobile coverage verified the editor width does not exceed 390 px.

### Findings

No actionable P0, P1, or P2 mismatch remains for Relative Volume naming, interval selection, control order, applied state, saved-state restoration, desktop layout, or mobile containment.

final result: passed

---

# Scanner subject-menu design QA

- Source visual truth: `/tmp/procharting-scanner-audit/02-tradingview-price-menu.png`
- Implementation: `/tmp/procharting-scanner-audit/06-procharting-price-menu-final.jpg`
- CSS viewport: 1280 × 720 at device pixel ratio 2
- Source pixels: 1280 × 720
- Implementation capture pixels: 1253 × 705 (the in-app browser capture excludes its scrollbars)
- State: stock scanner with the Price subject menu open
- Retention: the temporary captures were removed after the accepted comparison, per the
  repository's test-artifact cleanup policy.

## Full-view comparison

The TradingView reference and ProCharting implementation were opened together in one
comparison pass. ProCharting intentionally retains its existing 340 px scanner drawer,
type scale, spacing, borders, and color tokens instead of copying TradingView's brand shell
or chip-anchored popover. Within that product constraint, the information hierarchy is the
same: subject title, focused search, readable preset name plus supporting description, and
a persistent Manual setup action. The menu remains legible over the dense scanner table and
does not introduce a new visual system.

TradingView's Price reference also includes price-versus-indicator conditions. Those are
intentionally kept in ProCharting's established EMA and moving-average filters; this change
only replaces generic starter-rail placeholders with conditions that belong to each named
subject.

## Focused comparison

A separate crop was not needed: all menu typography, borders, spacing, and copy are clearly
readable at the full-view size. Automated checks cover the longer P/E, EPS growth, dividend,
revenue, ROE, beta, sector, analyst-rating, and earnings menus where the Price screenshot is
not representative.

## Required fidelity surfaces

- Fonts and typography: existing ProCharting families and dense UI weights are preserved;
  titles, reporting-period context, preset names, and descriptions retain clear hierarchy
  without truncation in the tested states.
- Spacing and layout rhythm: the existing drawer geometry and row rhythm are unchanged;
  added two-line headers and optional descriptions fit the established spacing. The menu is
  usable at 1280 px and in the tested 390 × 844 viewport.
- Colors and tokens: all new states use existing surface, text, muted, line, focus, and blue
  tokens. No new palette or hard-coded subject color was introduced.
- Image quality and assets: the menu contains no imagery. The selected-state check uses the
  project's existing Lucide icon dependency.
- Copy and content: each rail subject has only its relevant ranges, categories, rating
  choices, or relative date windows, with fixed periods such as `1 day`, `TTM YoY`,
  `Trailing 12 months`, `1 month`, and `1 year` shown in context.

## Interaction and diagnostics

- Preset search receives initial focus and Tab advances to the first preset.
- One-click numeric, categorical, missing-rating, and relative-date choices emit validated
  scanner request payloads and readable active-filter summaries.
- Manual setup remains available for numeric customization; moving-average catalog entries
  retain their existing preset-first flow.
- Playwright verifies the menu at 390 × 844 without document overflow.
- In-app browser developer logs contain no errors or warnings from the scanner flow.

## Findings and comparison history

No actionable P0, P1, or P2 visual or interaction differences remain within the requested
subject-menu scope. The first combined comparison passed; no visual fix-and-recapture
iteration was required. The source and implementation use different product shells by
design, so pixel-level brand matching is not an acceptance criterion.

final result: passed
