# Design QA: scanner technical-indicator filter

## Evidence

- Source visual truth: `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-14 at 9.49.34.mov`
- Source comparison frame: `/tmp/procharting-scanner-reference-root/frame-52.png`
- Browser-rendered implementation: `/tmp/procharting-scanner-reference-root/implementation-manual.png`
- Full-view combined comparison: `/tmp/procharting-scanner-reference-root/comparison-full.png`
- Focused filter-dialog comparison: `/tmp/procharting-scanner-reference-root/comparison-focused.png`
- Cleanup: the temporary extracted frames and Playwright screenshots were removed after the
  comparison, as required by the project workflow; their capture paths remain recorded here.
- Viewport: 1914 × 1012 CSS px, Chromium, desktop
- Pixel dimensions: source 1914 × 1012; implementation 1914 × 1012
- Density normalization: implementation captured at device scale factor 1; source frame and
  implementation were compared 1:1 without resizing. The combined full view is 3828 × 1012.
- State: Bollinger Bands 20, Upper plot, 1 day, Above or equal, Value target, empty value.

## Findings

No actionable P0, P1, or P2 mismatch remains.

- Fonts and typography: both states preserve a compact desktop-scanner hierarchy. ProCharts uses
  its existing workbench type scale and uppercase parameter labels rather than importing
  TradingView typography; the controls remain clear, untruncated, and optically consistent with
  the surrounding ProCharts scanner.
- Spacing and layout rhythm: the reference uses a shorter auto-applying popover. ProCharts uses
  its established, slightly taller explicit-Apply editor with labeled parameter groups. The
  source plot, condition, target, and value retain the same reading order, alignment, and dense
  control sizing. No control overlaps, clips, or hides a persistent action at either the 1914 px
  capture width or the default 1280 px Playwright viewport.
- Colors and visual tokens: the neutral surface, border, focus, muted-label, and primary-action
  colors all use the existing ProCharts scanner tokens. Contrast and active focus are clear.
- Image quality and asset fidelity: the filter dialog contains no source imagery or decorative
  assets to reproduce. Existing Lucide navigation/close icons remain sharp and aligned; no
  placeholder, CSS-art, or replacement illustration was introduced.
- Copy and content: `Bollinger Bands`, `Upper`, `Above or equal`, `Value`, and `Enter value` match
  the reference state. Explicit `Length`, `Plot`, and `Timeframe` labels clarify the parameters
  while preserving the recording's behavior.
- Interaction and accessibility: catalog search, the ten recorded presets, Manual setup,
  length/timeframe/source Plot, comparison condition, target/target length/target plot, percent
  bounds, Apply, filtered rows, chip summary, and restored editor state were exercised. Controls
  use semantic labels and remained keyboard-addressable through Playwright role/label queries.
- Console and network: a clean QA run instrumented console errors, page errors, and unexpected
  HTTP failures across the filter interaction and found none. The isolated test supplied its
  expected optional preset-sync response and existing logo fixture; the normal focused E2E also
  passes when optional account sync is unavailable.

## Open Questions

None. The taller dialog and explicit Apply action are intentional ProCharts design-system
constraints, not missing TradingView behavior.

## Comparison History

1. The initial evidence capture used the test's later 50-period / 1-hour state, so it was rejected
   during normalization rather than judged as a visual mismatch.
2. The implementation was recaptured at the reference's 20-period / 1-day state and combined with
   the source in both full-view and focused comparisons. This first valid comparison found no
   actionable P0/P1/P2 differences, so no visual code fix or additional design iteration was
   required.

## Implementation Checklist

- [x] Match source and implementation viewport, state, crop, and density.
- [x] Compare the full scanner composition in one combined image.
- [x] Compare the readable filter-dialog region in one focused image.
- [x] Check typography, spacing, colors, image/asset fidelity, icons, and copy.
- [x] Exercise the primary interaction path and restored state.
- [x] Check console, page, and unexpected network errors during the interaction.

## Follow-up Polish

No P3 polish is required for this task.

final result: passed
