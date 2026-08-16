# Vercel React/Next performance pass — `app/procharts`

Goal: run the 70 Vercel React/Next performance rules across the repo and fix what they find.
Only `app/procharts` has a React surface — `packages/*` and `services/*` contain zero React
imports and zero `.tsx` files.

Full plan (with every finding and its file anchor): `~/.claude/plans/run-against-all-repo-dreamy-ladybug.md`

## Baseline (recorded before any edit)

| Measure | Before |
| --- | --- |
| `/` client JS | 1364 KB across 12 files, **756 KB in one chunk** |
| `/backtester`, `/scanner` | 701 KB / 655 KB |
| Idle chart | `drawChart` (1,693 lines) ran on **every** rAF frame, per pane, forever |
| `next/dynamic` · `React.memo` · `useDeferredValue` in the app | **0 · 0 · 0** |
| Unit suite | green (`pnpm test`) |
| E2E | **114 passed / 15 failed** — pre-existing, needs a local Supabase on `:8000` |

`node app/procharts/scripts/report-route-bytes.mjs --against .perf-baseline.json` reproduces
the bundle half of that table.

## Checklist

- [x] **0. Baseline and guardrails** — numbers above captured, `report-route-bytes.mjs` landed,
      green floor established. *Gap I hit: I recorded the unit-test floor but not the e2e floor,
      and later had to stash and re-run the suite on baseline to prove the 15 failures were
      pre-existing. Capture both floors first next time.*
- [x] **1. The 60fps redraw loop** — dirty-flag gate, per-render memo of pane row order,
      rAF-coalesced zoom marquee, non-passive wheel listener, passive scroll listener.
- [x] **2. Server hot paths** — scanner `Set` lookups + memoized number parsing, hoisted `Intl`
      formatters, PDF fonts read once, parallel TradingView scans, `after()` for user-tracking,
      shared cache for the stocks SSE poll, bounded route caches.
      - [ ] 2.5 `React.cache` on `getActiveAdminCredentials` — **deliberately skipped**, see below.
- [ ] **3. Code-splitting** — `next/dynamic` for StrategyLab / AuthDialog / IndicatorEditorDialog /
      UniverseSelectorDialog / ProScriptEditor, lazy emoji + icon data, `loading.tsx`, drop the
      unused `@headlessui/react`. This is where `/`'s 1365 KB actually falls.
- [ ] **4. Re-render and client hot spots** — indicators-dropdown guard+memo, `Map`-indexed
      lookups, scanner table memo + `content-visibility`, `useDeferredValue` on search,
      derived-state effects deleted, `setAndPersistActiveIndicators` updater overload, AuthGate
      not fetching while signed out, duplicate Supabase subscription, backtester poll amplification.
- [ ] **5. React Compiler** — enable, measure, keep only if the suite and traces agree.
- [ ] **6. Decompose `ChartWorkspace.tsx`** — 27k lines, 109 `useState`, one 2,250-line JSX return.
      Leaf-first, one module per commit, full e2e after each.

## Results so far (phases 1–2, commit `f2eeae4`)

**Idle chart CPU: eliminated.** Measured on a genuinely visible page (the in-app preview renders
offscreen, where rAF is throttled to zero and any measurement is meaningless): **1,665 rAF frames
elapsed with 0 canvas paints**. Every one of those frames used to repaint every pane.

**Wheel zoom could never cancel page scroll.** `handleWheel` called `preventDefault()`, but it was
wired as React's `onWheel` prop, and React registers `wheel`/`touchstart`/`touchmove` on the root
with `passive: true` — verified directly in `node_modules/react-dom`. The call was a no-op that
logged a Chrome violation. Now a native `{ passive: false }` listener on the canvas;
`defaultPrevented` is `true`.

Server: ~1.5M redundant array comparisons and ~200k regex runs removed from a full scan; 1.4 MB of
synchronous font I/O removed from every PDF export; two independent TradingView requests
parallelised; three sequential Supabase round-trips moved off the sign-out path; Yahoo polling for
the SSE stream no longer scales with the number of viewers.

Bundle is flat (+1 KB) — expected, since phases 1–2 are CPU and server work.

## Notes / boundaries

- **`.next` corruption is real and cost me a false alarm.** A `next build`, the dev server on
  `:3000`, and the e2e run's own `next dev` on `:3100` all share one `.next`. Running them
  together produced 9 bogus e2e failures with empty pages and `ENOENT ... app-paths-manifest.json`.
  Clean run afterwards: 17/17. **Never edit files or build while the e2e suite is running.**
- **The 15 e2e failures are pre-existing.** Verified by stashing every change and re-running the
  full suite on baseline: identical count and identical spec list. They depend on a local Supabase
  at `127.0.0.1:8000` that is not running in this environment.
- **2.5 skipped on purpose.** The plan called for `React.cache` on `getActiveAdminCredentials`, but
  it is reached from `verifyAdminCookieValue`, which the password-**write** route also calls. Adding
  request-scoped caching on an auth path — where a stale read after a password change is the failure
  mode — is not worth avoiding one small `fs.readFile` on a low-traffic admin page. Better fixed by
  threading one read through the page, if it is worth doing at all.
- **Probes must be validated before they are believed.** My first idle measurement hooked
  `clearRect`, which `drawChart` never calls (it clears via `setTransform` + `fillRect`), so it
  reported a satisfying "0 paints" that meant nothing. The real signal is `setTransform`.
- Rules audited and found genuinely **clean** — do not "fix" them: `rerender-no-inline-components`,
  `rerender-lazy-state-init` (chart), `rendering-conditional-render`, `js-tosorted-immutable`,
  `bundle-analyzable-paths`, `async-cheap-condition-before-await`, `server-serialization`,
  `server-no-shared-module-state`. `lucide-react` is already handled by Next's built-in
  `optimizePackageImports`; touch handling is correct by design via `touch-action: none`.

## Found in passing — security, not performance

Surfaced during the audit, **not addressed here**, and more urgent than anything above:

1. `app/api/mcp/route.ts` is unauthenticated, and when `MARKET_DATA_URL` is set it reaches the
   backtester service directly (`lib/mcp/backtester.ts`), bypassing the bearer check and the
   per-user/per-IP rate limits in `app/api/backtester/runs/route.ts`. An anonymous caller can start
   backtest jobs.
2. `app/api/backtester/runs/[id]/*` (including `cancel`) has no auth check, only a UUID format test.
   Anyone holding a run UUID can read results or cancel someone else's run.

## Review

Phases 1–2 landed in `f2eeae4`. The change is deliberately ordered so the measurable wins are
banked in small, independently verifiable commits before phase 6 touches the structure of
`ChartWorkspace.tsx`; if that decomposition stalls, nothing here is lost.

Verification for this commit: `tsc` clean, ESLint clean, unit suite green, production build clean,
and the full e2e suite identical to baseline (114/15 before and after, same specs).
