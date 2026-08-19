# Next session — `ChartWorkspace` phase 6.5a

Last refreshed: **2026-08-19**. Phase 6.4c is closed by `3645cae`. The next
session may begin only the bounded hook extraction below; it must not combine
another hook group into the same change.

The full remaining queue and session estimate live in `PHASE6_ROADMAP.md`. This
file remains authoritative for the one scope that may start next.

## Paste this in a fresh session

```text
Continue the Vercel React best-practices phase-6 decomposition of
ChartWorkspace.tsx on branch codex/backtester-python.

Confirm the branch contains the completed 6.4c baseline commit 3645cae before
editing.

Before taking action, read AGENTS.md, NEXT_SESSION.md and PHASE6_ROADMAP.md
completely, then read the Chart Render Loop Contract and chart-stage extraction
notes in ARCHITECTURE.md and use the vercel-react-best-practices skill. Use
CodeGraph first for structural questions and prefix every shell command with
rtk.

The only implementation scope is phase 6.5a: extract the existing price-scale
settings-menu controller from ChartWorkspaceContent into one custom hook. Move
exactly its 4 states, 4 refs, 5 handlers, one popup useDismissLayer registration
and 3 focus/positioning effects. Keep the hook invoked by
ChartWorkspaceContent, preserve every public value/handler and do not move state
into ChartStage or another child. Do not start a second hook group.

Inspect first, add a detailed checkbox plan and Review section to todo.md before
code edits, preserve behavior and the dirty-render invariant, verify the
extraction mechanically and with TypeScript/ESLint/unit/e2e tests, run a focused
dirty-gate proof plus one full Playwright comparison and a headed Chromium
DevTools smoke, update ARCHITECTURE.md/todo.md/PHASE6_ROADMAP.md/NEXT_SESSION.md,
remove temporary artifacts, inspect and stage the final diff, commit, push, and
leave the branch clean and synchronized.
```

## Authoritative state

- Repository: `/Users/olegrabinovich/Documents/ooo/ProCharting`
- Branch: `codex/backtester-python`
- Required implementation baseline: the branch contains `3645cae` (and therefore
  the earlier `92832a4` command-bar baseline).
- Phase 6 started with `ChartWorkspace.tsx` at **27,329 lines**.
- After 6.4c it is **16,522 lines**. `chart-stage.tsx` is **1,212 lines** and
  `data/price-scale-options.ts` is **12 lines**.
- **Closed:** 6.3 (all 22 render closures), 6.4a (header dialog stack), 6.4b
  (command-bar controls), and 6.4c (the chart-stage pane grid and lazy tail).
- Post-6.4c hook counts are **108 `useState`, 80 `useRef`, and 56 `useEffect`**.
- **Next:** 6.5a only, the price-scale settings-menu controller described below.

## Closed 6.4c result

`components/chart-stage.tsx` owns the 774-line `<section
className="chart-stage">` body and its 18-line replay/editor/Strategy-Lab tail.
`ChartStage` is module-level, stateless and intentionally not memoized. Its
generic `TPane extends ChartStagePane` exposes only the fields the copied JSX
reads while preserving the concrete pane type required by `getCanvasCursor`.
`ChartPaneState`, every hook, ref and domain handler remain in
`ChartWorkspaceContent`.

The stage takes 89 identity-wired props. The six section render helpers plus
`renderReplayDialogs` keep their original order. `IndicatorEditorDialog` and
`StrategyLab` moved with their render sites, and both boolean guards still wrap
the lazy components. The zoom factor and label/line catalogs are private to the
stage; `PRICE_SCALE_MODE_OPTIONS` is a focused data-module export because the
stage and the parent's persistence validator both use it through direct imports.

Mechanical evidence:

- captured section **774 lines**, tail **18 lines**;
- content-anchored deletion **792 lines**, replacement wrapper **91 lines**;
- normalized equality, body-plus-newline uniqueness, reindent, auxiliary move,
  removed-line accounting and final Prettier-vs-Prettier proofs all passed;
