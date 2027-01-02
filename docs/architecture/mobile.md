# Mobile: native app and mobile web chart shell

The Expo app in `app/mobile` and the chart page's phone frame (≤767px) in `app/procharts`. Plan:
[mobile-architecture.md](../mobile-architecture.md); setup: [README](../../app/mobile/README.md).

## Native app: package and composition

- Expo SDK 57, React Native 0.86, own pnpm workspace and lockfile. Expo Go gives email access only;
  Google/GitHub need the development build (`expo-dev-client` plus the app scheme).
- `app/app.tsx` composes providers and opens on Watchlist; `features/{watchlist,chart,auth}` own
  their data and views, `components/` shared primitives, `theme/` mobile-only tokens. No Next.js
  runtime, provider secrets or web-renderer modules in the bundle; shared code is pure only, by
  relative path (`app/procharts/features/auth/lib`, `app/procharts/types`, the Financials view
  models below, and the watchlist's price tick and Binance ticker stream from
  `app/procharts/features/chart/lib`). A shared file must not reach a component or an `@/` import,
  even for a type: the mobile typecheck follows both. The native quote type stays feature-owned.
  Every directory a value import reaches must be in `metro.config.cjs` `watchFolders` (tsc and
  the node tests resolve without it; only a bundle fails), and in CI's `mobile` path filter.
- Bottom bar (`components/bottom-navigation.tsx`): Watchlist, Chart (disabled until a chart target
  exists), Explore and Community ("coming later" placeholders), Menu.

## Native watchlist and quotes

- `features/watchlist/api/watchlist-api.ts` reads `/api/stocks/snapshots` and
  `/api/binance/ticker24` from the public backend (or `EXPO_PUBLIC_API_URL`). Unsupported rows
  (ATOMUSD, BTC.D) never get a substitute price. The catalog holds no prices; identity keeps the
  website's venue prefix apart from the shown ticker and routes to exact provider symbols.
