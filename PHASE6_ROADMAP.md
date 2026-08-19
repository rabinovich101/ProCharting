# Phase 6 and performance-pass closeout roadmap

Last verified: **2026-08-19** on `codex/backtester-python`.

This is the repository-owned master roadmap for **all work that remains** after
`ChartWorkspace` phase 6.5a. It exists so a fresh session does not have to infer
the finish line from historical notes.

## Which document is authoritative

Use the documents in this order:

1. `NEXT_SESSION.md` — the one exact implementation boundary and prompt that may
   be pasted now.
2. This roadmap — the complete remaining queue, ordering, estimates and deferred
   decisions.
3. `ARCHITECTURE.md` — the behavior and ownership contracts that every extraction
   must preserve.
4. `HANDOFF-perf-pass.md` — historical evidence, traps and reusable extraction
   scripts. Its older state stamps and estimates are history, not the current
   launch instructions.
5. `todo.md` — the execution log. Add the session's detailed checkbox plan and a
   Review section there before application edits.

When two documents disagree about what starts next, `NEXT_SESSION.md` wins. Do
not implement a provisional later milestone directly from this roadmap. The
session that closes the current milestone must measure the remaining tree and
rewrite `NEXT_SESSION.md` with the next exact inventory.

## Verified baseline

- Repository: `/Users/olegrabinovich/Documents/ooo/ProCharting`
- Branch: `codex/backtester-python`
- Required ancestry baseline: `3645cae` (`refactor(chart): extract chart stage
pane grid`); phase 6.5a was completed on top of synchronized roadmap commit
  `17d85d6`.
- `ChartWorkspace.tsx`: **16,214 lines**, down from **27,329** at the start of
  phase 6.
- Remaining inline parent hook surface: **104 `useState`, 76 `useRef`, 53
  `useEffect`**.
- Closed and not to be reopened: phase 6.3 (22/22 render closures), 6.4a (header
  dialog stack), 6.4b (command-bar controls), and 6.4c (chart-stage pane grid and
  lazy tail), and 6.5a (price-scale settings-menu controller).
- Immediate work: **6.5b only**, the widget-bar resize controller in
  `NEXT_SESSION.md`.
- The 6.5a full Playwright comparison was **116 passed / 15 failed** with exactly
  the pinned names; the optional `signed-out-auth.spec.ts:1336` flake passed.
  Future runs must still compare names rather than accepting a count.

The chart dirty gate is the central phase-6 invariant. State may move into a
custom hook only while that hook executes inside `ChartWorkspaceContent`, so its
setters still schedule the parent render that marks the chart dirty. Moving the
state into `ChartStage` or another child is a behavior change and is forbidden.

## What “finished” means

There are three different finish lines:

1. **Phase 6 finished:** the remaining cohesive hook/controller seams have been
   extracted or deliberately left in the workspace with a documented reason;
   state ownership and the dirty-render contract remain intact.
2. **Vercel performance pass finished:** phase 6 is finished, the generated
   emoji/icon data split is closed, and the measured `EmojiGlyphCell` candidate
   is either landed or closed with evidence.
3. **All audit follow-ups finished:** the performance pass is finished and the
   separately approved product/security work is also complete. Product and
   security work must not be smuggled into phase-6 commits.

The raw hook count is a baseline, not a mandate to reach zero. A custom hook that
simply recreates a 16,000-line component behind one enormous return object is not
decomposition. Extract only a cohesive owner with a smaller, testable contract.

## Ordered implementation queue

### 1. Phase 6.5a — price-scale settings menu (complete)

One dedicated session. Move exactly:

- 4 states: `scaleSettingsPaneIndex`, `scaleSettingsSubmenu`,
  `scaleSettingsMenuPlacement`, `scaleSettingsSubmenuPlacement`;
- 4 refs: `scaleSettingsTriggerRefs`, `scaleSettingsMenuRefs`,
  `scaleSettingsSubmenuMenuRefs`, `scaleSettingsSubmenuTriggerRefs`;
- 5 handlers: `closeScaleSettingsMenu`, `closeScaleSettingsSubmenu`,
  `openScaleSettingsSubmenu`, `handleScaleSettingsMenuKeyDown`,
  `handleScaleSettingsSubmenuKeyDown`;
- one popup `useDismissLayer` registration;
- three focus/positioning effects.

`usePriceScaleSettingsMenuController` now owns that exact 4/4/5/1/3 inventory
and remains directly invoked by `ChartWorkspaceContent`. Its sole input is the
latest pane ref narrowed to `priceScaleAppearance.position`, and it returns all
17 pre-existing bindings by their original names. `ChartStage` is unchanged.
Mechanical reconstruction, TypeScript, touched-file ESLint plus canary, all 15
unit groups, focused Playwright, the focus canary, the causal dirty-gate proof,
the full failure-name comparison and headed Chromium/DevTools all passed. No
second hook group was included.

