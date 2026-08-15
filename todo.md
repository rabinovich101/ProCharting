# Remove the hover price-line plus button

Goal: remove the crosshair-adjacent plus button and its price-action menu so hovering or
focusing the chart never adds a control beside the price line. Keep the existing crosshair,
price labels, price-scale settings, and drawing tools unchanged.

## Checklist

- [x] 1. Remove the price-scale plus preference from the normalized pane appearance model and
  from the Price scale settings menu, while continuing to normalize older saved layouts safely.
- [x] 2. Remove the plus overlay state, hover/focus target calculation, menu positioning,
  horizontal-line action entry point, and rendered overlay from `ChartWorkspace.tsx`.
- [x] 3. Remove the unused plus-button/menu CSS and update the focused Playwright coverage to
  assert that chart hovering exposes no price-action plus control.
- [x] 4. Update `ARCHITECTURE.md` to record the simplified price-scale overlay boundary.
- [x] 5. Run formatting/static checks and the focused price-scale Playwright tests.
- [x] 6. Verify the running app in a browser at desktop and mobile widths, inspect the hover
  interaction visually, and confirm the DevTools console has no errors.
- [x] 7. Review the task-only diff, remove temporary browser/test artifacts, commit, push, and
  confirm the worktree is clean.

## Notes / boundaries

- Existing saved layouts may still contain the historical `showPlusButton` key. The normalized
  `PriceScaleAppearance` object intentionally ignores unknown legacy keys, so no migration is
  required and all supported appearance fields continue to restore normally.
- The horizontal-line drawing tool remains available from the drawing toolbar; only the hover
  shortcut and its menu are removed.
- This is an interaction subtraction, so no new visual tokens or replacement control is added.

## Review

- Removed the crosshair price-action plus feature end to end: pane appearance preference,
  normalization, React state/effects, mouse/focus targeting, menu positioning and rendering,
  horizontal-line shortcut, canvas diagnostics, settings row, and dedicated CSS.
- Retained the normal horizontal-line drawing tool and all remaining price-scale behavior.
  Historical saved layouts remain compatible because unknown appearance keys are ignored.
- Updated Chromium coverage to assert that hover, canvas focus, and the settings menu expose no
  price-action plus control. The two focused price-scale tests passed.
- TypeScript and `ChartWorkspace.tsx` ESLint checks passed. Whole-spec ESLint remains blocked by
  the pre-existing unused `priceScaleLabelCountBeforeIndicators` variable at line 871, outside
  this task's diff.
- In-app-browser QA passed at 1440×900 and 390×844. The chart and crosshair rendered normally,
  no plus control appeared, the setting was absent, and DevTools contained no warnings/errors.
