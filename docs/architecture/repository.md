# Repository, packages and tooling

Repository layout, workspace and package boundaries, the Next.js app's module structure, the
design system layer, licensing, and the verification tooling (typecheck, lint, e2e, skills,
knowledge graph).

## Layout

```
ProCharting/
├── packages/
│   ├── core/ webgpu/ webgl/ data/ types/ utils/   # @procharting/* charting library
│   ├── prices/          # @procharting/prices: provider-based price client
│   ├── mcp/             # procharting-mcp server (bundles app/procharts code)
│   └── proscript/ scanner-core/   # source-only, compiled by their consumers
├── app/
│   ├── procharts/       # the product: Next.js 15 App Router app
│   ├── mobile/          # Expo native app (see mobile.md)
│   └── mcp-adaptive-swing-2026/ mcp-backtest-2026-07/   # output of scripts/mcp-*-sweep.mjs
├── services/            # market-data, scanner, data-quality, python-runner
├── benchmarks/          # basic/, performance/ (private, depend on @procharting/core)
├── design/              # design system source of truth
├── infra/ scripts/      # deploy, runner and verification scripts
└── graphify-out/        # generated knowledge graph, not used at runtime
```

## Library versus product

The product chart does not use `@procharting/core`. Nothing in `app/procharts` imports a
`@procharting/*` package; the chart paints its own Canvas2D in
`features/chart/components/chart-workspace.tsx` (see [chart-canvas.md](chart-canvas.md)). The
app imports only `packages/scanner-core` and `packages/proscript`, by relative path. The
"Library packages" section describes the library, not the product.

`app/procharts` must stay exactly two levels below the repository root, because three things
depend on that depth:

- `MONOREPO_ROOT = path.join(__dirname, "..", "..")` in `next.config.ts` pins
  `outputFileTracingRoot` (else the standalone trace roots at the app's lockfile and drops
  `packages/*`) and `turbopack.root` (else Turbopack can wander to a stray lockfile in `$HOME`).
- The `@/*` alias in `packages/mcp/tsconfig.json` and `build.mjs` points at
  `../../app/procharts/*`.
- App files import `../../../packages/...` (for example `lib/strategy.ts` → `proscript`).

## Workspaces and package managers

- The pnpm workspace (`pnpm-workspace.yaml`) covers only `packages/*` and `benchmarks/*`;
  `packageManager` pins `pnpm@10.17.0`.
- `app/procharts` is a separate npm project: `npm ci --prefix app/procharts`.
  `services/{market-data,scanner,data-quality}` are npm projects with their own lockfiles;
  `services/python-runner` is Python; `app/mobile` has its own pnpm workspace and lockfile.
- `packages/proscript` and `packages/scanner-core` have no `package.json`. The app and
  `services/{scanner,market-data,data-quality}` import them by relative path, mostly
  `src/index.ts`; `services/scanner/src/multi-timeframe-levels.ts` also imports
  `scanner-core/src/multi-timeframe-support-resistance.ts` directly. Their `tsconfig.json` emits
  nothing; it exists so typed ESLint has a program that includes them, with options mirroring
  `services/scanner/tsconfig.json`.
- Root `tsconfig.json` is solution-style: it references `types`, `utils`, `data`, `prices`,
  `webgpu`, `webgl` and `core`, includes no files, and maps `@procharting/*` to `packages/*/src`
  through `paths`. `dist/` and `.tsbuildinfo` are build artifacts, never typecheck inputs.

## Library packages

### `@procharting/core` and renderers

- Entry points: `createChart` (`packages/core/src/chart.ts`) and `RendererFactory`
  (`renderer-factory.ts`).
- `ChartOptions.renderer` defaults to `'auto'`, which resolves to `canvas2d`
  (`detectBestRenderer()`). WebGPU and WebGL run only when requested explicitly, falling back
  webgpu → webgl2 → canvas2d when unsupported. Their data upload and draw paths are incomplete.
- The factory lazy-loads `@procharting/webgpu` / `@procharting/webgl` via dynamic `import()`.
  The wrappers hide the concrete renderer from the render loop until `initialize(canvas)`
  resolves, so it is never called with an unset device or context.
- WebGL multisample colour renderbuffers use `RGB8` when the context has `alpha: false`, else
  `RGBA8` (`packages/webgl/src/renderer.ts`), matching the default framebuffer so MSAA
  resolves blit without format-mismatch warnings.
