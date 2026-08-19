# Next session — `ChartWorkspace` phase 6

Last refreshed: **2026-08-19**. This is the current launch handoff. The much
longer `HANDOFF-perf-pass.md` remains the source for the proven extraction
scripts, historical evidence and failure analysis; its old 6.4b launch prompt
is archived.

## Paste this in a fresh session

```text
Continue the Vercel React best-practices phase-6 decomposition of
ChartWorkspace.tsx on branch codex/backtester-python.

Before taking action, read AGENTS.md and NEXT_SESSION.md completely. Use the
vercel-react-best-practices skill. Then read only the sections of
HANDOFF-perf-pass.md and todo.md named by NEXT_SESSION.md; copy the reusable
extraction scripts from the handoff instead of rebuilding them. Use CodeGraph
first for structural code questions and prefix every shell command with rtk.

The only implementation scope for this session is 6.4c: extract the 774-line
<section className="chart-stage"> pane grid plus its 18-line replay/editor/
Strategy-Lab tail. Phase 6.3, 6.4a and 6.4b are closed. Do not reopen them and
do not start 6.5 in the same session.

Follow the repository workflow: inspect first, add a detailed checkbox plan to
todo.md before code edits, preserve behavior and state ownership, run every
mechanical extraction proof and verification step in NEXT_SESSION.md, update
ARCHITECTURE.md/todo.md/NEXT_SESSION.md with measured results, test with
Playwright and headed Chromium DevTools, remove temporary artifacts, inspect and
stage the final diff, then commit, push and leave the branch clean and
synchronized.
```

## Authoritative state

- Repository: `/Users/olegrabinovich/Documents/ooo/ProCharting`
- Branch: `codex/backtester-python`
- Required implementation baseline: the branch must contain `92832a4`.
- At `92832a4`, the branch was pushed and clean and `ChartWorkspace.tsx` was
  **17,293 lines**, down from 27,329 at the start of phase 6.
- **Closed:** 6.3 (22/22 render closures), 6.4a (header dialog stack), and 6.4b
  (all command-bar controls).
- **Next:** 6.4c only. After it lands, stop and refresh this file for 6.5.

The three 6.4b commits are:

| Commit    | Result                                                                 |
| --------- | ---------------------------------------------------------------------- |
| `ae55026` | `chart-primary-controls.tsx`, including the shared chart-style catalog |
| `3bf4681` | `authenticated-chart-commands.tsx`                                     |
| `92832a4` | `chart-account-controls.tsx`, closing 6.4b                             |

The 6.4b boundary follows the Vercel React guidance already reviewed:

- extracted components are module-level, never declared inside
  `ChartWorkspaceContent`;
- imports are direct rather than routed through a new barrel;
- state and domain handlers remain in `ChartWorkspace`; children own only UI
  adapter lambdas that were already in the moved JSX;
- no child gained `useState`;
- the command components are not wrapped in `React.memo`, because the workspace
  currently passes render-time handler closures and shallow comparison would not
  provide a reliable bailout.

Latest 6.4b verification, already complete:

- TypeScript clean, touched-file ESLint clean with a successful unused-import
  canary, and all 15 app unit groups passed after each commit.
- Temporary authenticated and guest coverage probes passed and both root-label
  canaries failed at their intended assertions.
- Dirty gate: Auto-save setter **1 paint intact / 0 severed**; ten pointer moves
  **20 paints intact / 9 severed**.
- Full Playwright: **116 passed / 15 failed**, exactly the pinned 16-failure
  baseline minus the known-flaky `signed-out-auth.spec.ts:1336`.
- Headed Chromium with DevTools: one right-side cluster, Auto-save working, all
  three Publish rows and the canvas visible, zero page exceptions. The only
  console error was the environment's external Google Tag Manager DNS failure.
- Temporary specs, probes, reports, screenshots and `.next` were removed.

## Required reading before 6.4c

Read these files/sections in this order:

1. `AGENTS.md` completely.
2. This file completely.
3. `HANDOFF-perf-pass.md`:
   - “Pre-built survey for 6.4” — use only the Group C survey; Groups A and B
     are spent.
   - “The extraction recipe — follow all six steps”.
   - “Reusable scripts for one extraction — copy these, do not rewrite them”.
   - “Check e2e coverage before you trust a green run”.
   - “Eight traps that will cost you an hour each” and “The one invariant you
     must not break”. The pinned failure list needed from the historical “Start
     here” section is reproduced below; do not use its stash-based baseline
     recipe.
4. `todo.md` phase 6.4b's closed review and the 6.4c paragraph immediately after
   it.
5. `ARCHITECTURE.md` sections describing the Chart Render Loop Contract and the
   extracted chart components.
6. The installed `vercel-react-best-practices` skill, especially its rules on
   module-level components, meaningful memoization and direct imports.

