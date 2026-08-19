# Handoff — Vercel React/Next performance pass

For the current closeout and approval boundary, read `NEXT_SESSION.md`; for the
remaining separate product/security decisions, read `PHASE6_ROADMAP.md`. The
Vercel performance pass is complete and has no copy-paste implementation prompt.
This file is the verified historical record and source of reusable extraction
scripts. Its older current-state stamps are superseded by those two
repository-owned documents.

## Archived 6.4b launch prompt — do not paste

This prompt is retained only as phase history. It predates the completed 6.4b
commits and is no longer safe to use. The authoritative closeout state and
approval boundary live in `NEXT_SESSION.md`.

<details>
<summary>Show the obsolete 6.4b prompt</summary>

```text
Continue the phase 6 decomposition of ChartWorkspace.tsx on branch codex/backtester-python.

Read HANDOFF-perf-pass.md first — "Where phase 6 is", "Pre-built survey for 6.4",
"What 6.4a added", the six-step extraction recipe, "Reusable scripts for one
extraction", "Check e2e coverage before you trust a green run", and the eight
traps — then the phase 6 sections of todo.md.

"Reusable scripts" has all five scripts an extraction needs, already correct.
COPY THEM; do not rewrite them. Three sessions rebuilt them from scratch and each
one encodes a lesson that cost a round.

State: **6.3 is CLOSED (22/22 closures) and 6.4a — Group A, the header dialog
stack — is CLOSED too**, five commits in one session, 18,679 -> 17,707. Eleven of
the twelve header panels are out; `authMode` is deliberately inline and should
stay that way.

Next is **6.4b (Group B, the command bar controls, 415 lines / four blocks)** and
then **6.4c (Group C, the `<section>` pane grid, 774 lines, 77 free names, 6
setters, plus an 18-line tail)**. Group C wants its own session.

**The survey for both is already in "Pre-built survey for 6.4" — do not redo the
extents-and-counts pass.** But the line numbers there predate 6.4a's -972 lines,
so RE-LOCATE BY CONTENT, never by the recorded numbers.

Two method changes from 6.4a that you should adopt on line one, not rediscover:

- **The regex free-name survey is retired. Use the compiler.** Write the new
  module with the bodies and NO props, run tsc, harvest `Cannot find name 'X'`.
  Exact, one run. The regex tool under-reported one block by ten names because
  its string-literal stripper swallows code around regex literals and stray
  apostrophes. Do not iterate on the regex.
- **The callee sweep splits three ways, not two.** Zero callers left behind AND an
  importable callee -> the catalog travels with its block. Callers left behind ->
  a prop, or a shared module when the name is SCREAMING_CASE or a type. Group B's
  252-line layout/account block is the one that still reads `CHART_STYLE_OPTIONS`;
  decide there whether it finally moves to a shared module instead of riding as a
  prop.

The six-step recipe applies to every move: verbatim copy, byte-diff each moved
body before deleting anything, content-anchored deletes, removed-line accounting,
then tsc + ESLint on EVERY touched file. Assert `body + "\n"` is present exactly
once, not `body` — 6.4a-1 concatenated `</div>` onto `);` in three modules and the
substring check passed anyway, as did tsc.

Nine things not to skip. Each is a full section in the handoff — read it there
rather than working from this summary:

- ESLint is part of the move, and the prediction is a FLOOR. 6.4a scored 2/5/1/0/0
  against predictions of 1/5/1/0/0; the one miss was `X`, a single letter living in
  string literals on surviving lines. Twenty-two of thirty-two extractions have
  left a stale import behind. A CLEAN pass is a claim worth canary-checking with
  an injected unused import.
- Check a mover's CALLEES, not only its callers.
- Survey the types your PROPS will name. Write the prop interface during the
  survey. Structural stand-ins hold when the child reads one field off a big type
  and fail when it reads the type — and a contravariant callback parameter
  (`executeQuickAction`) will not typecheck against a widened stand-in at all.
- Verify prop wiring mechanically: every wrapper prop spelled `name={name}`, counts
  matching the interface.
- Keep state in ChartWorkspace and pass setters down. Never give a child useState.
- Confirm the gate with the dirty-gate probe in todo.md, keep the paints-after-X
  window under a 4 Hz countdown tick, and assert paintsAfterX BEFORE the pointer
  delta. 6.4a ran it on all five commits: intact 1-5, severed 0 every time.
- Prove every canary landed AND is observable AND failed the assertion you meant.
  **Seven ways one misleads now**, and the newest is a PARTIAL canary: renaming a
  container's `role="tablist"` left every button's `role="tab"` intact and took
  only 2 of 8 specs red. Retarget at what every spec goes through. `assert
  count == 1` fired three more times in 6.4a, twice on a missing trailing blank
  line and once on a substring collision.
- Do not trust a green e2e run as coverage — but do grep before writing a probe.
  6.4a found all four shapes: clean gap, pinned-failing-only, half-covered, and
  genuinely-covered-needing-nothing (`SymbolSearchPanel`).
- Read committed line counts with `git show <commit>:<path> | wc -l`. Compute them
  AFTER the ESLint pass removes stale imports — 6.4a amended three commit messages
  for exactly this.

Verification: tsc + ESLint on every touched file + npm test after EACH commit,
then the full e2e ONCE per session. Expect 115-116 passed / 15-16 failed and CHECK
THE SPEC NAMES against the pinned list in "Start here" — 6.4a measured 116/15, the
pinned 16 minus `signed-out-auth.spec.ts:1336`.

Update todo.md and ARCHITECTURE.md as you go, and read "The one invariant you must
not break" before touching anything stateful.
```

</details>

If CI goes red on the merge, read trap 6 before assuming you broke something.

## What this is

A performance pass over `app/procharts` against the 70 Vercel React/Next rules
(`/vercel-react-best-practices`). `packages/*` and `services/*` contain no React and are out of
scope. Phases 1–5 are landed on `codex/backtester-python`, along with the two security findings the
audit turned up and all three phase-4 leftovers. **Phase 6 (decompose `ChartWorkspace.tsx`) is what
is left, and it is well under way** — thirty-five extraction commits landed, 27,329 → 17,293 lines,
`drawChart` is fully decomposed, and **6.3, 6.4a and 6.4b are closed**. The pane-grid remainder of
the JSX return (6.4c) and the hook surface (6.5) are what remain. It is a multi-session
refactor; the recipe below is what makes each step safe, and it is not optional.

Phase 5 was **evaluated and reverted**: the React Compiler is correctness-safe here (identical e2e
spec list) but drew level with phase 4's explicit memoization while costing bundle bytes. Full
numbers in `todo.md`. One open item needs a product decision, not code — backtester poll
amplification. The shared `procharting.proscript.source.v1` key was confirmed as an intentional
Strategy Lab → backtester hand-off and must not be split; see the end of `todo.md`.

**The full per-rule audit is not in this repo** — it is in the plan file at
`~/.claude/plans/run-against-all-repo-dreamy-ladybug.md`, with every finding anchored to a
`file:line`. Read it before starting any remaining phase. Line numbers there predate phases 1–4 and
will have drifted; re-locate by symbol name.

## Where phase 6 is

`ChartWorkspace.tsx`: **27,329 → 17,293 lines**, leaf-first, one module per commit.

**State stamp — measured 2026-08-19 at `92832a4`, pushed with a clean tree.** 17,293 lines,
**zero heavy `renderXxx` bodies still inline**, 108 `useState` / 80 `useRef` / 56 `useEffect`, with
only 6.4c's 774-line pane-grid section and 18-line tail left in the JSX decomposition. The last
measuring scan lists four entries over
its 25-line threshold — `renderSelectedDrawingToolbar` 45, `renderWatchlistPage` 43,
`renderDrawingToolRail` 37, `renderIndicatorLegend` 31 — and **all four are thin prop-binding
wrappers**, over the line on prop count alone, exactly as this file predicted for wide-surface
closures. Read committed line counts with `git show <commit>:<path> | wc -l`, not from a mid-edit
count. At the time of writing `92832a4` and its predecessors are on
`origin/codex/backtester-python` but **not yet in `origin/main`** — the merge automation is slow
and unreliable, so begin by re-running `git branch -r --contains HEAD` rather than assuming either
way, and never re-push or self-merge to force it.

| Commit | Module |
| --- | --- |
| `60087c6` | `features/chart/lib/canvas-text.ts` — font stack + text fitting |
| `23ef026` | `features/chart/types/rendering.ts` — the 11 chart-frame types |
| `a1d468a` | `lib/math.ts` (`clamp`/`minOf`/`maxOf`) + `lib/color.ts` |
| `fe33dda` | `lib/price-scale.ts` + `lib/price-format.ts` + 3 price-scale types |
| `a0f78dd` | `lib/painters/series.ts` — 9 non-candlestick style painters + `drawLinePath` |
| `074ee1e` | `lib/painters/candles.ts` — the 5 candle-family painters + `lib/number-format.ts` |
| `4eec761` | `lib/painters/chrome.ts` — grid, reference lines, axis labels, axis frame, crosshair, replay + `lib/plot-geometry.ts` + `lib/price-axis.ts` + `lib/time-format.ts` + 6 types |
| `e3dc5e8` | `lib/painters/indicators.ts` — volume bars, oscillator panes + the 5 shared indicator helpers; `createPriceTicks`/`calculateNiceInterval` into `lib/price-axis.ts` |
| `4793fd1` | **6.3a** `types/drawing-tools.ts` + `data/drawing-tool-catalog.tsx` — the drawing-tool catalog (−939) |
| `a1f2e22` | **6.3b** `components/drawing-tool-menu-items.tsx` — `EmojiGlyphCell`, `DrawingMenuEntryItem`, `CursorMenuEntryItem` (−90) |
| `b1aa40c` | **6.3c** `types/drawings.ts` + `lib/text-drawing-model.ts` + `components/drawing-text-editor.tsx` (−819) |
| `1e8ddff` | **6.3d-1** `lib/widgetbar-format.ts` — the widget bar's TV cell conventions (−94) |
| `92d697c` | **6.3d-2** `components/widgetbar-data-window.tsx` + `IndicatorLegendValue` → `types/rendering.ts` (−100) |
| `5779a87` | **6.3d-3** `components/widgetbar-object-tree.tsx` + `components/widgetbar.tsx` (−241) |
| `6b52365` | **6.3e** `types/indicator-settings.ts` + `components/indicator-settings-fields.tsx` (−899) |
| `0fd137e` | **6.3f-1** `components/instrument-legend.tsx` + `HeaderPanelKey`/`SettingsTab` → `types/rendering.ts` (−192) |
| `9a9df7e` | **6.3f-2** `components/indicator-legend.tsx` + `IndicatorLegendTarget` → `types/rendering.ts` (−228) |
| `9414ef7` | **6.3g-1** `components/replay-toolbar.tsx` + `ReplayMenuKey` → `types/rendering.ts` (−161) |
| `4f65721` | **6.3g-2** `components/replay-dialogs.tsx` + `ReplayDateDraft` → `types/rendering.ts` (−182) |
| `24a3004` | **6.3h-1** `components/icon-tool-menu.tsx` + `DrawingMenuId` → `types/drawing-tools.ts` (−127) |
| `46812ac` | **6.3h-2** `components/drawing-tool-rail.tsx` + the two magnet catalogs, private to it (−349) |
| `1e4040e` | **6.3i-1** `components/widgetbar-alerts.tsx` + the two empty-state icons + `WidgetbarAlertsTab` (−86) |
| `fc5b13f` | **6.3i-2** `components/content-tool-dialog.tsx` + `ContentToolDialogState` → `types/drawings.ts` (−52) |
| `71b8c7e` | **6.3j-1** `types/watchlist.ts` (6 types) + `SymbolSearchOption`/`SymbolSearchCategory` → `types/market.ts` + `components/symbol-logo.tsx` (−135) |
| `40362b2` | **6.3j-2** `components/watchlist-page.tsx` + `WbCaretIcon` and the two asset-label helpers (−483) |
| `7cbc19d` | **6.3k** `components/selected-drawing-toolbar.tsx` + the 15 `DRAWING_*` catalogs + `isFibExtendableDrawingTool` (−1,467) |
| `19ac858` | **6.3l** `components/pane-overlays.tsx` — **closes 6.3** (−46) |
| `951992c` | **6.4a-1** `components/indicator-settings-dialog.tsx` + `components/header-save-dialogs.tsx` + `lib/indicator-settings-defaults.ts` (−135) |
| `62e6be3` | **6.4a-2** `components/watchlist-dialogs.tsx` + 3 types → `types/watchlist.ts` (−252) |
| `86b5ec0` | **6.4a-3** `components/symbol-search-panel.tsx` + `QuickAction`/`QuickActionId` → `types/rendering.ts` (−206) |
| `cf50cd9` | **6.4a-4** `components/chart-settings-dialog.tsx` + `PriceScaleAppearanceToggle` → `types/rendering.ts` (−299) |
| `f74cbcc` | **6.4a-5** `components/header-misc-dialogs.tsx` — **closes Group A** (−80) |
| `ae55026` | **6.4b-1** `components/chart-primary-controls.tsx` + `data/chart-style-options.ts` (−66) |
| `3bf4681` | **6.4b-2** `components/authenticated-chart-commands.tsx` (−79) |
| `92832a4` | **6.4b-3** `components/chart-account-controls.tsx` — **closes Group B** (−269) |

**`drawChart` is now fully decomposed** — a sequence of painter calls over three env objects
(`ChartSeriesPaintEnv`/`ChartCandlePaintEnv`, `ChartGridPaintEnv`/`ChartChromePaintEnv`,
`ChartIndicatorPaintEnv`) rather than one inline body.

**6.3 is closed: 22 of 22 closures are out.** The four with a `sets` count of zero went first on
purpose — the dirty-gate hazard cannot bite a child that owns no state — and that exemption was
spent from 6.3d-3 onward. Every setter-bearing step since has held under the same shape: **state
stays in `ChartWorkspace`, setters come down as props, no child `useState`**. 6.3h-2 is the proof
that it matters even for a child that owns *nothing* (`DrawingToolRail` has no state at all and a
click inside it still repaints only because the parent re-renders), and 6.3l is the same case one
level up — `PaneOverlays` sets nothing, so its gate probe had to take its signal from a child.

