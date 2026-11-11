# Chart workspace

How the `/` chart page is owned and laid out. Candle loading:
[chart-data-loading.md](chart-data-loading.md); drawing and painter internals:
[chart-canvas.md](chart-canvas.md). App paths are under `app/procharts/`; bare file names are in
`features/chart/components/` or `features/chart/lib/`.

## Ownership

- `features/chart/components/chart-workspace.tsx` is the page: `ChartWorkspaceContent` owns client
  state and lifecycle and feeds the extracted `ChartStage`, `ChartPane`, control bars, rail,
  legend and dialogs. It paints Canvas 2D itself, not through `@procharting/core` or the GPU
  renderers ([repository.md](repository.md)).
- A hook the workspace calls does not isolate renders. The staged refactor (state atoms into
  `features/chart/state/chart-workspace-store.ts`, render boundaries) is open in `todo.md`.
- `ChartLayoutController` owns account layouts ([accounts-and-auth.md](accounts-and-auth.md)).
  Backtester run ownership and download authorization are open (`todo.md`, "Security and auth";
  [compliance review](../reviews/2026-09-05-claude-compliance.md)).
- Browser QA: `.agents/skills/verify-procharting/SKILL.md` and its `features/` maps.
- Lint gotcha: the app has no ESLint dependency, so only a local `next build` lints (via a parent
  folder's ESLint; errors fail it, `features` is skipped). The `Dockerfile` and the e2e server
  (`--no-lint`) never lint.

## Startup critical path

- `CandlePreflightScript` (`app/layout.tsx`, `/` only) replays the recorded opening request, or on
  a fresh visit with an empty query string `/api/binance?symbol=BTCUSDT&interval=1d&limit=300`.
  Only candle-route URLs replay; adoption needs the exact URL and keeps `x-candle-confirmed`.
- The settings, indicator-settings, auth, alert, icon and account dialogs and menus are
  `next/dynamic` behind open-state guards; symbol search stays eager to keep focus/select-on-open.
- Foreground market-data reads and background workers share one 4-connection pool (`DB_POOL_MAX`,
  `services/market-data/src/config.ts`) that timed out under a slow stock-history burst; fix open
  in `todo.md`. PostgreSQL ran with 128 MiB shared buffers on rotating/SSHD storage; serving and
  disks: [deploy-and-infra.md](deploy-and-infra.md). Evidence:
  [loading review](../reviews/2026-09-06-chart-loading-performance.md),
  [infrastructure review](../reviews/2026-09-06-chart-infrastructure.md).

## Split layouts and panes

- Splits are configuration in `chart-layout-options.ts` (default `1-single`, up to 16 panes; menu
  spec `design/gallery/components/menus.html#layout-setup`). Each cell is a `ChartPane` session
  with its own symbol, timeframe, candles and view state. Symbol and timeframe controls change
  only the active (last clicked) pane unless that sync is on (sync keys `symbol`, `interval`,
  `crosshair` (default on), `time`, `dateRange`). New panes copy the active.
- Crypto panes share one socket per venue (`crypto-websocket-coordinator.ts`); stock panes share
  one EventSource per workspace. Legend menus and indicator settings are addressed by pane index
  and indicator id, so a shared overlay control never opens in every pane.

## Command bar

- Left: symbol search, feed dot, timeframe (`features/chart/data/timeframe-options.ts`), chart
  style, Indicators. Signed in, the middle and right groups follow; signed out, only Log in / Sign
  up ([chart-controls.md](chart-controls.md#command-bar)). Prices live in the legend and axis
  marker. Header modals are fixed descendants of the bar, whose stacking context sits above
  chart-stage controls so backdrops cover the rail. Icons: `HEADER_ICON_PATHS` (`header-icon.tsx`,
  styled in `app/globals.css`); chart-style glyphs are CSS-drawn.
- Symbol search ([quotes-and-symbols.md](quotes-and-symbols.md)) offers Binance spot pairs from
  `/api/binance/tickers` (exchangeInfo TRADING spot pairs) plus curated pairs.
- Known gaps: Trade opens broker selection with no execution backend; Publish rows only close the
  menu; on the Symbol tab of Chart settings only the chart-type picker and Timezone are live.

## Financials view (workspace side)

The details header's Metrics menu opens the Financials view, or a fund's Profile, over the
analysis area ([chart-widget-bar.md](chart-widget-bar.md#metrics-menu); the view itself:
[financials.md](financials.md#the-view)).

- **State.** `workspaceView: 'chart' | 'financials'` is in `chart-workspace-store.ts`.
  `ChartWorkspaceContent` is its only subscriber and passes it down as props.
  `workspaceViewRef` serves the two mount-once paths: the rAF loop and the keydown handler.
- **Opening.** `openFinancialsView(entry)` sends a signed-out visitor to the sign-up dialog
  instead. Otherwise, before the view appears, it:
  - pauses replay;
  - closes Strategy Lab, the indicator editor, the header menus and panels, the legend and
    scale-settings menus, and the phone widget drawer;
  - ends every drawing interaction: the active tool, a pending drawing, the text editor, the
    content-tool dialog and the drag refs.
- **Closing.** Back, sign-out and the widget bar's Strategy Lab toggle all close the view.
  - Closing sets `chartDirtyRef`, so the next frame repaints whatever changed underneath.
  - A retarget (search, a watchlist click) keeps the view open. Its kind follows the new
    symbol's Metrics entry: an ETF turns it into Profile.
- **Paint gate.** While the view is open, `animate()` skips `paintChartSurfaces()` and leaves
  `chartDirtyRef` set.
- **Hotkeys.** The document keydown handler returns at its very top while the view is open:
  undo/redo, replay transport, Shift+W, the Alt scale keys and the drawing keys never reach the
  hidden chart.
- **Command bar.** `header.chart-topbar[data-workspace-view='financials']` hides the bar's
  controls (`.mobile-menu-command`, `.toolbar-dropdown`, `.feed-dot`, `.command-divider`,
  `.desktop-header-command`, `.header-right-cluster`) with `visibility: hidden`.
  - The header modals stay live, because they are direct children of `.top-command-bar` with
    other classes. The view's search button opens the existing symbol search, and the sign-in
    dialog opens there too.
  - `FinancialsHeader` is an overlay inside the topbar. Its right inset is the widget bar
    column's width, `getWidgetbarColumnWidth(widgetbarPage !== null, widgetbarWidth)`
    (`lib/workspace-ui-state.ts`), the value `widgetbar.tsx` sets on the container. Its letter
    logo takes the selected symbol option's `base` (the ticker).
  - The overlay is 56px tall and reaches 7px below the 49px strip, so the tab bar lands 65px
    from the top, as in the gallery. The strip above the widget bar stays empty.
- **Stage.** `section.chart-stage[data-workspace-view='financials']` keeps the rail, the
  layout grid, the phone rail tab and the replay bar mounted, `visibility: hidden` and `inert`.
  - The rail and the replay bar sit in `div.chart-stage-slot { display: contents }` wrappers,
    which carry the `inert`.
  - It never uses `display: none`, which would resize the canvases to 0.
  - `FinancialsView` is `next/dynamic` with a tab-bar skeleton fallback styled in `globals.css`.
  - It is size-contained (`contain: size`). `.chart-terminal` has only a `min-height`, so without
    containment the view's content grew the stage past the window, and its scroller never
    scrolled.
    It covers grid columns 1-2 at z-index 43: above the rail (42) and the widget bar (40, raised
    to 44 while the view is open so the Metrics menu can overlap it), below the topbar (90).
  - It is keyed by account and kind, so a new account or a Financials ↔ Profile switch starts
    it over.
- **URL.** The view writes no URL state, and Share ships disabled. A second writer beside the
  `?symbol=` effect would race it.

## Chart context menu

- `chart-context-menu.tsx` attaches only to `ChartStage`'s price canvas. Non-left mouse-downs and
  macOS Control-click return before drag logic, keeping the Windows Ctrl magnet. Empty panes and
  panes without a live price range get no clicked-price state; the guard reads current canvas
  bounds. `ChartStage` keeps only menu state and routes actions to existing owners; order rows
  never simulate execution.
- The menu is a popup layer of the dismiss stack, its only Escape path. Its key handler and the
  Chart template flyout's (a sibling portal, so its keys never reach the menu's) stop every other
  key, so the chart's hotkeys (E, R, Delete, Ctrl/Cmd+Z) do not act while focus is in the menu.
- Removing a pane's indicators is one history entry. It deletes that pane's drawings on every
  removed indicator, shared ones included, and the pane-owned indicators; a legacy shared
  `ActiveIndicator` instead gets the pane added to `excludedPaneIndexes`, so sibling panes keep
  it. Spec: `tests/e2e/chart-context-menu.spec.ts`.

## Legends and lower panes

- The instrument legend is a DOM overlay (`instrument-legend.tsx`); the canvas does not paint it.
  Last-day change compares with the last candle before the legend candle's UTC day, whatever the
  display time zone. Toggles: `ChartSettingsState` in `features/chart/types/rendering.ts`,
  normalized over `DEFAULT_CHART_SETTINGS`; old `showBuySellButtons` migrates to `showChartLogo`.
- Indicators are registry-backed ([indicators.md](indicators.md)). Legend rows mirror the canvas:
  overlays under the OHLC row, volume over the price pane's bottom band, oscillators over their
  panes. Overlays join Y auto-fit; oscillators are stacked canvases sharing the time scale. Series
  are cached per pane by candle-array reference and indicator state, so hover reads legend values
  without recomputing.
- MACD with default colors uses `fourColorHistogram` (`lib/indicators.ts`), outside the shared math
  core because coloring is presentation. Rising is strict `previous < current`.

## Scales and navigation

- The view is logical bar slots, not `candles.slice`: empty slots may sit beyond either end, start
  indices are unbounded, and backfill prepends without moving the window. Ranges are fractional.
- Wheel zoom keeps a visible newest candle at its x (off-screen: right edge); the navigation +/-
  buttons (`zoomPaneView`) zoom around the center; horizontal or Shift-wheel pans.
- A vertical right-axis drag creates a manual Y range (`manualPriceRange`; `null` is Auto) that
  plot drags pan until reset or a market reload; a non-null `lockedPriceToBarRatio` makes time
  zoom resize it around its center. The bottom-right scale menu only edits this state.
- Touch: one finger pans, two fingers pinch around the moving midpoint. A still hold starts
  crosshair tracking when **Values tooltip on long press** (`procharting.valuesTooltipOnLongPress`,
  default on) is set. Mouse events within 750 ms of touchend are ignored. A two-finger double tap
  on any canvas of the pane resets the view like the Reset button: `ChartPane` listens on
  `.chart-pane-stack` (the indicator canvases have no touch handlers of their own) and the pure
  rules (two fingers, 24px travel, 333ms contact, 300ms gap) live in
  `features/chart/lib/two-finger-double-tap.ts`.
- Pointer coordinates sit in a ref; React gets a coalesced legend refresh only when the snapped
  candle changes. Snapping is for crosshair and legend reads only: pan, wheel zoom and price-scale
  drag use continuous deltas. Cleanup must cancel that frame and clear its ref, or strict mode
  leaves a dead id blocking every later refresh. Canvases expose `data-*` diagnostics for QA.

## Drawings

- Models, geometry, toolbar and painters: [chart-canvas.md](chart-canvas.md). The rail is a
  chart-stage grid column for every visitor; drawings are part of the free `1d` chart. Anchors
  are `{ logicalIndex, price, time? }`, remapped by timestamp to the active timeframe; shared
  hit-test helpers keep paint, hit-test, text and body drag in agreement. Tool shortcuts are
  ignored in editable fields. In a drawing mode, plot touches replay through the mouse pipeline;
  a second tap within 300 ms and 24 px is a double click, so paths and polylines can finish.
- Hidden or interval-filtered drawings neither paint nor hit-test (a selected one keeps its
  toolbar); locked ones stay selectable but cannot be dragged or deleted. Drawings are pane-scoped
  and persist in `procharting.drawings` with a deletion journal (`drawing-storage.ts`); layouts
  never carry them. `scripts/gen-icon-data.mjs` generates the icon data from `@phosphor-icons/core`;
  its `icon:` ids must stay stable, since saved emoji/icon drawings store them in `text`.

## Display time zone

- Stamps are UTC epoch ms; the zone only changes their spelling. `timezones.ts` owns the catalogue
  and `getZonedParts`; offset labels are computed when the picker opens, so DST relabels them.
  `exchange` resolves through `VENUE_TIME_ZONE` (`symbol-venue.ts`): crypto and expressions UTC;
  stocks, indices, forex, commodities, bonds and breadth New York.
- Every label formatter (`time-format.ts`) takes the zone, and a label's form and text both come
  from `getZonedParts`, or date boundaries land on the wrong bar.
- Each change writes `procharting.chartTimezone:v1`; signed in, `SavedChartLayout.timezone` carries
  it, and a restore overrides the device copy only when the layout names a zone. The only entry
  point is Chart settings, Symbol tab (no on-chart clock: the preference belongs in settings).
  Test: `tests/timezones.test.mts`.

## Edit history

- `features/chart/state/chart-history.ts`: labeled undo/redo stacks (depth 100) of the snapshot
  before each user action, held in a ref; a new edit after undo drops redo. Snapshot: drawings,
  indicators, chart style, theme, settings, per-pane symbol and price-scale appearance; never
  candles, feed, timeframe, ranges, replay, pan/zoom, pane sizes, time zone, selection, hover,
  tools, menus, dialogs or in-progress drawings.
- Hydration, migrations, live updates, history application and layout restore never record. A
  layout replacement or user change clears both stacks and any open indicator-settings
  transaction, so account-only state cannot cross sign-out.
- One entry per intent: a symbol change (applying it changes pane identity so the load effect
  refetches), rapid edits of one drawing property (coalesced; a group ending where it began
  restores the pre-group history), a move/resize at pointer up, inline text at commit (an empty
  discarded Text: nothing). Reference-equal drawing arrays record nothing. Undo/Redo first commit
  any open text, indicator-settings or drag transaction.
- `Ctrl/Cmd+Z` undoes, `Ctrl/Cmd+Y` or `Ctrl/Cmd+Shift+Z` redoes; the buttons are disabled only
  while their stack is empty. Text inputs keep native undo; checkboxes, radios, ranges, buttons and
  selects still route here. The document listener reads `livePaneStatesRef`, never a stale pane
  list. Tests: `tests/chart-history.test.mts`, `tests/e2e/undo-redo.spec.ts`.

## Saved layouts (workspace side)

A layout (`features/chart/types/saved-chart-layouts.ts`) stores grid, sync, style, theme,
settings, time zone, indicators and per-pane symbol, timeframe, trading hours (only when extended),
scale and view state; never
candles, feed or interaction state, so a restore builds fresh sessions. `drawings` is legacy. The
fallback `Default` is a single-grid `BTCUSDT` `1d` candle chart, light theme, no time zone. Keys,
limits and sync: [accounts-and-auth.md](accounts-and-auth.md).

## The `?symbol=` deep link

- It outranks every self-restoring layout. It is read once per page session and validated by
  `asDeepLinkableSymbol`: a prefix, when present, must be one of `VENUE_PREFIXES`, since
  `getSymbolVenue` falls back to `binance-spot` and `FOO:AAPL` would chart as a Binance pair.
  With a stored presentation the mount-time layout effect paints it on pane 0 at once. Automatic
  restores apply it on the first hydrate or while pane 0 still shows it, so a symbol picked before
  the restore lands survives; a layout applied from the menu wins.
- One effect mirrors the active symbol into the URL with `history.replaceState`, once the deep link
  is charted. It is the only URL writer, so a new symbol-change path must not write the URL itself.
  Symbols that cannot round trip (a ratio expression) drop the param. Spec:
  `tests/e2e/deep-link-symbol.spec.ts`.
- A reload is therefore a deep link: tests that rewrite the stored layout and reload must clear it
  (`restoreStockSymbol` in `tests/e2e/stock-symbols.spec.ts`).

## Binance CJK listings

- Binance lists 11 CJK-named spot and USD-M instruments (for example `牛来USDT`); Bybit and
  COIN-M have none and stay ASCII-only. They are never persisted: only route-local `Map` keys and
  UTF-8 Redis keys (`crypto:quotes:<venue>:<list>`, `binance:ticker24:<list>`) hold them.
- Every check on a path that can carry them adds `\p{Lo}` with the `u` flag (without it, the text
  `p{Lo}` matches): `/api/binance`, `/api/binance/futures`, `/api/crypto/quotes` (the futures
  forming-bar fallback when the fapi socket is silent), `/api/binance/ticker24`,
  `/api/asset-details`, `DEEP_LINKABLE_SYMBOL_PATTERN` and `lib/mcp/candles.ts`.
- `Lo` letters are caseless and in the BMP, so `.toUpperCase()` still folds and bounds count the
  same. The spot socket streams `牛来usdt@kline_1m`; the coordinator matches `s` lower-cased.
- Bounds come from exchangeInfo (spot 3 to 15 code points, USD-M 4 to 17); a higher floor opens
  the short catalog pairs with "No candles returned", so remeasure before tightening. Tests:
  `tests/crypto-cjk-symbol-routes.test.mts`, `tests/mcp-candles.test.mts`.

## Render loop and capacity

- The load effect fetches through `CandleRequestPool` into pane-local `chartPanes`; the rAF loop
  paints only when `chartDirtyRef` is set. That flag is workspace-wide, so any render repaints
  every pane; per-pane invalidation plus a crosshair layer is open in `todo.md`. Flow:
  [candle rendering flow](../candle-rendering-flow/README.md). While the Financials view covers
  the panes the loop paints nothing and the flag stays set
  ([Financials view](#financials-view-workspace-side)).
- Backing stores are `Math.ceil(css px * devicePixelRatio)`; plot clips align to device pixels,
  vertical strokes stay off plot edges, and the crosshair hides during a pan drag (no 1 px flash).
- Min/max over per-bar arrays must use `minOf`/`maxOf` (`features/chart/lib/math.ts`):
  `Math.min(...arr)` overflows the stack on dense timeframes.
- Capacity: the stock relay shares in-flight tail reads, nothing across polls; the three-vCPU host
  runs app, lake, scanner and PostgreSQL without limits, so set budgets before app replicas. Rapid
  stock changes hit `/api/stocks/stream` admission (6 concurrent, 60 opens per minute) with 429s
  that do not name the ceiling. Without `REDIS_URL` outside Kubernetes admission is in-memory per
  process; unreachable Redis returns 503.
- Test gotchas: render readiness is not final subscription and candle authority; cache age is not
  data freshness; edge logs catch failures container logs miss. A live-session rerun of the
  [capacity benchmark](../benchmarks/2026-09-12/README.md) is open in `todo.md`.
