# Compact Backtester Language Dropdown

Goal: replace the side-by-side ProScript/Python language radios in the `/backtester`
editor header with one compact native dropdown, saving horizontal space without changing
language state, per-language drafts, Python scope restrictions, persistence, or run behavior.

## Design and implementation plan

- Preserve the existing backtester palette, typography, 28px dense-control height, and
  native form behavior. The compact select is the only visual change; no new custom-menu
  component, animation, dependency, or application state is needed.
- Keep the visible option names `ProScript` and `Python Beta`, retain the accessible
  `Strategy language` label, and reuse the current `handleStrategyLanguageChange` path so
  switching to Python still forces selected-symbol scope and preserves both drafts.
- Remove only the now-unused radio-specific language styling and update the Python browser
  flow to exercise the select through its combobox semantics.

## Checklist

- [x] Inspect the current language control, shared dense-select styling, state handler,
      responsive layout assertions, and browser coverage.
- [x] Replace the language radio group with one accessible compact select.
- [x] Remove obsolete language-switcher CSS and update the E2E interaction assertions.
- [x] Run focused formatting, ESLint, TypeScript, and Backtester browser coverage.
- [x] Inspect desktop/mobile layout and browser console/network behavior with Playwright
      and DevTools-style diagnostics.
- [x] Record the review, remove generated artifacts, commit, push, and confirm a clean tree.

## Review

Implementation and verification completed on 2026-08-13.

- Replaced the two-button language fieldset with one native `select` using the existing
  dense 28px form-control styling. Its accessible name remains `Strategy language`, and
  the visible options remain `ProScript` and `Python Beta`.
- The existing language-change handler is unchanged, so separate drafts, persisted
  language, restored runs, selected-only Python behavior, diagnostics, and run clearing
  retain the same state path. No API, service, or architecture boundary changed, so
  `ARCHITECTURE.md` did not require an update.
- Removed the now-unused language-radio CSS and changed the Python E2E flow to select
  options through combobox semantics while retaining its draft, refresh, scope, malicious
  input, and mobile containment assertions.
- Focused Prettier, ESLint, TypeScript, and `git diff --check` pass. The targeted Python
  browser flow passes 1/1, and the complete Chromium Backtester suite passes 32/32.
- Manual browser inspection at 1280 x 800 and 390 x 844 confirmed the compact selector,
  native option switching, correct Python source/guide state, and zero horizontal overflow
  (`scrollWidth = innerWidth = 390`). Browser diagnostics reported no page or console
  errors. The manual fixture intentionally had no market-data process, so its universe
  request returned the expected 503; the routed Playwright flow completed without an
  application failure.

---

# Backtester USD Portfolio Capital

Goal: make ProScript `initial_capital` on `/backtester` represent one total USD
portfolio budget, rather than silently multiplying that budget by the number of
requested stocks, and verify every Net Profit amount and percentage from execution
through presentation.

## Investigation and invariants

- The ProScript engine already interprets `initial_capital` as account currency for
  one execution: position notional is `equity * position_size`, share quantity is
  `notional / entryPrice`, and dollar P&L is `priceChange * quantity` less commissions.
- The durable worker currently reuses that unchanged program for every target, so a
  `$10,000` source run over ten stocks simulates `$100,000` of independent capital and
  sums those ten accounts into the USD Net Profit tile.
- Treat the configured value as one frozen USD budget. Divide it equally by the
  requested target count before each per-symbol execution, then apply `position_size`
  inside that allocation. Fractional shares remain supported by the existing engine.
- A failed, cancelled, or not-yet-processed target keeps its allocation as idle cash:
  it contributes zero P&L, while the overall Net Profit percentage retains the full
  configured portfolio capital as its denominator.
- Preserve per-symbol return percentages, trade statistics, cache-only execution,
  target ordering, resume/idempotency, API shapes, and all completed historical runs.
  Version the changed durable execution semantics so an active legacy run can resume
  without mixing old per-stock capital with new portfolio allocation.
- Keep the single-symbol Strategy Lab and MCP `backtest_proscript` behavior unchanged;
  their one execution already uses the configured USD capital correctly.

## Checklist

- [x] Trace `initial_capital` from ProScript compilation through position quantity,
      trade P&L, durable per-symbol execution, summary aggregation, and UI formatting.
- [x] Identify the multiplication bug and define total-budget, failed-slice, and
      backward-compatibility semantics.
- [x] Add version-aware portfolio-capital allocation to the durable worker while
      preserving legacy run resumption.
- [x] Make aggregate Net Profit percentage use the frozen total USD capital for the new
      engine semantics, including partial, failed, and cancelled runs.
- [x] Add focused deterministic tests proving a `$10,000` two-stock run allocates
      `$5,000` per stock, sums exact dollar P&L, and reports return against `$10,000`.
- [x] Update the shared `/backtester` Language guide, market-data documentation, and
      `ARCHITECTURE.md` with the USD portfolio-capital contract and engine version.
- [x] Run focused formatting, lint, TypeScript, market-data/backtester tests, and the
      production build; fix only regressions caused by this task.
- [x] Verify `/backtester` with Playwright and browser DevTools, including the guide,
      Net Profit money/percentage presentation, console, and failed requests.
- [x] Remove task-created browser/test artifacts and stop task-started processes.
- [x] Independently review the math and final diff, run `git diff --check`, complete the
      review below, commit the task-only changes, push, and report preserved pre-existing
      worktree changes separately.

## Review

Implementation and verification completed on 2026-08-12.

- Durable `proscript-v2` runs now treat `initial_capital` as one total USD portfolio
  budget. Each frozen target receives an equal sleeve and `position_size` is applied
  inside that sleeve. Net Profit remains summed USD trade P&L, while its percentage
  is measured against the full configured budget; failed, cancelled, and unprocessed
  sleeves therefore remain cash rather than disappearing from the denominator.
- Active `proscript-v1` runs remain resumable with their original full-capital-per-symbol
  execution and successful-row denominator, so a recovered run cannot mix capital
  models. Completed historical runs remain unchanged and must be rerun for v2 results.
- Cancellation finalization now covers every durable path. Queued cancellations persist
  a terminal zero summary immediately, and stale cancelled runs rebuild counters and
  summary from stored rows before internal trade sketches are stripped. The recovery is
  idempotent behind `status = 'cancelled' and summary is null`.
- The Overview exposes the engine version and distinct v2/legacy disclosures, and the
  Language guide, service README, and architecture contract explain the USD equal-sleeve
  model and its static—not synchronized portfolio-equity—scope.
- Deterministic coverage proves `$10,000` over two targets with `position_size = 50%`
  creates `$5,000` sleeves, buys 250 shares at `$10`, earns `$250` per successful sleeve
  at `$11`, reports `$500 / $10,000 = 5%` when both succeed, and `$250 / $10,000 = 2.5%`
  when one slice fails or a partially completed run is recovered after cancellation.
- The full market-data suite passes with 137 passes and one intentional host-dependent
  skip. Market-data TypeScript/build, the complete app test suite, app TypeScript,
  focused ESLint, the Next production build, and the full Chromium Backtester Playwright
  suite pass. Final browser/DevTools-style inspection showed `Net Profit $1,000.00 10.00%`,
  `proscript-v2`, the USD guide/disclosure, no overflow, and no actionable console,
  page, response, or request errors.
- Two independent read-only reviews confirmed the allocation math, v1 compatibility,
  and cancellation concurrency/idempotency after the stale-cancellation gap found by
  the first final review was fixed. Temporary screenshots/results, browser sessions,
  and the task-started server were removed; `.env` and `AGENTS.md` were not changed.

---

# Sandboxed Python Strategies for `/backtester`

Goal: add Python as a selected-symbol beta language on `/backtester` without executing user code in the browser, Next.js process, market-data process, or Python service. A dedicated internal Python service will parse an intentionally bounded `procharting` Python SDK with `ast`, lower it to ProScript v1, and return the lowered source. The existing versioned ProScript compiler and execution engine remain the sole candle/trading runtime, preserving deterministic metrics and trade-ledger behavior.

## Investigation and security decisions

- The current page sends one source string through the Next proxy; the market-data API validates it, stores a frozen source/hash/engine version, and the worker compiles once per run before applying the same program to each symbol. The result and export contracts do not need a second implementation.
- `strategy_language` must be durable run identity, returned by the API, included in idempotency comparisons, and paired with a language-specific engine version. Missing language remains `proscript` for backward compatibility.
- Python v1 is restricted to selected-symbol runs at the API and database layers. Full-universe Python is deliberately rejected until throughput is measured.
- The Python boundary is an AST compiler, not `exec`, `eval`, bytecode loading, a shell, or an unrestricted interpreter. It accepts only one exact `from procharting import ...` surface, numeric/string literals, bounded series expressions, strategy configuration, and order/risk calls. Imports of OS/network/process modules, attribute access, subscripting, function/class definitions, loops, comprehensions, lambdas, async/yield, file access, reflection, and dunder access are structurally impossible.
- The service receives source only—never credentials, database access, candles, user identity, or host paths. The Node client uses a short timeout and bounded response validation; a missing/unhealthy compiler rejects new Python jobs before they enter the durable queue.
- Compose gives the compiler no network stack or host port. Market-data reaches its bounded HTTP contract through a shared Unix socket mounted read-only on the client; the runner is non-root and read-only, drops every Linux capability, enables `no-new-privileges`, and bounds memory, CPU, PIDs, concurrency, logs, and writable tmpfs space.
- Admission recompiles the returned ProScript authoritatively and atomically stores that exact lowering with the original Python. Workers and cancellation recovery never contact the compiler, so queued jobs are deterministic across compiler outages and upgrades.
- ProScript remains the default and keeps its existing local diagnostics. Python source is stored separately in browser storage, uses a safe starter template, and the UI labels the restricted SDK and selected-symbol limit explicitly.

## Checklist

- [x] Capture focused pre-change test/typecheck/build baselines and confirm the new branch starts clean.
- [x] Add the stdlib-only Python AST compiler service, documented SDK contract, health/compile HTTP boundaries, request/AST/output limits, and malicious-input unit tests.
- [x] Add the hardened non-root/read-only, networkless compiler image and Unix-socket transport with CPU, memory, PID, concurrency, capability, privilege, and port restrictions.
- [x] Add focused Python 3.12 CI coverage for compiler tests, bytecode validation,
      production-image construction, non-root metadata, and a hardened HTTP smoke run.
- [x] Add a bounded market-data Python compiler client with explicit unavailable/validation errors, runtime-version pinning, timeouts, and response validation tests.
- [x] Add migration `014` for durable language/lowered-source identity, database-enforced language, selected-only, and source-shape rules, plus readiness checks.
- [x] Extend run parsing, frozen-request identity, hashing/version selection, API resources, worker compilation, retry recovery, MCP types, and tests while preserving omitted-language ProScript compatibility.
- [x] Preserve the existing positional CSV contract by appending `strategy_language` as the final column, with focused Python and ProScript export coverage.
- [x] Add `ProScript | Python (Beta)` controls, per-language drafts, starter source, selected-only scope behavior, API serialization, restored-run language, and accessible security/SDK guidance.
- [x] Update focused browser mocks and tests for Python selection, draft preservation, selected-only enforcement, payload language, restored runs, and ProScript regression behavior.
- [x] Close the final security review findings with authenticated create admission,
      bounded proxy/service bodies, per-account/IP/global throttles, compiler-aware
      readiness, and drift-proof language-column migration/readiness checks.
- [x] Re-run the focused abuse, migration, readiness, and browser authorization
      coverage after the final security hardening.
- [x] Run Python security/unit tests, market-data tests/build, app tests/typecheck/lint/format/build, migration checks, Docker image/Compose validation, and `git diff --check`.
- [x] Exercise `/backtester` with Playwright and DevTools on desktop/mobile, including a mocked successful Python run and malicious-source rejection; verify console, page errors, failed requests, accessibility, and layout.
- [x] Update `ARCHITECTURE.md`, remove generated browser/container artifacts, and complete the review below.
- [x] Commit, push, and confirm the final worktree is clean.

