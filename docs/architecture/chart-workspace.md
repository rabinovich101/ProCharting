# Chart workspace

How the `/` chart page is owned and laid out: workspace component, split panes, command bar,
legends, navigation, display time zone, edit history, the `?symbol=` deep link and startup.
Candle loading: [chart-data-loading.md](chart-data-loading.md); drawing and painter internals:
[chart-canvas.md](chart-canvas.md). App paths (`features/`, `app/`, `lib/`, `scripts/`, `tests/`)
are under `app/procharts/`; bare file names are in `features/chart/components/` or
`features/chart/lib/`.

## Ownership

- `features/chart/components/chart-workspace.tsx` (about 16,400 lines) is the chart page;
  `ChartWorkspaceContent` owns client state and lifecycle. `ChartStage` (about 100 props),
  `ChartPane`, `ChartPrimaryControls`, `ChartAccountControls`, `DrawingToolRail`, `InstrumentLegend`
  and the dialogs are extracted components fed by the workspace. The chart paints Canvas 2D itself,
  not through `@procharting/core` or the GPU renderers ([repository.md](repository.md)).
- Extractions keep parent-fiber ownership: moving code into a hook the workspace calls does not
  isolate renders. The staged refactor (stable `ChartStage` handlers, `useState` atoms into
  `features/chart/state/chart-workspace-store.ts`, render boundaries) is open in `todo.md`.
- Account-layout hydration, upload and deletion live in `ChartLayoutController`
  ([accounts-and-auth.md](accounts-and-auth.md)). Backtester run ownership and download
  authorization are open (`todo.md`, "Security and auth";
  [compliance review](../reviews/2026-09-05-claude-compliance.md)).
- Browser QA: `.agents/skills/verify-procharting/SKILL.md` and its `features/` maps.
- Lint gotcha: `app/procharts/.eslintrc.cjs` pins `tsconfigRootDir` to the app. The app has no
  ESLint dependency, so `next build` lints only where it finds ESLint in a parent folder: locally
  it lints `app`, `lib`, `components`, `pages`, `src` (not `features`) and an error fails the
  build; the `Dockerfile` (app dependencies only) and the e2e server (`--no-lint`) never lint.

## Startup critical path

- `CandlePreflightScript`, first child of `<body>` in `app/layout.tsx`, runs only on `/`. It
  replays the recorded opening request, or on a fresh visit with an empty query string
  `/api/binance?symbol=BTCUSDT&interval=1d&limit=300`. Adoption needs the exact URL and keeps
  `x-candle-confirmed`; only candle-route URLs replay
  ([chart-data-loading.md](chart-data-loading.md)).
- `ChartSettingsDialog`, `IndicatorSettingsFields`, `AuthDialog`, `ChartAlertDialog`,
  `IconToolMenu` and `AccountMenu` are `next/dynamic` behind open-state guards. Symbol search
  stays eager to keep focus/select-on-open.
- Serving: Cloudflare Tunnel, Caddy, Docker blue/green
  ([deploy-and-infra.md](deploy-and-infra.md)). Foreground market-data reads and background
  workers share one 4-connection pool (`DB_POOL_MAX`, `services/market-data/src/config.ts`) that
  timed out under a slow stock-history burst; fix open in `todo.md`. PostgreSQL tables sit on
  rotating/SSHD storage (WAL on NVMe) with 128 MiB shared buffers (unverified). Evidence:
  [loading review](../reviews/2026-09-06-chart-loading-performance.md),
  [infrastructure review](../reviews/2026-09-06-chart-infrastructure.md).

## Split layouts and panes

- Splits are configuration in `features/chart/lib/chart-layout-options.ts` (`LAYOUT_GROUPS`,
  default `1-single`, up to 16 panes). Layout setup uses `header-panel` (theme surface, ink) plus
  `layout-panel` (geometry, elevation); palette in
  `design/gallery/components/menus.html#layout-setup`.
- Each cell is a `ChartPane` session: symbol, timeframe, candles, loading/error, feed status,
  crosshair, drag, logical view range, manual price range, price-scale state. Symbol and timeframe
  controls change only the active (last clicked) pane unless that sync is on. Sync keys: `symbol`,
  `interval`, `crosshair` (default on), `time`, `dateRange`. New panes copy the active one.
