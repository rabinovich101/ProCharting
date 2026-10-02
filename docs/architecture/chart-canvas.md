# Chart canvas, drawings and render contracts

How `ChartWorkspace` is split into modules, the render-loop and dismiss contracts every chart
component must respect, and the drawing system: tools, rail, model, persistence, pane overlays,
the selected-drawing toolbar and the hovered-line value probe. Paths are relative to
`app/procharts/features/chart/`, except `tests/`, `scripts/` and `app/globals.css` (under
`app/procharts/`) and `design/` (repository root).

## ChartWorkspace decomposition

`components/chart-workspace.tsx` stays the largest module, but layout definitions, venue routing,
timeframes, candle transport, market types, account-event transport and every price-series
painter (`lib/painters/`) live under `lib/`, `services/` and `types/`, so a painter can name its
parameter types and call helpers without importing a component module.

- `types/rendering.ts`: chart-frame vocabulary (`Palette`, `ViewRange`, `PriceRange`, price-scale
  mode/position/appearance, canvas and pane areas, `ChartInteractionBounds`, `PaneHoverState`,
  `IndicatorLegendValue`, `RailZoomMarquee`,
  `DrawingDragMode`/`DrawingHitTarget`/`DrawingHoverTarget`).
- `lib/canvas-text.ts`: font-stack resolution (`getUiFontStack` caches `--font-ui` at module
  scope) and text fitting. `lib/math.ts`: `clamp` and the mandatory `minOf`/`maxOf` loop helpers.
  `lib/color.ts`: `colorToInputValue`, `hexToRgba`.
- `lib/price-scale.ts` (price-to-y, scale modes), `lib/price-format.ts` (decimal learning,
  formatting), `lib/number-format.ts` (`formatCompact`), `lib/plot-geometry.ts`
  (`clipToPlotArea`, `isVerticalPlotStrokeVisible`).
- `lib/price-axis.ts`: axis widths and metrics, non-overlap `layoutPriceAxisLabels`,
  `createPriceTicks` (shared with oscillator scales), price-scale text colour/weight constants.
- `lib/time-format.ts`: `formatCountdown`, `formatReplayBadgeDate`, `formatAxisTimeLabel`
  (date-only on `1d`/`1w`/`1M`).

`components/chart-stage.tsx` (`ChartStage`) is a module-level component composing the layout
grid, pane-stack rows, `ChartPane` (`chart-pane.tsx`), `PaneControls` (`pane-controls.tsx`),
price-scale menu portals, drawing rail, widget bar, replay toolbar and the replay/editor/Strategy
Lab tail. Its only state is the transient chart context menu (`chartContextMenu`). Its generic
`TPane extends ChartStagePane` exposes only the pane fields it reads while keeping the concrete
type `getCanvasCursor` needs. Section helpers arrive as render props. It is not memoized: its
closures give no useful shallow-compare bailout. The Indicator Editor and Strategy Lab
`next/dynamic` declarations sit with their render sites, guards outside the lazy components, so
the chunks load on first open. `CHART_NAVIGATION_ZOOM_FACTOR`, `PRICE_SCALE_LABEL_OPTIONS` and
`PRICE_SCALE_LINE_OPTIONS` are private to `chart-stage.tsx`; only the price-scale mode catalog is
shared, in `data/price-scale-options.ts`, because the stage menu and the parent's persistence
validator both read it.

State that affects the canvas stays on the `ChartWorkspaceContent` fiber (`ChartPaneState` is
private to `chart-workspace.tsx`); a child may hold only transient DOM state such as
`ChartStage`'s context menu. Two hooks called directly by `ChartWorkspaceContent` group state
without moving ownership:

- `lib/use-price-scale-settings-menu-controller.ts`: the price-scale settings menu's four states,
  DOM refs, keyboard/open/close handlers, popup dismiss registration and positioning effects.