## Review

Implementation and verification completed on 2026-08-13.

- ProScript remains the default language. Python is an explicitly labelled AST-only beta
  for selected-symbol runs, with a bounded SDK starter/guide, separate browser drafts,
  disabled full-universe selection, durable language restoration, and the engine identity
  `python-ast-v1+proscript-v2` exposed in results.
- Python source is never executed. The stdlib-only compiler accepts a narrow
  `procharting` AST, rejects executable Python features and unsafe imports, and lowers
  accepted input to ProScript. Admission recompiles and atomically stores that exact
  lowering; workers and recovery execute only the frozen ProScript through the existing
  versioned engine.
- The compiler has no host port or network stack and receives no credentials, candles,
  user identity, or host paths. Its production image runs as UID/GID 10001 with a
  read-only root, all capabilities dropped, `no-new-privileges`, bounded CPU, memory,
  PIDs, concurrency, logs, and tmpfs, and Unix-socket-only access from market-data.
- Creating a run now requires a server-verified Supabase bearer session. Credentials are
  never forwarded to market-data. The Next boundary enforces pre-authentication and
  verified per-account/IP/global rate and concurrency limits, a bounded body and deadline,
  cancelled rejected streams, and retry-safe 401/503 behavior. Forwarded addresses are
  ignored unless a deployment explicitly names one proxy-sanitized header; malformed
  addresses share the fail-closed `unknown` bucket. MCP bearer tokens require HTTPS or
  loopback HTTP.
- Migration `014` stores `strategy_language` plus the frozen lowering and enforces valid
  language/engine pairs, selected-only Python, and a non-empty lowering no larger than
  100,000 bytes. A disposable PostgreSQL 15 run passed pristine application, idempotent
  rerun, nullable/default and same-named-constraint drift repair, all four canonical
  validated constraints, valid ProScript/Python inserts, rejection of full-universe,
  wrong-engine, whitespace, oversized, and mismatched-lowering rows, plus fail-closed
  rollback for incompatible language and lowering column types.
- The Python compiler/server suite passes 39/39 and every source passes bytecode
  validation. The hardened production-image health/compile smoke, both Compose
  validations, and the deployment harness pass. The market-data suite reports 166 passes
  with one expected macOS-only `flock` skip, and its TypeScript build passes.
- All 13 app test stages pass, including 56/56 tests from the TAP-reporting stages and
  19/19 MCP backtester tests. App TypeScript, focused ESLint, Prettier, and the production
  build pass with all 22 pages generated. Final Chromium coverage passes 32/32 with no
  failures, retries, or skips.
- Authenticated mobile browser/DevTools QA at 390 x 844 verified the Python starter and
  guide, malicious-import rejection, independent drafts, selected-only behavior, a
  successful 202-to-results flow, language/engine restoration after refresh, exact money
  and percentage rendering, no horizontal overflow, and no actionable console, page, or
  network errors. Direct anonymous creation returned JSON 401 and an actual 131,073-byte
  request returned 413.
- Two independent reviews found no high/critical security issue or release blocker.
  Generated screenshots/results, Python caches, browser sessions, task-started servers,
  and disposable migration containers were removed; `.env` and `AGENTS.md` were not
  modified.

---

# Next.js Architecture Refactor — Phase 2

Goal: continue from the completed route-to-feature move and finish the remaining
production architecture work without changing UI, routes, request/response contracts,
storage keys, canvas behavior, authentication, or user-visible interactions.

## Current-state assessment and guardrails

- The current branch already leaves `/`, `/scanner`, and `/backtester` as thin App Router
  composition files and moves their client implementations under `features/`. That work is
  the baseline; it must not be repeated or reverted.
- The remaining hotspots are `ChartWorkspace.tsx` (27,133 lines), `ScannerClient.tsx`
  (2,113), `BacktesterClient.tsx` (1,290), `BacktesterResults.tsx` (1,008), and generic
  admin route views. The chart workspace mixes domain types, persistence constants, pure
  geometry/render models, browser services, and React orchestration in one module.
- Preserve the chart terminal's exact CSS selectors, `data-*` QA hooks, canvas draw order,
  portaled overlay targets, keyboard/focus behavior, and localStorage keys. Pure extraction
  is preferred over rewriting state logic.
- Keep Server Components at the route boundary. Client-only browser services and hooks may
  not leak into server modules; server-only admin/Supabase code may not leak into clients.
- The app has Tailwind v4 but no current shadcn registry/configuration. Add only the small
  shadcn foundation needed by genuinely generic controls. Trading/chart-specific rails,
  menus, canvases, selectors, and native-dialog workflows remain domain components.
- Do not alter `.env`, visual design tokens, API payloads, package public exports, or
  independently deployable workspace packages unless validation exposes a direct issue.

## Checklist

### 1. Baseline and boundaries

- [x] Inspect Git state, manifests, App Router routes, feature tree, shadcn/Tailwind setup,
      CodeGraph health, existing architecture notes, and file-size hotspots.
- [x] Confirm the already-completed feature move and identify only the remaining seams.
- [x] Record a clean validation baseline before phase-two edits: root lint, TypeScript,
      and workspace tests all pass at the phase-two starting commit.

### 2. Shared generic UI

- [x] Add the minimal shadcn configuration, `cn` utility, and generic primitives required
      by the admin forms; keep the generated DOM elements and existing admin CSS contract.
- [x] Replace appropriate generic admin form controls with those primitives while leaving
      chart/scanner/backtester domain UI unchanged.
- [x] Verify admin login, settings, users, keyboard focus, and responsive rendering.

### 3. Chart feature decomposition

- [x] Move browser account-tracking transport into a chart feature service.
- [x] Move the cohesive candle/market request types out of the client component without
      creating cross-feature barrels or runtime cycles.
- [x] Move symbol venue parsing, endpoint maps, timeframe/layout configuration, and
      market-data fetching/normalization into feature-local services/utilities.
- [x] Review pure geometry/drawing render-model seams and keep the canvas painter together:
      those helpers share its coordinate environment and splitting them now would add a
      wide artificial parameter surface rather than a stable abstraction.
- [x] Keep `ChartWorkspace` as the stateful composition owner, but remove unrelated pure
      infrastructure so its remaining responsibility is React orchestration/rendering.

### 4. Scanner and backtester decomposition

- [x] Extract scanner request/export/query helpers and focused presentation sections from
      `ScannerClient` while preserving filter state, pagination, presets, and export flow.
- [x] Extract backtester result types/formatters plus symbol, trade, and empty-state panels;
      keep polling/recovery/cancellation in its existing state owner to preserve behavior.
- [x] Keep each route file metadata/composition-only and keep feature imports directional.

### 5. Documentation and verification

- [x] Update `ARCHITECTURE.md` with only newly verified boundaries and dependency rules.
- [x] Run focused formatting, ESLint, TypeScript, unit/integration tests after each slice.
- [x] Run final root/app lint, type-check, tests, and production builds; fix all regressions.
- [x] Run Playwright across `/`, `/scanner`, `/backtester`, auth/admin, drawings, indicators,
      replay, and responsive paths, then inspect console/page/network errors with DevTools.
- [x] Remove generated screenshots, traces, downloads, test results, and task-started servers.
- [x] Complete the review below, inspect `git diff`, run `git diff --check`, commit, push,
      and confirm the task-owned worktree is clean.

## Review

Implementation and verification completed on 2026-08-12.

### Architecture delivered

- The App Router pages remain thin route/composition boundaries. Phase two removes
  additional infrastructure and presentation concerns from the feature-level hotspots
  without changing routes, CSS selectors, `data-*` hooks, request payloads, storage keys,
  canvas draw order, or authentication behavior.
- `ChartWorkspace` now imports cohesive chart layout, timeframe, venue, market type,
  market-data transport/normalization, and account-tracking modules from
  `features/chart/{lib,services,types}`. The stateful painter and pointer/keyboard
  orchestration stay together because separating their shared coordinate environment
  would create a broad, fragile parameter boundary.
- `ScannerClient` delegates its header, notices, table-view bar, results table,
  search-param/filter migration helpers, browser requests, and downloads to focused
  feature-local modules. Filter state, presets, pagination, cancellation, and auth/session
  coordination remain in the state owner.
- `BacktesterResults` delegates symbols, trades, empty state, column definitions, and pure
  result presentation to focused modules. Polling, recovery, cancellation, and exports
  retain their existing owner and service contracts.
- A minimal copy-owned shadcn/ui foundation now provides `Button`, `Input`, `cn`, and
  registry configuration. Generic admin forms use legacy-compatible variants that render
  the same native tags and preserve the existing CSS/focus contract. Default variants map
  to the established product palette; domain-specific chart, scanner, and backtester
  controls remain domain components.
- Browser transport/storage modules are guarded with `client-only`, preventing a future
  Server Component from importing DOM, local-storage, or relative-URL fetch behavior.
  `ARCHITECTURE.md` records these boundaries and reconciles older auth/access prose with
  the current OAuth-only, free-`1d`/free-drawings account policy.

### Verification

- Final root ESLint and TypeScript checks pass. All workspace tests pass, and all 12 app
  test scripts pass, including scanner/export, replay, strategy, symbol-expression,
  layout-sync, stock-provider, backtester proxy, and MCP coverage.
- The workspace production build passes. The Next.js production build compiles, lints,
  type-checks, and generates all 22 static pages successfully.
- The complete Chromium Playwright run produced 89 passes and 14 failures. An isolated
  detached worktree at the exact pre-phase-two commit
  `6157e6eb3a7c895475371ecbc0d8a220750be9d4` produced the same 25 focused results — 11
  passes and the identical 14 failing titles — proving there are no refactor-only browser
  regressions. The two custom-indicator failures are existing unmocked account-sync 401
  console assertions; the remaining signed-out/Strategy Lab expectations predate the
  documented account/free-tier policy.
- Passing browser coverage includes admin, backtester, replay, scanner, drawing anchors,
  indicator pane sizing, and stock-symbol behavior. Final DevTools checks on `/`,
  `/scanner`, `/backtester`, and `/admin` at desktop and 390×844 mobile sizes found no
  warning/error console entries, failed same-origin resource requests, or document-level
  horizontal overflow. The chart canvas rendered at real dimensions, scanner results and
  auth walls rendered, and admin form tags, required/autocomplete semantics, focus order,
  and mobile containment remained intact.
- The expected existing multiple-lockfile, missing Next ESLint plugin, and Node
  module-type warnings remain unchanged. Generated Playwright traces/results were removed,
  task-started browser tabs and servers were closed, and `.env` plus `AGENTS.md` were not
  modified.

### Review outcome

An independent read-only diff review found no current behavior, route, state, import/export,
or admin styling regression. Its two preventive findings — incomplete shadcn semantic
colors and unenforced browser-only service boundaries — were addressed and revalidated.
The remaining large chart state owner is deliberate, documented debt rather than an
untested mechanical split.

---

# Site-wide Logo Replacement

Goal: replace the remaining legacy letter marks on Scanner, Backtester, and Admin with the same new vector logo already rendered on the main chart page, while preserving each page's contextual title and responsive layout.

## Investigation and invariants

- The main chart renders `/procharts_logo_transparent_vector.svg` inside `.chart-brand-badge`.
- Scanner and Backtester still render a single-letter `P`; the Admin top bar renders `PC`.
- The vector contains white lettering, so light page headers require a compact dark frame for readable contrast; the existing dark Admin surface does not.
- Keep route behavior, navigation, page titles, and product-area labels unchanged.

## Checklist

