# Fix: indicator settings gear → TradingView-style modal dialog

## Problem (reproduced in browser)

Clicking the gear ("Settings") button on an on-chart indicator opens an **inline panel inside the legend strip**:

- The price-pane legend overlay is capped at `max-height: min(38vh, 188px); overflow-y: auto` (`globals.css:2945`), so the settings panel is squeezed/clipped into a scrolling strip at the chart's top-left and shoves legend rows around (measured: panel got 139px height inside the 188px box).
- Playwright could not even click the gear reliably: `.indicator-legend-actions` animates `max-width: 0 → 100px` in-flow (`globals.css:3018-3038`), so the button slides under the cursor (intercepting elements alternated between `.indicator-legend-main`, `.indicator-legend-value`, the overlay).

## Expected behavior (tradingview.com)

Gear click opens a **floating modal dialog**: title bar with indicator name + close ×, body with the inputs, footer buttons; closes on ×, Escape, and backdrop click. Legend rows never move.

## Root cause

`TEST/binance-chart-test/app/page.tsx:20817-21219` renders `.indicator-settings-panel` **in-flow inside the legend row** (`renderLegendRow`), i.e. inside the height-capped, scrollable `.indicator-legend-overlay`.

## Plan (checklist)

Files: `TEST/binance-chart-test/app/page.tsx`, `TEST/binance-chart-test/app/globals.css`. Reuse existing modal pattern (`header-modal-backdrop` / `header-modal` / `header-modal-title` / `settings-footer` / `settings-ok`).

- [x] 1. `page.tsx`: extract the settings fields JSX (the `canEdit*` flags + all `<label>` blocks, lines ~20680-20721 + 20819-21217) from `renderLegendRow` into a component-scope helper `renderIndicatorSettingsFields(indicator)` (pure function of `indicator` + its definition).
- [x] 2. `page.tsx`: delete the inline `{settingsTarget && <div className="indicator-settings-panel">…}` block from the legend row; keep `data-settings-open` on the row (actions stay visible while dialog is open) and keep the more-panel inline as-is.
- [x] 3. `page.tsx`: render one modal at root level (next to the other `header-modal-backdrop` dialogs, ~line 25302): backdrop click closes; `role="dialog" aria-modal="true"`; title = indicator display name + × close; body = `.indicator-settings-panel` grid with the extracted fields (live-apply via existing `updateIndicatorSettings`, unchanged); footer = "Defaults" (reset settings to `{}`) + "OK" (close).
- [x] 4. `page.tsx`: outside-`pointerdown` closer (line 12181) — add `!targetElement?.closest('.indicator-settings-dialog')` so clicks inside the dialog don't close it.
- [x] 5. `page.tsx`: global Escape handler (lines 12211-12232) — add `setSettingsTarget(null); setMoreTarget(null);` so Esc closes the dialog (TradingView behavior).
- [x] 6. `globals.css`: add `.indicator-settings-dialog` (width `min(420px, calc(100vw - 28px))`) + `.indicator-settings-dialog-body` (padding, `overflow-y: auto`, max-height); remove card chrome (background/border/shadow/margin) from `.indicator-settings-panel` (modal supplies the card; keep that chrome on `.indicator-more-panel`); delete obsolete `[data-settings-placement="above"] .indicator-settings-panel` rule.
- [x] 7. Verify with Playwright: gear on price-pane indicator (SMA) opens centered modal; edits apply live (change SMA period → legend/series update); close via ×, Esc, backdrop, OK; Defaults resets; no inline panel remains; gear also works on oscillator-pane indicator.
- [x] 8. Run existing unit tests (`pnpm test` in `TEST/binance-chart-test`).
- [x] 9. Update ARCHITECTURE.md if it references the inline settings panel.
- [x] 10. Clean up Playwright screenshots/artifacts.

## Notes / decisions

- Keep live-apply semantics (chart updates as you edit) — footer gets "Defaults" + "OK" (both truthful); no misleading "Cancel".
- The `max-width` slide-in animation of the action buttons is kept as-is (out of scope; cosmetic).
- `settingsTarget` state shape `{ indicatorId, paneIndex }` is unchanged.

## Review

- Extracted the indicator settings form into one shared renderer and removed the duplicated inline form from legend rows.
- Added one accessible root-level modal with live-applied inputs, Defaults/OK actions, and close handling for ×, Escape, and backdrop clicks.
- Kept the More actions popover anchored to the legend and restored its move-order flags that were lost in the interrupted extraction.
- Added constrained, scrollable desktop/mobile dialog styling without changing the existing indicator field styling or menu behavior.
- Documented the root-level modal ownership and pane/id targeting in `ARCHITECTURE.md`.
- Verification completed: the isolated production build, targeted TypeScript, and ESLint pass; all existing strategy/shared-indicator/symbol-expression tests pass; browser checks passed for SMA and RSI, live period changes, Defaults, every close path, stable legend geometry, and a 360×680 viewport; DevTools reported no warnings or errors.
- Removed the interrupted session's untracked `initial.png` screenshot from the workspace (moved to Trash for recovery).
