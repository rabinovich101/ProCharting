# Watchlists

Users add and remove symbols in the chart's right panel and expect list contents and
panel layout to remain after a reload.

## Sub-features

- `watchlist-add`: add symbols without changing the charted market.
- `watchlist-duplicate`: prevent adding a listed symbol twice.
- `watchlist-remove`: remove a symbol from its row.
- `watchlist-persistence`: retain symbols, collapse state, width, and split after reload.
- `watchlist-daily-change`: use the official previous regular-session close, including when daily candles are incomplete.
- `watchlist-details`: the selected symbol's details widget; key stats appear only for venues
  `/api/asset-details` serves. A day range or volume Yahoo does not publish prints `—`; forex has no
  volume row.
- `watchlist-details-performance`: the details pane's last section, TradingView's Performance (stocks) / Returns (ETFs, with a Price | Total switch) tiles.
- `watchlist-live-ticks`: crypto rows tick from the venues' sockets (stock rows poll;
  their stream is off, see Stock ticks); a changed price takes the up/down colour, then its changed digits keep it.
- `watchlist-recents`: the "Watchlist ⌄" menu's RECENTLY USED block: the five lists opened last, newest first; older lists only through `Open list…`.

## How to get to it (user POV)

- Open `/` and use the watchlist in the right panel.
- Choose `Add symbol`; to remove a symbol, hover its row and use its remove control.
- Collapse a section or drag a panel divider to change the panel layout.

## Driving it with Playwright

Preconditions: the existing suites use `signInAsTestUser` and saved-watchlist fixtures.
Symbol-add tests use the bundled catalog and stub remote search responses.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/watchlist-add-symbol.spec.ts tests/e2e/watchlist-layout-persistence.spec.ts --trace on`.
- **Add:** click the button `Add symbol`, fill `Search symbols` with `MSFT`, and click
  the matching `.symbol-search-result`. Require a visible `.wb-row-name` of `MSFT`,
  one stored `STOCK:MSFT`, and an unchanged `Symbol search` button on the chart.
- **Duplicate:** search for `MSFT` again. The existing row is marked current; choosing it
  must leave only one stored occurrence.
- **Reload:** close the dialog with Escape and reload. Require the same single MSFT row.
- **Remove:** hover the MSFT row, click `Remove MSFT from Watchlist`, and require both
  the row and its stored symbol to disappear while the chart selection remains unchanged.
- **Layout:** click `.wb-section-row`, or drag `.wb-resizer` / `.wb-widgethandle` using
  their measured bounding boxes. Reload and verify collapse state or retained geometry. With a
  page open the column is the window − 350: the 4px `.wb-resizer` at window − 350, the 302px
  `.wb-pages` from its last pixel (`watchlist-layout-persistence.spec.ts`).
- **Columns:** run `watchlist-columns.spec.ts`. Wait for a watchlist row before measuring the
  header: it moves up 28px when the rows replace the "Loading watchlists…" line above it.
- **Proof:** capture the action, visible rows, unchanged chart, and post-reload result.
  Use the suite's `watchlistSymbols` read as corroborating storage evidence.

## Watchlist menu: Recently used

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/watchlist-recents.spec.ts --trace on`,
then `rtk pnpm --dir app/procharts run test:watchlist-recents` and `... run test:menu-viewport-fit`.
The spec signs in, stubs `user_watchlists` with seven lists (`Watchlist`, `Sectors`, `Asia`,
`governmentBonds`, `FUTURES`, `Crypto majors`, `Earnings week`) and no history.

- **No history:** click the button `Watchlist`. The menu `Watchlist actions` has no `Recently used`
  text, no `menuitemradio` row and two separators; `Open list…` is present.
- **Fill and cap:** open each list through `Open list…` → `.watchlist-open-row`. The block lists five
  `menuitemradio` rows, newest first (`Earnings week`, `Crypto majors`, `FUTURES`, `governmentBonds`,
  `Asia`) and three separators; `Watchlist` and `Sectors` are only in the dialog.
- **Current row:** the open list has `aria-checked="true"` and a filled background; the others are
  transparent.