### 2. Phase 6.5b — widget-bar resize controller (ready now)

One dedicated session. Extract exactly one
`useWidgetbarResizeController()` hook under `features/chart/lib/`, invoked
directly by `ChartWorkspaceContent`. Move exactly:

- 2 states: `watchlistSplit` and `widgetbarWidth`;
- 1 ref: `widgetbarPagesRef`;
- 2 handlers: `handleWidgetbarResizeDrag` and
  `handleWatchlistSplitDrag`;
- zero dismiss-layer registrations, effects or external inputs; and
- exactly 5 returned bindings: both state values, the shared ref and both
  handlers. Do not return either setter.

The two handlers exclusively own the setters and measure the same `.wb-pages`
element, making this the smallest cohesive post-6.5a controller. Preserve the
302/0.5 initial values, 204–520 rounded width clamp, 0.15–0.85 split clamp,
pointer-down bounds capture, `preventDefault()`, and exact `window`
pointermove/pointerup registration and cleanup. Preserve identity wiring into
`WatchlistPage` and `Widgetbar`.

Everything else remains out of scope: watchlist data, quotes, lists, menus,
settings, dialogs, auth, localStorage, polling and effects; widget-bar store
selectors, tabs and Strategy Lab; JSX, prop interfaces, CSS, dismiss layers,
`ChartStage`, pointer-cancel/capture changes, persistence, memoization and any
second hook group. The complete extraction and test recipe is authoritative in
`NEXT_SESSION.md`.

### 3. Phase 6.5c — remaining honest hook seam (rolling scope)

Budget **zero or one session after 6.5b**. Its scope is intentionally not frozen
before 6.5b changes the dependency surface. At the end of 6.5b, use CodeGraph
first and refresh the hook inventory before deciding whether one more honest
boundary exists or phase 6 should close.

The current structural survey found these ownership domains:

- watchlist/widget-bar state, resize handlers and quote/detail effects;
- replay state, playback clock, sub-bar fetch/prefetch and cache cleanup;
- symbol-search catalogs, deferred query, remote search and focus management;
- drawing/icon-picker state, rail zoom, drawing persistence and editor refs;
- indicator settings, pane sizing/order and shared-indicator refresh;
- account/session state and saved-chart-layout local/remote synchronization;
- pane history loading plus Binance, Bybit and Yahoo live-market transports;
- canvas input attachment and the dirty-gated paint loop.

This is an inventory, not permission to move all of it together. If 6.5c is
still needed, prefer one effect-heavy runtime seam whose refs, cleanup and
repaint route can be proved as a unit. Split it again if market transport,
pointer input and painting need different coverage stories.

Every new `NEXT_SESSION.md` must name the exact states, refs, handlers, effects,
inputs and returned values, plus what remains out of scope. If the survey does
not reveal a smaller honest contract, record that fact and close phase 6 without
manufacturing a mega-hook.

Phase 6.5 is complete only after:

- the moved bodies and dependency arrays are mechanically accounted for;
- the custom hook still runs inside `ChartWorkspaceContent`;
- a state setter on the moved surface paints with the dirty marker intact,
  paints zero times when only that marker is severed, and real pointer movement
  still paints;
- TypeScript, touched-file ESLint with its canary, all unit groups, focused
  Playwright, the full failure-name comparison and headed Chromium DevTools pass;
- `ARCHITECTURE.md`, `todo.md`, this roadmap and `NEXT_SESSION.md` contain the
  measured result and next boundary;
- temporary tests, reports, traces, screenshots, backups, scratch files and
  session-created `.next`/Playwright artifacts are removed; and
- the focused commit is pushed with the branch clean and synchronized.

### 4. Generated emoji/icon data split — remaining Vercel finding

Budget **one dedicated session after phase 6**. This is the only Vercel rule
still genuinely unaddressed: about **96 KB** of generated emoji/icon catalogs is
on the initial chart path.

It is not a one-line dynamic import. `EMOJI_CATEGORIES` and `ICON_CATEGORIES` are
read by picker initialization, while `twemojiSvgUrl`, `iconSvgDataUrl` and glyph
lookup behavior are needed to render icons already placed on a chart. The safe
shape is to:

- split the large generated arrays from the small synchronous helper modules;
- update both `scripts/gen-emoji-data.mjs` and `scripts/gen-icon-data.mjs` so
  regeneration preserves that boundary;
- lazy-load only the picker catalogs while keeping already-placed drawing
  rendering synchronous;
- measure a clean production build with `report-route-bytes.mjs` and verify the
  picker chunk is absent before first open and fetched after open; and
