# Indicator Settings Dialog Design QA

## Comparison Target

- Source visual truth: `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-01 at 20.28.23.mov`
- Source frame used for the final comparison: `/tmp/procharting-tv-dialog.xcABO0/visibility.png`
- Browser-rendered implementation: `/tmp/procharting-tv-dialog.xcABO0/implementation-visibility-v2.png`
- Combined full-view comparison: `/tmp/procharting-tv-dialog.xcABO0/visibility-comparison-v2.png`
- Reference viewport and CSS size: 1916 × 1012 px.
- Source pixels: 1916 × 1012; implementation pixels: 1916 × 1012; device scale factor: 1.
- Density normalization: none required because source and implementation were captured at the same CSS and pixel dimensions.
- State: light theme, price-pane SMA settings open on Visibility, full chart and right sidebar visible.
- Additional source frames: Style at 4.5s and Inputs at 10.5s; final Visibility frame at 12.0s.
- Responsive check: 360 × 680 CSS px; dialog measured 332 × 592 px at x=14, y=10.

## Full-View Comparison Evidence

The combined comparison places the TradingView frame and ProCharting capture side by side at native size. Both retain an unobscured chart behind the modal, use the same compact floating-dialog hierarchy, and place the widened Visibility dialog at x=768, y=288 with a 460 × 600 px frame. Inputs and Style use the narrower 380 px frame while keeping the same left edge. Header, tab rail, control rows, separators, and split footer align closely with the source.

The surrounding chart content intentionally differs because ProCharting is showing BTCUSDT with its own watchlist and indicator set while the recording shows TradingView's ORCL workspace. The settings component, rather than the market data behind it, is the comparison target.

## Focused Comparison Evidence

The source and final captures are large enough to read every visible control without a separate crop. The full-size comparison confirms:

- short `SMA` title, close icon, Inputs/Style/Visibility tabs, and dark active underline;
- transparent backdrop with no blur or dimming;
- exact final Visibility frame metrics of x=768, y=288, width=460, height=600;
- enabled Ticks, Seconds, Minutes, Hours, Days, Weeks, Months, and Ranges rows;
- paired numeric fields with two independently operable range handles per timeframe;
- Defaults on the left and Cancel/Ok on the right in a fixed footer;
- the responsive 332 px-wide dialog stays fully reachable at 360 × 680.

## Findings

No actionable P0, P1, or P2 findings remain.

### Required Fidelity Surfaces

- Fonts and typography: the project’s existing Rubik-based UI remains intentional. Weight, scale, line height, truncation, and hierarchy closely match the source; the minor family-level difference is P3 and does not affect density or readability.
- Spacing and layout rhythm: the modal widths, 6 px radius, header/tab/footer proportions, row heights, separators, shadow, and reference placement match the recording. The chart remains crisp behind the transparent backdrop.
- Colors and visual tokens: the final controls use the project’s neutral surface, border, and near-black tokens instead of the first pass’s lavender-tinted controls. Contrast, checkbox state, active underline, and dark Ok button match the source hierarchy.
- Image quality and asset fidelity: this settings surface contains no imagery. Existing Lucide interface icons render sharply and consistently; no generated assets, placeholder art, custom SVG drawings, CSS illustrations, or emoji were introduced.
- Copy and content: `SMA`, the three tab labels, field labels, output options, visibility timeframe names, Defaults, Cancel, and Ok match the source vocabulary and capitalization.
- Interaction states: Inputs and colors update the chart live; Defaults remains reversible; Cancel, close, Escape, and backdrop restore the opening snapshot; Ok commits; focus returns to the originating gear; all visibility controls are operable and local to the dialog.
- Accessibility and responsiveness: semantic dialog, tablist/tab/tabpanel roles, accessible names, keyboard closing, focus restoration, focus styling, and compact mobile fit were verified.

## Comparison History

### Iteration 1

- [P2] The Visibility tab widened around the center, shifting the dialog’s left edge away from the source.
- [P2] Each timeframe used a single range handle instead of TradingView’s min/max pair.
- [P2] Checkboxes, borders, and the primary button inherited lavender styling that was noticeably stronger than the neutral source controls.

Fixes made:

- Anchored the dialog’s left edge while widening Visibility from 380 to 460 px.
- Implemented paired functional range inputs for every timeframe, synchronized with the min/max numeric fields.
- Mapped the dialog to the existing neutral surface, border, text, and button tokens and tightened the footer/control proportions.

### Iteration 2

Post-fix evidence is `/tmp/procharting-tv-dialog.xcABO0/visibility-comparison-v2.png`. The final capture measures x=768, y=288, width=460, height=600 and resolves all three P2 findings. No new P0/P1/P2 issues were found.

## Primary Interactions Tested

| Area | Verification | Result |
|---|---|---|
| Price-pane settings | Opened Moving Average Simple and confirmed the short `SMA` title and Inputs default tab | Passed |
| Oscillator-pane settings | Opened Connors RSI and confirmed `CRSI`, Inputs default, and three numeric inputs | Passed |
| Inputs | Changed SMA length live; chart legend updated immediately | Passed |
| Style | Opened Style and verified enabled color row, precision, price-scale label, and status-line options | Passed |
| Visibility | Verified 8 checkboxes, 12 numeric inputs, 12 range handles, and functional local changes | Passed |
| Cancel | Changed length from 88 to 77, then Cancel restored 88 and returned focus | Passed |
| Ok | Committed length 79, reopened successfully, then restored and committed 88 | Passed |
| Close button | Changed length, closed with ×, and verified rollback plus focus return | Passed |
| Escape | After a clean page reload, changed length to 75, pressed Escape, and verified rollback to 88 | Passed |
| Backdrop | Clicked outside the dialog and verified rollback | Passed |
| Defaults | Applied registry defaults and verified Cancel could restore the opening snapshot | Passed |
| Responsive fit | Tested at 360 × 680; dialog measured 332 × 592 without page-level overflow | Passed |
| Console | Checked browser/devtools logs; no runtime errors. Only the existing non-blocking Supabase duplicate-client warning appeared after repeated development refreshes | Passed |

## Follow-Up Polish

- [P3] TradingView’s typeface differs slightly from the project’s existing Rubik design system; changing the global product font is outside this component-scoped task.

final result: passed