- Canvas2D draws candlestick, line/area and bar/volume series from the scene's `sourceData`,
  with a single-pane grid with nice price/time ticks, series clipped to the plot pane, candle
  body width from logical bar spacing, a volume overlay, current-price dotted line and axis
  marker, plot-only crosshair axis labels, top-left OHLC/volume legend and hover-revealed bottom
  zoom/scroll/reset/latest controls. Plot and time-axis drags pan time; vertical price-axis
  drags scale Y around the mouse; horizontal price-axis drags do nothing; no drag changes pane
  geometry. It honours light, dark and custom theme tokens.
- `packages/core/src/grid-layout.ts` holds the default grid constants and `createCssGridLayout`,
  the CSS-pixel layout `chart.ts` uses for hit-testing (plot, price scale, time scale, bottom
  controls, axis corner). Gotcha: `createPlotArea` in `renderer-factory.ts` repeats the same
  compaction rules in device pixels (480px narrow threshold, `width * 0.32`, 22px minimum time
  axis, `height * 0.12`), so the two must change together. Defaults follow a TradingView "grid3"
  desktop measurement (the measurement file is not in the repository): 80px price scale
  compacting to 72px, 28px time scale, 36px horizontal gridline spacing (measured range 32-40px).
  The same measurement sets volume overlay height, current-price marker alignment and the
  pixel/price/time conversions.
- `ChartOptions.grid` (types in `packages/types/src/grid.ts`) exposes `priceScaleWidth`,
  `minPriceScaleWidth`, `timeScaleHeight`, `minPlotWidth`/`minPlotHeight`, `rightOffsetBars`,
  `horizontalGridLineSpacing`, `bottomControls` and `legend`. Multi-pane splitters and pane
  maximize/minimize are outside the runtime contract.
- `createChart` uses `websocket/websocket-client.ts` and `binary-protocol.ts`.
  `workers/data-worker.ts`, `workers/render-worker.ts` and `data/shared-data-manager.ts`
  (SharedArrayBuffer) exist but nothing imports them.
- `@procharting/core` build: `vite build`, `rm -f .tsbuildinfo`, then
  `tsc --emitDeclarationOnly`, so runtime output and the `types` entry stay in sync. `data`,
  `types`, `utils`, `webgl` and `webgpu` build with `tsc -b`.
- `@procharting/data` (`packages/data/src`: buffer, decimator, encoder, streaming) owns binary
  buffers, decimation, encoding and streaming internals. No workspace package, benchmark or app
  imports it.

### Data contracts

- `CandlestickData` has six numeric fields (`time`, `open`, `high`, `low`, `close`, `volume`).
  The binary pipeline writes all six into fixed-width records; pass `volume: 0` when a source
  has none.
- Time is millisecond Unix timestamps. `normalizeTimeToMs` in `renderer-factory.ts` also accepts
  second-based timestamps (values below 1e11 are multiplied by 1000).
- Render scenes carry both `sourceData` and binary series buffers. Canvas2D renders from
  `sourceData` to keep timestamp precision; the binary buffer is the handoff shape for GPU work.

### `@procharting/prices`

Market-data client kept separate from the renderers and from `@procharting/data`.
`createPriceClient({ symbol, provider })` returns a client with `getPrices({ interval, limit })`.
Providers (`packages/prices/src/providers/`):

- `CustomPriceProvider` wraps user-supplied `pricesApi` functions.
- `DefaultPriceProvider` reads the no-key Stooq CSV endpoint (daily, weekly, monthly).
- `TradingViewMcpProvider` is adapter-only; TradingView MCP tools are not a stable runtime
  dependency for npm consumers.

All providers normalize to `PriceCandle` (`timestamp`, OHLC, optional `volume`) and
`LatestPrice` (`symbol`, `price`, `timestamp`, `source`). The fetch override takes URLs as
strings so DOM-only `URL`/`RequestInit` types stay out of the published declarations. The build
emits ESM, CommonJS and declarations under `packages/prices/dist`; the CJS output has a nested
`package.json` so `require('@procharting/prices')` works although the root is `type: module`.
Gotcha: Yarn 1 can reuse a cached `file:` tarball with the same name, version and filename; use
a fresh tarball path or clear the Yarn cache when checking a repacked tarball.

