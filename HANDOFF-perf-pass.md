# Handoff — Vercel React/Next performance pass

Read this first, then `todo.md`. Everything below is verified, not assumed.

## What this is

A performance pass over `app/procharts` against the 70 Vercel React/Next rules
(`/vercel-react-best-practices`). `packages/*` and `services/*` contain no React and are out of
scope. Phases 1–4 are landed on `codex/backtester-python`, along with the two security findings the
audit turned up; **phase 5 (React Compiler) and phase 6 (decompose `ChartWorkspace.tsx`) are what
is left**, plus three named phase-4 leftovers listed in `todo.md`.

**The full per-rule audit is not in this repo** — it is in the plan file at
`~/.claude/plans/run-against-all-repo-dreamy-ladybug.md`, with every finding anchored to a
`file:line`. Read it before starting any remaining phase. Line numbers there predate phases 1–4 and
will have drifted; re-locate by symbol name.

## Start here

```bash
cd app/procharts && npx playwright test
```

**Expect 114 passed / 15 failed.** That is the baseline, not a problem to fix — those 15 need a
local Supabase at `127.0.0.1:8000`. If your count differs, diff the *spec names*, not the count:

```bash
git stash push -u -- app/procharts   # measure the baseline
npx playwright test                   # compare spec names
git stash pop
```

## Three traps that will cost you an hour each

1. **Never edit files or run `next build` while the e2e suite runs.** The e2e server, the dev
   server and a build all share one `.next`. Doing so produced 9 phantom failures with blank pages
   and `ENOENT … app-paths-manifest.json`. A clean re-run gave 17/17.
2. **Validate a probe before believing it.** An idle-repaint measurement that hooked `clearRect`
   reported a satisfying `0 paints` — `drawChart` never calls `clearRect`; it clears via
   `setTransform` + `fillRect`. The number was meaningless in both directions.
3. **The in-app browser pane renders offscreen**, so `requestAnimationFrame` is throttled to zero
   there and any frame-rate measurement reads 0. Use Playwright (`document.visibilityState` is
   `visible`) for anything timing-related; the pane is fine for screenshots.

## The one invariant you must not break

`ChartWorkspace`'s render loop is now **dirty-gated** — see `ARCHITECTURE.md` §"Chart Render Loop
Contract". Three things mark it dirty: any React render, any pointer move, and a 4Hz countdown
tick. **A repaint driven by a timer or stream that touches no state will simply not happen** unless
it calls `markChartDirty()`. This matters most in phase 6, where moving state into hooks could
quietly sever the "any render marks dirty" catch-all.

## What is left, in priority order

**Phase 5** — React Compiler, enable and keep only if the suite and traces agree. Note that phase 4
has now placed explicit `React.memo`/`useMemo`/`useCallback`/`useDeferredValue` in the two hottest
places; the compiler has to beat that, not an unmemoized baseline.

**Phase 6** — decompose `ChartWorkspace.tsx` (27k lines, 109 `useState`, one 2,250-line JSX
return). Leaf-first, one module per commit, full e2e after each. Multi-session; start fresh.

**Phase 4 leftovers**, each left for a stated reason in `todo.md` rather than missed:
- Watchlist `resolveWatchlistOption` double-`.find()` — same shape as the scanner map that landed.
- Backtester poll amplification (`run?.completed` in the results/trades effect deps). Cuts request
  volume ~3× but stops results streaming in during an active run — a product call, not a perf one.
- The dismiss-layer hook and the localStorage envelope. The latter hides a real bug:
  `procharting.proscript.source.v1` is read **and written** by both `StrategyLab` and
  `BacktesterClient`, so editing in one silently overwrites the other.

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

Also worth knowing: **render count is the wrong metric for `useDeferredValue`.** Deferring *raises*
the pass count (56–60 → 68–70 for an 11-key burst) while cutting main-thread busy time ~20×.
Counting renders would have read the symbol-search change as a regression. Measure time.

Audited and genuinely clean — do not "fix": `rerender-no-inline-components`,
`rerender-lazy-state-init` (chart), `rendering-conditional-render`, `js-tosorted-immutable`,
`bundle-analyzable-paths`, `async-cheap-condition-before-await`, `server-serialization`,
`server-no-shared-module-state`. `lucide-react` is already covered by Next's built-in
`optimizePackageImports`. Touch handling is correct by design via `touch-action: none`.

## Measuring

```bash
cd app/procharts
node scripts/report-route-bytes.mjs --save .perf-baseline.json   # after a build
node scripts/report-route-bytes.mjs --against .perf-baseline.json
```

Current: `/page` 1333 KB, largest chunk 734 KB (from 1364 / 756). The largest remaining single item
is the emoji + icon data (~96 KB); it needs the generated arrays split from their small helpers
(`twemojiSvgUrl`, `iconSvgDataUrl`) plus generator updates, because both are read at mount and when
rendering already-placed drawings.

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
3. **Measure main-thread time, not render count**, via a `PerformanceObserver` on `longtask`
   accumulated across a `pressSequentially` burst. See the `useDeferredValue` note above for why the
   count alone points the wrong way.
4. **Get the baseline from the same harness**, not from memory:
   `git stash push -- <file>`, re-add the probe to the stashed version, run, then
   `git checkout -- <file> && git stash pop`.
5. **Verify the mechanism, don't infer it.** `content-visibility` looked like it worked — zero
   column drift — until a probe checked whether off-screen cells still had client rects. They did.
   A CSS property that is silently inert reports exactly the same numbers as one that helps.

For pure-computation changes, a `tsx` benchmark at the repo root is enough (build a synthetic candle
array, run N passes, print `msPerPass`, stash/compare, delete the file).

Phase 4 is CPU and network work, so the bundle is flat by design: `/scanner` and `/backtester` moved
+2 KB. Everything phase 4 claims was measured with a temporary probe that was removed before the
commit; the numbers and the method are in each commit message and in `todo.md`.