- [x] Inventory every route-level legacy logo and confirm the main-page asset.
- [x] Replace the Scanner letter mark with the new vector logo and preserve the `Screener` label.
- [x] Replace the Backtester letter mark and duplicate brand text with the new vector logo.
- [x] Replace the Admin `PC` mark with the new vector logo and preserve the Admin/operations copy.
- [x] Define responsive sizing and contrast in the affected CSS.
- [x] Update `ARCHITECTURE.md` with the site-wide brand-asset rule.
- [x] Run focused formatting, lint, TypeScript, and relevant tests.
- [x] Exercise `/`, `/scanner`, `/backtester`, and `/admin` with Playwright at desktop and mobile sizes; inspect image loading, console, and failed requests with DevTools.
- [x] Remove generated browser artifacts and stop task-started processes.
- [x] Review the diff, run `git diff --check`, complete the review below, commit, push, and confirm a clean worktree.

## Review

Implementation and verification completed on 2026-08-12.

- Scanner, Backtester, and the authenticated Admin top bar now load the exact
  `/procharts_logo_transparent_vector.svg` asset used by the main chart. The two
  light feature headers use small dark frames so the vector's white lettering
  remains readable; existing page-area labels and navigation are unchanged.
- Focused ESLint, the full app TypeScript check, Scanner tests, Backtester CSV
  tests, and the Next.js production build pass. The authenticated Admin
  Playwright suite passes 7/7 with a new assertion that the logo is visible,
  uses the canonical path, and decodes successfully.
- Playwright/DevTools checks at 1440×900 and 390×844 confirm the chart, Scanner,
  and Backtester images decode at their native 2100×520 dimensions, stay visible,
  and introduce no horizontal overflow. The protected Admin rendering is covered
  by its login suite. The logo request returned HTTP 200.
- Browser console errors were limited to the blocked Google Tag Manager host and
  the locally unavailable Backtester universe service (HTTP 503); neither is
  caused by the logo change. Both browser sessions and the task-started production
  server were closed, with no new screenshot or test-result artifact left in the
  worktree.

---

# Shared Transparent Logo Follow-up

Goal: remove the Scanner and Backtester logo backgrounds so the logo renders transparently like the main chart, and make every route consume one shared logo definition instead of repeating the asset path and image markup.

## Investigation and invariants

- Four route-level consumers render the same asset: Chart, Scanner, Backtester, and Admin.
- Scanner and Backtester are the only consumers with an added dark frame; their page headers are otherwise light.
- Preserve each consumer's existing dimensions, responsive sizing, decorative semantics, page labels, and navigation.
- Keep the vector readable on light surfaces with the existing main-chart drop-shadow treatment, without adding a filled background.

## Checklist

- [x] Inventory every current logo consumer and its sizing/contrast behavior.
- [x] Add one shared `ProChartingLogo` component backed by one exported asset-path constant.
- [x] Migrate Chart, Scanner, Backtester, and Admin to the shared logo component.
- [x] Remove Scanner and Backtester frame wrappers/backgrounds while preserving responsive dimensions.
- [x] Update `ARCHITECTURE.md` with the shared brand component boundary.
- [x] Run focused ESLint, TypeScript, tests, and the production build.
- [x] Verify all four routes at desktop and mobile sizes with Playwright/DevTools, including transparent backgrounds, image decode, requests, and overflow.
- [x] Remove browser/test artifacts and stop task-started processes.
- [x] Review the final diff, run `git diff --check`, commit, push, and confirm a clean worktree.

## Review

Implementation and verification completed on 2026-08-12.

- Added `components/brand-logo.tsx`, which owns the only runtime image element
  and `PROCHARTING_LOGO_SRC` asset-path constant. Chart, Scanner, Backtester,
  and Admin now pass only their sizing class to `ProChartingLogo`.
- Removed the Scanner and Backtester frame elements, filled backgrounds,
  padding, and rounded corners. Their transparent images retain the main
  chart's outline shadow so the white vector lettering remains legible on the
  light headers; desktop and mobile dimensions are unchanged.
- Focused ESLint, the full app TypeScript check, Scanner tests, Backtester CSV
  tests, the production build, the Admin Playwright suite (7/7), and the
  focused main-chart logo Playwright test (1/1) pass.
- Browser checks at 1440×900 and 390×844 confirmed transparent image and parent
  backgrounds for Scanner and Backtester, successful 2100×520 SVG decoding,
  no horizontal overflow, and HTTP 200/304 logo responses. The main chart
  remained transparent; authenticated Admin rendering was verified by its
  passing login suite.
- The browser session and task-started production server were closed, and the
  temporary visual-QA screenshot was deleted.

---

# Backtester CSV Symbol Import

Goal: let a trader import a scanner-exported CSV in the backtester symbol picker and use its stock symbols as the exact selected-symbol universe for the next run.

## Investigation and design decisions

- The scanner CSV contract is UTF-8 with an optional BOM, CRLF rows, RFC-style quoted cells, and a `Symbol` heading. The importer should also accept common `Ticker`, `Stock symbol`, and `Ticker symbol` headings without changing the scanner exporter.
- Selected backtests already send an ordered `symbols` array from `BacktesterClient` and the service accepts 1–500 unique normalized symbols. No API, worker, database, or run-resource change is required.
- CSV import belongs in `UniverseSelectorDialog`, which already owns the selection draft and its 500-symbol limit. Applying the dialog remains the only operation that changes the page-level selection.
- A successful import replaces the dialog draft so the resulting backtest universe matches the file exactly. The dialog will switch to “Show selected” for immediate inspection before Apply.
- Parsing stays pure and client-safe: handle quoted commas/newlines/doubled quotes, ignore blank rows, normalize TradingView class shares such as `BRK.B` to Yahoo's `BRK-B`, deduplicate symbols in file order, reject malformed symbols, and report duplicates, invalid rows, and unique symbols beyond the 500 cap.
- A missing recognized header, malformed CSV, unreadable file, oversized file, or a file with no valid symbols leaves the current draft unchanged and shows an actionable error. Files are rejected before reading above 50 MiB, and parsed rows stay within the scanner's 128-column/50,000-row export contract.
- Visual direction: preserve the existing light trading-workbench palette, typography, spacing, and modal structure. The one signature interaction is a compact CSV “receipt” row showing the filename and import accounting; no page redesign or new visual system is introduced.

## Checklist

- [x] Create a dedicated feature branch from the current clean commit.
- [x] Add a small pure scanner-compatible CSV parser with explicit result/error contracts.
- [x] Add focused unit coverage for scanner CSVs, quoted cells/newlines, header aliases, normalization, duplicates, blank/invalid rows, malformed input, missing headers, empty selections, and the 500-symbol cap.
- [x] Add an accessible CSV file control to the existing universe selector and replace its draft only after a successful parse.
- [x] Show an import receipt with selected, duplicate, invalid, and overflow counts; preserve the current selection on import errors.
- [x] Keep the dialog responsive, keyboard-operable, and visually consistent with the existing backtester workbench.
- [x] Add Playwright coverage that uploads an in-memory scanner CSV, inspects the selected set, applies it, and verifies the exact symbols sent in a selected backtest request.
- [x] Update `ARCHITECTURE.md` with the new client-side CSV import boundary and unchanged backend contract.
- [x] Run focused parser tests, ESLint, Prettier, app TypeScript, `git diff --check`, and relevant repository tests.
- [x] Run the complete backtester Playwright suite plus a browser/DevTools pass for responsive layout, accessibility state, console errors, and failed backtester requests.
- [x] Remove generated browser/test artifacts, review the final diff, complete the review below, commit, push, and confirm the worktree is clean.

## Review

Implementation and verification completed on 2026-08-12.

- The universe dialog now accepts scanner CSV files through a keyboard-operable file control. A successful import replaces only the dialog draft, switches to the selected-symbol review, carries optional company/exchange metadata, and displays a receipt for selected, duplicate, invalid, and overflow rows. Apply remains the sole page-level commit point.
- The feature-local parser accepts the scanner's BOM/CRLF/quoted-cell output plus common symbol/name/exchange header aliases. It preserves file order, canonicalizes class shares to Yahoo symbols, deduplicates before the 500-symbol cap, and retains first-row metadata.
- File work is bounded before and during parsing: uploads above 50 MiB are rejected before `File.text()`, stale reads are discarded before parsing, rows are consumed incrementally, and the scanner's 128-column/50,000-row limits are enforced. Failures preserve the prior draft, and Apply is disabled while a read is pending.
- The parser suite passes 11/11. The complete app test chain, focused ESLint, app TypeScript, focused Prettier, `git diff --check`, and the 22-page production build pass. The repository's existing module-type, multiple-lockfile, and missing Next ESLint-plugin warnings remain unchanged.
- The complete backtester Chromium suite passes 30/30. Coverage includes keyboard upload, live pending state and focus, non-destructive malformed/oversized failures, `BRK.B` to `BRK-B` request handoff, exact selected-symbol payload, 390px containment, short-height wheel scrolling, console/page errors, and failed backtester responses. A separate in-app browser/DevTools pass loaded `/backtester` at 200 with no warning/error console entries or horizontal document overflow; the expected signed-out wall and unconfigured local universe remained unchanged.
- `ARCHITECTURE.md` records the client-only import boundary and unchanged run API/worker contract. Generated CSV/browser/test artifacts and task-started servers were removed; `.env`, `.env.local`, `AGENTS.md`, and the pre-existing `.playwright-mcp` directory were not modified.
- Independent implementation and UX/accessibility reviews found no remaining actionable issue after the class-share, resource-bound, pending-read, live-region, and short-height scrolling corrections.

# Behavior-Preserving Next.js Architecture Refactor

Goal: reorganize the production Next.js application into explicit feature modules, leave App Router files focused on routing/composition, improve TypeScript and dependency hygiene, and preserve every existing route, DOM/CSS contract, interaction, calculation, request/response shape, persistence key, and server/client boundary.

## Repository assessment and architecture strategy

- The repository is a pnpm 10 monorepo. `app/procharts` is a Next.js 15.4.5 / React 19.1 App Router application; `packages/*` are independently built charting, renderer, data, utility, price, ProScript, and MCP packages; `services/market-data` is an independently deployed Node 22/PostgreSQL service.
- The workspace packages and market-data service already have useful deployment and dependency boundaries. Do not impose the Next.js feature layout on them or merge independently deployable code merely for uniformity.
- The main architecture problem is inside `app/procharts`: route modules own large client implementations, feature UI is split between `app/`, `components/`, and a flat `lib/`, and the chart route is a 28,840-line client module whose `Home` component spans roughly 18,900 lines.
- Use `app/` only for Next.js route contracts, metadata, layouts, middleware, and route handlers. Move page implementations under `features/<domain>/` while preserving the exact client boundary at the interactive workspace component.
- Prefer direct imports over new barrel files. Keep `@/` as the application alias. Keep server-only modules visibly server-owned, and do not make client modules import a server module through a feature index.
- Preserve all CSS selectors/classes and rendered markup. CSS modules may move with their owning feature, but their contents and generated class usage must remain unchanged.
- Preserve all local/session-storage keys, authentication behavior, Supabase/Redis/market-data semantics, provider fallbacks, analytics, route URLs, API payloads, error/loading states, and public package exports.
- Refactor incrementally. After each feature move or extraction, run focused TypeScript/lint/tests before touching the next area. If a cleaner abstraction would require changing runtime behavior, retain the current behavior and record the debt.

## Baseline before edits

- [x] Inspect the root/app manifests, pnpm lock/workspace files, TypeScript configs, Next config, ESLint configs, middleware, layouts/pages, route handlers, state/data layers, tests, CI, package boundaries, and current Git state.
- [x] Verify CodeGraph is healthy and map the highest-impact symbols and dependency paths (207 indexed files, no detected local import cycles).
- [x] Record file hotspots: chart route 28,840 lines; indicators 4,895; scanner page 3,222; market-data backtests 2,327; backtester client 2,271; ProScript runtime/compiler 2,022; admin users page 816.
- [x] Run the behavior baseline: workspace tests pass; workspace/app builds pass; all 12 app test scripts pass (35 TAP cases plus nine assertion suites); app production build generates 22/22 static pages.
- [x] Record known baseline debt: root typecheck has one TS7053 fixture error in `indicator-pane-sizes.spec.ts:226`; root lint has 250 errors and four warnings in legacy package sources; the app tests emit module-type warnings; Next reports multiple lockfiles and a missing Next ESLint plugin.