- `lib/use-watchlist-quotes.ts` polls the active collection 30s after each completion, paused in
  background; a failed read keeps last values as stale. It also streams the rows the poll reads from
  Binance spot, over one `<symbol>@ticker` socket (the website's `crypto-ticker-stream.ts`), closed
  whenever the app is not active. Rows with no poll route (other venues) are not streamed.
- `lib/quote-book.ts` holds one collection's quotes outside React state. A row reads its own with
  `useLiveAsset`, so a tick (at most every 250ms) redraws that row and the open symbol page or
  chart, not the list. The status strip changes only with a poll or a row's status. The list is built from
  `getRanked()`, taken after a poll or when the user picks a sort (`rank()`), so ticks, status changes
  and the background never move a row. As on the website, a streamed quote outranks the poll for 10s, so a dead socket falls back
  to the poll by itself.
- `components/flash-price.tsx` colours a changed price, streamed or polled, with the website's
  `price-tick.ts`: the whole number for 500ms, then the changed digits. Reduce Motion drops the
  first step. Spec: `design/DESIGN.md` "Native app entry screen".
- The list's `refreshing` is true only for a pull. iOS scrolls a list to show a spinner the user did
  not pull, and does not scroll back, so passing the background polls moved the list a row each time.
- The routes give no market timestamp, so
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

## Financials data layer (`features/financials/`, Phase 7 wave 4)

The screens are the next section. The design is [DESIGN.md](../../design/DESIGN.md) "Native app
financials and fund Profile", from TradingView's phone web pages (decision 12, revised
2026-10-25); gallery `design/gallery/components/native-financials.html`.
[financials.md](financials.md#native-app-phase-7-wave-4) has the route contract.

- **Key.** `lib/financials-chart-key.ts`: `STOCK:<SYM>` for a stock or ETF row only (a bare symbol
  reads as Binance). `^GSPC` and account `INDEX:`/`FOREX:`/`COMMODITY:`/`BOND:` rows also quote from
  the stocks venue, so the venue alone does not decide it.
- **Kind** (decision 9). `lib/use-stock-instrument.ts` reads `/api/asset-details` with the
  directory spelling (`BRK.B`, not `BRK-B`, or the typed row is missed) as `symbol` and `base` (the
  route refuses a request without `base`). `lib/financials-entry.ts` turns it into Financials or
  Profile through the website's `getStockMetricsEntry`; a ready answer's `viewKind` wins.
- **Fetch.** `api/financials-api.ts` sends the Bearer and `If-None-Match`; every status comes back
  as an answer for the shared `classifyFinancialsAnswer`. `lib/financials-access-token.ts` reads
  `getSession()`, and `refreshSession()` once after a 401 (`autoRefreshToken` is off); an
  unreachable account server throws (Retry), a refused refresh token reads as signed out.
- **Poll.** `lib/financials-poller.ts` is the website hook's decision table plus what native adds:
  waits are max(backoff, `Retry-After`, `retryAfterMs`) on 2, 2, 3, 5, 8, then 15 s; the last
  200's body is kept with its ETag, so an unchanged poll is a bodiless 304; `pause()` aborts the
  request in flight (never a failure) and holds the next poll's due time, `resume()` repeats or
  re-arms it. `lib/use-financials-document.ts` binds it to `AppState` (paused whenever not
  `active`, as the watchlist does) and to `getMobileAuthClient()`.
- **Models.** `lib/financials-view-models.ts` re-exports the website's statement, overview and
  fund Profile builders, so screens show the website's values and `pnpm typecheck` holds those
  files to this app's `noUncheckedIndexedAccess`. The shared files must keep relative `.ts`
  imports, no React types, and no engine API Hermes lacks.
- **Hermes** (RN 0.86 Release build, iOS Simulator, 2026-10-20):
  - `Intl.DisplayNames` is missing; `fund-classification.ts` falls back to a generated CLDR table
    (`fund-country-names.ts`).
  - `Intl.DateTimeFormat` with `America/New_York` and `formatToParts` match Node across DST.
  - `findLast`, `Object.hasOwn`, `.at` and `replaceAll` are present.
  - `Intl.NumberFormat` and `toLocaleString` round a decimal tie half-even (`1.125` → `1.12`,
    `0.2465` → `0.246`), while V8 rounds it up (`1.13`, `0.247`). Hermes ignores `roundingMode`
    (`resolvedOptions()` has none). `lib/financial-number-format.ts` rounds half up on the
    shortest decimal before Intl formats, so both engines print the website's digits.
    `toFixed` already matches V8.

## Financials screens (`features/financials/components/`, Phase 7 waves 5 and 6)

- **Entry.** `SymbolScreen` draws `SymbolPageTabs` under the quote from `lib/symbol-page-tabs.ts`:
  a stock Overview | Financials, a fund Overview | Profile | Holdings, no row while the kind loads
  or for crypto and indices. A ready answer that flips the kind keeps the open page as the other
  kind (Financials ↔ Profile). Overview is the plot and range row as before, 16 under the track;
  the other tabs are one `ScrollView` holding the identity and quote (`symbol-header.tsx`), the tab
  row and `FinancialsPage`.
- **Fetching.** Every data hook sits above the tab branch: `useCandles`, `useStockInstrument`
  (asked on open, it names the tabs) and `useFinancialsDocument`, whose key stays `null` until a
  Financials, Profile or Holdings tab first opens and is kept for the symbol after that (the
  admission budget). `tests/financials.spec.ts` counts zero `/api/financials` requests until then.
- **Router.** `financials-page.tsx` maps the document state as the website's `FinancialsView`
  does: a spinner and the web's copy while loading or preparing (Retry once still preparing),
  "No financials for this symbol", Sign in (it opens the account menu), and the failed card's
  Retry; a ready answer without its fund scan is still preparing. No skeleton figures.
- **Pills.** All six are drawn (`FINANCIALS_PILLS` keeps a `built` flag for a future pill, whose
  body would say "<pill> is not available yet."). Overview: Key facts (Price as of, About,
  Ownership, Capital structure), then Valuation, Growth and Profitability, Segment revenue,
  Earnings, Dividends and Financial health with their links and per-section states. Statements:
  the paged chart over the statement pills, segment and table, in TradingView's template for the
  company (`readStatementTemplate`, re-exported from the website's view model: a bank's banking
  rows once its quote is ready, the industrial rows otherwise). Statistics, Earnings, Dividends and
  Segments as the website's tabs, each body routed before the Statements-only `pending` check. A
  key fact's chevron opens only a built pill. A tab, or a pill opened from the content, starts the
  page at its top; a kind a ready answer gave holds for the symbol through a retry.
- **Charts** (`components/charts/`, wave 6). The website's geometry (scales, frames, page windows,
  forecast zone, slots, waterfall steps, donut layout, fund series and sunburst) comes through the
  door; each native chart ports its web component's remaining math. Marks are react-native-svg
  (`Path`, `Rect`, `Line`, `Circle`, `ClipPath`, gradients); every label, tooltip, chip and badge
  is React Native `Text` over the SVG, because react-native-svg draws no tabular figures on iOS;
  only the fund sunburst keeps SVG `Text`/`TextPath` for its arc labels. Arcs are paths
  (`lib/chart-arcs.ts`; no `pathLength` on iOS), hatches are clipped stripe lines
  (`lib/chart-hatch.ts`), 1px rules are snapped to the pixel grid. Text widths come from one hidden
  measuring pass per font, cached for the app's life (`use-text-widths.tsx`); the chart reserves
  its height until then. A period label on a column under 50px wraps into two lines and grows the
  chart 17; an AUM tick under the last-value badge is not drawn.
