# Chart canvas, drawings and render contracts

How `ChartWorkspace` is split, the render-loop and dismiss contracts every chart component must
respect, and the drawing system. Paths are relative to `app/procharts/features/chart/`, except
`tests/` and `scripts/` (under `app/procharts/`) and `design/` (repository root).

## ChartWorkspace decomposition

`components/chart-workspace.tsx` is the largest module; layouts, venue routing, timeframes, candle
and account-event transport, market types and price-series painters (`lib/painters/`) live under
`lib/`, `services/` and `types/`, so a painter never imports a component module.
`types/rendering.ts` owns the chart-frame vocabulary. Painter helpers: `lib/price-scale.ts`
(price-to-y, scale modes), `lib/price-format.ts`, `lib/number-format.ts`, `lib/plot-geometry.ts`,
`lib/color.ts`, `lib/time-format.ts` (axis labels date-only on `1d`/`1w`/`1M`) and `lib/math.ts`
(the mandatory `minOf`/`maxOf` loop helpers). `components/chart-stage.tsx` composes the layout grid,
pane rows and `ChartPane` (`components/chart-pane.tsx`); its only state is the transient context
menu, and it is not memoized because its closures give no useful shallow-compare bailout. Indicator
Editor and Strategy Lab lazy imports sit with their render sites, guards outside, so the chunks load
on first open.