- Crypto panes share one socket per venue (`crypto-websocket-coordinator.ts`, unique visible
  streams); stock panes share one EventSource per workspace.
- Legend menus and the indicator settings dialog are addressed by pane index and indicator id, so
  a shared overlay control never opens in every pane.

## Command bar

- One bar: symbol search, feed dot, timeframe and chart-style dropdowns and Indicators; signed in,
  then templates, Alert, Replay and undo/redo, then layout setup, save/manage layouts, quick
  search, settings, fullscreen, snapshot, Trade and Publish. Signed out, Log in / Sign up follow
  Indicators instead of both groups ([chart-controls.md](chart-controls.md#command-bar)). Prices
  live in the legend and axis marker, not the bar.
- Timeframes (`features/chart/data/timeframe-options.ts`): `1m 5m 15m 30m 1h 4h 8h 12h 1d 1w
  1M`. Styles (`features/chart/data/chart-style-options.ts`): 21 in Candlestick, Line, Area, Bars,
  Heikin Ashi and Non-standard groups ([chart-controls.md](chart-controls.md)).
- Header modals are fixed descendants of the bar, whose stacking context sits above chart-stage
  controls so backdrops cover the rail. Icons: `HEADER_ICON_PATHS` in `header-icon.tsx`, styled
  with the `lucide-react` controls in `app/globals.css`; chart-style glyphs are CSS-drawn.
- Symbol search sets the active pane's symbol; Binance spot options come from `/api/binance/tickers`
  (exchangeInfo TRADING spot pairs) plus curated pairs
  ([quotes-and-symbols.md](quotes-and-symbols.md)); quick search opens a command dialog
  (`QUICK_ACTIONS`) that routes to toolbar menus and actions; snapshot offers download, copy, link,
  new tab, Tweet image; Trade opens broker selection (no execution backend); Publish opens a Publish
  idea / Record video idea / notes menu whose rows only close it (nothing publishes); undo/redo are
  disabled only while their stack is empty.
- Settings tabs: Symbol, Status line, Scales and lines, Canvas, Trading, Alerts, Events. On Symbol,
  the chart-type picker and Timezone are live; the other rows (previous-close coloring, Body,
  Borders, Wick, Data modification, Precision, Template) are static. Canvas switches the dark/light
  theme.

## Instrument legend

- DOM overlay (`instrument-legend.tsx`) for the latest or crosshair candle; the canvas does not
  paint it and the plot starts behind it. `{typography.body-dense}` text, status dot,
  `{typography.body-strong}` title, muted O/H/L/C letters, direction-colored values; optional bar
  change, `Vol`, last-day change. The primary pane's optional logo sits under the title.
- Last-day change compares with the last candle before the legend candle's UTC day, whatever the
  display time zone.
- Right-click menu (32 px rows; `Settings…` opens the Status line tab); toggles apply at once and
  live in `ChartSettingsState` (`features/chart/types/rendering.ts`): `showSymbolTitle`,
  `showStatusLine`, `showBarChangeValues`, `showVolumeValue`, `showLastDayChange`, `showChartLogo`,
  `showIndicatorLegendTitles`, `showIndicatorLegendInputs`, `showIndicatorLegend` (`showStatusLine`
  is the "Chart values" label, `showIndicatorLegend` "Indicator values"). Saved settings normalize
  over `DEFAULT_CHART_SETTINGS`; the old `showBuySellButtons` migrates into `showChartLogo`.
  Indicator rows honour titles, inputs and values independently.

## Chart context menu

- `chart-context-menu.tsx`, attached only via `ChartStage`'s price-canvas
  `canvasProps.onContextMenu` (oscillator canvases have none). Non-left mouse-downs and macOS
  Control-click return before drag logic, keeping the Windows Ctrl magnet. Empty panes and panes
  without a live price range get no price state; the guard reads current canvas bounds.
- `ChartStage` turns the plot hover into the menu context (raw and formatted clicked price, symbol,
  last price, pane-local drawing and indicator counts) and keeps only menu state; actions go to
  existing owners in `ChartWorkspace` (reset, copy price, alert editor seeded with the clicked
  price, broker entry, Object Tree/Data Window, template save, settings, scoped remove-all). Order
  rows never simulate an execution.
- Removing a pane's indicators is one history entry. Pane-owned indicators and the pane's indicator
  drawings are deleted; a legacy shared `ActiveIndicator` instead gets the pane added to
  `excludedPaneIndexes`, so sibling panes keep it.
- Flyouts: viewport-clamped portals, submenu ARIA, arrow keys, Tab dismissal without a focus trap,
  one `popup` dismiss layer. Spec: `tests/e2e/chart-context-menu.spec.ts`.

## Indicator legends and lower panes

- Indicators are registry-backed instances ([indicators.md](indicators.md)). Legend rows mirror
  the canvas: overlays under the OHLC row, volume over the price pane's bottom band, oscillators
  over their panes. Rows expand on desktop hover/focus (hide, settings, remove, duplicate, order
  within the visible group). The overlay stack is height-bounded and scrolls.
- Overlays join Y auto-fit. Oscillators are stacked canvases sharing the time scale (the bottom
  one draws the axis), resized by row handles (persistence:
  [accounts-and-auth.md](accounts-and-auth.md)).
- Series are cached per pane by candle-array reference and indicator state, so hover reads
  legend values without recomputing; lower-pane headers use the same extraction.
- MACD with default colors uses `fourColorHistogram` (`lib/indicators.ts`; histogram coloring is
  presentation, so it stays out of the shared math core): strong/light teal for non-negative
  growing/fading, light/strong red for negative recovering/falling. The test is strict
  `previous < current`, so equality and the first valid bar take the non-rising shade; zero is
  teal; a color override keeps two sign colors. RSI adds an RSI MA (`period2`, `oscillatorMaType`).

## Scales and navigation

- Interval-specific density with a small right offset, semantic time ticks, pixel-targeted price
  ticks, dotted current-price guide with axis marker, and an internal left gutter off the rail.
- The view is logical bar slots, not `candles.slice`: empty slots may sit right of the newest and
  left of the oldest bar, start indices are unbounded, and backfill prepends without moving the
  window. Ranges are fractional, so time ticks interpolate timestamps.
- Wheel zoom keeps a visible newest candle at its x (off-screen: right-edge anchor); the pane
  navigation toolbar's +/- buttons (`zoomPaneView`) zoom around the center; horizontal or
  Shift-wheel pans.
- A vertical drag on the right axis creates a manual Y range anchored at the pointer price; plot
  drags pan it until reset or a market reload. `manualPriceRange === null` is Auto; nullable
  `lockedPriceToBarRatio` (price per visible bar) makes time zoom resize the range around its
  center, and axis scaling sets a new ratio. The bottom-right menu
  (`use-price-scale-settings-menu-controller.ts`) only edits this state.

## Touch navigation

- `touch-action: none`. One finger on plot or time scale pans; two fingers pinch a fractional
  `candlesPerView` around the moving midpoint (min 10 bars, `MIN_VISIBLE_BARS`; fingers 24 px
  apart first). Each frame rebases to the current midpoint, distance and range, so the midpoint
  candle stays put, reversals respond after an overshoot, and a remaining finger pans exactly.
- A 333 ms still hold starts crosshair tracking; 5 px of travel first cancels it, and a second
  finger cancels it in favour of the pinch. Tracking uses relative deltas, stays pinned after
  release, resumes on drag, ends on a still tap. Mouse events within 750 ms of touchend are ignored.
  **Values tooltip on long press** (default on, `procharting.valuesTooltipOnLongPress`) gates
  tracking.
- In a drawing mode plot touches replay through the mouse pipeline; a second tap within 300 ms and
  24 px is a double click, so polylines can finish.

## Crosshair and hover

- `drawChart` records price pane, volume band, oscillator panes and time scale per pane; the
  vertical crosshair crosses every canvas, the horizontal guide and label stay in the price pane.
- Pointer coordinates sit in a ref, re-snapped on read; React gets a coalesced legend refresh only
  when the snapped candle changes, so `chartPanes` is not mutated per event. Snapping is for
  crosshair and legend reads only: pan, wheel zoom and price-scale drag use continuous pointer
  deltas, never the snapped position. Cleanup must cancel that frame and clear its ref, or strict
  mode leaves a dead id blocking every later refresh.
- Canvases expose unpainted `data-*` diagnostics (pointer area, gesture, crosshair index, logical
  range, manual price bounds) for QA.

## Drawings

Summary; geometry and painters are in [chart-canvas.md](chart-canvas.md).

- The rail is a chart-stage grid column for every visitor (a tab on phones); drawings are part of
  the free `1d` chart. Groups: Cursors, Trend lines, Fibonacci, Patterns, Forecasting,
  Brushes/arrows/shapes, Text and notes, Icons, Measure, Zoom in (one-shot marquee; Zoom out
  while a pre-zoom view exists), Magnet (Off, Weak, Strong). About 80 tool ids in
  `features/chart/data/drawing-tool-catalog.tsx`; shortcuts work outside editable fields.
- Anchors are `{ logicalIndex, price, time? }`, remapped by timestamp to the active timeframe.
  One anchor: horizontal/vertical/cross line, horizontal ray, marker arrows, emoji. Two:
  trendline, ray, info/extended line, trend angle, regression trend, arrow, rectangle, circle,
  ellipse, measure. Three: parallel channel, flat top/bottom, rotated rectangle, triangle, arc,
  curve. Four: disjoint channel, double curve. Brushes sample while dragging; path/polyline add
  anchors until Escape, double-click or cap.
- Ray extends through anchor two to the edge without a stored endpoint; extended line runs both
  ways; one-anchor lines draw full guides. Shared hit-test helpers keep paint, hit-test, text and
  body drag in agreement.
- `scripts/gen-icon-data.mjs` generates `features/chart/data/icon-data.ts` and
  `icon-picker-data.ts` from `@phosphor-icons/core` (24 viewBox, stable `icon:` ids).
  Emoji/icon drawings keep the glyph in `text` and reuse text-drawing paths. Measure shows price,
  percent, bars/time and volume.
- Selected drawings get a floating toolbar (`selected-drawing-toolbar.tsx`): templates, color,
  opacity, text, width, style, arrow ends, settings (Style, Text, Coordinates, Visibility), alert,
  lock, delete, More (order, interval visibility, clone/copy, sync scope, hide). It starts near the
  top of the plot pane and moves only by its handle. Top/Bottom text sits perpendicular to the
  segment, clamped to the plot. A record carries style, text, extension, midpoint, price/stats
  labels, alert config, per-timeframe visibility and sync flags; Coordinates edits price before bar.
- Hover cursors: `grab` over an unlocked drawing body, `pointer` over a movable handle, `grabbing`
  during a move.
- Hidden or interval-filtered drawings neither paint nor hit-test, but a selected one keeps its
  toolbar open for correction; locked ones stay solid and selectable but cannot be dragged or
  deleted. Drawings are pane-scoped and persist in `procharting.drawings` with a deletion journal
  (`features/chart/lib/drawing-storage.ts`); layouts never carry them.

## Display time zone

- Stamps are UTC epoch ms; the zone only changes their spelling.
  `features/chart/lib/timezones.ts` owns the catalogue (`UTC`, `exchange`, 97 IANA cities: 99
  options) and `getZonedParts` (cached `Intl.DateTimeFormat`). Offset labels are computed when
  the picker opens, so DST relabels.
- `exchange` resolves through `VENUE_TIME_ZONE` (`features/chart/lib/symbol-venue.ts`): crypto
  and expressions UTC; stocks, indices, forex, commodities, bonds and breadth New York.
- Every label formatter (`features/chart/lib/time-format.ts`) takes the zone (default UTC); a
  label's form (date vs time, month/year emphasis) and text both come from `getZonedParts`, or
  date boundaries land on the wrong bar.
- Each change writes `procharting.chartTimezone:v1` (the only copy when signed out); signed in,
  `SavedChartLayout.timezone` carries it across devices. A restore overrides the device copy only
  when the layout names a zone; old snapshots and the factory default do not.
- One entry point: Chart settings, Symbol tab, native `<select>` (`.setting-select`). There is no
  on-chart clock; the preference belongs in settings. Test: `tests/timezones.test.mts`.

## Edit history

- `features/chart/state/chart-history.ts`: immutable labeled undo/redo stacks, depth 100, each
  entry the snapshot before one user action; a new edit after undo drops redo. Stacks live in a
  ref; only availability and labels (`Undo create trendline`) are React state.
- Snapshot: drawings, indicators, chart style, theme, settings, per-pane symbol and price-scale
  appearance. Excluded: candles, feed, timeframe, ranges, replay, pan/zoom, pane sizes, time zone,
  selection, hover, tools, menus, dialogs, in-progress drawings.
- A symbol change records one `change symbol` (same symbol: nothing; synced panes together).
  Applying it clears the old candles, hover, error, selection and manual range and changes pane
  identity so the load effect refetches. Other fields apply through the normal persistence seams.
- Hydration, legacy migrations, live updates, history application and layout restore never
  record. A layout replacement or user change clears both stacks and any open indicator-settings
  transaction, so account-only state cannot cross sign-out.
- One entry per intent. Rapid edits of one drawing property coalesce within 450 ms
  (`CHART_HISTORY_COALESCE_MS`); a group ending where it began restores the pre-group history.
  Reference-equal drawing arrays record nothing; move/resize records at pointer up, inline text
  at commit (empty discarded Text: nothing). Undo/Redo first commit any open text,
  indicator-settings or drag transaction.
- `Ctrl/Cmd+Z` undo; `Ctrl/Cmd+Y` or `Ctrl/Cmd+Shift+Z` redo. Text inputs keep native history;
  checkboxes, radios, ranges, buttons and selects still route here. The document listener reads
  `livePaneStatesRef`, never a stale pane list. Tests: `tests/chart-history.test.mts`,
  `tests/e2e/undo-redo.spec.ts`.

## Saved layouts (workspace side)

A layout (`features/chart/types/saved-chart-layouts.ts`) stores grid, active pane, sync toggles,
style, theme, settings, time zone, indicators and per-pane symbol, timeframe, price-scale mode and
appearance, manual range, locked ratio, view range and stack sizes; never candles, feed, pointer,
rail, menu or drag state, so a restore builds fresh sessions. With no usable store the controller
seeds `Default`: single grid, light theme, candles, `BTCUSDT` `1d`, no time zone. `drawings` is
legacy. Keys, limits and sync: [accounts-and-auth.md](accounts-and-auth.md).

## The `?symbol=` deep link

- It outranks every self-restoring layout. `requestedChartSymbol` is read once per page session
  (lazy `useState`, `getRequestedChartSymbol`) and validated by `asDeepLinkableSymbol`:
  `DEEP_LINKABLE_SYMBOL_PATTERN`, and a prefix, when present, must be one of `VENUE_PREFIXES` (bare
  `BTCUSDT` is valid), since `getSymbolVenue` falls back to `binance-spot` and `FOO:AAPL` would
  chart as a Binance pair.
- With a stored presentation, the mount-time layout effect paints it on pane 0 at once. Both
  automatic restores (local hydrate, account sync) run the layout controller's `restore`
  callback, which passes it to `restoreSavedChartLayout` as `requestedSymbol` and calls
  `applyRequestedChartSymbol` on the first hydrate or while pane 0 still shows it, so a symbol
  picked meanwhile survives. A layout applied from the menu passes none: its symbol wins.
- One effect mirrors the active symbol into the URL via `history.replaceState` (no back-stack entry,
  no Next.js navigation). It is the only URL writer and covers every symbol-change path (search,
  watchlist, layout restore, undo), so a new path must not write the URL itself. It waits until the
  deep link is charted and drops the param for symbols that cannot round trip (a ratio expression).
  A reload is therefore a deep link: tests that rewrite the stored layout and reload must clear it
  (`restoreStockSymbol`, `tests/e2e/stock-symbols.spec.ts`). Spec:
  `tests/e2e/deep-link-symbol.spec.ts`.

## Binance CJK listings

Binance lists 11 CJK-named instruments: spot `币安人生U`, `币安人生USD1`, `币安人生USDC`,
`币安人生USDT`, `牛来USDC`, `牛来USDT`; USD-M `哈基米USDT`, `币安人生USDT`, `我踏马来了USDT`,
`牛来USDT`, `龙虾USDT`. Bybit and COIN-M have none, so their routes and the MCP Bybit check stay
ASCII-only. Every check on a path that can carry these listings adds `\p{Lo}` with the `u` flag
(without it, the text `p{Lo}` matches):

| Check | Pattern |
|---|---|
| `/api/binance` (spot klines) | `^[A-Z0-9\p{Lo}]{3,16}$` |
| `/api/binance/futures` (USD-M) | `^[A-Z0-9\p{Lo}]{3,24}$` |
| `/api/crypto/quotes` | `^[A-Z0-9_\p{Lo}]{3,30}$` |
| `/api/binance/ticker24` | `^[A-Z0-9\p{Lo}]{3,20}$` |
| `/api/asset-details` | `^[A-Z0-9\p{Lo}][A-Z0-9\p{Lo}._-]{0,29}$` |
| `DEEP_LINKABLE_SYMBOL_PATTERN` | `^(?:([A-Z_]+):)?[\^A-Z0-9\p{Lo}._=-]{1,40}$` |
| `lib/mcp/candles.ts` | the spot and futures kline patterns |

- `Lo` letters are caseless and in the BMP: `.toUpperCase()` still folds, bounds count the same.
  Upstreams take them percent-encoded and echo them; the spot socket streams `牛来usdt@kline_1m` and
  the coordinator matches `s` lower-cased. When the fapi socket is silent, a futures pane's forming
  bar comes from the quote-poll fallback (`reviseFormingCandleFromQuote`,
  `features/chart/lib/candle-series.ts`), so `/api/crypto/quotes` must accept CJK symbols.
- Never persisted (`services/market-data` has no Binance code): only route-local `Map` keys and
  UTF-8 Redis keys `crypto:quotes:<venue>:<list>` and `binance:ticker24:<list>`.
- Bounds come from exchangeInfo: spot 3 to 15 code points (`REU`, `BTCU`, `TUSDT`, `币安人生U`
  short; `BROCCOLI714USDT` longest), USD-M 4 to 17 (`LGELECTRONICSUSDT`). The tickers catalog
  lists the short pairs, so a higher floor opens them with "No candles returned". Remeasure before
  tightening. Tests: `tests/crypto-cjk-symbol-routes.test.mts`, `tests/mcp-candles.test.mts`.

## Render loop and capacity

- The load effect calls `fetchMarketCandleBatch` (`features/chart/services/market-data.ts`) through
  `CandleRequestPool`, validates tuples and writes pane-local `chartPanes`.
- `chartPanes`, then `displayPanes` (replay), then `paneStatesRef` feed the rAF `animate` loop,
  which calls `paintChartSurfaces` only when `chartDirtyRef` is set; `drawChart` calls
  `drawCandleBodies` (`features/chart/lib/painters/candles.ts`). The
  [candle rendering flow](../candle-rendering-flow/README.md),
  [flow graph](../candle-rendering-flow/flow.html) and
  [infographic](../candle-rendering-flow/infographic.png) give endpoint mappings, cache and
  confirmation branches, live updates and the wick and body equations.
- The dirty flag is workspace-wide: any render repaints every price canvas and visible indicator
  canvas of every pane (up to 16); per-pane invalidation plus a crosshair layer is open in
  `todo.md`. A shown bar-close countdown marks dirty at 4 Hz.
- Backing stores are `Math.ceil(css px * devicePixelRatio)`; plot clips align to device pixels,
  vertical strokes stay off plot edges, and the crosshair hides during a pan drag (no 1 px flash).
- Min/max over per-bar arrays must use `minOf`/`maxOf` (`features/chart/lib/math.ts`):
  `Math.min(...arr)` overflows the stack on dense timeframes. Spread is only for bounded arrays.
- Scaling: the stock relay shares in-flight tail reads, nothing across polls; the three-vCPU host
  runs app, lake, scanner and PostgreSQL without limits, so set budgets before app replicas.
  Rapid stock changes hit `/api/stocks/stream` admission (6 concurrent, 60 opens per minute) with
  429s that do not name the ceiling. Without `REDIS_URL` outside Kubernetes admission is
  in-memory per process; unreachable Redis returns 503.
- Test gotchas: render readiness is not final subscription and candle authority; cache age is not
  data freshness; edge logs catch failures container logs miss. A live-session rerun of the
  off-hours [capacity benchmark](../benchmarks/2026-09-12/README.md) is open in `todo.md`.