## Implementation checklist

### 1. Establish feature and route boundaries

- [x] Create a dedicated `codex/` refactor branch from the current clean, pushed HEAD.
- [x] Move the chart workspace out of `app/page.tsx` into `features/chart/components/` and leave a minimal route-composition page.
- [x] Move chart-owned generated icon/emoji data and generators' output references into the chart feature; preserve generated values exactly.
- [x] Extract safe, top-level chart presentation primitives/configuration from the workspace only where they have a cohesive responsibility and no hidden state coupling.
- [x] Move the scanner workspace and unchanged CSS module into `features/scanner/`; leave `/scanner/page.tsx` as metadata/composition only.
- [x] Split scanner preset persistence from the stateful workspace without changing its storage key, validation, merge order, cap, serialized presets, pagination, exports, or table columns; keep the tightly coupled filter configuration in the workspace to minimize risk.
- [x] Move the backtester client, selector, API client, and unchanged CSS module into `features/backtester/`; retain `/backtester/page.tsx` as the route contract.
- [x] Split the backtester result panels/presentation helpers from orchestration where the existing prop boundary is explicit; preserve polling, recovery, cancellation, exports, sorting, and storage semantics.
- [x] Move account-gating/auth UI and browser-auth helpers under `features/auth/`, updating consumers without changing OAuth or signed-out behavior.
- [x] Move strategy/indicator feature UI to domain-owned feature directories only where imports remain one-directional; avoid a shared barrel or a new client boundary.
- [x] Split the admin users server data-access/model code from its route view so the route retains authentication/metadata/composition and the Supabase query contract stays byte-for-byte equivalent.

### 2. Type and dependency hygiene

- [x] Keep Server Components as the default route layer and verify every interactive workspace still owns its original `'use client'` boundary.
- [x] Convert moved type-only dependencies to `import type`, remove obsolete imports/exports, and keep feature dependencies directed toward shared `lib/` infrastructure rather than across unrelated features.
- [x] Fix the pre-existing Playwright fixture TS7053 error without changing the assertion or runtime flow so the repository typecheck can pass.
- [x] Resolve strict package lint findings with type-safe annotations/guards and no runtime algorithm changes; do not suppress rules with `any`, `eslint-disable`, or TypeScript ignore directives.
- [x] Re-run an import-cycle check and use CodeGraph impact checks on moved public/internal symbols before final validation.

### 3. Documentation and verification

- [x] Update `ARCHITECTURE.md` with the verified monorepo boundaries, feature layout, route composition rule, client/server dependency direction, and intentional remaining monolith boundaries.
- [x] Run formatting/diff checks and focused tests after every slice; compare diagnostics with the baseline and fix every introduced issue.
- [x] Run final workspace TypeScript, lint, tests, and production build using existing pnpm scripts.
- [x] Run the complete app unit/integration scripts and production Next.js build.
- [x] Run the relevant Chromium Playwright suites for `/`, `/scanner`, `/backtester`, auth gating, admin users, charts/drawings/replay/indicators, and responsive behavior.
- [x] Use a real browser plus DevTools evidence to check routes, console/page errors, failed same-origin requests, responsive layout, controls, canvas rendering, and API contracts.
- [x] Compare rendered DOM/accessibility hooks, persisted state keys, route table, and API response behavior against the baseline where tests expose them.
- [x] Remove task-generated Playwright screenshots/traces/downloads/browser profiles and stop task-started servers; do not touch `.env` or user-owned artifacts.
- [x] Complete the review below, inspect the final diff, run `git diff --check`, commit, push, and confirm a clean task-owned worktree.

## Review

Completed on 2026-08-12.

- **Architecture problems found:** the chart, scanner, and backtester routes mixed App
  Router contracts with very large client implementations; feature UI and browser-auth
  helpers were split across `app/`, `components/`, and `lib/`; the admin users route mixed
  server data access with view composition; and the root lint command did not cover the
  full production surface.
- **Architecture implemented:** route pages now remain thin Server Component composition
  modules, while client ownership lives under `features/chart`, `features/scanner`, and
  `features/backtester`. Auth, strategy, and indicator UI now have explicit feature homes.
  Admin user queries stay in a server-only route-owned data module. Direct imports retain
  the `app -> features -> shared infrastructure` dependency direction without new barrels.
- **Major refactors:** extracted eight stateless chart presentation modules, scanner
  configuration and preset persistence, backtester result presentation, and the admin
  users model/query pipeline. Moved feature-owned CSS and generated chart data with their
  owners. Expanded strict lint coverage and resolved the existing package/type diagnostics
  with typed guards and annotations rather than suppressions.
- **Behavior preservation:** CSS selectors, rendered labels/ARIA hooks, client boundaries,
  persistence keys, auth/account gates, scanner filters/presets, backtester polling and
  recovery, API shapes, calculations, and package exports remain unchanged. Independent
  AST/token and package differential reviews found no concrete runtime, DOM, styling,
  callback, or public-interface regression. CodeGraph reports 221 indexed files and the
  final dependency audit reports zero unresolved imports, cycles, or feature-to-route
  edges.
- **Validation:** root lint, TypeScript, workspace tests, all 12 app test scripts, the
  workspace build, and the Next production build pass; Next generated 22/22 pages. Focused
  Chromium runs pass for backtester (29/29), admin users (7/7), and all scanner cases. The
  full Chromium run passes 89/103. A clean `aaba793` worktree fails the exact same remaining
  14 test IDs in the same order (two unmocked chart-layout 401 console checks, ten stale
  signed-out entitlement expectations, and two account-gated Strategy Lab expectations),
  proving there are zero refactor-only failures in those specs.
- **Real-browser verification:** the production bundle was checked at desktop and 390x844
  on `/`, `/scanner`, `/backtester`, and `/admin/users`. The chart canvas rendered, route
  shells and account dialogs were present, `/admin/users` redirected to the protected admin
  login, every route stayed within the viewport, and DevTools reported no page errors or
  warnings. Temporary browser, Playwright, and baseline-worktree artifacts were removed;
  `.env` and `AGENTS.md` were not modified.
- **Remaining architecture debt:** `ChartWorkspace` deliberately remains a large stateful
  orchestrator because further splitting would carry materially greater regression risk.
  The 14 stale browser expectations should be reconciled with the current account-tier
  contract in a separate test-maintenance change; existing Next lockfile/ESLint-plugin and
  Node module-type warnings are also unchanged baseline configuration debt.

---

# Scanner CSV/PDF Result Export

Goal: give the authenticated scanner the same CSV/PDF download affordance as the backtester while exporting the complete current scan, not only the rows already appended by infinite scrolling.

## Implementation direction

- Keep the scanner's active filters, asset groups, search, sort, and selected table view as the report source of truth.
- Reuse the existing scanner query and table-value contracts so the screen, CSV, and PDF cannot drift in their result semantics.
- Generate both artifacts on the Node server. CSV remains spreadsheet-friendly; PDF uses the same Unicode-capable PDFKit/DejaVu stack already proven by the backtester service, without adding a reporting library to the browser bundle.
- Keep the UI change compact: the same two text buttons, pending state, accessible status, and actionable error treatment used by the backtester.

## Checklist

- [x] Trace the backtester export flow, scanner query/pagination path, table-view columns, responsive toolbar, and existing scanner Playwright harness.
- [x] Extract the scanner's shared table-value/export-column contract without changing its visible rows or filters.
- [x] Share the server-side scanner query executor between the normal paginated route and the new full-result export route.
- [x] Add validated CSV/PDF report generation and a bounded scanner export endpoint with safe filenames and download headers.
- [x] Add the CSV/PDF action cluster, pending/error/live-status behavior, cancellation cleanup, and responsive styling to `/scanner`.
- [x] Add focused formatter/report tests and Playwright coverage for request fidelity, both downloads, accessibility, and mobile layout.
- [x] Update `ARCHITECTURE.md` with the scanner export boundary and full-result behavior.
- [x] Run focused tests, lint/type/build checks, Playwright, and real-browser DevTools verification; remove generated artifacts.
- [x] Complete the review below, commit, push, and confirm a clean task-owned worktree.

## Review

Completed on 2026-08-12.

- Added backtester-style CSV and PDF buttons to `/scanner`. The selected scanner filters, markets, search, sort, preset title, and table view are sent to an account-authenticated server export route; result rows are recomputed on the server so the artifact includes the complete scan rather than only the infinite-scroll rows already loaded in the browser.
- The normal scanner endpoint and export endpoint share one query executor and one table formatting contract. Dynamic S/R columns reconnect only to their validated filter, symbols include company names, strict exports fail on missing providers or unresolved historical series, and server-owned value formats prevent the browser from changing report semantics.
- CSV is UTF-8 with BOM/CRLF and formula hardening for provider-controlled text, including leading whitespace/control characters and currency values. CSV generation yields and observes cancellation. PDF uses PDFKit with DejaVu Unicode fonts, landscape A4 pagination, repeated headings/footers, a 16-column readability limit, and one in-flight PDF per process.
- Export work is bounded before expensive operations: CSV/PDF row and cell caps, historical-series candidate/request budgets that account for retries and feed fallback, one active export per user, per-IP rate/concurrency limits, and a six-export global process cap. Request cancellation propagates through providers, historical-series work, CSV, and PDF generation.
- Verification passed: 10 scanner-export unit tests; scanner query, slope, and S/R tests; focused ESLint and `git diff --check`; the production Next.js build; and all 25 Chromium scanner Playwright tests. Real-browser checks downloaded an 11,498-result CSV and an AAPL PDF with HTTP 200, confirmed unauthenticated export returns 401 and a 17-column PDF returns 413, showed both controls at 390×844 with no horizontal overflow, and reported no page errors. The PDF was rendered through Poppler and visually checked for readable aligned headers, rows, and footer.
- Temporary CSV/PDF/render files, Playwright results, browser sessions, the authentication stub, and development servers were removed. `.env` was not modified.

---

# Public Hosted MCP Installation

Goal: make ProCharting's already-public Streamable HTTP MCP endpoint the clearest default installation path so Codex and Claude users can connect from any directory without cloning, building, or running the repository locally.

## Checklist

- [x] Confirm the current Codex Streamable HTTP configuration syntax in official OpenAI documentation.
- [x] Trace the hosted `/api/mcp` route and confirm the architecture already defines it as a public, stateless endpoint.
- [x] Verify the production endpoint with MCP initialize, tool discovery, and a harmless read-only tool call.
- [x] Rewrite the README MCP installation flow so public hosted setup comes first, `add` is clearly installation, `get` is clearly verification, and Claude uses user scope.
- [x] Keep local stdio installation as the explicit privacy/self-hosting alternative and make local/hosted server naming consistent.
- [x] Validate every documented Codex and Claude command against the installed CLI help without changing persistent user configuration.
- [x] Run focused MCP tests/build checks and browser/DevTools verification against the public deployment.
- [x] Decide whether `ARCHITECTURE.md` needs an update; avoid duplicating information if its public-endpoint contract is already complete.
- [x] Complete the review below, remove generated browser artifacts, commit, push, and confirm a clean worktree.

## Review

Completed on 2026-08-12.

