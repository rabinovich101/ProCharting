# Widget bar, watchlist and asset details

The chart's right-hand widget bar, watchlist, asset details and tab title, under `app/procharts/`.

## Ownership and the render-loop contract

- Types: `features/chart/types/watchlist.ts` and `market.ts`. Components in
  `features/chart/components/`: `widgetbar.tsx` and the page files below, `watchlist-page.tsx`,
  `symbol-performance.tsx`. `ChartWorkspace` is the only writer.
- The chart render loop is dirty-gated on "any render of `ChartWorkspace`"
  ([chart-canvas.md](chart-canvas.md)). A child with its own `useState` re-renders alone and the
  chart silently does not repaint; DOM assertions miss it because hiding a drawing changes only
  pixels. So `widgetbarPage` lives in `features/chart/state/chart-workspace-store.ts`, page tabs and
  drawings are `ChartWorkspace` state, and only the open sub-page is built.
- Local state may touch no chart pixels and no durable data; other new state is lifted or calls
  `markChartDirty()`. `useWidgetbarResizeController` runs on the `ChartWorkspaceContent` fiber, so
  resize setters re-render the workspace.

## Shell, rail and persisted chrome

- `widgetbar.tsx`: resizer, collapse toggle, open page, icon rail. The container's width is
  `getWidgetbarColumnWidth` (`lib/workspace-ui-state.ts`), TradingView's column: open, the 4px
  resize gutter, the pages box (`widgetbarWidth`, 302 by default) whose transparent 1px left
  border sits on the gutter's last pixel (`margin-left: -1px`), and the 45px rail, so the chart
  pane is the window − 350; closed, the gutter and the rail (49). The Financials header's right
  inset reads the same function. The pages box's background stops at its left border
  (`background-clip: padding-box`), so the gutter's last pixel lies over the stage like its other
  three and the translucent dark divider reads as one colour. Its right border is an inset
  `--wb-edge` shadow on a 1px padding, so it lies over the page in both themes, as a border over
  the page's own background would. The gutter, positioned, paints over
  that border and takes the pointer at all 4px; its drag (`handleWidgetbarResizeDrag`,
  `lib/use-widgetbar-resize-controller.ts`) puts the box's left edge at the pointer, 204–520. At
  phone width the pages box fills the drawer with no left border or margin, its background as
  before. Signed out, every rail button and
  the collapse toggle open the auth panel. Pages with no service (Calendars, Community,
  Notifications, Products) render a named unavailable page so the previous page does not linger.
- Help is a native `/docs` anchor: symbol URL sync uses `history.replaceState`, which can overwrite
  a client-side link mid-transition.
- `features/chart/lib/workspace-ui-state.ts` keeps open page, panel width and list/details split in
  `procharting:workspace-ui:v1`, failing soft; writes merge a partial, as the rail and two drag
  handles write independently. A bad page discards the blob (`watchlist` opens); bad sizes clamp or
  fall back. Drags clamp alike, hydrate in a mount effect (server and first render must match) and
  write once on `pointerup`. Menus and sub-tabs are session-only; saved layouts own none of this.
- `mobileWidgetDrawerOpen` is deliberately transient so a persisted desktop page does not cover a
  phone chart on load. CSS alone decides panel versus drawer.

## Object tree, data window and alerts pages

- `widgetbar-object-tree.tsx` (Object tree / Data window), `widgetbar-data-window.tsx` and
  `widgetbar-alerts.tsx`; alert mutations go to the alerts runtime
  ([chart-controls.md](chart-controls.md)).
- Object tree row actions are hidden until row hover, so tests must hover before Hide or Remove.

## Watchlist page

`watchlist-page.tsx`: the saved list, a drag handle, then the active symbol's details.

- A guest never reaches the page. For a signed-in user, menu actions and list-content edits go
  through `requireWatchlistAuth`, which also waits for persistence to be ready; row selection,
  section collapse and column-divider drags are ungated layout.
- Rows are a two-line button, or a grid in table view (`tableView`); only the grid has dividers.
- Rows sit in `.wb-row-wrap`: the remove control is a sibling overlay, hidden until hover or focus
  (DESIGN.md § Panels → Row action), since a `<button>` row cannot nest it and user widths leave it
  no grid track. The wrapper is the drag surface and carries the data attributes tests use.
- Ext% (DESIGN.md § Market session) is an ordinary column, off by default, polled only while on and
  always in the Advanced view; the extended price stays out of the row (no room; legend and details
  print it). The extended-hours details block shows only for a relay `pre`/`post` session.

