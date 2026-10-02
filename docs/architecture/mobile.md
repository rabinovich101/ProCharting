# Mobile: native app and mobile web chart shell

The Expo app in `app/mobile`, and the chart page's phone frame (≤767px) in `app/procharts`. Native
plan: [docs/mobile-architecture.md](../mobile-architecture.md); setup:
[app/mobile/README.md](../../app/mobile/README.md).

## Native app: package and composition

- Expo SDK 57, React Native 0.86, React 19.2.3, TypeScript 6, typescript-eslint 8 on the repo's
  ESLint 8 legacy config. Own pnpm workspace and lockfile.
- Expo Go SDK 57 gives email access only; Google/GitHub need the development build
  (`expo-dev-client` plus the app scheme).
- `app/app.tsx` composes providers, `useMobileAuth` and a full-screen `AccountScreen` modal, and
  opens on Watchlist. `features/watchlist`, `features/chart`, `features/auth` own their data and
  views; `components/` and `theme/` hold shared primitives and mobile-only tokens.
- Bottom bar (`components/bottom-navigation.tsx`): Watchlist, Chart (enabled once a chart target
  exists), Explore and Community ("coming later"), Menu.
- No Next.js runtime, provider secrets or web-renderer modules in the bundle. Quote contracts are
  feature-owned (the web quote type drags a component dependency). Shared code is pure only, by
  relative path: `app/procharts/features/auth/lib` (password policy, key validation) and
  `app/procharts/types`.

## Native watchlist and quotes

- `features/watchlist/api/watchlist-api.ts` reads `/api/stocks/snapshots` and
  `/api/binance/ticker24` from the public backend (or `EXPO_PUBLIC_API_URL`), 12s deadlines,
  validated at the wire. Explicit index aliases keep provider identity. Unsupported rows (ATOMUSD,
  BTC.D) never get a substitute price.
- The catalog is display metadata only, with nullable values and a loading / ready / stale /
  unavailable / unsupported status. Identity keeps the website's venue prefix apart from the shown
  ticker; Yahoo venue families and Binance spot route to exact provider symbols.
- `lib/use-watchlist-quotes.ts`: one cancellable loop over the active collection's members, next
  poll 30s after completion, paused in background, refreshed on foreground or request. Venues run
  concurrently; a failed read keeps last values as stale.
- Detail sheets resolve the selected symbol from current state. Receipt time shows as Fetched; the
  routes expose no market timestamp or cache age, so the app warns prices may be delayed. Stock
  session labels come from the response.
- Quote text fills its column, right-aligned, with natural line height. Do not fix the price/change
  line height: iOS auto-fit then shrinks a long price (BTC) to ~4px when a placeholder is replaced.

## Saved watchlists (`public.user_watchlists`)

- One row per user, shared by website and native:
  `infra/supabase/migrations/028_user_watchlists.sql` (atomic `lists`, `active_id`, owner-only RLS).
  DTO validation: `app/procharts/types/saved-watchlists.ts`.
- Website (`app/procharts/features/chart/lib/use-watchlist-persistence.ts`,
  `app/procharts/features/chart/services/watchlist-{controller,repository}.ts`): hydrates before
  allowing changes, serializes writes, isolates per-owner caches, imports legacy browser membership
  only when no account row exists (first resolved account claims it; cloud data always wins). A
  failed write keeps a pending owner cache and shows Retry. Refreshes on focus, online and
  visibility changes.
- Native (`lib/use-account-watchlists.ts`): remounts on account change; reads on login, foreground,
  manual refresh and every 15s while active, with a 15s deadline, visible retry and SDK retries off.
  Never uploads samples; signed-in loading, empty/missing libraries and failures never fall back to
  them. Names, sections and order come from the library; search, sort and the selected collection
  are local. No membership editing.
- Signed out: one labelled-sample collection named `Watchlist` (as on the website) holding every
  seeded symbol in its market, Stocks and Crypto groups. The strip shows that single tab; there are
  no category tabs, because the website offers guests none and every seeded row must stay reachable
  from the one list.

## Symbol page, Chart tab and `features/chart/`

- Row tap opens the symbol page: TradingView's iOS layout, carrying only features the project
  already has (no trade, news, drawings, indicators or alerts). 48px header with Back and an
  overflow for the quote-details sheet, badge and name, `SYMBOL · kind` with session dot, 32px quote
  with unit and labelled range return, plot, and range row `1D 5D 1M 3M YTD 1Y 5Y All` ending in
  expand.
