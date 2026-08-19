# Next session — `ChartWorkspace` phase 6.5b

Last refreshed: **2026-08-19**. Phase 6.5a is closed by the current branch-tip
commit with subject `refactor(chart): extract price-scale settings controller`.
The next implementation boundary is one widget-bar resize hook and nothing else.

The durable queue, remaining-session estimate and deferred product/security work
live in `PHASE6_ROADMAP.md`. This file is authoritative for the one scope that may
start now.

## Paste this in a fresh session

```text
Continue the Vercel React best-practices phase-6 decomposition of
ChartWorkspace.tsx on branch codex/backtester-python.
Confirm the branch is clean and synchronized, contains 3645cae and the completed
phase-6.5a commit `refactor(chart): extract price-scale settings controller`
before editing.
Before taking action, read AGENTS.md, NEXT_SESSION.md and PHASE6_ROADMAP.md
completely, then read the Chart Render Loop Contract and phase-6.5a extraction
notes in ARCHITECTURE.md and use the vercel-react-best-practices skill. Use
CodeGraph first for structural questions and prefix every shell command with rtk.
The only implementation scope is phase 6.5b: extract the existing widget-bar
resize/layout controller from ChartWorkspaceContent into one custom hook. Move
exactly its 2 states, 1 ref and 2 handlers. The hook has no dismiss registration,
effects or external inputs and returns exactly 5 bindings; do not return either
setter. Keep the hook invoked by ChartWorkspaceContent, preserve every public
value/ref/handler and do not move state into Widgetbar, WatchlistPage, ChartStage
or another child. Do not start a second hook group.
Inspect first, add a detailed checkbox plan and Review section to todo.md before
code edits, preserve behavior and the dirty-render invariant, verify the
extraction mechanically and with TypeScript/ESLint/unit/e2e tests, run a focused
dirty-gate proof plus one full Playwright comparison and a headed Chromium
DevTools smoke, update ARCHITECTURE.md/todo.md/PHASE6_ROADMAP.md/NEXT_SESSION.md,
remove temporary artifacts, inspect and stage the final diff, commit, push, and
leave the branch clean and synchronized.
```

## Verified starting state

- Repository: `/Users/olegrabinovich/Documents/ooo/ProCharting`
- Branch: `codex/backtester-python`
- Required ancestors: `3645cae` (closed 6.4c) and the branch-tip phase-6.5a
  commit named above.
- `ChartWorkspace.tsx`: **16,214 lines**, down from 27,329 at phase-6 start.
- Remaining parent hook surface: **104 `useState`, 76 `useRef`, 53
  `useEffect`**.
- `chart-stage.tsx`: 1,212 lines and unchanged by phase 6.5a.
- Phase 6.5a added
  `features/chart/lib/use-price-scale-settings-menu-controller.ts`; it is the
  only current phase-6.5 controller hook.
- Normal full Chromium comparison: **116 passed / 15 failed**. The allowed set
  has 16 names because `signed-out-auth.spec.ts:1336` is the sole optional
  environment flake.

Before editing, prove the branch and counts rather than trusting this stamp.

## Closed 6.5a result

`usePriceScaleSettingsMenuController` owns exactly 4 states, 4 refs, 5 handlers,
one popup `useDismissLayer` registration and 3 focus/positioning effects. It is
invoked directly by `ChartWorkspaceContent`, accepts only the existing latest
pane ref narrowed to readonly `priceScaleAppearance.position`, and returns the
same 17 public bindings. `ChartStage` was not changed.

Mechanical reconstruction, TypeScript, touched-file ESLint plus a one-match
canary, all 15 unit groups, focused Playwright **4/4**, a focus canary, the
dirty-gate proof, the full 116/15 failure-name comparison and headed Chromium
with DevTools all passed. Do not reopen this controller or combine it with 6.5b.

## Required reading before 6.5b

Read completely before application edits:

1. `AGENTS.md`.
2. This file.
3. `PHASE6_ROADMAP.md`.
4. `ARCHITECTURE.md`: the phase-6.5a/chart-stage extraction notes, **Chart
   Render Loop Contract** and **Dismiss Layer Contract**.
5. `todo.md`: the phase-6.5a Review and the new 6.5b plan added before code.
6. The `vercel-react-best-practices` skill and only the rules relevant to direct
   imports, cohesive hook ownership, stable dependencies and memoization.

Use CodeGraph first to inspect `ChartWorkspaceContent`, the two states, shared
ref, both handlers and consumers in `WatchlistPage`/`Widgetbar`. Literal source
anchors, tests and historical command recipes may then be inspected with native
tools.

## Exact 6.5b boundary

Create one direct-imported hook under `features/chart/lib/`, preferably
`use-widgetbar-resize-controller.ts`, exporting
`useWidgetbarResizeController()`.

Move exactly:

- 2 states:
  - `watchlistSplit`, initialized to `0.5`;
  - `widgetbarWidth`, initialized to `302`.
- 1 ref:
  - `widgetbarPagesRef`.
- 2 handlers:
  - `handleWidgetbarResizeDrag`;
  - `handleWatchlistSplitDrag`.
- 0 `useDismissLayer` registrations.
- 0 effects.
- 0 external inputs.

Return exactly these 5 bindings, preserving their names:

- `watchlistSplit`;
- `widgetbarWidth`;
- `widgetbarPagesRef`;
- `handleWidgetbarResizeDrag`;
- `handleWatchlistSplitDrag`.

Do not return `setWatchlistSplit` or `setWidgetbarWidth`; no caller outside the
two handlers currently uses either setter. Destructure the five bindings from
one direct hook call inside `ChartWorkspaceContent`. Preserve identity wiring to
`WatchlistPage` and `Widgetbar`; do not edit either child just to accommodate the
hook.