- The production endpoint `https://procharts.thefiscalwire.com/api/mcp` is publicly reachable without authentication. The official MCP JavaScript client negotiated the protocol, discovered eight tools, and completed `get_us_backtest_guide` with `isError: false`.
- `README.md` now makes hosted Streamable HTTP the recommended installation, explains that `mcp add` registers and `mcp get` only inspects, documents the official Codex CLI prerequisite, and gives Claude `user` scope so the registration works from every directory.
- The canonical hosted name is `procharting`; local stdio examples now use `procharting-local`. Existing `procharting-remote` registrations remain valid, and the migration/collision note prevents users from overwriting an existing local registration accidentally.
- The public write boundary is explicit: scan, validation, single-symbol backtesting, and read-only durable tools are public; starting and cancelling durable multi-symbol runs stay opt-in. Public availability does not alter ProCharting's license.
- `ARCHITECTURE.md` already described the public stateless route. Its transport paragraph now records the newly verified CORS boundary: native/server MCP clients connect directly, while browser JavaScript needs a server-side connector.
- Verification passed: 18 focused MCP durable-tool tests; the stdio MCP bundle build; an external initialize/tools-list/tool-call protocol probe; a non-persistent Codex Streamable HTTP config parse; Prettier and `git diff --check`; and a production Playwright plus Chrome DevTools Protocol smoke with HTTP 200, one rendered canvas, no bad same-origin responses, no non-cancelled request failures, and no page errors. Camoufox was also attempted, but its safety layer stopped on the optional Cloudflare analytics hostname failing DNS resolution; the same-origin Playwright/CDP verification was unaffected.

---

# TradingView Right Price-Scale Typography Parity

Goal: make the right-side price scale and live-price badge use the same deliberate color and typographic weight as TradingView, while preserving ProCharting's existing scale geometry, up/down colors, responsiveness, and saved settings.

## Design direction

- **Color:** retain the established TradingView bull/bear fills (`#089981` / `#f23645`) and calibrate the ordinary scale text plus live-price text against the current TradingView reference in both light and dark themes.
- **Type:** keep the existing canvas-safe Rubik/system UI stack and current 14px desktop / 13px compact sizing; change only the measured weight/foreground treatment needed for parity.
- **Layout:** keep the current dynamic axis width, 8px outer inset, right alignment, label heights, countdown hierarchy, and overlap rules unchanged.
- **Signature:** the live market price should read as the scale's clearest value through TradingView-like contrast and emphasis, without adding decoration.

## Checklist

- [x] Trace the main-canvas price-scale and live-price rendering path, current palette, prior TradingView benchmark, and existing browser coverage.
- [x] Inspect the current TradingView right price scale and live-price badge at desktop size, recording color and font-weight evidence.
- [x] Compare ProCharting in light and dark themes and isolate the smallest styling mismatch.
- [x] Implement the price-scale typography adjustment without changing chart geometry or behavior.
- [x] Add focused Playwright/devtools-visible assertions for the right-axis text color and weight contract.
- [x] Update `ARCHITECTURE.md` with the confirmed canvas typography contract.
- [x] Run focused static/build checks and Playwright coverage.
- [x] Verify the finished chart in browser DevTools at desktop and compact widths in light and dark themes.
- [x] Complete the review below, remove generated browser artifacts, commit, push, and confirm a clean worktree.

## Review

Completed on 2026-08-11.

- Live TradingView canvas inspection measured ordinary right-axis prices at regular `400` weight with `#0F0F0F` in light mode and `#B8B8B8` in dark mode. Its last-price value stays white/`400` on the shared `#089981` up or `#F23645` down fill in both themes.
- ProCharting now uses those foreground tokens for the main and indicator price scales and keeps the last-price text white in dark mode instead of the previous near-black purple. The existing 14px desktop / 13px compact sizing, axis width, alignment, label geometry, and price-line behavior are unchanged.
- Added `data-price-scale-*` renderer diagnostics and a focused two-theme Playwright assertion for tick color/weight, last-price color/weight, and the unchanged semantic fill.
- The production Next.js build, focused page lint, and two focused Chromium price-scale tests pass. Standalone lint of the entire pre-existing `signed-out-auth.spec.ts` still reports its unrelated unused `priceScaleLabelCountBeforeIndicators` variable at line 815; linting the test with that existing rule violation excluded passes.
- Browser/DevTools QA passed at 1440×900 and 390×844 in light and dark themes: the expected tokens reached the live canvas, the price badge remained legible and visually regular, horizontal overflow stayed at zero, and fresh sessions reported no page errors.

---

# Transparent Main Chart Logo Correction

Goal: remove the visible rounded background from the chart logo while preserving its responsive footprint, alpha-following contour, and polished gloss directly on the transparent SVG artwork.

## Correction checklist

- [x] Confirm from the supplied screenshot and CSS that the unwanted rectangle comes from the badge wrapper, not the SVG.
- [x] Remove the wrapper background, border, radius, backdrop blur, and card shadow without changing chart spacing.
- [x] Clip the gloss sweep to the SVG silhouette so it appears only inside the logo artwork.
- [x] Strengthen focused Playwright coverage for a transparent wrapper and masked gloss.
- [x] Update `ARCHITECTURE.md` to document the transparent overlay contract.
- [x] Run focused Playwright/build checks and browser/DevTools QA against the supplied light-theme case at desktop/mobile layouts.
- [x] Record the review, clean generated artifacts, commit, push, and confirm a clean worktree.

## Correction review

Completed on 2026-08-11.

- Confirmed from the supplied production screenshot that the unwanted navy capsule was produced by `.chart-brand-badge`; the SVG itself remains transparent and unchanged.
- Removed the wrapper's background, border, radius, backdrop blur, and box shadow. The wrapper retains only its existing responsive dimensions so chart and indicator spacing do not move.
- Rebuilt the one-shot gloss as an SVG-masked highlight. It can paint only inside the logo's letters and icon, while the existing navy/cyan `drop-shadow()` contour continues to follow the artwork's alpha channel.
- Added Playwright assertions for `background-image: none`, no border, no box shadow, a present SVG mask, and multiple contour layers. The focused stock suite passes 7/7 and the production Next.js build passes.
- In-app browser/DevTools QA passed at 1440×900, 390×844, and 360×800 in the screenshot's light theme. At every size the wrapper computed to a transparent background, 0px border, and no shadow; the logo stayed within the viewport with zero horizontal overflow.
- Browser screenshots showed only the logo artwork over the chart. No console warning/error appeared, and the temporary browser tab, viewport override, development server, and generated Playwright artifacts were cleaned up.

---

# Main Chart Logo Letter Backplate

Goal: make the transparent ProCharts artwork remain clearly separated from the chart by adding a CSS-only contour that follows every opaque SVG shape, without replacing or modifying the supplied vector asset.

## Follow-up checklist

- [x] Confirm the supplied SVG is transparent vector artwork and identify the smallest theme-safe styling change.
- [x] Add a restrained navy alpha-following contour and cyan edge highlight to the logo.
- [x] Add focused browser coverage for the computed logo treatment.
- [x] Update the chart-overlay styling contract in `ARCHITECTURE.md`.
- [x] Run focused Playwright/build checks and verify desktop/mobile light/dark rendering in browser DevTools.
- [x] Record the review, remove generated browser artifacts, commit, push, and confirm only unrelated user changes remain.

## Follow-up review

Completed on 2026-08-11.

- Kept the supplied 2100×520 transparent vector unchanged; no replacement SVG is required.
- Added three small CSS `drop-shadow()` layers to the rendered image: two navy layers form the letter/icon backing and one low-opacity cyan layer provides the polished edge.
- Extended the focused stock Playwright contract to verify that multiple alpha-following layers reach the browser. The full stock suite passes 7/7 and the production Next.js build passes.
- Browser/DevTools QA passed at 1440×900, 390×844, and 360×800 in light and dark themes. The badge remains 140×34px on desktop and 132×32px on mobile, stays inside every viewport, preserves the chart canvas, and introduces no horizontal overflow.
- The SVG loaded successfully with HTTP 200/304 responses. No application console or runtime errors appeared; the sole console error was the isolated environment's inability to resolve the optional Google Tag Manager host.
- The browser session and local development server were closed, and no generated Playwright artifacts remain in the worktree.

---

# Main Chart Logo Polish

Goal: replace the main chart's Buy/Sell controls with the supplied ProCharts vector logo, keep the instrument legend compact, and give the brand mark a polished gloss treatment that stays legible, responsive, and accessible across chart themes.

## Design direction

- **Palette:** midnight glass `#061426`, ProCharts blue `#2563EB`, cyan `#16B8EA`, teal `#14D9B0`, and highlight white `#FFFFFF`.
- **Type:** no new interface font; the supplied vector wordmark remains the brand voice while the chart retains its existing dense utility typography.
- **Layout:** reuse the exact second row below the OHLC legend instead of adding another overlay.

  ```text
  [ Symbol · timeframe   O / H / L / C ]
  [      polished ProCharts wordmark     ]
  ```

- **Signature:** a dark, theme-safe glass plate with a crisp upper rim and one restrained diagonal light sweep. The treatment uses the logo's own market-blue/cyan/teal colors instead of a generic frosted-glass palette.

## Checklist

- [x] Inspect the main-chart legend, Buy/Sell controls, saved chart-setting path, supplied SVG, responsive CSS, and Playwright setup.
- [x] Replace the Buy/Sell controls with the accessible ProCharts logo without introducing a new interactive affordance.
- [x] Rename the user-facing visibility control from Buy/Sell buttons to the chart logo and keep the legend/indicator spacing correct.
- [x] Add a compact glossy treatment, responsive sizing, and a `prefers-reduced-motion` fallback.
- [x] Add focused Playwright coverage proving the logo renders and the retired Buy/Sell controls do not.
- [x] Document the chart-overlay branding behavior in `ARCHITECTURE.md`.
- [x] Run TypeScript/static checks, focused Playwright, and browser/DevTools verification at desktop and mobile sizes.
- [x] Remove generated browser artifacts, record the review below, commit, push, and confirm the task-owned worktree changes are clean.

## Review

Completed on 2026-08-11.

- Replaced the primary chart pane's Buy/Sell actions with the supplied ProCharts SVG in a non-interactive, theme-safe brand badge. Secondary split panes do not duplicate the logo.
- Added a midnight glass backing, static rim highlight, one-shot gloss sweep, reduced-motion fallback, and 140×34px / 132×32px responsive sizing.
- Renamed the saved setting to `showChartLogo`; older layouts migrate the former `showBuySellButtons` preference without restoring trade actions.
- Kept indicator legends clear of the brand badge, including extra wrap-aware offsets at 430px, 390px, and 360px.
- Updated the stock Playwright contract and architecture notes. The stock suite passes 7/7; the production Next.js build and focused ESLint pass.
- Browser/DevTools QA passed at 1440×900, 1024×768, 768×900, 430×932, 390×844, and 360×800 in light and dark themes: the SVG loaded at its native 2100×520 size, the badge stayed inside the viewport, the canvas remained visible, horizontal overflow stayed at zero, and no console warning/error or runtime overlay appeared.
- A repository-wide standalone `tsc --noEmit` still reports the pre-existing `tests/e2e/indicator-pane-sizes.spec.ts:226` TS7053 fixture-typing error; the edited files report no new type error and Next's production type/build pass succeeds.
- Generated Playwright failure artifacts were removed by the final passing run; the manual browser tab and development server were closed.

---

# Production OHLCV Repairs

Goal: close the production-audit findings without fabricating market data: reject malformed upstream candles, preserve and remove existing invalid rows before enforcing database invariants, re-fetch only trustworthy replacements, reconcile affected metadata, and reduce the server's root-disk/runtime risk.

## Repair checklist