**Next, in order:**

1. **6.4c — Group C, the `<section>` pane grid**, 774 lines, an old planning estimate of **77 free
   names**, 6 setter-shaped dependencies, plus the 18-line tail. Its own session. The current body
   has six direct `renderXxx` wrappers that come down as render props exactly as `PaneOverlays`
   took its five, and it is where `ChartPaneState` may finally want to move.
2. **6.5 — the hook surface.** 108 `useState`, 80 `useRef`, 56 `useEffect` at the last survey.

**Types are no longer a blocker, and that is 6.3's main structural legacy.** The drawing-tool,
drawing-shape, widget-bar, indicator-settings, watchlist and symbol-catalog vocabularies have all
moved into `features/chart/types/*`. What is still parked in the component is `ChartPaneState`
(and `getLockedPriceRangeForView` on it) plus `DrawingToolbarPosition`; both have been worked
around with structural stand-ins rather than moved, which is the right call until something needs
to name them in full. `getChannelFillColor` can still go to `lib/color.ts` in any commit that
wants it.

**One thing 6.2c learned that will save you time: an env may have to split on *draw order*, not
scope.** The grid is painted before the series, so it runs before the last-price and high/low
markers the rest of the chrome reads — those are computed ~140 lines later, and no single env
object can exist at both points. `ChartChromePaintEnv` extends a narrower `ChartGridPaintEnv` and
is built by spreading it. Check when each block runs, not just what it reads, before you decide
there is one env. Do not "fix" it by hoisting the later computations; that is a reorder, not a
move, and the recipe exists to keep those apart.

### The 6.3 survey — the 22 `renderXxx` closures

**All 22 have now landed; this table is history.** Measured at `e3dc5e8`: **22 closures,
4,739 lines**, all at 2-space component-body scope.
"free" is the count of component-scope names each one closes over, which is the real cost of
extracting it; "sets" is how many of those are `setX` state setters, "refs" how many are refs.

| Closure | Lines | Range | free | sets | refs | Calls |
| --- | ---: | --- | ---: | ---: | ---: | --- |
| `renderEmojiGlyphCell` | 26 | 19590–19615 | 5 | 0 | 0 | — |
| `renderDrawingMenuEntry` | 42 | 19735–19776 | 4 | 0 | 0 | — |
| `renderObjectTreePage` | 48 | 22428–22475 | 7 | 1 | 0 | `renderDataWindow`, `renderObjectTreeRows` |
| `renderReplayDialogs` | 49 | 22759–22807 | 11 | 2 | 0 | `renderReplayDatePicker` |
| `renderCursorMenuEntry` | 51 | 19777–19827 | 7 | 0 | 0 | — |
| `renderContentToolDialog` | 57 | 22955–23011 | 13 | 2 | 0 | — |
| `renderPaneOverlays` | 61 | 23012–23072 | 16 | 0 | 0 | 5 others |
| `renderDrawingTextEditor` | 69 | 21571–21639 | 12 | 0 | 1 | — |
| `renderAlertsPage` | 70 | 22143–22212 | 6 | 1 | 0 | — |
| `renderLegendContextMenu` | 72 | 18128–18199 | 10 | 3 | 0 | — |
| `renderWidgetbar` | 104 | 22477–22580 | 17 | 2 | 1 | `renderAlertsPage`, `renderObjectTreePage`, `renderWatchlistPage` |
| `renderObjectTreeRows` | 104 | 22214–22317 | 17 | 2 | 0 | — |
| `renderDataWindow` | 108 | 22319–22426 | 24 | 0 | 0 | — |
| `renderIconToolMenu` | 119 | 19616–19734 | 15 | 1 | 1 | `renderEmojiGlyphCell` |
| `renderInstrumentLegend` | 128 | 18000–18127 | 22 | 2 | 0 | — |
| `renderReplayDatePicker` | 145 | 22809–22953 | 15 | 1 | 1 | — |
| `renderReplayToolbar` | 176 | 22582–22757 | 22 | 4 | 0 | — |
| `renderIndicatorLegend` | 194 | 19093–19286 | 31 | 2 | 3 | — |
| `renderDrawingToolRail` | 320 | 19836–20155 | 36 | 0 | 1 | `renderCursorMenuEntry`, `renderDrawingMenuEntry`, `renderIconToolMenu` |
| `renderWatchlistPage` | 501 | 21641–22141 | 54 | 2 | 1 | — |
| `renderIndicatorSettingsFields` | 880 | 18203–19082 | 22 | 4 | 0 | — |
| `renderSelectedDrawingToolbar` | 1415 | 20156–21570 | 43 | 3 | 1 | — |

**The `Lines` column is wrong wherever a closure's body is misindented — re-measure the one you
are about to move.** The scan stops at the first two-space `};`, and `renderIndicatorLegend`'s
nested `renderLegendRow` closes with one because its body is two spaces short from that point
down. The table says 194; the closure is **256**. Everything from the oscillator portals to the
final return was simply not counted. Confirm a closure's extent by reading its last line before
you size a session, and expect the same trap in `renderSelectedDrawingToolbar`.

**Suggested order — leaf-first by the call graph, not by size.** The `Calls` column is a real
dependency: `renderWidgetbar` → `renderObjectTreePage` → `renderDataWindow`, and
`renderPaneOverlays` fans out to five. **Twelve are done**: the four genuine leaves that
close over almost nothing and set no state — `renderEmojiGlyphCell` (5 free),
`renderDrawingMenuEntry` (4), `renderCursorMenuEntry` (7), `renderDrawingTextEditor` (12) — then
the `renderDataWindow` / `renderObjectTreeRows` / `renderObjectTreePage` / `renderWidgetbar` chain
bottom-up in 6.3d, then `renderIndicatorSettingsFields` in 6.3e, then the legend group in 6.3f.
Leave `renderSelectedDrawingToolbar` (1,415 lines, 43 free) and `renderWatchlistPage`
(501 lines, 54 free) for last; those two are a session each.

**All twenty-two are done**, finishing with `renderWatchlistPage` (6.3j),
`renderSelectedDrawingToolbar` (6.3k) and `renderPaneOverlays` (6.3l). The `Lines` column was
right for all three; the `free` column was wrong for all three, and the pre-built survey that
corrected it is below.

**Correction from 6.3a–6.3e: the `free` column is not a reliable cost estimate in either
direction.** For most closures it *understates* the bill, because it counts *component-scope* names
only and misses the **module-scope** dependencies:

- `renderEmojiGlyphCell`/`renderDrawingMenuEntry`/`renderCursorMenuEntry` show 5/4/7 free, but
  they read `FIB_TOOL_ICONS`, `CURSOR_TOOL_ICONS`, `CURSOR_TOOL_LABELS` and the
  `*_TOOL_MENU_ENTRIES` arrays, all declared inside `ChartWorkspace.tsx`. A component in its own
  module importing those back is a cycle, so **939 lines of catalog had to move first** (6.3a)
  before 90 lines of closure could move (6.3b).
- `renderDrawingTextEditor` shows 12 and needed 819 lines across three modules, because its body
  names `ChartDrawing` and calls the 640-line `getTextDrawingRenderModel`.
- The 6.3d chain shows 18/25/8/17, and needed the 103-line formatter block moved first (6.3d-1)
  before any of it could go — but it named only **one** type, so it was the cheapest group so far
  relative to its size. Module-scope reads, not types, were the whole bill.

**But 6.3e found it can also overstate.** The table says 22 for
`renderIndicatorSettingsFields`; the real count is **nine** (four `useState` pairs plus
`updateIndicatorSettings`) and four module-scope types. The gap is a measurement artifact worth
knowing about: a 2-space-indent scan of the whole file also matches `const`s declared inside
module-scope helpers, so ordinary property names appearing in the block (`input`, `option`, `step`,
`ticks`, `values`) get counted as free variables. **Restrict the scan to lines below the
component's own `function` line**, and destructure `const [x, setX] = useState(…)` properly, or
your count is noise in both directions. Re-surveying takes two minutes and 6.3e's re-survey turned
an "880 lines, expensive" estimate into the cheapest line-per-effort step of the whole phase.

So before starting any closure, survey three things, not one: component-scope free variables,
**module-scope declarations it reads**, and **types it names**. The last two decide the commit's
size. **A fourth axis surfaced in 6.3d: the parameter types of any helper you plan to pass as a
prop.** A helper whose signature names a component-module type cannot be passed down without
dragging that type along — see lesson 2 below. The good news is that all of this is front-loaded:
the shared vocabulary each group needs moves once, and 6.3a/6.3c/6.3d have already moved the
drawing-tool, drawing-shape and widget-bar halves of it.

### What 6.3d settled, and the three lessons that carried into 6.3e

**The widget-bar chain is done** (`1e8ddff`, `92d697c`, `5779a87`, 23,521 → 23,086). The survey
held: the chain named **zero** types beyond one five-line interface. Three things it corrected or
established, in decreasing order of how much time they will save you:

**1. The dirty-gate hazard is real, the probe now detects it, and the extraction shape that keeps
it intact is proven.** State stays in `ChartWorkspace`, setters come down as props, no child
`useState`. But **the pointer-move delta alone cannot see a severed gate** — a pointer move marks
the chart dirty *directly*, not through the "any render marks dirty" catch-all, so +20 survives
even when the catch-all is gone. The probe in `todo.md` now has a second assertion that fires a
setter from *inside* a moved child (hiding a drawing from the object tree, which changes **only
pixels**, so no DOM assertion could catch a missed repaint) and reports `paintsAfterHide`. Both
halves are canary-checked against a genuinely disabled catch-all: it gives `paintsAfterHide=0` and
takes the pointer delta 20 → 10. Use both numbers on every setter-bearing closure from here.

**2. "Pass the helper as a prop" is not always available — check the helper's own parameter types
first.** The 6.3d survey said to pass `formatSymbol` down rather than move it. It does not
typecheck: its second parameter is `readonly SymbolSearchOption[]`, a type still declared in
`ChartWorkspace.tsx`, and under `strictFunctionTypes` a narrowed structural stand-in is not
assignable, so passing the function needs either a generic prop or a second type move. When the
call is *constant within a render* — as `formatSymbol(activeSymbol, symbolSearchOptions)` and
`formatTimeframeLabel(activeTimeframe)` both are — resolve it at the boundary into a plain
`symbolLabel`/`timeframeLabel` string prop instead. That is a declared substitution, so apply it
to **both** sides of the byte-diff, exactly as 6.3b did with the list `key`. Same trick for
`selectedSymbolOption.exchange` → `exchangeLabel`.

For the same reason, prefer a **structural** parameter type when the child reads one field off a
big component-module type: `getPaneLegendSnapshot: (i: number) => { pane: { candles: Candle[] } … }`
means the data window never has to name `ChartPaneState`, which is still parked in the component.

**3. A block that looks like it needs splitting may not.** The survey warned that three `Wb*Icon`
JSX components sat in the middle of the formatter block and would force it to `.tsx`. They did
not: leaving them (and `WB_RAIL_PAGES`/`WB_RAIL_EXTRAS`) in place makes the formatter block
**contiguous at 5158–5260**, and the icons have no caller inside the chain anyway. The rail
catalogs then moved in the last commit, private to `widgetbar.tsx`, next to their only reader.
Generalise: move each module-scope constant with the closure that reads it, not with the
prerequisite, unless a caller is left behind.

Coverage found: **no spec opens the Data window tab** (`wb-datawindow`/`wb-dw-` return nothing), so
all 108 lines sat idle through every green run; closed with a throwaway probe. The object tree and
shell *are* covered — `drawing-timeframe-anchors.spec.ts:188` clicks the rail button then a
`.wb-tree-row.wb-tree-drawing`, and `signed-out-auth.spec.ts:555`/`:1262` read `.wb-container` and
the Hide/Show toggle. The shell's three other widget-bar touches sit inside tests already in the
failing 16 — check that before counting a spec.

Probe trap, the same shape as the cursor menu's favorite star: `.wb-tree-actions` is
`display: none` until `.wb-tree-row:hover`, so a direct Hide click hangs 30 s on "element is not
visible" and reads exactly like a broken component.

**And survey imports, not just declarations.** A grep for names *declared* in `ChartWorkspace`
missed `clamp`, `getUiFontStack`, `formatPrice` and `hexToRgba` in the 6.3c block, because those
are imports. `tsc` finds them in one pass — run it early on the new module rather than trying to
enumerate them by hand.

### What 6.3e added

All three of 6.3d's lessons held, and the shape it proved (state up, setters down) transferred
without change. Three things it adds:

**1. Survey the types your *props* will name, not only the ones the body names.** The block names
four types; the props need a fifth (`IndicatorVisibilityControls`), which drags in a sixth and a
seventh. Writing the prop interface is part of the survey, not part of the implementation.

**2. `paintsAfterHide` generalises — the mechanism is not object-tree-specific.** Here the
pixel-only signal is changing the SMA's colour from the Style tab (`paintsAfterColor`), and the
canary reproduces exactly: intact gate gives 1 paint and a +20 pointer delta; severing
`chartDirtyRef.current = true` (now line **6902**, it moves every commit — anchor on the comment
above it, not the number) gives **0** and **10**. Pick whatever setter in your block changes only
pixels. **Assert that number before the pointer delta**, or the canary aborts on the pointer
assertion and never prints the one that matters.

**3. ESLint's haul scales with the block, and it is still the only thing that finds them.**
Thirteen stale imports on this one — nine values and four types — with `tsc` silent on all
thirteen. Eleven of thirteen extractions have left at least one behind.

**Neither `React.memo` nor the section heading's "memo'd" should be taken literally.** Memo on a
child whose props are rebuilt every parent render is inert, and `ChartWorkspace` builds most
handlers as plain arrows. Check instance count *and* prop identity before adding it. Of the four
moved leaves, only `EmojiGlyphCell` was credible — 1,898 instances mount together, against 7 for
the cursor menu and ~61 for a drawing menu — so it received its own production CDP experiment.
The minimal latest-ref + stable-handler + memo candidate improved the combined untouched
`ScriptDuration` median by only **4.495 ms / 3.02%**, below the predeclared useful threshold, and
was restored exactly. No memo boundary or callback ref landed. The stale-pane warning remains
important for any future callback work, but this measured candidate is closed and must not be
reintroduced as a rider on another change.

