# Widget bar, watchlist and asset details

The chart's right-hand widget bar: shell and rail, watchlist membership, ordering and columns, the
details block (asset details, Performance / Returns), widget-bar quotes and price precision, and the
live tab title. Paths are under `app/procharts/`.

## Ownership and the render-loop contract

- Types: `features/chart/types/watchlist.ts` (`WatchlistQuote`, `StockSessionQuote`,
  `WatchlistList`/`WatchlistSection`,
  `WatchlistColumnSettings`/`WatchlistColumnWidths`/`WatchlistDisplaySettings`) and
  `SymbolSearchOption`/`SymbolSearchCategory` beside `Candle` in `features/chart/types/market.ts`,
  shared so props name the shapes instead of redeclaring them. `ChartWorkspace` stays the only
  writer.
- Components in `features/chart/components/`: `widgetbar.tsx`, `widgetbar-object-tree.tsx`,
  `widgetbar-data-window.tsx`, `widgetbar-alerts.tsx`, `watchlist-page.tsx`,
  `symbol-performance.tsx`.

The chart render loop is dirty-gated and one marker is "any render of `ChartWorkspace`"
([chart-canvas.md](chart-canvas.md)). A child with its own `useState` re-renders alone and the chart
silently does not repaint; DOM assertions miss it because hiding a drawing changes only pixels. So:

- `widgetbarPage` lives in the workspace store (`features/chart/state/chart-workspace-store.ts`,
  default `'watchlist'`) that `ChartWorkspace` subscribes to; `widgetbarObjectTreeTab`,
  `widgetbarAlertsTab`, `strategyLabOpen`, `drawings` and `selectedDrawingId` are `ChartWorkspace`
  state; setters come down as props. Sub-pages are passed as `() => ReactNode` so only the open page
  is built.
- Allowed local state touches no chart pixels and no durable data: `SymbolPerformance`'s Price |
  Total choice, `WidgetbarAlertsPage`'s search and sort, `WatchlistPage`'s drag refs.
- `useWidgetbarResizeController` (`features/chart/lib/use-widgetbar-resize-controller.ts`) holds bar
  width, list/details split and column-drag state but runs on the `ChartWorkspaceContent` fiber, so
  every resize setter still re-renders the workspace.
- New render-affecting state in a widget component: lift it or call `markChartDirty()`.

## Shell, rail and persisted chrome

- `widgetbar.tsx`: resizer, collapse toggle, open page, icon rail (`WB_RAIL_PAGES`,
  `WB_RAIL_EXTRAS`, private). Every rail button is account-gated: signed out it calls
  `openAuthPanel` with the entry's `authLabel` instead of switching pages.
- Calendars, Community, Notifications and Products are `WidgetbarPageId` destinations with no
  service; each renders a named, accessible unavailable page so the previous page does not linger.
- Help is a native `/docs` anchor: symbol URL sync uses `history.replaceState`, which can overwrite
  a client-side link mid-transition.
- `features/chart/lib/workspace-ui-state.ts` stores the open page (`null` = closed), panel width
  (302, range 204–520px) and list/details split (0.5, range 0.15–0.85) in
  `procharting:workspace-ui:v1`, failing soft. `persistWorkspaceUiState` merges a partial over the
  stored blob, because the rail and two drag handles write independently. The page is strictly
  parsed (unreadable discards the blob and the `watchlist` default opens); sizes are advisory (clamp
  or fall back). Menus and sub-tabs are session-only; saved chart layouts own none of this.
- Width and split drags (`useWidgetbarResizeController`, above) clamp with the same defaults and
  ranges as the stored-value parser. Pointer-down captures geometry and calls `preventDefault()`;
  the drag runs on `window` `pointermove`/`pointerup`. Sizes hydrate in a mount effect (server and
  first client render match) and are written once on `pointerup` with the value re-derived from the
  up event, as the column-resize drag does at `phase === 'end'`; never per `pointermove`.
- `mobileWidgetDrawerOpen` in `ChartWorkspace` is deliberately transient so a persisted desktop page
  does not cover a phone chart on load. The responsive command palette sets page and flag; closing
  the page clears it. CSS alone decides panel versus drawer.

## Object tree, data window and alerts pages

