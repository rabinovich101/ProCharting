# Chart controls, dialogs, painters and alerts

Command bar, header dialogs, indicator settings, pane legends, brand overlay, bar replay, price
scale, pane stack, time axis, ratio expressions, alerts, and the `drawChart` painter split.
`components/`, `types/`, `data/` and `lib/painters/` paths are under
`app/procharts/features/chart/`; paths starting `features/`, `tests/` or `public/` are under
`app/procharts/`; app-level libs are written in full (`app/procharts/lib/...`). Bare `.spec.ts`
names are in `tests/e2e/`; other bare filenames are chart components unless their section
names the directory.

## Extraction conventions

`ChartWorkspace` (rendered as `ChartWorkspaceContent` inside `ChartWorkspaceStoreProvider`)
keeps chart state, canvas rendering, persistence and pointer/keyboard orchestration together;
splitting them risks draw order, DOM, timing or saved-layout behaviour. UI extracted from it
follows these rules:

- Chart and domain state and its setters stay in `ChartWorkspace` and arrive as props
  (render-loop reason in [chart-canvas.md](chart-canvas.md) and
  [chart-widget-bar.md](chart-widget-bar.md)); the indicator settings fields and the replay
  modules are stateless. Transient UI state (legend collapse, More-panel placement, alert
  drafts) may be local.
- A modal's `condition && <Dialog/>` guard stays at the call site, so the child gets its subject
  narrowed to non-null and nothing renders while closed. Tab bodies are render props
  (`renderIndicatorSettingsFields`, as in `pane-overlays.tsx` and `widgetbar.tsx`), so only the
  open tab's fields are built.
- No component names `ChartPaneState` (declared in `chart-workspace.tsx`); each takes the fields
  it reads, typed structurally or resolved at the boundary. Types that props must name live in
  `types/rendering.ts` (`HeaderPanelKey`, `SettingsTab`, `IndicatorLegendTarget`,
  `ReplayMenuKey`, `ReplayDateDraft`, `PriceScaleAppearanceToggle`, `QuickAction`,
  `QuickActionId`) or `types/watchlist.ts` (`WatchlistNameDialogState`, `WatchlistSortColumn`,
  `WatchlistAdvancedSort`); a declaration with callers on both sides of a boundary goes in a
  shared module.
- Decomposition is leaf-first (helpers and types before painters and components), one module per
  commit, comparing the e2e suite by failing spec name after each. The order is a dependency
  constraint: painters with an explicit context can leave `drawChart` only after the geometry
  types and canvas text helpers they reference live outside the component module. Further
  splits go one tested responsibility at a time, not by line count.
- Browser transport modules (`features/chart/services/`: `market-data.ts`, `user-tracking.ts`), the
  alert dialog, `features/scanner/services/scanner-client-service.ts` and
  `features/scanner/lib/scanner-preset-storage.ts` import `client-only`, so a Server Component
  cannot pull DOM, storage or relative-URL fetch code into the server graph.

**Workspace store.** `features/chart/state/chart-workspace-store.ts` (+ `-provider.tsx`): one
vanilla Zustand store per mounted workspace for `activePaneIndex`, `chartStyle`, `cursorTool`
and `widgetbarPage`, read via selectors. Actions take a value or functional update
(`StateUpdate<T>`) so clamping and toggles stay atomic. Provider scope resets on unmount and
never shares state across requests or chart instances. It is not a cache or render bus: candles,
replay data, canvas/pointer refs, socket handles, dialogs, server data and persistence stay with
their owners, and layout restore/autosave call the same workspace setters (Zustand neither
persists nor hydrates).

## Indicator settings dialog

- `types/indicator-settings.ts`: `IndicatorSettingsTab` (`inputs`/`style`/`visibility`),
  `AutomaticTrendLineInputField`, `IndicatorStyleDialogOptions`, `IndicatorVisibilityControls`
  with `IndicatorVisibilityRange`/`IndicatorVisibilityRangeKey`.
- `components/indicator-settings-dialog.tsx`: shell (three tabs, Defaults, Cancel/Ok). Legend gear
  actions keep only indicator id and pane index in legend state; the dialog renders once in a
  root-level `header-modal-backdrop`, outside the height-capped legend overlay, so it is not
  clipped.
- `components/indicator-settings-fields.tsx`: tab body, a pure function of indicator and
  definition; fields derive from `definition.defaults` (no `stdDev` default, no deviation row).
  Inputs and colours live-apply through `updateIndicatorSettings`, with no staged copy. Opening
  snapshots the settings: Cancel, Escape, backdrop and close restore the snapshot, Ok keeps the
  live state, and Defaults is reversible until Ok. Output-value and timeframe-visibility controls
  are dialog-local (not in `ActiveIndicator` persistence).