**The 6.3-specific hazard, concretely.** `ChartWorkspace.tsx:8739` sets
`chartDirtyRef.current = true` at component-body scope on **every** render — that is the
"any render marks dirty" catch-all, and it is deliberately unconditional (the comment above it
explains why). The moment a `renderXxx` becomes a `React.memo` child owning its own state, a
state update inside that child re-renders **the child only**. Line 8739 never runs, the gate
stays clean, and the chart silently does not repaint. This is not hypothetical for any closure
with a non-zero `sets` count — 15 of the 22. Two safe shapes: keep the state in
`ChartWorkspace` and pass setters down as props (the child re-renders because the parent did),
or have the child call `markChartDirty()` itself. **A frame that does not repaint looks
identical to one that had nothing to repaint, and no spec asserts the difference** — so pin it
with the dirty-gate probe in `todo.md` (rAF frames / idle paints / paints after a pointer move,
hooking `setTransform`), which already has a recorded pre-phase-6 baseline to diff against.

### What 6.3f added

All of 6.3d's and 6.3e's lessons held. Four things it adds, in decreasing order of how much
time they will save you:

**1. The pointer-move delta is a *ratio*, not the number 20 — and the number depends on how you
drive the mouse.** Ten back-to-back `page.mouse.move` calls gave 14 here, because moves coalesce
into a frame. Putting a 32 ms gap between them so each gets its own rAF gave a clean **10**, one
paint per move; the severed-gate canary halves it to **5**, exactly the ratio the earlier 20 → 10
row records. So take a same-session canary reading and check the delta *halves*; do not assert an
absolute, and do not read a 14 as a regression.

**2. The sharpest pixel-only signal is a setter that changes nothing the canvas draws at all.**
Better than 6.3d's hidden drawing and 6.3e's colour change: clicking "Bar change values" in the
legend context menu edits a legend-only setting, so the *only* thing that can produce a paint
afterwards is the unconditional catch-all. Intact gives 1, severed gives 0. When your block has a
setting like that, prefer it — it removes the last shred of ambiguity about where the paint came
from.

**3. Zero prerequisite moves is achievable, and "pass it as a prop" is the reason.** No logic
moved for 6.3f at all — the first 6.3 step with none. `formatSymbol` (10 callers left behind) and
`formatTimeframeLabel` (5) stay put; `getIndicatorLegendValues` was *already* a prop from 6.3d-2;
`getIndicatorLegendParts` names only `ActiveIndicator` so it passes as-is. The only thing that
moved besides the closures is 20 lines of string-union vocabulary. Check the callers-left-behind
count before assuming a module-scope dependency forces a prerequisite commit.

**4. When props need a component-module type, moving the type can beat narrowing the setter.**
6.3d's structural stand-in does typecheck for setters — `setHeaderPanel: (panel: 'settings') => void`
accepts `Dispatch<SetStateAction<HeaderPanelKey | null>>` contravariantly — but it reads as a claim
about what the child may *do*, not about a shape. `HeaderPanelKey`/`SettingsTab`/`IndicatorLegendTarget`
are 20 lines of plain unions with no dependencies, so they moved to `types/rendering.ts` instead.
Keep structural typing for shapes (`getPaneLegendSnapshot`, `stockSessions`), where it genuinely
avoids dragging `ChartPaneState` and `StockSessionQuote` along.

Two probe traps, both cheap to re-hit: a locator filtered on `getByRole('button', { name: /^Hide / })`
**re-resolves to a different row** the instant the click lands, because that button becomes "Show" —
pin the row on something stable like the Settings button. And the legend action buttons are
hover-revealed exactly like `.wb-tree-actions`, so hover the row first.

**A whitespace question the recipe does not cover.** `renderIndicatorLegend`'s body is two spaces
short from `renderLegendRow`'s closing `</div>` down, so a uniform dedent lands eleven
statement-level lines — including `return (` — at column 0 inside the new function. The resolution
that stays honest: dedent uniformly, add the two spaces back to exactly that tail, and **re-run the
byte-diff after the whitespace pass**. That is safe here because the block contains no multi-line
template literal (check: zero), so none of its whitespace is significant. Leave pre-existing warts
that are *internally* consistent alone — fixing those is a reformat, not a move.

### What 6.3g added

All of 6.3d's, 6.3e's and 6.3f's lessons held. Four things it adds, in decreasing order of how
much time they will save you:

**1. Restore a canary with `cp`, never `git checkout -- <file>` — this is the one that cost a
whole verification round.** The severed-gate canary edits `ChartWorkspace.tsx` and has to put it
back. `git checkout` puts it back to **HEAD**, and on the second commit of a two-commit session
HEAD is the *previous* commit — so it silently discarded the entire 6.3g-2 extraction. Nothing
complained: the new module is untracked and still compiles, so `tsc` passed, ESLint passed, and
a full **116 passed / 15 failed** e2e came back green *on the reverted tree*, having never
executed a line of the change. The only thing that caught it was `git status` showing
`ChartWorkspace.tsx` unmodified at commit time. Back the file up with `cp` and diff `git status`
after every canary — this is the handoff's own "a spec existing is not a spec running" one level
up: a green run proves nothing until you know which tree it ran on.

**2. Coverage can differ sharply *within* one call-graph group, and that decides the commit
split, not size.** `renderReplayToolbar` is the best-covered surface 6.3 has touched — six green
`bar-replay.spec.ts` specs drive the start-point menu, the transport and its disabled states,
the speed menu, the interval menu's descriptions and both exits. Sitting immediately next to it,
`renderReplayDatePicker` has **zero**: no spec anywhere picks the `Date` start-point mode, so
`replayDateDraft` is never non-null and all 145 lines never render in a suite run. Grep
`menuitemradio', { name: '…'` across `tests/e2e` — the whole set any spec picks is nine names.
Splitting on that boundary is what keeps a red run attributable.

**3. A group can cost *nothing* in prerequisites — check whether the types already left.** 6.3f
was the first step with no logic prerequisite; 6.3g was the first with no type move either.
`ReplayState`/`ReplayStartPointMode` were already in `@/lib/replay`, `MenuOption` in
`./toolbar-dropdown`, `Candle` in the market types, and the glyphs in `./replay-icons` from an
earlier pass. The only new vocabulary was two lines — `ReplayMenuKey` and `ReplayDateDraft` —
and naming `ReplayDateDraft` also un-repeated an inline `{ date; time; month }` that the
`useState` and the old parameter each spelled out. Before budgeting a prerequisite commit, check
where each type actually lives now; the front-loading from 6.3a/6.3c/6.3d has started paying off.

**4. The pointer-move delta does not reliably halve either — stop treating it as an invariant.**
6.3f corrected "+20" to "the ratio"; 6.3g measured **14 → 10**, not 14 → 7, because this probe
drives the pointer with a replay running, so hover re-renders the legend and the intact tree
earns paints the severed one does not, while the direct pointer marker (one paint per gapped
move, 10) survives severing untouched. The delta is a *directional* check at best. The
load-bearing assertion is `paintsAfterX` **1 → 0**, which was crisp in both conditions and on
both moved components. 6.3g's pixel-only signals: opening the replay speed dropdown
(`setReplayMenu`) and the "Save this replay" checkbox (`setReplaySaveOnLeave`) — neither changes
anything the canvas draws.

Two probe traps, both the same family as the hover-revealed ones: the leave dialog's real
`<input type="checkbox">` is visually hidden behind `.replay-check-box`, so `setChecked` hangs
30 s on "element is not visible" — click the `.replay-check` label. And two of the date-picker
probe's assertions were wrong while the code was right (the third time this has happened, after
6.3c's Escape and 6.3e's `getByLabel`): the draft is seeded from the **last** bar in the pane,
not the first, so the month on screen is the end of the feed.

### What 6.3h added

All of 6.3d–6.3g's lessons held. Four things it adds, in decreasing order of how much time they
will save you:

**1. A canary can fail silently in two different ways, and both look exactly like a passed
verification.** 6.3g caught the teardown version (`git checkout` reverting to HEAD). 6.3h hit the
other two:

- **The edit never landed.** The severed-gate anchor was a comment line copied out of a numbered
  `print`, so its leading whitespace was wrong and `str.replace` matched nothing. The probe then
  ran **green on the intact tree** and read as a passed canary. It happened again on the second
  commit for a different reason: a moved body is dedented by two spaces in its new module, so any
  anchor copied from the pre-move source does not match there. `grep -c` for the marker after
  applying, always.
- **The edit landed but changed nothing observable.** Pinning `visibleForecastTool` to
  `lastForecastTool` looks like it should stop the group button relabelling — except
  `selectDrawingTool` updates `lastForecastTool` on the very pick the probe makes, so the label
  arrives at the same value either way. Hard-pinning `visibleShapeTool` to `'brush'` is the version
  that diverges. **Check the canary against the specific assertion you expect to fail**, not just
  that it edits the code path.

The general form: an assertion in `python -c` is the only thing standing between you and a
meaningless green run. Keep the `assert src.count(old) == 1` on every anchored edit, including
throwaway ones.

**2. The idle-paint control is worth less than this file previously said — drop it.** Two intact
runs of the same tree gave `idle=3` and `idle=0`, i.e. the control sat *above* the 1-paint signal
it is supposed to be a floor for. Severing the catch-all took idle to 0 as well, which is the
tell: those paints were catch-all renders from a page still settling, not the 4 Hz tick. Measure
`paintsAfterX` in a **~120 ms window**, which the 4 Hz tick cannot reach, and read nothing else.
The three signals 6.3h used — a picker tab switch (`setActiveIconToolTab`), the cursor menu's
"Values tooltip on long press" checkbox, and opening the magnet flyout — all went 1/1/2 intact to
**0/0/0** severed.

**3. A child that owns no state at all still needs the probe, and 6.3h-2 is the clean proof.**
`DrawingToolRail` has zero `useState` and zero setters of its own; every mutation is a prop call.
It still only repaints because the *parent* re-renders, so severing the catch-all silences it
exactly like a stateful child. "Sets 0" in the survey table is not an exemption once the closure
is a component — only being unreachable would be.

**4. The free-name survey has a third false-positive axis: names that appear only inside a
template literal.** 6.3e found the 2-space-indent scan matching `const`s inside module-scope
helpers. 6.3h found `drawings` counted as a component-scope dependency of the rail when its one
occurrence is *prose*: ``aria-label={`${magnetModeLabel}. Snaps drawings to candle OHLC
values.`}``. `theme` had a comment-only second hit for the same reason. The fix is one command —
print each candidate's actual occurrences with surrounding text before it goes into a prop
interface. It took the rail's count from 36 to 26 and the picker's from 15 to 11.

**Two smaller notes.** The ESLint prediction is a **floor**, not an estimate: both 6.3h commits
under-predicted (5 → 6, 17 → 20) and every miss was a **type** import, because a
callers-left-behind count over occurrences cannot tell a type used once in a signature from one
used nowhere. And read committed line counts with `git show <commit>:<path> | wc -l` — 6.3h-2's
first commit message was off by 19 lines because it was written from a count taken before the
stale-import removal.

### What 6.3i added

All of 6.3d–6.3h's lessons held. Five things it adds, in decreasing order of how much time they
will save you:

**1. A canary can fail a fourth way, and it is the opposite of 6.3h's two: the edit lands, it is
observable, and it breaks the probe's *setup* before the assertion can run.** Severing the
catch-all stops `drawChart` re-running, so `paneStatesRef` never updates, so the content-tool
pointer handler cannot resolve an anchor and the dialog never opens. All three specs failed on
`expect('.content-tool-dialog').toBeVisible()` — which proves the gate matters, and says exactly
nothing about `paintsAfterError`. **The fix generalises to any probe whose setup needs a painted
frame: drive a `page.mouse.move` before the setup step.** A pointer move is a *direct* dirty
marker that survives severing, so it populates the geometry while leaving the catch-all's
contribution cleanly isolated. That inverts 6.3e's ordering advice in the physical sense only —
sweep the pointer first, but still *assert* `paintsAfterX` first, so a severed run prints the
number that matters instead of aborting on the directional one. With that ordering the canary
came back crisp: 1 → 0 on both commits.

**2. Check which arrow form the closure uses before budgeting the whitespace pass.** A
parenthesized arrow (`() => (`) already indents its JSX to 4, which is exactly where `return (`
puts it inside a function — so `renderAlertsPage` moved **raw-equal, no dedent at all**. A block
arrow (`() => {`) indents its body to 4 against a function body's 2, so `renderContentToolDialog`
needed a uniform two. The survey table does not record which form a closure uses, and it decides
whether recipe step 3 is one comparison or two. **For the dedent case, assert the stronger
thing**: that re-indenting the new copy by two reproduces the original *exactly*. That pins the
dedent as the only change, where matching collapsed chars merely says nothing else moved.

**3. The ESLint prediction is reliable for exactly one kind of block, and now we know which.**
0 predicted and 0 actual on both commits — the first time the arithmetic has held twice running.
The reason is the flip side of 6.3h's two misses: **neither body names a single type.** The
callers-left-behind count only breaks on types, because a type used once in a signature looks
identical to one used nowhere. So a block whose vocabulary is all JSX and string literals is
genuinely predictable; anything naming types is still a floor. Running score: **sixteen of
twenty-two** extractions have left a stale import behind.

**4. "Covered" and "covered for the thing you are moving" are different questions.** The alerts
page *is* mounted by a green spec — `signed-out-auth.spec.ts:1326` clicks the widget bar's Alerts
rail button and asserts `.wb-page-alerts` is visible, inside the test at `:1262`, the same green
test 6.3h found covering the cursor menu. But it covers only the mount: nothing drives the
segmented control, either toolbar, the empty-state copy or the CTA — and the segmented control is
the block's only setter, i.e. the whole reason the step needs a probe. A grep that returns a hit
is the start of the coverage question, not the end of it.