### Dependencies

The `@procharting/*` library packages have no third-party runtime dependencies, only other
workspace packages (`prices` and `types` have none). `packages/mcp` depends on
`@modelcontextprotocol/sdk`.

## Licensing and distribution

- ProCharting is proprietary; the root `LICENSE` (all rights reserved) is the source of truth.
  Production, commercial, SaaS, hosted or embedded use and redistribution need prior written
  permission and a paid licence from Oleg Rabinovich. Install docs describe mechanics only.
- The root package and each distributable `@procharting/*` package declare
  `SEE LICENSE IN LICENSE` and ship a package-local `LICENSE`. Private harnesses
  (`app/procharts`, `benchmarks/*`, `services/*`) use `UNLICENSED`. Known inconsistency:
  `packages/mcp` declares `SEE LICENSE IN LICENSE` but has no `LICENSE` file.
- Nothing is published to npm (`npm view @procharting/core` returns 404); registry install
  commands are post-publication instructions. Publishing needs a writable `@procharting` npm
  scope, which the `.env` npm token cannot see (unverified).
- The repository root is a GitHub-install facade named `procharting`, kept separate from the
  `@procharting/*` names on purpose: workspace development and any npm publishing use the scoped
  packages, and only direct GitHub consumers import `procharting`. Installing
  `github:rabinovich101/ProCharting` runs the root `prepare` script, which builds every
  `packages/*` package and then runs `build:facade` (`vite.facade.config.ts` bundles
  `packages/core/src/index.ts` to `dist/`, then `scripts/write-root-facade-types.cjs`). Root
  `exports` map `.` to `dist/` and `./prices` to `packages/prices/dist`. `#path:/packages/core`
  installs are unsupported because core depends on siblings through `workspace:*`.

## Next.js app module boundaries

- `app/procharts/app/` owns route contracts, metadata, layouts and route handlers, not
  interactive implementations. Middleware is `app/procharts/middleware.ts`, beside `app/`.
- `app/procharts/features/<domain>` (`auth`, `backtester`, `chart`, `indicators`, `scanner`,
  `strategy`) owns client components, feature CSS, presentation helpers, configuration and
  browser persistence. By convention imports flow `app` → `features` → `lib`, with no barrels,
  so client/server boundaries stay visible. Exception: `lib/crypto-klines-upstream.ts` imports
  `features/chart/lib/candle-request-pool`.
- `packages/*` and `services/*` keep independent build, API and deploy boundaries; app feature
  organization does not leak into them. `packages/mcp` bundles `app/procharts/lib/mcp/server`
  and its `@/` imports (`@/lib/redis-cache` is shimmed in memory). No package or service imports
  `app/procharts/features/*`.