- `features/chart/lib/indicator-settings-defaults.ts`: `createDefaultIndicatorVisibilityControls`
  and `DEFAULT_INDICATOR_STYLE_DIALOG_OPTIONS`, read by Defaults and the workspace's `useState`.

Exceptions: the automatic trend-line overlay's seven numeric inputs keep drafts in
`automaticTrendLineInputDrafts` and normalize on blur or Enter (per-keystroke normalizing fights
typing). VWAP's Inputs tab is `components/vwap-settings-inputs.tsx` (TradingView section order,
24px info column from `settings-info-tip.tsx`, Timeframe options judged against the pane's
`chartTimeframe`; see [indicators.md](indicators.md)). SNR and VWAP Style rows persist
visibility, line style and price line in the indicator settings (`hasPersistedPlotStyles`);
other indicators' row checkboxes are dialog-local.

The backdrop (`.indicator-settings-backdrop`) is a flex column whose `::before` spacer
(`flex: 0 1 clamp(112px, 28.5vh, 288px)`) shrinks first: a fitting dialog opens at that offset, a
taller one moves up, only one taller than the viewport scrolls.

Tests: `snr-multi-timeframe.spec.ts` (SNR style choices, saved settings, Cancel/Defaults,
keyboard dismissal, visibility, both themes, desktop and compact), `chart-vwap-settings.spec.ts`
(VWAP tabs, reload persistence, tooltip, Cancel), `tests/indicator-plot-styles.test.mts` for
canvas output. Control text alone is not evidence the renderer changed.

## Pane legends

**Instrument legend** (`components/instrument-legend.tsx`). `InstrumentLegend` is the top-left
status line (session glyph, symbol, timeframe, OHLC, volume, day change, pre/post-market quote,
brand badge); only Yahoo-backed instruments carry a session, others show "market open".
`LegendContextMenu` toggles each part plus the three indicator-legend parts and opens the Status
line settings tab. `formatSymbol` arrives bound to `symbolSearchOptions` (it is module-private
in `chart-workspace.tsx`, and the legend fetches its own snapshot so it cannot take a
pre-resolved label like `WidgetbarDataWindow`). `getPaneLegendSnapshot` and `stockSessions` are
typed structurally.

**Indicator legend** (`components/indicator-legend.tsx`). The price stack under the OHLC line
holds price overlays, hidden indicators and volume. Each visible oscillator's legend is
portalled to its pane row's top-left (placed from the row ref) through one portal for the whole
stack; per-row portals keep stale DOM order after Move up/down. `app/globals.css` owns the legend
left alignment. Rows show title/inputs/values and four hover actions
(hide, settings, remove, more); More adds favorite, duplicate and move up/down, enabled by
index in the visual group. Tests must hover a row before clicking its actions.

- Touch pointer (`@media (hover: none)`): only `more` (28px) remains; Settings/Hide/Remove move
  into its panel behind `data-touch-only="true"`, which is `display: none` on hover pointers and
  so also absent from a mouse user's accessibility tree. `.indicator-legend-content` is
  `display: contents` on hover pointers and a shrinkable block on touch, so rows ellipsize. At
  ≤767px `.indicator-legend-inputs` is dropped unless the inputs are the title
  (`data-inputs-only`).
- `IndicatorMorePanel` portals to `.chart-terminal` with `position: fixed`, placed in a layout
  effect, re-placed on resize and captured scroll, hidden until `data-placed`. Inside the row it
  would be clipped by the scrolling price stack and cut by `.chart-pane-resize-handle`
  (`z-index: 24`), which sits above the `.indicator-legend-layer` stacking context
  (`z-index: 12`). It sits with `.legend-context-menu` at `z-index: 95`; under `document.body`
  it loses the token variables. `ChartWorkspace`'s outside-pointerdown dismissal allows
  `.indicator-more-panel`, or item clicks never land.
- Both legends clamp to the plot:
  `max-width: min(760px, calc(100% - var(--chart-price-axis-width, 64px) - 16px))`, plus
  `max-width: 100%` on rows (the stack is `align-items: flex-start`).

**Collapse and fit.** `indicator-legend-collapse-context.tsx` is provided once per
`PaneOverlays`. The brand row hosts the chevron, portalled in only when a price row renders, so
`aria-controls` always resolves and oscillator-only or empty configurations get no no-op
control; right-click on it opens the legend menu. It collapses only the price stack. State is
session-local, not saved, and comes from the chevron or the fit check:

