# Next session — generated emoji/icon picker-data split

Last refreshed: **2026-08-19**. `ChartWorkspace` phase 6 is complete. Phase
6.5b is closed by the current branch-tip commit with subject
`refactor(chart): extract widgetbar resize controller`; the measured post-6.5b
survey found no honest phase-6.5c controller.

The next implementation boundary is the remaining Vercel generated picker-data
finding and nothing else. The durable queue, completion estimate and separate
product/security work live in `PHASE6_ROADMAP.md`. This file is authoritative
for the one scope that may start now.

## Paste this in a fresh session

```text
Continue the Vercel React best-practices performance pass on branch
codex/backtester-python. Confirm the branch is clean and synchronized, contains
7cb4dc2 and the completed phase-6.5b commit
`refactor(chart): extract widgetbar resize controller` before editing.
Before taking action, read AGENTS.md, NEXT_SESSION.md and PHASE6_ROADMAP.md
completely, then read the generated emoji/icon and Chart Render Loop notes in
ARCHITECTURE.md and use the vercel-react-best-practices skill. Use CodeGraph
first for structural questions and prefix every shell command with rtk.
The only implementation scope is the generated emoji/icon picker-data split:
dynamically load IconToolMenu behind its existing icon-tools render guard, split
picker-only category catalogs from the synchronous helpers/lookups needed by
already-placed drawings, replace ChartWorkspace's category-array default/reset
reads with small default-id constants, and update both generators. Preserve
catalog contents/order, picker behavior and synchronous historical emoji/icon
rendering. The current generated source baseline is exactly 105,300 bytes
(emoji-data.ts 69,131; icon-data.ts 36,169). The icon SVG lookup payload may
honestly remain initial if saved icon rendering requires it.
Do not memoize EmojiGlyphCell, extract another ChartWorkspace hook, move state
into a child, change drawing persistence or redesign the picker in this scope.
Inspect and measure first, add a detailed checkbox plan and Review section to
todo.md before code edits, mechanically verify generator/catalog equivalence,
run TypeScript/ESLint/unit/e2e coverage, measure clean production route/chunk
bytes, prove the picker chunk is absent before first open and fetched on first
open, test already-placed emoji/icon rendering, run one full Playwright
comparison and a headed Chromium DevTools smoke, update all handoff docs, remove
temporary artifacts, inspect and stage the final diff, commit, push, and leave
the branch clean and synchronized.
```

## Verified starting state

- Repository: `/Users/olegrabinovich/Documents/ooo/ProCharting`
- Branch: `codex/backtester-python`
- Required ancestors: `7cb4dc2` (closed phase 6.5a), which itself contains
  `3645cae`, and the branch-tip phase-6.5b commit named above.
- `ChartWorkspace.tsx`: **16,181 lines**, down from 27,329 at phase-6 start.
- Remaining parent hook surface: **102 `useState`, 75 `useRef`, 53
  `useEffect`**. This is a recorded baseline, not a request for another hook.
- Phase 6.5b added
  `features/chart/lib/use-widgetbar-resize-controller.ts`; it and
  `use-price-scale-settings-menu-controller.ts` remain closed.
- Generated source bytes: `features/chart/data/emoji-data.ts` **69,131** plus
  `features/chart/data/icon-data.ts` **36,169**, exactly **105,300** total.
- Normal full Chromium comparison: **116 passed / 15 failed**. The allowed set
  has 16 names because `signed-out-auth.spec.ts:1336` is the sole optional
  environment flake.

Prove the branch, ancestry, counts and source sizes again before editing rather
than trusting this state stamp.

## Closed phase-6.5b result

`useWidgetbarResizeController` owns exactly 2 states (`watchlistSplit` and
`widgetbarWidth`), 1 shared `.wb-pages` ref and 2 pointer-drag handlers. It has
zero inputs, effects or dismiss registrations, returns exactly the same five
public bindings and keeps both setters private. It is directly invoked by
`ChartWorkspaceContent`; `Widgetbar`, `WatchlistPage`, `ChartStage`, JSX, props
and CSS did not change.

Mechanical reconstruction reproduced the exact original parent hash, normalized
handler bodies matched, and the static verifier proved the 2/1/2/0/5 inventory,
one import/call, private setters, unchanged child wiring and unchanged dirty
marker. TypeScript, touched-file ESLint plus its one-match canary, all 15 unit
groups, the committed workspace synchronization test and the disposable resize
probe passed. The production clamp canary failed at the intended assertion and
returned green after exact restoration.

