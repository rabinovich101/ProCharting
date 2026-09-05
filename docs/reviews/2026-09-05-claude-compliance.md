# CLAUDE.md compliance review — 2026-09-05

Reviewed commit: `05de2f3` (`codex/fix-drawing-persistence`).

The code is **partially compliant**. Its feature-oriented structure, existing chart
services and pure helpers are a useful foundation. `chart-workspace.tsx` needs a
staged refactor, starting with account-layout synchronization: that area contains
three concrete defects. Splitting more JSX into files would leave those defects
and the component's broad state ownership intact.

This is a review and implementation plan. Application behavior was not changed.

## Governing rules and scope

- `CLAUDE.md` and `AGENTS.md`: investigate, plan/checklist, minimal scope, browser
  verification, architecture documentation, review, commit/push and cleanup.
- `docs/guidelines.md`: only the 13 listed documents and their active sections,
  with the project's overrides taking precedence.
- Vercel React best practices: effects, rendering boundaries, lazy loading and
  request deduplication, without adding SWR or another unrequested dependency.
- Deep review of the workspace's state, layout persistence, effects, rendering
  ownership, types and extracted boundaries; broader structural/static audit and
  representative API authentication, authorization, error and CI review.

This does not certify every service, database policy or deployment configuration.
CodeGraph supplied structural context; source/AST inspection, static checks,
existing tests and browser probes supplied supporting evidence. Source metrics
below describe source code, not a measured production bundle or rendering latency.

## Findings, in priority order

### 1. P1 — A slow initial cloud read can overwrite the saved account layout

**Location:** `app/procharts/features/chart/components/chart-workspace.tsx:14101–14108`;
related pull at `14015–14097`, default creation at `2812–2827` and `6332–6342`.

Authentication independently starts the cloud pull and an upload debounced by
800 ms. A fresh browser creates `layout-default` with the current timestamp. The
upload checks authentication but does not wait for account hydration or exclude
the untouched seed. If the pull is slow, the seed can overwrite the account's
existing default and clear another layout's active marker. A failed pull also
does not establish a safe basis for writing.

**Change:** gate writes on successful hydration for the current user; keep an
untouched seed separate from intentional edits. Test delayed and failed reads,
including an existing remote `layout-default` and a different remote active ID.
This is a correctness defect; active `ai-coding.md` §3 requires edge-case review,
and `error-handling.md` §1–§2 requires deliberate failure handling.

**Browser evidence:** with the cloud GET held for 2,501 ms, the app sent the
active-marker PATCH at +808 ms and uploaded the default BTCUSDT layout at +810 ms,
before the stored ETHUSDT layout was returned. The regression probe expecting no
early writes failed with exactly two mutations. All requests were locally mocked.

### 2. P1 — Account-layout synchronization carries data across account identities

**Location:** `app/procharts/features/chart/components/chart-workspace.tsx:14043–14048`;
bookkeeping at `3978–3982`, `14070–14071`, upload at `14133–14134`.

The pull merges the unscoped `procharting.chartLayouts` browser key into whichever
account is signed in. The upload then labels those layouts with the current user
ID. A browser previously used by account A can copy A's layouts into account B;
matching IDs can replace B's layout. During an in-page identity switch, the
already-restored flag and pushed timestamps also survive, so B's restoration can
be skipped or its writes suppressed. AST inspection confirmed that these refs
have no reset on account changes.

**Change:** partition account layouts and synchronization metadata by user ID;
cancel or invalidate old-account operations when identity changes. Define a
one-time migration/import path for legacy guest storage. Preserve intentionally
local drawing behavior as a separate concern. Active `security.md` §1/§3/§3.1
requires isolation and ownership checks. This finding concerns browser account
state, not a claim that Supabase row-level security is bypassed.

### 3. P1 — Backtest read/cancel routes authenticate without checking ownership

**Location:** `app/procharts/app/api/backtester/runs/[id]/cancel/route.ts:18–23`;
`app/procharts/lib/backtester-service.ts:101–110` and `backtester-auth.ts:12–16`.

Status, results, trades and cancellation accept a verified account and the supplied
run UUID. The proxy forwards no user identity or ownership proof. A user who
obtains another user's run ID can access or cancel that run. The auth helper
explicitly documents the capability-by-run-ID behavior, which does not satisfy
the active ownership requirement in `security.md:54–55` (§3/§3.1).

**Change:** persist run ownership and authorize the user/run pair at a shared
boundary before every read or mutation. Test two users and a run belonging to
only one of them. Keep this fix separate from the chart refactor.

### 4. P1 — Actual backtest export downloads bypass authentication

**Location:** `app/procharts/app/api/backtester/runs/[id]/export/[format]/route.ts:20–28`.

