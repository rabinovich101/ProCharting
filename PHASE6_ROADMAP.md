# Phase 6 and performance-pass closeout roadmap

Last verified: **2026-08-19** on `codex/backtester-python`.

This is the repository-owned master roadmap after `ChartWorkspace` phase 6, the
generated picker-data split and the final measured `EmojiGlyphCell` decision all
closed. The Vercel performance pass is complete; only separately approved
product/security follow-ups remain. This file exists so a fresh session does not
infer an implementation queue from historical notes.

## Which document is authoritative

Use the documents in this order:

1. This roadmap — the closeout state, the approval boundary, and the complete
   remaining queue, ordering, estimates and deferred decisions. **There is no
   automatic implementation prompt**: every remaining item needs an owner
   decision first.
2. `ARCHITECTURE.md` — the behavior and ownership contracts that every extraction
   must preserve.
3. `todo.md` — the execution log. Add the session's detailed checkbox plan and a
   Review section there before application edits.

Two files this roadmap used to defer to no longer exist, and a session should
not go looking for them:

- `NEXT_SESSION.md` held the closeout state and approval boundary. It was
  deleted once it had nothing left to prompt; its content is folded into this
  file.
- `HANDOFF-perf-pass.md` held historical evidence, traps and reusable extraction
  scripts. It was deleted in commit `e17c2c4`; read it from git history
  (`git show e17c2c4^:HANDOFF-perf-pass.md`) if an old recipe is needed.

When two documents disagree about what starts next, this roadmap wins. Do not
implement a provisional product/security follow-up directly from it; the owner
must approve its behavior or data model first.

## Verified baseline

- Repository: `/Users/olegrabinovich/Documents/ooo/ProCharting`
- Branch: `codex/backtester-python`
- Required ancestry baseline: `7cb4dc2`
  (`refactor(chart): extract price-scale settings controller`), which contains
  `3645cae` (`refactor(chart): extract chart stage pane grid`). Phase 6.5b is
  closed by the focused commit with
  subject `refactor(chart): extract widgetbar resize controller`.
- `ChartWorkspace.tsx`: **16,186 lines**, down from **27,329** at the start of
  phase 6. The five-line increase is the direct dynamic declaration and split
  generated imports; no state or effect moved.
- Remaining inline parent hook surface: **102 `useState`, 75 `useRef`, 53
  `useEffect`**.
- Closed and not to be reopened: phase 6.3 (22/22 render closures), 6.4a (header
  dialog stack), 6.4b (command-bar controls), and 6.4c (chart-stage pane grid and
  lazy tail), 6.5a (price-scale settings-menu controller), and 6.5b (widget-bar
  resize/layout controller). The measured 6.5c survey closed without another
  extraction, so phase 6 is complete.
- The generated emoji/icon picker-data split is closed by the focused commit
  with subject `perf(chart): lazy-load picker catalogs`.
- The measured `EmojiGlyphCell` candidate is closed without implementation. Its
  combined untouched production `ScriptDuration` median was **148.893 ms**
  against **144.398 ms** for the memo/latest-ref candidate, only **4.495 ms /
  3.02%** — below the predeclared 5 ms and 10% gates. Exact restoration left no
  application-source diff.
- The picker split's full Playwright comparison was **116 passed / 15 failed**
  with exactly the pinned names; the optional
  `signed-out-auth.spec.ts:1336` flake passed. Future runs must still compare
  names rather than accepting a count.

The chart dirty gate is the central phase-6 invariant. State may move into a
custom hook only while that hook executes inside `ChartWorkspaceContent`, so its
setters still schedule the parent render that marks the chart dirty. Moving the
state into `ChartStage` or another child is a behavior change and is forbidden.

## What “finished” means

There are three different finish lines:

1. **Phase 6 finished — complete:** the remaining cohesive hook/controller seams
   were extracted or deliberately left in the workspace with a documented
   reason; state ownership and the dirty-render contract remain intact.
2. **Vercel performance pass finished — complete:** phase 6, the generated
   emoji/icon data split and the measured `EmojiGlyphCell` no-change decision
   are all closed with evidence.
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

### 2. Phase 6.5b — widget-bar resize controller (complete)

One dedicated session extracted exactly one
`useWidgetbarResizeController()` hook under `features/chart/lib/`, invoked
directly by `ChartWorkspaceContent`. It moved exactly:

- 2 states: `watchlistSplit` and `widgetbarWidth`;
- 1 ref: `widgetbarPagesRef`;
- 2 handlers: `handleWidgetbarResizeDrag` and
  `handleWatchlistSplitDrag`;
- zero dismiss-layer registrations, effects or external inputs; and
- exactly 5 returned bindings: both state values, the shared ref and both
  handlers. Do not return either setter.

The two handlers still exclusively own their setters and measure the same
`.wb-pages` element. Mechanical reconstruction returned the exact original
parent hash, normalized handler bodies matched, and the verifier proved the
2/1/2/0/5 inventory, private setters, one direct import/call, unchanged child
wiring and unchanged dirty marker. `ChartWorkspace.tsx` fell from 16,214 to
16,181 lines and from 104/76/53 to **102 `useState` / 75 `useRef` / 53
`useEffect`**.

TypeScript, touched-file ESLint plus its one-match canary, all 15 unit groups,
the committed workspace synchronization test, the disposable resize probe and
its production clamp canary all passed. The causal dirty proof observed two
setter paints (first after 22.2 ms) with the marker intact and zero over 225 ms
when only that marker was severed, while real canvas pointer movement still
painted. The full comparison finished 116 passed / 15 pinned failures. Headed
Chromium opened one DevTools target, exercised both clamp ranges and canvas
repaint, and recorded zero page exceptions or console errors. No child, JSX,
prop, CSS, dismiss, persistence or second-hook scope moved.

### 3. Phase 6.5c — remaining honest hook seam (closed without implementation)

The required post-6.5b CodeGraph survey did not reveal another small cohesive
controller:

- symbol search shares its catalog setter with parent stock-resolution paths
  and its focus lifecycle with the shared header panel;
- replay crosses display derivation, keyboard and pointer input, timers,
  sub-bar fetch/prefetch/cache cleanup and live-market-follow refs; and
- watchlist quote/detail state has multiple independent transport and detail
  writers.

Extracting any one of these as surveyed would require a large input/return
surface and merely hide the coupling. The remaining drawing, indicator,
account/layout, market-transport, canvas-input and paint-loop domains are at
least as broad. Phase 6 therefore closes after 6.5b with no 6.5c code change.
The raw parent hook count remains a baseline, not a mandate to build a mega-hook.

### 4. Generated emoji/icon data split — complete

The focused split is closed. `ChartWorkspace` now declares `IconToolMenu` with
one direct literal `next/dynamic` import while the existing
`activeDrawingMenu === 'icon-tools'` render guard remains unchanged. The parent
uses `DEFAULT_EMOJI_CATEGORY_ID` and `DEFAULT_ICON_CATEGORY_ID` instead of
reading the first records of either catalog. It retains every picker state,
ref, handler, effect and reset.

Both generators now emit two deterministic modules. `emoji-data.ts` contains
only the Twemoji helpers and default id while `emoji-picker-data.ts` owns the
1,898-entry catalog. `icon-data.ts` keeps the 76-glyph lookup, token parsing, SVG
rendering and default id required by saved drawings; `icon-picker-data.ts`
reconstructs ordered categories from that lookup and owns the 30 stickers, so
SVG strings are not duplicated. The synchronous generated source path fell
from **105,300** to **34,953 bytes**. The icon lookup honestly remains initial
so historical `icon:<id>` drawings paint before the picker opens.

Mechanical comparison proved exact equality for eight emoji categories, six
icon categories, all stickers, default ids, 1,898 Twemoji helper outputs and
228 icon SVG/color variants. Two regeneration passes were byte-identical; the
catalog hashes remain `00659dc1…`, `f8261eb0…` and `440a0753…`. The production
catalog canary changed one emoji name, failed at the exact deep-equality
assertion, then returned green after byte-exact restoration.

A clean production build reduced `/page` initial JavaScript from **1,395,511**
to **1,314,793 bytes** (−80,718). Its largest initial chunk fell from **782,222**
to **701,480 bytes** (−80,742; 187,087 gzip / 150,777 Brotli). The picker is a
separate **82,540-byte** chunk (19,558 gzip / 15,623 Brotli), absent from the
initial route manifest and fetched exactly once on first open. A focused
production probe proved saved emoji and vector-icon rendering before that
request, all 1,898 emojis / 30 stickers / 76 icons, category navigation,
selection, reset and cache behavior. TypeScript, touched ESLint plus its canary,
all 15 unit groups and the one full Chromium comparison passed within the
established contract (**116 passed / 15 pinned failures**). Headed Chromium
opened a real DevTools page target, observed 18 pre-picker paints for each saved
drawing, fetched the chunk once, exercised all three picker families and
recorded zero page exceptions or console warnings/errors.

