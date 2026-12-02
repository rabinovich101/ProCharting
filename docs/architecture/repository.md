# Repository, packages and tooling

Layout, package boundaries, the Next.js app's module structure, the design system layer,
licensing, and verification tooling (typecheck, lint, e2e, skills, knowledge graph).

## Layout

- `packages/`: `core`, `webgpu`, `webgl`, `data`, `types`, `utils` (the `@procharting/*` charting
  library); `prices` (`@procharting/prices`); `mcp` (procharting-mcp, bundles app code);
  `proscript` and `scanner-core` (source-only, compiled by their consumers).
- `app/procharts`: the product, a Next.js 15 App Router app. `app/mobile`: Expo native app
  ([mobile.md](mobile.md)). `app/mcp-*`: output of `scripts/mcp-*-sweep.mjs`.
- `services/`: market-data, scanner, data-quality, python-runner. `benchmarks/`: private, depend
  on `@procharting/core`. `design/`: design system source of truth. `infra/`, `scripts/`:
  deploy, runner and verification scripts. `graphify-out/`: generated graph, not used at runtime.

## Library versus product

The product chart does not use `@procharting/core`: nothing in `app/procharts` imports a
`@procharting/*` package, the chart paints its own Canvas2D ([chart-canvas.md](chart-canvas.md)),
and the app imports only `packages/scanner-core` and `packages/proscript`, by relative path.

`app/procharts` must stay exactly two levels below the repository root: `MONOREPO_ROOT` in
`next.config.ts` (standalone trace root and `turbopack.root`), the `@/*` alias in `packages/mcp`
and the app's `../../../packages/...` imports all assume that depth.

## Workspaces and package managers

- The pnpm workspace covers only `packages/*` and `benchmarks/*`; `packageManager` pins
  `pnpm@10.17.0`. `app/procharts` is a separate npm project (`npm ci --prefix app/procharts`);
  `services/{market-data,scanner,data-quality}` are npm projects with their own lockfiles;
  `app/mobile` has its own pnpm workspace.
- `packages/proscript` and `packages/scanner-core` have no `package.json`; consumers import their
  source by relative path, often deep `scanner-core/src/*.ts` modules, so moving a file breaks
  them. Their `tsconfig.json` emits nothing and exists only for typed ESLint.
- Root `tsconfig.json` is solution-style and maps `@procharting/*` to `packages/*/src`; `dist/`
  and `.tsbuildinfo` are never typecheck inputs.

## Library packages

- Entry points: `createChart` (`packages/core/src/chart.ts`) and `RendererFactory`. `'auto'`
  resolves to `canvas2d`, the only complete renderer; WebGPU and WebGL run only when requested,
  fall back webgpu → webgl2 → canvas2d when unsupported, and are hidden from the render loop
  until `initialize(canvas)` resolves.
- Gotcha: `createPlotArea` in `renderer-factory.ts` repeats the compaction rules of
  `createCssGridLayout` (`grid-layout.ts`) in device pixels; change both together. Grid defaults
  follow a TradingView "grid3" measurement whose file is not in the repository.
- Canvas2D drags: plot and time axis pan time, vertical price axis scales Y around the mouse,
  horizontal price axis does nothing, and none changes pane geometry. Multi-pane splitters and
  pane maximize/minimize are outside the runtime contract.
- Dead code: `workers/*-worker.ts` and `data/shared-data-manager.ts` have no importers, and
  nothing imports `@procharting/data`.
- Core runs `tsc --emitDeclarationOnly` after `vite build` so runtime output and the `types`
  entry stay in sync. The library packages have no third-party runtime dependencies.

### Data contracts

- `CandlestickData` has six numeric fields including `volume`; the binary pipeline writes all six
  into fixed-width records, so pass `volume: 0` when a source has none.
- Time is millisecond Unix timestamps; `normalizeTimeToMs` also accepts seconds (below 1e11).
- Canvas2D renders from a scene's `sourceData` to keep timestamp precision; the binary buffer is
  the handoff shape for GPU work.

### `@procharting/prices`

- Kept apart from the renderers and `@procharting/data`; all providers normalize to `PriceCandle`
  and `LatestPrice`. Providers: `CustomPriceProvider`, `DefaultPriceProvider` (no-key Stooq CSV,
  daily/weekly/monthly only) and `TradingViewMcpProvider`, adapter-only because TradingView MCP
  tools are not a stable runtime dependency. The fetch override takes URLs as strings so DOM-only
  types stay out of published declarations; the CJS output nests a `package.json` for `require`.