Authentication runs only for `?preflight=1`; an ordinary CSV/PDF download proxies
the supplied run UUID anonymously. Authenticating an optional preliminary request
does not authorize the actual download. The existing mocked test in
`app/procharts/tests/backtester-service.test.mts:892` confirms a request without
Authorization receives 200. This conflicts with active `security.md` §1/§3.

**Change:** authorize the download itself, including ownership. If browser anchor
navigation needs a token, use a short-lived token scoped to the user, run and
export operation. Test direct requests without preflight.

### 5. P2 — Deleting a saved layout never sends its cloud deletion

**Location:** `app/procharts/features/chart/components/chart-workspace.tsx:13954–13959`.

The `void supabase.from(...).update(...).eq(...).eq(...)` expression discards a lazy
PostgREST thenable. It does not execute the request. The layout disappears locally,
but its remote row remains and the next cloud pull restores it. A fake-fetch probe
against the installed Supabase SDK produced zero requests for this expression and
one request when the same query was awaited; no real account data was accessed.

**Change:** consume the query, inspect its error and retain a pending tombstone or
restore the local item when deletion fails. Test deletion followed by reload and
an offline/error response. Active `error-handling.md` §1–§2 also calls for proper
mutation failure feedback.

### 6. P2 — The workspace remains one very large state and lifecycle owner

**Location:** `app/procharts/features/chart/components/chart-workspace.tsx:3051`;
remaining types at `611–883`, `1959`, `4361`, `8992`; stage wiring at `15464`.

TypeScript AST inventory of this file:

| Measure | Current value |
| --- | ---: |
| File length | 15,567 lines |
| `ChartWorkspaceContent` length | 12,517 lines |
| Direct `useState` / `useRef` / `useEffect` calls | 114 / 95 / 49 |
| Functions and callbacks exceeding 30 lines | 139 |
| Local type/interface declarations | 33 |
| Props passed to `ChartStage` / `WatchlistPage` | 98 / 47 |
| Explicit `any` type nodes | 0 |
| Non-null assertions | 75 |

The active `ai-coding.md:123–125` requires functions of at most 30 lines and explicit
parameter/return contracts; `code.md:18` requires dedicated project type files.
The workspace therefore fails literal compliance. The 500-line rule applies to
context documents, not to component files; it is not the basis for this finding.

Extracted components and controller hooks have reduced file-level coupling, but
their state still predominantly lives on the workspace's React fiber. Merely
moving more functions into a hook called by the same component does not create a
render boundary. The existing architecture documentation already acknowledges
this. Broad prop surfaces and freshly created callbacks also limit shallow
memoization. These are structural risks, not a measured claim of dropped frames.

**Change:** extract cohesive state owners and pure domain modules in small steps,
then profile before adding memoization. Do not mechanically turn every 31-line
function into several fragments. If the strict length rule needs an exception
for renderer orchestration, record that explicitly in the project overrides in a
separate policy change; this review does not silently relax the rule.

### 7. P2 — Static enforcement does not cover important React failure modes

**Location:** `app/procharts/.eslintrc.cjs:17–27`; `.github/workflows/ci.yml:158–162`.

The app extends ESLint and TypeScript recommended rules, but enables neither
React Hooks rules nor the root config's explicit-function-return rule. Thus its
49 workspace effects are not checked for hook ordering or stale dependencies.
The root lint CI step is advisory (`|| echo ...`) and belongs to a job selected
for package changes; the app job does not run an equivalent comprehensive lint
gate. A passing CI badge is therefore not a complete compliance signal.

**Change:** establish a baseline, enable Rules of Hooks and exhaustive-deps checks,
review intentional ref-driven effects individually, and make the relevant app
checks blocking. Fix the existing failures before tightening gates. Active
`code.md` §1/§3 supports static enforcement; its excluded/unused CI examples are
not needed to justify this recommendation.

## Other compliance notes

- Workspace formatting fails the repository's Prettier settings. Format only the
  modules touched by each implementation step to avoid obscuring behavior changes.
- Some event names and return annotations do not meet the active naming/type
  guidance. Address these within the extracted modules, not in a broad rename.
- Backtester upstream errors intentionally pass through as `{ error: string }`
  while local failures use `{ error: { code, message } }`. This is documented in
  `ARCHITECTURE.md`, but still differs from active `error-handling.md` §3.1.
  Normalize failed responses or explicitly document a project-rule exception;
  preserve streaming successes, status and retry headers.

## What already follows the project direction

- Feature-oriented `features/chart/{components,lib,services,state,types,data}`
  boundaries fit the project's Bulletproof React direction without requiring a
  move into `src/` or imposing the excluded submodule's directory rules.
- The per-workspace Zustand provider is intentional and selector-based. Client
  fetch, SSE and WebSockets are explicitly allowed by the project overrides.
- Candle request pooling, snapshot/repair modules and WebSocket coordination
  already provide useful reusable boundaries. Reuse them instead of adding SWR.
- Replay derives truncated display panes while preserving live data. Pointer
  state uses refs and animation-frame coalescing; the canvas has a dirty flag.