## Watchlist menu (Recently used)

The "Watchlist ⌄" menu follows TradingView's: Share list, Add alert, Make a copy, Rename, Add
section, Clear list | Create new list, Upload list | RECENTLY USED | Open list… (no divider after
Share list). Spec: DESIGN.md § Watchlist menu; specimen `design/gallery/components/watchlist-menu.html`.

- **Recents** are ids only, newest first, capped at 5 (`lib/watchlist-recents.ts`, pure, tested in
  `tests/watchlist-recents.test.mts`). They live in `procharting:watchlist-recents:v1:<guest|user:id>`
  in browser storage via `lib/use-recent-watchlist-ids.ts`, not in `SavedWatchlists`: that type is the
  account row the native app shares. TradingView syncs its recents across devices; ours does not.
- **Writes** happen only when a user action opens a list: `ChartWorkspace.activateWatchlist` (Open
  list dialog, Create, Make a copy, Upload, the delete-fallback list) and `selectRecentWatchlist`.
  Hydration and the account refresh never write. The first activation on an account also records the
  list the user came from. A delete removes the id.
- **Names are resolved at render** (`resolveRecentWatchlists`), so a rename follows and a list deleted
  on another device drops out; a short history is not padded to 5. The block, with its leading
  divider, is omitted when nothing resolves (the divider above Open list… stays), as for a signed-out
  visitor with one list.
- The open list is the inverted row (`--wb-menu-current-bg/-text`); a click on any other row switches
  list and closes the menu. TradingView's hover-only favourites star is not built; we have no favourites.
- **Position.** `.wb-wlmenu--watchlists` is `position: fixed`; `WatchlistPage` writes left/top (and a
  height) in a layout effect from `lib/menu-viewport-fit.ts`: under the trigger with a 2px gap, slid
  up until its bottom edge meets the window's, then pinned to `top: 0` at window height and scrolled.
  Measured on TradingView for a 523px menu: window height 600 → top 77, 560 → 37, 520 → 0 and
  scrolling. Width follows the content between 210 and 320px, and the menu slides left rather than
  cross the right edge.
- Pinned at `top: 0` the menu covers the top bar, whose controls sit at z-index 90 while
  `.wb-container` is 40; `.wb-container:has(.wb-wlmenu--watchlists)` lifts it to 100 while the menu
  is open. Drop that rule and the first rows hide under the bar on a short window.
- Below 768px the widget bar is a drawer (mobile Menu → Watchlist) and the same menu opens inside it:
  at 390×844 under the trigger, at 667×375 pinned and scrolling. The drawer container is z-index 60 and
  the Financials view's is 44, both (0,3,0), so the lift rule is written at (0,4,0) to beat them.
  TradingView's phone web has no reachable watchlist menu; on desktop its panel was open at 700px and
  collapsed at 600px.

## Metrics menu

The details header's grid button is **Metrics**, as on TradingView
(`features/financials/components/metrics-menu.tsx`, design/DESIGN.md § Financials view). The
watchlist Advanced view, which that button used to open, stays on the watchlist's own header.

