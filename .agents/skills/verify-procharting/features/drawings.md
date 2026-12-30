# Chart drawings: parallel channel, regression trend, info line, path

Users place the three line tools from the left rail's line-tools menu, and the path from the
shapes menu, and expect them to look and behave as they do on TradingView. Ground truth is TradingView itself; the numbers
below come from its recordings (AVGO 1D, 2026-09-23) and the defaults its site ships.

## Sub-features

- `drawing-parallel-channel`: three clicks; the width is a vertical offset, so both rails end at
  the base anchors' times; the third point is stored at the first point's time; six handles
  (four corner circles, two rounded-square rail midpoints); dashed midline on by default.
- `drawing-parallel-channel-drag`: a corner moves its side's pair and keeps the width; a rail
  midpoint moves only that rail so it passes through the pointer (`ns-resize` cursor).
- `drawing-regression-trend`: two clicks on bars; least squares of the closes between them,
  bands at ±2 sample standard deviations, blue upper and red lower fills, red dashed base line,
  Pearson's R printed unrounded under the start. Price pane only.
- `drawing-info-line`: an always-visible stats card, `Δ (Δ%), ticks` / `N bars (span),
  distance: P px` / `angle°`, 12px right of the midpoint on the side the line does not cross;
  pointing at the card grabs the line.
- `drawing-path`: clicks place points; a click on the last placed point (a slow click, the
  second click of a double-click, or a tap) finishes with the points already placed and adds
  none for that click. One point plus a click on it does nothing; Escape finishes with what is
  placed. While drawing, handles sit on placed points only and the arrowhead follows the cursor;
  with the cursor on the last placed point the arrow sits there along the segment before it.
  "Apply saved style" leaves a path's ends alone.
  Ends: left plain, right an open stroked arrowhead (each wing `5 x lineWidth` back and aside,
  45 degrees, 14.1px at 2px). The floating toolbar has no Text and no Alert button and the
  settings dialog has only Style and Visibility, with left and right end toggles in Style;
  a path that already uses text, an alert, price labels or stats keeps those controls. Paths
  saved before `PATH_LINE_ENDS_SINCE` (`lib/drawing-tools.ts`) with `rightEnd: 'none'` load
  with `'arrow'`, because they were always painted with one.

- `drawing-shared-look` (every tool): handles are 12px rings with a 2px stroke (radius 5), shown
  when a drawing is selected and also while the pointer is on an unlocked drawing that is not
  selected (no stats, labels or other selected-only parts); none while a tool is armed or for a
  locked drawing. A selected line is as wide as an idle one. Every line end set to arrow is the
  open V above (the Arrow tool, trend lines, rays, paths, all with left/right ends). The floating
  toolbar's line-colour button is a pencil over a 22x3px bar in the drawing's colour; the plain
  Text tool keeps the round swatch.

## How to get to it (user POV)

- Chart left rail: the line-tools group button (`… drawing tool group`), then the menu items
  `Parallel channel`, `Regression trend`, `Info line`.
- Path: the shapes group button (`Brush drawing tool group` until another shape is used), then
  `Path`. Also on an indicator pane (RSI, MACD).

## Driving it with Playwright

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/drawing-tv-parity.spec.ts --trace on`.
  It mocks `/api/binance` with a deterministic series, signs in with `signInAsTestUser`, and
  reads drawings back from `localStorage['procharting.drawings']` with a poll (persistence lags
  the repaint). Plot geometry comes from the canvas's own `data-view-start-index`,
  `data-bar-spacing`, `data-price-scale-min/max`, `data-current-price-y` and the pane cell's
  `--chart-plot-left`.
- **Parallel channel:** require the stored third anchor's `logicalIndex` to equal the first's,
  `showMidline: true`, `data-drawing-hover-target="channel-upper-mid"` with cursor `ns-resize`
  over the offset rail's midpoint, the dragged rail passing through the release point with the
  base unchanged, and a base-corner drag keeping `p3.price - p1.price`.
- **Regression trend:** require two anchors stored as whole bars (integer `logicalIndex`, time = the
  bar's open) whose prices equal the least-squares fit of the mocked closes at those bars. A
  second click on the first click's bar is ignored. When driving it by pixels on a zoomed-out
  chart (under ~2px per bar), aim by an unsnapped probe first: half a bar of pixel error lands on
  the neighbouring bar.
- **Info line:** require `stats.position: 'center'` and `alwaysShow: true`, then deselect and
  click the card area: `data-selected-drawing` must start with `info-line|`.
- **Path:** use `page.mouse.click` for a slow click (it always sends `detail: 1`) and
  `page.mouse.dblclick` for a double-click. Require the stored anchor count and no two equal
  anchors, `data-active-drawing-tool=""` and `data-selected-drawing` starting `path|` after the
  finish. For the arrowhead, end the path with a horizontal segment and count `#2962ff` ink 7px
  back and 7px to each side of the tip (clear of the 6px ring of the handle); move the pointer away first,
  because the hover handle covers the end. Strong magnet: set
  `localStorage['procharting.drawingMagnetMode'] = 'strong'` and reload. Legacy paths: seed
  `rightEnd: 'none'` with an `updatedAt` before the cut-over, including one whose last anchor is
  stored twice (the old double-click). Until `PATH_LINE_ENDS_SINCE` has passed, a path toggled
  to `'none'` comes back with its arrow after a reload; do not assert across a reload there.