- [x] Re-read the completed audit evidence and confirm the local worktree is clean.
- [x] Trace the provider, gap-fill, backfill, external-ingest, and PostgreSQL write paths.
- [x] Add one shared strict candle validator for finite values, positive OHLC, non-negative volume, and valid high/low envelopes.
- [x] Make provider fetch paths omit and log invalid bars with venue, symbol, interval, time, provider, and reason; make external ingest reject invalid input.
- [x] Keep a final invariant assertion inside `upsertCandles` so no caller can bypass validation.
- [x] Add focused unit/integration tests for valid zero-volume bars and every invalid-candle category.
- [x] Add an idempotent migration that quarantines invalid rows, removes them from the serving table, and installs equivalent PostgreSQL `CHECK` constraints.
- [x] Add a targeted repair command that re-fetches quarantined keys and restores only exact, valid provider bars, leaving unresolved keys as chart gaps.
- [x] Add a market-data container healthcheck and bounded Docker JSON-log retention.
- [x] Update the stale stock/index Playwright expectations for the current guest-tier UI and add an explicit six-field OHLCV contract assertion.
- [x] Connect to production through the configured SSH path without printing secrets or modifying `.env`.
- [x] Back up/count the affected rows, deploy the migration and service, run the targeted re-fetch, and prove the serving table has zero invalid rows.
- [x] Recompute VSH `30m` bounds, create/reconcile LMT `1w` state if needed, and diagnose AAPL `1d` cursor provenance before changing it.
- [x] Inspect root-disk consumers and reclaim only unused Docker/cache/log data; configure durable retention and re-check free space.
- [x] Inspect the pooler listener/firewall and remote `TEST/` ownership; change them only when the safe intended state is provable.
- [x] Evaluate the guarded multi-interval backfill after the repair; intentionally defer it as separate archive-capacity work and record why it is unsafe to start in this rollout.
- [x] Run the market-data tests/build, relevant app checks, Playwright, and browser DevTools verification.
- [x] Update `ARCHITECTURE.md` with the validated write boundary, quarantine/repair flow, and runtime safeguards.
- [x] Complete the review below, commit, push, remove generated test artifacts, and confirm no task-owned worktree changes remain.

## Repair review

Repair date: 2026-08-11.

### Verdict

The production OHLCV integrity repair passes. The serving table now contains zero malformed candles, all four database invariants are validated, every tested lake/app response follows the strict oldest-first `[time, open, high, low, close, volume]` contract, and the production AAPL and S&P 500 charts render matching OHLC and Volume legends. No additional integrity fix is needed for this rollout.

The 59 provider-invalid or unavailable quarantined timestamps intentionally remain chart gaps. Inventing or interpolating replacement market data would violate the repair goal.

### Production migration and targeted repair

- Migration `013_market_candles_integrity.sql` completed in one transaction. It copied all 61 pre-existing invalid rows to `market_candles_quarantine`, removed them from `market_candles`, and installed the finite-OHLCV, positive-OHLC, non-negative-volume, and high/low-envelope checks.
- The targeted exact-timestamp Yahoo repair processed all 61 audit rows: two AEMD daily candles were restored, 59 remained unresolved, and none were skipped. Both repaired keys are present in `market_candles`; zero unresolved keys are present there.
- A full serving-table predicate check returned `invalid_serving=0`. All four constraints exist with `convalidated=true`.
- The quarantine audit trail remains complete: 61 total rows, two with `repaired_at`, and 59 unresolved rows with the provider reason and attempt metadata retained.
- VSH `30m` bounds were reconciled to `1595856600000` through `1786116600000`. LMT `1w` state was created with bounds `18000000` through `1786046668000`. AAPL `1d` was correctly left unchanged because its newer served bound and older contiguous backfill cursor have different documented meanings.

### Runtime and storage

- The deployed market-data container is `running` and `healthy`, has zero restarts, returns HTTP 200 with `{"ok":true,"db":"up"}`, and is localhost-bound on port 8080. Its Docker JSON logs are limited to three 10 MB files.
- The app returns HTTP 200 on localhost:3000, PostgreSQL accepts connections, and the Supabase pooler is healthy with zero restarts. Pooler ports 5432 and 6543 are localhost-only and its logs use the same three-by-10 MB retention.
- Root usage fell from the audited 92% to 77%; after the final build-cache cleanup it has 6.8 GB free. PostgreSQL remains bind-mounted at `/home/ooo/procharts-supabase/runtime/volumes/db/data` on the dedicated 1.6 TB disk, which is 1% used with about 1.6 TB free.
- The untracked remote `TEST/` directory was moved recoverably to `/home/ooo/procharts-supabase/runtime/quarantine/runner-TEST-20260811T152200Z`. The pre-hardening runtime Compose backup remains at `/home/ooo/procharts-supabase/runtime/quarantine/supabase-docker-compose.pre-pooler-hardening-20260811T152200Z.yml`.

### Data and end-to-end verification

- Market-data verification passed: 132 tests passed, one macOS-only test skipped, zero failed; TypeScript and Docker builds passed; the deployment harness passed; and the migration was applied twice to disposable PostgreSQL with one valid row retained, four malformed rows quarantined, and all constraints validated.
- The updated stock/index Playwright suite passed 7/7 locally. `git diff --check`, Compose validation, and the market-data deployment health gates passed.
- Production app requests for AAPL `1d`, S&P 500 `1d`, VSH `30m`, and LMT `1w` each returned HTTP 200 with 1,000 strictly valid tuples. The direct lake reported AAPL, S&P 500, and LMT from `db`; VSH was `mixed` after a valid current-tail fill. Valid zero-volume S&P 500 and VSH bars remained present.
- Stored latest-row samples matched the served tuple order and invariants. Examples included AAPL `[1786455000000,307.75,309.970001220703,305.670013427734,306.234985351562,7448060]` and VSH `[1786463950000,33.3619003295898,33.3619003295898,33.3619003295898,33.3619003295898,0]`.
- The production Playwright/CDP smoke passed for AAPL and `^GSPC`: both returned 1,000 valid tuples, rendered OHLC and Volume legends, and produced no application console or page errors. The test environment could not resolve optional Google Tag Manager and Cloudflare analytics hosts; both same-origin chart/data paths were unaffected and HTTP 200.

### Backfill decision and cleanup

- No full-market backfill or deployment process is running. The universe-wide 12,690-symbol by 11-interval archive expansion was deliberately not started: it is separate coverage work, is expected to run for days, can add tens of gigabytes even in Yahoo-only mode, and the runner has no continuous disk stop while Docker root has only 6.8 GB free.
- Current stock ingestion-state coverage remains 12,494 daily states, four `30m`, two `1h`, two `4h`, one `12h`, and four weekly states; missing intervals should be scheduled only after adding stronger root/data-disk capacity controls. This deferral does not weaken the completed write-time or database integrity guarantees.
- The deployment bundle, SSH askpass helper, audit helper, temporary runtime Compose copy, Playwright/browser sessions, and unused Docker build cache were removed. `.env` was not modified or printed. The unrelated user-owned `app/procharts/public/procharts_logo_transparent_vector.svg` remains untouched and untracked.

---

# Production OHLCV Storage Audit

Goal: verify, without manually changing production data, that the deployed market-data lake follows the documented plan: PostgreSQL is on the dedicated data volume, every stored candle has time/open/high/low/close/volume, ingestion progress is coherent, and the service and application paths are healthy.

## Checklist

- [x] Read the local market-data architecture, schema, service contract, and deployment layout.
- [x] Confirm the intended durable record is `[time, open, high, low, close, volume]` for stock/index candles and that crypto remains direct-upstream by design.
- [x] Connect through the configured SSH jump host without exposing credentials.
- [x] Verify the dedicated database filesystem, bind mount, capacity, free space, and inode headroom.
- [x] Verify the market-data, PostgreSQL, Next.js, and tunnel processes and health endpoints.
- [x] Inspect the production candle schema, keys, constraints, RLS, grants, and ingestion metadata.
- [x] Measure candle rows, table size, series coverage, time coverage, and newest ingestion time.
- [x] Run bounded read-only integrity checks for OHLCV values, timestamps, keys, ingestion state, and fetch windows.
- [x] Sample cached and current stock/index endpoint rows and validate tuple shape and order.
- [x] Exercise the real production lake through the current app with browser network, console, and rendered-legend checks.
- [x] Run the market-data tests/build and the relevant Playwright stock/index flow.
- [x] Document the newly confirmed candle-validation boundary in `ARCHITECTURE.md`.
- [x] Record evidence, limitations, root causes, and the final pass/fail assessment below.
- [x] Commit and push the audit record, then confirm the local worktree is clean.

## Review

Audit date: 2026-08-11.

### Verdict

The core persistence and serving path passes: candles are durable PostgreSQL rows on the intended data disk, the schema contains complete OHLCV fields, and the lake/app/browser path is healthy. The deployment does **not** fully pass the plan because 61 stored candles violate OHLC price semantics, the multi-interval backfill is largely incomplete, the VM root filesystem is 92% full, and the existing stock-symbol Playwright suite is stale against the current guest-tier UI.

### Durable storage and schema

- PostgreSQL data is bind-mounted from `/home/ooo/procharts-supabase/runtime/volumes/db/data` to `/var/lib/postgresql/data` on `/dev/sdb1` (ext4, `rw,noatime`). It is not an in-memory cache or a directory of loose candle files.
- The dedicated disk is 1.6 TB with about 1.5 TB free; capacity and inode use are both about 1%.
- `market_candles` contains exactly 34,626,597 rows and uses about 5.7 GB including indexes.
- Every row has non-null `venue`, `symbol`, `interval`, `time`, `open`, `high`, `low`, `close`, `volume`, and `ingested_at`. The primary key is `(venue,symbol,interval,time)`; supported venues/intervals and positive timestamps are constrained.
- RLS is enabled on the candle, fetch-window, and ingestion-state tables; access is limited to PostgreSQL ownership and `service_role`.
- Crypto is intentionally outside this lake and still uses the direct Binance/Bybit paths.

### Data integrity

One exact scan of all 34,626,597 rows found zero NULLs, non-finite numbers, negative volumes, invalid venues/intervals, non-positive timestamps, timestamps more than one day in the future, or future ingestion timestamps. The primary key prevents duplicate series timestamps.

It did find 61 unique invalid candles across 26 stock symbols:

- 34 rows contain at least one non-positive OHLC price.
- 16 rows have a high below `greatest(open, close, low)`.
- 12 rows have a low above `least(open, close, high)`.
- One row overlaps two categories; 60 rows are daily and one is PLTR hourly.
- The largest concentrations are ATLX (15), RCAT (9), RDIB (7), and SHEL (4).
- Patterns include all-zero/zero-low sparse-security bars, tiny floating-point envelope inversions, and several material upstream envelope errors. All were written during the August 7–8 bulk backfill.

The immediate root cause is confirmed: provider/backfill values are checked for finiteness, but the write path and database do not enforce positive OHLC values, high/low envelopes, or non-negative volume. That lets malformed upstream rows reach the upsert. Whether each bad row originated in the provider payload or normalization remains unproven.

The global minimum timestamp is a valid LMT weekly candle at `1970-01-01T05:00:00Z`, not timestamp corruption. Its OHLCV is `1.802147 / 2.147239 / 1.802147 / 2.147239 / 705138`.

### Backfill and metadata coverage

- There are 12,507 ingestion states for 12,495 symbols. Production is broadly populated only for stock daily data: 12,494 stock `1d` states plus one index `1d` state.
- Non-daily coverage is only 12 states total: four `30m`, two `1h`, two `4h`, one `12h`, and three `1w`. There are no states for `1m`, `5m`, `15m`, `8h`, or `1M`.
- The documented 12,690-symbol × 11-interval run represents 139,590 logical stock series, so the full multi-interval archive has not been completed.
- All 135 states with null bounds are also the 135 states without candles, consistent with unavailable/unsupported markers. No partial-null, reversed, invalid-provider, or future-updated states were found.
- All 12,964 fetch-window rows pass venue, interval, provider, range, count, and timestamp validation.
- VSH `30m` has an older disjoint candle cluster than its certified state anchor; that is allowed by the documented contiguous-anchor design. AAPL `1d` has a contiguous tail cursor behind `newest_time`, and LMT `1w` appears to have candles without a state; both merit follow-up but did not break serving.

### Runtime and end-to-end verification

