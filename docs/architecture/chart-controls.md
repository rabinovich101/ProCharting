# Chart controls, dialogs, painters and alerts

`components/`, `types/`, `data/` and `lib/painters/` are under `app/procharts/features/chart/`;
`features/`, `tests/` and `public/` are under `app/procharts/`; app-level libs are written in full.
Bare `.spec.ts` names are in `tests/e2e/`; other bare filenames are chart components unless their
section names the directory.

## Extraction conventions

`ChartWorkspace` (rendered as `ChartWorkspaceContent` inside `ChartWorkspaceStoreProvider`)
keeps chart state, canvas rendering, persistence and pointer/keyboard orchestration together;
splitting them risks draw order, DOM, timing or saved-layout behaviour. Extracted UI rules:

- Chart and domain state and setters stay in `ChartWorkspace` and arrive as props (reason in
  [chart-canvas.md](chart-canvas.md) and [chart-widget-bar.md](chart-widget-bar.md)); only
  transient UI state may be local.
- No component names `ChartPaneState`; each takes the fields it reads, typed structurally. Types
  that props must share live in `types/rendering.ts` or `types/watchlist.ts`, and a declaration
  with callers on both sides of a boundary goes in a shared module.
- A modal's `condition && <Dialog/>` guard stays at the call site, so the child gets its subject
  as non-null and nothing renders while closed; tab bodies are render props, so only the open tab
  is built.
- Decomposition is leaf-first, one module per commit, comparing the e2e suite by failing spec name
  after each. The order is a dependency constraint: a painter can leave `drawChart` only after the
  geometry types and canvas text helpers it uses live outside the component module. Further
  splits go one tested responsibility at a time, not by line count.
- `market-data.ts` and `user-tracking.ts` in `features/chart/services/`,
  `features/scanner/services/scanner-client-service.ts` and
  `features/scanner/lib/scanner-preset-storage.ts` import `client-only`, so a Server Component
  cannot pull them in.
- `features/chart/state/chart-workspace-store.ts` (+ `-provider.tsx`): one Zustand store per
  mounted workspace for `activePaneIndex`, `chartStyle`, `cursorTool` and `widgetbarPage`; it
  resets on unmount and is never shared across requests or chart instances. Actions take a value
  or functional update, so clamping and toggles stay atomic. It is not a cache or render bus:
  candles, replay data, canvas refs, sockets, dialogs, server data and persistence stay with their
  owners. It neither persists nor hydrates: layout restore and autosave call the same setters.

## Indicator settings dialog

`components/indicator-settings-dialog.tsx` is the shell and `indicator-settings-fields.tsx` the
stateless tab body built from `definition.defaults` (no `stdDev` default, so no deviation row).
Numeric rows (except MACD's Fast length, Slow length and Signal smoothing) and the
`smoothingType` select take their label from `getIndicatorSettingLabel`, so a formula can rename
them (`MA type` for Moving Average Distance); the Source, `oscillatorMaType` and `signalMaType`
labels are fixed. Types are in `types/indicator-settings.ts`, defaults in
`features/chart/lib/indicator-settings-defaults.ts`. Legend state keeps only indicator id and pane
index; the dialog renders once in a root-level backdrop so the height-capped legend overlay cannot
clip it.

Inputs and colours live-apply; opening snapshots the settings, so Cancel, Escape, backdrop and
close restore it, Ok keeps the live state, and Defaults is reversible until Ok. The automatic
trend-line overlay's numeric inputs keep drafts and normalize on blur or Enter (per-keystroke
normalizing fights typing). VWAP's Inputs tab is `vwap-settings-inputs.tsx`; its Timeframe options
are judged against the pane's own timeframe ([indicators.md](indicators.md)). Only SNR and VWAP
persist Style-row choices (`hasPersistedPlotStyles`); other Style rows and the output-value and
timeframe-visibility controls are dialog-local.

Tests: `snr-multi-timeframe.spec.ts`, `chart-vwap-settings.spec.ts`, `ma-distance.spec.ts` and,
for canvas output (control text alone is not evidence the renderer changed),
`tests/indicator-plot-styles.test.mts`.

## Pane legends

`components/instrument-legend.tsx` is the top-left status line (symbol, timeframe, OHLC, volume,
change, extended-hours quote, brand badge); only Yahoo-backed instruments carry a session, others
show "market open". `LegendContextMenu` toggles each part and opens the Status line settings tab.

`components/indicator-legend.tsx` holds the price stack (price overlays, hidden indicators,
volume) and each visible oscillator's legend, portalled to its pane row through one portal for the
whole stack (per-row portals keep stale DOM order after Move up/down). `app/globals.css` owns
legend left alignment.

- Row actions appear on hover, so tests must hover a row first. On touch pointers only More
  shows; Settings, Hide and Remove move into its panel behind `data-touch-only="true"`, which is
  `display: none` on hover pointers, so role queries in a mouse run cannot find them. At ≤767px
  legend inputs are hidden unless they are the title (`data-inputs-only`).
- `IndicatorMorePanel` portals to `.chart-terminal` as `position: fixed`: inside the row it is
  clipped and covered by the resize handle, and under `document.body` it loses the token
  variables. `ChartWorkspace`'s outside-pointerdown dismissal allows `.indicator-more-panel`, or
  item clicks never land.