- `widgetbar-object-tree.tsx`: "Object tree" / "Data window" page; tree rows are this pane's
  drawings, the instrument, then its indicators, each with hide and remove. Owns
  `WidgetbarObjectTreeTab`. `.wb-tree-actions` is `display: none` until `.wb-tree-row:hover`, so
  tests must hover before clicking Hide or Remove.
- `widgetbar-data-window.tsx`: the bar under the cursor (date, time on intraday only,
  OHLC/change/volume, last-day change, one section per pane indicator).
- `widgetbar-alerts.tsx`: "Alerts"/"Log" control, a toolbar per half, private 120×120 empty-state
  icons, persisted alert and log rows. Owns `WidgetbarAlertsTab`; mutations go to the alerts runtime
  ([chart-controls.md](chart-controls.md)).

## Watchlist page

`watchlist-page.tsx`: the saved list, a drag handle, then the active symbol's details.

- "Watchlist ⌄" menu: share, alert, copy, rename, add section, clear, create, upload, open. ⋯ menu:
  table view, Customize columns (Last, Change, Change %, Ext. hours change %, Volume; the headers
  read Last, Chg, Chg%, Ext%, Vol), logo, ticker vs name. A guest never reaches the page: the rail
  and collapse toggle open the auth dialog instead. For a signed-in user, menu actions and edits to
  list contents go through `requireWatchlistAuth`, which also waits for watchlist persistence to be
  ready; selecting rows, section collapse and column-divider drags are ungated layout. Sections
  collapse and rename inline; headers and rows drag.
- Rows render off `tableView`: a two-line button, or a grid whose first 12px track is the session
  badge (so it costs the name no room). Only the grid has draggable dividers.
- Rows sit in `.wb-row-wrap` so the remove control can be a sibling: the row is a `<button>` and the
  template comes from user widths, so the control can neither nest nor take a track. It overlays the
  right edge, hidden until hover or focus (DESIGN.md § Panels → Row action). The wrapper is the
  native draggable surface and carries the data attributes tests and drop routing use.
- Details read `ASSET_DETAIL_STANDARDS` through `formatAssetDetailValue`; the extended-hours block
  shows only for a relay `pre`/`post` session. `WbCaretIcon`, `getAssetStatusLabel`,
  `getBaseVolumeLabel` are private; `SymbolLogo` is imported; `getSymbolAssetType` and
  `getSymbolMarketDescription` are passed in as props.
- **Ext%** (`WatchlistQuote.extendedChangePercent`, DESIGN.md § Market session →
  `watchlist-extended-column`), off by default, is one `WATCHLIST_COLUMN_ORDER` entry between
  `changePercent` and `volume` toggled by `toggleWatchlistColumn`, so it needs no new machinery. The
  stock poll requests extended data only while it is on. The cell has its own direction tone and a
  muted `wb-none` em dash without an extended market. The extended price stays out of the row (no
  room; legend and details print it). The Advanced view always has Ext%, sortable and in CSV export.

## Watchlist membership and persistence

- `features/chart/lib/watchlist-symbols.ts` owns add, remove and ordering, pure so it is testable
  without the workspace (`tests/watchlist-symbols.test.mts`). A list is an ordered set with section
  dividers: a new symbol goes to the end of the last section and `addWatchlistSymbol` un-collapses
  it, because adding into a folded section and showing nothing reads as a dead button.
- "+" and the toolbar symbol button open one dialog; `symbolSearchMode` (`'chart' | 'watchlist'`),
  set by `openWatchlistSymbolSearch`, names the verb, and both open on an empty query.
  `handleSymbolSearchSelect` is the only branching caller; rows and the Advanced view call
  `selectSymbolSearchOption` ("chart this"). In watchlist mode the dialog stays open with the query
  cleared, because adds usually come several in a row. `SymbolSearchPanel` points `data-current`
  at `addedSymbols`, giving listed rows the "committed" accent bar.
- `procharting:watchlist-symbol-meta:v1` caches each hand-added symbol's `SymbolSearchOption`:
  `mergeRemoteSymbolResults` keeps search results in memory only and the bundle has a ticker seed.
  `resolveWatchlistSymbolOption` falls back to `createFallbackSymbolSearchOption`, so a row always
  renders and prices (polls key off the venue prefix, not the catalog).