- wrapper/interface **89/89**, all bindings `name={name}`;
- parent double-blank runs **3 before / 3 after**.

Verification evidence:

- TypeScript clean; touched-file ESLint clean with a successful one-match unused-
  import canary; all **15** app unit groups passed.
- Disposable coverage passed stage/grid/canvas mount, mouse and CDP touch paths,
  scale-price-chart-only and invert-scale, legends, replay, Indicator Editor and
  Strategy Lab. The one-match root-class canary failed at its intended assertion.
- Dirty gate: setter **2 paints intact / 0 severed**, first intact paint about
  **46 ms**; ten mouse moves **20 paints intact / 10 severed**. The exact backup
  was restored and the intact probe passed again.
- Full Playwright: **116 passed / 15 failed**, exactly the pinned set below
  minus the known-flaky `signed-out-auth.spec.ts:1336`; no new failure name.
- Headed Chromium with DevTools open passed all focused surfaces. Both lazy
  chunks were absent before first open and their two JS/two CSS resources loaded
  after opening. There were zero page exceptions; the three console errors were
  expected 500-resource responses from the unavailable local Supabase endpoint.
- The temporary probe/config, reports, traces, screenshots, scratch directory,
  backups and `.next` must be absent from the committed tree.

## Required reading before 6.5a

Read in this order:

1. `AGENTS.md` completely.
2. This file completely.
3. `PHASE6_ROADMAP.md` completely for the durable finish line and exclusions.
4. `ARCHITECTURE.md`: the `components/chart-stage.tsx` note and “Chart Render
   Loop Contract”.
5. `todo.md`: the closed phase 6.4c Review and the new 6.5a plan you add before
   editing.
6. The installed `vercel-react-best-practices` skill, especially module-level
   components, useful memoization, effect dependencies and direct imports.

Use CodeGraph before raw search for definitions, callers, callees, impact and
flow. Literal anchors, test names and exact markup may use `rtk grep` after the
structural survey.

## Exact 6.5a boundary

Extract one custom hook for the price-scale settings menu, likely under
`features/chart/lib/` after checking the existing feature convention. Capture by
symbol/content rather than trusting line numbers.

The complete in-scope controller is:

- **4 states:** `scaleSettingsPaneIndex`, `scaleSettingsSubmenu`,
  `scaleSettingsMenuPlacement`, `scaleSettingsSubmenuPlacement`;
- **4 refs:** `scaleSettingsTriggerRefs`, `scaleSettingsMenuRefs`,
  `scaleSettingsSubmenuMenuRefs`, `scaleSettingsSubmenuTriggerRefs`;
- **5 handlers:** `closeScaleSettingsMenu`, `closeScaleSettingsSubmenu`,
  `openScaleSettingsSubmenu`, `handleScaleSettingsMenuKeyDown`,
  `handleScaleSettingsSubmenuKeyDown`;
- the popup `useDismissLayer` registration whose active condition is
  `scaleSettingsPaneIndex !== null`;
- **3 effects:** focus the selected mode, focus the opened submenu, and measure/
  reposition both portals on animation frame, resize and captured scroll.

The positioning effect reads only the latest pane price-scale side from
`paneStatesRef`, `clamp`, and DOM geometry. Give the hook the smallest honest
latest-pane input; do not use `any`, duplicate `ChartPaneState`, or turn a fresh
render-time callback into a silently stale effect dependency. The
`FloatingMenuPlacement` shape may move with the hook if CodeGraph confirms it has
no other owner.

The hook must be called directly by `ChartWorkspaceContent`. State updates made
inside a custom hook still re-render that parent and therefore still trip the
unconditional `chartDirtyRef.current = true` marker. Moving any of this state
into `ChartStage`, memoizing away the parent render, or changing the dirty marker
is out of scope.

Also out of scope:

- every other state/ref/effect group;
- JSX/component extraction, including changes to the closed `ChartStage` body;
- phase 6.4 modules, styling, data models, persistence and product behavior;
- React Compiler work or speculative callback memoization.