- All 12 expected containers are running. Supabase PostgreSQL is healthy with zero restarts; market-data is running with zero restarts, serves `GET /health` as HTTP 200 with `{"ok":true,"db":"up"}`, and logs show successful requests with the worker enabled.
- The Next.js app listens on localhost:3000 and returns HTTP 200; the Cloudflare tunnel is active.
- A cached historical AAPL request returned `X-Market-Data-Source: db`; current AAPL and index tails returned `mixed`/`upstream`, matching the planned database-first gap-fill behavior.
- Direct lake and browser-side validation both returned six finite numeric `[ms,o,h,l,c,v]` fields in strict oldest-first order with valid sampled OHLC envelopes and non-negative volume.
- The browser rendered live AAPL values (`O 307.75`, `H 309.97`, `L 305.67`, `C 306.27`, `Vol 7.34M`), every observed `/api/stocks` request returned HTTP 200, and DevTools reported no page errors.
- These GET checks use the lake's normal contract, which may persist a missing/stale tail by design; no manual SQL writes or service/container changes were made.

### Verification results

- Market-data tests: 121 passed, zero failed, one macOS-only `flock` test skipped.
- Market-data TypeScript build: passed.
- Existing `stock-symbols.spec.ts` Playwright run: six failed. The loaded chart and OHLCV path worked, but assertions still expect the pre-guest-tier DOM (joined legend text, unrestricted `30m` selection, and old details visibility). This is a test-maintenance failure separate from production candle storage.
- A current-browser CDP smoke test against the tunneled production lake passed tuple, ordering, rendered legend, HTTP status, console, and page-error checks.
- Generated Playwright traces/results, the temporary browser session, local dev server, and SSH tunnel were removed/stopped after verification.

### Operational warnings and recommended follow-up

1. Free or relocate root-disk usage urgently: `/` is 92% full with only about 2.3 GB free, and Docker's root directory is on that filesystem even though PostgreSQL data is not.
2. Quarantine/correct the 61 bad candles, add semantic validation before upsert, and add database constraints after cleanup.
3. Decide which remaining intervals should be backfilled, then resume the guarded multi-interval runner with its disk/provider limits.
4. Update the stale stock/index Playwright assertions for the guest-tier UI and add a production-contract OHLCV smoke test.
5. Review the AAPL/LMT state observations, the VM's untracked `TEST/` directory, and firewall exposure for the Supabase pooler (it listens on all interfaces; firewall reachability was not tested).

No production repair or cleanup was performed because this task authorized an audit, not data mutation.

---

# CodeGraph-Guided Backtester Route Refactor

Goal: use the newly installed CodeGraph MCP to make one focused, behavior-preserving refactor. Centralize the strict backtester run-ID predicate that is currently copied into five Next.js route modules, so every run endpoint keeps the same validation contract without allowing the copies to drift.

## Investigation and invariants

- CodeGraph is available and healthy: 207 indexed files, 3,605 symbols, and 8,587 relationships.
- Structural search found five identical `RUN_ID_PATTERN` constants in the run detail, results, trades, cancellation, and export routes. CodeGraph impact analysis reports a ten-symbol blast radius confined to those five route modules.
- The validator will live beside `proxyBacktesterService`, the shared boundary every affected route already imports. No new abstraction layer or dependency is required.
- Preserve the regex byte-for-byte, including accepted UUID versions/casing and rejection of malformed IDs. Do not trim or normalize route parameters.
- Preserve every public response: invalid IDs remain HTTP 400 with `{ "error": "Invalid backtest run id." }`; valid requests keep the same upstream method, path, query string, streaming mode, status, body, and forwarded headers.
- Do not change the intentionally separate MCP argument validator or the independently deployable market-data service.
- Baseline before edits: package tests pass; package TypeScript passes; app TypeScript has the pre-existing `indicator-pane-sizes.spec.ts:226` TS7053 fixture error; root lint has 250 pre-existing errors and four warnings, concentrated in untouched legacy packages.

## Checklist

- [x] Verify the CodeGraph MCP is callable and its project index is healthy.
- [x] Map every duplicated run-ID definition and measure its dependency blast radius with CodeGraph.
- [x] Record baseline test, typecheck, lint, and clean-worktree status.
- [x] Export one strict, pure `isBacktesterRunId` predicate from the shared backtester proxy module using the existing regex unchanged.
- [x] Replace all five route-local regex copies with the shared predicate and make no other route changes.
- [x] Add focused tests for the validator's accepted/rejected boundary and for invalid-route short-circuit behavior.
- [x] Run focused backtester tests and inspect the CodeGraph index after the edit.
- [x] Run repository unit/integration tests, package and app typechecks, focused lint, and a production app build; distinguish any unchanged baseline failures from regressions.
- [x] Run Playwright against the backtester UI and use browser DevTools evidence to check console errors, failed application requests, and the invalid-run API contract.
- [x] Remove generated Playwright/browser artifacts and stop any task-started server or browser session.
- [x] Update `ARCHITECTURE.md` with the newly centralized route-validation boundary.
- [x] Review `git diff`, run `git diff --check`, complete the review below, commit, push, and confirm the final worktree is clean.

## Review

Implementation and verification completed on 2026-08-12.

- CodeGraph confirmed that `isBacktesterRunId` has exactly five route callers and a twelve-symbol impact radius confined to the shared proxy module plus the detail, results, trades, cancellation, and export handlers. No upstream service, MCP tool, database, or UI dependency was pulled into the change.
- The original strict UUID expression now exists once in `lib/backtester-service.ts`. All five handlers retain their previous method, path, query forwarding, streaming choice, error status, and JSON body.
- Focused backtester proxy coverage passes 7/7, including the new accepted/rejected UUID matrix, valid forwarding, invalid short-circuiting, streamed exports, preserved response headers, and timeout behavior. The complete app integration script and all workspace package tests pass.
- Package TypeScript passes. The repository app typecheck still reports only the baseline `tests/e2e/indicator-pane-sizes.spec.ts:226` TS7053 fixture error; no edited file appears in the diagnostics. Focused production lint, Prettier, the Next.js production build, and `git diff --check` pass.
- The Chromium backtester Playwright suite passes 29/29, covering desktop/mobile UI, selected/full runs, polling, cancellation, results/trades, and CSV/PDF exports. Manual browser/DevTools QA rendered `/backtester` with zero warning/error console entries; the expected local `Universe unavailable` state reflects an intentionally unconfigured market-data service.
- Live local checks against all five invalid-ID endpoints returned HTTP 400 and `{ "error": "Invalid backtest run id." }`, proving the shared predicate still short-circuits before proxying. The browser tabs, development server, and generated Playwright `.last-run.json` artifact were removed afterward.
- An independent read-only review found no actionable behavior, type/runtime, import-cycle, test-isolation, or coverage issue.

# Scanner Configuration Extraction

Goal: move the scanner workspace's static labels, catalogs, table definitions, preset definitions, and pure presentation helpers into a feature-local configuration module without changing scanner behavior, values, initialization order, or runtime date handling.

## Checklist

- [x] Inspect the exact `FILTER_LABELS` through `INDICATOR_TIMEFRAME_SUMMARIES` declaration boundary and its downstream consumers.
- [x] Identify the minimal exported surface and the scanner-domain/type dependencies required by the extracted module.
- [x] Move the declaration block unchanged to `features/scanner/lib/scanner-config.ts`, keeping builders and internal preset data private.
- [x] Replace the inline block with a direct import while leaving batching, export formats, migration, request helpers, effects, and hooks in `ScannerClient.tsx`.
- [x] Run focused ESLint, Prettier, app TypeScript, scanner unit tests, `git diff --check`, and a source/AST equivalence check.
- [ ] Exercise `/scanner` with Playwright and inspect browser console/network behavior in the final repository-wide browser suite.
- [x] Update `ARCHITECTURE.md` and complete the review below.

## Review

- Extracted the complete configuration seam from `FILTER_LABELS` through
  `INDICATOR_TIMEFRAME_SUMMARIES` into the feature-local `scanner-config.ts` module.
  Declaration order, values, object/array/`Set` initialization, comments, and lazy
  earnings-date evaluation are preserved; only Prettier whitespace differs.
- `ScannerClient.tsx` imports only the values and `FilterPreset` type used by
  `ScannerWorkspace`. Preset/date builders and static preset collections stay private.
  `BATCH_SIZE`, `ScannerExportFormat`, legacy migration, request/export helpers, React
  state, effects, and event handlers remain in the client module.
- Focused ESLint, new-module Prettier, full app TypeScript, scanner query/level/slope/export
  tests, and `git diff --check` pass. The extracted declarations have identical TypeScript
  AST hashes before and after the move (`e82cd68442fa4a131a733d459b975d93feed2821ac98c834fc7839c10814502c`).
- Final browser validation is intentionally left to the repository-wide Playwright/DevTools
  pass so it runs once against the complete refactor state.

---

# Python Strategy SDK Documentation

Goal: add a source-backed, searchable Nextra documentation section for the Backtester Python
strategy SDK, make it discoverable from the Backtester itself, and explain the real compiler and
execution contracts without presenting the virtual `procharting` module as an installable Python
package.

## Investigation and decisions

- The existing app is Next.js 15.4.5 with React 19.1.0. Nextra 4 supports Next.js 14+ and React
  18+, so it can wrap the current `next.config.ts` without creating a second deployment. The exact
  implementation pins Nextra and its docs theme to 4.2.17 because 4.6.1 strips App Router
  `children` during layout-schema validation; Headless UI is pinned to 2.2.8 to avoid a React 19
  Fragment-ref warning in search results.
- The linked `shuding/nextra-docs-template` is the Pages Router starter; this implementation will
  preserve its Nextra docs-theme structure while using Nextra's current App Router catch-all page,
  content directory, page map, MDX component bridge, navbar, footer, sidebar, search, and TOC.
- Documentation will live at `/docs` inside `app/procharts`, beside the Backtester deployment. This
  keeps auth, hosting, repository links, and local development in one application.
- The Python compiler is the source of truth. It accepts exactly 17 virtual SDK imports, six base
  series, three top-level statement shapes, eight indicator functions, two crossing predicates,
  four order functions, and two protective-risk functions. The docs will reflect the compiler's
  exact arities, ranges, import rules, and limits.
- The execution engine evaluates rules on completed bars and fills ordinary entries/exits at the
  next bar's open. Stops can fill intrabar, gap through at the open, and series-based risk distances
  are frozen from the signal bar. These details get their own execution-model page.
- Python beta is selected-symbol-only and account-gated through the existing Backtester. The
  `procharting` import is a virtual AST vocabulary inside the editor; there is no `pip install` and
  user code is parsed/lowered rather than executed.
- No first-party visual component or token is being introduced: the documentation shell is the
  user-requested upstream Nextra docs theme, and the Backtester entry point will reuse the already
  specified `backLink` workbench control. The design gallery and token files therefore remain
  unchanged.

## Content and information architecture

- `/docs` — SDK overview, the source-to-backtest pipeline, minimal runnable strategy, and route into
  the rest of the guide.
- `/docs/getting-started` — Backtester workflow, strategy anatomy, running a selected-symbol test,
  interpreting results, and correcting source-located validation errors.
- `/docs/sdk-reference` — all built-in series, strategy settings, indicator/signal signatures,
  order calls, and risk calls.
- `/docs/execution-model` — bar timing, next-open fills, slippage/commission, reversals, stops,
  trailing behavior, and end-of-data closure.
- `/docs/language-and-safety` — supported Python grammar, rejected constructs, import behavior,
  exact resource limits, and the AST-only security boundary.
- `/docs/examples` — complete copyable long-only, long/short, volume-filtered, and ATR-risk examples
  using only supported syntax.

## Checklist

- [x] Add pinned Nextra and Nextra docs-theme dependencies to the existing app workspace.
- [x] Wrap the existing Next.js configuration with Nextra while preserving all current packages,
      Turbopack root handling, and Supabase rewrites.
