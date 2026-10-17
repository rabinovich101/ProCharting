# Mobile: native app and mobile web chart shell

The Expo app in `app/mobile` and the chart page's phone frame (≤767px) in `app/procharts`. Plan:
[mobile-architecture.md](../mobile-architecture.md); setup: [README](../../app/mobile/README.md).

## Native app: package and composition

- Expo SDK 57, React Native 0.86, own pnpm workspace and lockfile. Expo Go gives email access only;
  Google/GitHub need the development build (`expo-dev-client` plus the app scheme).
- `app/app.tsx` composes providers and opens on Watchlist; `features/{watchlist,chart,auth}` own
  their data and views, `components/` shared primitives, `theme/` mobile-only tokens. No Next.js
  runtime, provider secrets or web-renderer modules in the bundle; shared code is pure only, by
  relative path (`app/procharts/features/auth/lib`, `app/procharts/types`). Quote types stay
  feature-owned because the web one drags a component dependency.
- Bottom bar (`components/bottom-navigation.tsx`): Watchlist, Chart (disabled until a chart target
  exists), Explore and Community ("coming later" placeholders), Menu.

## Native watchlist and quotes

- `features/watchlist/api/watchlist-api.ts` reads `/api/stocks/snapshots` and
  `/api/binance/ticker24` from the public backend (or `EXPO_PUBLIC_API_URL`). Unsupported rows
  (ATOMUSD, BTC.D) never get a substitute price. The catalog holds no prices; identity keeps the
  website's venue prefix apart from the shown ticker and routes to exact provider symbols.
- `lib/use-watchlist-quotes.ts` polls the active collection 30s after each completion, paused in
  background; a failed read keeps last values as stale. The routes give no market timestamp, so
  detail sheets show receipt time as Fetched and warn of delay. Never fix the price/change line
  height: when a placeholder is replaced, iOS auto-fit shrinks a long price (BTC) to ~4px.

## Saved watchlists (`public.user_watchlists`)

- One row per user, shared by website and native:
  `infra/supabase/migrations/028_user_watchlists.sql` (atomic `lists`, `active_id`, owner-only RLS).
  DTO validation: `app/procharts/types/saved-watchlists.ts`.
- Website (`app/procharts/features/chart/`: `lib/use-watchlist-persistence.ts`,
  `services/watchlist-{controller,repository}.ts`): hydrates before allowing changes, serializes
  writes, isolates per-owner caches. Legacy browser membership is imported only when no account row
  exists (first resolved account claims it; cloud data wins). A failed write stays in a pending
  per-owner cache and shows Retry; focus, online and visibility changes re-read the row.
- Native (`lib/use-account-watchlists.ts`): remounts on account change; reads on login, foreground,
  manual refresh and every 15s while active, with a visible retry and SDK retries off. Names,
  sections and order come from the library; search, sort and the selected collection stay local. No
  membership editing. Signed-in states never fall back to samples, and samples are never uploaded.
- Signed out: one labelled-sample collection named `Watchlist`, as on the website, with no category
  tabs so every seeded row stays reachable from the one list.

## Symbol page, Chart tab and `features/chart/`

- Row tap opens the symbol page (TradingView's iOS layout, only features the project has); expand or
  the bottom bar's Chart cell (last charted symbol, else the collection's first row) opens the Chart
  tab, whose fullscreen hides the bar. Both sit in one modal; the watchlist owns the route and the
  charted symbol. Spec: [DESIGN.md](../../design/DESIGN.md) "Native app symbol page, Chart tab and
  chart sheets"; plot geometry in `design/gallery/components/native-symbol-page.html`.
- Device-free logic is pure and unit-tested in `lib/` (`timeframes`, `chart-geometry`,
  `chart-viewport`, `quote-presentation`). Intervals are only those `/api/stocks` and `/api/binance`
  both accept; the range return is the one derived header figure.
- `components/candle-chart.tsx` (`react-native-svg`): on the symbol page any drag is the crosshair;
  on the Chart tab one finger pans, two pinch, a still hold is the crosshair.
- Search (`lib/use-symbol-search.ts`): `/api/symbols/search` plus the Binance spot catalog; a result
  the active collection carries (via `getQuoteRequest`) charts that row, others become metadata-only
  assets with explicit venue routing, quoted every 30s by `lib/use-symbol-quote.ts`.