- **Gating.** `getMetricsEntry(venue, instrument)` (`features/financials/lib/metrics-entry.ts`)
  decides synchronously:
  - any venue other than `stocks` → disabled (`aria-disabled`, still focusable). The title reads
    "There are currently no metrics for this symbol". Those venues never call
    `/api/asset-details`, so they cannot wait for an instrument;
  - a stock whose `AssetDetails.instrument` is missing (details loading, a Finnhub 502, a failed
    directory lookup, a Yahoo-only listing) → Financials, and the server's `viewKind` settles it;
  - `isFundListing` (scanner-core `identity.ts`, the scanner's own rule) → Profile;
  - `stock`, `dr`, `fund` → Financials; any other type → disabled.
- **Menu.** It keeps the app's `.toolbar-menu` behaviour with `replay-menu-eyebrow` eyebrows and
  takes TradingView's look and place (`.metrics-menu`, financials.md § Styles): 32px rows, and on
  a desktop window flush under the button with its left edge 2px in from the button's; at phone
  width 6px under it, right-aligned. Its sections are FUNDAMENTALS, ANALYSIS and ASSETS.
  - Only Financials and Profile are live. Every other row is `data-unavailable` and
    `aria-disabled`, at 45% and with no hover. Funds get no Filings, Forecast, Bonds or ETFs
    rows.
  - The open view's row is committed (`aria-current`).
  - It closes through `useDismissLayer` at popup priority. Arrow keys move between rows and
    Escape returns focus to the button.
  - Its max height is measured from the viewport when it opens.
- **Signed out.** A live row opens the sign-up dialog instead of the view.
- **Opening.** Picking a row leaves focus on the page body. The view's header then moves it to
  Back to chart.
- **Phone width** (a window of 767px or less). The details header sits in the widget drawer
  (☰ Menu → Watchlist). The button is 44 × 44 there. The watchlist/details split handle reaches
  4px into the 48px header, so the button stacks over it (`position: relative; z-index: 3`) and
  keeps its top 2px. Picking a row closes the drawer.

## Watchlist membership and persistence

- `features/chart/lib/watchlist-symbols.ts` owns add, remove and ordering, pure
  (`tests/watchlist-symbols.test.mts`). A new symbol goes to the end of the last section and
  un-collapses it, because adding into a folded section reads as a dead button.
- "+" and the toolbar symbol button open one dialog; `symbolSearchMode` names the verb and only
  `handleSymbolSearchSelect` branches on it (rows and the Advanced view always chart). In watchlist
  mode it stays open with the query cleared, because adds usually come several in a row.
- `procharting:watchlist-symbol-meta:v1` caches hand-added symbols' search options, as remote
  results live only in memory and the bundle has only a ticker seed. A miss falls back to
  `createFallbackSymbolSearchOption`; the row still prices, since polls key off the venue prefix.
- `persistWatchlistLists` is `WatchlistController.replaceLists`
  (`features/chart/services/watchlist-controller.ts`): account row `public.user_watchlists` plus
  browser cache `procharting:watchlists:v2:<owner>` ([mobile.md](mobile.md) § Saved watchlists).
  Section collapse rides with the list without an `updatedAt` bump: it is layout. Display settings
  persist in `procharting:watchlist-display:v1`; a divider drag sets state per `pointermove` and
  writes storage once, on `pointerup`.

## Watchlist drag ordering

- Order is position in the list's arrays; there is no rank field. The move helpers keep unrelated
  object identity, skip timestamps on no-op drops and expand a collapsed destination.
- Drag state lives in refs and DOM attributes, since drag-over must not repaint the chart; a drop
  calls the gated `ChartWorkspace` callback once. Alt+Arrow Up/Down moves too, with a live region.

## Watchlist column widths

- `features/chart/lib/watchlist-columns.ts` owns order, default widths, clamp, grid template and
  pure `resizeWatchlistColumns` (`tests/watchlist-columns.test.mts`).
- TradingView's measured rule: a numeric divider sets the column to its left and the last visible
  column absorbs the delta; the right edge never moves. On the `Symbol | first numeric` divider the
  first numeric column absorbs it, floored at its widest rendered cell.
- The header sits outside `.wb-watchlist-body`, so the body hides its scrollbar or values would
  shift left of their labels; header and rows agree within 1px (DESIGN.md § Data table → Detached
  header). `watchlist-layout-persistence.spec.ts` asserts only that the scroller costs no row width.

## Widget bar quotes and price precision

- Polls run every 5s (visibility-aware) while the watchlist page is open: crypto one
  `/api/crypto/quotes` request per venue and 60 symbols (one failure blanks nothing else), Yahoo venues
  one `/api/stocks/snapshots` request for 50 symbols (a longer list takes turns, every 10s past 100
  stocks, 200 rows at most). The selected-symbol poll refreshes the charted symbol whether or not the
  page is open. Derived venues have no quote.
- `/api/crypto/quotes` serves all six crypto venues, first 60 symbols of a request only. When the
  upstream fails it answers its last values with `stale: true`, which never replace a streamed quote. `/tickers` routes are catalogs, not prices; `/api/binance/ticker24` is native-app only.
- `resolveWatchlistQuote()` overlays each charted pane's forming-bar close and recomputes change
  against the 24h open; with no quote yet it gives the streamed price and blank 24h stats
  ([chart-data-loading.md](chart-data-loading.md)). A streamed stock quote is not overlaid: the
  stock chart's bar arrives on a 10 s relay, so the row and the details can be up to 10 s ahead of
  the chart, its legend and the browser title.
- **Crypto rows stream.** `useLiveQuoteStream` (`lib/use-live-quotes.ts`) opens one socket per
  crypto venue on the list (`crypto-ticker-stream.ts`) while the page is open and the tab visible:
  Binance `<symbol>@ticker` (1s), Bybit `tickers.<symbol>` (snapshot plus deltas). They are not the
  chart's sockets, because Bybit refuses a request over one unknown symbol and that must not stop
  a chart; for the same reason each Bybit symbol is subscribed on its own.
- Streamed quotes live in `live-quote-store.ts`, outside React state, published at most every
  250ms, so a tick re-renders its row and the details, not `ChartWorkspace`. They outrank the poll
  for 10s (`LIVE_QUOTE_HOLD_MS`, longer than the poll's own caches); then the next poll answer
  takes over, so a dead socket falls back by itself.
- **Yahoo rows poll.** The same hook and store can stream them from `/api/stocks/ticks`, which is off
  until its data rights are verified. `stock-tick-merger.ts` orders the poll answers either way
  ([quotes-and-symbols.md](quotes-and-symbols.md#stock-ticks-apistocksticks)).
- `getPriceDecimals` (`features/chart/lib/price-format.ts`) learns decimals from feed values re-read
  at float32 precision, keeping the per-symbol maximum (minimum 2); there is no tick-size endpoint.
  `stocks`/`indices` cap at the regulated tick ($0.01 at or above $1, $0.0001 below) because odd-lot
  prints arrive finer; crypto has no tick cap. Forex, commodities and bonds use the seed catalog's
  declared tick (learning miscounts float32 values and cannot pad), though `isYahooFinanceVenue`
  still routes all five Yahoo venues over lake/SSE. One value feeds the axis, badge, crosshair,
  drawing labels, legend, buy/sell and watchlist cells.
- Cell formats (`features/chart/lib/widgetbar-format.ts`): a change borrows its price's precision;
  percents have two decimals and a U+2212 minus, performance no plus. Missing or exactly zero
  performance prints the U+2212 dash with an `srText` (a rounded zero prints `0.00%`); zero tints as
  up (TradingView's quirk).

## Asset details

- `lib/assetDetails.ts` owns classification, per-type fields (`ASSET_DETAIL_STANDARDS`), labels and
  formats. Venue decides the type; crypto futures show contract details, never spot labels.
- `ASSET_DETAILS_VENUES` is shared by the route (400 otherwise), the details effect in
  `chart-workspace.tsx` and the key-stats band in `watchlist-page.tsx`. Forex, commodities and bonds
  are typed `stock` (Day high/low labels) but are not in it, so they have no stats provider;
  indices, breadth and ratios show only `Market data`.
- `app/api/asset-details/route.ts` owns upstream calls and caching and is polled while the
  watchlist page is open; `lib/assetDetailsProviders.ts` normalizes payloads. Stock fundamentals
  need the server's `FINNHUB_API_KEY`. Details are supplementary: failure never interrupts candles,
  streams, quotes or interaction; a missing field is an em dash, never an estimate.
- Yahoo metadata owns the listing currency, as Yahoo supplies the rendered price; without it the
  route fails closed (cached result, else `502`). Finnhub data is kept only when ticker and currency
  (`GBp` ≠ `GBP`) match and, if the metric payload has fields, its symbol too (class-share-aware;
  dot/dash aliases of one class are equal). Where Finnhub folds share classes (`BRK-B` → `BRK.A`)
  the answer is `200` with empty `fields`, on purpose: Class A fundamentals are not Class B's.
- `SYMBOL_PATTERN` admits Yahoo classes (`BF-B`), COIN-M (`BTCUSD_PERP`) and Binance CJK listings
  (`\p{Lo}`, caseless, so `.toUpperCase()` still folds, unlike `\p{L}`); `.`, `-`, `_` cannot lead.
  The candle and quote routes and `?symbol=` admit the same set; change the patterns together
  ([chart-workspace.md](chart-workspace.md) § Binance CJK listings).
- `AssetDetails.instrument` (`{ type, typespecs }`) is the directory row's TradingView type, set only
  when the type and typespecs have both been written (the rule `loadPerformance` uses). It is the
  Metrics menu's gating input ([Metrics menu](#metrics-menu)). It arrived with `CACHE_VERSION` `v6`,
  so no `v5` body without it is served.
- Stock classification comes from the scanner's `/symbols/classification`
  ([scanner-engine.md](scanner-engine.md#symbol-directory-and-classification)), called beside the
  Finnhub/Yahoo fan-out, not inside `loadStockDetails`, which throws when Finnhub fails. A row with
  a sector or industry lands on `AssetDetails.classification`, never the key-stats `fields`;
  without one the pane shows the asset-class description, and a fund still gets its Performance /
  Returns kind from the row's type and typespecs. Spec: `design/DESIGN.md` § Symbol classification.
- TTLs: stocks 15 min, crypto 60s, futures 15s; stale entries are served on upstream failure. Bump
  `CACHE_VERSION` when an optional payload field is added or a normalizer or matching rule changes;
  a pattern change that only admits never-written keys needs none.
- A fresh answer sends `s-maxage` equal to its TTL; memory and Redis hits send no `Cache-Control`.
  A transient scanner lookup failure keeps a stock answer 60s in-process only, not in Redis, with a
  60s `s-maxage`, so a blip cannot show an ETF as "Performance" for 15 minutes. An unconfigured
  scanner (`SCANNER_URL` unset), a missing row or a 4xx count as answers and get the full TTL.
- Futures labels use the settle asset, min tick the quote coin; stocks and spot set no
  `priceCurrency`. Binance COIN-M reports USD (`Settlement asset` still BTC) and Bybit inverse BTC,
  so the two inverse venues are not meant to match. Dated contracts get no funding rate, unseen as
  the Binance catalogs list only perpetuals and Bybit sends none.

## Performance / Returns block

- Server, `stocks` only: `details.performance = { kind, price, total }`, from
  `computeAssetPerformance` (`lib/asset-performance.ts`) over the route's one Yahoo daily request of
  about five years, which also resolves the currency when it has no candles. Omitted without bars.
- `price` matches TradingView's `Perf.*`: last price / open(anchor) − 1 on exchange-local day
  numbers, never ms (Yahoo stamps shift across DST). 5Y anchors on the first bar on or after its
  date, unlike the rest, as TradingView does; younger listings report since-inception, and one bar
  gives nulls except YTD. The numerator is `meta.regularMarketPrice`, as TradingView divides by its
  last price; YTD reads missing on a year's first session. Tiles sit behind the 15-minute cache.
- `kind` mirrors TradingView's `isEtf` from the scanner directory row; Yahoo `meta.instrumentType`
  decides only without a usable row (alone it mislabels about 4% of ETFs). `total` (`returns` only)
  is the row's `nav_total_return.*`, relayed: no candle series reproduces that NAV series.
- The scanner's `performanceOver` (`services/scanner/src/metrics.ts`) duplicates the anchors but
  uses the last daily close, has no 3Y/5Y and returns null for young listings.
- Client, `symbol-performance.tsx` (DESIGN.md § Symbol performance), never re-derives `kind`.
  `returns` adds a `Price | Total` toggle when `total` has a value; keyed by symbol, it resets to
  Price on every switch. Pending stock details draw a skeleton; other venues draw nothing. The DOM
  title is `Performance` / `Returns` (CSS uppercases it). The grid drops to 2 columns below a 248px
  container, as a classic scrollbar in `.wb-details-body` takes width `widgetbarWidth` misses.

## Live browser title

`ChartWorkspace` derives the string: `formatChartDocumentTitle`
(`features/chart/lib/document-title.ts`, `tests/document-title.test.mts`) prints
`TICKER price ▲ +1.24% | TradingVoo` from the active symbol and `resolveWatchlistQuote()` at tick
precision, dropping change, then price, when missing. The effect depends only on that string,
restores the original title on unmount and adds no state, layout field or endpoint.

## Tests and gaps

- Details: five `stock-symbols.spec.ts` tests on `.wb-details`; `symbol-performance.spec.ts`.
- List: the `watchlist-add-symbol`, `-ordering`, `-columns`, `-layout-persistence`,
  `-extended-hours`, `-account-sync` and `-previous-close` specs. Shell: `signed-out-auth.spec.ts`;
  object tree: `drawing-timeframe-anchors.spec.ts`; alerts: `chart-alerts.spec.ts`.
- `watchlist-recents.spec.ts` drives the "Watchlist ⌄" menu's Recently used block (seven lists: cap,
  order, current row, click-to-switch, delete, reload, a 480px-high window, two tabs, the phone drawer); the other menu actions
  and the Data window have no spec, and of the ⋯ menu only the Ext% checkbox is driven. Changes
  there need a throwaway probe. Unit: `test:watchlist-recents`, `test:menu-viewport-fit`.