**5. `comm -23` in recipe step 5 is a multiset difference — do not `sort -u` one side.** Building
the new-module side with `sort -u` reports every legitimately duplicated moved line as an orphan.
6.3i-2 read **7** orphans that way and actually has **3**. Count occurrences on both sides (a
`collections.Counter` diff is four lines) or do not deduplicate either side.

**Two probe assertions were wrong while the code was right**, the fifth and sixth time in this
phase, after 6.3c's Escape, 6.3e's `getByLabel`, 6.3g's seeded month and 6.3h's `iconSvgDataUrl`.
Drawing persistence to `procharting.drawings` is **asynchronous**, so a single `page.evaluate`
read after submit returns `[]`; the workspace's own specs use `expect.poll` for exactly this. And
the dialog's full-plot `.content-tool-overlay` swallows every `page.mouse.move`, so the pointer
delta read 0 on a perfectly healthy gate.

**One convention note worth reusing.** `WidgetbarAlertsTab` did *not* go to `types/rendering.ts`,
even though 6.3f's rule 4 would have sent it there. Its exact analogue `WidgetbarObjectTreeTab`
already lives in its own component module (`widgetbar-object-tree.tsx:9`) and is imported back by
the workspace's `useState`, so the alerts tab union followed that. `ContentToolDialogState` is the
opposite case and did move, to `types/drawings.ts`: its two remaining users are both workspace
logic rather than the dialog, it is drawing-domain vocabulary, and its one dependency already left
in 6.3c. **Check whether a sibling type has already set a precedent before applying the rule.**

### What 6.3j–6.3l added, and 6.3 is now closed

Four commits, 20,810 → 18,679, and the last three `renderXxx` closures are out. Everything
6.3d–6.3i established held. Seven things these three add, in decreasing order of how much time
they will save you.

**1. Check a mover's CALLEES, not only its callers — this broke the pre-built survey twice
running, and the rule it corrects is one this file has repeated since 6.3d-3.** "Move each
module-scope declaration with the closure that reads it, unless a caller is left behind" measures
what still points **at** a declaration. It says nothing about what that declaration points **at**.
Both misses had zero callers left and still could not move:

- 6.3j: `getSymbolMarketDescription` calls `getSymbolAssetType`, which keeps a real caller at
  `:6503`. Moving the dependent alone would mean importing back from the component module.
- 6.3k: `getDrawingStatsSelectValue` reads `DRAWING_STATS_SELECT_KEYS`, which keeps one caller
  (`createDrawingStatsFromSelectValue`, itself a stayer).

Both became props instead. Add the callee sweep to the survey — it is a dozen lines of Python
over each mover's extent and it changed the module split in two of three sessions.

**2. The ESLint prediction has the same false-positive problem as the survey, and it always errs
low.** 6.3k predicted 9 and found 13. All four misses — `Copy`, `Lock`, `Type`, `Unlock` — are
ordinary English words appearing in **JSX text and string literals** on surviving lines
(`'Copy failed'`, `"Lock price to bar ratio"`, `"Type to search…"`,
`'Unlock drawing to delete it'`), which a word-boundary count reads as live uses. Stripping
comments and quoted strings recovers two of the four; the other two are bare JSX text, which is
not cheaply separable from identifiers — **do not iterate on the regex**. This revises 6.3i's
explanation a second time: the arithmetic is exact when the dying imports are not common words,
not merely when the block names no types. Erring low is the safe direction, and the recipe already
treats the number as a floor. Running score: **nineteen of twenty-six** extractions left one
behind (6.3j-1 six, 6.3j-2 four, 6.3k thirteen, 6.3l **zero**).

**3. Verify prop wiring mechanically — `tsc` does not cover the case that matters.** A *missing*
prop is a compile error, but a *mis-wired* one of the same type
(`watchlistMenuOpen={watchlistSettingsMenuOpen}`) typechecks perfectly and produces a silent
behaviour change. Four lines of Python close the whole class: assert every wrapper prop is spelled
`name={name}`, and that the wrapper's count matches the interface's. Worth running on every
wrapper from here — 6.3j had 39 props, 6.3k had 41.

**4. Write the prop interface during the survey, because it — not the body — is the bill.**
6.3j's body named **one** type and its props named **eight**, all still in the component; that is
what made it a two-commit session and forced `types/watchlist.ts` plus `SymbolSearchOption` into
`types/market.ts`. 6.3k's body is 1,415 lines and its props named **zero** new types, because
every one had already left in 6.3a and 6.3c — which is why the biggest closure in the file was
also one of the cheapest. **A structural stand-in is available when the child reads one field off
a big type and not when it reads the type**: `drawingToolbarPosition` → `{ paneIndex: number }`
and `displayPanes` → `{ loading; error; candles }[]` both worked, but
`WatchlistDisplaySettings`/`WatchlistList` could not be narrowed because the page reads every
field of them. `tsc` will name a wrong prop type, sometimes several lines into the body rather
than at the prop — 6.3k's `getCurrentAnchorLogicalIndex` surfaced as
"'point.logicalIndex' is possibly null".

**5. `assert count == 1` on every anchored edit earned its keep three times in one session**, and
each failure would otherwise have looked like a **passed** canary, because the probe then runs on
an unmodified tree and goes green. The three variants:

- The anchor text existed **twice** (`aria-label="Line style"`, once in the dialog and once in the
  toolbar radiogroup).
- The anchor was a two-line span whose first line was actually the tail of a differently-wrapped
  comment.
- The anchor carried **pre-move indentation**, which the dedent had already changed — moved bodies
  are dedented by two, so any anchor copied from the original file is wrong by construction.

Pair it with `grep -c` on the marker after applying, always.

**6. Two more ways a canary edit fails to be observable, both of which read as a validated
probe.** Neither is about the edit landing — both landed:

- **A rename that leaves the old name as a substring of the new one.** `Line style` →
  `Line styles` did not break `getByRole('radiogroup', { name: 'Line style' })`, because
  `getByRole` matches the accessible name **by substring unless `exact: true`**.
- **A class added to a class list.** `className="wb-row"` → `"wb-row wb-row-canary"` does not
  break a `.wb-row` locator.

Rename to something disjoint, or break the behaviour instead of the label.

**7. Keep the `paintsAfterX` window under a 4 Hz countdown tick.** 6.3k's two setter signals
disagreed reproducibly on a severed tree: the settings-tab switch collapsed to **0**, while the
colour popover floored at **1**. The difference is window width — the popover's `toBeVisible`
round-trip pushes the measurement past 250 ms, so the countdown tick (one of the three documented
dirty markers) lands inside it and pays for a paint the gate did not. **A signal that floors at 1
is not a healthy gate; it is a contaminated window.** Assert with the fastest DOM check available
and, if two setters are available, keep the sharper one.

Three more notes worth carrying:

- **`renderPaneOverlays` was the `sets: 0` case, and 6.3h-2's rule decided it.** With no setter of
  its own the dirty-gate signal has to come from a child — and after the move `PaneOverlays` is
  the **only** mount path for the selected-drawing toolbar, so 6.3k's tab-switch probe exercises
  it directly. 2 paints intact, 0 severed.
- **Escape is not a popover dismissal in the drawing toolbar** — it deselects the drawing and
  unmounts the toolbar entirely. Close a popover by toggling its own button. Fourth variant of
  6.3c's Escape trap.
- **Two more probe assertions were wrong while the code was right** (eighth and ninth in the
  phase): failing only the *first* candle request does not hold a pane in its error state, because
  the chart pages history backwards and a later page succeeds; and the drawing rail's zoom toggle
  is `aria-label="Zoom in"`, which also matches the pane-stack navigation control — scope to
  `.drawing-tool-rail`. That collision was already recorded in this file for
  `signed-out-auth.spec.ts:468` and still cost a round.

**Coverage found.** `renderWatchlistPage` was half covered and it was the details half — three
green `stock-symbols.spec.ts` tests (`:512`, `:803`, `:818`) read `.wb-details` field by field —
while the list, both menus and both setters had nothing. `renderSelectedDrawingToolbar` was
**mount-only at 1,415 lines**: `indicator-pane-sizes.spec.ts:343` asserts the toolbar appears and
disappears across six pane operations and never clicks a control inside it. `renderPaneOverlays`
inherits green coverage of its mount through the legends and the toolbar, but its three state
panels and the zoom marquee had nothing — the two specs that mention "Loading market data" assert
its **absence**. All three gaps were closed with throwaway probes (7, 7 and 4 specs) and deleted.

### What 6.4a added, and Group A is now closed

Five commits in one session, 18,679 → 17,707, and eleven of the twelve header panels are out.
Everything 6.3 established held. Seven things these five add, in decreasing order of how much time
they will save you.

**1. The regex free-name survey is retired — use the compiler.** The tool this file has leaned on
since 6.3 under-reported the watchlist advanced view by **ten names** (15 against the true 25),
because its string-literal stripper swallows real code around the CSV export's regex literals. The
same bug ruins the ESLint prediction the moment an unbalanced apostrophe appears in JSX text: one
run reported 92 dead imports out of 318. **Do not iterate on the regex** — this file has said so
since 6.3k and this is the second axis it breaks. The replacement is exact and costs one `tsc` run:
write the new module with the moved bodies and **no props**, compile, and harvest
`Cannot find name 'X'`. It returned 25 for the watchlist batch and 41 for search + settings, and
`tsc` is the backstop anyway, since every missed component-scope name is a compile error.

**2. The callee sweep splits three ways, not two, and it decided the module split in all five
commits.** The rule as written ("callers left behind → prop") is missing a case:

- **Zero callers left behind *and* an importable callee → the catalog travels with its block.**
  `SYMBOL_SEARCH_TABS` (callee `SymbolSearchCategory`, an import), `SETTINGS_TABS` (callee
  `SettingsTab`, an import) and `BROKER_OPTIONS` (no callees at all) all moved in.
- **Callers left behind → a prop**, when the name reads as one: `formatSymbol` (13 callers),
  `CHART_STYLE_OPTIONS` (1, in the command bar `ToolbarDropdown` that Group B will move).
- **Callers left behind and the name is SCREAMING_CASE or a type → a shared module**, because a
  prop cannot be named decently and a private module would mean importing back.
  `lib/indicator-settings-defaults.ts`, `WatchlistSortColumn`, `QuickActionId`/`QuickAction`,
  `PriceScaleAppearanceToggle`.

One prop is spelled `CHART_STYLE_OPTIONS` on the interface **on purpose**: renaming it would have
made the moved body non-verbatim and cost the byte-diff. Take the ugly prop name over a broken
step 3.

**3. Recipe step 5 caught a defect that `tsc` passed, and it also defeated a "verbatim" check that
looked sound.** The extracted body files had no trailing newline, so `cat body; echo ");"`
concatenated `</div>` and `);` onto one line in **all three** of 6.4a-1's modules. That is valid
TypeScript — the compiler is silent — and `module.count(body) == 1` passed too, because the body is
still a substring. **Assert `body + "\n"` is present exactly once.** Only the removed-line
accounting, which compares stripped lines, surfaced it.

**4. A seventh way a canary misleads: the PARTIAL canary.** In 6.4a-4 the first attempt renamed the
settings dialog's container `role="tablist"` and took only **2 of 8** specs red — every button
keeps its own `role="tab"`, so `getByRole('tab')` never noticed. This is the handoff's "edit that
changes nothing the failing assertion can see", but the tell is new: a canary that takes *some*
specs red looks like a success if you only read the summary line. **Retarget at what every spec
goes through** — here the dialog's own accessible name, which took all 8. A partial canary is a
failed canary.

**5. `assert count == 1` fired three more times, and the accounting caught the consequence once.**
Two were *no blank line after the block* (`SETTINGS_TABS` runs straight into `QUICK_ACTIONS`;
`PriceScaleAppearanceToggle` sits inside a run of type aliases), one was a substring collision
(`indicator-settings-dialog` also occurs inside `indicator-settings-dialog-body`). The one that
mattered: the aborted script had written **nothing**, so the settings block was still in place and
`git diff -U0` reported **2** removed lines instead of 321. Without step 5 that commit would have
landed with the dialog duplicated.

**6. Structural stand-ins held exactly where this file predicted, and the failure mode has a new
variant.** They held for `activePane` → `{ priceScaleAppearance }`, `selectedLayout` →
`{ label }`, `activeIndicators` → `readonly unknown[]`, and `activeFeedStatus` → `string` (read as
text, never as the `FeedStatus` union). They failed for `WatchlistAdvancedSort`,
`WatchlistNameDialogState`, `QuickAction` and `FeatureDialogCopy`, where the child reads every
field. The new variant: **a contravariant callback parameter cannot be widened at all.**
`executeQuickAction: (id: QuickActionId) => void` is not assignable to `(id: string) => void` under
`strictFunctionTypes`, so `QuickActionId` had to move regardless of how few fields the palette read.

**7. Compute the committed line count AFTER the ESLint pass.** Three of the five commit messages
were amended for this: the number written mid-edit is always short by however many stale-import
lines the lint pass then removes, and a dying multi-name `import { … } from` statement takes six
lines with it, not one.

**Two smaller notes worth carrying.** ESLint scored 2 / 5 / 1 / 0 / 0 against predictions of
1 / 5 / 1 / 0 / 0 — the single miss was `X`, a one-letter component name living in string literals
on surviving lines, the same shape as 6.3k's `Copy`/`Lock`/`Type`/`Unlock`. Running score:
**twenty-two of thirty-two**. The two clean passes were canary-checked with an injected unused
import, because "no output" and "did not run" look identical. And **`authMode` was deliberately not
extracted**: the block is already nothing but an `<AuthDialog …>` call, so a wrapper would trade
ten lines for nine and buy no render isolation. Extraction is worth it when it removes markup.

**Coverage found all four shapes in one session, which is the clearest argument yet for running the
grep per surface rather than per group.** *Clean gap* (nothing anywhere): both save dialogs, all
three watchlist dialogs, the quick-search palette, both misc dialogs. *Pinned-failing-only, i.e.
not coverage in this environment*: the indicator settings dialog, reachable only from
`signed-out-auth.spec.ts:1508`/`:1636`. *Half covered*: the chart settings dialog, where `:918` is
green but drives only the Scales and lines tab — the `renderWatchlistPage` shape again. *Genuinely
covered, needing no probe at all*: `SymbolSearchPanel`, the best-covered surface in Group A, driven
by `stock-symbols.spec.ts` for tabs, input, options, badges, ArrowDown/ArrowUp navigation and
layering, plus `dismiss-layer.spec.ts:65` for Escape. Watch that last spec's **title** — it says
"quick-search" but it drives the *symbol* search dialog, and it is the first false friend of its
kind in the suite.

