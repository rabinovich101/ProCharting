# Handoff — Vercel React/Next performance pass

Read this first, then `todo.md`. Everything below is verified, not assumed.

## What this is

A performance pass over `app/procharts` against the 70 Vercel React/Next rules
(`/vercel-react-best-practices`). `packages/*` and `services/*` contain no React and are out of
scope. Phases 1–5 are landed on `codex/backtester-python`, along with the two security findings the
audit turned up and all three phase-4 leftovers. **Phase 6 (decompose `ChartWorkspace.tsx`) is what
is left** — it is a multi-session refactor and wants its own fresh start.

Phase 5 was **evaluated and reverted**: the React Compiler is correctness-safe here (identical e2e
spec list) but drew level with phase 4's explicit memoization while costing bundle bytes. Full
numbers in `todo.md`. One open item needs a product decision, not code — the shared
`procharting.proscript.source.v1` key; see the end of `todo.md`.

**The full per-rule audit is not in this repo** — it is in the plan file at
`~/.claude/plans/run-against-all-repo-dreamy-ladybug.md`, with every finding anchored to a
`file:line`. Read it before starting any remaining phase. Line numbers there predate phases 1–4 and
will have drifted; re-locate by symbol name.

## Start here

```bash
cd app/procharts && npx playwright test
```

**Expect 115 passed / 16 failed** (it was 114/15 before `tests/e2e/dismiss-layer.spec.ts` added two
passing specs). Those failures are the baseline, not a problem to fix — they need a local Supabase
at `127.0.0.1:8000`, and you can confirm that from `ECONNREFUSED 127.0.0.1:8000` in the webServer
log.

**The failing count drifts by one between runs.** A clean checkout measured 113/16 twice in this
environment, and a later run of the same tree gave 116/15 — one of the auth-gated specs is
borderline, which is also why the earlier handoff recorded 15. `strategy-lab.spec.ts:152` and `:240`
fail reproducibly because they expect a signed-out visitor to open the Strategy Lab, which the rail
now gates behind an account (gating predates this pass — it comes from `1f03a45`). **Always diff the
spec names, never the count:**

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

**Phase 6** — decompose `ChartWorkspace.tsx` (27k lines, 109 `useState`, one 2,250-line JSX
return). Leaf-first, one module per commit, full e2e after each. Multi-session; start fresh. Note
that the compiler is a known-safe replacement for phase 4's hand-placed memoization if this step
ever strips it out.

**Still open, and both are product calls rather than perf work:**
- Backtester poll amplification (`run?.completed` in the results/trades effect deps). Cuts request
  volume ~3× but stops results streaming in during an active run.
- `procharting.proscript.source.v1` is read **and written** by both `StrategyLab` and
  `BacktesterClient`. The plan called this a collision; on inspection it looks like a deliberate
  hand-off (same default source, and "Advanced backtesting →" passes symbol/timeframe in the URL
  while the source rides storage). The genuine complaint is the reverse direction. Options in
  `todo.md`.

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
