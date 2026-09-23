# Chart drawings: parallel channel, regression trend, info line

Users place these three line tools from the left rail's line-tools menu and expect them to
look and behave as they do on TradingView. Ground truth is TradingView itself; the numbers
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

## How to get to it (user POV)

- Chart left rail: the line-tools group button (`… drawing tool group`), then the menu items
  `Parallel channel`, `Regression trend`, `Info line`.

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
- **Exact TradingView numbers (live data):** on `/?symbol=STOCK:AVGO` 1D, a regression trend from
  Wed 30 Apr 2025 to Mon 23 Mar 2026 stores 255.13 and 373.63 and prints R 0.738989956681922
  (TradingView: 0.7389899566819221); an info line from 21 Apr 2025 @405.81 to 24 Mar 2026 @210.21
  reads `−195.60 (−48.20%), −19,560` and `232 bars (337d)`. Distance and angle depend on zoom.
  A local AVGO chart needs candles: `/api/stocks` reads `MARKET_DATA_URL`, so run a small Node
  server that answers `GET /candles` by proxying `https://procharts.thefiscalwire.com/api/stocks`
  (pass `symbol`, `interval`, `limit`, `endTime`, `startTime`, add `confirm=true`, return the
  tuple array with `x-market-data-refresh: fresh`) and point `MARKET_DATA_URL` at it in
  `app/procharts/.env.local`; remove both afterwards. The unit test
  `tests/drawing-tv-parity.test.mts` pins the same numbers without it.
- **Unit:** `rtk pnpm --dir app/procharts run test:drawing-tv-parity`.
- **Proof:** screenshots of each placement stage and the selected state beside the TradingView
  frames, in both themes (switch the theme through the saved layout and reload, not by
  editing `data-theme`).