- Collapse (`indicator-legend-collapse-context.tsx`) hides only the price stack and is
  session-local. The chevron renders only with a price row, so `aria-controls` always resolves.
  The stack's max-height subtracts `--indicator-legend-top`, which `InstrumentLegend` publishes
  from its measured height because the status line wraps. `PriceLegendStack` observes the pane,
  not the stack (whose box stops changing past its cap), and auto-collapses on overflow; a user
  click wins for the session. Collapse uses `visibility`, not `display`: a 0×0 stack would latch
  auto-collapse forever.

Tests: `indicator-pane-sizes.spec.ts` (Hide/Show, overflow, collapse, More panel),
`mobile-chart-shell.spec.ts` (More on touch), `stock-symbols.spec.ts` (aria-label, badge),
`bar-replay.spec.ts` (replay text), `dismiss-layer.spec.ts` (context menu open/dismiss); no spec
clicks a legend context-menu item.

## Brand overlay

`InstrumentLegend` renders `BrandLogo` (`components/brand-logo.tsx`, an aria-hidden inline SVG)
in pane 0 only, gated by `showChartLogo`. A saved `showBuySellButtons` maps to `showChartLogo` and
is dropped; the logo row has no trading actions.

## Bar replay

Account-only (the button is in `AuthenticatedChartCommands`). `app/procharts/lib/replay.ts`
(tested by `tests/replay.test.mts`) owns replay state, start modes, speeds, sub-bar folding and
`REPLAY_STORAGE_KEY` (`procharting.replay:v1`), the saved replay that resumes at its cursor. State
lives in `chart-workspace.tsx`; `replay-toolbar.tsx` and `replay-dialogs.tsx` hold the toolbar,
date picker and leave dialog (shown only once something was replayed), and `replay-icons.tsx` the
icons, menu labels and weekday header. Transport controls stay disabled until a start point
exists. The interval menu offers only timeframes that divide the chart bar, since a partial
sub-bar cannot close it cleanly. The date picker is a UTC calendar: use UTC getters, or the bar
shifts by the viewer's offset.

**Truncate on read, never on write.** `pane.candles` has ~200 readers and few writers, so replay
truncates in one `displayPanes` memo. Truncating from the right keeps index space, so view ranges,
drawing anchors and indicator series stay valid; nothing below that seam knows about replay.

- The cursor is a timestamp, not an index (backfill shifts indexes; timeframe can change),
  resolved to the last bar at or before it.
- Live bars append behind the cursor; every "newest candle in frame" check goes through
  `shouldFollowLatestCandle`, false during replay, so they never scroll the view. After the user
  scrolls away, following resumes only when the cursor reaches the right edge.
- While picking a start point, truncation is suspended and the future is veiled.
- Sub-bars come from `fetchMarketCandles`; the last step returns the real bar, so there is no
  drift. A feed without the finer interval falls back to whole bars.

Tests: `bar-replay.spec.ts`. Untested: `Date` mode (the calendar never renders in a run) and Stay,
backdrop and the save checkbox in the leave dialog. The checkbox `<input>` is hidden behind
`.replay-check-box`; click the `.replay-check` label.

## What-if candles

Entered from the `⋯` menu of a study that follows a scenario (Bollinger Bands, SMA and EMA), so
like every legend action it needs a signed-in session. `features/chart/lib/candle-scenario.ts`
(tested by `tests/candle-scenario.test.mts`) owns the state and every rule; the scenario lives in
`ChartWorkspace` (`candleScenario`), `candle-scenario-panel.tsx` is the editor,
`lib/painters/candle-scenario-band.ts` the canvas band. Spec: DESIGN.md § What-if candles. Nothing
is persisted: a reload ends it.

**Applied on read, at replay's seam.** `displayPanes` lays the scenario over a copy of one pane:
real bars up to the frozen one, the frozen bar redrawn, then the added bars. `chartPanes` is never
written, so the feed, backfill and persistence (which read `chartPanes` or `livePaneStatesRef`)
never see a hypothetical bar. Unlike replay this seam now carries bars that are not real, so a
new reader of `displayPanes` or `paneStatesRef` that fetches, writes or reports a price must read
the live panes instead.

- **Freeze.** Starting copies the newest bar (`frozenCandle`). The feed keeps updating the real
  bar in state, and bars it adds later stay behind the frozen one, found again by time
  (`findReplayCursorIndex`). The tab title and the watchlist read `chartPanes`, so they stay live.
- **Bars.** `bars[0]` redraws the frozen bar, keeping its time and volume; each later bar takes
  the next slot, at the time the axis already showed for it (`getTimeAtVirtualIndex` over the real
  bars), with volume 0. Stored prices are what was typed; `resolveScenarioBar` draws a bar whose
  high and low contain its open and close, and the stored bar becomes the drawn one when a field's
  edit ends, so a half-typed price leaves no wick. A price at or below zero is refused unless the
  series trades there. 100 bars at most.
- **Which studies follow.** `followsCandleScenario(formula)`: a set holding `bb`, `sma` and
  `ema`. A study in it is computed over the displayed bars. Every other study is computed over
  the bars up to the frozen one (as redrawn) and padded with empty values (`padIndicatorSeries`),
  so its line stops at the band's edge and its legend reads `-` there. Add a formula to the set
  only if it reads nothing but the bars' prices: a hypothetical bar has no volume, session or
  benchmark. The scenario lasts while one of them is left on the pane: the signed-in default
  layout carries an SMA 20, so removing Bollinger Bands alone does not end it.