Capture the declarations/comments and handler bodies by content anchors before
moving them. Line numbers are only orientation: they will drift.

## Behavior that must remain byte-for-byte equivalent

- The width drag reads `.wb-pages` through `widgetbarPagesRef`, captures its
  right edge on pointer-down, calls `preventDefault()`, rounds
  `rightEdge - clientX`, and clamps the result to **204–520**.
- The split drag captures the same element's bounds on pointer-down, calls
  `preventDefault()`, computes `(clientY - bounds.top) / max(bounds.height, 1)`,
  and clamps the result to **0.15–0.85**.
- Each handler installs `window` `pointermove` and `pointerup` listeners and
  removes both in its `onUp` closure.
- Preserve current behavior exactly: do not add pointer capture, `pointercancel`,
  persistence, callbacks, effects or cleanup changes.
- The hook must remain directly invoked by `ChartWorkspaceContent`; its state
  setters must continue to render that parent and trip the unconditional chart
  dirty marker.

## Explicit exclusions

Do not move or change:

- watchlist lists, quotes, sessions, details, menus, display settings, dialogs,
  auth gates, localStorage, upload/share behavior, polling or effects;
- `widgetbarPage`, its store selectors, alerts/object-tree tabs or Strategy Lab;
- `WatchlistPage`, `Widgetbar`, `ChartStage`, their prop interfaces, JSX or CSS;
- any dismiss-layer registration;
- pointer-cancel/capture behavior, persistence, memoization or callback identity;
- the price-scale controller; or
- any second hook group.

## Execution and verification recipe

1. Confirm clean 0/0 synchronization and required ancestry. Record parent line
   and hook counts.
2. Add a detailed 6.5b checkbox plan plus Review placeholder to `todo.md` before
   application edits.
3. Use CodeGraph first, then capture the exact declaration/ref/handler blocks in
   a task-specific temporary directory. Record the parent, child and dirty-marker
   hashes.
4. Move only the 2/1/2 inventory. Add one direct import and one direct parent
   hook call returning exactly five bindings.
5. Mechanically reconstruct the original parent from the post-extraction parent
   plus moved blocks. Compare handler bodies after Prettier normalization, prove
   the old declarations absent, the two setters hook-private, one parent call,
   exact return inventory, unchanged child prop wiring and unchanged dirty
   marker. Do not whole-file-format the legacy 16K-line parent; normalize the
   moved blocks and format the new hook.
6. Run TypeScript, touched-file ESLint, and all 15 unit groups. Add a reversible
   one-match unused-import ESLint canary, prove the expected failure, restore the
   exact task backup and rerun clean.
7. Run the committed test `keeps workspace UI state synchronized across pane,
chart, cursor, and widget controls`. Add the smallest disposable Playwright
   probe covering `.wb-resizer` and `.wb-widgethandle`: normal drag, both clamp
   endpoints, captured pointer-down bounds, pointerup listener removal, final
   `.wb-pages` width and watchlist `flex-basis`. Break one one-occurrence
   production clamp observable, require its specific assertion to fail, restore
   the exact source, and rerun green.
8. Prove the dirty gate causally from the moved width setter. After a resizer
   pointer-down, synchronize immediately after a prior paint, dispatch the window
   pointermove route without moving over a chart canvas, assert `.wb-pages` width
   changed, and require a setter-driven paint within 250 ms. The sub-250 ms
   window prevents the 4 Hz countdown from masking the route. Sever only
   `chartDirtyRef.current = true`, require the same width-changing setter route
   to produce zero paints while a real canvas pointer move still paints, restore
   the exact source and rerun intact.
9. Run the full Chromium suite once and compare every failure name to the pinned
   set below. Then run headed Chromium with
   `--auto-open-devtools-for-tabs`, prove a DevTools target exists, exercise both
   resizers and clamps plus canvas repaint, and record page exceptions and
   console errors.
10. Use CodeGraph first to survey the post-6.5b tree. Either define one exact
    honest 6.5c boundary or record why phase 6 should close. Update all four
    handoff documents, remove temporary artifacts, inspect complete and staged
    diffs, commit, push, and prove clean synchronization. Preserve the ten
    pre-existing root `.playwright-mcp` files; remove only session-created files.

## Pinned Playwright comparison

The environment baseline allows exactly these 16 names; line 1336 is optional:

- `custom-indicators.spec.ts`: 188, 313
- `signed-out-auth.spec.ts`: 698, 808, 1249, 1336, 1401, 1478, 1508, 1636,
  1697, 1738, 1761, 1821
- `strategy-lab.spec.ts`: 152, 240

Any other failure is a regression. Compare names, not totals.

## Dirty-gate invariant

The chart renderer paints only when `chartDirtyRef.current` is set. Its routes
are a workspace React render, direct pointer dirtying and the 4 Hz countdown.
The new hook stays inside `ChartWorkspaceContent`, so its setters must continue
to schedule that parent render. Moving either state into `Widgetbar`,
`WatchlistPage`, `ChartStage` or another child is not equivalent.

## 6.5b acceptance

6.5b is complete only when the exact 2-state / 1-ref / 2-handler / 0-input /
5-return controller is accounted for; both setters are private; behavior,
identity wiring and parent ownership are preserved; mechanical, static, unit,
focused, canary, dirty-gate, full-suite and headed-DevTools evidence passes;
documentation names the next boundary or phase-6 closeout; temporary artifacts
are gone; and the focused commit is pushed on a clean synchronized branch.