- Stack `max-height: calc(100% - var(--indicator-legend-top, 8px) - 16px)`; `InstrumentLegend`
  publishes `--indicator-legend-top` from its measured height plus 8px, because the status line
  wraps (long symbol, pre-market quote, narrow pane).
- `PriceLegendStack` observes the pane (not the stack, whose box stops changing past the cap) and
  auto-collapses when `scrollHeight > clientHeight`. The user's click wins for the session
  (`manualCollapsed ?? autoCollapsed`). Collapse uses `visibility`, not `display`, since a
  0×0 stack would latch auto-collapse forever. Scrollbar chrome is hidden on `overflow-y: auto`.

**Tests.** `stock-symbols.spec.ts` (aria-label, badge), `bar-replay.spec.ts` (text in replay),
`dismiss-layer.spec.ts` (context menu open/dismiss), `indicator-pane-sizes.spec.ts` (Hide/Show,
overflowing stack with logo-row placement, collapse, inherited context menu and unchanged canvas
pixels, no chevron for oscillator-only or inputless, More panel portalled and painted with mouse
items favorite/duplicate/move up/move down), `mobile-chart-shell.spec.ts`
(More on touch). No spec clicks a legend context-menu item.

## Brand overlay

`InstrumentLegend` renders `public/procharts_logo_transparent_vector.svg` as an aria-hidden,
non-interactive image in pane 0 only, gated by the `showChartLogo` setting (legend context menu
and chart settings). A saved `showBuySellButtons` maps to `showChartLogo` and is dropped; the
logo row carries no trading actions. `.chart-brand-badge` keeps a 34px footprint (32px small
screens), transparent, with a one-shot gloss masked by the same SVG (dropped under reduced
motion). `.chart-brand-row` pins the collapse chevron after the badge. Legend clearance
reserves the extra row only in pane 0; mobile breakpoints add clearance when the OHLC line
wraps to two or three rows.

## Bar replay

Account-only: the button lives in `AuthenticatedChartCommands`, mounted only when signed in.

- `app/procharts/lib/replay.ts` (tested by `tests/replay.test.mts`): `ReplayState`, start modes
  `bar`/`date`/`first`/`random`, `REPLAY_SPEEDS`, `DEFAULT_REPLAY_SPEED_MS` (200ms),
  `findReplayCursorIndex`, `getReplayCandles`, `advanceReplay`, `buildFormingCandle`,
  `getReplaySubStepCount`, `getReplaySubBarKey`, and `REPLAY_STORAGE_KEY`
  (`procharting.replay:v1`), the saved replay that resumes at its cursor.
- State lives in `chart-workspace.tsx`; `drawReplayMarks` (`lib/painters/chrome.ts`) paints marks.
- `replay-icons.tsx`: transport and start-point icons, menu labels, Monday-first weekday header.
- `replay-toolbar.tsx` `ReplayToolbar` (`.replay-bar`): mode button, play/pause, step, speed and
  interval readouts with their dropdowns, jump to real time, close. All but mode and close are
  disabled until a start point exists; the interval menu offers only timeframes that divide the
  chart bar, since a partial sub-bar cannot close it cleanly. Gets `paneTimeframe`,
  `timeframeOptions` (`data/timeframe-options.ts`) and `formatTimeframeLabel` as props; the
  picker gets `livePaneStatesRef` (`{ candles }[]`) and `formatReplayDateInput`, both helpers
  staying in `chart-workspace.tsx`.
