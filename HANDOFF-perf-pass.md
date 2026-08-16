# Handoff — Vercel React/Next performance pass

Read this first, then `todo.md`. Everything below is verified, not assumed.

## What this is

A performance pass over `app/procharts` against the 70 Vercel React/Next rules
(`/vercel-react-best-practices`). `packages/*` and `services/*` contain no React and are out of
scope. Phases 1–4(partial) are landed and pushed on `codex/backtester-python`; phases 4(rest), 5
and 6 are open.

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

**Security first — not perf, but more urgent than anything below.**
- `app/api/mcp/route.ts` is unauthenticated, and with `MARKET_DATA_URL` set it calls the backtester
  service directly (`lib/mcp/backtester.ts`), bypassing the bearer check and the per-user/per-IP
  rate limits in `app/api/backtester/runs/route.ts`. Anonymous callers can start jobs.
- `app/api/backtester/runs/[id]/*` — `cancel` in particular — has no auth, only a UUID format test.

**Phase 4 remainder** (biggest user-visible win is the first item)
- Scanner results table: `React.memo` + stable props + `content-visibility` on rows.
  `ScannerClient.tsx` passes a fresh identity for every prop and holds 42 `useState`, so one
  keystroke re-renders every row × 12+ columns. Rows grow unbounded via IntersectionObserver.
- `useDeferredValue` on `symbolSearchQuery` and the universe dialog search.
- Delete the derived-state effects; move interaction-triggered effects into handlers.
- `computeIndicatorSeries` builds four `candles.map()` column arrays before any branch needs them.
- AuthGate signed-out fetching **and** the duplicate Supabase subscription are *one* change — the
  blurred workspace is a deliberate conversion feature, so gate the fetches on `user` by having
  `ScannerClient` use `useSupabaseAuthUser` instead of its own second subscription. `scanner.spec.ts`
  is green today; use it as the gate.

**Phase 5** — React Compiler, enable and keep only if the suite and traces agree.

**Phase 6** — decompose `ChartWorkspace.tsx` (27k lines, 109 `useState`, one 2,250-line JSX
return). Leaf-first, one module per commit, full e2e after each. Multi-session; start fresh.

## Do not redo these

Tried and reverted because measurement disagreed with the rule — reasoning in `todo.md`:
- `loading.tsx` shells on `/`, `/scanner`, `/backtester` → broke 11 chart specs via hydration
  timing. These routes fetch no server data, so the Suspense boundary buys nothing.
- Lazy `UniverseSelectorDialog` → made a baseline-green spec flaky (dialog arrives a tick late).
- `React.cache` on `getActiveAdminCredentials` → it is reached from the password-**write** route;
  stale auth state is not worth one small file read.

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

Current: `/page` 1332 KB, largest chunk 733 KB (from 1364 / 756). The largest remaining single item
is the emoji + icon data (~96 KB); it needs the generated arrays split from their small helpers
(`twemojiSvgUrl`, `iconSvgDataUrl`) plus generator updates, because both are read at mount and when
rendering already-placed drawings.