- Candle history (`lib/use-candles.ts`) reloads on symbol, interval, limit or explicit retry changes;
  it has no polling or live stream. Independently polled quotes can therefore update while the
  plotted candles remain unchanged.
- Chart interval, style and fullscreen state are component-local (`components/chart-screen.tsx`);
  native chart preferences do not persist as saved account layouts. Account watchlist synchronization
  does not import TradingView accounts or chart configurations.
- Gaps: no add-to-watchlist, no paging past the 500 loaded bars (`CHART_BARS`), no double-tap reset,
  native indicators, drawings or alerts.

## Native accounts and OAuth

- `features/auth` does Google/GitHub, email, signup, recovery and logout via the Supabase gateway;
  signup/recovery use the website's confirmation/reset pages. Sessions: SecureStore (foreground-only
  refresh), web-preview origin storage; separate device sessions, one account database.
- `/api/auth/config` returns only the public URL and publishable key; bootstrap rejects admin keys,
  and older backends without the route take `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` at Metro start.
- OAuth (`lib/oauth-flow.ts`) uses a system browser session and PKCE. The website's
  `/auth/mobile-callback` relays only a one-time code or bounded error plus the attempt's state to
  `procharting://auth/callback`; the app validates the state before exchanging the code. Provider
  secrets stay on Supabase. The route ships with the website, whose host the gateway's redirect
  allowlist must include. Expo Go and the web preview can't register the scheme; email works.

## Web preview, Metro proxy and delivery

- The API has no browser CORS allowance, so the Expo web preview uses the allowlist proxy in
  `metro.config.cjs` (`/rest/v1/user_watchlists` is authenticated GET only). Native calls bypass it;
  exported web hosting must reverse-proxy the same paths.
- Metro serves the `app/mobile` of the checkout it started in, so a Next.js deploy or another
  checkout's edits never reach the phone: update that worktree, install changed deps, open its
  current QR or URL. `--go` / `--dev-client` picks the runtime; the phone must share Metro's LAN.
- iPhone signing uses the Personal Team; the phone must trust the developer profile before launch.

## Mobile web chart shell (≤767px)

- Viewport selection lives only in `app/procharts/app/globals.css`; no component calls `matchMedia`
  or branches on width (`.mobile-menu-command` renders at every width, shown only ≤767px).
  `@media (max-width: 767px)` blocks follow their base rules and win by source order; the only
  `!important`s override inline widget widths.
- Rail, rail tab, flyout and fixed menus position by `.chart-terminal`'s `--chart-topbar-height` /
  `--chart-rail-width` (44px on phones); legends clamp to the plot instead.