The causal dirty-gate proof changed the width to 420px and observed two setter
paints, first after 22.2 ms. Severing only the unconditional parent dirty marker
left the DOM width update working but produced zero setter paints over 225 ms;
real canvas pointer movement still painted. The full Chromium run finished
**116 passed / 15 pinned failures**. Headed Chromium opened one DevTools target,
exercised both resize clamp ranges and canvas repaint, and recorded zero page
exceptions or console errors.

The post-extraction CodeGraph survey closed phase 6. Symbol search shares catalog
and focus lifecycles with parent paths, replay spans display derivation, input,
timers, fetch/cache and live-follow refs, and watchlist quote/detail state has
multiple writers. Do not reopen those domains during the picker-data work.

## Required reading before edits

Read completely before application changes:

1. `AGENTS.md`.
2. This file.
3. `PHASE6_ROADMAP.md`.
4. `ARCHITECTURE.md`: the generated emoji/icon picker and `DrawingToolRail`
   notes, plus the **Chart Render Loop Contract**.
5. `todo.md`: the phase-6.5b Review and the new picker-data checklist added
   before code edits.
6. The `vercel-react-best-practices` skill, especially the rules for dynamic
   imports, avoiding barrel imports, bundle sizing and evidence-based
   memoization.

Use CodeGraph first to inspect `IconToolMenu`, its guarded render path,
`EMOJI_CATEGORIES`, `ICON_CATEGORIES`, `twemojiSvgUrl`, `getIconGlyphById`,
`iconSvgDataUrl` and every consumer. Then inspect the two generator bodies,
literal generated output and build/test scripts that structural results do not
cover.

## Measured dependency boundary

The current static path has four distinct responsibilities that must remain
separate:

1. `ChartWorkspace.tsx` statically imports both category arrays only to read
   `[0].id` for `activeEmojiCategory`/`activeIconCategory` initialization and the
   icon-picker open/tab reset effect.
2. `IconToolMenu` imports both full catalogs plus `STICKER_EMOJIS` and renders
   them. The component itself is statically imported, but `DrawingToolRail`
   calls `renderIconToolMenu()` only while
   `activeDrawingMenu === 'icon-tools'`.
3. `drawing-tool-menu-items.tsx` needs `twemojiSvgUrl` synchronously for emoji
   cells, and `text-drawing-model.ts` needs it for already-placed emoji.
4. `text-drawing-model.ts` also needs `ICON_TOKEN_PREFIX`,
   `getIconGlyphById` and `iconSvgDataUrl` synchronously so a saved vector icon
   can paint before the picker is opened.

Both sources are generated. `app/procharts/scripts/gen-emoji-data.mjs` currently
emits the emoji catalog and Twemoji helpers into one file;
`app/procharts/scripts/gen-icon-data.mjs` emits the vector catalog, stickers,
lookup map and SVG helpers into one file. Updating hand-written output without
updating these generators is incomplete.

## Exact implementation boundary

Keep the change as small as possible while satisfying all of these constraints:

- Declare `IconToolMenu` through the repository's direct `next/dynamic` pattern
  (or the equivalent already used beside this component), and instantiate it
  only through the existing guarded `renderIconToolMenu` path. Do not add a
  barrel export or preload it on the initial route.
- Put the 1,898-entry emoji category array in a picker-only generated module.
  Keep `emojiToTwemojiCode`, `twemojiSvgUrl` and their base URL in a small
  synchronous module used by existing callers.
- Put icon picker category structure and the sticker list on the lazy picker
  path. Keep token parsing, glyph lookup and SVG data-URL rendering synchronous
  for historical drawings. Avoid duplicating SVG payload between initial and
  lazy modules; it is acceptable, and likely necessary, for the icon glyph/SVG
  lookup payload to remain initial.
- Export small synchronous default emoji/icon category-id constants and use them
  for both parent state initializers and the existing reset effect. The values
  must remain the current first category ids.
- Update both generator scripts so a fresh generation deterministically emits
  the new module boundary, types, constants, catalogs and lookups. Generated
  files must retain their generated warnings and source/version attribution.
- Preserve every category id, label, representative icon, entry id/name/value,
  order, count, sticker, token prefix, URL and rendered SVG byte semantics.
- Keep every picker state, ref, handler and effect in `ChartWorkspaceContent`.
  This task is a bundle-boundary change, not another state-ownership change.

## Explicit exclusions

Do not include any of the following:

- `EmojiGlyphCell` memoization or handler stabilization;
- another phase-6 hook/controller or child-owned state;
- picker UI, CSS, accessibility, category, label or ordering changes;
- drawing storage/schema, token format, Twemoji version or Phosphor asset
  changes;
- canvas-rendering behavior, unrelated dynamic imports or broad import cleanup;
- auth, API, backtester, polling, security or `.env` changes.

If the clean build shows the icon SVG lookup still dominates the initial chunk,
report that honestly. Do not break synchronous saved-icon rendering to claim a
larger byte reduction.

## Required mechanical and static proof

Before editing, create a task-specific temporary directory outside the tracked
tree and capture exact generated files, catalog counts/order, default ids,
helper outputs, import graph, production route-byte report and relevant chunk
manifest entries. Preserve the existing root `.playwright-mcp` files.

After editing, prove all of the following:

1. Regenerating from the pinned Unicode 15.1 input and installed Phosphor assets
   twice produces byte-identical output and a clean Git diff on the second run.
2. Recombining or structurally comparing the split output accounts for every
   pre-edit emoji, sticker, icon glyph and category with the same order and
   values. Check exact counts, not just non-empty arrays.
3. The parent no longer imports a picker catalog; it imports only small default
   constants and synchronous helpers it genuinely needs.
4. `IconToolMenu` is the sole full-catalog consumer and is reached only through
   the existing `icon-tools` guard and one dynamic import.
5. All synchronous consumers retain their helper/token/lookup path, including
   every existing icon id. An already-saved icon or emoji must not require the
   picker module.
6. Prettier is limited to touched/generated files; do not whole-file-format the
   legacy workspace. TypeScript and touched-file ESLint pass. Add one reversible
   unused-import lint canary, require its specific failure, restore the exact
   backup and rerun clean.

## Bundle, unit and browser verification

Run all 15 app unit groups. Build production from a clean `.next`, run
`scripts/report-route-bytes.mjs`, and compare initial route/chunk bytes against
the pre-edit build from the same environment. Record both raw and compressed
numbers where the report exposes them; do not infer savings from source size.

Add the smallest disposable Playwright coverage that proves:

- an emoji and a vector icon seeded as saved drawings render before the picker
  module is requested;
- initial chart load does not request the picker catalog/component chunk;
- first click on the Icons rail button requests that chunk and mounts the full
  picker;
- emoji, sticker and icon tabs render, category navigation/reset still works,
  and selecting one item preserves the existing active-tool/value behavior;
- closing and reopening keeps the existing reset behavior; and
- no page exception or console error occurs.

The probe must include a validity gate and a reversible one-occurrence
production canary that makes the initial-no-picker-chunk or catalog-equivalence
assertion fail, followed by exact restoration and a green rerun. Delete the
probe and any special config after use.

Run the full Chromium suite exactly once. Accept only these pinned names:

- `custom-indicators.spec.ts`: 188, 313;
- `signed-out-auth.spec.ts`: 698, 808, 1249, 1401, 1478, 1508, 1636, 1697,
  1738, 1761, 1821;
- `strategy-lab.spec.ts`: 152, 240; and
- optional environment flake `signed-out-auth.spec.ts:1336`.

Compare names, not counts. Then run headed Chromium with
`--auto-open-devtools-for-tabs`, prove a DevTools target exists, verify no picker
chunk on initial load, open and use all picker families, confirm the lazy request
in DevTools/CDP, observe an already-placed drawing, and record page exceptions
and console warnings/errors.

## Documentation, cleanup and completion

Before completion:

1. Update `ARCHITECTURE.md` with the final generated-module ownership and honest
   initial/lazy payload result.
2. Complete the new checklist and Review in `todo.md` with mechanical, static,
   generation, unit, build, focused, canary, full-suite and headed evidence.
3. Mark the picker-data finding closed in `PHASE6_ROADMAP.md`, refresh the
   remaining estimate, and replace this file with the exact measured
   `EmojiGlyphCell` decision prompt (or close it if measured in a separately
   approved follow-up, never silently inside this scope).
4. Remove only session-created inputs, probes, configs, `.next`, reports,
   traces, screenshots, logs and backups. Preserve the pre-existing root
   `.playwright-mcp` files.
5. Run final generation-equivalence, TypeScript, ESLint, formatting and
   `git diff --check` checks. Inspect untracked files and the complete diff,
   stage only intended paths, inspect the staged diff, commit, push, fetch, and
   prove a clean worktree at 0 ahead / 0 behind.

Do not stop with verified but uncommitted work. The next session is complete
only when the focused change and handoff are pushed and synchronized.