- **Gates.** `activeCandleScenario` is the scenario only while its pane shows the series it froze
  (symbol, timeframe, effective session) and no replay is open; an effect drops it otherwise. When
  the pane has no study left that follows it, the same effect ends it through
  `closeCandleScenario`, as Exit does. While it is on: `shouldFollowLatestCandle` is
  false, chart alerts get no snapshots, the pane's `Stale` chip is off, and the legend's menu item
  cannot start one during a replay.
- **View.** `followDisplayedCandleCount` keeps the newest displayed bar where it sits when bars
  are added, removed or reset, and on exit puts the live series' newest bar there. A view scrolled
  away from the newest bar is left alone. There is one scenario at a time: starting one on another
  pane (the default SMA puts the row on every pane of a split layout) first ends the running one
  through `closeCandleScenario`, so that pane's view returns as it does on Exit. Removing the last
  study that follows does the same, and so does opening Bar replay (`openReplay` closes the
  scenario first, so the live bars sit where Exit puts them while the start bar is picked). A
  symbol, timeframe or session switch reloads the series and resets the view, and a restored layout
  can drop the pane, so there the scenario is only dropped.
- **Paint.** The band (`palette.text` at 7%, a dashed accent edge) is drawn with the session bands,
  under the grid and series, in the price pane and each indicator pane; not for Renko, Kagi and
  the other price-driven styles. `data-candle-scenario-band="first:last"` on the price canvas
  lists the shaded bar indexes for specs.
- **Panel.** `.candle-scenario-panel`, absolutely positioned inside the chart's grid cell
  (`grid-column` gives it the cell as containing block), so its rows cannot grow the stage; hidden
  with the rail and the replay bar under the Financials view. Its grip drags it as a `transform`
  kept in the component, clamped to `.chart-layout-grid`'s rect on every move, on window resize and
  when a row is added. Docked, it covers the left of a bottom indicator pane, legend included, which
  is what the grip is for. Fields are `<input>`s, so the document hotkeys skip them
  (`isEditableKeyboardTarget`).

Known limits:

- Wheel zoom anchors on the live series' newest bar, not the last added one.
- An added bar on a stock chart is labelled with the slot's extrapolated time, which can fall on a
  closed day.
- The price line and its countdown follow the last displayed bar.
- An added bar has no volume: Volume candles draw it one pixel wide, and Volume footprint draws no
  cells for it. The price-driven styles (Renko, Kagi, Line break, Point & figure, Range) show no
  band, and how they draw added bars was not inspected.
- A study that does not follow still reads the frozen bar as redrawn, so its last value moves
  with that bar's edited prices.