The old Claude plan at
`~/.claude/plans/run-against-all-repo-dreamy-ladybug.md` is historical context;
its line numbers predate the decomposition. Re-locate by symbols and content.

## Exact 6.4c boundary

At implementation baseline `92832a4`:

- The body begins at the `<section className="chart-stage">` element, currently
  lines 16,499–17,272 of `ChartWorkspace.tsx`: **774 lines**.
- Its rider begins immediately after `</section>` with
  `{renderReplayDialogs()}`, followed by the gated `IndicatorEditorDialog` and
  `StrategyLab`, and ends immediately before `</main>`: **18 lines**.
- These line numbers are navigation aids only. Locate and delete by literal
  content anchors, never by remembered ranges.
- The pre-built survey recorded **77 component-scope free names as a planning
  estimate, 6 setter-shaped dependencies and 7 module reads**. The compiler
  harvest is authoritative for the new prop interface. The six setter-shaped
  dependencies currently are `setActivePaneIndex`, `setIndicatorCanvasRef`,
  `setScaleSettingsMenuPlacement`, `setScaleSettingsPaneIndex`,
  `setScaleSettingsSubmenu`, and `setScaleSettingsSubmenuPlacement`. The seven
  module reads are:
  `CHART_NAVIGATION_ZOOM_FACTOR`, the three `PRICE_SCALE_*_OPTIONS`,
  `formatSymbol`, `getIndicatorLegendName`, and
  `getPreviousSessionClose`.
- The current section contains six direct `renderXxx` calls:
  `renderDrawingToolRail`, `renderDrawingTextEditor`, `renderPaneOverlays`,
  `renderWidgetbar`, `renderContentToolDialog`, and `renderReplayToolbar`.
  This corrects the original pre-built survey's count of seven. Pass them as
  render props, following `PaneOverlays`' established convention.
- The main type decision is `ChartPaneState`: the section reads
  `displayPanes`, `activePane`, and `getCurrentPriceRange`.
  `getLockedPriceRangeForView` is still parked on that type. Decide during the
  compiler/callee survey whether a narrow structural view is honest or whether
  the real type and helper should finally move. Do not export a broad private
  model merely to silence the compiler.
- Preserve the two boolean guards around the tail's dynamic components. Removing
  either guard would download the Indicator Editor or Strategy Lab chunk for
  visitors who never open it.

Likely output is one module-level stage/pane-grid component plus the smallest
honest treatment of the 18-line tail. Select the final module name and tail
boundary only after the compiler and callee survey. Keep the commit focused on
6.4c and preserve the JSX and interaction behavior verbatim.

## Required execution sequence

1. Confirm the branch and working tree before editing:

   ```bash
   rtk git status --short --branch
   rtk git branch --contains 92832a4
   ```

   Preserve any unrelated user changes. Do not edit `AGENTS.md` or `.env`.

2. Put a detailed 6.4c checkbox plan in `todo.md` before code edits. Record the
   measured baseline and add a Review subsection to fill in at completion.

3. Use CodeGraph first to inspect the current section's symbols, callers,
   callees and type impact. The survey in the long handoff establishes the size;
   do not redo an extents/counting exercise for sport.

4. Copy the five scripts in “Reusable scripts for one extraction”. Do not
   rewrite them. Create scratch files in a task-specific temporary directory and
   remove them before handoff.

5. Copy the target body into the new module with **no props**, run TypeScript,
   and harvest `Cannot find name 'X'`. The old regex free-name survey is retired.
   Classify each name as import, module-scope or component-scope.

6. Run the three-way callee sweep:
   - no callers remain and the callee is importable: move it with the body;
   - callers remain: pass it as a prop;
   - a shared uppercase catalog or type truly belongs in a shared direct-import
     module: move it there, without creating a barrel.

   Survey every type named by the props before settling the interface. Preserve
   callback parameter variance; do not widen a callback's model to a fake
   structural stand-in.

7. Keep all React state in `ChartWorkspaceContent` and pass setters/handlers
   down. The new child must not own state that used to trigger a workspace
   render. This is required by the dirty-render gate, not merely stylistic.

8. Prove the move mechanically before deleting the original:
   - each moved body is byte-equivalent after whitespace normalization;
   - `body + "\n"` occurs exactly once in the new module;
   - deletion is content-anchored and asserts exactly one match;
   - every removed line is accounted for;
   - double-blank runs have not increased unexpectedly;
   - the wrapper prop count equals the interface prop count;
   - every wrapper prop is mechanically verified as `name={name}`.

9. Run TypeScript, ESLint and all app unit groups after the extraction is
   assembled and before committing. Canary-check a clean ESLint result with a
   temporary unused import, then restore from the task backup and confirm
   `git status`. Do not use `git checkout --` to restore a canary on an
   uncommitted extraction.

10. Grep existing e2e coverage for the moved pane-grid interactions before
    trusting a green suite. Add only the smallest temporary probe needed for a
    genuine gap. Prove each canary matched exactly once, is observable, and
    fails the intended assertion.