**A third and fourth aria-label collision**, after the one this file already records for `Zoom in`:
`Advanced view` also labels an inert button in the details widget, and `Settings` also labels the
widgetbar's ⋯ button. Scope to `.wb-watchlist` and `.chart-topbar`. And **six more probe assertions
were wrong while the code was right** (the tenth through fifteenth of the phase): Defaults resets
an indicator to its *definition* default (SMA period 9), not to the seeded layout's 20; the layout
summary prints the raw `BTCUSDT` and `1D`; the chart-type segmented control renders `shortLabel`
(`Candle`, not `Candles`); the default theme is **light**; and the canvas carries no
`data-chart-style` attribute at all.

**Dirty gate, canary-checked on every commit**, one pixel-only signal each — the indicator settings
tab strip, typing in the watchlist rename field, the palette query plus the symbol-search category
tab, the settings tab strip, and picking a broker. **Intact 1–5, severed 0, every time**, with the
pointer delta at 6–8 halving to 3. `FeatureDialog` is a `sets: 0` child and took its signal from its
commit-mate, which is 6.3h-2's and 6.3l's rule a third time.

### Pre-built survey for 6.4 — measured on `ae13996`; Groups A and B are SPENT, C still stands

**Groups A and B landed as 6.4a and 6.4b; their table rows are history.** Only Group C remains.
Its 774-line extent still holds, but **every recorded line number predates 6.4a and 6.4b's combined
−1,386 lines, so re-locate by content, never by the recorded numbers.** Treat 77 free names as a
planning estimate: write the body-only module and let the compiler produce the authoritative
interface, then run the callee sweep (see “What 6.4a added”, lesson 1).

Run at the end of the 6.3l session, the same way the 6.3j–6.3l survey was, and for the same
reason: front-loading it is what let that session land four commits where this file had budgeted
two sessions. **Every historical number below was measured against that tree.** Group C still
needs the compiler harvest, false-positive review and **callee sweep** on its module reads.

**The return is 2,267 lines and it is not one thing. It is three, and they differ by an order of
magnitude in cost.** `<main>` (16414–18677) has exactly two children plus an 18-line tail:
`<header class="chart-topbar">` (16415–17883) wrapping one `.top-command-bar`, and `<section>`
(17885–18658).

**Group A — the header dialog stack, 16851–17881, 1,031 lines across twelve independent panels.**
Every one is a `{condition && (…)}` sibling at indent 10 with no dependency on any other. This is
the cheap majority of 6.4 and it is where the batching win is.

| Panel | Range | Lines | comp free | sets | module reads |
| --- | --- | ---: | ---: | ---: | ---: |
| `settingsTargetIndicator` | 16851–16925 | 75 | 10 | 4 | 2 |
| `headerPanel === 'templateSave'` | 16926–16957 | 32 | 6 | 2 | 0 |
| `headerPanel === 'save'` | 16958–17006 | 49 | 10 | 1 | 1 |
| `authMode` | 17007–17016 | 10 | 3 | 0 | 1 |
| `watchlistNameDialog` | 17017–17078 | 62 | 3 | 1 | 0 |
| `watchlistOpenPickerOpen` | 17079–17134 | 56 | 6 | 1 | 0 |
| `watchlistAdvancedViewOpen` | 17135–17289 | 155 | 9 | **0** | 0 |
| `featureDialog` | 17290–17319 | 30 | 2 | **0** | 0 |
| `headerPanel === 'trade'` | 17320–17370 | 51 | 4 | 1 | 1 |
| `headerPanel === 'symbolSearch'` | 17371–17532 | 162 | 14 | 3 | 1 |
| `headerPanel === 'quickSearch'` | 17533–17569 | 37 | 6 | 1 | 0 |
| `headerPanel === 'settings'` | 17570–17881 | 312 | 16 | 4 | 3 |

**Group B — SPENT in 6.4b: the command bar controls, originally 16417–16831, 415 lines.**

| Block | Range | Lines | comp free | sets | module reads |
| --- | --- | ---: | ---: | ---: | ---: |
| symbol dropdown | 16417–16435 | 19 | 4 | 0 | 0 |
| feed dot + 2 `ToolbarDropdown`s + `IndicatorsDropdown` | 16436–16483 | 48 | 20 | 2 | 1 |
| `isAuthenticated &&` controls (replay, templates) | 16484–16576 | 93 | 9 | 1 | 1 |
| `isAuthenticated ? …` layout/account menus | 16580–16831 | 252 | 26 | 3 | 6 |

**Group C — the `<section>` pane grid, 17885–18658, 774 lines, and it is the expensive one.**
**77 component-scope free names** — the widest surface left in the file, wider than anything 6.3
moved — 6 setters and 7 module reads (`CHART_NAVIGATION_ZOOM_FACTOR`, the three
`PRICE_SCALE_*_OPTIONS`, `formatSymbol`, `getIndicatorLegendName`, `getPreviousSessionClose`).
Roughly half its surface is the price-scale settings menu (`scaleSettings*` ×7, the toggles,
`selectPriceScaleMode`, `movePriceScale`) and the pane-stack controls; the other half is the
pointer/touch handler set (`handleMouseDown/Move/Up/Leave`, `handleTouch*`) and the pane row map.
**Six direct calls are `renderXxx` wrappers** (`renderPaneOverlays`, `renderDrawingToolRail`,
`renderWidgetbar`, `renderReplayToolbar`, `renderContentToolDialog`, `renderDrawingTextEditor`)
— those come down as render props exactly as `PaneOverlays` took its five.

The 18-line tail (18659–18676: replay dialogs, the gated indicator editor and Strategy Lab) is a
rider for whichever commit takes Group C. Preserve both dynamic-component guards so neither lazy
chunk downloads for a visitor who never opens it.

**Suggested split, and it is deliberately more aggressive than 6.3's.** Group A's panels are
independent and small enough that the per-commit overhead dominates the work, so batch them by
domain rather than one per commit:

1. **6.4a — Group A, one session, ~4 commits**: indicator-settings + templateSave + save (156
   lines); the three watchlist dialogs (273); symbolSearch + quickSearch + settings (511); auth +
   feature + trade (91). Four coverage stories, four commits.
2. **6.4b — DONE:** Group B landed in three commits and moved `CHART_STYLE_OPTIONS` to the shared
   direct-import module `data/chart-style-options.ts`.
3. **6.4c — Group C plus the tail, its own session.** 77 free names needs the room, and its
   coverage is the best in the file (every chart spec drives the pane grid), so the probe cost is
   low but the prop-interface cost is high.

**Where the remaining type risk sits.** Nothing in Group A or B names a type that has not already
moved. Group C is the one that will want `ChartPaneState` — it reads `displayPanes`, `activePane`
and `getCurrentPriceRange` — so decide early whether to narrow structurally (as 6.3l did with
`{ loading, error, candles }`) or finally move the type. `getLockedPriceRangeForView` is parked on
it and would come along.

### Pre-built survey for 6.3j–6.3l — SPENT, kept only as a worked example

**All three of these landed; the section below is history.** It is worth two minutes anyway,
because front-loading a survey into spare verification time worked — every extent, arrow form and
free-name count below was exact — and because the one thing it got wrong, the module-scope split,
was wrong in a way that generalises (see "What 6.3j–6.3l added", lesson 1).

The whole survey for everything left in 6.3 was run at the end of the 6.3i session, when
verification was already done and the time was free. **Every number below is measured against
the tree, not carried from the 6.3 survey table, and the table is wrong about all three.**
What still needs doing per session is the false-positive pass — grep each candidate's real
occurrences, because template literals and comments inflate every count (6.3h's third axis).

| Closure | Range | Lines | Arrow form | comp free | sets | module reads | of those, move with it |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: |
| `renderWatchlistPage` | 17860–18360 | 501 | `{` → dedent 2 | **37** (table said 54) | 2 | 6 | 4 |
| `renderSelectedDrawingToolbar` | 16431–17845 | 1,415 | `{` → dedent 2 | **25** (table said 43) | 3 | **31** | **17** |
| `renderPaneOverlays` | 18481–18541 | 61 | `{` → dedent 2 | **8** (table said 16) | **0** | 0 | 0 |

**The big surprise is `renderSelectedDrawingToolbar`, and it inverts the handoff's own warning.**
It was billed as the widest component-scope surface in the file. It is not — 25 free names, fewer
than `renderWatchlistPage`. Its bill is **module scope**: 31 declarations, of which **17 have zero
callers left behind** and move into the new module private to it (all 15 `DRAWING_*_OPTIONS` /
`DRAWING_*_GROUPS` / `DRAWING_SETTINGS_TABS` / `DRAWING_COLOR_SWATCHES` catalogs, plus
`getDrawingStatsSelectValue` and `isFibExtendableDrawingTool`). The 14 that stay and come down as
props keep 1–10 callers each: `DRAWING_DEFAULT_COLOR` (6), `DRAWING_DEFAULT_TEXT_COLOR` (3),
`TIMEFRAME_OPTIONS` (6), `createDrawingStatsFromSelectValue` (1), `formatFibLevelValue` (9),
`getFibLevelColor` (2), `hasInlineTextEditor` (1), `isChannelDrawingTool` (5),
`isClassicLineDrawingTool` (1), `isContentDrawingTool` (4), `isFibDrawingTool` (10),
`isTextDrawingTool` (10), `isTwoAnchorDrawingTool` (2), `resizeTableCells` (2). This is 6.3a's
shape at a quarter of the size — the catalogs go first or with it, not as props.

`renderWatchlistPage`'s 6 module reads split 4 / 2: `WbCaretIcon`, `getAssetStatusLabel`,
`getBaseVolumeLabel` and `getSymbolMarketDescription` keep **zero** callers and move in; `SymbolLogo`
(4) and `getSymbolAssetType` (2) stay and come down as props.

**Coverage, mapped to enclosing tests and cross-checked against the pinned failing list.**

- **`renderWatchlistPage` — real green coverage, of one half.** Three green `stock-symbols.spec.ts`
  tests drive the **details widget** (`.wb-details`, which lives at `ChartWorkspace.tsx:18234`,
  inside this closure): `:512` authenticated stock key stats, `:803` crypto spot, `:818` futures
  contract and derivatives. They assert `formatAssetDetailValue`'s output field by field. **Not
  covered:** the watchlist list itself, the "Watchlist ⌄" dropdown, add/advanced/settings icons,
  and both setters — `setWatchlistSectionRenamingId` (section rename) and
  `setWatchlistSymbolDisplay`. Probe those; the setters are also where the dirty-gate signal
  comes from. `stock-symbols.spec.ts:509` looks like a fourth hit and is not one — it asserts the
  signed-out **gate** ("Sign up to use watchlists."), which never renders the page at all.
- **`renderSelectedDrawingToolbar` — mount only, and this is the alerts-page shape again at 23×
  the size.** `indicator-pane-sizes.spec.ts:343` (green) drives
  `getByRole('toolbar', { name: 'Selected drawing actions' })` at six points, but every assertion
  is `toBeVisible` / `toHaveCount(0)` as panes move, collapse, restore and maximize. **No spec
  anywhere touches a single control inside it** — grep `drawing-toolbar-menu`, `Line style`,
  `Line width`, `drawing-settings-dialog`, `Drawing alert`, `Drawing templates` and you get
  nothing. The four `signed-out-auth` hits are all inside tests `:1636` and `:1738`, **both pinned
  failing**, so they are not coverage in this environment. 1,415 lines with a mount assertion over
  them is the largest uncovered surface 6.3 has moved; budget the probe accordingly.
- **`renderPaneOverlays` — inherits whatever covers its five children**, and it is the one closure
  left with `sets: 0`. It still needs the dirty-gate probe once it is a component (6.3h-2 is the
  proof), but it has no setter of its own to fire, so the signal has to come from a child.

**Suggested session split, given the above:** 6.3j alone, then **6.3k and 6.3l together**.
`renderPaneOverlays` is 61 lines, 8 free names, no module reads and no setters, and its only
remaining dependency is `renderSelectedDrawingToolbar` — so once 6.3k lands in the same session it
is a natural rider, as its own commit, and it closes 6.3. Keep them as two commits: the coverage
stories differ (mount-only vs inherited) and a red run has to stay attributable.

### The extraction recipe — follow all six steps

Every one of these caught a real problem. Steps 3 and 5 each caught a defect that `tsc` **and** the
full e2e suite passed.

1. **Survey the block's free variables first.** If it is more than a handful, give it an explicit
   env interface — follow `DrawingSurfacePaintEnv` / `ChartSeriesPaintEnv`, one object destructured
   by the callee. Do not invent a second convention.
2. **Copy the bodies verbatim.** Never retype from memory or "tidy while moving".
3. **Diff each new module against the original before deleting anything** — whitespace collapsed
   (`tr -d ' \n'`), compared per function. This is what caught a `scalePriceRange` body written from
   memory as `Math.max(0.05, x)` when the real line is `clamp(x, 0.05, 20)`. When it flags pure
   formatting noise (trailing commas, grouping parens), settle it by running both through
   `npx prettier --parser typescript` — **do not iterate on the normalizing regex**, that is an hour
   gone and the regex ends up being the thing that is wrong.
4. **Delete with content-anchored edits, never line numbers.** Deleting four ranges by line number
   in one `sed` pass silently orphaned the body of `PriceScaleAppearance` — the range covered
   `interface X {` but not its ten fields. Line numbers also shift between survey and deletion.
5. **Check every removed line has a home:** take the `-` lines out of `git diff -U0`, sort against
   the concatenated new modules, `comm -23`. What is left should only be lines the commit
   deliberately reflows or signatures it deliberately changes.
6. **`tsc`, then `npx eslint` on the component AND the new module**, then unit, then full e2e.
   ESLint found a stale import on the first five extractions (`CHART_AXIS_FONT_FALLBACK`,
   `OscillatorPaneArea`, `getVisibleBarCount`, five at once in `074ee1e`, and
   `getFittedCanvasFontSize` in `4eec761`) — imports whose only users moved out. `tsc` is silent
   about all of them. Treat the lint pass as part of the move, not a follow-up.

   **6.2d was the first clean one, and a clean lint pass is itself a claim worth checking.**
   Nothing went stale there because every import the moved code used still had a caller left
   behind. But "no output" and "did not run" look identical, so confirm the rule can fire before
   believing it: inject an unused import into the module under test, see `no-unused-vars`, then
   revert. That is ten seconds and it is the same discipline as trap 2 — validate the probe.
   (6.3a was clean and canary-checked this way; 6.3b left two behind, 6.3c three, 6.3d-1 one,
   6.3d-2 four, 6.3d-3 one, 6.3e thirteen, 6.3f-1 one, 6.3g-1 seven, 6.3g-2 three, 6.3h-1 six,
   6.3h-2 **twenty**, 6.3j-1 six, 6.3j-2 four and 6.3k **thirteen**, with 6.3f-2, 6.3i-1, 6.3i-2
   and 6.3l clean — so the running score is **nineteen of twenty-six extractions**, and the clean
   ones are the exception. **Compute the prediction, do not guess it**: count each imported name's
   real occurrences outside the removed ranges. Even then treat it as a floor — 6.3k predicted 9
   and found 13, because `Copy`, `Lock`, `Type` and `Unlock` appear as JSX text and string
   literals on surviving lines. It errs low, which is the safe direction.)

   Two mechanical notes that made steps 3–5 cheaper across 6.3, worth reusing verbatim:

   - **Script the deletion against literal block content with a one-occurrence assertion.** A
     dozen lines of Python that reads each extracted block, asserts `src.count(block) == 1`, and
     replaces it is strictly safer than `Edit` for large blocks and impossible to get wrong by
     line number. It also gives you the removed-line total for free, to check against the file's
     before/after count.
   - **Count double-blank runs before and after.** Deleting a block that had a blank line on
     both sides leaves them adjacent, and `git diff` will not flag it because both are context
     lines. `awk 'prev=="" && $0=="" {c++} {prev=$0} END{print c+0}'` on the old and new file
     catches it in one command. It fired on 6.3a.
   - **When the move needs a real substitution, apply it to *both* sides of the byte-diff.**
     6.3b moves the list `key` from the returned element to the component element; normalising
     `key={…}` away on both sides keeps the comparison honest about everything else, instead of
     just declaring the difference acceptable and looking no further.

One BSD-`sed` trap inside step 3: `\b` is **not** a word boundary on macOS `sed`, so a
normalising `s/\bfoo\b/bar/g` silently does nothing and the diff then reports a rename you
already made as a difference. Use `sed -E` with explicit `([^A-Za-z0-9_$])` guards.

### Reusable scripts for one extraction — copy these, do not rewrite them

Five scripts carry a 6.4-style extraction end to end. They were rebuilt from scratch in three
separate sessions before being written down here; each one already encodes a lesson that cost a
round. Run them from `app/procharts/features/chart/components` unless noted. **Use absolute paths
or `cd` in the same command** — a failed `cd` short-circuits `&&` and the write silently never
happens, which is how 6.4a-4 nearly committed a duplicated dialog.

**1. Extract a block and its dedented body.** Locate by content, never by remembered line numbers.

```python
import pathlib, re
S = '<scratchpad>'
lines = pathlib.Path('ChartWorkspace.tsx').read_text().split('\n')
a = next(i for i, l in enumerate(lines, 1) if re.match(r"^ {10}\{headerPanel === 'settings'", l))
b = next(i for i in range(a + 1, len(lines) + 1) if re.match(r'^ {10}\)\}', lines[i-1]))
blk = '\n'.join(lines[a-1:b])
pathlib.Path(f'{S}/blk.txt').write_text(blk)
inner = blk.split('\n')[1:-1]                      # drop the guard line and its `)}`
for l in inner:
    assert not l.strip() or l.startswith(' ' * 8)  # proves the dedent is uniform
pathlib.Path(f'{S}/body.txt').write_text('\n'.join(l[8:] if l.strip() else '' for l in inner))
```