- cover an already-placed emoji/icon, first picker open, category switching and
  selection with Playwright and headed DevTools.

### 5. `EmojiGlyphCell` hot-spot decision — measured closeout

Budget **zero extra sessions if it fits the icon session; otherwise one**.
Opening the emoji tab mounts **1,898** cells. `React.memo` is currently defeated
by the fresh `selectIconDrawingItem` handler. Stabilizing that handler must read
the latest active pane at click time (for example through the existing latest
ref); an empty-dependency callback that captures the mount-time pane is wrong.

Memoize only `EmojiGlyphCell`, not the seven cursor entries or roughly 61 drawing
menu entries. Compare CDP `ScriptDuration` for the same picker interaction. Land
the change only if measurement shows a useful win; otherwise record the no-change
result and mark the candidate closed. This does **not** reopen phase 6.3.

## Separate decisions and follow-ups

### Product decision — backtester polling

`run?.completed` in the results/trades effect dependencies amplifies requests.
Removing it cuts request traffic by roughly **3×**, but active-run results stop
streaming until completion. This requires an owner decision:

- preserve live streaming and close the item with no code; or
- prefer lower request volume and schedule one separate implementation session.

Do not make that choice inside the performance refactor.

### Security project — ownership plus signed exports

Authentication is present, but a run ID is still a capability among signed-in
users. The export navigation also cannot attach the bearer header used by its
preflight. Treat these as one ownership design:

1. write a run-to-user ownership record at run creation;
2. enforce it on every run-scoped read, mutation and export route; and
3. issue a short-lived signed export URL tied to that record.

Budget **one to two implementation sessions** after the data model and migration
strategy are approved. This is security work, not part of the Vercel performance
pass.

### Test/environment debt — not a performance blocker

- The pinned failures depend on the unavailable local Supabase service at
  `127.0.0.1:8000`; compare names until that environment exists.
- Some indicator-settings and Strategy Lab pinned failures have stale locator or
  signed-out-access assumptions.

Fix these in focused test/environment work, not opportunistically during an
extraction.

## Honest remaining-session estimate

| Finish line                             | Sessions remaining | Planning note                                                                       |
| --------------------------------------- | -----------------: | ----------------------------------------------------------------------------------- |
| Phase 6 decomposition                   |            **1–2** | 6.5b plus at most one measured 6.5c session                                         |
| Full Vercel/performance pass            |            **2–4** | phase 6 + icon-data split; upper bound allows a separate measured emoji-cell commit |
| Performance + security                  |            **3–6** | adds the coupled ownership/signed-export project                                    |
| Performance + security + polling change |            **4–7** | a no-change product decision adds no implementation session                         |

The practical planning number for the performance pass is **about three more
sessions**. Two is the best case; four is the safe outer bound. Verification
has a fixed cost of roughly 25 minutes per implementation session, so line counts
alone are not a useful schedule. These are implementation-session estimates
after any required product/data-model approval; they exclude the optional
test/environment debt listed above.

## Closed work — do not reopen

- React Compiler was measured and reverted.
- `React.cache` for active admin credentials was deliberately skipped because of
  stale-auth risk on a password-write path.
- `UniverseSelectorDialog` lazy loading and route `loading.tsx` shells were tried
  and reverted after green tests became unstable or failed.
- `useDeferredValue` in `UniverseSelectorDialog` was rejected because its search
  is network-debounced and renders at most 50 server-returned rows.
- AuthGate fetch gating and the duplicate scanner Supabase subscription are
  already closed in `8747cff`.
- Scanner-row `content-visibility` was measured and is inert on table rows.
- The shared `procharting.proscript.source.v1` key is intentional Strategy Lab →
  backtester hand-off behavior confirmed by the owner.
- The localStorage envelope was rejected; the schema-version migration is done.
- Phase 6.3, 6.4a, 6.4b, 6.4c and 6.5a are closed.
- `drawOscillatorPanes` and `getChannelFillColor` are optional behavior/cleanup
  questions, not completion blockers.

## End-of-session handoff contract

Every implementation session must leave the next one a deterministic start:

1. refresh committed line/hook counts and the exact completed inventory;
2. record static, unit, focused, full Playwright and headed DevTools evidence;
3. update this roadmap's status/estimate if the measured dependency surface
   changed;
4. replace `NEXT_SESSION.md` with one exact next scope and paste-ready prompt;
5. leave historical extraction recipes in `HANDOFF-perf-pass.md` rather than
   rebuilding them;
6. remove temporary artifacts; and
7. inspect/stage the full diff, commit, push, and prove the branch clean and
   synchronized.

The prompt to paste **now** is always the fenced block under “Paste this in a
fresh session” in `NEXT_SESSION.md`.