- Gotcha: Yarn 1 can reuse a cached `file:` tarball with the same name, version and filename;
  use a fresh tarball path or clear the Yarn cache when checking a repacked tarball.

## Licensing and distribution

- ProCharting is proprietary; the root `LICENSE` (all rights reserved) is the source of truth.
  Production, commercial, SaaS, hosted or embedded use and redistribution need prior written
  permission and a paid licence from Oleg Rabinovich. Install docs describe mechanics only.
- Distributable packages declare `SEE LICENSE IN LICENSE` and ship a package-local `LICENSE`;
  private harnesses (`app/procharts`, `benchmarks/*`, `services/*`) use `UNLICENSED`. Known
  inconsistency: `packages/mcp` declares `SEE LICENSE IN LICENSE` but has no `LICENSE` file.
- Nothing is published to npm, so the registry install commands in the docs do not work yet; the
  `.env` token cannot see a writable `@procharting` scope (unverified).
- The root is a GitHub-install facade named `procharting`, kept apart from the scoped names on
  purpose: workspace development and npm publishing use the scoped packages, and only direct
  GitHub consumers import `procharting`. Installing it runs `prepare`, which builds `packages/*`
  and `build:facade`. Root `exports` map `.` to `dist/` and `./prices` to `packages/prices/dist`.
  `#path:/packages/core` installs are unsupported because core uses `workspace:*` siblings.

## Next.js app module boundaries

- `app/procharts/app/` owns route contracts, metadata, layouts and route handlers, not
  interactive implementations; middleware is `app/procharts/middleware.ts`.
- `features/<domain>` owns client components, feature CSS, presentation helpers, configuration
  and browser persistence. By convention (no lint rule) imports flow `app` → `features` → `lib`,
  with no barrels, so client/server boundaries stay visible. Exceptions:
  `lib/crypto-klines-upstream.ts` imports `features/chart/lib/candle-request-pool`, and
  `lib/mcp/financials.ts` imports the pure `features/financials/lib` view models so
  `get_financials` values equal the screen.
- No package or service imports `app/procharts/features/*`. `packages/mcp` bundles
  `lib/mcp/server` and its `@/` imports (`@/lib/redis-cache` is shimmed in memory), which include
  `features/financials/lib` through `lib/mcp/financials.ts`.
