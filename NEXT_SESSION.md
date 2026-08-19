# Next session — measured `EmojiGlyphCell` decision

Last refreshed: **2026-08-19**. `ChartWorkspace` phase 6 and the generated
emoji/icon picker-data split are complete. The only remaining Vercel
performance-pass decision is whether memoizing the 1,898 emoji cells produces a
repeatable, worthwhile browser-time improvement.

The durable queue, estimates and separate product/security work live in
`PHASE6_ROADMAP.md`. This file is authoritative for the one scope that may start
now.

## Paste this in a fresh session

```text
Continue the Vercel React best-practices performance pass on branch
codex/backtester-python. Confirm the branch is clean and synchronized and
contains 7cb4dc2, the completed phase-6.5b commit
`refactor(chart): extract widgetbar resize controller`, and the completed picker
split commit `perf(chart): lazy-load picker catalogs` before editing.
Before taking action, read AGENTS.md, NEXT_SESSION.md and PHASE6_ROADMAP.md
completely, then read the EmojiGlyphCell, generated picker-data and Chart Render
Loop notes in ARCHITECTURE.md and use the vercel-react-best-practices skill. Use
CodeGraph first for structural questions and prefix every shell command with
rtk.
The only scope is the measured EmojiGlyphCell land-or-close decision. Do not
assume memoization should land. First build production clean and use a small
disposable Playwright/CDP probe to measure the same picker open/reopen workload
multiple times, including ScriptDuration and a validity gate. If the signal is
useful and repeatable, memoize only EmojiGlyphCell and stabilize only the
selectIconDrawingItem handler chain needed to make that boundary effective.
The stable callback must invoke the latest selectDrawingTool/active pane; prove
selection after switching panes rather than capturing mount-time state. Compare
the same build/browser workload before and after and canary-check the probe.
Do not memoize CursorMenuEntryItem or DrawingMenuEntryItem, extract another
ChartWorkspace hook, move state into a child, alter the generated split, picker
UI, persistence, drawing behavior or render-loop ownership, or include unrelated
cleanup. If there is no material repeatable win, restore exactly, document the
no-change result and close the candidate.
Add a detailed checkbox plan and Review section to todo.md before code edits.
If code lands, run TypeScript, touched ESLint plus a reversible lint canary, all
15 unit groups, focused picker/multi-pane coverage, one full Chromium
failure-name comparison and a headed Chromium DevTools smoke. Update all handoff docs,
remove temporary artifacts, inspect and stage the final diff, commit, push, and
leave the branch clean and synchronized. A measured no-change closeout must
also update and commit the handoff documents, with exact restoration proof.
```

## Verified starting state

- Repository: `/Users/olegrabinovich/Documents/ooo/ProCharting`
- Branch: `codex/backtester-python`
- Required ancestry: `7cb4dc2`, phase 6.5b commit `b3136b0`, and the focused
  picker-split commit with subject `perf(chart): lazy-load picker catalogs`.
- `ChartWorkspace.tsx`: **16,186 lines** with **102 `useState`, 75 `useRef`, 53
  `useEffect` calls**. These are baselines, not an invitation to another hook.
- Generated source is now split into:
  - synchronous `emoji-data.ts` **1,259 bytes** and `icon-data.ts` **33,694**;
  - picker-only `emoji-picker-data.ts` **68,179** and
    `icon-picker-data.ts` **4,368**.
- Exact catalogs remain 1,898 emojis / 8 categories, 76 icons / 6 categories,
  and 30 stickers. The icon SVG lookup remains synchronous for saved drawings.
- Clean `/page` initial JavaScript is **1,314,793 bytes**, down **80,718**. The
  picker chunk is **82,540 raw / 19,558 gzip / 15,623 Brotli bytes** and is not
  in the initial route manifest.
- The picker-split full Chromium comparison was **116 passed / 15 pinned
  failures**; optional `signed-out-auth.spec.ts:1336` passed.

Prove the branch, ancestry and clean production baseline again before measuring
rather than trusting this state stamp.

## Closed picker-split result

`ChartWorkspace` has one direct literal dynamic import for `IconToolMenu`, still
reached only through the existing `icon-tools` guard. It imports small default-id
constants rather than either picker catalog. `IconToolMenu` alone imports the
picker modules. `drawing-tool-menu-items.tsx` and `text-drawing-model.ts` retain
their synchronous Twemoji and icon helpers, so saved emoji and `icon:<id>`
drawings render before the lazy request.

Both generators emit the new boundary deterministically. Mechanical comparison
proved exact catalogs, defaults, all 1,898 Twemoji helper outputs, all 76 lookup
values and 228 SVG/color variants. The catalog canary failed on one changed
emoji name and returned green after byte-identical restoration. A focused
production probe and headed DevTools smoke observed saved emoji/icon paints
before the picker request, one request on first open, every picker family and
zero console warnings/errors or page exceptions.

Do not reopen or redesign this boundary during the cell measurement.

## Exact decision boundary

`EmojiGlyphCell` lives in
`features/chart/components/drawing-tool-menu-items.tsx`. Opening the emoji tab
mounts 1,898 instances. It is intentionally not memoized today because
`ChartWorkspace` creates `selectIconDrawingItem` on every render. That handler
calls `selectDrawingTool`, whose behavior depends on the latest active pane.

The decision sequence is:

1. Record several production measurements of one deterministic workload that
   opens the picker, reaches the emoji grid, triggers a controlled parent
   re-render, and reopens or revisits the grid. Capture CDP `ScriptDuration` and
   enough supporting metrics to distinguish real work from navigation noise.
2. Include a validity gate proving all 1,898 cells mounted and the measured
   interaction occurred. Canary the probe by reversibly defeating the candidate
   or its expected render reduction, then restore exactly.
3. If warranted, apply the smallest candidate: `React.memo` around
   `EmojiGlyphCell` plus only the stable callback/latest-ref path required for
   its props to remain equal. Preserve every prop, inline cell click value/size,
   active-state update and selection behavior.
4. Prove a click after switching to another pane activates the drawing tool for
   that latest pane. An empty-dependency closure over the original pane is a
   correctness failure even if its timing looks better.
5. Repeat the identical workload enough times to compare distributions rather
   than one lucky sample. Land only a useful, repeatable improvement; otherwise
   restore exact source and close the finding with the measurements.

## Explicit exclusions

- No memoization of `CursorMenuEntryItem`, `DrawingMenuEntryItem` or unrelated
  components.
- No new custom hook/controller, child-owned state or render-loop ownership
  change.
- No picker catalog/generator, lazy-boundary, UI, CSS, accessibility, label,
  category or ordering change.
- No drawing persistence/schema/token, canvas rendering, auth, API,
  backtester, polling, security or `.env` change.
- No broad import cleanup or opportunistic refactor.

## Completion contract

Before completion, update `ARCHITECTURE.md`, `PHASE6_ROADMAP.md`, `todo.md` and
this file with the measured decision. Remove every disposable probe, build,
trace, profile, screenshot, log and backup while preserving pre-existing root
`.playwright-mcp` files. Inspect the complete and staged diffs, commit the
landed candidate or documentation-only closeout, push, fetch, and prove the
branch is clean at 0 ahead / 0 behind.