- `lib/use-widgetbar-resize-controller.ts`: `widgetbarWidth`, `watchlistSplit`,
  `watchlistResizingColumn`, `widgetbarPagesRef` and the width, split and column drag handlers,
  with private setters; sizes, clamps and persistence are in
  [chart-widget-bar.md](chart-widget-bar.md#shell-rail-and-persisted-chrome).

Symbol search, replay and watchlist quote/detail state stay in `ChartWorkspaceContent`: each
shares writers or lifecycles with other paths, so none is a cohesive controller.

## Chart Render Loop Contract

`ChartWorkspace` owns one `requestAnimationFrame` loop, the only caller of `drawChart` and
`drawIndicatorPaneCanvas`. It repaints only when `chartDirtyRef` is set, because repainting every
pane on every frame kept a CPU core busy on an idle chart. Anything that changes the canvas must
mark it dirty by one of three routes:

1. **A render of `ChartWorkspaceContent`.** The body sets the flag unconditionally, which is why
   replay steps, live bars and indicator recomputes repaint without being effect dependencies.
2. **A pointer move.** `updatePaneHoverAtPoint` and its indicator-pane twin write
   `paneHoverStatesRef` without rendering and call `markChartDirty()`. The crosshair follows every
   move; `requestLegendRender()` re-renders React only when the hovered bar changes. Do not
   collapse these two cadences.
3. **Wall-clock drift.** "Countdown to bar close" is painted from `Date.now()`; the loop ticks it
   every `COUNTDOWN_FRAME_INTERVAL_MS` (250ms), only while a visible pane enables it.

Nothing else repaints. A feature animating from a timer or stream without touching workspace
state must call `markChartDirty()` itself (the line probe does). For component authors:

- Custom hooks may hold state only when called directly in `ChartWorkspaceContent`: their setters
  render the workspace and repaint through route 1, with no private repaint path. Render-affecting
  state moved into `ChartStage` or any child breaks route 1: the child re-renders alone and the
  canvas silently does not repaint. Lift it, or call `markChartDirty()`. This is why the rail
  items, text editor, content dialog and toolbar below own no state.
- The zustand store `state/chart-workspace-store.ts` (`activePaneIndex`, `chartStyle`,
  `cursorTool`, `widgetbarPage`) is subscribed only in `ChartWorkspaceContent`, so its setters
  also take route 1.

## Dismiss Layer Contract

"Click outside or press Escape to close" is one shared stack in
`app/procharts/lib/useDismissLayer.ts`, not per-surface `document` listeners. Layers register
with a priority (default `popup`): `base` (the workspace Escape sweep: closes menus and panels,
disarms the drawing tool, clears quick search), `popup` (menus and flyouts such as the legend
context menu) or `modal` (dialogs such as `IndicatorEditorDialog`).

**Escape is routed:** only layers at the highest registered priority receive it, so two open
popups both close but an open popup keeps the base sweep from disarming the tool or deselecting
the drawing. Modals need no `stopImmediatePropagation()`. **Outside-pointer is broadcast** to
every layer on purpose; handlers scope themselves to their container. Handlers live in a ref, so
a new closure per render does not re-register mid-keypress. `tests/e2e/dismiss-layer.spec.ts`
pins both halves.

Wheel zoom is a native `wheel` listener with `{ passive: false }`: React's root `wheel`,
`touchstart` and `touchmove` listeners are passive, so `preventDefault()` in `onWheel` is a no-op.
Touch panning stays on React handlers; it never calls `preventDefault()` and relies on
`touch-action: none`.

## Drawing-tool vocabulary and glyph data

`types/drawing-tools.ts` owns `DrawingToolId` (80-member union keying every drawing path),
`IconDrawingToolId`, `IconToolTab`, `DrawingMenuId` and the menu entry shapes.
`data/drawing-tool-catalog.tsx` is the static catalog: cursor labels, entries and icons,
`DRAWING_TOOL_LABELS`, the six `LINE`/`FIB`/`PATTERN`/`FORECAST`/`SHAPE`/`TEXT` menu entry arrays
with their icon maps, `ICON_TOOL_TABS`/`ICON_TOOL_ICONS`, and `DRAWING_TOOL_SHORTCUTS`. It is pure
data plus inline SVG, which lets menu components render entries without an import cycle into
`ChartWorkspace`.

`scripts/gen-emoji-data.mjs` and `scripts/gen-icon-data.mjs` generate both halves of a split:
synchronous `data/emoji-data.ts`/`data/icon-data.ts` and picker-only
`data/emoji-picker-data.ts`/`data/icon-picker-data.ts` (1,898 emojis, 76 icons, 30 stickers). The
synchronous half keeps the Twemoji URL helpers and full icon lookup because
`text-drawing-model.ts` must paint a saved emoji or `icon:<id>` before the picker has opened; the
picker half is a separate chunk loaded on first open, outside `/page` initial JavaScript.

## Drawing rail and menus

`components/drawing-tool-rail.tsx` (`DrawingToolRail`) is the left rail: cursor control and
flyout, seven tool-family group buttons with dropdowns, Measure, rail zoom in/out, magnet mode.
Each group button shows the active tool if it belongs to that family, else the family's last-used
tool, so picking a tool relabels its group. Loop bodies, the cursor click handler and the magnet
label/menu catalogs are module-local (no outside callers). The seven `is*DrawingTool` predicates
stay in `ChartWorkspace` and arrive as props; `isIconDrawingTool` keeps its
`kind is IconDrawingToolId` guard because `visibleIconTool` indexes `ICON_TOOL_ICONS`. The rail
never names `ChartPaneState`, `ViewRange` or `PriceRange`: `activePane`
(`{ candles: readonly unknown[] } | null`) and `railZoomHistory` (`readonly unknown[]`) are
structural stand-ins for the one field each it reads.

`components/drawing-tool-menu-items.tsx` holds the stateless leaf items (`EmojiGlyphCell`,
`DrawingMenuEntryItem`, `CursorMenuEntryItem` with its hover-revealed favourite star); clicks call
setters in `ChartWorkspace`. List keys sit on the component element at the call site. None is
wrapped in `React.memo`; memoizing `EmojiGlyphCell` gave about 3% script time, below the 5ms/10%
threshold.

`components/icon-tool-menu.tsx` (`IconToolMenu`) is the Icons flyout, loaded by one literal
`next/dynamic` import in `ChartWorkspace` and rendered only when
`activeDrawingMenu === 'icon-tools'`. The parent owns all picker state and effects and, for picker
initialization and reset, reads only the synchronous `DEFAULT_EMOJI_CATEGORY_ID`/
`DEFAULT_ICON_CATEGORY_ID` constants; the menu is the sole consumer of the picker-only modules.
Emojis and Icons show a category bar of scroll-to anchors over one continuous sectioned scroll;
Stickers has none. Emoji and sticker cells are Twemoji images; icon cells are inline SVG data URIs
tinted with the theme foreground.

## Drawing model, text drawings and content tools

`types/drawings.ts` owns `ChartDrawing`, `ChartDrawingAnchor`, `DrawingFibLevel`,
`DrawingPatternBar`, `DrawingStatsState`, `DrawingTextEditorState`, `ContentToolDialogState` and
their style, alert, stats and visibility unions.

`lib/text-drawing-model.ts` lays out the text family (text, note, callout, comment, signpost, pin,
price label, table, image/post/idea cards): `getTextDrawingRenderModel` returns the boxes,
polygons, text blocks, images and hit targets read by both the painter and the inline editor. Its
measuring canvas context is a module-scoped cache; only the entry point, table limits and four
card constants are exported.

`components/drawing-text-editor.tsx` is the `<textarea>` over a text drawing being edited. The
draft is `drawingTextEditor` in `ChartWorkspace`; the component returns `null` unless the editor
is open on its pane and surface, so the price pane and every indicator pane render it
unconditionally. Committing an empty Text drawing deletes it, as in TradingView.

`components/content-tool-dialog.tsx` serves image, post and idea, the only tools that cannot place
from a click. `handlePointerDown` stashes a `ContentToolDialogState` (kind, pane, optional
indicator surface, resolved anchor, click point); the dialog collects the payload, then
`placeContentDrawing` runs. Image is a file input (choosing the file submits), post validates an
x.com/twitter.com status URL, idea needs a non-empty title. Draft, validation and handlers
(`submitContentToolDialog`, `handleContentImageFile`) stay in `ChartWorkspace`: they read pane
states, magnet mode and the drawing factory, and each keystroke must render the workspace.

Coverage gap: e2e only places Trendline, Trend-based fib extension, Highlighter, Rectangle, Fixed
range volume profile, Parallel channel, Regression trend and Info line. To verify text changes,
place one via "Text and notes", assert a non-trivial editor box and that the committed text
raises the plot's non-background pixel count. Content-dialog changes need a probe.

## TradingView-parity drawing models

Pinned by `tests/drawing-tv-parity.test.mts` and `tests/e2e/drawing-tv-parity.spec.ts`.

- **Parallel channel**: three anchors, the third moved to the first one's time by
  `normalizeParallelChannelAnchors` (`lib/parallel-channel.ts`). Width is a vertical offset in
  price-scale space, so rails end at the base anchors' times and stay straight on log and percent
  scales. `getParallelChannelOffsetY` (`lib/drawing-geometry.ts`) measures it at the third
  point's x, so a channel whose third anchor is not at the first anchor's time keeps its rails.
  `getParallelChannelHandles` (also `lib/drawing-geometry.ts`) gives four corner circles and two
  rail-midpoint squares (drag modes `channel-upper-end`, `channel-upper-mid`, `channel-base-mid`).
  `dragParallelChannelHandle` (`lib/parallel-channel.ts`): a corner moves its side's pair and
  keeps the width; a midpoint moves only that rail. The workspace passes the surface scale
  (`getDrawingChannelScale`), falling back to price space where a log scale has no value.
  Extended levels each reach the pane edge; new channels get a dashed 1px midline; all four
  corners get price-axis labels; a Coordinates edit of #1's bar carries the width point.
- **Regression trend** (`computeRegressionTrend` in `lib/drawing-analytics.ts`): two anchors
  stored as whole bars (time = bar open, so a newer intraday bar cannot take an anchor over). Ends
  never pass the last bar, a body drag keeps its span, an unmoved end keeps its time outside
  loaded history, and two ends on one bar are refused (`fitRegressionTrendAnchors`). OLS of closes
  over the inclusive range, bands at ±2 sample standard deviations of residuals, Pearson's R shown
  as unrounded |r|. Painter and hit test (`getRegressionTrendHitModel`) recompute from candles
  each time; stored anchor prices are the fitted ends, for the Coordinates tab and axis only.
  Price pane only: three-anchor saves keep two anchors, and one saved on an indicator pane moves
  to the price pane.
- **Stats card** (`lib/drawing-stats.ts`): the info line's label, also used by trend lines with
  stats on. Three rows (price range/percent/ticks; bars/calendar span/distance; angle). Position
  `center` (12px right of the midpoint, on the side the segment does not cross) exists only for
  these two tools; older info lines saved as `right` load as `center`. `buildDrawingStatsRows` and
  `getDrawingStatsCardLayout` are shared by painter and hit test, so the card grabs the line.
  Colours: `--chart-drawing-stats-*` (`design/tokens.css`,
  `design/gallery/components/drawing-stats-card.html`).

## Drawing persistence and scoping

Drawings are browser-local, not saved-layout state. `components/chart-workspace.tsx` stores
`ChartDrawing[]` under `procharting.drawings`, hydrates on load, autosaves 250ms after a change
(reading the latest drawing ref) and flushes on refresh/`pagehide`. The value must stay a plain
`ChartDrawing[]` with no version envelope, so existing installs and old clients keep reading it;
deletion state lives in a separate key. Saved layouts never write or apply drawings; a legacy
`drawings` snapshot in old layout JSON migrates only when `procharting.drawings` does not exist,
so deleted drawings are not resurrected.

Saves reconcile against a fresh read via `lib/drawing-storage.ts`: each workspace keeps its last
acknowledged snapshot and applies only its own changes. Deletion beats an edit of the same
drawing; unrelated additions and edits survive; a saved deletion can be undone; clean tabs do not
rewrite; failed reads or writes do not advance the baseline.

`procharting.drawings.deletedIds.v1` journals deleted IDs, because a baseline cannot tell an old
client's resurrected record from a new addition after reload.

- Deletions (local or observed remote) hit the journal before the array write or baseline
  advance. Hydration, legacy migration and every merge exclude journaled IDs, even when an older
  client overwrites the whole array. IDs never expire.
- Sync reads journal then array; writes new markers, then the array, then clears markers for
  explicit restores. Storage-event reconciliation only adds markers until the array can be saved.
- Undo/redo marks restored IDs and keeps that intent until both writes succeed, including when a
  prior deletion's journal write succeeded but its array write failed.
- The `storage` event on either key reconciles other tabs with pending local edits, reading
  current values, not event payloads; refresh, `pagehide` and back/forward-cache returns do the
  same. External changes deselect deleted drawings and clear whole-collection undo history, so an
  unrelated undo cannot restore another tab's deletion.
- Limits: old clients must refresh to honour the journal; deletions overwritten before an updated
  client saw them are lost; `localStorage` gives no transaction across simultaneous writers.
- Guards: `tests/drawing-storage.test.mts`, `tests/e2e/drawing-persistence.spec.ts`.

**Symbol scoping.** Each drawing stores its pane's `symbol` at creation.
`shouldRenderDrawingForSymbol()` gates rendering, hit-testing, the object tree and pane counts
against each pane's own symbol; switching symbol hides drawings and clears `selectedDrawingId` and
`pendingDrawing`. `syncGlobally` ("Show on all symbols" in the ⋯ menu, default off) shows one
drawing on every symbol at its raw prices. One key is kept rather than one per symbol because the
debounced autosave picks its destination at flush time and would misfile writes within 250ms of a
symbol change. Drawings without `symbol` are wildcards, stamped lazily by the `[chartPanes]` effect
once `pane.candles.length` is set (hydration runs before layout and `?symbol=` restore); the
`symbol === ''` test is self-limiting, so there is no migration flag.

**Anchors across timeframes** (`lib/drawing-anchors.ts`). Anchors store price plus a market
timestamp, remapped to the active timeframe's index for render and hit test; legacy index-only
anchors upgrade once candles load. Inside loaded data the remap interpolates bar times; outside it
extrapolates at `getEffectiveBarSpacingMs` (trailing-window average), because closed sessions are
not index slots (a US equity `1d` bar advances about 34.8h). `getTimeAtVirtualIndex` and
`getLogicalIndexAtTime` share that rate so drag and duplicate round-trips are exact; 24/7 markets
get the nominal interval. The creating timeframe is not stored. Guard:
`tests/e2e/drawing-timeframe-anchors.spec.ts`. Gotcha: stock `4h`/`8h`/`12h` come from Alpaca SIP
regular-session 30Min bars; when served from the Yahoo 60m fallback they miss extreme ticks, so a
line on a `1d` high can sit about a point off.

**Magnet mode** (`procharting.drawingMagnetMode`, browser-local) snaps new or edited anchors to
visible OHLC before they enter the model: Weak only near bars (tolerance at least 18px), Strong to
the nearest value. Holding Ctrl/Cmd toggles it (off becomes weak, on becomes off).

## Pane overlays and hit-testing

`components/pane-overlays.tsx` sits over one pane's canvas: instrument and indicator legends and
their context menu, selected-drawing toolbar, text editor, rail zoom marquee, and loading, error
and empty states. Sub-surfaces arrive as `(paneIndex) => ReactNode` render props so only what a
pane needs is built; panes are read structurally (`{ loading, error, candles }`). Coverage:
`stock-symbols.spec.ts` (OHLC legend), `indicator-pane-sizes.spec.ts` (toolbar),
`loading-states.spec.ts` and `deep-link-symbol.spec.ts` (state panels). The marquee has no spec.

**Nothing layered over a pane canvas may be hit-testable.** The canvas alone sees the pointer;
crosshair, legend readout, drawing hit tests and scale drags derive from its `mousemove`, and an
invisible overlay deletes them inside its box. `.chart-navigation-controls-trigger`, the 72px band
revealing the zoom/scroll cluster, is `pointer-events: none`: `ChartPane` hit-tests its rect from a
bubbled `mousemove` and toggles `data-nav-controls="visible"` on `.chart-pane-stack` for the CSS
reveal. `getPaneTimeScaleBottomOffset` keeps the band off collapsed pane rows.

Oscillator panes are separate stacked canvases sharing `paneHoverStatesRef`: the vertical
crosshair is synced across the stack, horizontal guides stay on the hovered canvas. Panes are
separated by a grid gutter track in `.chart-pane-stack` (`--chart-pane-gap-height`) that doubles
as the resize handle.

Pane legends and the indicator settings dialog are in
[chart-controls.md](chart-controls.md#pane-legends) and
[chart-controls.md](chart-controls.md#indicator-settings-dialog).

## Default view range and zoom limits

Initial load, symbol/timeframe change and Reset share `createResetViewRange` →
`planDefaultViewRange` (`lib/bar-density.ts`: pinned bar spacing, 10-bar right margin); see
[chart-data-loading.md](chart-data-loading.md). `MAX_VISIBLE_BARS` (50,000) caps the visible
range, and loaded history is capped at that minus the right offset. Navigation future capacity is
`max(120, 25% of loaded bars)`, at most 10,000 slots. `MIN_PLOT_BAR_SPACING_PX` (0.5) caps
zoom-out. A backfill during leftward panning shifts the range so visible dates do not jump. Saved
custom ranges and manual zoom/pan are independent of default/reset behaviour.

## Selected-drawing toolbar

`components/selected-drawing-toolbar.tsx`: a quick row (drag handle, templates, colour, text,
width, style, settings, alert, lock, delete, more), one popover per menu id, and a settings dialog
with Style / Text / Coordinates / Visibility tabs. Private to the module: the fourteen option
catalogs (`DRAWING_COLOR_SWATCHES` through `DRAWING_VISIBILITY_GROUPS`),
`isFibExtendableDrawingTool`, and the nested render closures `renderToolbarPanel` and
`renderDrawingSettingsDialog`. Predicates with other callers come down as props.

Line thickness is the deliberate exception: the width flyout and Thickness row import
`supportsDrawingLineWidth`, `getMaxDrawingLineWidth` and `getDrawingLineWidthOptions` from
`lib/drawing-tools.ts`, which also gate the persisted-drawing clamp, so they cannot drift.
Freehand strokes go to 24px (highlighter default 20px), everything else to 6px; `bars-pattern`,
`ghost-feed` and both volume profiles never read `lineWidth` and show no control. Pickers fold the
drawing's own width into the presets so an off-preset value still selects.

Test gotchas: only the `more` and `templates` popovers are `role="menu"`; others are
`role="group"` named `Drawing <id> menu`. `Visual order` and `Visibility on intervals` under
`more` are hover-revealed submenus, so clicking their rows directly fails as not visible. Delete
is `disabled` while locked; "Unlock drawing to delete it" is the keyboard path's message. Covered:
`indicator-pane-sizes.spec.ts` (mount and dismissal as panes change) and
`drawing-thickness.spec.ts` (trend line, highlighter, rectangle stroke widths; no control on a
volume profile). Other controls need a probe.

## Hovered-line value probe

Hovering a line shows a dot on it in the hovered candle's column and a chip with its value there,
for drawings (lines, rays, channels, fib levels, pattern legs, straight shape edges) and indicator
plots, connectors and guide lines, on price and indicator panes. Spec: `design/DESIGN.md`
"Hovered-line value probe", `design/gallery/components/line-probe.html`; unit tests
`tests/line-probe.test.mts`.

- Geometry (`lib/line-probe.ts`): `getSegmentYAtX` (rejects vertical segments; clamps within
  `spanPadding` so a column just past an endpoint reads it), `probeLineSegments` (nearest within
  pointer tolerance), `collectIndicatorLineSegments` (two segments around a bar; honours
  `breakBefore` and nulls; skips histogram, column, dot and cross styles),
  `collectIndicatorSegmentLines` (`computed.segments` whole, e.g. divergence connectors),
  `collectIndicatorGuideLines` (`computed.guideLines` such as RSI 30/70 as full-width lines,
  indicator sub-panes only).
- Paint (`lib/painters/line-probe.ts`) borrows its colours from the palette: ring and chip
  `palette.canvasBottom`, ink `palette.textBright`, hairline the line colour (guide lines use
  `palette.text`; the probe never inherits line alpha). `LINE_PROBE_DOT_RADIUS` is
  `DRAWING_HANDLE_RADIUS / 2`, so the read-out stays quieter than a selected drawing's handle.
- Animation: over `LINE_PROBE_TRANSITION_MS` the mark fades in and the dot grows from 40% on an
  ease-out cubic. `getLineProbeProgress` keeps the clock in a ref keyed `paneIndex:indicatorId`
  (paint-time state, no React render). The clock starts when a dot appears after none and
  restarts only on a differently coloured line, so sliding along one line does not re-fade; a
  frame with no probe forgets it. It calls `markChartDirty` while in flight.
- Segment sources: `getDrawingRenderedSegments` (`lib/drawing-geometry.ts`) deliberately returns
  nothing for fib levels, pattern legs or shapes (shapes hit-test as areas), so the probe does not
  read it for them. `paintDrawingsOnSurface` (`lib/painters/drawings.ts`) returns the lines it
  painted when `collectProbeSegments` is set, reusing the painter's projection: fib levels and
  pattern legs from `getFibRenderModel`/`getPatternRenderModel`, regression lines from
  `getRegressionTrendScreenModel`, shape edges from `getShapeProbeOutline` (arrows, rectangles,
  triangle, polyline/path). Circle, ellipse, arc and curve are excluded: two heights per column.
- `ChartWorkspace` decides and reads: `getLineProbePointer` suppresses it while a tool is armed,
  during drawing or chart drags, and off the plot; `getLineProbeColumnIndex` uses the crosshair's
  snap, including columns past the last candle. It paints inside the plot clip after drawings. The
  price pane converts y with `chartYToPrice` + `scaleValueToPrice` and `formatPriceForScale` so
  log, percent and indexed scales match the axis; sub-panes invert their `valueToY`. It is computed
  at paint time from `paneHoverStatesRef`, never stored, so it matches that frame's geometry.