`EmojiGlyphCell` memoization stayed explicitly outside this implementation
scope and remains the one measured closeout decision below.

### 5. `EmojiGlyphCell` hot-spot decision — closed without implementation

The fixed production Chromium workload opened and reopened the lazy picker,
required all **1,898** emoji cells on both mounts and triggered five active-pane
parent renders per sample. After one warm-up, each build recorded ten CDP
samples. Initial untouched, minimal memo/latest-`selectDrawingTool`-ref candidate
and byte-restored untouched `ScriptDuration` medians were **147.485**,
**144.398** and **153.286 ms**. Candidate half medians were **128.475 / 145.425
ms**, while the two untouched runs were **142.878 / 150.399** and **155.507 /
151.065 ms**. The combined 20-sample untouched median was **148.893 ms**: an
apparent **4.495 ms / 3.02%** gain, below both the 5 ms and 10% gates. Initial
comparison was only **3.087 ms / 2.09%**, and just 6/10 candidate samples beat
that baseline median. Layout medians remained **22.666 / 22.666 / 22.710 ms**.

The validity canary required 1,899 cells and failed against the observed 1,898;
a second canary shortened the workload and failed at four versus five pane
switches. Both were restored byte-exactly and the final ten-sample probe passed
with no page or console errors. The experimental memo, stable callback and
latest ref were removed. The captured two-file candidate patch contained only
9 insertions / 5 deletions (SHA-256 `0093904c…`). A focused production proof
created the callback with pane one explicitly active, activated pane two and
selected an emoji. A disposable internal probe directly observed
`drawingDragRef.current.paneIndex === 1`, and a separate placement check
persisted it at `paneIndex: 1`, confirming latest-ref semantics before
restoration. `ChartWorkspace.tsx` and
`drawing-tool-menu-items.tsx` returned to SHA-256 `9ceb7ba3…` and `d6fa96c8…`,
and their Git diff is empty. Do not memoize the other leaf items or reopen this
candidate; the Vercel performance pass is complete.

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

| Finish line                             | Sessions remaining | Planning note                                                               |
| --------------------------------------- | -----------------: | --------------------------------------------------------------------------- |
| Phase 6 decomposition                   |              **0** | complete after 6.5b; the measured 6.5c survey closed without implementation |
| Full Vercel/performance pass            |              **0** | complete; the emoji-cell candidate closed without implementation            |
| Performance + security                  |            **1–2** | adds the one-to-two-session ownership/signed-export project                 |
| Performance + security + polling change |            **2–3** | only the approved behavior-changing polling implementation adds a session   |

The practical planning number for the remaining performance pass is **zero**.
The estimates above begin only after any required product/data-model approval
and exclude the optional test/environment debt listed above.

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
- Phase 6.3, 6.4a, 6.4b, 6.4c, 6.5a and 6.5b are closed; the measured 6.5c
  survey closed without implementation, so phase 6 is complete.
- The generated emoji/icon picker-data split is closed; do not move its catalogs
  back onto the initial path or make saved drawing rendering asynchronous.
- The measured `EmojiGlyphCell` memo/latest-ref candidate is closed without a
  code change; the production signal missed both useful-win gates and exact
  restoration was proved. Do not reopen it or memoize the other two leaf items.
- `drawOscillatorPanes` and `getChannelFillColor` are optional behavior/cleanup
  questions, not completion blockers.

## End-of-session handoff contract

Every implementation session must leave the next one a deterministic start:

1. refresh committed line/hook counts and the exact completed inventory;
2. record static, unit, focused, full Playwright and headed DevTools evidence;
3. update this roadmap's status/estimate if the measured dependency surface
   changed;
4. update this roadmap with either one owner-approved exact next scope or a
   clear no-implementation approval boundary;
5. recover historical extraction recipes from git history
   (`git show e17c2c4^:HANDOFF-perf-pass.md`) rather than rebuilding them;
6. remove temporary artifacts; and
7. inspect/stage the full diff, commit, push, and prove the branch clean and
   synchronized.

There is currently no prompt to paste. The queue above records which separate
decisions need owner approval before another implementation session begins.