11. Run the dirty-gate probe with a setter fired from the moved surface. Count
    `CanvasRenderingContext2D.setTransform`, assert `paintsAfterX` before pointer
    movement and within less than one 250 ms countdown tick, close overlays, and
    use real mouse moves. Compare the intact gate with the same-session severed
    gate, then restore from a backup.

12. Run the full Playwright suite once at session end, compare failing **spec
    names**, and perform a headed Chromium smoke with DevTools open. Check the
    pane grid, pointer/touch interaction, scale controls, overlays, replay and
    canvas visibility; report page exceptions and console errors.

13. Update `ARCHITECTURE.md`, `todo.md`, and this file with the final boundary,
    line counts, decisions, tests and next scope. Do not begin 6.5. Remove all
    temporary artifacts, inspect and stage the complete diff, commit, push, then
    verify the branch is clean and synchronized.

## Verification commands

Run application commands from
`/Users/olegrabinovich/Documents/ooo/ProCharting/app/procharts`. The root pnpm
workspace does not include this Next app.

After the extraction:

```bash
rtk npx tsc --noEmit -p tsconfig.json --pretty false
rtk npx eslint features/chart/components/ChartWorkspace.tsx features/chart/components/<new-module>.tsx <every-other-touched-ts-or-tsx-file>
rtk npm test
```

For a temporary focused probe, use a `zz-temp-*.spec.ts` name so it inherits the
existing Playwright configuration:

```bash
rtk npx playwright test tests/e2e/zz-temp-pane-grid.spec.ts
```

At session end:

```bash
rtk npx playwright test
```

Do not use `pnpm test:e2e` for this workflow: its pretest runs `next build`.
Direct Playwright starts its own one-worker Next dev server at
`http://127.0.0.1:3100`; do not manually start another server there.

Expected full-suite range is **115–116 passed / 15–16 failed**. Compare names,
not counts. The pinned 16 are:

- `custom-indicators.spec.ts`: `:188`, `:313`
- `signed-out-auth.spec.ts`: `:698`, `:808`, `:1249`, `:1336`, `:1401`,
  `:1478`, `:1508`, `:1636`, `:1697`, `:1738`, `:1761`, `:1821`
- `strategy-lab.spec.ts`: `:152`, `:240`

`signed-out-auth.spec.ts:1336` is the known one-run drift. The baseline failures
normally correspond to unavailable local Supabase and
`ECONNREFUSED 127.0.0.1:8000`. A new failing spec or a changed assertion is a
regression until explained.

Never edit files, run `next build`, or run a second Next dev server while
Playwright is active; they share `.next` and concurrent use has caused blank-page
and missing-manifest failures.

## Dirty-gate invariant

The chart renderer paints only when `chartDirtyRef.current` is set. It is marked
dirty by a workspace React render, pointer movement, and the 4 Hz countdown.
Moving state into a child can silently remove the workspace render that makes a
paint observable. Therefore:

- state stays in `ChartWorkspaceContent` during 6.4c;
- a child interaction still calls the parent setter/handler;
- any timer or stream that mutates only refs must explicitly call
  `markChartDirty()`;
- the same-session intact/severed probe is part of acceptance.

Read the full “Chart Render Loop Contract” in `ARCHITECTURE.md` before changing
anything stateful.

## Cleanup and completion definition

Before commit/push:

- delete every temporary `tests/e2e/zz-temp-*.spec.ts` from this session;
- delete generated `app/procharts/test-results/` and
  `app/procharts/playwright-report/` after reviewing failures;
- remove scratch scripts, canary backups, temporary e2e logs, DevTools
  traces/profiles, and only the `.playwright-mcp/` artifacts created by the
  session;
- stop manual Next/browser sessions;
- remove `app/procharts/.next` before a measurement/build and at final cleanup;
- run `rtk git diff --check` and inspect the complete staged diff;
- commit with an intentional phase-6.4c message, push, then run
  `rtk git status --short --branch` and confirm clean synchronization.

### 6.4c acceptance

6.4c is complete only when the original JSX is accounted for, state ownership
and the dirty gate are preserved, TypeScript/ESLint/unit verification is clean,
Playwright matches the pinned failure list, headed DevTools smoke is clean,
documentation records measured results, temporary artifacts are gone, and the
commit is pushed.

## What follows, but not in the next session

Phase 6.5 decomposes the hook surface. The last recorded survey was 108
`useState`, 80 `useRef`, and 56 `useEffect`, but re-measure after 6.4c. Budget
multiple sessions. Custom hooks are acceptable because the workspace still
renders; moving state into a child is the dirty-gate failure. Refresh this file
with a newly surveyed, bounded 6.5 slice before starting it.

Unrelated product/security follow-ups in the long handoff are not part of 6.4c.