- **Selection** (`chart-selection.ts`, `chart-tooltip.tsx`). A tap selects a column, arc, member
  or point: the band and the web's tooltip, clamped inside the chart with its notch on the column.
  One selection app-wide: a second tap, a miss on any chart, another chart, a pill, tab or fund
  range change, or the page scroll starting (`onScrollBeginDrag`) dismisses it. Taps only, so the
  page keeps its vertical scroll. Inside the symbol page's scroller (`ChartViewportProvider` in
  `symbol-screen.tsx`, `chart-viewport.tsx`) the tooltip never rises above the scroller's top and
  drops its notch when pushed down. Positioned chart text sets `allowFontScaling={false}`, so
  Dynamic Type cannot break the geometry; legends scale.
- **Parity.** Heights, rule and label rows, radii, gaps, pagers, legends and tooltips match the
  gallery exactly. Widths that hang on an axis label's width differ by up to about 3px: the
  gallery's charts were serialized with Rubik metrics, the app measures the system font (soft
  targets, D1 of the wave 6 plan). Label wraps follow the same metrics: a word wider than its
  column breaks inside it, "adjustment / s" on iOS, "adjustme / nts" in the gallery. Expo web does
  not prove text layout on iOS: a long `Text` in a column aligned `flex-start` keeps its one-line
  width and iOS clips it (the quiet Dividends card, fixed in wave 6), while react-native-web wraps
  it; specs assert such a Text's width.