**2. Harvest the free names with the compiler.** This replaces the retired regex survey. Write the
module with the bodies and **no props**, then:

```bash
npx tsc --noEmit -p tsconfig.json 2>&1 | grep "<new-module>" \
  | grep -oE "Cannot find name '[A-Za-z_$][A-Za-z0-9_$]*'" | sed "s/Cannot find name '//;s/'//" | sort -u
```

Then classify each name — import / ChartWorkspace module-scope / component-scope — and run the
callee sweep on the module-scope ones only:

```python
import pathlib, re
src = pathlib.Path('ChartWorkspace.tsx').read_text()
for n in NAMES:
    if re.search(rf'^import .*\b{n}\b|^  {n},$', src, re.M):                       kind = 'IMPORT'
    elif re.search(rf'^(const|function|type|interface) {n}\b', src, re.M):         kind = 'MODULE'
    else:                                                                          kind = 'comp'
    print(f'{n:30s} {kind}')
```

`useState` setters land in neither of the first two patterns and are component-scope — that is
expected, not a miss.

**3. Byte-diff every moved body BEFORE deleting anything.** Note `body + '\n'`, not `body`: the
substring form passes even when `</div>` and `);` were concatenated onto one line, which is exactly
what happened in all three of 6.4a-1's modules and which `tsc` also passed.

```python
comp = lambda t: re.sub(r'[ \n]', '', t)
o = comp('\n'.join(orig[a-1:b]))
body = pathlib.Path(f'{S}/body.txt').read_text()
mod  = pathlib.Path('<new-module>.tsx').read_text()
print('IDENTICAL      ', o == comp(body))
print('once, with NL  ', mod.count(body + '\n') == 1)
print('re-indents back', '\n'.join(('        ' + l) if l.strip() else '' for l in body.split('\n'))
                          == '\n'.join(orig[a-1:b]))
```

**4. Delete with a one-occurrence assertion, then account for every removed line.** The assertion
is what catches stale anchors; the accounting is what catches an aborted script that wrote nothing.

```python
blk = pathlib.Path(f'{S}/blk.txt').read_text()
assert src.count(blk) == 1, src.count(blk)
src = src.replace(blk, WRAPPER)
```

Watch the trailing blank line: `blk + '\n\n'` is right when the block is followed by one, and wrong
when it runs straight into the next declaration — both cases occurred in 6.4a-4. Then, from the
repo root:

```bash
git diff -U0 -- <path> | grep '^-' | grep -v '^---' | sed 's/^-//' | sort > removed.txt
```

and `comm`-style match each removed line against the concatenated new modules on `strip()`ped
content (normalising `export const ` → `const `). What is left should only be signatures the commit
deliberately rewrote. **A suspiciously small removed count means the edit never landed.**

Also compare double-blank runs before and after — `git diff` cannot see them, since both sides are
context lines:

```bash
awk 'prev=="" && $0=="" {c++} {prev=$0} END{print c+0}' <file>
```

**5. Verify prop wiring mechanically.** A missing prop is a compile error; a mis-wired one of the
same type typechecks silently.

```python
want = [m.group(1) for m in re.finditer(r'^  ([A-Za-z_$][\w$]*)[?]?:',
        re.sub(r'/\*.*?\*/', '', re.search(rf'interface {TAG}Props \{{(.*?)\n\}}', mod, re.S).group(1), flags=re.S), re.M)]
m   = re.search(rf'<{TAG}\n(.*?)\n            />', src, re.S)
got = re.findall(r'^\s+([A-Za-z_$][\w$]*)=\{([^}]*)\}\s*$', m.group(1), re.M)
assert len(want) == len(got) and sorted(want) == sorted(n for n, _ in got)
assert not [n for n, v in got if n != v.strip()]        # every prop spelled name={name}
```

**The ESLint prediction** is the plain word-boundary count over everything after the import block —
**do not add string-literal stripping**, which is what made the regex survey unusable:

```python
dead = sorted(n for n in imported
              if not re.search(rf'(?<![\w$.]){re.escape(n)}(?![\w$])', body_after_imports))
```

`dynamic` always appears as a false positive (it is used above the last import line). Treat the
number as a floor and let ESLint be the authority.

**The dirty-gate probe skeleton.** Install the paint counter in `addInitScript` before load —
`drawChart` clears with `setTransform`, never `clearRect`:

```ts
const probe = window as unknown as { __paints?: number };
probe.__paints = 0;
const proto = CanvasRenderingContext2D.prototype;
const original = proto.setTransform;
proto.setTransform = function patched(this: CanvasRenderingContext2D, ...args: unknown[]) {
  probe.__paints = (probe.__paints ?? 0) + 1;
  return (original as (...a: unknown[]) => void).apply(this, args);
} as typeof proto.setTransform;
```

Then: read paints, fire **one setter from inside the moved child**, assert the fastest DOM check
available, read paints again. Close any modal before the pointer sweep — a backdrop over the canvas
gives `pointerDelta = 0` and looks like a broken gate. Assert `paintsAfterX` **before** the pointer
delta, or the severed-gate canary aborts before printing the number that matters. Sever the gate by
replacing `chartDirtyRef.current = true` with a comment, anchoring on the comment **above** it (the
line itself moves every commit). Restore from a `cp` backup, never `git checkout --`, which would
revert your uncommitted extraction.

`app/procharts` is the correct cwd for `npx playwright test` and `npx eslint` — running either from
`tests/e2e` picks up no config and fails with "Cannot navigate to invalid URL" or "No files
matching the pattern".

### Check e2e coverage before you trust a green run

**A green 115/16 does not mean your extraction is verified.** A green workspace-sync test in
`signed-out-auth.spec.ts` switches the chart control to Line, but asserts only the control/menu
state; no green spec asserts the rendered painter output. Grep for `renko`/`kagi`/`baseline`/
`point-figure` and you still get nothing. The nine painters in `a0f78dd` could be broken while the
suite remains at baseline. Grep for what you moved before believing the suite covered it.

The chart *chrome* is the same story: nothing anywhere touches the grid or the crosshair, and the
only assertions that read `priceScaleLabelCount` or the `priceScaleTick*` datasets sit in
`signed-out-auth.spec.ts:698` and `:808` — **both already in the failing 16**, so they are not
coverage in this environment. Watch for that specifically: a spec existing is not the same as a
spec running. Cross-check any spec you are counting on against the pinned failing list below.

**Sometimes the grep finds something better than a gap: code no spec *can* cover.** 6.2d moved
two blocks, and the coverage grep established that one of them never runs.
`getChartVisualLayout` is called exactly once in the component, from `drawChart`, with
`oscillatorIndicators: []` (`ChartWorkspace.tsx:16599`), so `oscillatorPaneAreas` is always
empty and `drawOscillatorPanes` is a loop over nothing. The RSI/MACD panes that
`indicator-pane-sizes.spec.ts` drives in 9 green specs go through the *separate*
`drawIndicatorPane` path (~line 9000) instead. It was moved, not deleted — removing a dead
branch is a behavior change and does not belong in a decomposition commit — but know that
recipe step 3 is the *only* evidence for that block. The rest of 6.2d is genuinely covered by
the default path: `DEFAULT_ACTIVE_INDICATORS` seeds volume + SMA-20 and `showVolumePane`
defaults to `true`, so `drawVolumeBars` and the shared helpers run in every chart spec.

**6.3 added four more coverage findings, and one of them corrected me rather than the code.**

- **Covered, and by a green spec:** `indicator-pane-sizes.spec.ts` really does drive the drawing
  tool rail — it clicks `getByRole('button', { name: 'Trendline drawing tool group' })` and then
  the `Trendline` `menuitemradio` inside `menu[name="Trend line tools"]`, in 9 green specs. So
  `LINE_TOOL_MENU_ENTRIES` and `DrawingMenuEntryItem` are genuinely exercised.
- **Not covered:** the cursor menu and the emoji/icon picker. The only spec that reads
  `data-active-drawing-tool` is `signed-out-auth.spec.ts:1746`, inside the test at `:1738` that is
  already in the failing 16.
- **Not covered, and bigger than it looks:** *no spec creates a text-family drawing at all.* The
  only kinds any spec picks are `Trendline` and `Arrow`, so no text drawing exists during a run
  and the 640-line `getTextDrawingRenderModel` never executes. Grep
  `menuitemradio', { name: '…'` across `tests/e2e` to see the whole set — it is four entries.
- **Not covered, and the clearest case of "a spec existing is not a spec running":** the whole
  880-line indicator settings dialog. Two specs open it and assert a great deal about it —
  `signed-out-auth.spec.ts:1761` walks every built-in indicator's fields and `:1821` drives the
  MACD settings — and **both are in the pinned failing 16**, so neither has ever guarded a green
  run. (Separately, both look up the body with `getByRole('group', { name: '<x> settings' })`, and
  no element in the dialog carries that role or name; scope to `.indicator-settings-dialog`
  instead. That is a second reason they would not pass as written.)

**6.3h is the one where the grep corrected this file rather than the code, so treat the findings
above as dated.** Two surfaces were recorded as uncovered from 6.3b onward: the cursor menu and the
emoji/icon picker. The picker's gap is real and still is — nothing anywhere touches `icon-tool*`,
emoji, stickers or the Icons rail button. **The cursor menu's is not.**
`signed-out-auth.spec.ts:1311` clicks `Cursor tool, Cross`, opens `menu[name="Cursors"]`, picks the
`Arrow` `menuitemradio` and asserts both the relabelled main button and `data-cursor-tool=arrow` on
the canvas — and its test at **`:1262` is not in the failing 16**, so it is green. That one spec
covers `handleCursorMainButtonClick`, the cursor flyout, `CursorMenuEntryItem` and
`selectCursorTool` in a single pass. The rail's line-tools path is likewise green via
`indicator-pane-sizes.spec.ts:333`/`:356`. Everything else on the rail — the other six group
buttons, Measure, the rail's own zoom (`signed-out-auth.spec.ts:468`/`:528` drive the
*pane-stack* navigation controls' `Zoom in`, a different button), the magnet control and the
long-press toggle — had none. **Re-run the grep on the surface you are about to move even when this
file already records an answer for it.**