- **Click:** a row switches the list (`.wb-title-text`), closes the menu and moves to the top.
- **Delete:** `Delete <name>` in the dialog removes the row; the block is not refilled.
- **Reload:** the order and the open list survive `page.reload()`.
- **Short window:** with five recents the menu is 523px tall. At a window height 30px under its bottom
  edge it slides up until its bottom edge equals the window height; at 480px it is pinned at
  `y: 0`, 480px high, scrolls, shows `Share list` above the top bar (check with `elementsFromPoint`,
  not a screenshot) and `Open list…` is reachable by scrolling.
- **Phone drawer:** at 667×375 with touch, `.mobile-menu-command` → `button.account-row` `Watchlist`
  opens the widget drawer; the menu pins at `y: 0`, 375px high, and its `Share list` row is the topmost
  element at its centre (the drawer's z-index 60 is lifted to 100 while the menu is open). At 390×844 the
  523px menu fits under the trigger. The Financials view sets `data-workspace-view="financials"` on
  `.chart-stage` (z-index 44 on `.wb-container`); the lift must still read 100.
- **Two tabs:** a second tab in the same context that opens a list adds to the first tab's history
  (`storage` event plus a storage re-read at write time) instead of replacing it.
- **Reference:** TradingView hides this block for a guest with one list. To see it without an
  account, set `localStorage['tradingview.symbollist.recents']` on `tradingview.com/chart` to hot-list
  tokens (`{type:'hot', id, exchange, group}`) before load; the cap is `.slice(0, 5)` in its
  `recentSymbolListsService.add`. Phone web has no reachable watchlist panel.
- **Limits:** recents are browser storage per account, so another browser starts empty; the favourites
  star is not built. The e2e stub proves the client; the account row is unchanged by this feature.

## Live ticks

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/watchlist-live-ticks.spec.ts --trace on`,
then `rtk pnpm --dir app/procharts run test:live-quotes`.
The spec signs in, answers `/api/crypto/quotes` with one fixed price and plays Binance's ticker
socket with `page.routeWebSocket`, sending ETHUSDT prices.

- **Tick:** `2,400.00` → `2,400.57`. `.wb-col-last .price-flash` gets `is-up is-lit` (the whole number
  in the Chg cell's colour), then `is-up` with only `.price-flash-tail` (`57`) coloured. Chg and Chg%
  move with it.
- **Poll:** the next poll answer (still `2,400.00`) must not pull a fresh streamed price back.
- **Advanced view** ticks too. **Reduced motion** keeps the coloured digits and drops the 500ms step.
- **Live:** signed in with no mocks, BTCUSDT or ETHUSDT must change about once a second.

## Stock ticks

The feed is off unless the server runs with `STOCK_TICKS_ENABLED=1`; do not set it on a deployment
before its data rights are verified (`docs/architecture/quotes-and-symbols.md`, Stock ticks).

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/watchlist-stock-ticks.spec.ts --trace on`,
then `rtk pnpm --dir app/procharts run test:live-quotes`, `... run test:stock-stream-route` and
`... run test:stock-snapshots`. The spec signs in on `/?symbol=STOCK:AAPL`, answers
`/api/stocks/snapshots` itself (`ticks: true`) and plays `/api/stocks/ticks` with a fake response body.

- **Off:** with `ticks: false` the rows follow the poll and no stream is requested. A provider that
  answers yesterday's figures for over two minutes (virtual clock) must not change Last or Chg%.
- **Waiting for a poll:** use the fixture's `nextAnswer()`, which waits for an answer made after the
  call. An answer already on its way carries the old figures, and the next one is 5 s off.
- **Regular trade:** AAPL `337.33` → `337.35` colours the changed digit; Chg and Chg% follow from the
  snapshot's `previousClose`. AAPL is charted too, and its older bar must not win. A trade reported
  late changes nothing.
- **Post-market trade:** MSFT's Ext% moves; Last and Chg% do not. A `regular` trade while the
  snapshot says `post` changes nothing.
- **Poll:** an older poll answer does not pull a tick back; a row without ticks follows the poll.
- **Long list:** the 51st stock has a polled quote and ticks.
- **Closes, late and lagging polls, corrected closes, delayed and repeated trades, day range, expiry:**
  `tests/stock-tick-merger.test.mts`, with New York session times.
- **Load on Yahoo:** `tests/stock-snapshot-load.test.mts` runs the real poll schedule and route on a
  virtual clock: list lengths, slow and failing answers, repeated list edits.

### Native app

Run in `app/mobile`: `pnpm test` (`quote-book.test.mts`) and
`pnpm exec playwright test watchlist-live-ticks`. Then open the app in the iOS Simulator
(`pnpm start:expo-go`) and scroll to Crypto: BTCUSDT changes about once a second with the same two
steps. With the app in the background, `lsof -nP -a -p <Expo Go pid> -iTCP:9443` lists no socket;
back in front it lists one. BTCUSDT's symbol page follows the same quote, without the flash.

Scrolled halfway, the list must stay put when **Refresh** is pressed and through a 30s refresh (the
**Fetched** time changes, the rows do not move). Only a pull from the top shows the spinner.
`watchlist.spec.ts -g "only a pull"` covers what the list is told; the movement itself is iOS only.

## Daily stock percentage

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/stock-daily-change.spec.ts --trace on`.
The authenticated fixture opens ALAB, adds it through **Add symbol**, and switches
daily to weekly and back. Require the watchlist and selected details to keep
`363.46`, `+22.72`, and `6.67%` while the weekly legend reports its separate weekly
move. Inspect the attached CDP Runtime/Network diagnostics and weekly screenshot,
then clean the generated screenshot and trace. Quotes and candles are mocked;
`tests/stock-snapshots.test.mts` verifies the actual route against null, missing,
and complete provider rows, premarket placeholders, exchange dates, and overnight
futures. Live provider evidence is recorded in `docs/verification/alab-quote-audit.md`.
The same suite pins the failure statuses. A request whose every symbol has no quote
(Yahoo `Not Found`, or no official price and previous close) answers 404 `NOT_FOUND` with
`unavailable: [{symbol, reason}]`. Any timeout or provider error keeps a 502. The last
in-process answer still wins over both. Every failed symbol lands in one
`stock_snapshot_failures` warn line per 15 minutes (`service=app&query=stock_snapshot_failures`).

## Selected-symbol details

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/stock-symbols.spec.ts --trace on`.
Its four `.wb-details` tests cover stock, crypto spot, futures, and forex/commodity/bond.
`/api/asset-details` is stubbed and answers every venue, so a request the real route would
reject never shows in the UI. The forex/commodity/bond test therefore counts requests instead.
It picks EURUSD=X (Forex tab), GC=F (Futures tab) and ^TNX (Bonds tab), requires `Market data`
as the only `.wb-details-stats-title` and the asset-class line (`Forex · Spot`), and uses a
later AAPL request as the ordering barrier before asserting that no forex, commodities or bonds
request was sent.

For network evidence against the real route, run `next dev` on 3100 with the e2e Supabase env
and a fabricated session in `sb-127-auth-token`, then deep-link `/?symbol=FOREX:EURUSD=X`,
`COMMODITY:GC=F` or `BOND:^TNX`. The DevTools network list must show no `/api/asset-details`
request for those venues; the route itself still answers 400 for them by design.

A fifth test, `market data prints the day range and volume Yahoo does not publish as dashes`,
deep-links `BOND:^TNX`, `FOREX:EURUSD=X` and `COMMODITY:GC=F`, stubs `/api/stocks/snapshots` per
symbol with the route's null shape, and requires the `Market data` rows exactly: `^TNX` reads
`Day high —`, `Day low —`, `Volume —`; `EURUSD=X` has a real range and **no** volume row; `GC=F`
keeps `Volume 137.07 K`. It waits for `.wb-details-price` first, because a dash printed before the
quote lands would pass a dash-only check. The stub proves only the client side. The route's side
is `npm run test:stock-snapshots` (Yahoo placeholder zeros become null; `^IRX`'s real 0, `CL=F`'s
negative print, an equity's 0 volume and `^GSPC`'s aggregate volume survive). For live proof, curl
the local route with `symbols=%5ETNX,EURUSD%3DX,%5EGSPC,%5EVIX,ZN%3DF`: expect `null` range and
volume for `^TNX`, `null` volume for `EURUSD=X` and `^VIX`, and real figures for `^GSPC` and
`ZN=F`. The advanced view (Vol sort, Download CSV) must group and blank the null volumes, not
print `NaN`. See "Unpublished day range" below for the unmocked-route check.

## Dot-form class shares and units

`BRK.B` (a symbol-search seed in `STOCK_SEEDS`) and units such as `AAC.U` are `BRK-B` and `AAC-UN` at Yahoo. The app's
Yahoo builder (`fetchYahooChartData`, behind snapshots, asset-details and the session chart) asks
for the key as given. Only after a symbol-level `Not Found` does it retry once in Yahoo's
spelling. Exchange suffixes (`LI.V`, `F5SIE.DE`) are asked once, as given.

- **Run:** `npm run test:stock-snapshots` in `app/procharts`. It covers BRK.B with the remembered
  spelling, AAC.U under `AAC-UN`, LI.V and F5SIE.DE asked once, a `Bad Request` and a 503 not
  respelled, and an unknown dot key asked in both spellings and left out.
- **Live:** with `next dev` on 3100 and no market mocks,
  `/api/stocks/snapshots?symbols=BRK.B,AAC.U,F5SIE.DE,LI.V` must return all four under the
  requested keys; before the fix it answered 502 for BRK.B and AAC.U. Deep-link
  `/?symbol=STOCK:BRK.B` and `/?symbol=STOCK:AAC.U`; `.wb-details-price` must show a price, not
  `—`. The route check is the one that separates the fix: when a lake serves the chart
  (`MARKET_DATA_URL` set, or `/api/stocks` proxied to production), the details price can fall
  back to the pane's last close while the snapshot still fails.
- `stock-symbols.spec.ts`'s `installMarketMocks` answers every snapshot with AAPL, so BRK.B looks
  fixed under it whether or not it is.

## Details performance tiles

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/symbol-performance.spec.ts --trace on`.
The signed-in fixture deep-links `/?symbol=STOCK:<ticker>` and switches symbols through
**Symbol search** → **Stocks**. `/api/asset-details` is stubbed per symbol with the route's
`details.performance` shape (`kind`, `price`, `total`), so the spec proves the pane, not the
arithmetic (`test:asset-details` covers that) or the ETF classification (server-side).

- **Stock:** `.wb-details-perf-title` reads `Performance` (the band uppercases it); tiles
  `1W 1M 3M 6M YTD 1Y`, values with U+2212 minus and comma thousands (`1,746.78%`); tint from
  the raw value (`9.996` prints `10.00%` on `data-level="medium"`); no radiogroup.
- **ETF:** `Returns`, tiles `1M 3M YTD 1Y 3Y 5Y`, radiogroup `Return basis`. `Price` is checked
  first; click **Total** for the NAV values; arrow keys move choice and focus together, wrapping;
  Space/Enter select. Any symbol change, including back to a cached one, starts on Price.
- **No total / empty tiles:** no radiogroup when `total` is `null`. An all-null result still
  renders six `−` tiles (`dd[data-empty="true"]`, sr-only `no data`); a first-session listing has
  five and a YTD value (TLIE's stubbed YTD is an exact zero: `−` on the up/low fill, sr-only
  `0.00%`).
- **Pending:** hold the stocks-venue details request. `.wb-details-perf[aria-busy="true"]` holds a
  title pill and six 40px skeletons on the same grid, with no group role; crypto draws nothing.
- **Geometry and ink:** 3 columns at the default 302px widget (2 below a 248px grid), tiles 40px
  tall with 8px gaps, value at tile top + 4, label at + 22. Light resolves to TradingView's hexes
  (`#089981`, `#f23645`, `#22ab94`/`#f7525f` at 10/20/30%, `#2962ff` toggle); dark to the app
  tokens at 8/16/24%. Switch themes through the persisted layout plus a reload.
- **Server side, outside the browser:** `npm --prefix app/procharts run test:asset-details` covers
  the formula, Yahoo's last price as the numerator (same-session close replacement, a later
  session moving L, stale or non-positive prices ignored), the block kind from the directory row
  with Yahoo as the fallback, and the cache rule: a scanner 5xx or timeout keeps the answer 60s in
  process with no Redis write, while an unset `SCANNER_URL` or a scanner 4xx caches the full 15
  minutes (`tests/asset-details-route-unconfigured.test.mts`). The directory SQL (typespecs `'{}'`
  vs NULL, SQL NULL vs jsonb `null` NAV, the widened select) is
  `services/scanner/tests/symbol-directory-postgres.test.mts`; it skips unless
  `SCANNER_SYMBOL_DIRECTORY_TEST_DATABASE_URL` points at an empty disposable database.