- `replay-dialogs.tsx` `ReplayDialogs`: private `ReplayDatePicker`, a Monday-first UTC calendar
  seeded from the last bar with uncovered days disabled (use UTC getters; local ones shift the
  bar by the viewer's offset), and the save-or-discard leave dialog, shown only once something
  was replayed.

**Truncate on read, never on write.** `pane.candles` has ~200 readers and few writers (initial
fetch, backfill, live feeds). A `displayPanes` memo feeds `paneStatesRef`,
`paneIndicatorSeries`, `activePane`, the legend snapshot, pane overlays and the layout map.
Truncating from the right keeps index space, so view ranges, drawing `logicalIndex` anchors and
indicator series stay valid; nothing below that seam knows about replay.

- The cursor is a timestamp (backfill shifts indexes; timeframe can change mid-replay), resolved
  by `findReplayCursorIndex` to the last bar at or before it.
- Live bars append behind the cursor; every "newest candle in frame" check goes through
  `shouldFollowLatestCandle`, false while `replayActiveRef.current` is set, so they never scroll.
- A picked start point opens at ~80% of the logical plot even below the 18-slot minimum; steps
  keep that margin while pinned, and after the user scrolls away following resumes only when the
  cursor reaches the right edge. While picking, truncation is suspended and the future is veiled.
- Intrabar interval `u` under chart interval `I`: sub-bars for a bar at `T` come from
  `fetchMarketCandles` (`features/chart/services/market-data.ts`) with `endTime = T + I - 1`,
  `limit = min(1000, ceil(I / u))`, cached per `symbol|timeframe|interval|barTime`, next bar
  prefetched. Each step folds one sub-bar (open pinned, running high/low, latest close, summed
  volume); the last step returns the real bar, so no drift. No sub-interval means one step on
  the same path; a feed without the finer interval falls back to whole bars.

**Tests.** `bar-replay.spec.ts` covers start menu, transport and disabled states, keyboard,
speed and interval menus, save-on-leave/resume, jump to real time, double-click and the account
wall. Untested: the `Date` mode (calendar never renders in a run), and Stay, backdrop and the
save checkbox in the leave dialog. The checkbox `<input>` is hidden behind `.replay-check-box`;
click the `.replay-check` label.

## Header dialog stack

Modals render in `<header class="chart-topbar">`, each behind a call-site guard:

- `header-save-dialogs.tsx`: `TemplateSaveDialog`, `LayoutSaveDialog` (summarises the snapshot).
- `watchlist-dialogs.tsx`: `WatchlistNameDialog` (rename/create/copy; `mode` sets title and
  confirm label), `WatchlistOpenPicker`, `WatchlistAdvancedView` (sortable table, share toggle,
  CSV export).
- `symbol-search-panel.tsx`: `SymbolSearchPanel` (owns `SYMBOL_SEARCH_TABS`) and
  `QuickSearchPanel`, rendering `QUICK_ACTIONS` kept and pre-filtered in `ChartWorkspace`
  (`ACCOUNT_ONLY_QUICK_ACTIONS` require sign-in).
- `chart-settings-dialog.tsx`: owns `SETTINGS_TABS` (Symbol, Status line, Scales and lines,
  Canvas, Trading, Alerts, Events).
- `header-misc-dialogs.tsx`: only `BrokerDialog` (owns `BROKER_TABS`) is rendered. The repo has
  no broker account, credential, order or execution boundary, so it never shows a connected state
  and its final action is disabled. `FeatureDialog`/`FeatureDialogCopy` are exported but never
  mounted (dead code); their comments cite a `FEATURE_DIALOGS` catalog that does not exist.
- `authMode` stays an inline `<AuthDialog>`: a wrapper would add a layer without removing markup.

Tests: `stock-symbols.spec.ts` (symbol search tabs, results, badges, arrow keys, layering),
`signed-out-auth.spec.ts` (settings via "More settings…", Scales and lines only),
`production-main-page-repairs.spec.ts` (broker dialog, watchlist Advanced view),
`dismiss-layer.spec.ts` (quick-search Escape). The save dialogs, `WatchlistNameDialog` and
`WatchlistOpenPicker` have no spec.

## Command bar

- `chart-primary-controls.tsx`: always-mounted left side (symbol, feed status, timeframe and
  chart-style dropdowns, indicator picker).
- `data/chart-style-options.ts`: the single chart-style catalog, imported directly by the
  primary controls and `ChartSettingsDialog`.
- `authenticated-chart-commands.tsx`: account-only middle group (templates, alert, replay,
  undo/redo); the `isAuthenticated` guard stays in `ChartWorkspace`, and undo/redo stacks stay
  private (props carry availability, labels and two callbacks). The template row is generic
  (`Template extends IndicatorTemplateSummary`), keeping each item correlated with
  `applyIndicatorTemplate` without exporting the persistence-only `IndicatorTemplate` shape.
- `chart-account-controls.tsx`: right side (layout select/sync, saved layouts, quick search,
  settings, fullscreen, snapshots, Trade, Publish, sign-out, guest Log in/Sign up). Saved layouts
  are generic over `Layout extends SavedLayoutSummary` (`{ id, name }`) for the same reason. The
  layout-sync labels and hints and the publish menu catalog are private module constants; layout
  options and icons are imported directly, not passed as props. The spacer and all header
  dialogs stay sibling-owned by `ChartWorkspace`.

These are module-level components (stable React identity) and not `React.memo`, because the
workspace passes render-time closures. Between 768px and 1200px the secondary groups collapse so
they cannot overlap the non-shrinking Timeframe, Chart type and Indicators dropdowns; "More chart
actions" opens `QuickSearchPanel`, whose `QUICK_ACTIONS` route the hidden actions and the widget
destinations to their handlers. Panels with a hidden desktop trigger carry
`data-responsive-panel-open` and are fixed to the viewport while open, so they never render
inside `display: none`.

## Painters

`features/chart/lib/painters/` splits `drawChart` into painter calls over three env objects; the
chart-style `switch` is a dispatch table. Each painter destructures only its subset of one env
object per draw, the `DrawingSurfacePaintEnv` contract.

- `series.ts`: the nine non-candle styles (`drawAreaFill`, `drawHighLow`, `drawColumns`,
  `drawSteppedOrMarkerLine`, `drawHlcArea`, `drawBaseline`, `drawBrickSeries`, `drawKagiLine`,
  `drawPointFigureColumns`), `drawLinePath`, `ChartSeriesPaintEnv`.
- `candles.ts`: `drawCandleBodies` (`candles`, `hollow-candles`, `heikin-ashi`), `drawBars`,
  `drawVolumeScaledCandles`, `drawVolumeFootprints`, `drawTimePriceOpportunity`,
  `drawSessionVolumeProfile`. `ChartCandlePaintEnv` extends the series env with eleven fields
  (padded range, scale mode/base, timeframe, and for the session profile pre-built profiles plus
  their session-key resolver, shared with the legend so a pan does not rebuild them per frame).
- `chrome.ts`: `drawChartGrid`, `drawPriceReferenceLines`, `drawPriceAxisLabels` (with the
  countdown subtext), `drawAxisFrameAndTicks`, `drawCrosshair`, `drawReplayMarks`. The grid paints
  before the series and its markers exist, so it takes the narrower `ChartGridPaintEnv` that
  `ChartChromePaintEnv` extends. `formatTime` binds `formatAxisTimeLabel` to the painted pane's
  timeframe (not the active pane's); `formatSymbolName` and `timeForIndex` are closures;
  `crosshairPriceLabelTop` comes from `drawChart` because the label stack and crosshair badge
  share it.
- `indicators.ts`: one `ChartIndicatorPaintEnv` (both blocks run after the price-axis labels and
  before the axis frame). `drawVolumeBars` (guard `paneShowVolume && volumeArea.height > 0` at
  the call site), `drawOscillatorPanes`, and shared helpers: `drawIndicatorSeriesLine`,
  `drawIndicatorFills`, `drawIndicatorSegments` (index-to-index connectors such as MACD
  divergence lines, which a per-index series cannot draw when segments share a pivot),
  `drawIndicatorMarkers`, `getIndicatorPaneValueBounds` (8% padding plus room for visible badge
  markers, so badges are never clipped), `lastDrawableIndex`, `formatIndicatorNumber`.
- `axis-badge.ts`: `drawAxisBadge`; see [Price scale](#price-scale).

`drawOscillatorPanes` is unreachable: `drawChart` passes `oscillatorIndicators: []` to
`getChartVisualLayout`, so `oscillatorPaneAreas` is empty. Stacked indicators use the separate
indicator-pane path, which publishes pane geometry into `indicatorPaneBoundsRefs` for pointer
events and pane drawings. The dead loop is kept on purpose: deleting it is a behaviour change of
its own, not part of a decomposition. The live callers of the shared helpers are the price-pane
overlay loop and the stacked indicator-pane painter, both in `chart-workspace.tsx`;
`formatIndicatorNumber` also formats legend values (`indicator-legend.tsx`) and Data Window
values (`widgetbar-data-window.tsx`).

**A green e2e run does not cover the non-candle painters.** Only `session-volume-profile.spec.ts`
switches style and reads canvas ink; other specs that open Chart type assert DOM state. To verify
a painter change, drive the Chart type menu and compare canvas pixel signatures; after a style
switch the plot flips between two signatures, so a probe proves each style paints and styles
differ, not cross-tree equality. For a painter move, byte-compare each moved function body. No
spec reads grid or crosshair pixels from `drawChartGrid`/`drawCrosshair`
(`mobile-chart-shell.spec.ts` asserts crosshair state via `data-crosshair-index`), and the
`priceScaleLabelCount`/`priceScaleTick*` assertions sit in `signed-out-auth.spec.ts`, in the
Supabase-dependent failing set. The idle plot is reproducible with the pointer parked outside,
so a probe can assert that a pointer move changes it and that grid rules exist at the left edge.

## Price scale

Each pane owns price-scale state in `ChartPaneState`, persisted via `SavedChartPaneSnapshot`.
The pane gear offers exclusive modes (`Regular`, `Percent`, `Indexed to 100`, `Logarithmic`),
Auto, price-to-bar ratio, `Scale price chart only`, `Invert scale`, and a normalized
`PriceScaleAppearance` (side, labels, lines, collision handling). Old layouts default to Regular
and current appearance defaults; unknown appearance keys are ignored.

- Data stays raw; the renderer transforms only at its price-coordinate boundary. Percent is
  `(price / firstVisibleClose - 1) * 100`, Indexed is `price / firstVisibleClose * 100` (close of
  the left-edge candle, even partly visible, so pan and zoom rebase), Logarithmic uses
  `log10(price)` with ordinary labels. Formatters and inverse transforms keep stored anchors raw.
  Footprint and TPO convert pixel row steps to raw deltas; Point & Figure sizes X/O from
  transformed box prices; Session Volume Profile maps its 24 raw rows through the transform
  (unequal heights in Log/Percent, as TradingView draws).
- Ranges and ratio locks are in the mode's units; changing mode clears a manual range and lock.
  Symbol and timeframe changes keep the mode. Non-positive overlay values are excluded from log
  autoscale and break indicator paths.
- `Scale price chart only` changes auto bounds only (candle highs/lows; overlays excluded).
  `Invert scale` reverses the main pane's transform for rendering, ticks, anchors, magnet,
  drawing moves, wheel anchors and pan; oscillator panes keep their direction. A left scale
  mirrors canvas geometry, badges, labels and hit testing; plot DOM legends move with it and the
  gear follows the selected side.
  `Alt+I`, `Alt+P`, `Alt+L` toggle Invert, Percent and Logarithmic.

**Strip and typography** (`features/chart/lib/price-axis.ts`). Width is the widest formatted
label (ticks, current price, optional symbol badge) plus 8px a side, at least
`PRICE_AXIS_MIN_WIDTH` (52px), capped by desktop/compact maximums; countdown subtext never
widens it (its font shrinks). Text sits 8px from the outer edge; badges span divider to edge.
All canvases, plot geometry, time axes and hit testing share one measurement, applied per frame
by the animation loop. Ticks are weight 400 in `PRICE_SCALE_TEXT_COLORS` (`#0F0F0F` light,
`#B8B8B8` dark); the last price is 400 `#FFFFFF` on `#089981`/`#f23645`. Sizes are deliberately
kept at 14px desktop, 13px compact: TradingView parity applies to colour and weight only. Tokens
are published as `data-price-scale-*` canvas datasets.

**Labels.** The Labels and Lines flyouts offer only derivable values (last price, latest close
from an earlier UTC day, visible high/low, countdown, collision avoidance); extended-hours and
bid/ask rows are `aria-disabled` because no provider supplies them. Labels are priority-laid
out, truncated to the axis, and low-priority ones dropped when they cannot fit; the crosshair
badge wins its slot. Price-overlay indicators never create axis badges (enforced once in the
price-axis renderer).

**Axis badges** (`lib/painters/axis-badge.ts`). Every boxed value on both scales goes through
`drawAxisBadge`: `AXIS_BADGE_HEIGHT` 22px, full width; countdown variant
`AXIS_BADGE_TALL_HEIGHT` 36px (14px timer row at 11px, 0.84 opacity). Values centre on their
ink via half the digit height of a constant reference glyph (the real string would bounce on
commas), cached per font string once `document.fonts.status` is `loaded` (the key does not
change when the webfont replaces the fallback face). `drawPriceAxisLabels` returns
painted bands and `drawAxisFrameAndTicks` skips ticks under them; the crosshair badge paints
after the ticks and needs no band. `layoutPriceAxisLabels` takes `anchorOffset` (default half
the height) so the countdown badge keeps the price on the line with the timer below. Geometry is
published as `data-price-scale-badge-height`, `data-price-scale-last-price-height`,
`data-price-scale-last-price-top` and `data-price-scale-axis-font-size`.

Menus portal to the chart root, pick a side, scroll below the command bar, offer Back when a
flyout cannot sit beside its parent, close on Tab-away, and navigate visible rows with
Arrow/Home/End. No DOM controls appear beside the price line; horizontal lines come from the
drawing toolbar.

## Last-price line and countdown

`PriceScaleAppearance` has `showLastPriceLine`, `lastPriceLineColor` and `lastPriceLineWidth`
per pane. `null` colour, the default, follows the last bar (`palette.green`/`palette.red`); a
custom colour changes the line only, and the badge keeps bull/bear (a badge that stops showing
direction costs more than the override gains). `drawPriceReferenceLines` dashes
`[w * 1.5, w * 3]`, so a 4px line still reads as dots and does not collide with the crosshair's
dash style, and snaps odd widths to `round(y) + 0.5`, even to `round(y)`, or 1px renders like
2px. The rows sit under `Price line` in `Scales and lines`, disabled with it or the
master, naming the switch via `aria-describedby`; picking a colour sets `Custom`, `Follow
candle` reverts. `LAST_PRICE_LINE_WIDTHS` (`data/price-scale-options.ts`) feeds both the dialog
and `createPriceScaleAppearance`'s clamp, so a bad persisted width falls back to 1 instead of
reaching `ctx.lineWidth` and erasing the line.

`ChartSettingsState.showCurrentPriceLine` is the all-pane master; pane switches refine it, and
with it off the dependent controls keep their saved state but disable with an explanation. "More
settings…" opens this tab for signed-out users while the top Settings entry stays gated; the
tab is presentation-only and must not expose account data or tools.

`Countdown to bar close` defaults off. `createSavedPaneSnapshot` persists the whole appearance,
so old layouts carry `showCountdown: true`; `stripLegacySavedCountdownPreference` deletes
`showCountdown` from saved panes once, as step v1 of `migrateStoredChartLayouts`, keyed on
`procharting.chartLayouts.schemaVersion` (legacy `procharting.migrations.countdownDefaultOff`
= `done` counts as v1). Account layouts merge into the same localStorage store, so it covers
them; a later re-enable persists.

## Pane stack controls

Each cell keys its stack by row id: `price`, or the oscillator's `ActiveIndicator` id. Visual
order comes from the oscillator list plus a transient price insertion index; hidden oscillators
keep their slot. Rows and dividers use CSS `order`; `orderPaneStackSizes`
(`app/procharts/lib/paneStackSizes.ts`, called from `chart-stage.tsx`) applies an order only for
the exact id set. Crossing indicators
reorders indicators; crossing the price row changes only its index.

- `components/pane-controls.tsx`: move (by visual position), delete, collapse (32px header),
  maximize (one row, other tracks and gaps zeroed). The price row has no Delete or Collapse. The
  time axis follows the maximized or last expanded row; divider drags use adjacent row ids.
- Bottom navigation, its 72px hover trigger and the price-scale entry offset by the collapsed
  tail below them, or the trigger blocks Restore's `:hover`. Maximized Restore uses
  `--text-strong` behind a `--surface-0` glyph.
- Saved panes store `paneStackPercents` (`[pricePercent, oscillator0, …]`) and `paneStackState`
  (price-row index, collapsed rows, maximized row) by position, because `restoreSavedChartLayout`
  regenerates indicator ids while order survives. `paneStackSizesFromPercents` and
  `restoreSavedPaneStackState` (`lib/paneStackSizes.ts`) map them back onto live row ids;
  `createSavedPaneStackState`/`restoreSavedPaneStackState` drop invalid and surplus indexes,
  collapse duplicates and let maximize beat collapse, so a pane whose indicator count changed
  keeps the state that still lines up. Local layout schema v2 added `paneStackState`; a snapshot
  without it restores price-first, expanded and non-maximized without a rewrite.
- Divider drags, collapse/maximize and price-row moves save through the divider-resize post-render
  commit token plus effect, not stale handler closures, so the layout writer sees committed state;
  applying a template clears and commits.
- Double-click toggles maximize, Command-double-click collapse; control clicks, drawing/eraser/
  zoom tools, drawing hits and replay picks suppress them. Collapse/maximize close drawing
  selection/editor/drag UI without deleting drawings; deleting an indicator still removes its
  drawings. Hidden or collapsed canvases are skipped by the animation loop, stale bounds are
  dropped, and legends show only for expanded visible rows.

## Time-axis labels

`chart-workspace.tsx` builds ticks for the main canvas or the last indicator pane's bottom axis.
`getTimelineTickEmphasis` (`features/chart/lib/time-format.ts`, in the chart time zone) marks
`year` (a year step, or a month-step tick in January) and `month` (a tick showing a calendar
date on the 1st; a weekly step whose ticks skip the 1st gets none). Emphasised ticks render
brighter and semibold; emphasis does not change tick selection or spacing.

## Ratio expressions

Symbol search accepts two-leg ratios (`BINANCE:ETHUSDT/BINANCE:SOLUSDT`, `BTC/AAPL`) through an
app-local synthetic path in `chart-workspace.tsx` and `app/procharts/lib/symbolExpressions.ts`
(`parseSymbolExpression`, `buildRatioCandles`).

- Legs load through the same-origin candle routes. `BINANCE:` maps to Binance spot; internal
  prefixes for Bybit, Binance futures, Binance COIN-M and Bybit futures/inverse are kept;
  indexes are `INDEX:^GSPC` or `^GSPC`. Stock exchange prefixes (`STOCK_EXCHANGES`, such as
  `NASDAQ:`, `NYSE:`, `AMEX:`, `OTC:`) become `STOCK:` symbols. A bare leg is checked in order:
  quoted crypto pair, then `COMMON_CRYPTO_ASSETS` (becomes `<X>USDT`), then
  `STOCK_SYMBOL_PATTERN` (1-5 letters, optional `.X` class: `MU`, `F`, `BRK.B` become `STOCK:`);
  anything else is treated as a Binance symbol.
- Candles use matching-field ratios (`open/open` … `close/close`) normalized into a valid range,
  never cross-extremes; volume is zero; the numerator's timestamp is kept.
- Crypto-only legs intersect timestamps. With a Yahoo leg, daily+ bars align by UTC date and
  intraday bars take the latest denominator bar within one step at or before each numerator bar
  (`:30` stock matches `:00` crypto; weekend gaps stay gaps).
- Panes use the internal `expression` venue, so quote, asset-details, WebSocket and backfill
  paths skip them. With no transport, they fetch a `requireConfirmation` batch when a stock leg
  was served cache-first.

## Chart alerts

Client-resident and versioned, mounted in `chart-workspace.tsx`. Header, watchlist menu and
Alerts widget open the lazily loaded `ChartAlertDialog` (`chart-alert-dialog.tsx`), which owns
draft typing so edits do not repaint the workspace. `WidgetbarAlertsPage` shows Alerts and Log
and delegates mutations to the runtime.

- `features/chart/lib/chart-alerts.ts`: the pure domain boundary (lifecycle and delivery live in
  `use-chart-alerts.ts`). v1 schemas, strict bounded parsing, formatting, and the comparison,
  crossing, channel and movement operators. `resolveChartAlertPlaceholders` replaces only the
  documented message tokens (`{{ticker}}`, `{{close}}`, …) in one pass and leaves unknown tokens
  untouched. Conditions AND together (max `CHART_ALERT_MAX_CONDITIONS` 10). Once-only alerts
  stop after one trigger; repeating ones fire at most once a minute while true. Expiry and weekly
  schedules use local browser time.
- `features/chart/lib/use-chart-alerts.ts`: key `procharting.chart-alerts:v1:user:<encoded id>`,
  max 100 alerts and 500 log entries, payload capped at 1,000,000 characters (old logs trimmed;
  an over-limit definition set is rejected). Writes are synchronous before success is shown;
  storage failures keep prior state and surface an error. An account change clears the runtime
  first, so nothing crosses accounts.
- Tabs sync via the `storage` event, re-reading localStorage instead of trusting `newValue`.
  Every tab evaluates what it has loaded, so an alert whose symbol is open only in another tab is
  not stranded. Each read-evaluate-or-mutate-write runs in `withStorageTransaction`: an
  account-scoped Web Lock (`…:transaction:<id>`), else a localStorage lease
  (`…:transaction:<id>:lease`) written, confirmed after 50ms, expiring after 5s, and rechecked
  before each write. User mutations (create, edit, pause/resume, delete, clear) go through the
  same transaction; never write the alerts key outside it. Trigger state and logs persist before
  delivery, so no tab duplicates a delivery. Rapid renders coalesce behind one pending
  evaluation that reads the newest snapshot.
- `ChartWorkspace` passes memoized snapshots of candles and indicator series it already computes;
  duplicate panes merge. Alertable sources are price, volume, visible indicator lines and plotted
  histograms. Source ids are stable (definition + value label + line index), so a
  restore recovers the source and an input change marks the alert unmonitored. Prior frame =
  last observed live values (keeps intrabar crossing direction); a new source seeds
  prior = current. No extra socket, poll or indicator recomputation.
- Alerts run only while the chart is open with the source loaded (`Not monitored` otherwise).
  Replay supplies no snapshots, so it fires no alerts; monitoring restarts from a fresh baseline.
  Truth flips stay in refs; only triggers and mutations persist.
- Delivery: toast (bounded FIFO), Log, browser notifications, WebAudio sound, best-effort HTTPS
  webhooks without credentials or referrer (the editor warns about CORS). Notification and sound
  are accepted only once granted, both requested in the save gesture before awaiting. Email is
  shown as unavailable: it needs a durable server-side worker that does not exist.

Tests: `tests/chart-alerts.test.mts`, `tests/e2e/chart-alerts.spec.ts`.
