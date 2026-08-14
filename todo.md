# TradingView pane control buttons

Goal: replicate TradingView's per-pane hover buttons (seen in the user's screen recording of
tradingview.com) on every chart pane row in ProCharts — same buttons, same names/tooltips,
same behavior:

- **Move pane up** / **Move pane down** — reorder the pane in its stack (the price pane can
  move below indicator panes and vice versa, exactly like TradingView).
- **Delete pane** — indicator panes only; removes the indicator (existing `removeIndicator`).
- **Collapse pane** (`⌘ + Double click`) — indicator panes only; shrinks the row to a slim
  32px header strip; becomes **Restore pane**.
- **Maximize pane** (`Double click`) — the pane fills the whole stack, others shrink to 0;
  becomes **Restore pane**.
- Buttons appear on pane hover at the pane's top-right, with 15×15 TradingView SVG icons
  inside measured 26×26 controls and portalled tooltips that preserve the exact accessible
  TradingView names and shortcut copy.

## Verified TradingView spec (from live tradingview.com DOM)

- Container top-right of each pane; buttons revealed on pane hover; SVG viewBox `0 0 15 15`.
- Main (price) pane shows only Move down + Maximize; indicator panes show all five.
- Top pane has no Move up, bottom pane has no Move down.
- Tooltip names: "Move pane up", "Move pane down", "Delete pane", "Collapse pane"
  (+ ⌘ + Double click), "Restore pane", "Maximize pane" (+ Double click).
- Double-click on a pane toggles maximize; ⌘+double-click toggles collapse.

## Checklist

- [x] 1. `lib/paneStackSizes.ts`: add `orderPaneStackSizes` (id-keyed reorder) and extend
  `getPaneStackGridTemplateRows(sizes, { collapsedRowIds, maximizedRowId })` — collapsed rows
  render as fixed 32px tracks, a maximized row takes `minmax(0, 1fr)` and all others
  `minmax(0, 0fr)` with 0px gaps. Row minimums keyed by id (price = 160px) instead of index —
  identical output for the existing price-first order. Unit tests in
  `tests/chart-layout-sync.test.mts` for reorder/collapse/maximize/backward compat.
- [x] 2. New `components/pane-controls.tsx`: `PaneControls` component with TradingView's exact
  SVG paths (up/down arrows, trash, inward/outward chevrons, brackets) and exact action
  names. Visibility rules per pane state (first/last row, price vs indicator, collapsed,
  maximized).
- [x] 3. `components/chart-pane.tsx`: new optional props `paneControls`, `priceRowOrder`,
  `priceRowMaximized`, `priceOwnsTimeScale`, `hasMaximizedRow`, and
  `onPriceRowDoubleClick` — rendered/applied on the price row only.
- [x] 4. `ChartWorkspace.tsx` wiring:
  - State (session-only, not persisted): `pricePaneRowIndexByPane`,
    `collapsedPaneRowIdsByPane` (sets of indicator ids), and
    `maximizedPaneRowIdByPane` (row id or null per chart pane).
  - `getPaneStackRowOrder(paneIndex)` = visible oscillator ids with `price` spliced at the
    stored index; CSS `order` on rows/handles does the visual reorder (DOM order untouched).
  - `movePaneRow` — indicator↔indicator swaps delegate to existing `moveIndicator` (with the
    visible oscillator id list, same as the legend menu); crossing the price row only moves
    the stored price index.
  - `handleIndicatorPaneResizeStart` switches from index pairs to row-id pairs so divider
    drags resize the visually adjacent rows; handles next to collapsed rows get `disabled`.
  - Collapsed rows render a slim header (indicator name) over the canvas; oscillator legend
    overlays skip collapsed rows and rows hidden by a maximize; price legend hides while
    another pane is maximized.
  - Row `onDoubleClick`: plain = toggle maximize, ⌘ = toggle collapse (indicator rows);
    ignored on controls/non-canvas targets, while a drawing tool is active, and right after a
    drawing double-click (text editor/drag) via a suppression ref.
  - All state changes call `requestLegendRender()` so legend tops track the new layout.
- [x] 5. `app/globals.css`: `.chart-pane-controls` hover reveal, collapsed-header strip,
  disabled resize-handle style, handle hiding under `data-has-maximized`, and alignment next
  to either left or right price scale.
- [x] 6. Close the remaining reference-fidelity gap: use the measured 26px control size and
  reproduce TradingView's hover tooltip copy, including `Double click` for Maximize and
  `⌘ + Double click` for Collapse while keeping the exact accessible action names.
- [x] 7. Extend regression coverage for hide/show ordering reconciliation and active drawing
  tools suppressing pane double-click maximize; rerun all focused pane-control Playwright
  tests after the final implementation change.
- [x] 8. Run final verification: pane-stack unit tests, TypeScript, lint, production build,
  and proportionate broader tests. Inspect the running app in the in-app browser, exercise
  all primary pane-control states, and check DevTools console errors.
- [x] 9. Complete blocking visual QA: capture the same reference and implementation state at
  the same viewport, build a combined comparison, resolve every P0/P1/P2 mismatch, and write
  `design-qa.md` with `final result: passed`.
- [x] 10. Update `ARCHITECTURE.md` with the discovered pane-stack behavior and finish this
  file's Review section. Remove throwaway `tv-*.png`, Playwright result files, temporary
  comparison files, and test processes while retaining the final cited design-QA evidence.
- [x] 11. Review the final diff for task-only scope, commit it, push the tracked branch, and
  confirm the worktree is clean.

## Notes / boundaries

- Row order (`pricePaneRowIndexByPane`), collapse and maximize are session-only, matching
  TradingView's transient view state; persisted saved layouts keep positional
  `paneStackPercents` untouched.
- No "Manage panes" overflow button (not demoed in the video); the five core buttons only.
- Tooltips use a body portal so the source-matched shortcut treatment is not clipped by pane
  overflow; exact `aria-label` names and a native `title` fallback remain on every button.

## Review

- Implemented the complete TradingView pane-control strip for price and oscillator rows:
  legal Move up/down, indicator Delete, indicator Collapse/Restore, and Maximize/Restore,
  including plain and Command double-click behavior.
- Kept layout behavior coherent across reordering, hidden indicators, collapsed/maximized
  rows, adjacent divider resizing, time-axis ownership, drawing selection/editor state, and
  replay start-point picking. The presentation state is intentionally session-only.
- Matched the measured reference at native density: 26×26 controls, 15px glyphs, 2px gaps,
  exact labels, `Double click`, and the separate 27×18px Command keycap. `design-qa.md`
  records the combined source/implementation evidence and ends with `final result: passed`.
- Final verification passed: TypeScript, lint, all 13 unit-test scripts (57 TAP subtests),
  production build, and the complete 16-test Chromium pane/replay suite. A fresh production
  in-app-browser smoke verified Maximize/Restore and found no console warnings or errors.
- Removed throwaway root captures, Playwright result files, and `/tmp` comparison files. The
  final comparison artifacts referenced by `design-qa.md` are retained as QA evidence.