- **Not covered:** the live route against real Yahoo bars and a real directory row; the e2e server
  cannot download Rubik, so text widths use the fallback font.

## Gotchas

- **Missing previous-session candle regression:** run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/watchlist-previous-close.spec.ts --trace on`. The fixture obtains tickers from the actual snapshot route with mocked Yahoo hourly metadata and incomplete daily rows. Verify ALAB, MSFT, and MCD watchlist prices and signed changes, including uncharted rows, selected-symbol details, and timeframe changes. Inspect CDP Console/Network diagnostics and screenshots, then clean generated artifacts. Live comparisons and feed-delay limits are recorded in `docs/verification/watchlist-percentage-audit.md`.
- Snapshot baselines come from hourly `meta.previousClose`, never the request-window `chartPreviousClose` or an older valid daily candle. Missing daily evidence yields an undated baseline; missing official quote metadata leaves that symbol unavailable or on its existing cached quote.
- **Unpublished day range:** Yahoo sends a `0`/`0` day range for the Treasury yields (`BOND:^TNX`, `^TYX`, `^FVX`, `^IRX`). The snapshot route returns `highPrice: null, lowPrice: null` when a key is absent or a positive last price lies outside the range (a real `0`, such as `^IRX` at a 0 print, is kept), and the details panel's Market data band must print `Day high —` and `Day low —`, never `0.000` or the last price. `test:stock-snapshots` covers the route. For the panel, open `/?symbol=BOND:%5ETNX` signed in with `signInAsTestUser` against the unmocked snapshot route and compare `.wb-details-stat-row` with `INDEX:^GSPC`, which keeps a real range. Its volume is null too; see "Unpublished volume" below.
- **Unpublished volume:** Yahoo sends `regularMarketVolume: 0` for symbols that publish no volume (the yields, `^VIX`, `^RUT`, `^FTSE`, FX pairs such as `EURUSD=X`) and omits it for `DX-Y.NYB`. The route returns `volume: null, quoteVolume: null` when the field is absent, or when it is 0 on an `INDEX` or `CURRENCY` instrument and no hourly bar in the 5-day lookback has volume. A 0 with volume on an earlier bar stays 0 (an untraded session), and so does an equity's or future's 0 with no bars traded (a long halt). `test:stock-snapshots` covers both sides. In the browser: the details panel prints `Volume —` for `^TNX` while `INDEX:^GSPC` keeps a compact value, and `FOREX:EURUSD=X` has no volume row; the watchlist Vol column prints `—` for `^TNX`, `^VIX` and `EURUSD=X`. In the Advanced view, sort by Volume both ways: rows without volume sit together at the low end, and the rows with volume stay in numeric order. Export CSV: those rows have an empty Volume cell, never `NaN` or `0`.

- `Add symbol` and `Symbol search` share a dialog but have different user outcomes.
- Remove controls appear on hover; assert their accessibility label after hovering.
- Browser-local persistence does not prove another device receives the update. For sync
  changes also inspect `watchlist-account-sync.spec.ts` and report its mocked boundary.