- Expand or the bar's Chart cell opens the Chart tab: edge-to-edge plot, legend, axis last-price
  tag, 52px toolbar (symbol opens search, interval the interval sheet, `⋯` the chart-tools sheet:
  chart type, symbol details, change symbol, interval). Fullscreen hides the bottom bar. The Chart
  cell opens the last charted symbol or the collection's first row.
- Both screens sit in one modal over the watchlist, which owns the route (`symbol` | `chart` |
  closed) and the charted symbol. Spec: [design/DESIGN.md](../../design/DESIGN.md) "Native app
  symbol page, Chart tab and chart sheets"; plot geometry in
  `design/gallery/components/native-symbol-page.html`.
- Everything decidable without a device is pure and unit-tested. `lib/timeframes.ts` turns a range
  or interval into one history request: per-venue bar counts (1D is 78 five-minute bars for a stock,
  288 for a pair; YTD counts days since 1 January); the eleven intervals are the set `/api/stocks`
  and `/api/binance` both accept (no ticks, seconds, ranges). The Chart tab loads `CHART_BARS` 500
  and opens on the newest `CHART_VISIBLE_BARS` 150; `api/chart-api.ts` times out at 15s.
- `lib/chart-geometry.ts`: half-pixel grid, bodies 70% of pitch (1px floor), 4% padded range, left
  or right gutter, close/area paths, previous-close rule, last-price tag; `candleIndexAt` maps a
  finger to a column. `columns` and `lastClose` keep pitch past the last bar and the tag clamped on
  the axis, its rule drawn only in range. Over 400 days the axis labels months and years.
- `lib/chart-viewport.ts`: window math over a `ChartViewport` `{start, count}` (`types/chart.ts`),
  clamped at the left; pans may pass the last bar while `OVERSCROLL_KEEP_BARS` 5 stay; pinch spans
  `MIN_VISIBLE_BARS` 10 to the whole series around the focal column.
- `components/candle-chart.tsx` measures itself, draws with `react-native-svg`, owns gestures via
  the responder system. `scrub` (symbol page): any drag is the crosshair with a tooltip card.
  `navigate` (Chart tab): one finger pans, two pinch, a 350ms still hold is the crosshair feeding
  the legend.
- `lib/quote-presentation.ts`: unit (`USD` or the pair's quote asset), change suffix (`today`, `24h`
  for Binance), previous close, range return. Header numbers stay the quote; the range-labelled
  return is the one derived figure.
- Search (`api/search-api.ts`, `lib/use-symbol-search.ts`, 12s): `/api/symbols/search` for stocks
  and indices, plus the Binance spot catalog from `/api/binance/tickers` filtered on device, loaded
  once per session. A result the active collection carries (matched via `getQuoteRequest`, so
  `^GSPC` finds the SPX row) charts that row; others become metadata-only assets with explicit venue
  routing, quoted every 30s by `lib/use-symbol-quote.ts`. No add-to-watchlist.
- Gaps: history past the 500 loaded bars is not paged in; no double-tap viewport reset.

## Native accounts and OAuth

- `features/auth` does Google/GitHub, email login, signup, recovery, session persistence and logout
  through the existing Supabase gateway: the same account service the web Menu renders. Signup and
  recovery return to the website's confirmation/reset pages.
- Sessions live in Expo SecureStore (foreground-only refresh); the web preview uses its origin's
  storage. They are separate device sessions on one account database.
- `/api/auth/config` returns only the public URL and publishable key. Bootstrap validates both,
  rejects administrative keys, and accepts a public build-key override for older backends. Config
  and auth fetches time out at 15s.
- OAuth (`lib/oauth-flow.ts`) uses a system browser session and a transient PKCE client. The
  website's `/auth/mobile-callback` relays only a one-time code or bounded provider error plus the
  per-attempt state to `procharting://auth/callback`; the app validates it and exchanges the code
  before adopting the session into the SecureStore client. Provider secrets stay on Supabase. The
  route ships with the website; the gateway accepts redirects on the website host.
- Expo Go cannot register the callback scheme; it and the web preview show provider guidance and
  keep email access.

## Web preview, Metro proxy and delivery