- **Exact TradingView numbers (live data):** on `/?symbol=STOCK:AVGO` 1D, a regression trend from
  Wed 30 Apr 2025 to Mon 23 Mar 2026 stores 255.13 and 373.63 and prints R 0.738989956681922
  (TradingView: 0.7389899566819221); an info line from 21 Apr 2025 @405.81 to 24 Mar 2026 @210.21
  reads `−195.60 (−48.20%), −19,560` and `232 bars (337d)`. Distance and angle depend on zoom.
  A local AVGO chart needs candles: `/api/stocks` reads `MARKET_DATA_URL`, so run a small Node
  server that answers `GET /candles` by proxying `https://tradingvoo.com/api/stocks`
  (pass `symbol`, `interval`, `limit`, `endTime`, `startTime`, add `confirm=true`, return the
  tuple array with `x-market-data-refresh: fresh`) and point `MARKET_DATA_URL` at it in
  `app/procharts/.env.local`; remove both afterwards. The unit test
  `tests/drawing-tv-parity.test.mts` pins the same numbers without it.
- **Hover handles:** place a diagonal trend line, deselect it, and read the canvas pixel at an
  anchor: the line's ink with the pointer away, the handle fill (`#150f23` dark, white light) with
  the pointer on the line's midpoint, while `data-selected-drawing` stays empty. Read pixels, do
  not diff whole frames: the crosshair, probe dot and axis label repaint on every move. The same
  on an RSI pane (seed the indicator in `TEST_ACCOUNT_LAYOUT_STORAGE_KEY` and reload).
- **Arrow ends:** seed `trend-line` and `arrow` drawings with both ends `'arrow'` at 1, 2 and 4px,
  tips on pixel centres, and compare against the drawing-free frame: ink 4w back and 4w aside,
  air 4w back 2w aside (inside the V) and 6w back 6w aside (past the wing). Switch the theme with
  `setChartThemeThroughLayout`.
- **Unit:** `rtk pnpm --dir app/procharts run test:drawing-tv-parity`.
- **Proof:** screenshots of each placement stage and the selected state beside the TradingView
  frames, in both themes (switch the theme through the saved layout and reload, not by
  editing `data-theme`).

## Drawings on indicator panes

`drawing-indicator-pane`: a drawing on an RSI or MACD pane comes back on the same pane after a
reload, a path or polyline finished with Escape included. It is stored with the indicator's id (`indicatorId`) and the layout it belongs to
(`indicatorScope`), so two RSI panes keep their own drawings and another layout with the same
indicator id shows none of them. `Make a copy` shares them, as it shares the price pane's;
`Create new layout` from a saved layout starts without them, with Undo and Redo empty and with no
half-drawn indicator drawing (the tool stays armed); `Rename` keeps all of it. Removing the indicator deletes them
only when no copy still has that pane, and not before the account's layouts have been read: until
then they are hidden but stay in `procharting.drawings`. Counts and `Remove N drawings` cover only
the panes on the chart. A drawing stored without
`indicatorScope` (made before 2026-12-30) is kept but shows on no pane. Run
`chart-layout-account-sync.spec.ts -g "RSI"` and `test:chart-layout-persistence`. Read each
`canvas.chart-indicator-canvas`'s `data-drawings-count`: the price canvas counts the drawings of all
the panes under it too.

## Image deletion and undo

Use the Image tool to place a PNG. Delete it, undo and confirm the bitmap paints again.
Redo the deletion. Repeat with distinct files using DevTools `DOM.setFileInputFiles` to avoid
retaining automation handles. Make over 100 more drawing edits to displace the undo history.
After two garbage collections, check the heap for the deleted images and their data URLs.

## Drawings and other tabs

`drawing-other-tabs`: a chart nobody has edited does not write `procharting.drawings`, not when it
opens (its save runs after 250 ms) and not on `pagehide`, so what another tab or an older version
stored in the meantime stays: deleted drawings stay deleted and new ones are kept. That holds for
drawings that need cleaning up too (deleted ones written back, no id, stored twice, no symbol or
anchor times): the list is cleaned with the next edit. Run
`drawing-persistence.spec.ts` and `test:drawing-storage`. To drive it by hand, put the other tab's
value in place inside a patched `localStorage.setItem`, just before the chart's own write.
For drawings without an id, store a second one with the same kind and `createdAt` ahead of the first,
and the first with its fields in another order: neither may be lost, doubled or brought back.