**6.3j–6.3l add three more, and the shape repeats: half-covered, mount-only, inherited.**
`renderWatchlistPage` was covered *on one half only* — three green `stock-symbols.spec.ts` tests
(`:512`, `:803`, `:818`) read `.wb-details` field by field, while the list, the two menus and both
setters had nothing. `renderSelectedDrawingToolbar` was **mount-only at 1,415 lines**:
`indicator-pane-sizes.spec.ts:343` asserts the toolbar appears and disappears across six pane
operations and never clicks a control inside it — the alerts-page shape at twenty times the size.
`renderPaneOverlays` inherits green coverage of its mount through the legends and the toolbar, but
its three state panels and the zoom marquee had none: the only two specs mentioning "Loading
market data" assert its **absence**, which is the sharpest reminder that a grep hit is not
coverage. `stock-symbols.spec.ts:509` looks like a fourth watchlist hit and is not one — it
asserts the signed-out gate, which never renders the page at all.

**6.3i adds the other half of that lesson: a hit is the start of the coverage question, not the
end.** `.wb-page-alerts` returns exactly one hit, `signed-out-auth.spec.ts:1326`, and its test at
`:1262` is green — so the alerts page really does render in a green run. It covers the **mount and
nothing else**: no spec drives the Alerts/Log segmented control, either toolbar, the empty-state
copy or the Create alert button, and the segmented control is the block's only setter, i.e. the
whole reason the step needed a probe. Ask what the spec *does* with the surface, not whether the
selector appears. The content tool dialog was the clean-gap case beside it — `content-tool`,
`Add image`, `Add post`, `Add idea`, `Idea title` and `Link to an X post` return nothing anywhere.

**6.3g is the sharpest illustration that the answer varies *within* a group.** The replay
toolbar is covered by six green `bar-replay.spec.ts` specs — `.replay-bar`, the start-point menu
through to `First available date`, Play/Pause/Forward and their `hasStartPoint` disabled states,
the 9-item speed menu, the interval menu's `TIMEFRAME_OPTIONS` descriptions, jump-to-real-time
and close. The replay **date picker**, 145 lines sitting right beside it, is covered by nothing:
no spec picks the `Date` start-point mode, so `replayDateDraft` never becomes non-null. Only the
leave dialog's visible-state and Leave button are covered — not Stay, the backdrop, or the save
checkbox. That split is what put the group in two commits.

**6.3f is the other counterexample, and it is why you run the grep rather than assuming.** The legend
group is the best-covered surface 6.3 has touched. `stock-symbols.spec.ts:424` asserts
`getByLabel('BTC/USDT 1D OHLC legend pane 1')` and `.chart-brand-badge`, and reads
`.indicator-legend-overlay-price`'s box at `:492`; `bar-replay.spec.ts:124` reads the legend text
through a replay; `dismiss-layer.spec.ts:52` right-clicks the legend and asserts
`[data-legend-context-menu]`; `indicator-pane-sizes.spec.ts:302` hovers an RSI legend row and
clicks Hide then Show. All four are green. Only two surfaces had no green coverage — the
`.indicator-more-panel` menu and the context menu's individual *items* (the dismiss-layer spec
opens the menu and Escapes it, but never clicks a toggle) — and both were closed with a throwaway
probe.

Both gaps were closed with throwaway specs (deleted) that place the thing by hand and assert
something that cannot pass on a blank page: 6 cursor rows with exact labels and a working
favorite star; >1,500 emoji cells with a `""` → `"emoji"` transition on
`data-active-drawing-tool`; and for the text editor, a box larger than 100 × 10 px (a zero-size
textarea still satisfies `toBeVisible`) plus a rise in non-background plot pixels after commit.

Two traps found building them, both cheap to re-hit:

- **The cursor menu's favorite star is hover-revealed.** A direct `star.click()` hangs on
  "element is not visible" for 30 s and reads exactly like a broken component. Hover the
  `.cursor-menu-item` row first.
- **A failing probe is not automatically a bug.** The text-editor probe first asserted that
  Escape keeps the drawing; it failed, and the *code* was right —
  `closeDrawingTextEditor` discards an empty Text drawing on commit, matching TradingView
  (`ChartWorkspace.tsx:11756`). Read the code the assertion contradicts before changing the code.

A throwaway probe drives every style through the Chart type menu
(`#chartStyle-menu [data-menu-value="<style>"]`, trigger
`getByRole('button', { name: 'Chart type', exact: true })`) and hashes `canvas.chart-canvas` via
`getImageData` + FNV-1a. Two validity gates, or it lies in the reassuring direction: assert each
style paints >5,000 non-background pixels (a blank canvas hashes to a perfectly stable value, so the
hash alone reports "identical" for a chart drawing nothing), and assert the hashes do not collapse
to one (that is what a broken switch, or a painter that silently no-ops, looks like).

**Know what this probe can and cannot do before you spend a session on it.** It reliably proves,
within one tree, that every style still renders and that the styles differ from one another. It
**cannot** currently prove cross-tree pixel equality, and the earlier claim here that "all 14 came
back pixel-identical" for `a0f78dd` was luck. Rebuilt for the candle painters and run eight times,
the signature is **not reproducible run-to-run on an unchanged tree**. Established the hard way, in
`074ee1e`:

- Hash the **plot region only**, never the whole canvas — the price-axis gutter carries a live label
  that changes every run, and it manufactured 16 false differences.
- The chart settles ~4.5 s after load (`painted` 121527 → 66388); anything sampled earlier is noise.
- The mock **must honour `endTime`**, because the chart backfills history by paging it backwards.
  Answering every page with the same fixture makes the series length depend on how many pages
  landed first. Fixing just this took run-to-run agreement from 12/21 to 18/21.
- What remains is not fixable by waiting: after a switch the plot holds one signature for ~12 s,
  then **flips to a second with identical `painted`**. Freezing `Date.now` does not stop it, nor
  does a fresh page load per style (11/20). Across five runs each style takes 2–5 distinct values,
  and untouched controls (`point-figure`, `line`, `kagi`, `line-break`) disagree with themselves as
  often as the moved painters. **A hash difference is therefore not evidence of a defect** — always
  include untouched controls and check whether they differ too before believing anything.

So the load-bearing proof that a painter move is lossless is recipe **step 3** (byte-identical
bodies) plus **step 5** (removed-line accounting), not the pixel probe. Fix the ~12 s two-state flip
first if you want real pixel parity.

**But the flip is specific to the post-style-switch path — the idle plot is reproducible.** 6.2c's
probe never touches the Chart type menu, and its per-column FNV signatures came back **identical
across three consecutive runs**, with **zero** columns drifting over a 700 ms idle gap (measured as
a control inside the spec, before reading anything into a difference). So for anything that is not
a style painter you can assert real pixel facts: that probe pinned 63,543 non-background plot
pixels, 28 rule rows at the left plot edge (no candle reaches that far left, so only full-width
rules land there), `priceScaleLabelCount >= 1`, and 589 of 1,070 columns changing when the pointer
enters the plot — which is how grid, label stack and crosshair got verified despite having **zero**
spec coverage. Read the plot region via the pane cell's `--chart-plot-left` and
`canvas.dataset.priceScaleWidth`, and keep the idle-drift control: without it a difference means
nothing.

## Start here

```bash
cd app/procharts && npx playwright test
```

**Expect 115–116 passed / 15–16 failed** (it was 114/15 before `tests/e2e/dismiss-layer.spec.ts`
added two passing specs; 6.3g measured 116/15 on both of its commits). Those failures are the baseline, not a problem to fix — they need a local Supabase
at `127.0.0.1:8000`, and you can confirm that from `ECONNREFUSED 127.0.0.1:8000` in the webServer
log.

**The failing count drifts by one between runs.** A clean checkout measured 113/16 twice in this
environment, and a later run of the same tree gave 116/15, as did 6.3e's — one of the auth-gated
specs is borderline (6.3e pinned it: `signed-out-auth.spec.ts:1336`, which calls
`signInAsTestUser`), which is also why the earlier handoff recorded 15. `strategy-lab.spec.ts:152` and `:240`
fail reproducibly because they expect a signed-out visitor to open the Strategy Lab, which the rail
now gates behind an account (gating predates this pass — it comes from `1f03a45`). **Always diff the
spec names, never the count:**

```bash
git stash push -u -- app/procharts   # measure the baseline
npx playwright test                   # compare spec names
git stash pop
```

**The 16 are pinned by name, so you usually do not need to re-measure the baseline at all** — just
check your failing list is exactly this one (verified unchanged again at 6.2d, alongside 304
`ECONNREFUSED 127.0.0.1:8000`):

- `custom-indicators.spec.ts` — `:188`, `:313`
- `signed-out-auth.spec.ts` — `:698`, `:808`, `:1249`, `:1336`, `:1401`, `:1478`, `:1508`, `:1636`,
  `:1697`, `:1738`, `:1761`, `:1821` (12)
- `strategy-lab.spec.ts` — `:152`, `:240`

```bash
grep -E "^\s+[0-9]+\) \[chromium\]" <log> \
  | grep -oE "tests/e2e/[a-z-]+\.spec\.ts:[0-9]+:[0-9]+" | sort -u
```

## Eight traps that will cost you an hour each

1. **Never edit files or run `next build` while the e2e suite runs.** The e2e server, the dev
   server and a build all share one `.next`. Doing so produced 9 phantom failures with blank pages
   and `ENOENT … app-paths-manifest.json`. A clean re-run gave 17/17.
2. **Validate a probe before believing it.** An idle-repaint measurement that hooked `clearRect`
   reported a satisfying `0 paints` — `drawChart` never calls `clearRect`; it clears via
   `setTransform` + `fillRect`. The number was meaningless in both directions.
3. **The in-app browser pane renders offscreen**, so `requestAnimationFrame` is throttled to zero
   there and any frame-rate measurement reads 0. Use Playwright (`document.visibilityState` is
   `visible`) for anything timing-related; the pane is fine for screenshots.
4. **A green e2e run is not proof your change was exercised.** Grep the specs for the feature you
   touched first — see "Check e2e coverage" above. The suite has a total blind spot on chart styles.
