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

---

# Introduce the first scoped Zustand workspace state slice

Goal: make the first low-risk step toward decomposing `ChartWorkspace` by moving four
low-frequency, cross-workspace UI values into a feature-local Zustand store without changing
chart rendering, persistence, authentication gates, or user-visible behavior.

## Checklist

- [x] 1. Add Zustand as a direct `app/procharts` dependency and keep the existing lockfile
  dependency graph deduplicated with `nextra-theme-docs`.
- [x] 2. Add a per-mounted vanilla Zustand store and React provider for `activePaneIndex`,
  `chartStyle`, `cursorTool`, and `widgetbarPage`, including value and functional setter support.
- [x] 3. Migrate only those four `ChartWorkspace` state declarations to selector-based store
  reads/actions; leave candles, replay buffers, canvas/pointer refs, network state, persistence,
  dialogs, and server data in their current owners.
- [x] 4. Add focused unit coverage for defaults, direct updates, functional updates, and store
  instance isolation; add focused Playwright coverage for the migrated controls.
- [x] 5. Update `ARCHITECTURE.md` with the scoped client-state boundary and explicit exclusions.
- [x] 6. Run TypeScript, ESLint, focused unit tests, and focused Playwright tests.
- [x] 7. Verify the chart in a real browser at desktop and mobile widths, exercise all four
  migrated controls, and inspect DevTools for runtime errors or hydration warnings.
- [x] 8. Review the task-only diff, remove temporary browser/test artifacts, commit, push, and
  confirm the worktree is clean.

## Notes / boundaries

- The store is created once per mounted `ChartWorkspace`, not as a module singleton. This
  preserves the previous reset-on-unmount behavior and avoids sharing mutable state across
  Next.js requests or chart instances.
- Store actions retain React-setter-compatible functional updates because pane clamping and
  widget-bar toggles currently depend on them.
- This first slice deliberately creates an extraction seam; it does not claim a rendering
  optimization while `ChartWorkspace` remains the sole consumer of all four fields.

## Review

- Added `zustand@5.0.15` as a direct app dependency, deduplicated with the existing
  `nextra-theme-docs` dependency, and kept the lockfile change limited to the root declaration.
- Added a vanilla store factory plus React provider scoped to each mounted chart workspace.
  Selector reads and updater-compatible actions now own active pane, chart style, cursor tool,
  and widget-bar page; every existing consumer, saved-layout path, and auth gate remains intact.
- Added a plain Node store regression test and an authenticated Chromium workflow covering
  two-pane activation, chart-style selection, cursor selection, widget-page switching, and the
  functional widget collapse update. The complete app unit suite, TypeScript check, focused
  production ESLint, focused Playwright test, and optimized Next.js build passed.
- In-app browser QA passed at 1440×900 and 390×844. Chart style and cursor state remained
  synchronized through the responsive transition, the layout rendered correctly, and DevTools
  reported no warnings or errors. The temporary viewport, browser tab, server, and Playwright
  result file were cleaned up afterward.
- Whole-file ESLint for `signed-out-auth.spec.ts` remains blocked by the pre-existing unused
  `priceScaleLabelCountBeforeIndicators` variable outside this diff. Existing Next.js warnings
  about multiple lockfiles and `experimental.turbo` also remain unchanged.