Canvas-affecting state stays on the `ChartWorkspaceContent` fiber. Two hooks it calls group state
without moving ownership: `lib/use-price-scale-settings-menu-controller.ts` (price-scale settings
menu) and `lib/use-widgetbar-resize-controller.ts` (widget-bar sizes:
[chart-widget-bar.md](chart-widget-bar.md#shell-rail-and-persisted-chrome)). Symbol search, replay
and watchlist quote/detail state stay in the workspace: each shares writers or lifecycles with other
paths, so none is a cohesive controller.

## Chart memory

- Changing the grid updates the layout ID and pane list in the same event. Delaying the
  pane update until an effect lets resize, touch and wheel callbacks keep the old candles.
  Quiet-poll counters follow each pane's current symbol and timeframe.
- After React commits the indicator canvases, the workspace drops bounds for removed rows.
  The legend removes its settings button reference when the button unmounts.
- Each workspace shares one drawing image cache across its price and indicator surfaces.
  After the last surface paints, it removes every image unused in that frame. Loading a
  bitmap schedules a repaint. Undo can reload the source from drawing history.
- Asset details keep the 32 most recently loaded symbols. The separate earnings cache
  protects active stock panes. See [earnings markers](chart-controls.md).

## Chart Render Loop Contract

`ChartWorkspace` owns one `requestAnimationFrame` loop, the only caller of `drawChart` and
`drawIndicatorPaneCanvas`. It repaints only when `chartDirtyRef` is set, because repainting every
pane on every frame kept a CPU core busy on an idle chart. Anything that changes the canvas must
mark it dirty by one of three routes:

1. **A render of `ChartWorkspaceContent`.** The body sets the flag unconditionally, which is why
   replay steps, live bars and indicator recomputes repaint without being effect dependencies.
2. **A pointer move.** `updatePaneHoverAtPoint` and its indicator-pane twin write
   `paneHoverStatesRef` without rendering and call `markChartDirty()`. The crosshair follows every
   move; `requestLegendRender()` re-renders React only when the hovered bar changes. Do not collapse
   these two cadences.
3. **Wall-clock drift.** "Countdown to bar close" is painted from `Date.now()`; the loop ticks it
   only while a visible pane enables it.

Nothing else repaints. A feature animating from a timer or stream without touching workspace state
must call `markChartDirty()` itself (the line probe does). Custom hooks may hold state only when
called directly in `ChartWorkspaceContent`, and the zustand store `state/chart-workspace-store.ts`
is subscribed only there, so their setters take route 1. Render-affecting state moved into
`ChartStage` or any child breaks route 1: the child re-renders alone and the canvas silently does
not repaint. Lift it, or call `markChartDirty()`. This is why the rail items, text editor, content
dialog and toolbar below own no state.

One gate sits on top of the flag: while the Financials view covers the panes
(`workspaceViewRef.current === 'financials'`), the loop paints nothing and leaves the flag set.
Closing the view sets it again, so the first frame after Back paints whatever changed underneath,
including a resize while the panes were hidden. The panes keep their size the whole time:
they are `visibility: hidden`, never `display: none`
([chart-workspace.md](chart-workspace.md#financials-view-workspace-side)).

## Dismiss Layer Contract

"Click outside or press Escape to close" is one shared stack in
`app/procharts/lib/useDismissLayer.ts`, not per-surface `document` listeners. Layers register with a
priority: `base` (the workspace Escape sweep), `popup` (the default; menus and flyouts) or `modal`
(dialogs). **Escape is routed** only to the highest registered priority, so two open popups both
close but an open popup keeps the base sweep from disarming the tool or deselecting the drawing;
modals need no `stopImmediatePropagation()`. **Outside-pointer is broadcast** to every layer on
purpose; handlers scope themselves to their container. Handlers live in a ref, so a new closure per
render does not re-register mid-keypress. `tests/e2e/dismiss-layer.spec.ts` pins both halves.

A menu gives Escape no handler of its own. One that closes the menu unregisters its layer before
the key reaches `document` (React flushes the discrete update in between), so the stack hands the
key to the base sweep, which disarms the drawing tool. Every other key stops in the menu's own
`onKeyDown`: React handles a portal's events at its container (`.chart-terminal`), so
`stopPropagation()` there keeps them from the workspace's `document` hotkeys (E arms a drawing
tool, Delete removes the selected drawing, Ctrl/Cmd+Z undoes). The session menu, the price-scale
menu and the chart context menu follow this; a flyout portalled beside its menu rather than inside
its React tree (Chart template) needs the rule again. A flyout that closes only itself (the
price-scale Labels and Lines) handles its Escape and stops it. `extended-hours.spec.ts` and
`chart-context-menu.spec.ts` pin it with a drawing tool armed.

Wheel zoom is a native `{ passive: false }` listener because React's root wheel and touch listeners
are passive, so `preventDefault()` in `onWheel` is a no-op. Touch panning stays on those React
handlers, never calls `preventDefault()` and relies on `touch-action: none`.

## Drawing tools, rail and menus

`types/drawing-tools.ts` owns `DrawingToolId`, the union keying every drawing path.
`data/drawing-tool-catalog.tsx` is pure data plus inline SVG, so menu components avoid an import
cycle into `ChartWorkspace`. `scripts/gen-emoji-data.mjs` and `scripts/gen-icon-data.mjs` split
glyph data into synchronous `data/emoji-data.ts`/`data/icon-data.ts`, which `text-drawing-model.ts`
needs to paint a saved emoji or icon before the picker opens, and picker-only
`data/*-picker-data.ts`, loaded on first open outside `/page` initial JavaScript.

`components/drawing-tool-rail.tsx` is the left rail; its tool-family predicates come from
`ChartWorkspace` as props. `components/drawing-tool-menu-items.tsx` holds stateless leaf items, none
memoized (memoizing `EmojiGlyphCell` saved about 3%, below the 5ms/10% threshold).
`components/icon-tool-menu.tsx` is the Icons flyout, one literal `next/dynamic` import rendered only
while open; the parent owns all picker state and only the menu imports the picker modules.

## Drawing model, text drawings and content tools

`types/drawings.ts` owns `ChartDrawing`; `getTextDrawingRenderModel` (`lib/text-drawing-model.ts`)
is the one text-family layout read by both painter and inline editor.
`components/drawing-text-editor.tsx` is the stateless `<textarea>` every pane renders; committing an
empty Text drawing deletes it, as in TradingView. `components/content-tool-dialog.tsx` serves image,
post and idea, the only tools that cannot place from a click; its draft, validation and handlers
stay in `ChartWorkspace` because each keystroke must render the workspace.

Coverage gap: e2e only places Trendline, Trend-based fib extension, Highlighter, Rectangle, Fixed
range volume profile, Parallel channel, Regression trend and Info line. To verify text changes,
place one via "Text and notes", assert a non-trivial editor box and that the committed text raises
the plot's non-background pixel count. Content-dialog changes need a probe.

## TradingView-parity drawing models

Pinned by `tests/drawing-tv-parity.test.mts` and `tests/e2e/drawing-tv-parity.spec.ts`.

- **Parallel channel** (`lib/parallel-channel.ts`, `lib/drawing-geometry.ts`): placement and handle
  drags move the third anchor to the first one's time. Width, a vertical offset in price-scale space
  measured at the third point's x, keeps rails straight on log and percent scales and keeps saved
  off-time channels intact. A corner handle moves its side's pair and keeps the width; a midpoint
  moves only that rail; a Coordinates edit of #1's bar carries the width point.
- **Regression trend** (`lib/drawing-analytics.ts`): two anchors stored as whole bars (time = bar
  open, so a newer intraday bar cannot take one over), never past the last bar, never both on one
  bar; a body drag keeps its span, an unmoved end keeps its time outside loaded history. OLS of
  closes, bands at ±2 sample standard deviations of residuals, Pearson's R as unrounded |r|,
  recomputed from candles on every paint and hit test (stored prices feed only Coordinates and the
  axis). Price pane only: three-anchor saves load as two, indicator-pane saves move there.
- **Stats card** (`lib/drawing-stats.ts`): the info line's label, also used by trend lines with
  stats on; painter and hit test share its layout, so clicking the card grabs the line. Position
  `center` exists only for these two tools; older info lines saved as `right` load as `center`.
  Colours: `--chart-drawing-stats-*` (`design/tokens.css`, DESIGN.md "Drawing stats card").
- **Shared look, every tool** (`lib/painters/drawings.ts`): anchor handles are TradingView's ring,
  `DRAWING_HANDLE_RADIUS` 5 with a 2px stroke (12px across); the probe dot (2.25) and the
  regression trend's minor rings (3.5) are fixed sizes, not derived from it. A selected line is as
  wide as an idle one. Every line end is one open V, `drawDrawingArrowEnd` with
  `getOpenArrowHeadWings` (`lib/drawing-geometry.ts`).
- **Hover handles**: `PaneHoverState.hoveredDrawingId` is the unlocked drawing the hit test found
  under the pointer (null during a drag and while a tool is armed), set by both hover updaters in
  `components/chart-workspace.tsx` and passed to `paintDrawingsOnSurface`. The painter keeps one
  per-drawing flag, so a hovered drawing gets its handles and nothing else selected-only.

## Drawing persistence and scoping

Drawings are browser-local, not saved-layout state: `components/chart-workspace.tsx` stores a plain
`ChartDrawing[]` (no version envelope, so old clients keep reading it) under `procharting.drawings`,
autosaves after a short debounce and flushes on refresh/`pagehide`. Saved layouts never write or
apply drawings; a legacy `drawings` snapshot in old layout JSON migrates only when
`procharting.drawings` does not exist, so deleted drawings are not resurrected.

Saves reconcile against a fresh read (`lib/drawing-storage.ts`), applying only the workspace's own
changes since its last acknowledged snapshot. Deletion beats an edit of the same drawing; unrelated
additions and edits survive; a saved deletion can be undone; only an edit in this tab
(`hasLocalDrawingEdits`) writes the array, and that write also cleans it up; failed reads or writes
do not advance the baseline. `procharting.drawings.deletedIds.v1` journals deleted IDs,
because a baseline cannot tell an old client's resurrected record from a new addition after reload.

- Deletions (local or observed remote) hit the journal before the array write or baseline advance.
  Hydration, migration and every merge exclude journaled IDs, which never expire, even if an older
  client rewrites the array.
- Sync reads journal then array; writes new markers, then the array, then clears markers for
  explicit restores; storage-event reconciliation only adds markers until the array can be saved.
  Undo/redo marks restored IDs and keeps that intent until both writes succeed, including after a
  deletion whose journal write succeeded but array write failed.
- A `storage` event on either key reconciles other tabs with pending local edits, as do refresh,
  `pagehide` and back/forward-cache returns, reading current values, not event payloads; external
  changes deselect deleted drawings and clear whole-collection undo history, so an unrelated undo
  cannot restore another tab's deletion.
- Until that edit the array may hold an older format, a deleted drawing (the journal hides it), one
  without an id or one stored twice. A drawing without an id gets the id every version gives it, from
  kind, date and position; its content id finds it again when the position changes, and a deletion
  journals both. A known drawing keeps its id when a new one is in its old position, and a position
  marker hides nothing else once its id is known for a drawing. The content id ignores the order of
  the fields; the one in the stored order counts too, as earlier versions saved it, so copies in
  different orders are matched together, except one that is known by an id of its own. Only drawings
  without an id are matched that way.
- A symbol and anchor times worked out for a drawing that lacks them go to
  `procharting.drawings.metadata.v1`, never to the array without an edit. The first saved answer
  counts in every tab. Times come only from the drawing's own symbol and hold while the anchor is at
  the `logicalIndex` they were worked out for.
- A deletion marker or metadata that could not be written is kept and written with the next save.
  Metadata that cannot be read counts as missing, per field, and never blocks saving the array.
- Legacy layout drawings are imported by the same rules, and only while no array exists. Until the
  import is saved it is no edit: an array from another tab, an empty one too, replaces it.
- Limits: old clients must refresh to honour the journal; deletions overwritten before an updated
  client saw them are lost; `localStorage` has no cross-writer transaction. A save that lands between
  another tab's read and its write is lost, and this holds for the array and the journal: of two
  drawings added in two tabs at that moment one goes, and a chart that only journals a deletion it
  has seen can drop a deletion another tab journals just then, so that an old array brings that
  drawing back.
- Guards: `tests/drawing-storage.test.mts`, `tests/e2e/drawing-persistence.spec.ts`.

### Stacking order across tabs

The array runs from back to front. `orderMergedDrawings` starts from the order another tab saved and
places only what this tab added or moved, each symbol and pane on its own: at the front above
everything this tab knew, at the back below it, otherwise right above the drawing it was put on (a
clone on its source). What was moved is read from the whole list: a drawing only ever goes to its
front or back, so the unmoved ones are the longest run in the old order. An Undo compares with the
order from before the deletion. Drawings that show on every symbol have one order, and each symbol is
ordered around them on its own. A unit test checks thousands of random edits in two tabs.

**Symbol scoping.** Each drawing stores its pane's `symbol` at creation;
`shouldRenderDrawingForSymbol()` gates rendering, hit-testing, the object tree and pane counts
against each pane's own symbol, and switching symbol clears the selected and pending drawing.
`syncGlobally` ("Show on all symbols", default off) shows a drawing on every symbol at raw prices.
One storage key, not one per symbol, because the debounced autosave picks its destination at flush
time and would misfile writes made just before a symbol change. Drawings without `symbol` are
wildcards, stamped lazily once their pane has candles (hydration runs before layout and `?symbol=`
restore); the empty-symbol test is self-limiting, so there is no migration flag.

**Anchors across timeframes** (`lib/drawing-anchors.ts`) store price and market time, not the
creating timeframe, remapped to the active timeframe's index; legacy index-only anchors upgrade once
candles load. Outside loaded data they extrapolate at the effective bar spacing (closed sessions are
not index slots), shared both ways so drag and duplicate round-trips are exact. Guard:
`tests/e2e/drawing-timeframe-anchors.spec.ts`. Gotcha: stock `4h`/`8h`/`12h` come from Alpaca SIP
30Min bars; when served from the Yahoo 60m fallback they miss extreme ticks, so a `1d`-high line can
sit about a point off.

**Magnet mode** (`procharting.drawingMagnetMode`) snaps anchors to visible OHLC: Weak only near
bars, Strong to the nearest value. Holding Ctrl/Cmd toggles it (off becomes weak, on becomes off).

## Pane overlays and hit-testing

`components/pane-overlays.tsx` sits over one pane's canvas (legends, selected-drawing toolbar, text
editor, rail zoom marquee, loading/error/empty states). Coverage: `stock-symbols.spec.ts` (OHLC
legend), `indicator-pane-sizes.spec.ts` (toolbar), `loading-states.spec.ts` and
`deep-link-symbol.spec.ts` (state panels); the marquee has no spec.

**Nothing layered over a pane canvas may be hit-testable.** Crosshair, legend readout, drawing hit
tests and scale drags derive from the canvas's own `mousemove`, and an invisible overlay deletes
them inside its box. The band that reveals the zoom/scroll cluster is `pointer-events: none`;
`ChartPane` hit-tests its rect from a bubbled `mousemove`.

The legends follow the same rule (`app/globals.css`): `.instrument-legend-overlay` and
`.indicator-legend-overlay` are `pointer-events: none`, and only their content takes the pointer:
`.instrument-legend-line` (sized to its text by `align-self: flex-start`), each
`.indicator-legend-row` and `.indicator-legend-toggle-host`. The strip beside the logo, the space
right of a short row and the gaps between rows reach the canvas. While a canvas in the pane stack
has a non-empty `data-active-drawing-tool`, a `:has()` rule turns the legends fully click-through,
so a point can be placed on the OHLC text too. `ChartPane`'s capture-phase `pointerdown` calls
`setPointerCapture` for a left mouse press on a `canvas.chart-canvas`: the canvas ends every drag on
`mouseleave`, and without capture a pan, an anchor drag or a scale drag stopped at the first element
above the canvas. Touch and pen are not captured. Coverage:
`chart-legend-pointer-pass-through.spec.ts`. A wheel over a legend row zooms the chart (the pane
stack's own non-passive wheel listener), so an overflowing price stack is not wheel-scrolled.

Oscillator panes are stacked canvases sharing `paneHoverStatesRef`: the vertical crosshair is synced
across the stack, horizontal guides stay on the hovered canvas. The grid gutter track between panes
in `.chart-pane-stack` (`--chart-pane-gap-height`) doubles as the resize handle. Pane legends and
the indicator settings dialog are in [chart-controls.md](chart-controls.md#pane-legends) and
[chart-controls.md](chart-controls.md#indicator-settings-dialog).

## Default view range and zoom limits

Initial load, symbol/timeframe change and Reset share `planDefaultViewRange` (`lib/bar-density.ts`,
[chart-data-loading.md](chart-data-loading.md)). `MAX_VISIBLE_BARS` (50,000) caps the visible range,
and loaded history is capped at that minus the right offset. Panning room past the last bar is
`max(120, 25% of loaded bars)`, at most 10,000 slots. `MIN_PLOT_BAR_SPACING_PX` (0.5) caps zoom-out.
A leftward-pan backfill shifts the range so visible dates do not jump. Saved custom ranges and
manual zoom/pan are independent of default/reset behaviour.

## Selected-drawing toolbar

`components/selected-drawing-toolbar.tsx` holds the quick row, its popovers and the settings dialog.
Option catalogs and toolbar-only predicates are private to it; predicates with other callers come
down as props. Line thickness is the deliberate exception: its controls import their helpers from
`lib/drawing-tools.ts`, which also gate the persisted-drawing clamp, so the two cannot drift:
freehand strokes go to 24px, everything else to 6px, and tools that never read `lineWidth` show no
control. Pickers fold the drawing's own width into the presets so an off-preset value still selects.

Test gotchas: only the `more` and `templates` popovers are `role="menu"`; others are `role="group"`
named `Drawing <id> menu`. `Visual order` and `Visibility on intervals` under `more` are
hover-revealed submenus, so clicking their rows directly fails as not visible. Delete is `disabled`
while locked; "Unlock drawing to delete it" is the keyboard path's message. Covered:
`indicator-pane-sizes.spec.ts` (mount and dismissal) and `drawing-thickness.spec.ts` (stroke
widths); other controls need a probe.

## Hovered-line value probe

Hovering a drawing or indicator line (plot, connector, guide) on any pane shows a dot in the hovered
candle's column and a chip with its value (`lib/line-probe.ts`, `lib/painters/line-probe.ts`). Spec:
`design/DESIGN.md` "Hovered-line value probe"; unit tests `tests/line-probe.test.mts`.

- Not probed: vertical segments, histogram/column/dot/cross styles, and circle, ellipse, arc and
  curve (two heights per column). Guide lines are probed on indicator sub-panes only.
- Drawing segments come from `paintDrawingsOnSurface` (`collectProbeSegments`), because
  `getDrawingRenderedSegments` deliberately omits fib levels, pattern legs and shapes.
- Computed at paint time from `paneHoverStatesRef`, never stored; suppressed while a tool is armed,
  during drags and off the plot. The price pane converts through the active scale so log, percent
  and indexed values match the axis. The fade-in calls `markChartDirty` while in flight.