- The API has no browser CORS allowance, so the Expo web preview uses the allowlist proxy in
  `metro.config.cjs`: quote, candle and search paths and `/api/auth/config` GET-only; auth paths
  only with their methods; `/rest/v1/user_watchlists` authenticated GET with required headers only.
  Native calls bypass it; exported web hosting must reverse-proxy the same paths.
- Metro serves the `app/mobile` of the checkout it started in; deploying Next.js or editing another
  checkout changes nothing. Update that worktree, install changed dependencies, open its current QR
  or URL. `--go` / `--dev-client` picks the runtime; the dev app connects over the LAN.
- iPhone signing uses the Personal Team in the ignored generated iOS project; the phone must trust
  the developer profile before launch.

## Mobile web chart shell (≤767px)

Viewport selection lives only in `app/procharts/app/globals.css`; no component calls `matchMedia` or
branches its render tree on width. The mobile-drawer flag records an explicit menu or
command-palette action; CSS decides whether that page is a desktop panel or a drawer.

- Frame tokens on `.chart-terminal`: `--chart-topbar-height` 38px (whole bar, hairline included) and
  `--chart-rail-width` 52px (44px on phones). The rail and `.mobile-rail-tab`, the flyout `left`,
  and the fixed menus' `top`/`max-height`/`max-width` read them. Legends clamp to the plot
  (`--chart-price-axis-width` / `--chart-plot-left`), not to these tokens.
- `@media (max-width: 767px)` blocks follow their base rules and win by source order. The only
  `!important`s override widget widths that are inline because desktop resizes them.
- `.chart-terminal` is `100dvh` + `overflow: hidden` (base `100vh` fallback; Safari's `vh` hides
  ~60px) with `overscroll-behavior: none`, so a canvas drag never pull-to-refreshes.
- `.chart-stage` has one track; `.wb-container` is hidden. The rail sits off the left edge and
  slides over the canvas on `data-mobile-rail="open"`, so the plot never reflows. `mobileRailOpen`
  (`chart-workspace.tsx`) is deliberately not persisted: every load starts with the full canvas. A
  14×48 `.mobile-rail-tab` rides the rail's edge.
- A widget picked from the menu or palette sets `data-mobile-drawer-open="true"`: the page spans the
  stage, drops resizer and rail, and gets a 42px header with a 44px Close that takes focus. Escape
  or Close returns focus to the control that opened it (`mobileWidgetReturnFocusRef`): the menu
  button, or More chart actions for the palette. A persisted desktop selection never opens it.
  Widget pages: [chart-widget-bar.md](chart-widget-bar.md).
- The command bar is one nowrap 37px row that is itself the scroller (`overflow-x: auto`; children
  `flex: 0 0 auto`, since a shrinking child squeezes to fit and the row never overflows); labels
  become glyphs, the rest is swiped to. `overflow-y: hidden` stops iOS rubber-banding it vertically.
  The `≤1200px` More chart actions block is `(min-width: 768px)`, so `.mobile-more-command` is
  hidden. `overflow-x: auto` makes the y axis a scrollport too, so row panels (`.header-panel`,
  `.toolbar-menu`) are `position: fixed` with 10px insets.
- `.mobile-menu-command` is `sticky; left: 0`, and the guest `.signed-out-auth-cluster`
  `sticky; right: 0`; the ~700px signed-in `.header-right-cluster` scrolls (its actions are also in
  the menu). A scroll listener sets `data-scroll-start`/`-end` on `.chart-topbar`, not on the row: a
  fade anchored inside the scroller would scroll away from the edge it marks. They drive 12px fades
  on `.mobile-menu-command::after`, `.chart-topbar::after` and the guest cluster's `::before`.
- The rail scrolls vertically, padded by `env(safe-area-inset-bottom)`, which needs
  `viewport.viewportFit: "cover"` in `app/layout.tsx`; that export also sets `userScalable: false`
  because the canvas pans and pinches itself over `touch-action: none`.
- Drawing menus are `position: fixed` beside the rail, 8px under the bar (the rail's `overflow-y`
  would clip them), height cleared of the safe area, DOM kept in `drawingToolsRef` for outside-click
  handling. Width is capped at `100vw - var(--chart-rail-width) - 8px`, and at ≤381px `min-width: 0`
  drops the per-family desktop minimums (widest 330px).
- `.chart-layout-cell` disables selection, tap highlight and the iOS callout; text selection and the
  callout are restored for inputs, textareas and editable drawing text. Touch-active canvas metadata
  suppresses the desktop context menu and hover tail during a phone gesture.