- `persistWatchlistLists` is `WatchlistController.replaceLists`
  (`features/chart/services/watchlist-controller.ts`, built by `useWatchlistPersistence` in
  `features/chart/lib/use-watchlist-persistence.ts`): account row `public.user_watchlists` plus
  browser cache `procharting:watchlists:v2:<owner>`; legacy `procharting:watchlist-lists:v1` is
  imported once ([mobile.md](mobile.md) § Saved watchlists). Section collapse rides with the list,
  ungated and without an `updatedAt` bump: it is layout.
- Display settings persist in `procharting:watchlist-display:v1`
  (`persistWatchlistDisplaySettings`). ⋯ menu changes are gated; a divider drag is not (layout, like
  panel width): state on `pointermove`, storage once on `pointerup`.

## Watchlist drag ordering

- `WatchlistList.sections` and `WatchlistSection.symbols` already hold both orders, so no rank
  field. `reorderWatchlistSection` and `moveWatchlistSymbol` (before/after a row, or a section's
  end) keep unrelated object identity, skip timestamps on no-op drops and expand a collapsed
  destination so the moved row does not disappear.
- Native drag session: headers take section drops at their top/bottom edge and symbol drops into the
  section; row wrappers take before/after drops. The section marker spans `.wb-section-group`, so
  "after" follows its last visible row. Alt+Arrow Up/Down does the same and announces through a
  polite live region.
- Source, target, announcer and `data-drop-position` live in refs and DOM attributes, since
  drag-over must not repaint the chart. A drop calls the gated `ChartWorkspace` callback once, which
  runs the helper and `persistWatchlistLists`.

## Watchlist column widths

- `features/chart/lib/watchlist-columns.ts` owns header geometry for `ChartWorkspace` (persists),
  the resize controller (mutates) and `WatchlistPage` (template): `WATCHLIST_COLUMN_ORDER`, defaults
  (Last 73, Chg 68, Chg% 60, Ext% 60, Vol 58), the 34–200px clamp, `visibleWatchlistColumns`,
  `watchlistGridTemplate`, pure `resizeWatchlistColumns` (`tests/watchlist-columns.test.mts`).
- TradingView's measured rule: a numeric divider sets the column to its left and the last visible
  column (which has no divider) absorbs the delta; the right edge never moves.
- `Symbol | first numeric`: Symbol is `minmax(36px, 1fr)` with no stored width, so the first numeric
  column absorbs the drag while later columns stay anchored. At pointer-down its widest rendered
  cell sets a live minimum so a long price cannot overflow; at that floor or the clamp the delta is
  re-derived so the divider stops.
- The handle hangs off its header cell's right edge, so it stays on the boundary when tracks
  overflow; `overflow: hidden` on `.wb-watchlist-table` cuts its guide, hence header and list are
  siblings inside it. The header is outside `.wb-watchlist-body`, so the body hides its scrollbar
  (`scrollbar-width: none` plus WebKit), as TradingView does, or values would shift left of their
  labels; header and rows agree within 1px. Gutters are 16px (right 8px inset + 8px padding; left
  12px track + 4px). DESIGN.md § Data table → Detached header carries the rule;
  `watchlist-layout-persistence.spec.ts` asserts only that the scroller costs the rows no width.

## Cell formats (`features/chart/lib/widgetbar-format.ts`)

- `formatWbPrice` uses the symbol's precision (XRP `1.0802`); `formatWbChange` borrows its price's;
  `formatWbPercent` is two decimals; `formatWbCompact` renders `88.33 M` with U+202F.
  `formatAssetDetailValue` dispatches detail formats on top. `WB_NARROW_SPACE`, `WB_MINUS` (U+2212)
  and `wbPriceDecimals` are private.