## Required execution sequence

1. Run `rtk git status --short --branch` and confirm the branch is clean and
   synchronized. Preserve unrelated user changes; never edit `AGENTS.md` or
   `.env`.
2. Add a detailed 6.5a checkbox plan and Review subsection to `todo.md` before
   application edits. Record current line/hook counts.
3. Use CodeGraph to inspect the named states, refs, handlers, effects,
   `FloatingMenuPlacement`, `paneStatesRef`, `useDismissLayer`, and the
   `ChartStage` prop consumers. Survey test coverage before choosing a probe.
4. Capture the exact controller by content anchors. Build the hook without
   changing bodies, then replace the parent block with one hook call and an
   identity-shaped destructure. Keep names stable so `ChartStage` wiring does not
   churn.
5. Mechanically compare every moved body, count the 4/4/5/1/3 inventory, account
   for every removed line and assert the old definitions occur nowhere in
   `ChartWorkspace.tsx`. Run Prettier only on touched files and inspect formatting
   drift.
6. Run TypeScript, touched-file ESLint and all app unit groups. Prove a clean
   ESLint result with a one-match unused-import canary, restoring from a task
   backup rather than `git checkout --`.
7. Use existing e2e coverage where it is real. Add only a disposable focused
   probe for uncovered keyboard focus, submenu, outside/Escape dismissal and
   resize/scroll positioning. Prove any one-match observable canary fails at the
   intended assertion, then restore it.
8. Repeat the dirty-gate causality check from a price-scale setter: assert a paint
   before pointer motion and within 250 ms, sever only the unconditional parent
   render marker, require setter paints to become zero while real pointer paints
   remain nonzero, restore from backup, and rerun intact.
9. Run the full Playwright suite once and compare failure names, not counts. Then
   run a headed Chromium smoke with DevTools open over scale-menu mouse/keyboard,
   submenu, portal positioning, dismissal and canvas repaint; record page
   exceptions and console errors.
10. Update `ARCHITECTURE.md`, `todo.md`, `PHASE6_ROADMAP.md` and this handoff with
    measured results. Remove all temporary specs, reports, screenshots, traces,
    backups, scratch files, session-created `.playwright-mcp` artifacts and
    `.next`. Inspect `rtk git diff --check`, the full diff and the staged diff;
    commit, push, and confirm clean synchronization.

## Pinned Playwright comparison

The environment baseline has 16 known failures; `signed-out-auth.spec.ts:1336`
is flaky, so a matching run has either 15 or 16 failures. The allowed names are:

- `custom-indicators.spec.ts`: 188, 313
- `signed-out-auth.spec.ts`: 698, 808, 1249, 1336, 1401, 1478, 1508, 1636,
  1697, 1738, 1761, 1821
- `strategy-lab.spec.ts`: 152, 240

Any other failure is a regression. Do not accept a total count without matching
the names.

## Dirty-gate invariant

The chart renderer paints only when `chartDirtyRef.current` is set. Its three
routes are a workspace React render, pointer movement, and the 4 Hz countdown.
Anything that changes canvas-visible state must use one of them; a timer or
stream that mutates refs only must call `markChartDirty()` directly.

Custom hooks are safe only while they execute inside `ChartWorkspaceContent`:
their state setters schedule that same parent render. Child-owned state is not a
drop-in replacement and must not be introduced in 6.5a.

## 6.5a acceptance

6.5a is complete only when the exact 4/4/5/1/3 controller inventory is accounted
for, behavior/focus/positioning and parent state ownership are preserved,
TypeScript/ESLint/unit verification is clean, the intact/severed dirty probe is
causal, Playwright matches the pinned names, headed DevTools is clean,
documentation records measurements, temporary artifacts are gone, and the
commit is pushed on a clean synchronized branch.

Unrelated product and security follow-ups in `PHASE6_ROADMAP.md` are not part of
6.5a.