5. **`.next` holds stale `next dev` output between sessions** (746 MB at one session's start).
   `rm -rf .next` before any measurement or build, not just before a bundle build.
6. **A red CI on your merge is not necessarily yours — check whether your diff even touches that
   tree before debugging it.** `074ee1e` merged red on
   `services/market-data/tests/backfill.test.mts`, a suite the perf pass never touches. The test
   compares a hardcoded fixture (`to = 2026-08-07`, start `to - 20d`) against a moving `Date.now()`:
   `clampStockHistoryStart` floors Yahoo 1m requests at `now - 30d + 6h`, and that floor overtook
   the fixture at **2026-08-17T05:59Z**, about two hours before the push. Merges #187–#191 were
   green only because the clock had not crossed yet. Fixed in `bf2d9a6` by giving `backfillSeries`
   an injectable `now`; the suite is now verified clock-independent from today to +10 years. The
   general lesson is the diagnostic order: `git diff --name-only origin/main...HEAD` first, then
   reproduce on pristine `origin/main`, and only then look at your own change. Freezing the clock
   with a `--import` preload that overrides `Date.now` bisects this class of failure in minutes.

7. **Restoring a probe canary with `git checkout -- <file>` reverts it to HEAD, not to your
   working tree.** On the second commit of a two-commit session that throws away the extraction
   you have not committed yet, and **nothing downstream complains**: the new module is untracked
   and still compiles, so `tsc` passes, ESLint passes, and a full 116/15 e2e comes back green
   having never executed the change. Only `git status` before the commit catches it. Back the file
   up with `cp` and restore from that. Cost 6.3g a whole verification round.

8. **A canary that does not land, or lands without being observable, reads exactly like a canary
   that passed** — the probe then runs on an effectively unmodified tree and goes green. **Seven
   variants are now on record**, three found in the 6.3j–6.3l session and one more in 6.4a: an anchor that
   matched **zero** times (wrapped-comment text, or **pre-move indentation** — moved bodies are
   dedented by two, so anchors copied from the original file are wrong by construction), an anchor
   that matched **twice**, a rename that leaves the old name as a **substring** of the new one
   (`getByRole(..., { name })` matches by substring unless `exact: true`), a class **added** to a
   class list (`.wb-row` still matches `"wb-row wb-row-canary"`), an edit that changes nothing the
   failing assertion can see, and an edit that breaks the probe's **setup** so it aborts before the
   assertion. The seventh, from 6.4a, is the **partial canary**: renaming the settings dialog's
   container `role="tablist"` left every button's own `role="tab"` intact, so `getByRole('tab')`
   never noticed and only **2 of 8** specs went red. That reads like a success if you only skim the
   summary line — **a partial canary is a failed canary**; retarget at whatever every spec goes
   through (there, the dialog's own accessible name, which took all 8). Defences, all cheap:
   `assert count == 1` on every anchored edit, `grep -c` the marker after applying, rename to
   something disjoint, restore from a `cp` backup, require **every** spec that touches the surface
   to go red, and check `git status` before committing.

## The one invariant you must not break

`ChartWorkspace`'s render loop is now **dirty-gated** — see `ARCHITECTURE.md` §"Chart Render Loop
Contract". Three things mark it dirty: any React render, any pointer move, and a 4Hz countdown
tick. **A repaint driven by a timer or stream that touches no state will simply not happen** unless
it calls `markChartDirty()`. This matters most in phase 6, where moving state into hooks could
quietly sever the "any render marks dirty" catch-all.

## How much is left — measured on `92832a4`, not estimated from memory

**6.3 is closed. Zero `renderXxx` closures remain inline**; reproduce that with the scan in
"Measuring" below, which now prints four entries over its 25-line threshold —
`renderSelectedDrawingToolbar` 45, `renderWatchlistPage` 43, `renderDrawingToolRail` 37 and
`renderIndicatorLegend` 31 — **all four thin prop-binding wrappers**, over the line on prop count
alone. That is the shape every 6.3 step leaves behind, and it is deliberate: the call sites never
change.

**Two steps remain:**

- **6.4 — the final JSX return. Groups A and B are done**; only **Group C's 774-line pane grid plus
  the 18-line tail** remains. See “Pre-built survey for 6.4”; its recorded line numbers predate
  the completed groups by −1,386, so use content anchors. Budget **one dedicated session**.
- **6.5 — the hook surface: 108 `useState`, 80 `useRef`, 56 `useEffect`.** This is the one step
  where the dirty-gate invariant is the *whole* risk rather than a side concern — moving state
  into a custom hook is fine (the workspace still re-renders), but moving it into a child
  component is the failure the probe exists to catch. Budget 2–3 sessions, and re-read "The one
  invariant you must not break" at the start of each.

**Total remaining: roughly 3–4 sessions — 1 for 6.4c and 2–3 for 6.5.** The twelve 6.3 sessions moved 1,029 / 819 / 435 / 899 /
420 / 343 / 476 / 138 / 618 / 1,467 / 46 net lines; do not extrapolate that linearly in either
direction. 6.3k is the counterexample in both: at 1,467 net lines it is the largest single step of
the phase, and it was one of the *cheapest* per line, because 6.3a and 6.3c had already moved
every type its props needed. Front-loading the shared vocabulary is what makes late steps fast.

**A session's fixed cost is ~25 minutes of verification**: one to two full e2e runs at ~7.5 min
each, plus unit and the probes. That is the floor regardless of how much code moves, so prefer
fewer, larger sessions over many small ones — but never batch work whose coverage stories differ
into one **commit**, because then a red run cannot be attributed. That is a constraint on commits,
not sessions: 6.3f through 6.3j each landed two commits in one session, and 6.3k + 6.3l landed two
more in a third.

**On running the full e2e once per session instead of once per commit:** the 6.3j–6.3l session ran
it four times (once per extraction commit) and all four came back 116/15 with identical names.
Every session from 6.3a to 6.3l has come back at baseline, so the expected value still favours one
run per session — but if you take it, still run `tsc` + ESLint + unit after *each* commit, since
those are seconds and they are what have actually caught things.


## What is left, in priority order

**Phase 6** — decompose `ChartWorkspace.tsx` (now **17,293 lines**, 108 `useState` at the last
survey, one JSX return). Leaf-first, one module per commit, full e2e once per session. The per-session breakdown and the
remaining line counts are in "How much is left" above; the landed extractions are in "Where phase 6
is". Note that the compiler is a known-safe replacement for phase 4's hand-placed memoization if
this step ever strips it out.

**`drawChart` is done as of 6.2d, and 6.3 is closed as of `19ac858` — 22 of 22 closures.** The
extraction shape that held throughout, and that 6.4 and 6.5 must keep, is: **state stays in
`ChartWorkspace`, setters come down as props, no child owns `useState`**. Pin it with the
dirty-gate probe in `todo.md` on every step that touches state, and keep the `paintsAfterX` window
under a 4 Hz countdown tick or the severed reading floors at 1 and looks healthy.

**Still open — a product call, not perf work:** backtester poll amplification (`run?.completed` in
the results/trades effect deps). Dropping it cuts request volume ~3× but stops results streaming in
during an active run.

**Closed, do not reopen as a bug:** the shared `procharting.proscript.source.v1` key is intended
behavior, confirmed by the owner. It is a deliberate Strategy Lab → backtester hand-off, not the
collision the plan called it. Do not split it.

**Security follow-up** (the two audit findings are fixed, but only halfway by design):
`lib/backtester-auth.ts` gives the run-scoped routes *authentication*, not authorization — nothing
records who owns a run, so a run id is still a capability among account holders, and the export
*download* is a browser navigation that cannot carry the header. Both want the same fix: a run → user
record written at create time plus a short-lived signed export URL.

## Do not redo these

Tried and reverted because measurement disagreed with the rule — reasoning in `todo.md`:
- `loading.tsx` shells on `/`, `/scanner`, `/backtester` → broke 11 chart specs via hydration
  timing. These routes fetch no server data, so the Suspense boundary buys nothing.
- Lazy `UniverseSelectorDialog` → made a baseline-green spec flaky (dialog arrives a tick late).
- `React.cache` on `getActiveAdminCredentials` → it is reached from the password-**write** route;
  stale auth state is not worth one small file read.
- `content-visibility: auto` on the scanner rows → **accepted and inert.** CSS containment does not
  apply to internal table boxes, so on a `display: table-row` it does nothing. Verified directly: a
  row 3,000px out of view still laid out every cell, cell area identical to the on-screen row.
- `useDeferredValue` in `UniverseSelectorDialog` → nothing to defer. Its search fires a debounced
  network fetch and renders ≤50 server-returned rows.
- **React Compiler** (phase 5) → correctness-safe, identical e2e spec list, but level with phase 4's
  explicit memoization on both hot surfaces while adding `/page` +7 KB and +15% build CPU. Full
  table in `todo.md`. Do not re-enable it expecting a win *unless* phase 6 removes the hand-placed
  memoization first.
- **`{ v, data }` localStorage envelope** → rejected. The bare-array shape of
  `procharting.chartLayouts` / `procharting.drawings` is a contract with **six** e2e specs that read
  and write those keys directly, four of them green, and the payload is the user's saved workspaces.
  Landed the part that mattered instead: a `schemaVersion` counter replacing the per-migration
  boolean flags.

Also worth knowing: **render count is the wrong metric for `useDeferredValue`.** Deferring *raises*
the pass count (56–60 → 68–70 for an 11-key burst) while cutting main-thread busy time ~20×.
Counting renders would have read the symbol-search change as a regression. Measure time.

### Generated emoji/icon picker split (closed)

The generated picker-data finding is no longer open. The safe boundary turned
out to be four generated modules, not a dynamic import by itself:

- `emoji-data.ts` is the 1,259-byte synchronous Twemoji helper/default-id module;
  `emoji-picker-data.ts` owns the ordered 1,898-entry picker catalog.
- `icon-data.ts` is the 33,694-byte synchronous token/SVG/76-glyph lookup needed
  by saved drawings; `icon-picker-data.ts` reconstructs the six picker categories
  from that lookup and owns 30 stickers, without duplicating SVG strings.
- `ChartWorkspace` imports only the two default ids and declares
  `IconToolMenu` through a direct literal `next/dynamic` call. The existing
  `activeDrawingMenu === 'icon-tools'` guard is unchanged, and the menu alone
  imports the picker catalogs.

Do not judge this by the four generated source files' combined 107,500 bytes;
the relevant synchronous path fell from 105,300 to **34,953 bytes**. A clean
build put **1,314,793** JS bytes on `/page`, down 80,718, and cut the largest
initial chunk from 782,222 to **701,480 bytes**. The lazy picker chunk is
**82,540 raw / 19,558 gzip / 15,623 Brotli bytes** and absent from the initial
manifest. The 33,694-byte icon lookup honestly stays initial because
`text-drawing-model.ts` must paint historical `icon:<id>` drawings before the
picker opens.

The throwaway production probe is worth copying for future lazy boundaries: it
seeded one emoji and one vector icon in `procharting.drawings`, hooked canvas
`drawImage`, and required both to paint before any picker-chunk request. It then
asserted 1,898 / 30 / 76 cells, category scroll/reset, selection, one-request
caching, and no browser errors. A one-name production catalog canary made the
deep-equivalence verifier fail and byte-exact restoration returned it green.
Headed Chromium with `--auto-open-devtools-for-tabs` exposed a real
`devtools://.../devtools_app.html` target and reproduced the same contract.

The final performance-pass decision, `EmojiGlyphCell`, closed without a code
change. The fixed production workload opened/reopened the picker, required all
1,898 cells and switched active panes five times. Initial untouched,
memo/latest-ref candidate and byte-restored untouched `ScriptDuration` medians
were **147.485**, **144.398** and **153.286 ms**; the combined untouched median
was **148.893 ms**, so the candidate saved only **4.495 ms / 3.02%**. The first
comparison saved just **3.087 ms / 2.09%**, and candidate half medians
(**128.475 / 145.425 ms**) showed why one favorable early batch was not enough.
Supporting layout medians were **22.666 / 22.666 / 22.710 ms**. A wrong 1,899
cell expectation and a four-switch workload both failed at their named gates;
the restored probe passed all ten samples with no page or console errors.
The exact two-file candidate patch was 9 insertions / 5 deletions with SHA-256
`0093904c…`; a focused production proof created the callback on pane one, then
activated pane two and selected an emoji. Its disposable internal probe directly
observed `drawingDragRef.current.paneIndex === 1`; a separate placement check
persisted the emoji at `paneIndex: 1`.
`ChartWorkspace.tsx` and `drawing-tool-menu-items.tsx` returned to SHA-256
`9ceb7ba3…` and `d6fa96c8…`, with an empty application diff. The Vercel
performance pass is complete; do not reopen this memo candidate.

Audited and genuinely clean — do not "fix": `rerender-no-inline-components`,
`rerender-lazy-state-init` (chart), `rendering-conditional-render`, `js-tosorted-immutable`,
`bundle-analyzable-paths`, `async-cheap-condition-before-await`, `server-serialization`,
`server-no-shared-module-state`. `lucide-react` is already covered by Next's built-in
`optimizePackageImports`. Touch handling is correct by design via `touch-action: none`.

## Measuring

**Re-measure what is left before planning a session** — the "How much is left" table is a snapshot
and every commit moves it. This prints each `renderXxx` closure still inline, largest first:

```bash
cd app/procharts/features/chart/components && python3 -c "
import re, pathlib
lines = pathlib.Path('ChartWorkspace.tsx').read_text().split('\n')
starts = [(i, m.group(1)) for i, l in enumerate(lines) if (m := re.match(r'  const (render[A-Z]\w*) = \(', l))]
rows = []
for k, (i, name) in enumerate(starts):
    limit = starts[k+1][0] if k+1 < len(starts) else len(lines)
    j = i + 1
    while j < limit and lines[j] not in ('  };', '  );'): j += 1
    rows.append((j - i + 1, name))
inline = [r for r in rows if r[0] > 25]
for n, nm in sorted(inline, reverse=True): print(f'{n:6d}  {nm}')
print(f'{sum(n for n,_ in inline):6d}  TOTAL inline ({len(inline)} closures); {len(rows)-len(inline)} are thin wrappers')
"
```

A closure under ~25 lines is already a thin prop-binding wrapper around an extracted component, not
work remaining — that is the shape every 6.3 step leaves behind, and it is deliberate: the call
sites never change.

```bash
cd app/procharts
node scripts/report-route-bytes.mjs --save .perf-baseline.json   # after a build
node scripts/report-route-bytes.mjs --against .perf-baseline.json
```

Current clean build: `/page` **1,314,793 bytes**, largest initial chunk
**701,480 bytes**, plus one non-initial **82,540-byte** picker chunk. The
generated picker split and the measured `EmojiGlyphCell` no-change decision are
both closed; there is no remaining interaction candidate in this pass.

**`rm -rf .next` before you build to measure.** The e2e run leaves that directory full of `next dev`
output, and a production build on top of it reports dev-sized chunks — `/page` came back as 17 MB
with a 9.8 MB largest chunk, which is not a regression, just a dirty manifest.

### Measuring a re-render or interaction change

Bundle bytes are the easy half. For anything about render cost, this is the loop phase 4 used — it
takes about ten minutes and it is what stopped two plan items from landing as no-ops:

1. **Add a temporary probe** at the top of the component under test, and delete it before committing:
   ```ts
   if (typeof window !== 'undefined') {
     const probe = window as unknown as { __renders?: number };
     probe.__renders = (probe.__renders ?? 0) + 1;
   }
   ```
2. **Write a throwaway spec at `tests/e2e/zz-temp-*.spec.ts`.** Putting it in the repo (not the
   scratchpad) is what lets it reuse `playwright.config.ts` and `./support/session`'s
   `signInAsTestUser`, which mints a GoTrue session into localStorage — needed for anything behind
   `AuthGate`. Mock `**/api/**` with `route.fulfill` so the numbers are deterministic. Run it alone:
   `npx playwright test tests/e2e/zz-temp-thing.spec.ts`. Delete it before committing.
3. **Measure main-thread time, not render count** — but **not with `longtask` any more.** That is
   what phase 4 used and it is now blind on this app: it only reports tasks over 50 ms, and phase 4
   already broke these bursts into many small tasks, so it returns a flat `entries=1, 65 ms` in
   every condition and is really measuring page load. Use CDP instead, which sees all script time:
   ```ts
   const cdp = await page.context().newCDPSession(page);
   await cdp.send('Performance.enable');
   const read = async () => {
     const { metrics } = await cdp.send('Performance.getMetrics');
     return metrics.find((m) => m.name === 'ScriptDuration')?.value ?? 0;
   };
   ```
   See the `useDeferredValue` note above for why the render count alone points the wrong way.
4. **Get the baseline from the same harness**, not from memory:
   `git stash push -- <file>`, re-add the probe to the stashed version, run, then
   `git checkout -- <file> && git stash pop`.
5. **Verify the mechanism, don't infer it.** `content-visibility` looked like it worked — zero
   column drift — until a probe checked whether off-screen cells still had client rects. They did.
   A CSS property that is silently inert reports exactly the same numbers as one that helps.
6. **Put the validity check inside the probe, as an assertion.** Phase 5 killed two more dead
   probes this way: a chart measurement that mocked `**/api/**` to `[]` had no candles to draw and
   reported a confident `5 ms`, caught only by asserting `paints > 0` (hooking `setTransform`, the
   call `drawChart` actually clears with); and a symbol-search probe reported `options=0` because the
   result list never rendered. Both looked like good news. Assert that the burst moved something —
   input value, rendered row count, paint count — in the same spec that reports the timing.

For pure-computation changes, a `tsx` benchmark at the repo root is enough (build a synthetic candle
array, run N passes, print `msPerPass`, stash/compare, delete the file).

Phase 4 is CPU and network work, so the bundle is flat by design: `/scanner` and `/backtester` moved
+2 KB. Everything phase 4 claims was measured with a temporary probe that was removed before the
commit; the numbers and the method are in each commit message and in `todo.md`.