- `/`, `/scanner` and `/backtester` are thin Server Components, `force-dynamic` because the root
  layout publishes the public Supabase config per request; `/docs` stays static
  ([accounts-and-auth.md](accounts-and-auth.md#browser-auth-boundary)).
- Scanner presets: [scanner-fields.md](scanner-fields.md#presets). Backtester request, polling
  and cancellation stay in `BacktesterClient`. The admin users Supabase query is server-only, in
  `app/admin/users/admin-users-data.ts`.
- `components/brand-logo.tsx` is the logo on every route header: `BrandLogo` (tile and TradingVoo
  wordmark) and `BrandMark` (tile alone). Both are inline SVG painted with the theme's tokens;
  pages pass only a sizing class. One-color CSS masks use `public/tradingvoo_logo_mask.svg`.
  Spec: `design/DESIGN.md` § Brand logo.
- `components/ui` holds copy-owned shadcn/ui primitives, adopted selectively: admin buttons and
  inputs use a `legacy` variant keeping their classes; default variants map onto the `globals.css`
  palette, so there is no second theme. Chart rails, overlays, scanner tables, backtester ledgers
  and native dialogs stay domain components because their markup is part of the product contract.
- `components/ui/number-input.tsx` (`NumberInput`) is the one field for every number setting
  (indicator, drawing, alert, backtester Max bars). It renders `type="number"` (role
  `spinbutton`; CSS keys on `input[type="number"]`) and holds the typed text while focused, so a
  cleared field stays empty instead of snapping to the sanitized value. A controlled
  `type="number"` bound straight to a number snaps because React rewrites the node whenever
  `node.value != value`, and the browser reports `''` for an empty or half-typed number.
  `onValueChange` fires live for accepted numbers; blur or Enter clamps a rejected number to
  `min`/`max`; `emptyValue` gives empty a meaning where it has one. `globals.css` hides the
  native spinner on every number input. Scanner value wells stay string-valued text inputs
  (K/M/B/T, dates, words), with no stepper. Spec: DESIGN.md `number-input`.
- `components/GoogleAnalytics.tsx` never loads on `/auth/*` or while the URL carries Supabase
  callback keys.

### Error and loading boundaries

- Segment `error.tsx` files contain a fault to their subtree. `app/global-error.tsx` offers only
  a link to `/`, because root-layout faults usually reproduce. `app/not-found.tsx` uses the
  `empty-state` card: a 404 is absence, not an error.
- All render through `components/route-error-screen.tsx`, which wraps content in
  `.chart-terminal`. This is load-bearing: the semantic colour tokens are declared on that class,
  not `:root`, so a screen outside it paints unstyled.
- `/` has no `loading.tsx` on purpose: one there shifts hydration timing and breaks about eleven
  chart specs.
- `components/ui/skeleton.tsx` is hand-authored against tokens (not shadcn) and content-shaped:
  callers pass width and height so rows never reflow, and must not debounce; CSS owns the
  anti-strobe delay.
- `components/app-shell-skeleton.tsx` is top-level so `features/auth` need not import a feature.
  `ChartFieldSkeleton` is shared by the chart pane and `ChartShellSkeleton`; a change affects both.
- `EmailConfirmationGuard` (every page except `/admin`, `/docs`, `/auth/reset-password`) and
  `AuthGate` (`/scanner`, `/backtester`) render the destination's skeleton during `getSession()`.
- Pending is distinct from empty. `WbValue` (`features/chart/components/widgetbar-value.tsx`)
  picks skeleton or value at the call site because the widget bar formatters only see a
  non-finite number; use the shared `WB_NO_VALUE` sentinel, not an ad hoc dash.

## Design system layer (`design/`)

UI work is design-first: every visual element is drawn and approved in `design/` before app
code. The process and definition of done are in `design/WORKFLOW.md`.

- `design/DESIGN.md` is the source of truth. Every token in `design/tokens.css` must hold the
  same value in `app/procharts/app/globals.css` (`:root` and `.chart-terminal`), changed in
  `design/` first, by hand. `app/procharts/tests/design-token-parity.test.mts` checks only the
  `--chart-*` canvas tokens against the painter constants, and that `globals.css` has no
  fallback-less `var()` to an undeclared property.
- `design/gallery/index.html` opens directly in a browser; `gallery/preview.css` is the
  acceptance reference for app CSS. Theme toggles by `postMessage` because `file://` frames are
  opaque origins. `design/proposals/` holds in-flight specs, deleted once promoted.
- Verification: Playwright screenshot parity (app, gallery, reference, both themes) plus a grep
  gate against hard-coded colours in changed CSS.
- Skeleton tokens alias the surface ladder, so they must be declared in every block that
  declares the ladder (a custom property substitutes where it is declared). A fetch under 140ms
  never paints a skeleton. Colour never animates: `color-mix()` inside `@keyframes` does not
  survive the CSS build. Reduced motion drops the sheen and fade-in. Gate:
  `app/procharts/tests/e2e/loading-states.spec.ts` (an expired session holds the auth gates open).
- Type: weights 400/500/600/700 and whole-px sizes only (fractional sizes rasterise soft); gate:
  `grep -nE "font-(size|weight): [0-9]" <changed css>` returns nothing. Type tokens live on
  `:root`, not `.chart-terminal`, because portaled menus render outside it; `next/font` classes
  sit on `<html>` because `globals.css` composes `--font-ui` at `:root`. Canvas text cannot read
  CSS variables, so `getUiFontStack()` (`features/chart/lib/canvas-text.ts`) reads the resolved
  `--font-ui` off `:root` once and memoises it; a later change to it does not reach canvas text.
- `app/procharts/app/layout.tsx` loads bundled Rubik, Geist, and Geist Mono variable WOFF2
  assets through `next/font/local`. Full character coverage and the existing font variables
  are retained. Font sources, hashes, and OFL licenses live in `app/procharts/app/fonts/`.
  Docker runs `npm run build` with networking disabled after installing dependencies, so
  Google Fonts response changes cannot break the image build. Next emits the fonts under
  `.next/static/media`, which the runtime image already copies.

## Typecheck, lint and CI

- `pnpm typecheck:packages` runs `tsc --noEmit` in each `packages/*` package that has a
  `package.json`; `typecheck:test` runs `tsc -p app/procharts/tsconfig.json`; `pnpm typecheck`
  runs both. The app half is meaningful only after `npm ci --prefix app/procharts`; without it
  `tsc` reports thousands of phantom TS7026/TS2307 errors. CI's `build` job runs install, build,
  test and `typecheck:packages` as blocking steps; the app is typechecked in the
  `admin-security` job after its own `npm ci`.
- `app/procharts` is not in the pnpm workspace, so the root `pnpm test` skips it. Its `npm test`
  scripts run as an explicit `npm run test:X &&` list in the `admin-security` app step, which
  installs only the app's dependencies. That list holds every `npm test` script except
  `test:scanner-trendlines`, which imports `pg` through services/scanner. A new `npm test` script
  has to be added to that list too.
- `pnpm lint` runs typed ESLint over `packages/*/src`, `services/*/src` and
  `app/procharts/{app,components,features,lib,middleware.ts}`. CI runs it as a warning-only
  "Lint audit"; making it blocking is tracked in `todo.md` under "Tests, lint and CI coverage".
- CI installs pnpm through corepack from `packageManager`; Node 22 is the only runtime under
  test. The rest of CI is in [deploy-and-infra.md](deploy-and-infra.md).

## Playwright e2e harness (`app/procharts/tests/e2e`)

- `playwright.config.ts` serves `127.0.0.1:3100` (`NEXT_DIST_DIR=.next-e2e`, one worker) with
  plain `next dev`, because Turbopack startup can fail on missing `.next` manifests.
  `E2E_NEXT_SERVER=production` (set in CI) runs `next build` then `next start`.
- Specs must not reach live Binance or an external Supabase project. Network mocks belong to
  each spec; there is no harness-wide mock. Chart specs mock `/api/binance` and replace the
  browser Binance WebSocket with a no-op socket before the app boots.
- `NEXT_PUBLIC_SUPABASE_URL` is the app's own origin with a dummy key, so GoTrue requests are
  same-origin and interceptable. Server-side Supabase env is empty, so `/api/*` and `/admin`
  report Supabase as unconfigured.
- Auth is per spec: `signInAsTestUser(page)` (`tests/e2e/support/session.ts`) seeds a session
  before load and route-mocks `**/auth/v1/**`. It is the faster fixture and the default for
  account-only surfaces (`/backtester`, `/scanner`, non-daily timeframes, indicators); guest-tier
  specs skip it. Only the focused auth specs drive the signup, login and recovery forms.

## Project verification skills

- Shared skills live in `.agents/skills/`; relative symlinks in `.claude/skills/` and
  `.cursor/skills/` expose them, and Codex reads `.agents/skills/` directly. `.gitignore` admits
  only the Claude skill links; the rest of `.claude/` must not be committed.
- `create-verification-skill` keeps Cursor pstack's generator and feature-map examples byte for
  byte (provenance in `ORIGIN.md`); its linked maintenance skill is not installed.
- `verify-procharting` owns launch instructions, a non-exhaustive feature map in `features/` and
  `scripts/docs-smoke.mjs` (port 3100, so sequential with the e2e suites; no account, so no
  signed-in surfaces; output in `.cache/verification/`, images inspected, then removed).

## Repository knowledge graph (`graphify-out/`)

A generated snapshot outside builds and runtime. Compare `built_at_commit` in `graph.json` with
`git rev-parse HEAD`; refresh with `graphify update .`. `GRAPH_REPORT.md` records hubs, bridges
and suggested investigations. Unresolved external/import endpoints are dropped, and above 5,000
nodes `graph.html` shows only the community-aggregated view.

## Security notes

No `eval(` or `new Function(` in `packages/*/src`, `services/*/src` or the app's `lib`/`features`;
`eval` in `lib/admin-login-rate-limit.ts` and `lib/distributed-admission.ts` is Redis Lua `EVAL`.
Exception: `createWorkerFromFunction` (`packages/utils/src/workers.ts`, exported by
`@procharting/utils`, no internal callers) runs `fn.toString()` as a module worker. A
Content-Security-Policy is set only on auth responses in `middleware.ts`
([accounts-and-auth.md](accounts-and-auth.md)).