- Auth, alert and icon dialogs use dynamic imports; the chart stage defers the
  indicator editor and Strategy Lab behind their open conditions.
- The project has meaningful chart unit and browser tests, shared API errors,
  distributed anonymous admission, trusted-proxy IP parsing and signed admin
  sessions. These strengths do not cover the missing regression cases above.

## Recommended implementation sequence

1. **Fix data isolation and persistence defects.** Add regressions for slow/failed
   hydration, A-to-B account changes, stale async completions and delete/reload.
   Make the account-layout lifecycle explicit. Handle backtester ownership and
   export authorization in a separate focused security change.
2. **Extract workspace domain contracts and pure layout operations.** Use the
   existing `features/chart/types` and `lib` directories for pane/layout/history
   types, snapshot validation, migrations and merging. Preserve storage schemas,
   drawing anchors and guest behavior; avoid new generic framework layers.
3. **Give account synchronization a cohesive controller.** It should own current
   user identity, hydration state, pending writes/deletes and cancellation.
   Avoid simply relocating the current independent effects unchanged.
4. **Move independently changing UI state to its owning components.** Start with
   watchlist/search and dialog state. Keep shared chart state deliberately shared.
   This creates actual React render boundaries; a larger hook on the workspace
   fiber would only shorten the file.
5. **Separate chart interaction and painting orchestration last.** Keep the
   existing renderer/services, expose narrow pane contracts, and retain ref/rAF
   behavior. Verify drawing anchors, multi-pane layouts, replay, drag/zoom,
   reconnect and account transitions after each slice. Profile representative
   multi-pane activity before adding memoization.
6. **Close enforcement gaps.** Resolve baseline type/lint failures, enable React
   checks, and gate applicable checks in CI. Update architecture and task records
   for each small change. Avoid a single large formatting/refactor commit.

## Verification

| Check | Result |
| --- | --- |
| App TypeScript check | Fails: existing TS2307 in `mdx-components.tsx:1`, missing `mdx/types` |
| App ESLint, 333 files | 6 errors, 449 warnings |
| Workspace ESLint | 0 errors, 75 non-null assertion warnings; React Hooks rules are absent |
| Workspace Prettier check | Fails |
| Eight chart-focused unit files | 34 tests passed |
| Four focused Chromium Playwright specs | 24 tests passed |
| New mocked hydration-race probe | Reproduced two writes before the delayed cloud read completed |
| Supabase deletion fake-fetch probe | Discarded builder: 0 requests; awaited builder: 1 request |
| Mocked anonymous backtester export test | 1 passed, confirming unauthenticated download returns 200 |

The six app lint errors are in `middleware.ts`, `playwright.config.ts` and the
admin-users, backtester, loading-states and signed-out-auth E2E files. Their rules
are constant conditions, import ordering, consistent type imports and unused
variables. These are baseline failures; this review changed documentation only.

The browser suite covered drawing persistence, watchlist layout persistence,
bar replay and deep-linked symbols. Native Next.js MCP diagnostics are unavailable
for the installed Next.js 15 development server; browser DevTools diagnostics
were gathered through Playwright/CDP instead. Passing the existing suite does not
invalidate the independently reproduced hydration bug. Account switching and
multi-user backtester authorization still need dedicated regression tests.

CDP recorded zero runtime exceptions and zero page errors. The isolated test
environment returned two HTTP 503 responses from `/api/indicators`; its backend
was intentionally unconfigured. All review-owned browser outputs, probes, traces,
logs and compiler caches were removed, and the temporary server was stopped.

Reproduction commands (run inside `app/procharts`, with task-specific temporary
paths for outputs and the TypeScript incremental cache):

```sh
rtk pnpm exec tsc --noEmit --incremental --tsBuildInfoFile <temporary-cache>
rtk pnpm exec eslint . --ext .ts,.tsx --format json --output-file <temporary-report>
rtk pnpm exec prettier --check features/chart/components/chart-workspace.tsx
rtk proxy node --experimental-strip-types --test tests/chart-workspace-store.test.mts tests/workspace-ui-state.test.mts tests/chart-layout-sync.test.mts tests/chart-history.test.mts tests/drawing-storage.test.mts tests/watchlist-columns.test.mts tests/watchlist-symbols.test.mts tests/replay.test.mts
rtk pnpm exec playwright test tests/e2e/drawing-persistence.spec.ts tests/e2e/watchlist-layout-persistence.spec.ts tests/e2e/bar-replay.spec.ts tests/e2e/deep-link-symbol.spec.ts --output=<temporary-output>
```

The temporary hydration probe used the existing mocked session/data setup with a
cloud layout GET delayed by 2.5 seconds and asserted that no layout PATCH/POST
occurred before the read settled. Its observed failure is preserved above; a
permanent regression test belongs with the implementation fix.
