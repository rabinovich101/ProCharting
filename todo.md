# Match indicator settings dialog to TradingView recording

## Visual source of truth

- Recording: `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-01 at 20.28.23.mov`
- Reference state: TradingView desktop indicator settings dialog for SMA/BB.
- Key source frames extracted at 4.5s (Style), 10.5s (Inputs), and 12.0s (Visibility), 1916×1012 px.

## Observed design target

- Crisp chart remains visible behind the dialog: no dim overlay and no backdrop blur.
- Compact white/light-surface dialog with a subtle border, 6px radius, and restrained shadow.
- Dialog is about 380px wide for Inputs/Style and widens to about 460px for Visibility.
- Title and close icon sit in a plain header; Inputs, Style, and Visibility tabs sit directly below with a dark active underline.
- Inputs are sparse horizontal rows: left-aligned sentence-case label and a compact control on the right.
- Style uses enabled rows with color swatches and line previews, followed by TradingView-style output/input value options.
- Visibility uses functional enabled rows and min/max controls.
- Footer stays fixed with Defaults on the left and Cancel + dark Ok on the right.

## Plan (checklist)

- [x] 1. Add dialog-local tab, original-settings snapshot, and visibility-control state without changing `ActiveIndicator` persistence shape.
- [x] 2. Make opening settings consistently initialize the Inputs tab and capture original settings; make Cancel/Escape/backdrop restore that snapshot, while Ok keeps live-applied changes.
- [x] 3. Split the existing indicator controls into functional Inputs and Style views; add a functional Visibility view using dialog-local controls.
- [x] 4. Rebuild the modal shell to match the recording: title, icon close button, three tabs, content area, and TradingView footer hierarchy.
- [x] 5. Restyle the modal for source-accurate dimensions, spacing, type, controls, shadow, transparent backdrop, responsive fit, and existing light/dark themes.
- [x] 6. Update `ARCHITECTURE.md` for the tabbed modal and cancel/commit behavior.
- [x] 7. Run TypeScript, targeted ESLint, unit tests, production build, and diff whitespace checks.
- [x] 8. Verify with Browser/Playwright and DevTools: open from price and oscillator panes; exercise all tabs, live inputs/colors, Defaults, Cancel rollback, Ok commit, ×/Escape/backdrop close, and small viewport fit.
- [x] 9. Capture the implementation at the same open-dialog state, create a combined source/implementation comparison, and iterate until `design-qa.md` says `final result: passed`.
- [x] 10. Clean temporary frames/screenshots/servers, review the final diff, commit only task files, and push.

## Review

- Rebuilt the indicator settings experience around TradingView-style Inputs, Style, and Visibility tabs while preserving the existing indicator registry and persistence shape.
- Inputs and color changes render live. Cancel, ×, Escape, and backdrop clicks restore the opening settings snapshot; Ok commits; Defaults remains reversible until commit; focus returns to the originating settings gear.
- Visibility controls are dialog-local and functional, including paired min/max range handles for every timeframe.
- Matched the recording’s neutral surface, transparent backdrop, footer hierarchy, fixed left edge, 380/460 px tab-dependent width, and responsive 332 px mobile fit.
- Updated `ARCHITECTURE.md` for the new modal state and commit/rollback behavior.
- Visual QA passed with source and implementation captured at 1916 × 1012; final Visibility dialog measured x=768, y=288, width=460, height=600.
- Verification passed: production build, TypeScript, targeted ESLint, all unit tests, `git diff --check`, in-app Browser/Playwright interactions, responsive sizing, and devtools console review.
