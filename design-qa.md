# TradingView pane controls — design QA

## Comparison target

- Source visual truth: `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-14 at 10.00.18.mov`. The primary comparison is the fully rendered **Collapse pane** tooltip at `00:29.276667` (decoded frame 1426, one-based); the earlier **Maximize pane** comparison uses approximately `00:36.0`.
- Implementation screenshots: `/Users/olegrabinovich/.codex/visualizations/2026/08/14/01a0009c-7e4d-7e72-9add-ed0bf9862de5/pane-controls-collapse-implementation.png` for Collapse and `/Users/olegrabinovich/.codex/visualizations/2026/08/14/01a0009c-7e4d-7e72-9add-ed0bf9862de5/pane-controls-three-pane.png` for Maximize.
- Collapse viewport and density: `1914 × 1012` CSS px, `deviceScaleFactor: 1`. Source and implementation are both `1914 × 1012` pixels, so no density normalization was needed. The recorded frame includes browser chrome; the focused comparison removes that non-product mismatch without rescaling either control region.
- Maximize viewport and density: `1918 × 1015` CSS px, `deviceScaleFactor: 1`; source and implementation were compared at equal pixel dimensions.
- State: light theme; three-pane chart; an oscillator row is hovered over Collapse or Maximize; all legal Up, Down, Delete, Collapse, and Maximize controls are visible; the matching tooltip and shortcut segment are open.

## Evidence

- Collapse full-view comparison: `/Users/olegrabinovich/.codex/visualizations/2026/08/14/01a0009c-7e4d-7e72-9add-ed0bf9862de5/pane-controls-collapse-full-comparison.png`. Each native `1914 × 1012` frame is downsampled to `957 × 506` only for the side-by-side board. The control strip occupies the same top-right position immediately left of the price scale.
- Collapse focused native-density comparison: `/Users/olegrabinovich/.codex/visualizations/2026/08/14/01a0009c-7e4d-7e72-9add-ed0bf9862de5/pane-controls-collapse-comparison.png`. Both `360 × 130` crops remain at 1:1 density and show the exact Collapse label, divider, separate Command keycap, `+ Double click` copy, caret, and five-button strip.
- Maximize full-view and focused comparisons: `/Users/olegrabinovich/.codex/visualizations/2026/08/14/01a0009c-7e4d-7e72-9add-ed0bf9862de5/pane-controls-full-comparison.png` and `/Users/olegrabinovich/.codex/visualizations/2026/08/14/01a0009c-7e4d-7e72-9add-ed0bf9862de5/pane-controls-comparison.png` retain the earlier same-state evidence for Maximize.
- Browser-rendered verification: `/Users/olegrabinovich/.codex/visualizations/2026/08/14/01a0009c-7e4d-7e72-9add-ed0bf9862de5/pane-controls-live-browser.png`.

## Findings

No actionable P0, P1, or P2 differences remain in the pane-control component.

- Fonts and typography: the tooltip uses TradingView's compact system-font stack at 13px, a white action label, muted shortcut text, and a single-line hierarchy. The native-density comparison shows the source and implementation text occupying the same visual width and height; labels and shortcut copy are exact.
- Spacing and layout rhythm: controls are `26 × 26` px with 15px glyphs, 2px gaps, 4px radii, and a 1px pale border. The Collapse keycap is `27 × 18` px. The source tooltip is approximately `235 × 26` px including antialiasing; the implementation comparison measures within 2px at `235 × 26`. The toolbar sits immediately left of the price scale and the tooltip is centered above its trigger with a downward caret.
- Colors and visual tokens: light translucent control surfaces, muted-gray icons, the measured `#272727` tooltip, filled gray keycap, white label, muted shortcut, divider, and active dark Restore state match the reference treatment while the buttons continue using the project's theme tokens.
- Image quality and asset fidelity: the vector glyphs remain sharp at native density and use the source-derived TradingView paths for arrows, trash, collapse/restore, and maximize/restore. No raster placeholder or approximate decorative asset is present.
- Copy and content: `Move pane up`, `Move pane down`, `Delete pane`, `Collapse pane`, `Maximize pane`, and `Restore pane` are exact. Collapse adds `⌘ + Double click`; Maximize adds `Double click`.
- Behavior and accessibility: legal arrows follow visual position; the price pane omits Delete/Collapse; indicator panes support Delete/Collapse; collapsed and maximized states expose Restore correctly; buttons retain exact accessible names and keyboard focus treatment.
- Responsive resilience: toolbar alignment is derived from the live price-axis width and supports both left and right price-scale layouts. Focused Playwright coverage passed at the normal desktop viewport; the Collapse QA capture passed at `1914 × 1012` and the Maximize capture at `1918 × 1015`.
- Out-of-scope visual differences: symbols, chart data, indicator plots, and surrounding TradingView/ProCharts product chrome differ intentionally; the requested comparison target is the pane-control strip and its pane behavior.

## Comparison history

1. Initial reference review found two P2 fidelity gaps: controls rendered at 28px instead of the measured 26px, and native one-part titles omitted TradingView's visible shortcut segment.
2. The controls were resized to 26px and a portalled two-part tooltip was added so it can cross pane overflow boundaries exactly like the source.
3. A later source-frame inspection found a remaining P2 in Collapse: Command and `+ Double click` were one undifferentiated shortcut segment. They were split into a semantic `kbd` keycap and plain trailing copy.
4. The first native-density Collapse comparison then found the outlined keycap and dark navy tooltip were narrower and darker than the recording. The tooltip was aligned to the measured charcoal palette and reference font metrics, and the keycap became a filled `27 × 18` element. The final full-view and focused comparisons show no remaining P0/P1/P2 mismatch; the only residual P3 variance is subpixel antialiasing from video compression.

## Primary interactions and console

- Tested: hover reveal and tooltip; Move up/down; Delete; Collapse/Restore; Maximize/Restore; plain and Command double-click; hide/show order reconciliation; adjacent-divider resizing after reorder; drawing-tool and replay-picker double-click suppression; selected-drawing UI reconciliation; time-axis ownership; and persisted pane percentages.
- In-app browser: the final production build was loaded after the consolidated verification run; Maximize changed the price control to active Restore and Restore returned it to Maximize. The earlier same-density interaction capture verified the custom tooltip with the exact shortcut copy.
- DevTools console: zero warning or error entries after the final production load and Maximize/Restore smoke.
- Final automated gates: TypeScript, lint, all 13 unit-test scripts (57 TAP subtests), production build, and the complete 16-test Chromium pane/replay suite passed.

## Implementation checklist

- [x] Match button size, spacing, order, icons, borders, and hover reveal.
- [x] Match action labels and shortcut tooltip presentation.
- [x] Verify normal, collapsed, maximized, reordered, hidden, resized, and deleted states.
- [x] Verify keyboard/accessibility names and drawing-tool double-click isolation.
- [x] Pass browser interaction, console, focused E2E, unit, lint, type, and production-build checks.

## Follow-up polish

- P3: none required; browser/video antialiasing differences are expected and not actionable.

final result: passed