- `.chart-terminal` is `100dvh` (Safari's `vh` hides ~60px) with `overscroll-behavior: none`, so a
  canvas drag never pull-to-refreshes. `app/layout.tsx` sets `viewportFit: "cover"` (the rail pads
  by the safe area) and `userScalable: false` (the canvas pans and pinches itself).
- The widget bar is hidden. Only a widget picked from the menu or palette opens as a drawer (never a
  persisted desktop selection), and closing refocuses the opener
  ([chart-widget-bar.md](chart-widget-bar.md)). `.mobile-rail-tab` slides the rail over the canvas
  so the plot never reflows; `mobileRailOpen` (`chart-workspace.tsx`) is deliberately not persisted:
  every load starts with the full canvas. Fixed drawing menus escape the rail's `overflow-y` clip
  but keep their DOM in `drawingToolsRef` (outside-click handling); ≤381px drops desktop min-widths.
- The command bar row is the horizontal scroller; children must not shrink, or they squeeze to fit
  and it never overflows. Its `overflow-x: auto` makes y a scrollport too, so `overflow-y: hidden`
  stops iOS rubber-banding and row panels are `position: fixed`. Scroll-edge attributes go on
  `.chart-topbar`, not the row, or the fades scroll away. `.mobile-menu-command` sticks left and the
  guest `.signed-out-auth-cluster` right; the signed-in `.header-right-cluster` scrolls, so its
  actions must also be in Menu. More chart actions (≤1200px) is `(min-width: 768px)` only.
- `.chart-layout-cell` suppresses selection, tap highlight and the iOS callout, restored for inputs,
  textareas and editable drawing text; a phone gesture suppresses the context menu and hover tail.
- The zoom/scroll/reset bar is hidden until a finger touches the pane and fades 3 s after the last
  lift; a two-finger double tap resets the view
  ([chart-controls.md](chart-controls.md#pane-stack-controls)). TradingView's phone web never
  shows the bar; this one keeps the desktop fade because the buttons are still useful.

## Finger drawing

- Rail modes live once in `handleMouseDown`/`Move`/`Up` (`chart-workspace.tsx`); touch replays into
  them because a finger drag emits no mouse events ([chart-canvas.md](chart-canvas.md)).
- While `isTouchDrawingMode()` holds, a one-finger plot touch goes through `replayTouchAsMouse`, so
  all tools, magnet and history match desktop; `replayTouchAsMouse` must fill any field added to
  `ChartPointerMouseEvent` (a `Pick` of the `React.MouseEvent` fields the handlers read).
- Drag-to-draw and tap-tap both work (measure, freehand and marquee zoom own their drag); one tap's
  trailing compatibility mouse events add no duplicate anchor; non-drawing taps still select. Pinch
  runs first and releases the stroke (zoom works mid-drawing); the axes keep their pan/pinch.

## Phone navigation and account access (web)

- No bottom navigation. ☰ opens `features/chart/components/account-menu.tsx`: **Go to** (signed in,
  Watchlist and Community open widget drawers and Explore opens `/scanner`; guests get Log in), then
  account rows. Its flag is transient `ChartWorkspace` state; the chart goes inert, Tab wraps, and
  unmount refocuses the opener. Guest rows open `features/auth/components/AuthDialog.tsx` with
  `presentation="menu"`, sharing the website dialog's forms and singleton client
  ([accounts-and-auth.md](accounts-and-auth.md)).
- Supabase re-fires `SIGNED_IN` on focus; sign-in closes Menu only on an identity change. A failed
  logout keeping a session shows "Could not log out" on account rows; if the SDK already cleared the
  local session (a 503 can), guest rows show "You are logged out on this device. Other sessions
  could not be signed out." Tokens are never restored; `handleSignOut` has an in-flight guard.

## Tests and open items

- `app/procharts/tests/e2e/mobile-chart-shell.spec.ts` (393×852) exists because grown chrome eats
  the phone's only screen and gesture arbitration can hide the finger cursor while coordinates
  change. Checks: frame (pinned menu, 44px rail, hidden widget bar, auth buttons), pan (also
  preference-off), pinch (zoom-limit reversal, pinch-to-pan handoff), crosshair, selection
  suppression, nine drawing menus at six viewports, finger drawing, the navigation bar's touch
  reveal and fade (also on a hover-capable touch screen) and the two-finger double-tap reset.
- `app/mobile`: `pnpm test` runs `tests/*.test.mts`; Playwright specs (`chart`, `watchlist`,
  `watchlist-sync`, `account-menu`) run on `expo start --web`. The ci.yml `Mobile app` job
  (typecheck, lint, tests, e2e) also typechecks the shared `app/procharts` modules. A spec that
  signs in must call `routeTelemetry` (`tests/telemetry-route.ts`) from its mocks: the mocked
  auth config points `websiteOrigin` at production, and an unrouted heartbeat logs a CORS console
  error about 200 ms later, which races the specs' `errors` checks.
- Open (todo.md): `production-main-page-repairs.spec.ts` QA-03 (palette-opened phone drawer) is red
  on main; the "Mobile app" section (Android, device OAuth/email, native gestures, history paging);
  the production mobile Menu sign-in check; `expo install --check` / `pnpm export` in CI.


## Runtime telemetry

The native entry point installs a reporting wrapper around the existing fatal-error handler,
then preserves the original handler's behavior. The root runtime boundary reports React failures
and a five-minute heartbeat while authenticated. Events use `/api/telemetry` with the current
Supabase bearer and contain safe categories and route templates, without raw messages/stacks.
The shared schema is `app/procharts/lib/telemetry-event.ts`; Metro watches that directory, and
CI's mobile path filter includes changes to this schema. The transport uses an AbortController
and explicit timer because React Native's AbortSignal has no static `timeout` method. Tests
exercise the actual React Native AbortController implementation. See [observability](observability.md)
for ingestion, status semantics and configuration. An updated native build must be installed
before its events can appear; bundle compilation does not establish installed-device behavior.