- `formatWbPerformance`: two decimals, `toLocaleString('en-US')` thousands (`1,746.78%`), U+2212
  minus, no plus. Missing or exact zero prints the U+2212 dash (not `WB_NO_VALUE`'s em dash) with an
  `srText`; non-zero rounding to zero prints `0.00%`. `getWbPerformanceTint` → `{ tone, level }`:
  ≥10 high, ≥5 medium, else low; zero is up/low (TradingView's quirk); missing is `null`.

## Widget bar quotes and price precision

- Polls run every `WIDGETBAR_QUOTE_POLL_MS` (5s, visibility-aware) while the watchlist page is
  open. Crypto: the active list plus the charted symbol, grouped by venue, each venue polling
  `/api/crypto/quotes?venue=&symbols=` on its own (one failure blanks nothing else). Yahoo venues:
  one `/api/stocks/snapshots` request over the active list's members only. The charted symbol is
  refreshed by the selected-symbol poll (see Live browser title), which runs whether or not the
  page is open. Derived venues have no quote.
- `/api/crypto/quotes` serves all six crypto venues (4s cache, max 60 symbols). Binance spot takes a
  list; Binance futures/COIN-M and Bybit serve one symbol or the book, so the route filters the
  book. Bybit's fractional `price24hPcnt`/`prevPrice24h` become `priceChange`/`priceChangePercent`.
  `/tickers` routes are catalogs, not prices; `/api/binance/ticker24` serves only the native app.
- `resolveWatchlistQuote()` overlays `liveLastBySymbol` (each charted pane's forming-bar close) and
  recomputes change against the 24h open (`polledLast - polledChange`), so a symbol never shows two
  prices; with no quote yet it returns the streamed price with blank 24h stats. Off-chart symbols
  keep the polled quote (nothing contradicts them, so no extra sockets). See
  [chart-data-loading.md](chart-data-loading.md).
- `getPriceDecimals(symbol, value)` (`features/chart/lib/price-format.ts`) learns decimals from
  tick-aligned feed values and keeps the per-symbol maximum (minimum 2), so a round tick cannot
  narrow the display; one rule for crypto and equities, no tick-size endpoint. Values are re-read at
  float32's ~7 significant digits first (Yahoo sends `190.01` as `190.00999450683594`).
  `stocks`/`indices` (`isEquityVenue`) cap at the regulated tick ($0.01 at or above $1, $0.0001
  below) because odd-lot prints arrive finer; crypto has no tick cap, only the `MAX_PRICE_DECIMALS`
  (8) bound every venue shares, and learns from its exact decimal strings. Forex, commodities and
  bonds use the seed catalog's declared tick: learning miscounts float32 values and cannot pad
  (`1.35340`). `isYahooFinanceVenue` still picks the lake/SSE transport for all five. One value
  feeds the axis (and its measured width), last-price badge, crosshair, drawing labels, OHLC legend,
  buy/sell buttons and every watchlist cell.

## Asset details

- `lib/assetDetails.ts` owns classification, ordered fields per type (`ASSET_DETAIL_STANDARDS`),
  labels and formats. Venue decides: Yahoo-backed is `stock`, Binance/Bybit spot is crypto, Binance
  USD-M/COIN-M and Bybit linear/inverse are futures. Crypto futures are searchable under Futures and
  Crypto but show contract details, never spot labels. The block shows live price/change, session
  status and day/24h range, then the type's fields; the futures schema has optional contract size
  and expiry for a later traditional-futures provider.
- `ASSET_DETAILS_VENUES` (stocks, Binance/Bybit spot, four crypto futures venues) is shared by the
  route (400 otherwise), the details effect in `chart-workspace.tsx` (no request, loading cleared)
  and the key-stats band in `watchlist-page.tsx` (`hasKeyStats`). Forex, commodities and bonds are
  typed `stock` for Day high/low labels but have no stats provider; indices, breadth and ratios
  show only `Market data`.
- The effect runs while the watchlist page is open, polling every 60s (15s for futures). Details are
  supplementary: failure never interrupts candles, streams, quotes or interaction; missing fields
  render an em dash, never an estimate. Saved layouts, Supabase, auth and renderer packages are
  untouched; stock fundamentals reuse the server's Finnhub key.

`app/api/asset-details/route.ts` owns upstream calls and caching; `lib/assetDetailsProviders.ts`
normalizes Finnhub profile/metrics (market cap and shares in millions), CoinGecko and Binance/Bybit
ticker/contract payloads into `AssetDetails`.

- Yahoo chart metadata, fetched in the same parallel batch, owns the listing currency, because Yahoo
  also supplies the rendered price. Finnhub data is kept only when its profile ticker and populated
  metric symbol match through the class-share-aware matcher and currencies match exactly (`GBp` ≠
  `GBP`), rejecting cross-market (`SKHY`/`000660.KS`) and share-class (`BRK-B`/`BRK.A`) collisions;
  dot/dash aliases of one class are equal. Without a Yahoo currency the route fails closed: cached
  result, else `502`.
- `SYMBOL_PATTERN` = `^[A-Z0-9\p{Lo}][A-Z0-9\p{Lo}._-]{0,29}$` (`u`); `.`, `-`, `_` cannot lead. `-`
  admits Yahoo classes (`BF-B`), sent to Finnhub unchanged (it echoes `BF.B`, which the matcher
  accepts); where Finnhub folds classes into one listing (`BRK-B` → `BRK.A`) the answer is `200`
  with empty `fields`, on purpose: Class A fundamentals are not the Class B chart's figures. `_`
  admits COIN-M (`BTCUSD_PERP`). `\p{Lo}` admits Binance CJK listings; `Lo` is caseless so
  `.toUpperCase()` still folds, unlike `\p{L}`. CoinGecko and fapi accept those symbols as-is. The
  candle and quote routes and `?symbol=` admit them the same way; change the patterns together
  ([chart-workspace.md](chart-workspace.md) § Binance CJK listings).
- Classification: for stocks the route calls `fetchSymbolClassification` (the scanner's
  `/symbols/classification`, see
  [scanner-engine.md](scanner-engine.md#symbol-directory-and-classification)) beside the
  Finnhub/Yahoo fan-out, not inside `loadStockDetails`, which throws when Finnhub fails.
  The row merges onto `AssetDetails.classification`, not `fields` (the key-stats table), and only
  when it has a sector or an industry (`toClassification`); an unclassified fund still gets its
  Performance / Returns kind from type and typespecs. The pane shows `sector · industry` under the
  name, else the asset-class description (`Stocks · Equity`, `Crypto · Spot`). Spec:
  `design/DESIGN.md` § Symbol classification.
- TTLs: stocks 15 min (`STOCK_CACHE_MS`), crypto 60s, futures 15s; stale entries are served on
  upstream failure. Memory and Redis keys are `CACHE_VERSION:venue:symbol:base` (`v5`). Bump the
  version when an optional payload field is added or a normalizer or identity-matching rule
  changes, so a deploy cannot reuse older normalized entries; a pattern change that only admits
  never-written keys needs none.
- A fresh answer sends `s-maxage` equal to its cache time; memory and Redis hits send no
  `Cache-Control`. When the scanner directory lookup fails transiently (5xx, timeout, refused), a
  stock answer is kept 60s in-process only, not in Redis, with a 60s `s-maxage`, so a scanner blip
  cannot show an ETF as "Performance" for 15 minutes. An unconfigured scanner (`SCANNER_URL`
  unset), a missing row or a 4xx count as answers and get the full TTL.
- dapi returns COIN-M `ticker/24hr` and `premiumIndex` as one-element arrays, unwrapped; funding
  rate, next funding time and mark price come from `premiumIndex`.
- Futures labels use `currency`, except `priceCurrency` fields (min tick), which use the quote coin
  (Bybit `quoteCoin`, Binance `quoteAsset`). `currency` is the settle asset except on Binance
  COIN-M, where it is USD: volume = `baseVolume` × mark, open interest = contracts × contract size
  (100 USD for `BTCUSD_PERP`), `Settlement asset` still BTC. Bybit inverse stays BTC, as its
  `turnover24h`/`openInterestValue` are; the two inverse venues are not meant to match. Dated
  contracts get no funding rate (Binance sends `0`); this has no visible effect, as the Binance
  catalogs list only perpetuals and Bybit sends an empty `fundingRate` for dated contracts. Stocks
  and spot set no `priceCurrency`.

## Performance / Returns block

Server, `stocks` only: `details.performance = { kind, price, total }`, apart from `fields`. One
Yahoo daily request over `ASSET_PERFORMANCE_LOOKBACK_MS` (1826 + 14 days) gives currency and tiles
(metadata still resolves the currency when the window has no candles); `computeAssetPerformance`
(`lib/asset-performance.ts`) degrades on its own and the field is omitted without usable bars.

- `price` matches TradingView's `Perf.*`: last price / open(anchor) − 1 on exchange-local day
  numbers (`meta.exchangeTimezoneName`; never ms, Yahoo stamps shift across DST). With L the last
  bar's date: 1W/1M/3M/6M/1Y/3Y anchor on the last bar on or before L − 7/30/90/180/365/1095 days,
  5Y on the first bar on or after L − 1826 (TradingView itself is inconsistent here), YTD on the
  first bar of L's year. Younger listings report since-inception; one bar gives nulls except YTD.
- Numerator `meta.regularMarketPrice`, since TradingView divides by its last price: on the last
  bar's session it replaces the (rounded) close; on a later session, whose row Yahoo leaves
  null-filled while it trades, it is a new open-less last bar (YTD on a year's first session reads
  missing); older or non-positive is ignored. Served behind the 15-minute cache, so tiles are not
  live.
- `kind` follows TradingView: `getTradingViewPerformanceKind(type, typespecs)` mirrors its `isEtf`
  (`fund`+`etf`/`mutual`, `stock`+`fund`+`etf`, `structured`+`etn` → `returns`; all else, closed-end
  funds and unit trusts included → `performance`) from the scanner directory row. Yahoo
  `meta.instrumentType` decides only with no row, a failed lookup, a row whose type is null or
  `null` typespecs (alone it mislabels about 4% of ETFs). `total` (`returns` only) is the row's
  `nav_total_return.*`, relayed, not computed: it is TradingView's NAV series with distributions
  reinvested, which no candle series can reproduce
  ([scanner-engine.md](scanner-engine.md#symbol-directory-and-classification)).
- The scanner's `performanceOver` (`services/scanner/src/metrics.ts`) duplicates the anchors but
  uses the last daily close, has no 3Y/5Y and returns null for young listings.

Client, `symbol-performance.tsx` (DESIGN.md § Symbol performance), never re-derives `kind`:
`performance` shows `1W 1M 3M 6M YTD 1Y`; `returns` shows `1M 3M YTD 1Y 3Y 5Y` plus a
`Price | Total` radiogroup when `total` has a value. Title text is `Performance` / `Returns`; the
section band uppercases it. `<SymbolPerformance key={activeSymbol}>` remounts per symbol, resetting
to Price even between cached symbols. Pending stock details draw `SymbolPerformancePending` (title
pill, six 40px skeletons, `aria-busy`); other venues draw nothing. The grid drops from 3 to 2
columns below a 248px container, because a classic scrollbar in `.wb-details-body` takes width
`widgetbarWidth` does not know about. Ink: `--wb-perf-*` on `.chart-terminal`; dark is app tokens at
8/16/24% tint (4.5:1 for the pink ink), light TradingView's hexes at 10/20/30%.

## Live browser title

`ChartWorkspace` derives one title string from the active symbol and `resolveWatchlistQuote()`
(streamed price, provider daily/24h percent). `formatChartDocumentTitle`
(`features/chart/lib/document-title.ts`) strips venue prefixes, reuses tick precision and prints
`TICKER price ▲ +1.24% | ProCharting` (`▼ -1.24%`, `• 0.00%` under 0.005%); missing change drops to
ticker and price, missing price to ticker. The selected-symbol poll (`/api/stocks/snapshots` or
`/api/crypto/quotes`) runs for every real instrument whether or not the watchlist is open; derived
symbols keep the fallback. The effect depends only on the string and restores the original title on
unmount; it adds no state, layout field or endpoint. `tests/document-title.test.mts` covers the
formatter.

## Tests and gaps

- Details: five `stock-symbols.spec.ts` tests on `.wb-details` (stock/crypto/futures; no
  `/api/asset-details` request for forex/commodity/bond and `Market data` as the only band; null
  snapshots give `^TNX` all `—`, no volume row for `EURUSD=X`, `GC=F` real volume).
  `symbol-performance.spec.ts`: strings, geometry, switch and reset, no-total and first-session
  tiles, skeleton, crypto gate, both themes.
- List: `watchlist-add-symbol.spec.ts` (add, several adds in a row, the already-added mark, reload
  survival, remove); `watchlist-ordering.spec.ts` (symbol moves within and across sections, section
  order, Alt+Arrow, reload persistence); `watchlist-columns`, `-layout-persistence`,
  `-extended-hours`, `-account-sync`, `-previous-close` specs. Shell: `signed-out-auth.spec.ts`;
  object tree: `drawing-timeframe-anchors.spec.ts`; alerts page and Log tab: `chart-alerts.spec.ts`.
- No spec opens the Data window or drives the "Watchlist ⌄" menu actions; of the ⋯ menu only the
  Ext% checkbox is driven. Changes there need a throwaway probe.