## Finger drawing

Rail modes (armed tool, drawing in progress, eraser, marquee zoom, replay bar picker) live once in
`handleMouseDown`/`Move`/`Up` (`chart-workspace.tsx`); a finger drag emits no compatibility mouse
events, so touch replays into them. Drawing model: [chart-canvas.md](chart-canvas.md).

- `handleTouchStart` routes a one-finger plot touch to the mouse pipeline while
  `isTouchDrawingMode()` holds, until lift (`canvas.dataset.touchGesture = 'drawing'`).
  `replayTouchAsMouse` builds a `ChartPointerMouseEvent`, so all 80 tools, magnet and history match
  desktop. That type is a `Pick` of the `React.MouseEvent` fields the handlers read; widening it
  means filling the new field in `replayTouchAsMouse`.
- `touchDrawingReplayRef` is set only during a replay; `isTouchDrawingReplayTail()` drops the same
  tap's compatibility events (no second anchor). Non-drawing taps still select.
- Past `CHART_TOUCH_MOVE_TOLERANCE_PX`, release replays `handleMouseDown`, so drag-to-draw and
  tap-tap both work; measure, freehand and marquee zoom own their drag.
- Pinch runs first and calls `endTouchDrawingGesture()`, which releases the stroke via
  `handleMouseUp` so no freehand path stays pending while the camera moves; zoom stays reachable
  mid-drawing. Only `area === 'plot'` is intercepted; scales and the time axis keep touch pan/pinch.

## Phone navigation and account access (web)

- No bottom navigation. `features/chart/components/account-menu.tsx` (`next/dynamic`), opened by
  `.mobile-menu-command` (☰, rendered at every width, shown only ≤767px), lists
  `MOBILE_DESTINATIONS` (Watchlist, Chart, Explore, Community) under **Go to** with
  `aria-current="page"`. Signed in, Watchlist and Community open their widget drawers (with current
  availability) and Explore goes to `/scanner`; for a guest all three open Log in.
- The Menu flag is transient `ChartWorkspace` state. One native modal: destinations, then Account
  (identity when signed in), Chart settings, Help center, then Log out, or Log in / Sign up for
  guests. The chart goes inert; Tab wrapping and unmount cleanup hold focus and restore the opener.
- Guest rows open `features/auth/components/AuthDialog.tsx` with `presentation="menu"` (Google,
  GitHub, then Email and Sign up), sharing the website dialog's forms, singleton client, gateway and
  database ([accounts-and-auth.md](accounts-and-auth.md)).
- Sign-in closes Menu on an identity change; repeated `SIGNED_IN` on focus does not. `handleSignOut`
  has an in-flight guard. Success with Menu open swaps the account rows for Log in / Sign up. On
  error a retained session keeps account rows with "Could not log out"; if the SDK already cleared
  the local session (it can on a 503), guest rows show "You are logged out on this device. Other
  sessions could not be signed out." Tokens are never restored.

## Tests and open items

- `app/procharts/tests/e2e/mobile-chart-shell.spec.ts` (393×852) is the net for otherwise invisible
  regressions: chrome that grows a row or column takes the phone's only screen, and gesture
  arbitration can hide the finger cursor while coordinates keep changing. It checks the frame (no
  document scroll, ≤40px scrolling bar with pinned menu, rail off-screen until its tab opens it 44px
  wide over an unchanged canvas, no bottom navigation with destinations in the menu, hidden widget
  bar, full-remainder canvas, auth buttons, contained menu), touch pan, off-center pinch with
  midpoint anchoring to a 10-bar close-up, zoom-limit reversal, pinch-to-pan handoff, long-press
  crosshair, preference-off pan, selection suppression, nine drawing menus at six viewports, finger
  drag-to-draw vs pinch.
- `production-main-page-repairs.spec.ts` QA-03 (palette-opened drawer inside the phone viewport) is
  red on main; see todo.md.
- `app/mobile`: `pnpm test` runs `tests/*.test.mts`; Playwright specs (`chart`, `watchlist`,
  `watchlist-sync`, `account-menu`) run on `expo start --web`. The ci.yml `Mobile app` job runs
  typecheck, lint, tests and e2e, and typechecks the shared `app/procharts` modules.
- Open (todo.md): "Mobile app" section (Android, device OAuth/email, native gestures, history
  paging), the production mobile Menu sign-in check, `expo install --check` / `pnpm export` in CI.