- [x] Add the MDX component bridge, `/docs` catch-all route, route layout, metadata, page map, navbar,
      footer, sidebar, search, and table of contents.
- [x] Author the overview and getting-started pages from the current Backtester workflow.
- [x] Author the complete SDK reference from `compiler.py` and the default strategy source.
- [x] Author the execution-model page from `runCompiledProScript` behavior.
- [x] Author the language/safety limits and copyable example pages.
- [x] Reuse the Backtester header's existing secondary-link component to expose the docs without
      adding a new visual primitive.
- [x] Update `ARCHITECTURE.md` with the Nextra content boundary, route ownership, source-of-truth
      relationship, and Backtester-to-docs navigation.
- [x] Run formatting, focused lint, app TypeScript, Python compiler tests, the app test suite, and a
      production Next.js build; fix regressions and separate any verified baseline failures.
- [x] Run Playwright against desktop and mobile `/docs` pages and the Backtester docs link, then use
      browser DevTools evidence to inspect console errors, page errors, failed requests, search,
      sidebar navigation, theme behavior, code rendering, and responsive layout.
- [x] Remove screenshots, traces, temporary clones, browser profiles, and task-started servers.
- [x] Review the scoped diff, run `git diff --check`, complete the review below, commit, push, and
      confirm the final branch/worktree is clean.

## Review

Implementation and verification completed on 2026-08-13.

- Added a Nextra 4 documentation section to the existing Next.js application at `/docs`, with six
  statically generated pages: Overview, Getting started, SDK reference, Execution model, Language
  and safety, and Examples. The Backtester links directly to it, and the docs navbar links back to
  the Backtester without leaking the Nextra light/dark class into the workbench.
- The content is grounded in the Python AST compiler, ProScript engine, and durable market-data
  worker. It documents the virtual—not pip-installable—`procharting` module, exact imports and
  grammar, portfolio-capital sleeves, bar and lookback limits, next-open and protective fills,
  risk-distance freezing, reserved names, UTF-16 limits, and the engine's discrete percentile
  formula. A final source review clarified that warm-up starts at `From`, RSI needs an extra candle,
  and crossing rules need prior finite values plus a later fill bar.
- Nextra and `nextra-theme-docs` are pinned to `4.2.17` because `4.6.1` rejects/drops App Router
  layout children. `@headlessui/react` is pinned to `2.2.8` to avoid its later Fragment-ref warning
  under React 19. Pagefind `1.3.0` generates the search index after every production build, and the
  E2E script builds first so search coverage also works from a clean checkout.
- Prettier, focused ESLint, app TypeScript, the complete app test script, and all 39 Python
  compiler/server tests pass. All six copyable strategies compile through the real AST compiler.
  The production build generates all six docs routes, and Pagefind indexes six pages and 768 words.
- Focused Chromium coverage passes 2/2. It verifies reciprocal Backtester navigation, every docs
  page, sidebar and TOC links, code controls, GitHub edit paths, search-to-heading navigation,
  persistent theme selection and theme cleanup, mobile navigation, overflow, console/page errors,
  HTTP failures, and same-origin transport failures.
- Fresh desktop (1280 x 720) and mobile (390 x 844) browser inspection confirmed readable dark-mode
  contrast, usable code samples and navigation, search navigation to `trailing_stop(value)`, six
  rendered example blocks, and no horizontal overflow. Fresh diagnostics contained only React's
  development-tools informational message.
- The final dependency audit reports one moderate, three high, and two critical findings in
  pre-existing `hono`, `nanoid`, `next`, `postcss`, `sharp`, and `tar` paths. The committed pre-docs
  lockfile has the identical six findings; Nextra, Headless UI, and Pagefind add none. The existing
  Next.js/security upgrades should be handled separately from this documentation change.
- Independent read-only reviews found no remaining SDK-content, navigation, dependency-scope, or
  Playwright coverage blocker. Generated Pagefind output, build output, Playwright traces/results,
  Python caches, browser tabs, and task-started servers were removed; `.env` and `AGENTS.md` were
  not modified.

---

# Symbol Search Exchange SVG Marks

Goal: replace the blank/single-letter exchange dots in the main chart's symbol search with crisp,
local inline SVG marks for every result, without changing symbol discovery, ranking, or selection.

## Investigation and design decisions

- `ChartWorkspace` already carries an `exchange` label on every `SymbolSearchOption`; the defect is
  presentation-only. The result row renders a remote Binance favicon over a text fallback, while
  all other venues receive only their first letter.
- The remote Binance favicon currently paints as an empty yellow circle in the dialog. A local SVG
  removes that network and image-decoding failure mode.
- The symbol catalog includes Binance and Bybit spot/futures, NASDAQ and NYSE stocks, and many
  international/index venue names returned by Yahoo Finance. The renderer therefore needs both
  recognizable first-party-style marks for the dominant venues and a guaranteed SVG monogram for
  arbitrary exchange labels.
- Design direction: preserve the existing trading-workstation palette, typography, 18px footprint,
  and four-column row layout. The signature detail is a compact family of high-contrast vector
  venue marks: Binance diamond, Bybit split-B, Nasdaq ribbon, and NYSE bars. Long-tail venues use a
  deterministic two-character SVG badge rather than an unreliable external logo.
- Design critique: a single generic building icon would technically fill the blank but would erase
  venue identity. The revised system spends detail on the four recurring brands and keeps the
  exhaustive fallback restrained, legible, and visually consistent.

## Checklist

- [x] Add a focused `ExchangeLogo` component that always returns an inline SVG.
- [x] Cover Binance, Bybit, Nasdaq, and NYSE families with recognizable local vector marks.
- [x] Add stable label normalization, initials, and color selection for every other venue.
- [x] Replace the remote favicon and letter fallback in symbol-search rows.
- [x] Keep the exchange text label, row sizing, mobile behavior, and accessibility semantics intact.
- [x] Add focused Playwright assertions for crypto, stock, and long-tail exchange SVGs.
- [x] Update `ARCHITECTURE.md` with ownership and fallback behavior for exchange branding.
- [x] Run formatting, focused lint, TypeScript, targeted automated tests, and `git diff --check`.
- [x] Validate desktop and mobile symbol search in Playwright and inspect DevTools console/network,
      SVG geometry, overflow, and removal of exchange-logo image requests.
- [x] Remove screenshots/traces and stop task-started browser/server resources.
- [x] Review the scoped diff, complete the review below, commit, push, and confirm a clean worktree.

## Review

Implementation and verification completed on 2026-08-13.

- Added a local `ExchangeLogo` renderer and replaced the result row's remote Binance favicon plus
  letter fallback. Binance, Bybit, Nasdaq, and NYSE families now use recognizable vector marks;
  every other non-empty or future provider label receives a stable two-character SVG badge, while
  an empty label still receives the visible `EX` fallback.
- The adjacent exchange name remains the accessible text, so the decorative SVG is hidden from the
  accessibility tree. Existing row columns, 18px mark size, result ranking, and selection behavior
  are unchanged.
- The new component passes Prettier. Focused ESLint, full app TypeScript, and `git diff --check`
  pass. The complete stock/symbol Chromium spec passes 8/8, including the new Binance, Bybit,
  Nasdaq, NYSE, XETRA fallback, inline-SVG, and no-image assertions.
- Fresh Playwright inspection at 1280 x 720 and 390 x 844 confirmed crisp marks, 18 x 18 geometry,
  no dialog/row/page horizontal overflow, and no exchange-favicon request. The manual local session
  reported only environment-level Google Analytics DNS and optional `/api/indicators` availability
  failures; the exchange rendering introduced no console or network error.
- Browser tabs, screenshots/traces, test results, generated `.next` output, and task-started servers
  were removed. `.env` and `AGENTS.md` were not modified.
- Final scoped review found no unrelated source changes or remaining exchange-logo blocker. The
  implementation, tests, architecture note, and task record were committed and pushed together;
  the branch was clean afterward.

---

# User-Supplied Exchange SVG Integration

Goal: replace the four temporary, hand-drawn exchange marks with the user's exact Binance, Bybit,
Nasdaq, and NYSE SVG assets while preserving the universal Yahoo-venue fallback and existing search
layout.

## Investigation and decisions

- The user supplied `binance.svg`, `bybit.svg`, `nasdaq.svg`, and `nyse.svg` under
  `app/procharts/public/exchanges`. All four are valid standalone XML SVGs with `0 0 24 24`
  viewBoxes, circular backgrounds, no fixed dimensions, text, scripts, linked images, or external
  dependencies; each is smaller than 500 bytes.
- The files will remain byte-for-byte unchanged. Their starting SHA-256 values are recorded during
  validation and will be compared again after implementation.
- The existing alias families remain correct: Binance covers spot, linear futures, and COIN-M;
  Bybit covers spot, linear futures, and inverse; Nasdaq covers its display variants; NYSE covers
  its prefixed and full-name variants.
- The component will load these same-origin public SVGs as decorative images with empty alternative
  text because the visible exchange name already supplies the accessible label. Unknown dynamic
  Yahoo exchanges will continue to receive the deterministic inline SVG monogram.
- The CSS-owned 18 x 18 footprint remains unchanged, so this is an asset-source replacement rather
  than a dialog-layout redesign.

## Checklist

- [x] Map the four branded exchange families to the supplied `/exchanges/*.svg` assets.
- [x] Remove the temporary hand-drawn branded paths without changing the generic SVG fallback.
- [x] Preserve the user-supplied SVG bytes and verify their checksums after integration.
- [x] Update focused Playwright assertions for asset URLs, successful image decoding, and fallback.
- [x] Update `ARCHITECTURE.md` with public asset ownership and alias behavior.
- [x] Run Prettier on the changed component and E2E block, focused ESLint, full app TypeScript, the
      complete stock/symbol E2E spec, and `git diff --check`.
- [x] Validate desktop and mobile result rows in Playwright and inspect DevTools console, network,
      image decoding, dimensions, and overflow.
- [x] Remove generated output, test artifacts, screenshots, and task-started browser/server state.
- [x] Review the final scoped diff, complete the review below, commit, push, and confirm a clean
      worktree.

## Review

Implementation and verification completed on 2026-08-13.

- Replaced the temporary embedded Binance, Bybit, Nasdaq, and NYSE paths with the four supplied
  public SVG files. Spot and derivative label variants continue resolving through the existing
  brand-family matching, and unknown Yahoo labels retain the generic inline monogram.
- The four SVG files remain byte-for-byte unchanged. Their final SHA-256 hashes match the starting
  values: Binance `f7a5c918…a779`, Bybit `6b6fe31d…a87b`, Nasdaq `b18ed0c5…92da`, and NYSE
  `79d17933…2648`; `xmllint` continues to accept all four.
- The branded files render as decorative same-origin images with the visible exchange name retained
  as the accessible text. Each file returns HTTP 200 with `image/svg+xml`, decodes successfully,
  and renders at the CSS-owned 18 x 18 size.
- Focused ESLint, full app TypeScript, `git diff --check`, and all 8 stock/symbol Chromium tests
  pass. The component itself passes Prettier, and the changed E2E block matches Prettier output;
  the test file still has unrelated pre-existing formatting differences outside this task's block.
- Fresh 1280 x 720 and 390 x 844 inspection confirmed the supplied marks are crisp, generic badges
  still render, and the dialog, every visible row, and the page have zero horizontal overflow. All
  four public URLs were probed successfully. The only manual-session console errors were the local
  environment's Google Analytics DNS failure and optional `/api/indicators` 503.
- Browser state, task-started servers, `.next`, Playwright test results/report, and temporary visual
  evidence were removed. The SVG files, `.env`, and `AGENTS.md` were not edited.
- Final scoped review found no unrelated source change, unsafe SVG construct, accessibility
  regression, broken alias, or remaining exchange-asset blocker. The component, tests,
  architecture note, task record, and user-supplied files were committed and pushed together; the
  branch was clean afterward.