- `/`, `/scanner` and `/backtester` are thin Server Components mounting `ChartWorkspace`,
  `ScannerClient` and `BacktesterClient`. They are `force-dynamic` because the root layout
  publishes the deployment's public Supabase config per request; `/docs` stays static
  ([accounts-and-auth.md](accounts-and-auth.md#browser-auth-boundary)).
- Scanner: preset storage in `features/scanner/lib/scanner-preset-storage.ts`
  ([scanner-fields.md](scanner-fields.md#presets)), filter migration in `migrateScannerFilters`
  (`features/scanner/lib/scanner-client.ts`), requests and downloads in
  `features/scanner/services`, stateless header, notices, view bar and result table components.
- Backtester: request, polling and cancellation stay in `BacktesterClient`; results, symbols,
  trades and empty states are components over pure formatters in `resultPresentation.ts`.
- Admin users: auth and rendering in `app/admin/users/page.tsx`, the server-only Supabase query
  in `admin-users-data.ts` beside it.
- `components/brand-logo.tsx` (`PROCHARTING_LOGO_SRC`) is the logo on every route header; pages
  pass only a sizing class and own their context labels. The logo stays transparent everywhere;
  Scanner and Backtester add the main chart's outline shadow for contrast on light headers.
- `components/ui` holds copy-owned shadcn/ui primitives (`components.json`, `cn` in
  `lib/utils.ts`), adopted selectively: admin buttons and inputs use a `legacy` variant that
  keeps the existing tag/class/CSS contract. Default variants map onto the palette in
  `app/globals.css`, so generic use gets focus, border and state styling without a second
  theme. Chart rails, overlays, scanner tables, backtester ledgers and native dialog workflows
  stay domain components: their behaviour and markup are part of the product contract.
- `components/GoogleAnalytics.tsx` loads GA (`G-HW6ZYLMS7C`) via `next/script` from the root
  layout, never on `/auth/*` and never while the URL carries Supabase callback keys.

### Error and loading boundaries

- `error.tsx` in `app/`, `app/scanner`, `app/backtester`, `app/admin` and `app/auth` contains a
  fault to its segment; `reset()` re-renders only that subtree.
- `app/global-error.tsx` catches root-layout throws. It renders its own `<html>`/`<body>`,
  imports `globals.css` directly, and offers no retry, only the link back to `/`, because such
  faults usually reproduce and a retry that visibly does nothing is worse.
- `app/not-found.tsx` uses the dashed `empty-state` card, not `route-error`: a 404 is absence.
- All render through `components/route-error-screen.tsx`, which wraps content in
  `.chart-terminal`. This is load-bearing: the semantic colour tokens are declared on that class,
  not `:root`, so a screen outside it paints unstyled.
- `app/scanner/loading.tsx` and `app/backtester/loading.tsx` mount `WorkbenchShellSkeleton`.
  `/` has no `loading.tsx` on purpose: one there shifts hydration timing and breaks about
  eleven chart specs. The chart's loading frame comes from `EmailConfirmationGuard` (below).

### Loading states

- `components/ui/skeleton.tsx` is hand-authored against tokens and used by the auth gates,
  chart pane, widget bar, scanner table and backtester ledgers. It is content-shaped: the caller
  passes width and height, the component owns only radius and fill, so rows never reflow when
  values arrive. The 140ms anti-strobe delay is in CSS (`--motion-skeleton-in`); callers must
  not debounce around it.
- `components/app-shell-skeleton.tsx` exports `ChartShellSkeleton`, `WorkbenchShellSkeleton`
  and `ChartFieldSkeleton`; it is top-level so `features/auth` can use it without importing
  another feature. `ChartFieldSkeleton` is shared by the chart pane (`pane-overlays.tsx`) and
  `ChartShellSkeleton`, so a change to it affects both loading frames.
- `EmailConfirmationGuard` wraps every page from `app/layout.tsx` except `/admin`, `/docs` and
  `/auth/reset-password`; `AuthGate` is mounted only by `ScannerClient` and `BacktesterClient`.
  Both render the destination's frame while `getSession()` is in flight: the guard picks by
  pathname, `ChartShellSkeleton` for the chart and `WorkbenchShellSkeleton` for `/scanner`
  (chart theme) and `/backtester` (light).
- Pending is distinct from empty. In `ChartWorkspace`, `watchlistStockQuotesSettled` and
  `watchlistCryptoQuotesSettled` are read through `isQuotePending()`; `assetDetailsLoading` is
  passed to the widget bar as a prop.
  `WbValue` (`features/chart/components/widgetbar-value.tsx`) picks skeleton or value at the call
  site because the `widgetbar-format.ts` formatters only see a non-finite number; `WB_NO_VALUE`
  (em dash) is the shared sentinel. The alerts panel, community indicator catalog and backtester
  trades/symbols ledgers also separate loading from empty.

## Design system layer (`design/`)

UI work is design-first: every visual element is drawn and approved in `design/` before app
code. The process (Propose → Draw → Review → Promote → Implement → Verify → Sync), session rules
and definition of done are in `design/WORKFLOW.md`.

- `design/DESIGN.md` is the source of truth. YAML frontmatter holds tokens (colours dark and
  light, typography roles, radius, spacing, component specs with `-hover`/`-active`/`-focused`
  states); the body covers colour roles, type hierarchy, elevation (flat docked chrome;
  `--shadow-menu`/`--shadow-modal` only on floating layers), the state grammar, do's/don'ts and
  responsive rules.
- `design/tokens.css` uses the same variable names the app declares on `.chart-terminal` in
  `app/procharts/app/globals.css` (`--surface-0…3`, `--text-strong/-muted`, `--accent`,
  `--accent-soft`, `--positive`, `--negative`, `--warn`, `--focus-ring`, ...) plus `--radius-*`,
  `--space-*`, `--shadow-*`. Dark is default; `[data-theme="light"]` overrides. Both files must
  hold identical values, changed in `design/` first; this is kept by hand.
  `app/procharts/tests/design-token-parity.test.mts` checks only the nine `--chart-*` canvas
  tokens against the painter constants (`PALETTES`, `PRICE_SCALE_TEXT_COLORS`, ...) and that
  `globals.css` has no bare `var()` reference to an undeclared property.
- `design/gallery/index.html` opens directly in a browser and embeds one page per
  foundation/component from `gallery/components/*.html`. Pages use `var(--token)` only, render
  every state via forced `.is-hover`/`.is-active`/`.is-focus`/`.is-disabled` classes, and share
  `.pc-*` recipes in `gallery/preview.css`, the acceptance reference for app CSS. `preview.js`
  toggles theme by `postMessage` because `file://` frames are opaque origins.
- `design/proposals/` holds in-flight specs copied from `_TEMPLATE.md`, deleted once promoted.
- Verification: Playwright screenshot parity (app, gallery, reference, both themes) plus a grep
  gate against hard-coded colours in changed CSS.

### Skeleton tokens

`skeleton` is one of the `DESIGN.md § States` members (`skeleton`, `empty-state`,
`error-banner`, `route-error`, `notice-warn`, `pager`), drawn in
`gallery/components/loading-states.html`.

- `--skeleton-base` and `--skeleton-sheen` alias the surface ladder (`--surface-2`,
  `--surface-3`) so a surface with its own palette can re-point them. A custom property
  substitutes where it is declared, so both are declared in every block that declares the
  ladder: `:root` and `[data-theme="light"]` in `tokens.css`, `.chart-terminal` and
  `.chart-terminal[data-theme="light"]` in `globals.css`.
- `--motion-skeleton` is a 1400ms linear sweep; `--motion-skeleton-in` is 160ms ease after a
  140ms delay with `animation-fill-mode: both`, so a fetch under 140ms never paints a skeleton.
- Colour never animates: the sheen is a fixed gradient on a translating pseudo-element, because
  `color-mix()` inside `@keyframes` does not survive the CSS build (as with `.price-flash`).
  `prefers-reduced-motion: reduce` hides the sheen and drops the fade-in.
- `app/procharts/tests/e2e/loading-states.spec.ts` is the regression gate. It holds
  `/auth/v1/*` or `/api/*` open with route interception; an expired session token forces
  `getSession()` through a network refresh, which holds the auth gates open.

### Typography

- 27 roles × `--type-<role>-{size,weight,leading,tracking}` in `design/tokens.css`, mirrored in
  `globals.css`, following the Sentry design analysis (`getdesign.md/sentry`).
  `DESIGN.md § Typography` holds the tables and three deliberate deviations (an 11/12/13px dense
  tier, `body-lg` leading 1.6, a clamped `display-hero`).
- Weights are only 400/500/600/700; sizes are whole px, because fractional sizes rasterise
  soft. Grep gate:
  `grep -nE "font-(size|weight): [0-9]" <changed css>` must return nothing.
- Type tokens live on `:root`, not `.chart-terminal`: they do not vary by theme, and portaled
  menus and modals render outside the terminal subtree.
- `next/font/google` classes (Rubik, Geist, Geist Mono) sit on `<html>` in `app/layout.tsx`
  because `globals.css` composes `--font-ui`/`--font-mono` at `:root`; on `<body>` they would be
  out of scope.
- Canvas text cannot read CSS variables, so `getUiFontStack()` in
  `features/chart/lib/canvas-text.ts` reads the resolved `--font-ui` off `:root` once and
  memoises it.

## Typecheck, lint and CI

- `pnpm typecheck:packages` runs `tsc --noEmit` in each `packages/*` package that has a
  `package.json` (so not `proscript`, `scanner-core` or `benchmarks/*`); `typecheck:test` runs
  `tsc -p app/procharts/tsconfig.json`; `pnpm typecheck` runs both. The app's dependencies are
  absent from the pnpm install, so the app half is meaningful only after
  `npm ci --prefix app/procharts`; without it `tsc` reports thousands of phantom TS7026/TS2307
  errors. CI's `build` job runs install, build, test and `typecheck:packages` as blocking steps;
  the app is typechecked in the `admin-security` job after its own `npm ci`.
- `pnpm lint` runs typed ESLint over `packages/*/src`, `services/*/src` and
  `app/procharts/{app,components,features,lib,middleware.ts}`. CI runs it as a warning-only
  "Lint audit"; making it blocking is tracked in `todo.md` under "Tests, lint and CI coverage".
- CI installs pnpm through corepack from `packageManager`; Node 22 is the only runtime under
  test. The rest of CI is in [deploy-and-infra.md](deploy-and-infra.md).

## Playwright e2e harness (`app/procharts/tests/e2e`)

- `playwright.config.ts` serves on `127.0.0.1:3100` with `NEXT_DIST_DIR=.next-e2e` and one
  worker. Locally it starts plain `next dev`, not the Turbopack `npm run dev`, because Turbopack
  startup can fail on missing `.next` manifests. `E2E_NEXT_SERVER=production` (set in CI) runs
  `next build` then `next start`.
- Specs must not reach live Binance or an external Supabase project. Network mocks belong to
  each spec; there is no harness-wide mock. Chart specs mock `/api/binance` and replace the
  browser Binance WebSocket with a local no-op socket before the app boots.
- `NEXT_PUBLIC_SUPABASE_URL` is the app's own origin with a dummy publishable key, so the
  browser gets a real GoTrue client whose requests are same-origin and interceptable.
  Server-side `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are empty, so `/api/*` and
  `/admin` report Supabase as unconfigured.
- Auth is per spec: `signInAsTestUser(page)` (`tests/e2e/support/session.ts`) writes a session
  into the GoTrue storage key before load and route-mocks `**/auth/v1/**`. Specs for
  account-only surfaces (`/backtester`, `/scanner`, non-daily timeframes, indicators) call it;
  guest-tier specs do not and get a signed-out visitor with no auth network calls. Session
  seeding is the faster fixture and the default when a spec's subject is a signed-in surface;
  only the focused auth specs drive the signup, login, forgot-password and recovery forms,
  against intercepted GoTrue requests.

## Project verification skills

- Shared skills live in `.agents/skills/`; relative symlinks in `.claude/skills/` and
  `.cursor/skills/` expose them to Claude Code and Cursor, and Codex reads `.agents/skills/`
  directly. `.gitignore` admits only these two Claude skill links; the rest of `.claude/`,
  including personal settings, stays ignored and must not be committed.
- `create-verification-skill` keeps Cursor pstack's generator and feature-map examples byte for
  byte (provenance in `ORIGIN.md`), with separate Codex metadata for explicit invocation. The
  generator's maintenance skill is linked but not installed.
- `verify-procharting` owns launch instructions, a seed feature map in `features/` (chart,
  data-quality, documentation, drawings, github-actions, scanner, watchlists; not exhaustive)
  and `scripts/docs-smoke.mjs`, which drives the app's Playwright and Chromium DevTools Protocol.
- The docs smoke uses port 3100 with `.next-verification`, no account and a disposable context,
  so it runs sequentially with the e2e suites. It records actions, ARIA transcripts, theme
  persistence and Console/Network diagnostics under `.cache/verification/`; images are
  inspected, then removed.

## Repository knowledge graph (`graphify-out/`)

A generated architecture map of the whole repository, outside builds and runtime. `graph.json`
holds nodes, links and `built_at_commit`; `GRAPH_REPORT.md` records hubs, inferred bridges,
community cohesion and suggested investigations. Above 5,000 nodes `graph.html` renders the
community-aggregated view. `manifest.json` plus the semantic cache support incremental updates;
the final build drops unresolved external/import endpoints and collapses duplicate edges. The
graph is a snapshot: compare `built_at_commit` with `git rev-parse HEAD`, refresh with
`graphify update .`.

## Security notes

No `eval(` or `new Function(` in `packages/*/src`, `services/*/src` or the app's
`lib`/`features`; the `eval` calls in `lib/admin-login-rate-limit.ts` and
`lib/distributed-admission.ts` are Redis Lua `EVAL`. Exception: `createWorkerFromFunction`
(`packages/utils/src/workers.ts`, exported by `@procharting/utils`, no callers) runs
`fn.toString()` as a Blob-URL module worker. A Content-Security-Policy is set only on auth
responses in `middleware.ts` (see [accounts-and-auth.md](accounts-and-auth.md)).