- **Fund tabs.** `fund-profile-*.tsx`: Key stats, Fund info (copy buttons through `expo-clipboard`,
  CUSIP and FIGI under "+2 more"), Classification, Returns (`PeriodTable` `variant: 'returns'`),
  What's in the fund (lists, region, Top 10, See all holdings) and the payout history
  (`payout-history.tsx`, the stock Dividends pill's too); an ETN draws none of Classification,
  What's in the fund or Dividends. Holdings (`fund-holdings-*.tsx`) mounts its first 40 rows with
  the tab and the rest the next frame: SPY's 505 rows took 591 ms at once, 211 ms staged, in an iOS
  Release build.
- **Primitives.** `lib/financials-layout.ts` holds the DESIGN measures and type sizes;
  `lib/financials-colors.ts` the colours: the light `--fin-*` values the screens read and every
  `--viz-*` value of `design/tokens.css`, which `tests/financials-colors.test.mts` pins (a new
  `--viz-*` token needs its entry even before a screen reads it). `PeriodTable` is a frozen label column beside a
  horizontal `ScrollView` (React Native has no sticky cells), every row height from the model so
  the halves cannot drift; it opens on its newest columns (or its first) and again when its
  `resetKey` changes, and shows a seam once scrolled. Pills, toggles and segment buttons take
  `hitSlop` to a 44px touch height, the pill row reserving the 5px it overhangs.
- **Shared code.** Screens reach the website's models only through
  `lib/financials-view-models.ts` re-exports. The chart frame is the website's (G2b): bars start
  on `valueToY(frame, scale, 0)` (TradingView's value rows, no gap) and are at least 1px tall,
  the y labels sit on `readLabelRow`, and the slot inset is slot / 22; the native charts read
  them through the door, and their visual check against TradingView's phone pages is G5's. The
  website now sets each label's baseline in TradingView's HTML line box (`readLabelBoxTop`,
  `readXLabelBoxTop`, `useLabelBaseline`, G2d); native keeps centring on `readLabelRow` and
  `xLabelRow` until G5. The shared view models label an SEC period in TradingView's numbering
  (`formatSecPeriodLabel`, G2d), so native reads NVDA's FY2026 as "2025" and its 2027-Q2 as
  "Q2 '26", and `describePeriodRange` speaks those years. An SEC period's date line is the month
  TradingView files it under (`formatSecPeriodDateLabel`): NVDA's quarter to 2021-05-02 reads
  "Apr 2021" on native's Statements and Statistics too. The
  page rule is the website's `resolveChartWindow` (G2c): pagers only past seven columns, so the
  native stacked chart drops them at exactly seven too; the native grouped and bar-line charts
  keep seven slots with `resolveFirstSlot` and pass it to `resolveForecastZone` as `firstSlot`
  until G5e. `isExchangeTradedNote` moved to
  `packages/scanner-core/src/financials/document.ts` (re-exported from the normalizer) because its
  old module pulls in normalizers this app's `noUncheckedIndexedAccess` rejects.
- **Specs.** `tests/financials-route.ts` signs in against stubbed account services, lists AAOI,
  SPY, VXX, AAPL, JPM, TSM, BND and BRK.B (served as `brk-b-ready.json`), and answers
  `/api/asset-details` and `/api/financials` from the website's fixtures by path (this project has
  no Node types). One spec per pill and chart family (`financials-*.spec.ts`); Node pins of the
  shared chart numbers in `financials-shared-charts.test.mts` and `financials-chart-kit.test.mts`.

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
  - `/api/asset-details` is a public GET like the quote paths.
  - `/api/financials` is GET only and forwards only `authorization`, `accept` and
    `if-none-match`.
  - Every answer passes back `Retry-After`, `ETag` and `x-financials-stale`, a 304 included
    (`tests/metro-proxy.test.mts`).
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
  `watchlist-live-ticks`, `watchlist-sync`, `account-menu`) run on `expo start --web`. Every spec
  that opens the app calls `routeTickers` (`tests/ticker-route.ts`), or its crypto prices come from
  the real exchange. The ci.yml `Mobile app` job
  (typecheck, lint, tests, e2e) also typechecks the shared `app/procharts` modules. When the e2e
  step fails, the job uploads `app/mobile/test-results/` as artifact
  `mobile-e2e-test-results-attempt-<n>` (7 days): each failed test's `trace.zip` and
  `error-context.md`, plus `report.json`, the JSON reporter `playwright.config.ts` adds under `CI`
  with per-test durations and worker indexes. It has to be this job: the runner
  is discarded after it. A spec that
  signs in must call `routeTelemetry` (`tests/telemetry-route.ts`) from its mocks: the mocked
  auth config points `websiteOrigin` at production, and an unrouted heartbeat logs a CORS console
  error about 200 ms later, which races the specs' `errors` checks. A spec that presses inside a
  `Modal` right after opening it must first wait for the slide (`waitForSlideIn` in
  `tests/modal-slide.ts`; `openMenu` and `openSymbol` do): react-native-web slides a Modal in with
  a 250 ms CSS animation, and a press that starts on a still-moving control is lost (the control
  only takes focus). The wait is on the animation, not on y = 0: the Modal's first render is
  transparent and already reads its resting y (0 for a full screen). Bottom `Sheet`s are the same
  kind of Modal and `chart.spec.ts` / `watchlist.spec.ts` wait the same way after every sheet
  trigger; a sheet with no testID passes the control about to be pressed. Until its slide ends a
  Modal is not the active one, so the screen under it keeps the focus trap.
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