Tests: `tests/candle-scenario.test.mts` (`npm run test:candle-scenario`, in CI's unit list),
`tests/e2e/candle-scenario.spec.ts` (local only: CI's one web e2e job runs `pane-stale.spec.ts`).

## Header dialog stack

Modals render in `<header class="chart-topbar">`, each behind a call-site guard and owned by
`ChartWorkspace`, not the account controls: `header-save-dialogs.tsx`, `watchlist-dialogs.tsx`,
`symbol-search-panel.tsx` (`SymbolSearchPanel` and `QuickSearchPanel`) and
`chart-settings-dialog.tsx` (owns `SETTINGS_TABS`). `ChartWorkspace` keeps and pre-filters the
quick actions; account-only ones need sign-in. `authMode` stays an inline `<AuthDialog>`: a
wrapper would add a layer without removing markup. `header-misc-dialogs.tsx` renders only
`BrokerDialog`; the repo has no broker account, credential, order or execution boundary, so it
never shows a connected state and its final action is disabled. `FeatureDialog` and
`FeatureDialogCopy` are exported but never mounted (dead code); their comments cite a
`FEATURE_DIALOGS` catalog that does not exist.

Tests: `stock-symbols.spec.ts`, `signed-out-auth.spec.ts`, `production-main-page-repairs.spec.ts`,
`dismiss-layer.spec.ts`; the save dialogs, watchlist name dialog and open picker have none.

## Command bar

`chart-primary-controls.tsx` is the always-mounted left side and `data/chart-style-options.ts` the
single chart-style catalog. `authenticated-chart-commands.tsx` is the account-only middle group
(templates, alert, replay, undo/redo); its `isAuthenticated` guard stays in `ChartWorkspace` and
the undo/redo stacks stay private. `chart-account-controls.tsx` is the right side (layouts, quick
search, settings, fullscreen, snapshots, Trade, Publish), ending in sign-out when signed in or Log
in and Sign up for guests. Template and saved-layout rows are generic over their summary types, so
persistence-only shapes are not exported. These are module-level components and not
`React.memo`, because the workspace passes render-time closures.

Between 768px and 1200px the secondary groups collapse so they cannot overlap the non-shrinking
Timeframe, Chart type and Indicators dropdowns, and "More chart actions" (`QuickSearchPanel`)
routes the hidden actions. Panels with a hidden desktop trigger carry `data-responsive-panel-open`
and are fixed to the viewport while open, so they never render inside `display: none`.

## Painters

`features/chart/lib/painters/` splits `drawChart` into painters over env objects, with a dispatch
table for chart style. Each painter destructures only its subset of one env object per draw (the
`DrawingSurfacePaintEnv` contract). `series.ts` paints the nine non-candle styles; `candles.ts`
candles, bars, footprint, TPO and session volume profile (pre-built profiles shared with the
legend, so a pan does not rebuild them); `chrome.ts` grid, reference lines, price-axis labels,
axis frame, crosshair and replay marks; `indicators.ts` volume bars and shared indicator helpers
(`formatIndicatorNumber` also formats legend and Data Window values), painted after the price-axis
labels and before the axis frame; `earnings.ts` the earnings markers, after the volume bars
([Earnings markers](#earnings-markers)); `axis-badge.ts` `drawAxisBadge` ([Price scale](#price-scale));
`session-bands.ts` and `candle-scenario-band.ts` the washes under the grid
([Extended trading hours](#extended-trading-hours), [What-if candles](#what-if-candles)).
The grid paints before the series exists, so it takes the narrower `ChartGridPaintEnv`;
`formatTime` binds to the painted pane's timeframe, not the active pane's.

`drawOscillatorPanes` (`indicators.ts`) is unreachable: `drawChart` passes no oscillators to the
layout, and stacked indicators use the separate indicator-pane path in `chart-workspace.tsx`,
which publishes geometry into `indicatorPaneBoundsRefs` for pointer events and pane drawings. The
dead loop is kept on purpose: deleting it is a behaviour change of its own. The shared helpers'
live callers are the price-pane overlay loop and that indicator-pane painter.

**A green e2e run does not cover the non-candle painters.** Only `session-volume-profile.spec.ts`
switches style and reads canvas ink; other specs that open Chart type assert DOM state. No spec
reads grid or crosshair pixels (`mobile-chart-shell.spec.ts` checks crosshair state through
`data-crosshair-index`). To verify a painter change, drive the Chart type menu and compare canvas
pixel signatures, with the pointer parked outside the plot so the idle frame is reproducible.
After a style switch the plot flips between two signatures, so a probe proves each style paints
and styles differ, not cross-tree equality. For a painter move, byte-compare each moved function
body. The price-scale tick assertions in `signed-out-auth.spec.ts` are in the Supabase-dependent
failing set.

## Price scale

Each pane owns price-scale state in `ChartPaneState`, persisted via `SavedChartPaneSnapshot`: an
exclusive mode (Regular, Percent, Indexed to 100, Logarithmic), Auto, price-to-bar ratio, Scale
price chart only, Invert scale, and a normalized `PriceScaleAppearance`. Old layouts default to
Regular; unknown appearance keys are ignored. `Alt+I`, `Alt+P`, `Alt+L` toggle Invert, Percent and
Logarithmic.

- Data stays raw; the renderer transforms only at its price-coordinate boundary, and inverse
  transforms keep stored anchors raw. Percent and Indexed are relative to the left-edge candle's
  close, so pan and zoom rebase. Footprint and TPO convert pixel row steps to raw deltas, Point &
  Figure sizes X/O from transformed box prices, and Session Volume Profile maps its raw rows
  through the transform (unequal heights in Log and Percent, as TradingView draws them).
- Ranges and ratio locks are in the mode's units; changing mode clears them. Symbol and timeframe
  changes keep the mode. Non-positive overlay values are excluded from log autoscale and break
  indicator paths.
- `Scale price chart only` changes only the auto bounds, taking them from candle highs and lows
  without overlays. Invert reverses the main pane only; oscillator panes keep their direction. A
  left scale mirrors canvas geometry, badges, labels and hit testing.
- `features/chart/lib/price-axis.ts` sizes the strip to the widest label (countdown subtext never
  widens it); canvases, plot geometry, time axes and hit testing share that measurement. Text is
  deliberately 14px desktop, 13px compact: TradingView parity applies to colour and weight only.
  Tokens and badge geometry are published as `data-price-scale-*` attributes.
- The Labels and Lines flyouts offer only derivable values; extended-hours and bid/ask rows are
  `aria-disabled` because no provider supplies them. Low-priority labels drop when they cannot
  fit; the crosshair badge wins its slot. Price-overlay indicators never create axis badges.
- Every boxed value on both scales goes through `drawAxisBadge`. Values centre on a reference
  glyph's ink (the real string would bounce on commas), cached per font only once
  `document.fonts.status` is `loaded`: the key does not change when the webfont loads.
  `drawPriceAxisLabels` returns the bands it painted and `drawAxisFrameAndTicks` skips ticks under
  them; the crosshair badge needs no band because it paints after the ticks.
- Price-scale menus close on Tab-away and move through visible rows with Arrow, Home and End. No
  DOM controls sit beside the price line; horizontal lines come from the drawing toolbar.
- The gear's menu is a popup layer of the dismiss stack (`useDismissLayer` in
  `lib/use-price-scale-settings-menu-controller.ts`), and that is its only Escape path: Escape closes
  it and returns focus to the gear without the workspace sweep. A Labels or Lines flyout's own Escape
  steps back to its row and stops there. `handleScaleSettingsMenuKeyDown` stops every other key,
  the flyouts' included (they are the menu's React children, portalled or not), so the chart's
  hotkeys (E, R, Delete, Ctrl/Cmd+Z, and the menu's own Alt+P, Alt+L and Alt+I) do not act from an
  open menu. The gear's anchor (`.chart-scale-settings`) has the session switch's z-index 30:
  over the pane's chrome (cell border 20, pane controls 28), under the floating drawing toolbar
  (38), the widget bar (40) and the phone drawer, overlays and modal backdrops (60). The menu is
  portalled into `.chart-terminal` at 73 and the flyouts at 74, so the anchor needs no higher layer;
  at 72 it painted over those overlays and took clicks and taps through them. Specs:
  `chart-context-menu.spec.ts` (keys, Escape with a drawing tool armed, the replay dialog's backdrop
  over the gear) and `signed-out-auth.spec.ts` (modes, labels, lines, the menu over the widget bar).

## Last-price line and countdown

The last-price line has a per-pane toggle, colour and width in `PriceScaleAppearance`. The default
`null` colour follows the last bar; a custom colour changes the line only and the badge keeps
bull/bear (a badge that stops showing direction costs more than the override gains). The dash
scales with the width, so the line stays distinct from the crosshair's dash at every width. Odd
widths snap to half pixels, or 1px renders like 2px. `LAST_PRICE_LINE_WIDTHS`
(`data/price-scale-options.ts`) feeds both the dialog and the appearance clamp, so a bad persisted
width falls back to 1. `ChartSettingsState.showCurrentPriceLine` is the all-pane master; pane
switches refine it, and with it off they keep their saved state but disable with an explanation.
"More settings…" opens Scales and lines for signed-out users while the top Settings entry stays
gated; that tab must not expose account data or tools.

`Countdown to bar close` defaults off. `stripLegacySavedCountdownPreference` deletes the old saved
`showCountdown: true` once, as step v1 of `migrateStoredChartLayouts`, keyed on
`procharting.chartLayouts.schemaVersion` (legacy `procharting.migrations.countdownDefaultOff` =
`done` counts as v1). Account layouts merge into the same localStorage store, so it covers them; a
later re-enable persists.

## Pane stack controls

Each cell keys its stack by row id: `price`, or the oscillator's `ActiveIndicator` id; hidden
oscillators keep their slot. Moving the price row changes only its index and never reorders
indicators. `orderPaneStackSizes` (`app/procharts/lib/paneStackSizes.ts`) applies an order only
for the exact id set. `components/pane-controls.tsx` has move, delete, collapse and maximize; the
price row has no Delete or Collapse.

- Saved panes store `paneStackPercents` and `paneStackState` by position, because
  `restoreSavedChartLayout` regenerates indicator ids while order survives. Restore drops invalid
  indexes and lets maximize beat collapse; a snapshot without `paneStackState` (before local
  schema v2) restores price-first, expanded and non-maximized.
- Divider drags, collapse/maximize and price-row moves save through a post-render commit token
  plus effect, not handler closures, so the layout writer sees committed state.
- The time axis attaches to the maximized row, else the last expanded row. Legends show only for
  expanded visible rows, and the animation loop skips hidden or collapsed canvases.
- Bottom navigation, its hover trigger and the price-scale entry are offset by the collapsed tail
  below them; otherwise the trigger covers a collapsed row's Restore control. The bar itself sits
  32px above the time scale (`--chart-time-scale-height`, which `drawChart` writes on the pane
  cell, as it writes `--chart-plot-left`), TradingView's spot, so it never covers an earnings
  marker.
- The bottom navigation bar shows through `data-nav-controls="visible"` on `.chart-pane-stack`,
  written by `chart-pane.tsx`. A mouse shows it inside the 72px trigger band (pointer events
  filtered on `pointerType === 'mouse'`, so a tap's compatibility mouse events cannot hide it). A
  touch or pen pointerdown shows it, except on another control in the pane (iOS drops the click of
  a tap that makes content appear), and it hides 3 s after the last finger lifts (lifts are
  watched on `window`). The revealing tap's own click (within 600 ms) is swallowed unless the
  pointer went down on the bar itself, because iOS hit-tests that click after `touchend`, when
  the bar is already there.
  `data-nav-input` records the last input, and after a touch `globals.css` ignores the bar's
  sticky `:hover`/`:focus-within` (keyboard `:focus-visible` still shows it). The rows'
  `.chart-pane-controls` follow the same attributes after a touch, so a tapped row's sticky
  `:hover` cannot keep them on screen.
- Double-click toggles maximize, Command-double-click collapse; control clicks, drawing, eraser and
  zoom tools, drawing hits and replay picks suppress both. Collapse/maximize close drawing UI
  without deleting drawings; deleting an indicator removes its drawings.

## Time-axis labels

`chart-workspace.tsx` builds the ticks for the main canvas or, with stacked panes, the last
indicator pane's bottom axis. `getTimelineTickEmphasis` (`features/chart/lib/time-format.ts`,
chart time zone) renders year and month boundaries brighter and semibold without changing tick
selection or spacing; a weekly step whose ticks skip the 1st gets no month emphasis.

## Earnings markers

TradingView's earnings markers on a stock's price pane (design/DESIGN.md § Chart earnings markers,
gallery `chart-earnings-markers.html`): the last eight reported quarters and the next report, and a
card on click. Unit tests `tests/chart-earnings.test.mts` and `tests/chart-earnings-request.test.mts`,
e2e `chart-earnings.spec.ts`.

- **Data.** `lib/use-chart-earnings.ts` asks the signed-in `/api/financials` (the Financials view's
  route, `getFinancialsAccessToken`) once per stock symbol of the visible panes, shared across panes,
  and only while Settings > Events > Earnings (`chartSettings.showEarnings`, default on) is set and
  the pane is not on 1M. Signed out it asks nothing. Its requests carry `&reader=chart-earnings`,
  which the route ignores and the e2e mocks route apart from the view's. A 202, or a ready answer
  whose scan or quote document is still `pending`, is asked again after 10, 30 and 90 s (or the
  route's longer Retry-After); every symbol is refreshed hourly with `If-None-Match`. A 401 is asked
  once more with a refreshed session, as the view does; refused again, the markers already shown
  stay until the hourly refresh. The account cache keeps 32 recent symbols,
  including all requested stock panes. Funds and unavailable symbols stay settled until eviction.
  Revisiting an evicted symbol fetches it again. Switching accounts or signing out clears markers.
  429 and 503 show no new markers and no error. It does not run the view's poll ladder.
- **Model.** `lib/chart-earnings.ts` (pure): reported quarters are the quote document's report dates
  (TradingView keeps eight) joined by label with the scan document's `earnings` and `revenues`; the
  scan document's `earningsReleaseDate` stands in for the newest quarter until the quote document
  has it. The next report is `earningsReleaseNextDate` with the first unreported quarter's
  estimates; `nextReport.publicationType` (only when its date matches) gives the "≈" (10) and the
  session (11 before the open, 12 after the close). A past report's session comes from its release
  time in New York. Tone is EPS alone: met or beat, missed, no estimate, upcoming. Period Ending
  steps quarters from `fiscal_period_end_fq`, the anchor `listTradingViewPeriodEnds` uses.
- **Placement.** 1d and 1w: the first bar closing on or after the report day (`resolveExchangeDays`,
  `resolveBarCloseDays`: VWAP's Earnings anchor rule). Intraday: the first bar at or after the
  release time. Past the last bar: `getDrawingAnchorLogicalIndex`, the inverse of the time axis's
  extrapolation. 1M: none. Replay paints none past its last bar. Placements are cached per pane by
  bars and earnings identity.
- **Paint and pointer.** `lib/painters/earnings.ts` draws each marker from
  `lib/earnings-marker-shape.ts` (28-unit paths, scaled to 24px; the card's icon and the gallery
  read the same paths, and a unit test holds the gallery to them) and returns the hit boxes, kept in
  `earningsHitBoxesRef`; `data-earnings-markers` on the canvas lists them for specs. Hover over one
  shows the arrow; a cursor-mode click opens the card before any drawing hit, since the markers
  paint over the drawings. The paint loop reads the earnings and the open card through refs.
- **Card.** `components/earnings-card.tsx`, rendered by `PaneOverlays` (`renderEarningsCard`):
  centred over the marker, 11px above it, kept inside the plot. Its own `useDismissLayer` closes it
  on Escape or an outside press; it is also closed, without an effect, once its pane's symbol,
  timeframe or view range changes. "See all AAPL earnings" activates the pane and opens the
  Financials view with `initialTab: 'earnings'`.
- **Known limits.** The route answers the whole Financials document (the SEC statements included,
  about 200 KB before compression) for a few dozen numbers, and a first view of an unfetched symbol
  raises the worker's fetch and counts against the account's 30-new-symbols-per-10-minutes limit,
  after which markers wait for the next window. An ETF is asked once per session and answered as a
  fund (no markers). Older quarters than TradingView's eight have no report dates in our documents.

## Extended trading hours

TradingView's RTH/ETH (design/DESIGN.md § Session switch and extended-hours shading; gallery
`session-switch.html`, `extended-hours-shading.html`; captures in `design/qa/2026-11-11-eth/`).
Data: [chart-data-loading.md](chart-data-loading.md#extended-trading-hours-sessionextended). Unit tests
`tests/extended-hours.test.mts`, e2e `extended-hours.spec.ts`.

- **State.** `ChartPaneState.tradingHours` is the session the pane asked for. It is saved in the
  layout and the first-paint presentation only when `extended`, and it survives a switch to 1D or a
  crypto symbol, as TradingView's does; the effective session decides what is read.
- **Switch.** `components/session-switch.tsx`, mounted by `ChartStage` beside the price-scale gear
  while `paneCanShowExtendedHours(pane)`: a 44px-minimum button in the time-scale strip, 6px left of
  the price-scale column (8px from the right edge with the scale on the left), and a Session menu
  portalled into `.chart-terminal`, so a small pane cannot clip it. The menu is placed by the
  price-scale menu's rule from the button's rect and its own measured size (above, right edges
  aligned; below on a pane too short for it; both edges clamped, under the top bar) and re-placed
  every frame while open, because the button moves with the price scale's width without any
  resize or scroll event. It is a popup layer of the dismiss stack (`useDismissLayer`) and that is
  its only Escape path, so Escape and outside presses close it without the workspace sweep; Tab and
  Shift+Tab return focus to the button and move on from there. Every other key stays in the menu,
  so the chart's hotkeys (E, R, Delete, Ctrl/Cmd+Z) cannot fire from it; focus moving to another
  control closes it; a focused button that unmounts (an undo back to a symbol without extended
  hours) hands focus to its pane's price canvas. The button's accessible name starts with its text
  (`RTH: Regular trading hours, pane N`). Its z-index (30) keeps it over the pane's chrome and
  under the drawers, overlays and modal backdrops (60). The pane's generic other-control rule
  already keeps a tap on it from revealing the touch navigation bar.
- **Other entry points.** Settings › Symbol › Session (`chart-settings-dialog.tsx`, disabled with a
  title and an `aria-describedby` note for a symbol without extended hours) and Alt+Shift+E for the
  active pane, both through `setPaneTradingHours`.
- **Shading.** `lib/painters/session-bands.ts` fills one rect per run of pre- or post-market bars,
  the plot's full height, edges halfway between bars and snapped to device pixels, before the grid
  in the price pane and after the indicator pane's wash. A bar takes the session of its open in New
  York (`getUsEquityMarketSession`; the New York offset is read once per UTC day and the close once
  per New York day): pre 04:00-09:30, post from the close for four hours, the close 13:00 on NYSE's
  early-close days. Renko, Kagi and the other price-driven
  styles are not shaded. `data-session-bands` on the price canvas reads `pre:N post:M`.
- **Time axis.** `getTimeLabelLimitX` ends the tick labels 6px short of the switch, on the price
  canvas (`timeLabelLimitX` in the chrome env) and on the indicator pane that owns the time scale;
  the crosshair and drawing time badges clamp to the same limit. With an indicator row maximized
  the switch is not shown and the limit is off.
- **Previous close.** On an extended pane the previous-close line and the legend's last-day change
  measure from the previous regular close (`getPreviousRegularSessionClose`: walking back through
  the previous New York date, the first bar that ends exactly at the regular close, or a
  regular-session bar that ends before it), never a post-market print. An 8h bar, or a 4h bar on an
  early-close day, spans the close, so those panes draw no line; the price-scale menu offers the
  previous-close items by the same helper (`getPanePreviousClose`).

## Ratio expressions

Symbol search accepts two-leg ratios (`BINANCE:ETHUSDT/BINANCE:SOLUSDT`, `BTC/AAPL`) through
`app/procharts/lib/symbolExpressions.ts` and `chart-workspace.tsx`; legs load through the
same-origin candle routes. Stock exchange prefixes become `STOCK:` and indexes are `INDEX:^GSPC`
or `^GSPC`; a bare leg is tried as a quoted crypto pair, a common crypto asset (`<X>USDT`), then a
stock ticker, else a Binance symbol. Candles divide matching fields (`open/open` … `close/close`),
normalized into a valid OHLC range rather than mixing extremes, with zero volume and the
numerator's timestamps. Crypto-only legs intersect timestamps; with a Yahoo leg, daily+ bars align
by UTC date and intraday bars take the latest denominator bar within one step at or before each
numerator bar, so weekend gaps stay gaps. Panes use the internal `expression` venue, so quote,
asset-details, WebSocket and backfill paths skip them; with no transport, they fetch a
`requireConfirmation` batch when a stock leg was served cache-first. History readers that page
with `endTime` (S/R Vol and SNR's daily source, the Session Volume Profile hourly source, replay
sub-bars) get an empty batch when the legs share no bar before `endTime`, which ends the walk;
only the latest window treats an unconfirmed no-overlap as an error.

## Chart alerts

Client-resident, mounted in `chart-workspace.tsx`. The lazily loaded `ChartAlertDialog` owns
draft typing so edits do not repaint the workspace; `WidgetbarAlertsPage` shows Alerts and Log
and delegates mutations to the runtime.

- `features/chart/lib/chart-alerts.ts`: the pure domain. Up to 10 conditions AND together;
  repeating alerts fire at most once a minute while true; expiry and schedules use local time
  (`isWithinChartAlertSchedule` takes an IANA zone for code that runs outside the browser).
  `resolveChartAlertPlaceholders` replaces only the documented message tokens, in one pass, and
  leaves unknown tokens untouched.
- A comparator can be a drawn line (`kind: 'drawing'`, plan `docs/plans/line-alerts.md`): the
  alert stores the line's own points (`features/chart/lib/chart-alert-lines.ts`) and reads its
  price from the frame key `drawing:<id>:<rail>`. A line's price on a bar is computed on the
  chart's logical-index axis (`features/chart/lib/bar-index.ts`, shared with
  `drawing-anchors.ts`), so on a stock a sloped line counts bars, not clock time, and matches
  where the chart paints it. A parallel channel's rail and midline keep the channel's width point
  (`shift`) rather than a fixed distance: the chart measures the distance on the bars at hand, which
  moves on a stock as real bars replace projected ones. A hidden midline is not offered.
  `test:chart-alert-line-matrix` runs every line, operator and trigger through the chart's and the
  service's evaluation. `drawing-alert-lines.ts` turns each line drawing (and each line of a
  channel) into those points; `tests/chart-alert-lines.test.mts` checks every kind against
  `getDrawingRenderedSegments` on session-gapped 1D and 4H bars. Where the line does not reach the
  bar it has no price and nothing crosses it.
- In the chart, each pane's snapshot carries its bars and interval, and
  `resolveChartAlertRuntimeSnapshot` computes the line's price from the alert's stored points, as
  the server does. The selected-drawing toolbar's alarm button (line drawings on the price pane
  only) opens the dialog as Price Crossing that line (`openDrawingAlert`), and the dialog lists the
  pane's lines (`getDrawingAlertLineOptions`). `chart-workspace.tsx` keeps alerts on their lines:
  a drawing whose `updatedAt` is newer than an alert's is re-read into it (`refreshAlertLines`)
  after any drag ends, on a timer read from refs, since the workspace re-renders faster than the
  delay; and `setDrawingsWithHistory`, which every user delete goes through, deletes the alerts on
  a removed line. Loading a layout or another tab's change does not go through it, so it never
  deletes alerts. The drawing's old `alertEnabled`/`alertCondition`/`alertFrequency`/
  `alertMessage` fields stay for stored layouts and are no longer shown.
- `features/chart/lib/use-chart-alerts.ts`: lifecycle and delivery. Key
  `procharting.chart-alerts:v1:user:<encoded id>`, max 100 alerts, 500 log entries and 1,000,000
  characters (old logs are trimmed; an over-limit definition set is rejected). Writes are
  synchronous before success is shown; storage failures keep prior state and surface an error.
  An account change clears the runtime first.
- Tabs sync via the `storage` event and re-read localStorage instead of trusting `newValue`.
  Every read-evaluate-or-mutate-write runs in `withStorageTransaction` (Web Lock, else a
  localStorage lease); never write the alerts key outside it. Every tab evaluates what it has
  loaded, so an alert whose symbol is open only in another tab is not stranded; trigger state and
  logs persist before delivery, so no tab duplicates a delivery.
- `ChartWorkspace` passes memoized candles and indicator series it already computes; there is no
  extra socket, poll or recomputation. Sources are price, volume, visible indicator lines and
  plotted histograms, with ids stable across restores (definition, value label, line index); an
  input change marks the alert unmonitored. Crossings compare against the last observed live
  values, and a new source starts with prior = current, so it cannot cross on its first frame.
- A tab evaluates an alert only while a pane has its source loaded. The alerts service
  ([alerts.md](alerts.md)) also evaluates every unpaused account alert whose conditions and symbol
  it can read, chart open or not; an alert on an indicator, a ratio expression or a breadth series
  runs only in a tab. Replay supplies no snapshots, so it fires none, and monitoring restarts from
  a fresh baseline. Truth flips stay in refs; only triggers and mutations persist.
- `monitoredAlertIds` (the Alerts list's *Active* versus *Unmonitored*) holds the live alerts that
  a pane in this tab evaluates, plus those the alerts service evaluates. The second set is kept in
  state, from the account's copy of each alert at the last pull or save:
  `isEvaluatedByAlertsService` in `features/chart/lib/chart-alert-email.ts` (not paused, and
  `getChartAlertEmailUnavailableReason`, the dialog's Send email rule, is null; email on or off).
  Before the first pull, or with no account, only panes count.
- Triggers recorded elsewhere (by the alerts service or another device): a pull merges the
  account's events into the shared log under the storage lock, and `findPulledTriggers`
  (`chart-alert-sync.ts`) returns the ones that merge added, for alerts this browser holds and at
  most 2 minutes from now (`CHART_ALERT_PULLED_TRIGGER_MAX_AGE_MS`). That tab announces them:
  toast, browser notification and sound, the sound cadence read from the trigger state before
  each event. The first tab to merge an event commits it, so no other tab of the browser
  announces it; another device announces it once too. A trigger this browser claimed is in its
  log under the event id already, and an older event only joins the Log, so a browser opened
  later replays nothing. No webhook for these: it goes out only from the browser that recorded the
  trigger, so it is posted once across devices, and a trigger the service records first posts
  none (the dialog's Webhook row says so). Between the 60 s syncs, a tab holding an alert the
  service evaluates reads only the newest event id every 15 s (`fetchNewestChartAlertEventId`)
  and starts a full sync when its log lacks it; a refused claim starts one at once.
- Account sync (`features/chart/lib/chart-alert-sync.ts`, tables from migration 055): the
  localStorage copy stays the working copy, so alerts keep working when the account cannot be
  reached, and a rollback to a release without sync finds every alert. Sync bookkeeping (deletes
  the account has not confirmed) lives under `procharting.chart-alerts-sync:v1:user:<id>`, never
  in the alerts payload, whose parser rejects unknown keys. One worker per tab pulls every alert
  and the newest 500 events on load, every 60 s, on focus and online, after each mutation and a
  refused claim, and when the newest-event check finds an event its log lacks;
  merges under the storage lock (last write wins on the alert's `updatedAt`; on a tie the later
  trigger state of the two); then sends trigger-state raises, pending tombstones and upserts, one
  row per request (`PT409` refusals stay local). The first pull imports alerts saved before sync
  existed.
- Triggers of an alert the account holds go through `claim_chart_alert_trigger`: it fires only
  when the account returns an event id (the Log entry takes that id); a `null` claim fires
  nothing and the alert is skipped until the next pull adopts the account's trigger state. While
  the first pull is pending nothing fires; an alert created while the account is reachable waits
  for its own save, so its first trigger is claimed too. When the account cannot be reached the
  runtime behaves as before sync. `persistenceError` reports local storage only, never sync.
- Delivery: toast, Log, browser notifications, sound, and best-effort HTTPS webhooks without
  credentials or referrer, subject to CORS (the editor warns), posted only by the browser that
  recorded the trigger. Notification and sound permission
  must be requested in the save gesture, before any await. Email is sent by the alerts service
  ([alerts.md](alerts.md)) to the account's confirmed address; the dialog offers it only when
  `getChartAlertEmailUnavailableReason` is null (`canEmailChartAlertConditions` holds and the
  symbol is not a ratio or breadth series), and saving stores email off otherwise. Sync raises the account's trigger state
  (`raise_chart_alert_trigger_state`) where this browser's copy of the same version is ahead, so
  an alert that fired here cannot fire again from the account: the alerts service's first pass of
  a version fires nothing, each raise is the request right after its own save, and raises of
  versions the sync does not save go before its tombstones and saves.
- Unsubscribe: every email links to `/api/alerts/unsubscribe`. GET changes nothing and redirects
  to `/alerts/unsubscribe` (an instance of the account recovery page); its button, or a mail
  client's one-click POST, checks the token (`lib/chart-alert-unsubscribe.ts`) and calls
  `unsubscribe_chart_alert_email` with the service role. Email off then reaches every browser as
  an ordinary newer edit.

Tests: `tests/chart-alerts.test.mts`, `tests/chart-alert-sync.test.mts`,
`tests/e2e/chart-alerts.spec.ts`.
