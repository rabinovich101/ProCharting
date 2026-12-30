# Chart and symbol selection

Users open a market chart directly or choose a symbol, and the chart, URL, and title
must continue to describe the selected market as saved layouts and data arrive.

## Sub-features

- `chart-legend-pointer-pass-through`: only legend content takes the pointer: the OHLC line,
  each price indicator row and the collapse toggle. The strip beside the logo, the space right of
  a short row and the gaps between rows reach the price canvas (`elementFromPoint` returns
  `[data-pane-row="price"] canvas.chart-canvas`). With a drawing tool armed
  (`data-active-drawing-tool` non-empty) nothing in the legends takes the pointer, so a trend
  line's first anchor can be placed on the OHLC text and its second beside the logo. A left mouse
  drag that starts on a chart canvas is pointer-captured: an anchor dragged across the rows keeps
  `data-drawing-drag-mode`, a pan across the OHLC line keeps moving `data-view-start`, and a drag
  released over the widget bar ends there (`data-drag-mode` back to `none`). Right-click on the
  OHLC line, the collapse toggle, row actions and a wheel over a row (zooms the chart) still work.
  Run `chart-legend-pointer-pass-through.spec.ts` (signed in, 1400x900, 7 SMA rows plus one
  Bollinger Bands row so the SMA rows leave an empty strip on their right).
- A spec that edits the signed-in account's stored layout first calls `waitForStoredAccountLayout`
  (`support/chart-layout-storage.ts`): the app stores it only after it has read `chart_layouts`,
  later than the first paint.
- `chart-layout-restore-drawing`: the account layout can arrive while the user is drawing. The
  selected drawing tool stays (`data-active-drawing-tool` on the price canvas). A drawing in
  progress stays when the layout shows the same symbol, on any timeframe, and its
  placed points keep their dates (compare `anchors[].time` in `procharting.drawings`, with bars
  that differ per interval). The points already placed are dropped when the symbol differs or the
  layout no longer has the indicator pane they are on.
  The same rule ends the drag of a finished drawing and closes the Image, Post or Idea dialog (an
  image still being read is not placed). While the restored series has no bars
  (`data-candle-count="0"`) the pointer places no points, so no stored `time` is 0.
  An account with no saved layouts changes nothing, undo history included; a layout that does
  restore clears the undo history. A layout opened from `Manage layouts` clears the tool. Run
  `chart-layout-account-sync.spec.ts`, which holds the `chart_layouts` read, and
  `test:chart-layout-persistence`.
- `chart-touch-navigation`: on a touch screen the zoom/scroll/reset bar is hidden until a finger
  touches the pane, fades 3s after the last lift, and a two-finger double tap resets the view.
  See [Touch navigation bar](#touch-navigation-bar).
- `chart-menu-keys-and-layers`: the price-scale gear's menu (`Price scale settings for pane N`,
  flyouts `Price scale labels` and `Price scale lines`) and the chart context menu (`Chart actions
  for …`, flyout `Chart template actions`) keep every key but Escape, so E does not arm the
  Extended line tool from them (`data-active-drawing-tool` on the price canvas stays empty), and
  Escape closes the menu through the dismiss stack without disarming an armed tool (a flyout's
  Escape steps back to its row). The gear (`.chart-scale-settings`, z-index 30) sits under the
  replay dialogs' backdrop, the content-tool overlay and the phone widget drawer: with Replay >
  Select starting point > Date… open, `elementFromPoint` at its centre is `.header-modal-backdrop`.
  Run `chart-context-menu.spec.ts`. Sign in for the key checks: signed out the drawing tools are
  disabled, so an E check passes whatever the menu does.
- `chart-daily-quote-change`: selected-symbol details keep the daily snapshot's
  change across chart timeframes. See [daily stock percentage](watchlists.md#daily-stock-percentage)
  for `stock-daily-change.spec.ts` and the separate provider-route coverage.
- `chart-details-key-stats`: the watchlist panel's "Stock key stats" come from
  `/api/asset-details`. Yahoo dash-class tickers (`STOCK:BF-B`) are accepted and filled; a class
  Finnhub resolves to a sibling (`BRK-B` answers as `BRK.A`) stays em dashes by design. Route
  coverage is `npm run test:asset-details`; e2e specs mock the route (see Gotchas).
  Binance's CJK listings (`牛来USDT` spot and perpetual, `币安人生USDT`, `龙虾USDT`) fill "Crypto key
  stats" and "Contract highlights" too. Their charts load candles and the 24h high/low fill.
  `/?symbol=牛来USDT` and `/?symbol=BINANCE_FUTURES:牛来USDT` deep-link, and a Symbol search pick
  (type `牛来`) stays in the URL. Spot `币安人生U` (5 code points) and the short ASCII spot pairs
  (`REU` 3, `BTCU` 4, `TUSDT` 5) chart too: `/api/binance` takes 3-16 code points since
  2026-09-27. Their history starts at listing (`BTCU` 2026-01-20, `币安人生U` 2026-04-21, `REU`
  2026-06-30), so the older-history page comes back empty. Route coverage is
  `npm run test:crypto-cjk-symbols`, and `deep-link-symbol.spec.ts` covers the deep link. Spot `牛来USDT` has 19 daily bars and the perpetual 29 (2026-09-27), so the older-history
  page comes back empty and SMA 20 has no value on spot. fapi's socket can be silent on some
  networks, BTCUSDT included; the futures live bar then moves on the quote poll. Bybit Inverse
  `BTCUSD` reads "Minimum tick 0.10 USD" while volume and open interest stay in BTC.
  Binance COIN-M `/?symbol=BINANCE_COINM:BTCUSD_PERP` fills "Contract highlights" in USD: volume,
  open interest, "Contract size 100 USD" and "Minimum tick 0.10 USD", plus a funding rate, the next
  funding time and "Settlement asset BTC". Before 2026-09-28 the route answered `400` for every
  COIN-M symbol (the `_`), so the panel got no contract details. The e2e stub cannot show this;
  check it against the unmocked route with a throwaway spec that only calls `signInAsTestUser`.

- `chart-direct`: open the default chart at `/`.
- `chart-deep-link`: retain the requested symbol when an account layout restores.
- `chart-search`: select a symbol through the search dialog and update the URL.
- `chart-search-recents`: the dialog opens on an empty query listing the last 100 symbols picked
  in it, newest first, filtered by the category tab, and the list survives a reload.
- `chart-feed`: show partial candles, confirmation, and recoverable data errors honestly.
- `chart-first-paint`: the first price a stock pane paints is the current one, on a first load, on a
  switch back to a series read earlier, and on a reload. A pane with no response yet shows the
  loading skeleton, never a stored copy of the series.
- `chart-stale`: mark a pane whose feed has stopped vouching for it while its newest bar's
  interval has closed, and clear the mark when the feed resumes.
- `chart-history-paging`: pull older bars when the view reaches the oldest loaded one, and
  keep failing or empty pages from either hammering the feed or retiring it early.
- `chart-style-session-volume-profile`: paint one volume-by-price histogram per session in
  place of the price series, borrow an hourly source series when the pane is coarser than
  `1h`, and degrade to candles above `1D` without losing the selection.
- `chart-sr-sources`: S/R Vol and SNR load the full daily history, including the empty page before
  a 1970 inception, and draw their levels. See [S/R Vol and SNR](#sr-vol-and-snr).
- `chart-vwap`: TradingView's VWAP study: anchor periods including Earnings, Dividends and
  Splits from `/api/stocks/events`, source, offset, three bands, calculation timeframe, Hide on
  1D or Above, persisted Style rows, and several VWAPs per chart. See [VWAP](#vwap).
- `chart-earnings`: signed in, a stock's last eight reports and its next report sit as "E"
  markers on the price pane's bottom edge (beat, miss, no estimate, upcoming), each opening
  TradingView's "Earnings & Revenue" card; Settings > Events > Earnings turns them off. See
  [Earnings markers](#earnings-markers).
- `chart-auto-trend-lines`: the Auto Trend Lines study draws up to `Lines per side` support and
  resistance lines; a swing two candles old that price has left already counts as a touch. See
  [Auto Trend Lines](#auto-trend-lines).

- `chart-market-breadth`: `INDEX:S5FI` and its 77 siblings (S&P 500/400/600/100, Nasdaq 100, Dow,
  Russell 1000/2000/3000 and all-US-stocks share above a 5-200 day SMA) are listed under Indices
  in Symbol search below real indices
  that match a query the same way (same match tier; a ticker prefix such as `ND` still lists the
  breadth rows first), chart from `/api/breadth` on 1D, 1W and 1M, and never reach a quote,
  ticker, stream or asset-details request. Family-wide queries (`breadth`, `stocks`) hit the
  50-row search cap and list 50 of 78.
- `chart-what-if-candles`: from the Bollinger Bands, SMA or EMA legend row, freeze the newest
  bar, redraw it and add bars after it; those three studies are recalculated over them and every
  other study stops at the frozen bar. See [What-if candles](#what-if-candles).
- `chart-sr-ratio`: S/R Vol and SNR draw on a ratio with a stock or index leg (`AAPL/SPY`,
  `IBM/KO`). Ratios do not deep-link, so type the ratio into Symbol search and press Enter, then
  add the studies through `Indicators, N active` (signed in; `signInAsTestUser`). The daily walk
  ends on the first `endTime` page where the legs share no date (AAPL/SPY: SPY's 1993-01-27
  page is empty while AAPL's is full; IBM/KO: both empty at `endTime=138599999`). With no zone
  prices, check that every `/api/stocks` page answered 200. Unit coverage: `test:snr` ("SNR
  history on a ratio with stock legs …") and `test:candle-loading` ("a historical expression
  page with no derived overlap …"); CI runs both. On AAPL/SPY the top level reads 3.76 from
  SPY's 2026-02-02 bad print (low 69.005, an Open item in `todo.md`), which stretches the scale.

## How to get to it (user POV)

- Open `/` or a link such as `/?symbol=STOCK:AMTC`.
- Choose the toolbar button `Symbol search` and enter a market symbol.

## Driving it with Playwright

Preconditions: let Playwright own the server. The existing deep-link suite seeds an
account and mocks candles, saved layouts, quotes, and live transports.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/deep-link-symbol.spec.ts tests/e2e/stock-symbols.spec.ts --trace on`.
- **Deep link:** visit `/?symbol=STOCK:AMTC`; require the `Symbol search` button to
  contain `AMTC` after layout restore. With the suite's empty candle response, require
  `.state-panel strong` to read `No candles returned`; the URL still names `STOCK:AMTC`.
- **Search:** click the `Symbol search` button, fill the textbox `Search symbols` with
  `BTCUSDT`, and click the matching option. Require the button and URL to identify BTC.
- **Recent symbols:** run the `stock-symbols.spec.ts` case "the dialog opens on the recently
  picked symbols". Pick symbols through the dialog, reopen it, and require an empty textbox,
  `.symbol-search-status` reading `Recent searches`, and options newest first; the `Crypto`
  tab narrows the list, a typed query searches as before, and after a reload the order and
  names are unchanged and `procharting:symbol-search-recents:v1` holds the same symbols. With
  no pick yet the status reads `Search by ticker or company name` over the curated catalog.
  `watchlist-add-symbol.spec.ts` checks that a watchlist add also lands first in the list.
- **Feed:** follow the suite's partial/confirmation case. Require the OHLC legend,
  disappearance of `.chart-overlay`, and the status `Feed live` after confirmation.
- **First paint:** run `tests/e2e/stock-first-paint.spec.ts`. It pins the clock inside a session
  (today's daily bar is forming) and records the legend close every animation frame through a
  load, a switch away and back, and a reload, holding the switched-back and reloaded responses.
  Its second case answers the account layout fetch late with a newer layout naming the same
  symbol; the legend must never leave today's close while the restore reloads.
  Require `Loading market data` and `data-candle-count="0"` while held, and every recorded close
  equal to today's. Retrying assertions cannot catch this defect: the wrong price stood for a few
  hundred milliseconds. The server half is not reachable from mocked specs; prove it live with a
  plain `fetch` of `/api/stocks?symbol=<untouched stock>&interval=1d&limit=300&partial=true` during
  the session: `X-Candle-Last-Time-Ms` must be today's 13:30Z (EDT). Use stocks nobody has opened
  that day; one request warms a symbol. The probe only discriminates before 21:30Z: the nightly
  tail job then writes the day's bar for every stock, so stored rows alone already end on today.
- **Stale:** run `tests/e2e/pane-stale.spec.ts`. It installs Playwright's fake clock before
  boot, stubs `/api/stocks` with a two-day-old daily tail and `x-candle-confirmed: true`, and
  pushes relay `status` events into the mocked EventSource. Require the legend chip
  `role=status` reading `Stale` only after a `degraded` status (or `live` with
  `tailState: fresh-unverified`) has been held past `page.clock.fastForward(61000)`, and gone
  again after a `live` status; a `live` feed, a forming tail, a `deferred` tail, a tail older
  than a week, a placed replay cursor, and a ratio expression must all stay unmarked.
- **History paging:** run `tests/e2e/history-backfill-retry.spec.ts`. It answers the opening
  `/api/binance` load with fewer bars than the pane requires, which puts the paging effect in
  `belowRequiredDepth` so it pages without a gesture, and moves the cursor to supply the
  re-renders a live quote poll would. Require: a page that 500s retries no sooner than the
  2s floor and at most a handful of times in 12s; one empty page is retried and its bars
  reach the pane (`data-loaded-candles` grows past the opening load); two consecutive empty
  answers stop the asking at exactly two requests. History pages must be anchored to the
  requested `endTime` or every returned bar is one the pane already holds and is discarded.
- **Proof:** compare the requested symbol, rendered selection, URL, and post-restore state.
  Inspect failed requests and Console errors; record intentionally injected failures.

## Memory after chart changes

Use a local production build with mocked feeds and an isolated Chromium context for each case.
Take DevTools heap snapshots after two garbage collections. Check retaining paths as well as heap size.

- Load 10,000 daily candles. Switch from one chart to eight and back to one, then toggle
  the watchlist. Only the open pane should retain a 10,000-candle array.
- Add and remove RSI repeatedly. Removed instance IDs should disappear from indicator
  bounds and settings button refs. Verify the next RSI still responds to pointer input.
- Cycle through 200 distinct stock fixtures with earnings. Each current details and earnings
  cache should contain at most 32 symbols. Keep another stock pane open to check that its
  markers persist. Revisit the oldest inactive stock and check for a new request.

## Session volume profile

`tests/e2e/session-volume-profile.spec.ts` is the only spec in the suite that switches chart
style, so it is the only coverage the price-series painters have. It reads canvas ink rather
than the DOM, because the whole feature is painted.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/session-volume-profile.spec.ts --trace on`.
- **Drive:** pick `Session volume profile` from the `Chart type` menu
  (`#chartStyle-menu [data-menu-value="session-volume-profile"]`).
- **Require:** profile blue `#517cf9` appears and candle green `#089981` all but disappears;
  going back to `candles` reverses both. A `1h` kline request is made that no candles-only
  session makes. At `1w` the menu row carries `data-unavailable="true"` and reads
  `Not available above 1D`, the canvas shows candles, the trigger still reads `SVP`, and
  returning to `1d` restores the profiles. The legend shows `.instrument-legend-profile-row`
  with three values in place of the OHLC block.
- **Proof:** ink counts before and after each switch, plus the recorded kline intervals.

Count ink inside the plot only. The volume histogram at the bottom of the same canvas and the
last-price badge on the price axis both paint in the bullish-candle green, and the dashed
visible-high reference line stays in every style — so "no candles are drawn" is a threshold
two orders of magnitude below a painted series, never an exact zero.

## Earnings markers

`chart-earnings` (design/DESIGN.md § Chart earnings markers; docs/architecture/chart-controls.md
§ Earnings markers). TradingView's reference is in memory `tv-earnings-markers-spec`.

- **Run:** `rtk pnpm --dir app/procharts run test:chart-earnings` (model, placement, card text, the
  gallery's geometry, the request's retry and refresh rules) and `rtk pnpm --dir app/procharts exec
  playwright test tests/e2e/chart-earnings.spec.ts` (signed in with `signInAsTestUser`;
  `/api/financials` answers the AAPL fixture through `installFinancialsMocks`; the spec serves its
  own weekday bars to Oct 30 2026). Do not pin the clock with `installFinancialsFixtureClock`: the
  fixed `Date` stalls the stock candle load, and the markers read no clock.
- **Requests:** the markers' requests carry `reader=chart-earnings`. `installFinancialsMocks` sends
  them to its `chartEarnings` handler and logs them in `chartEarningsRequests`, apart from the
  view's `financials` handler and `financialsRequests`; without it, `signInAsTestUser` answers them
  "no data" (a page route that steps aside for `installFinancialsMocks` in either install order). A
  spec that counts the view's requests is therefore not disturbed by the chart's.
- **Point at a marker:** the price canvas's `data-earnings-markers` lists every painted marker's
  key (`reported:2026-Q3:…`, `next:2026-Q4:…`), tone and centre in canvas pixels. Click the centre;
  the card is the dialog named `Earnings & Revenue`, with an `Earnings` and a `Revenue` region.
- **Expect:** at 1280 wide the default view shows 2026-Q3 (beat, "Thu 30 Jul '26", after-close chip,
  "Jun '26", 2.02 / 1.892 / 0.128 (6.77%), 109.42 B / 378.1 M (0.35%)) and the Nov 2 report past the
  last bar (Estimate 1.986, no Reported row); the card centred on its marker, 11px above it; the
  arrow cursor over a marker; Escape or a press elsewhere closes it; "See all AAPL earnings" opens
  the Financials view on Earnings; unchecking Settings > Events > Earnings empties the attribute;
  a 401 is asked once more after a session refresh and the markers then appear; signed out, no
  `/api/financials` request.
- **Not covered by the spec:** the miss and projected shapes and the dark theme are pinned by the
  gallery and the unit tests; capture them with a temporary spec (`STOCK:AAOI` has a miss, a beat
  and a projected next date) and compare against `chart-earnings-markers.html`. Live data needs a
  signed-in session against production.

## Extended trading hours

`session-switch` and `chart-session-band` (design/DESIGN.md § Session switch and extended-hours
shading; docs/architecture/chart-controls.md § Extended trading hours). TradingView's references
and this feature's parity captures are in `design/qa/2026-11-11-eth/`.

- **Run:** `rtk pnpm --dir app/procharts run test:extended-hours` (eligibility, sessions across DST
  and NYSE early closes 2019-2028, close times, the previous regular close, the band painter),
  `test:stock-route` (the `session` parameter, the `X-Candle-Session` echo, the extended snapshot and
  an older lake failing closed), `test:stock-stream` and `test:stock-stream-route` (the
  `SYM|TF|extended` token and the relay's events), and `rtk pnpm --dir app/procharts exec
  playwright test tests/e2e/extended-hours.spec.ts` (signed in; `/api/stocks` answers by the
  `session` parameter at a pinned 18:40 New York).
- **Point at it:** the switch is the button named `RTH: Regular trading hours, pane N` or `ETH:
  Extended trading hours, pane N` (text RTH or ETH) in the time-scale strip beside the price-scale
  gear; its menu is `menu` "Session" with `menuitemradio` Regular and Extended, opened above the
  switch (below it on a pane too short for it). The menu is a popup layer of the dismiss stack:
  Escape closes it without disarming the drawing tool, a chart click closes it, and Tab or
  Shift+Tab leaves it from the switch's place; other keys stay in it (E does not arm the Extended
  line tool). A modal backdrop covers the switch. Alt+Shift+E toggles the active pane. Settings › Symbol ›
  Session is the same choice. The price canvas's `data-session-bands` reads `pre:N post:M` (bands
  painted) and is absent on a regular pane.
- **Expect:** the 1h read carries `session=extended` and its response `x-candle-session:
  extended`; candles are the extended series; the watchlist and details price stay regular; 1D
  hides the switch and keeps the choice for intraday; without the echo the pane shows "Extended
  trading hours are not available right now." and paints nothing. On white the bands are
  255,247,235 (pre) and 238,243,255 (post), TradingView's measured values.
- **Real data locally:** the lake must serve `stocks_extended`. A stub lake that forwards that venue
  to a local `services/market-data` (Yahoo only, no SIP: pre- and post-market volume is 0) and the
  regular venues to production gives a real AAPL chart; run a temporary signed-in spec with
  `MARKET_DATA_URL` set. Selenium needs a temporary public seed page that writes the e2e session to
  `sb-127-auth-token` on a dev server whose `NEXT_PUBLIC_SUPABASE_URL` is its own origin.

## VWAP

`chart-vwap`: the built-in VWAP follows TradingView's `STD;VWAP`. The engine is
`packages/scanner-core/src/vwap.ts`, shared with the scanner; the recording and TradingView
frames are in `design/qa/2026-09-26-vwap/`.

- **Run:**
  - `rtk pnpm --dir app/procharts run test:vwap`: the TradingView oracle
    (`tests/vwap-tradingview.test.mts` against `tests/fixtures/tradingview-vwap-nvda-1d.json`, all
    seven columns compared with `===`) and the event-dates client
    (`tests/chart-vwap-event-dates.test.mts`, mocked timers).
  - `rtk pnpm --dir app/procharts run test:stock-events`: the `/api/stocks/events` loader and
    route against recorded Yahoo and SEC fixtures, no network.
  - `rtk pnpm --dir app/procharts run test:snr`: includes the VWAP canvas cases in
    `tests/indicator-plot-styles.test.mts` (hidden bands, lines joined over gaps, no fill over
    gaps).
  - `rtk pnpm --dir app/procharts exec playwright test tests/e2e/chart-vwap-settings.spec.ts --trace on`.
- **Drive:** `Indicators, N active` → search `VWAP` → the `menuitemcheckbox` whose name starts
  `VWAP Anchored volume weighted`. Hover the legend row and click `Settings for VWAP`; the dialog
  is the one with `Close VWAP settings`. The spec pins TradingView's ten Inputs rows, ten anchors,
  eight sources (`(H + L + C + C)/4` last) and twelve Timeframe options, the section titles
  `VWAP Settings`, `Bands Settings` and `Calculation`, and the Style rows (VWAP, each enabled
  band's upper and lower line, then their fills).
- **States to require:**
  - Default legend title `VWAP Session` with three values; `VWAP Year` after choosing Year. A
    Timeframe other than Chart that the chart's bars can build adds it to the title
    (`VWAP · 1W`; unit case in `tests/indicators.test.mts`).
  - On a 1D chart the Timeframe options below 1D are disabled under the optgroup
    `Below the chart's 1D timeframe`; non-nesting ones sit under `Not built from whole … bars`.
  - Info buttons (`About Bands Calculation Mode`, `About Timeframe`): the tooltip opens on focus,
    Escape closes it without closing the dialog, a click pins it and a second click unpins it,
    and it stays 6px from its button while the dialog body scrolls at 1280×600.
  - Band #2 and #3 checkboxes enable their multipliers and add or remove their Style rows; a 0.3
    multiplier is accepted; the settings survive a reload.
  - Hide VWAP on 1D or Above blanks all three values on a 1D chart; Cancel restores them.
  - Two VWAPs can be added.
  - On `/?symbol=STOCK%3ANVDA` the Earnings anchor requests
    `/api/stocks/events?symbol=STOCK%3ANVDA` once, and the value restarts on the mocked
    earnings date. Offset 5 and -5 leave the no-crosshair legend on the latest computed value.
  - A partial answer (`unavailable: ['earnings']`) or a 502 is asked again after 90 s
    (`page.clock`), then anchors the VWAP; no third request follows.
  - A crypto chart with an event anchor sends no events request and accumulates from the first
    bar.
  - Not in the spec: at a viewport tall enough for the Inputs tab (TradingView's frames are
    1008px high) the dialog moves up and shows the whole tab without a scrollbar; only a shorter
    viewport scrolls the body.
- **Proof:** legend titles and values, the stored `settings` in the account layout
  (`TEST_ACCOUNT_LAYOUT_STORAGE_KEY`), the recorded `/api/stocks/events` requests, and the spec's
  CDP Runtime and Log error list staying empty.
- **Theme and width:** check the dialog in dark and light; the gallery reference is
  `design/gallery/components/dialogs.html#vwap-settings`.
- **Gotchas:**
  - The spec signs in with `signInAsTestUser`, because signed-out charts restrict account-only
    timeframes and indicators. It mocks `/api/stocks`, `/api/stocks/events`, `/api/binance` and
    the live transports, so it proves the client flow, not SEC or Yahoo coverage.
  - Events are requested only for `stocks` panes with a visible VWAP on an event anchor. Index,
    crypto, forex and expression panes never ask, and their event-anchored VWAP never resets.
  - A live `/api/stocks/events` call reaches Yahoo and SEC EDGAR. Keep live probes to a few
    symbols; the loader spaces SEC requests 150 ms apart and caches each list for an hour.
  - A dot-form stock key is asked of Yahoo as given, then in Yahoo's spelling on a 404: `BRK.B`
    as `BRK-B`, the unit `AAC.U` as `AAC-UN`. `AAC-U` is also a Yahoo 404 (recorded 2026-09-28).
    `test:stock-events` covers both; live, `/api/stocks/events?symbol=STOCK%3AAAC.U` must not list
    `dividends` or `splits` in `unavailable`.
  - The VWAP entry in the `signed-out-auth.spec.ts` settings audit runs after "adds every
    built-in indicator", which was failing before it reached VWAP when this map was written.
    Check that test's state before reading its result as VWAP evidence.

## S/R Vol and SNR

`chart-sr-sources`: S/R Vol (`sr-volume`) and SNR (`sr-multi-timeframe`) draw from one daily
history that `features/chart/services/support-resistance-history.ts` pages back to inception
through `/api/stocks?interval=1d&endTime=…` (detail:
[support-resistance.md](../../../../docs/architecture/support-resistance.md#shared-daily-source)).
A failed page drops the whole history and the legend shows only the title and inputs.

- **Run:**
  - `rtk proxy npm --prefix services/market-data test`: `GET /candles answers the page before a
    1970 inception with an empty 200, and logs every rejection` pins IBM's last 1d, 1w and 1M
    page (`endTime` 138599999 and 17999999). CI runs it in the `market-data` job.
  - `rtk pnpm --dir app/procharts run test:health`: `tests/lake-candles-failure-logging.test.mts`
    (the `lake_candles_failed` line, its throttle, and that its fields survive redaction).
  - `rtk pnpm --dir app/procharts run test:stock-route` (the app accepts `endTime=138599999`; CI
    runs it in `admin-security`) and `test:snr` (the loader; also in `admin-security`).
- **Drive:** `/?symbol=STOCK:IBM` → `Indicators, N active` → search `S/R Vol` → the
  `menuitemcheckbox` named `Support & Resistance (Volume) … S/R Vol`. The legend row is
  `.indicator-legend-row` with text `S/R Vol`.
- **States to require:** on IBM 1D the legend reads `S/R Vol 300 10 0.5%` followed by zone prices,
  and the last history request is `endTime=138599999` answered 200 `[]`. With no zone prices,
  check that request first.
- **Mocks and limits:** `snr-multi-timeframe.spec.ts` mocks `/api/binance` with 2026 bars, so no
  spec reaches a pre-1970 page, and a mocked `/api/stocks` cannot show the app and lake disagreeing.
  For a real stock chart, point `MARKET_DATA_URL` at a stand-in that answers `GET /candles` from
  production's `/api/stocks` (see Gotchas). The 2026-10-06 run used a stand-in that applied either
  the old 10-digit rule or the fixed rule, so one spec showed the before and after.
- **Logs:** a lake rejection is in the health API as `service=app&query=lake_candles_failed`, with
  `symbol`, `endTime`, `upstreamStatus` and `lakeError`. The lake's own line (`→ 400`) has its query
  redacted in the archive; `docker logs market-data-market-data-1` over `ssh procharts` keeps it.

## Auto Trend Lines

`chart-auto-trend-lines`: the detector is `calculateAutomaticTrendLines` in
`packages/scanner-core/src/indicators.ts`, shared with the scanner; rules and known gaps are in
`docs/architecture/auto-trend-lines.md`.

- **Run:**
  - `rtk pnpm --dir app/procharts run test:indicators`: indicator references plus the four
    `tests/automatic-trend-*.test.mts` files on frozen fixtures under `docs/benchmarks/`. CI runs it.
  - `rtk pnpm --dir app/procharts exec playwright test tests/e2e/auto-trend-lines.spec.ts --trace on`.
    "ON keeps one rising support" was already failing on main when recorded on 2026-09-26 (legend
    shows 2 values; Open item in `todo.md`). The detector output on the ON fixtures did not change
    with the forming contact, so a red ON case alone is not a regression.
- **Drive:** `Indicators, N active` → search `Auto Trend Lines` → the `menuitemcheckbox` whose
  name starts `Auto Trend Lines`. Hover the legend row and click `Settings for Auto Trend Lines`;
  the dialog is `Auto TL` with Pivot strength, Lookback bars, Minimum touches, Lines per side,
  Minimum/Maximum line length and ATR tolerance.
- **States to require:**
  - COST weekly (`auto-trend-forming-contact-2026-10-07/fixtures/COST-1w.json`) at 8 / 15000 / 3
    / 4 / 0 / 15000 / 0.4: legend `1.02K 939.84 874.26 914.31`, one red and three green strokes.
    874.26 is the line through the 2024-08-05 and 2025-12-15 lows whose third touch is the
    2026-09-21 low, two candles before the last bar.
  - With Lines per side 3 the same chart draws only 939.84 and 874.26: a fit that consolidation
    merges into the 939.84 line still uses a slot (`docs/architecture/auto-trend-lines.md`,
    Ranking).
- **Proof:** the spec records multi-vertex canvas strokes per colour in `data-e2e-trend-strokes`
  and `data-e2e-trend-paths`, reads the legend values, and fails on console, CDP Runtime or HTTP
  errors.
- **Gotchas:**
  - Indicators need a signed-in chart (`signInAsTestUser`).
  - A headless repro must use the paged history the pane holds, not one `/api/stocks` page:
    the lookback and several thresholds scale with the bar count.

## EMA 20/50/100/200

`chart-ema-ribbon` uses the 300-bar BTCUSDT fixture in `ma-distance.spec.ts`.
Run `rtk pnpm --dir app/procharts run test:indicators` for all four series and
`rtk pnpm --dir app/procharts exec playwright test tests/e2e/ma-distance.spec.ts -g "EMA 20" --trace on`
for the signed-in chart with mocked candles and account storage.

1. Choose 1h, open Indicators → Technicals and add `EMA 20/50/100/200` once.
2. Check for one price overlay and four legend values in order, red, orange, aqua and blue.
   Compare each value with the reference EMA of the closes for that length.
3. Open the legend settings. Expect lengths 20, 50, 100 and 200 and source Close.
   On Style, check the four EMA colors against the legend.
4. Close the dialog and reload. Check the same four values, console and network trace.

## Moving Average Distance

`chart-ma-distance`: `ma-distance` in `app/procharts/lib/indicators.ts` plots
`(source - MA) / MA * 100` per bar in its own pane; rules are in
`docs/architecture/indicators.md`.

- **Run:**
  - `rtk pnpm --dir app/procharts run test:indicators`: the four MA types against naive
    references, a hand-computed golden series, the zero-average gap, legend suffix and labels.
  - `rtk pnpm --dir app/procharts exec playwright test tests/e2e/ma-distance.spec.ts --trace on`.
- **Drive:** `Indicators, N active` → search `Moving Average Distance` → the `menuitemcheckbox`
  whose name starts `Moving Average Distance`. Hover the legend row and click
  `Settings for Moving Average Distance`; the dialog is `MA Distance %` with Length, Source and
  MA type (RMA, SMA, EMA, WMA).
- **States to require:**
  - Defaults: pane canvas `MA Distance % 20 close SMA indicator pane`, below the price row.
  - The spec's closes are a rising wave with a 0.5 / 1 / 2 step on 1h / 1D / 1W, and the spec
    computes the expected values from them: `1.24` at 20 SMA on 1h; `0.94`, `1.18`, `1.35` at
    10 EMA on 1h, 1D, 1W (10 SMA would print `1.09` on 1h).
  - Heikin Ashi, Line, Bars and Renko keep the pane and `1.35`: series compute on the real bars.
    Heikin Ashi bars would print `1.20`.
- **Proof:** legend value text and the pane canvas `aria-label`, with no console or page errors.
  A live check on real BTCUSDT 1D (2026-10-17: close 81,510.65, SMA 20 83,466.61) printed
  `-2.34`, the value computed from the same klines.
- **Gotchas:**
  - Indicators need a signed-in chart (`signInAsTestUser`).
  - The default layout already shows `SMA 20 close` on the price pane; its line crosses the
    candles where the distance crosses zero.

## ATR %

`chart-atr-percent`: `atr-percent` in `app/procharts/lib/indicators.ts` shows `ATR / close * 100`
as one value in the main chart's legend, with no pane and nothing drawn; rules are in
`docs/architecture/indicators.md`.

- **Run:**
  - `rtk pnpm --dir app/procharts run test:indicators`: the four smoothing types against naive
    references, equality with the scanner's `averageTrueRangeValues / close`, the last bar against
    the ATR line, a hand-computed golden series, the zero-close gap, legend suffix and labels.
  - `rtk pnpm --dir app/procharts exec playwright test tests/e2e/atr-percent.spec.ts --trace on`.
- **Drive:** `Indicators, N active` → search `ATR %` → the `menuitemcheckbox` whose name starts
  `Average True Range Percent`. Hover the legend row and click
  `Settings for Average True Range Percent`; the dialog is `ATR %` with Length and Smoothing.
- **States to require:**
  - Defaults: legend row `ATR % 14 RMA` inside the price row with exactly one value, and no
    `.chart-indicator-pane-row`.
  - Adding it leaves the price canvas pixel-identical (checked 2026-12-13 with `toDataURL` before
    and after): no plot, no axis label, no change to the price-scale range.
  - The spec's bars open at the previous close with a range of body + 2, on the same rising wave
    as the MA Distance spec: `1.02%` at 14 RMA on 1h; `1.07%`, `0.84%`, `0.67%` at 7 EMA on 1h, 1D,
    1W (7 RMA would print `1.02%` on 1h).
  - Heikin Ashi, Line, Bars and Renko keep the legend value `0.67%` and still open no pane: series compute on the real bars.
    Heikin Ashi bars would print `0.89%`.
- **Proof:** legend value text and the absent pane row, with no console or page errors.
  A live check on real BTCUSDT 1D (2026-12-13) with ATR and ATR % both added printed ATR `3.29K`,
  ATR % `6.90` and last close 47,690.52: 3,290 / 47,690.52 * 100 = 6.90.
- **Gotchas:**
  - Indicators need a signed-in chart (`signInAsTestUser`).
  - The spec answers `/rest/v1/chart_alerts` and `/rest/v1/chart_alert_events` with `[]`: with no
    Supabase behind the dev server's proxy they return 500, which the console check catches.
    `ma-distance.spec.ts` lacks those routes and fails that check locally.
  - The Style tab still lists a line-style control and `Labels on price scale`; neither has an
    effect because the line is never drawn.

## PMC and PPS

`chart-persons-studies`: John Person's thinkorswim studies, `pmc` (Persons Market Catcher,
oscillator pane, against SPY) and `pps` (Person's Pivot Study, price pane, arrows) in
`app/procharts/lib/indicators.ts`; the fitted rules are in `docs/architecture/indicators.md`.

- **Run:**
  - `rtk pnpm --dir app/procharts run test:indicators`: `tests/persons-studies.test.mts` checks
    thinkorswim's SKHY 1D readings bar by bar (fixture
    `tests/fixtures/thinkorswim-persons-skhy-1d.json`), plus alignment, gaps and warm-up.
  - `rtk pnpm --dir app/procharts exec playwright test tests/e2e/persons-studies.spec.ts --trace on`.
- **Drive:** `/?symbol=STOCK%3ASKHY` → `Indicators, N active` → search `Persons Market Catcher`
  or `Person's Pivot Study` → the `menuitemcheckbox` whose name starts with it.
- **States to require:**
  - PMC: pane canvas `PMC SPY 20 7 indicator pane`; the chart requests `/api/stocks?symbol=SPY`
    at the pane's interval. On the fixture the legend reads DiffMA `-21.66` in blue and the
    histogram `-25.33` in red (thinkorswim: -21.6603, -25.3317).
  - PPS: legend `PPS 4 7` with `144.58` cyan and `141.15` gold; 11 arrows on the fixture, the
    last two a buy under 10/1's low (182.68) and a sell over 10/6's high (191.84).
  - Without SPY bars the PMC pane paints No data, not zeros.
- **Proof:** legend value text and colours, the pane `aria-label`, no console or page errors.
  The canvas against the user's thinkorswim screenshot is a visual comparison: 4-colour
  histogram, yellow/blue DiffMA without gaps at colour changes, cyan and gold averages and arrows.
- **Gotchas:**
  - Indicators need a signed-in chart (`signInAsTestUser`).
  - A local chart has no stock bars without a stub lake (see the local stock chart notes); the
    stub must answer SPY as well as the charted symbol.
  - The PPS arrow rule reproduces thinkorswim on SKHY only; compare a second thinkorswim chart
    before calling it confirmed.

## What-if candles

`chart-what-if-candles`: `features/chart/lib/candle-scenario.ts`, the panel
`features/chart/components/candle-scenario-panel.tsx`; rules in
`docs/architecture/chart-controls.md` § What-if candles, spec in DESIGN.md § What-if candles.

- **Run:**
  - `rtk pnpm --dir app/procharts run test:candle-scenario`: the scenario rules, and Bollinger
    Bands, SMA and EMA over a scenario against their definitions.
  - `rtk pnpm --dir app/procharts exec playwright test tests/e2e/candle-scenario.spec.ts --trace on`.
- **Drive:** signed in, add Bollinger Bands, then the legend row's `More actions for Bollinger
  Bands` → `What-if candles`. The signed-in default SMA 20 (`Moving Average Simple`) and an added
  EMA (`Moving Average Exponential`) carry the same menu row. The panel is the region
  `What-if candles`: fields `Open, last bar` … `Close, bar +2`, buttons `Add candle`, `Remove bar +N`, `Reset what-if candles`,
  `Exit what-if candles`, and the grip `Move what-if candles`. The same menu row reads
  `Exit what-if candles` while it is on.
- **States to require:**
  - Starting changes nothing on the chart; the price canvas gets
    `data-candle-scenario-band="N:N"`.
  - The feed opening a new bar moves the tab title, not the chart's legend OHLC,
    `data-candle-count`, `data-view-start` or `data-view-end`. After Exit the count is one higher
    and that bar is in frame.
  - Keys typed in a field (E, Backspace, Delete, Ctrl/Cmd+Z) reach nothing else:
    `data-active-drawing-tool` stays empty and no study is removed.
  - The grip drags `.candle-scenario-panel` by the pointer's distance and stops at
    `.chart-layout-grid`'s edges. A reload shows `data-candle-count` of the real series and no panel.
  - A Close typed above the High shows the same value in the High field.
  - Each added bar opens flat at the previous close; `data-candle-count` grows by one and the
    band's last index with it.
  - The Bollinger Bands legend on the last added bar equals a 20-bar SMA and two population
    deviations of the closes on screen.
  - The SMA and EMA legends on the last added bar equal a 20-bar SMA and a 9-bar EMA (seeded with
    the SMA of its first 9 closes) of the closes on screen.
  - A study that does not follow (RSI) shows no digits and no `NaN` in its legend on an added bar.
  - Exit, a timeframe switch, opening Bar replay and removing the last study that follows (with
    the default layout: Bollinger Bands, then the SMA) each close the panel and restore the live
    bars; removing one follower while another is left keeps it. Removing the last one, and opening
    Bar replay, move `data-view-start`/`data-view-end` as Exit does: back by the bars that went
    away (the added bars, less any bar the feed opened meanwhile). In `2 charts vertical split`,
    starting from pane 2's SMA while pane 1 has a scenario moves the panel to pane 2, and pane 1's
    view moves the same way. During a replay the menu row is disabled.
- **Proof:** legend text, field values, the two canvas `data-` attributes, no page errors. The
  band, the added candles and the bands running through them are a visual check: screenshot both
  themes through the stored layout's `theme`, not by poking `data-theme`.
- **Gotchas:**
  - The legend's actions need a signed-in chart (`signInAsTestUser`).
  - `indicator-pane-sizes.spec.ts` ("a hover pointer keeps the four inline actions…") lists an SMA
    row's menu items exactly, `What-if candles` included. Adding a formula to the follow set or
    taking one out changes that list.
  - Use prices under 1,000 in a fixture: the indicator legend prints larger values compactly
    (`73.1K`), which cannot be compared to two decimals.
  - The tab title carries a price only while the newest bar is open. End the fixture on
    yesterday's bar and have the mock feed open today's: the title then proves the tick arrived.
  - The spec is not in CI. A check on real data is the same flow without market mocks on BTCUSDT
    1m, waiting past a minute boundary.
  - Park the pointer off the plot before reading a legend, or it reads the hovered bar.

## Touch navigation bar

`tests/e2e/mobile-chart-shell.spec.ts` (393x852, `hasTouch`, trusted CDP touches through
`dispatchTrustedTouch`) and `npm run test:two-finger-double-tap` (the gesture rules).

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/mobile-chart-shell.spec.ts -g "navigation bar|reveals the bar|keyboard focus|two-finger double tap|tapped button"`.
- **Hidden at rest:** the toolbar `Chart navigation for pane 1` has opacity 0 and
  `pointer-events: none`. A tap on the plot gives opacity 1 and `data-nav-input="touch"` on
  `.chart-pane-stack`; it is back to opacity 0 about 3s after the lift.
- **The revealing tap is inert:** a tap on the hidden `Zoom in` position reveals the bar and leaves
  the canvas `data-view-start`/`data-view-end` unchanged; a second tap zooms. A tapped button
  keeps focus (and, on iOS, `:hover`); the bar must still hide. A tap on `Price scale settings`
  opens its menu and leaves the bar hidden.
- **Reset gesture:** pan, then two fingers 80px apart tapped twice within 300ms restore the view
  read right after load. One two-finger tap, two taps more than 300ms apart, or fingers that slid
  30px do not. The same on an MACD canvas (`seedIndicatorStack`).
- **Desktop unchanged:** `signed-out-auth.spec.ts -g "TradingView-style controls"` (mouse band).
  A touch laptop (1280px, `(hover: hover)`, CDP touch) follows the touch rules.
- **WebKit:** Playwright's WebKit taps with one finger only (`page.touchscreen.tap`), so it can
  check the reveal, the fade and the inert first tap, not the two-finger gesture. CI runs only
  Chromium. Real iOS Safari is not covered by any harness.

## Market breadth

`tests/e2e/market-breadth.spec.ts` mocks `/api/breadth`; the route and the constituent screens
are covered by `tests/market-breadth.test.mts`, the kernel by
`services/market-data/tests/breadth.test.mts` (Postgres cases with `BREADTH_TEST_DATABASE_URL`),
and the stored sessions and worker by `services/market-data/tests/breadth-store-postgres.test.mts`
(with `BREADTH_STORE_TEST_DATABASE_URL` pointing at an empty `breadth_store_test` database).

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/market-breadth.spec.ts --trace on`.
- **Search:** Symbol search, fill `S5FI`, pick the option matching
  `S5FI … S&P 500 Stocks Above 50-Day Average`. Require the `/api/breadth` request with
  `symbol=S5FI&interval=1d`, the URL `symbol=INDEX:S5FI`, the legend `S5FI 1D OHLC legend pane 1`,
  a nonzero `data-loaded-candles`, and no other request whose query names a breadth ticker
  (Symbol search's own lookups excepted). On the Indices tab `NASDAQ` must list `^NDX` and `^IXIC`
  before `NDFI`, and `Nasdaq 100` must list `^NDX` first; `dow jones` must list `^DJI` first and
  reach `DUFI … Dow Util Stocks Above 50-Day Average`, which charts with the legend
  `DUFI 1D OHLC legend pane 1`. A watchlist upload resolves a bare `DCTH` to the stock, never the
  breadth row (`tests/watchlist-symbols.test.mts`). `R2FI` and `MMTH` are found by ticker and chart
  with their legends; on the Indices tab `russell` lists `^RUT` first.
- **Timeframes:** signed in, `/?symbol=INDEX:S4FI` then `#timeframe-menu [data-menu-value="1w"]`
  requests `interval=1w`; `1h` shows the route's message in `.state-panel`:
  `S5FI is built from daily closes and charts on 1D, 1W and 1M only.`
- **Full stack:** the mocked spec does not prove the kernel, the store or the constituent
  lookup. Build a database from every pre-market-data migration (stub `auth.users` with
  `raw_user_meta_data`), seed `market_candles` daily rows, put each list in Redis under
  `procharting:v1:breadth:screen:<universe>` as `[{symbol, name, exchange, type, marketCap}]`
  (TradingView is unreachable from the sandbox; S4/S6/S1 read iShares holdings files, which the route test stubs), run `services/market-data` with
  `BACKTEST_WORKER_ENABLED=0 BREADTH_WORKER_ENABLED=1 BREADTH_POLL_MS=3000
  BREADTH_TAIL_INTERVAL_MS=10000`, and start Next with `MARKET_DATA_URL` and `REDIS_URL`. Then:
  the first chart of a universe answers from the live path when its read takes at most 200,000
  daily rows (names x lookback: the S&P 500's 5-, 20- and 50-day daily series at 300 bars, the
  Dow averages), and otherwise answers 503 until built (R1/R2/R3, and S5FI in a pane wide enough
  to ask for 400 bars); either way it registers the list. A live read over 20 s is cancelled by
  its `statement_timeout` and answers 502, shown as `Market breadth data is temporarily
  unavailable.`; `GET
  /breadth/status` on the lake shows `rebuiltAt` a few seconds later; after clearing the route's
  `procharting:v1:breadth:v1:*` keys the same chart must return identical candles from storage;
  `INDEX:MMFI` answers 503 (state panel: `Market breadth data is temporarily unavailable.`) until
  `us-stocks` is built; and a direct `POST /breadth?universe=` must deep-equal `POST /breadth`
  with the same `symbols` for 1D/1W/1M and `endTime` pages. Compare served closes with an SMA
  computed independently from the seed. A universe with no cached list and no stored list answers
  503 and the state panel reads `S4FI constituents are unavailable right now.`

## Number inputs

`chart-number-input`: every number setting (indicator Inputs and Visibility, drawing settings,
chart alert values, backtester Max bars) is `components/ui/number-input.tsx`. Spec: DESIGN.md
`number-input`, gallery `design/gallery/components/inputs.html#number-input`.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/undo-redo.spec.ts -g "cleared indicator Length"`,
  then the suites that type into these fields: `chart-vwap-settings.spec.ts`,
  `auto-trend-lines.spec.ts`, `chart-alerts.spec.ts`, `backtester.spec.ts -g "Max bars|timeframe"`.
- **Drive:** legend `Settings for Moving Average Simple` → the `Length` spinbutton. Select all,
  Delete.
- **States to require:** the field reads `''` while focused and the legend keeps the old
  `SMA <n>`, never `SMA 1`; typing applies live; Tab with the field empty shows the applied value
  again; computed `appearance` is `textfield` (no native arrows). Auto Trend Lines: a number past
  the bounds clamps on Enter/Tab (`60000` → `50000`, `-1` → `0`), and a cleared line length
  applies 0 (Auto). Chart alerts: a cleared value stays empty and Create reports it.
- Scanner value wells are text inputs, not `NumberInput`: they keep typed text verbatim and have no
  chevron stepper (`Increase value` / `Decrease value` no longer exist).

## Chart alerts account sync

`chart-alerts-account-sync`: alerts are saved to the account (`public.chart_alerts`, migration
055) as well as to the browser. The browser copy stays the working copy, so alerts keep working
when the account cannot be reached.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/chart-alerts.spec.ts`
  (the `syncs alerts` test mocks `/rest/v1/chart_alerts`, `/rest/v1/chart_alert_events` and
  `/rest/v1/rpc/claim_chart_alert_trigger`; the other tests run with no account reachable), then
  `npm run test:chart-alert-sync`.
- **States to require:** an alert that exists only in the account appears in Widget bar →
  Alerts after load; a trigger fires a toast only when the claim returns an event id, and the Log
  entry carries that id; a claim that returns `null` fires nothing itself and adds no Log entry
  (it starts a pull, which announces the winning event if the account holds one); a newly
  created alert is upserted with its browser id as `client_id` and a `time_zone`, and fires only
  after that save; Delete sends a PATCH with `deleted_at`.
- **Another line with the same id:** (an older tab can write one) of another symbol or on an
  indicator pane must not move a line alert, light its alarm button or take it along when deleted;
  a line that shows on every symbol must do all three. Run
  `chart-alerts.spec.ts -g "another symbol|indicator pane line"`.
- **Monitored status:** with no pane charting it, an account alert with price, volume or line
  conditions and a symbol the alerts service can request reads *Active*, email on or off
  (`article` named `<name>, Active`, Pause enabled); on a ratio or breadth symbol it reads
  *Unmonitored* with "Open `<symbol>` · `<interval>` with this source to monitor it."; with the
  account unreachable an email alert stays *Unmonitored* (`-g "alerts service evaluates|cannot be
  reached"`). The rule itself is `test:chart-alerts` ("the alerts service evaluates...").
- **Triggers the alerts service records:** a new account event for an alert this browser holds,
  which it did not claim, shows its toast and plays its sound once across the browser's tabs,
  within the 15 s newest-event check, with no focus or reload; dismissing it and forcing full
  syncs in both tabs announces nothing again; an event older than 2 minutes only joins the Log
  (`-g "announced once across tabs"`; the test counts sounds through a stubbed `AudioContext`).
  The selection rule is `test:chart-alert-sync` ("a pull announces...").
- **Email row:** Notifications → *Send email* is a checkable row for a price or volume alert
  (the Notifications summary then reads `Email`); with an indicator source it reads *Send email
  — unavailable* with its reason, disabled and unchecked (`-g "Send email"`).
- **Unsubscribe:** `GET /api/alerts/unsubscribe?alert=<uuid>&token=<t>` answers 303 with a
  relative `Location` (behind the proxy the app's own origin is `0.0.0.0:3000`) and lands on
  `/alerts/unsubscribe` without a POST; *Stop emails* POSTs once; on the dev server, which has no
  `ALERTS_UNSUBSCRIBE_SECRET`, the card's status line reads "Unsubscribing is not available right
  now." in the error tone; a mocked 200 shows the success tone and only *Return to market desk*
  (`-g "unsubscribe link"`). The token check and the database call are unit-tested
  (`test:chart-alert-unsubscribe`).
- **Not covered:** real PostgREST and RLS (column grants, `PT409`). The migrations are covered by
  `infra/supabase/tests/055_chart_alerts.test.sql` and `056_*.test.sql`.

## Alerts on drawn lines

`chart-line-alerts`: a selected line drawing's alarm button (`Add alert on <drawing>`) opens
Create alert as Price Crossing that line; every condition's comparator list also offers the
pane's lines (`Trendline`, `Trendline 2`, `Upper · Parallel channel`). The alert stores the line's
points (`docs/plans/line-alerts.md`).

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/chart-alerts.spec.ts -g
  "drawn line"`, then `npm run test:chart-alert-lines`.
- **States to require:** the alarm button only on line drawings of the price pane (not on a
  path, a shape or text) and `data-active="true"` while the line has an alert; the dialog opens
  with the line selected and no number field; Greater Than a line below the price fires; after
  Settings → Coordinates moves the line and **Ok**, the stored `comparator.line` has the new
  price and `triggerCount` is 0; deleting the line deletes the alert.
- **Line price:** `test:chart-alert-lines` checks every line kind and channel line against the
  painted segments on session-gapped 1D and 4H stock bars. Use a stock symbol for any manual
  check of a sloped line: crypto has no session gaps.
- **Every combination:** `npm run test:chart-alert-line-matrix` runs 1,970 line alerts (every
  line drawing and channel line, every comparison and channel operator, AND with volume, Once and
  Every time, stock 1D/4H and crypto 1m) through the chart's evaluation and the alerts service's,
  against prices read off the painted segments. `chart-alerts.spec.ts -g "every line drawing"`
  drives the alarm, dialog, follow and delete for every line drawing in the browser.
- **Email:** *Send email* is enabled for a line alert (`-g "drawn line"` checks it); the alerts
  service prices the line on the series' bars (`services/alerts`, `npm test`,
  `tests/lines.test.mts`).
- **Not covered:** a mouse drag of the line in e2e (the drag path stamps the same `updatedAt`
  the settings edit does, and the follow pass waits for the drag to end); undo after delete,
  which restores the line but not its alerts.

## Gotchas

- Signed-out charts restrict account-only timeframes and indicators. Use the account fixture
  only when that is a precondition; use auth specs when account entry is the feature.
- Fixture data proves UI transitions, not live prices, streaming health, or provider accuracy.
- Do not use store setters as a substitute for choosing a symbol in the UI.
- The paging effect re-arms on `chartPanes` changes, so a spec that never re-renders the pane
  cannot observe a retry at all. Supply renders (cursor movement) rather than waiting.
- `bar-density.spec.ts` at 390px and `candle-long-idle.spec.ts` "duplicate panes share
  bootstrap work" (3 opening requests against a limit of 2) fail on a clean checkout. Diff failures by test name against the baseline, not by
  count.
- The stock-details specs (`stock-symbols.spec.ts` and the others that mention
  `/api/asset-details`) fulfil that route themselves, so they do not prove its validation or
  provider identity rules. To drive the real route, leave it
  unmocked and export `FINNHUB_API_KEY` before `playwright test`: the web server inherits the
  shell environment beneath the config's own `env`. There is no `MARKET_DATA_URL` locally, so
  proxy `/api/stocks` to production with `page.route` for a chart with candles.


## Current stock candles during history repair

`tests/e2e/opening-bell-freshness.spec.ts` covers invalid MCD, AAPL, and NVDA daily
provider rows whose open is above the high. Each chart response comes from the market-data
provider function using daily/minute fixtures. Verify the recovered current
daily candle is visible, agrees with the watchlist/details quote, and remains
correct through timeframe selection. Provider regressions in
`services/market-data/tests/stocks-upstream.test.mts` also cover failed recovery,
invalid minute OHLCV, and the valid-row/historical/closed-session guards.
Production comparisons must record candle keys and quote timestamps: small price
differences across separately sampled requests do not prove stale candles.
Provider regressions also verify the requested ticker on both upstream URLs and
recovery using New York, Tokyo, and Hong Kong session keys. These fixtures prove
shared recovery behavior, not a live audit of every listed stock.
The spec signs in, so the alerts store reads `chart_alerts` and `chart_alert_events` on load.
The spec answers both reads with an empty list; unanswered, each is a 500 from the Supabase
proxy and fails the console assertion.

The existing data-quality PostgreSQL operations test proves recent live-chart
claims promote the corresponding tail job into the active audit lane. This is
background audit priority; browser fixtures do not prove production capacity.

`tests/e2e/weekly-price.spec.ts` includes META with a held full-history confirmation
request. Streamed canonical rows must update the visible price immediately on daily
and weekly panes, including when the opening response has not arrived. Releasing
an older bootstrap must not roll the price backward. The current candle must fall
inside the visible viewport; a price label on an empty plot is not sufficient.
The feed remains unconfirmed until the full repair completes. Inspect CDP Runtime
and Network evidence and remove generated screenshots/traces after inspection.

## Forming weekly and monthly bars at the opening bell

On 1W and 1M the newest bar belongs to the current period from the first poll of the
session, for NYSE/NYSE Arca names (VST, SPY, IWM) as well as NASDAQ ones. Before
2026-09-28 those NYSE/Arca charts showed the previous period's close for the first 15
minutes after the bell because Yahoo's period row was an empty placeholder until 09:45
New York. The rebuild from daily bars is covered by
`services/market-data/tests/stocks-upstream.test.mts` (healthy Monday, empty anchor,
absent anchor, a later session, a month, closed session, no prints yet with a stale
carried-forward volume, 429, abort), and the
earlier-anchor replacement by the Postgres case in
`services/data-quality/tests/candle-audit-postgres.test.mts`. The live check needs a
session's first 15 minutes: tap `/api/stocks/stream?series=VST|1w&series=SPY|1w&series=NVDA|1w`
from 09:30 New York and require every series' first `bars` event to end on the current
week's anchor (for example `2026-09-28T04:00:00Z`). A `bars` event carries only changed
rows (`lib/stock-stream.ts`), so read the tail after applying each batch by time.

## Impossible forming weekly and monthly bars

A 1W or 1M chart ends on the current period even when Yahoo's row for it is impossible (CMI on
2026-10-19: O 536.15, H 535.495), and its close matches 1D and the watchlist. Unit coverage:
`services/market-data/tests/forming-period-rejected.test.mts` (in session, close to close plus 15
minutes, after SIP settles, Yahoo meta naming the next session, a later session, a month, no
Alpaca, missing last-trade day, a missing earlier session with and without SIP, a later high
that makes the merged week valid, a Sunday-start month, a holiday-Monday week, a failed SIP leg,
settled-only or historical windows, budget) and
`services/data-quality/tests/candle-audit.test.mts` (the weekly audit stores the rebuilt week).
Browser coverage: `tests/e2e/opening-bell-freshness.spec.ts` runs on a Monday whose 1wk row is the
impossible day row and checks 1D, 1W and 1m against the quote. A rebuild that fails reports
`degraded`, so the `Stale` chip lights (`services/market-data/tests/gapfill.test.mts`,
`tests/e2e/pane-stale.spec.ts`). Live check: on a symbol whose market-data log shows
`invalid provider candle omitted ... interval=1w` for the current week, `/api/stocks?interval=1w`
must end on that week's anchor with the 1D close.

## Stock stream admission across a deploy

With `REDIS_URL` set, both app slots count one address's live streams in Redis (6 concurrent).
A stream renews its 60 s lease on every 20 s heartbeat, so the old slot that a deploy removes with
`docker rm -f` leaves leases that lapse within a minute. Unit coverage:
`tests/stock-stream-route.test.mts` (live streams keep their slots past one lease lifetime;
unrenewed leases free within one) and `tests/distributed-admission.test.mts`. Run the latter with
`TEST_REDIS_URL` against the pinned image from `infra/redis` to cover the real Lua.

Live check:
1. Start Next with `REDIS_URL` pointing at that Redis and
   `BACKTESTER_TRUSTED_CLIENT_IP_HEADER=cf-connecting-ip`.
2. In a Playwright context with `cf-connecting-ip` set, open six `EventSource`s to
   `/api/stocks/stream?series=AAPL%7C1d`. Chromium allows six connections per host, so send the
   over-limit request from a second context with the same address.
3. Expect:
   - a 429 for the seventh stream;
   - `ZRANGE ... WITHSCORES` on `procharting:v1:admission:stocks-stream:concurrency:ip:*` moving
     forward after a heartbeat;
   - the 429 still in place 70 s in.
4. Then `kill -9` the Next process with the streams open, restart it, and poll from a fresh
   context. Expect 429 until about 60 s after the last renewal, then 200. Stopping Redis must turn
   the request into a 503.

## Settled weekly and monthly stock bars match the daily bars

For a US stock, a settled 1W/1M bar since 2020-07-27 is the aggregate of the 1D bars the same
chart shows: first open, highest high, lowest low, last close, summed volume. Before this, the
bars came from Yahoo's own weekly/monthly feed and disagreed with 1D: SPY/QQQ/IWM/XLE/UVXY's week
of 2024-09-02 opened at the previous Thursday's close (XLE's weekly high 90.94 against daily
highs of 45, UVXY's low 22.77 against daily lows above 112), CVX's week of 2021-06-14 reached a
low of 96.31 no daily bar has, and AMC's 2020 weeks closed 1.63 times their last daily close.
The rebuild is covered by `services/market-data/tests/settled-period-rebuild.test.mts` (those
periods from production values, the SIP start, the forming period, New York midnight keys, the
full 1w/1M request including 00:30 New York after a rollover in both offsets, CVX through the SIP
check, LLY's busted 2023-01-24 week keeping Yahoo's bar, SUMAU's untraded sessions, MSN's
cent rounding, a slow SIP leg after a slow Yahoo, a backfill-sized budget, a failed SIP leg, no
Alpaca access) and the SIP-ranked write by the Postgres
case in `services/data-quality/tests/candle-audit-postgres.test.mts`. The live check, once the
deploy's audit has re-walked the series: `/api/stocks?symbol=XLE&interval=1w&endTime=1728000000000`
has week `2024-09-02T04:00:00Z` with open 44.90 and high 44.96, and summing that week's
`interval=1d` rows gives the same open, high, low, close and volume. Periods before 2020-07-27,
July 2020 and the forming period keep Yahoo's bar.

## Weekly and monthly bars east of UTC

London forex under BST and European/Asian indices draw one 1W/1M bar per period, keyed at
the exchange's own midnight as Yahoo sends it (Sunday 23:00 UTC for London), and the last
bar tracks the quote. Before 2026-09-23 the period's live row was stored separately at its
quote time and froze, so the chart showed two bars for the current period. The grouping is
covered by `services/market-data/tests/stocks-upstream.test.mts` (London week and month,
Tokyo week, New York unchanged) and the stale-row cleanup by the Postgres case in
`services/data-quality/tests/candle-audit-postgres.test.mts`. For a live check compare
`/api/stocks?symbol=USDTRY%3DX&interval=1w` with Yahoo's `1wk` response: one row per week,
no row at a quote time, last close equal to the quote. The exception is London's spring switch:
the first BST week joins the last GMT week, and on 1M March absorbs April.
