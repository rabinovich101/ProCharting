# Quotes, market sessions and symbol catalogs

How stock, index and breadth instruments are identified, quoted and found: Yahoo snapshots and
session quotes, the pane `Stale` chip, the price flash, symbol search with logos and exchange marks,
and the derived market breadth symbols. Paths under `app/`, `features/`, `lib/`, `tests/` and
`public/` are in `app/procharts/`; `services/`, `docs/`, `design/` and `infra/` are at the repo
root.

## Stock and index instruments

- Stocks are app-local `SymbolSearchOption` entries prefixed `STOCK:`; Yahoo indices use `INDEX:`
  (`STOCK_SYMBOL_PREFIX`, `INDEX_SYMBOL_PREFIX` in `features/chart/lib/symbol-venue.ts`). Both
  share the same-origin Yahoo candle, snapshot and SSE routes. Prefixes are internal routing; the
  dialog and command bar show only the public ticker.
- Snapshots and extended-session quotes are Yahoo server calls; search is directory-first with
  Yahoo as fallback (see Symbol search). Historical and regular-session candles are authoritative
  only once the market-data lake stores them; HTTP, SSE and MCP fail closed when the lake is
  unavailable and never serve a direct row. Alpaca US equity history is SIP, not IEX; live and
  forming candles stay Yahoo whole rows until SIP is entitled and calendar-complete.
  Regular-session hourly bars anchor at 09:30 New York and respect early closes; higher aggregates
  keep Yahoo-compatible keys; Yahoo 4H/8H/12H aggregation stays. Indices and international symbols
  are Yahoo only. See [market-data-lake.md](market-data-lake.md) and
  [chart-data-loading.md](chart-data-loading.md).
- Yahoo has no public stock WebSocket, so stock and index tails arrive over the SSE relay that
  polls the lake every 10 s
  ([chart-data-loading.md](chart-data-loading.md#stock-sse-stream-apistocksstream)).
- Route validation accepts Yahoo index forms (`^GSPC`, `000001.SS`) and stays
  character-restricted before a URL is built. `/api/stocks/search` keeps Yahoo `INDEX` results as
  `kind: 'index'` (Indices tab). `INDEX_SEEDS` in `lib/marketCatalog.ts` is a 43-index global
  catalog for browsing without a query. Indices get their own category, label and market text and
  request no fundamentals or Finnhub logo/profile.
- Active stock identity enrichment runs on every symbol change, saved-layout restore included: a
  stock-only fallback is inserted synchronously, an exact symbol search restores the current issuer
  (international too), stale requests are aborted, and a Finnhub logo is accepted only when the
  profile name and logo path both match that issuer, so a reused ticker (`NYSE:P`) never shows an
  old issuer's artwork. Asset details use Finnhub profile/basic metrics for fundamentals.
- Display: an empty quote asset prints a plain ticker (`AAPL`, not `AAPL/`); stocks are labelled
  equity; copy says `Stocks`, `Indices`, `Indices · Market`; browser-visible stock API errors never
  name the upstream provider.

## Market session and extended-hours quote

- `app/api/stocks/_lib.ts` parses `meta.currentTradingPeriod` into `tradingWindows` (pre/regular/
  post, epoch ms) and `hasPrePostMarketData`. `getMarketSession()` returns `'pre' | 'regular' |
  'post' | 'closed'`; no windows means `'regular'`. `deriveMarketSessionQuote()` takes the last
  candle in the active pre/post window, with change against the last regular close
  (`meta.regularMarketPrice`, else the newest non-extended candle), as TradingView does.
- `fetchYahooChartData({ includePrePost })` is reached only through `loadSessionChartShared`
  (`app/api/stocks/session-chart.ts`): a 9 s module cache (`SESSION_CACHE_TTL_MS`) that also serves
  the in-flight promise, so concurrent callers and a charted plus watchlisted symbol cost one
  request. It passes `allowEmptyCandles`, so an empty chart still reports its session.
- The relay emits one `session` event per symbol per poll beside the batched revised lake rows.
  Extended prints feed only the session quote and never enter the stored series. Plotting
  extended-hours candles (TradingView's ETH toggle) is deliberately out of scope.
- Browser: `stockSessions` (keyed by bare ticker) holds the readout. The instrument legend shows the
  session glyph and a `Pre-market 312.15 +2.77 (+0.90%)` chip; right-bar details repeat the
  extended quote and report the session in the status line; watchlist rows show the glyph in the
  12px marker column for non-regular sessions. The opt-in Ext% column (⋯ menu) is fed by
  `extended=1` snapshots because the relay covers only charted symbols. Continuous venues have no
  entry and read `'regular'`. Spec: `design/DESIGN.md` → "Market session" (`session-glyph`,
  `session-quote`, `watchlist-extended-column`, `session-stale`);
  `design/gallery/components/market-session.html`.

### Pane freshness (`session-stale`)

The glyph reports the market, not the feed. `isPaneTailStale`
(`features/chart/lib/candle-series.ts`) lights a `Stale` chip beside the symbol in the instrument
legend when both hold, in this order:

1. **The feed has not vouched for at least one grace.** `feedUnconfirmedSince`
   (`{ seriesKey, since }`) is maintained only by the `setChartPanes` fold via
   `reconcileFeedUnconfirmedSince`: it starts when `feedStatus` is `degraded` or `offline`, or
   `live` over relay `tailState` `fresh-unverified` (`pane.tailUnverified`); carries through
   `connecting`; clears on a verified `live`; drops with the series identity like
   `settledHorizon`. None of the ~20 `feedStatus` writers sets it.
2. **The newest bar closed more than one grace ago** (`selectOpenBarClose` on a clock shifted back
   by the grace plus aggregation lag) **and at most 7 days ago** (`PANE_STALE_MAX_TAIL_AGE_MS`,
   floored at two intervals).

Why:

- **Positive evidence, no calendar.** A clock or session trigger would light healthy panes
  (no-print minutes, the CME daily halt Yahoo's 24 h window omits, weekends). Those score `fresh`
  because the lake's `tailCorrectionStart` (`gapfill.ts`) anchors to the stored newest bar, so the
  stamp never starts.
- **Not the session or `candlesConfirmed`.** The `session` event comes from the same Yahoo request
  whose failure the chip reports. `candlesConfirmed` is the candle-alert authority, cleared on
  socket drop and restored on reconnect; the chip needs a lapse that persists and ages.
- **Empty charts surface only as `tailState`.** Yahoo's empty chart returns `[]`
  (`upstream/stocks.ts`); the lake scores `fresh-unverified` and collapses it to `fresh` for the
  legacy `x-market-data-refresh` header, so relay `state` stays `live` (right for a delisted
  symbol; `state` gates alerts and the toolbar dot). `tailState` rides beside `state` on the
  `status` event, never as a third `state` token.
- **The lake receipt.** When two or more relays chart one series (Kubernetes replicas, or both
  slots during a drain), one relay can lose the tail claim on every bucket and score `deferred`;
  the lake's receipt then reports `fresh-unverified` once no relay has obtained a bar in three
  buckets ([market-data-lake.md](market-data-lake.md#refresh-verdicts)), so the chip can still
  light on that relay's panes. The legacy `x-market-data-refresh` header collapses both unproven
  tokens to `fresh`, so only `tailState` carries them; no other consumer changes and either image
  may deploy first (a relay on an older lake never sees `fresh-unverified`). How `tailState` gates
  confirmation is in
  [chart-data-loading.md](chart-data-loading.md#stock-current-tail-route-apistocks).
- **Grace** `PANE_STALE_GRACE_MS` = 3 × `STOCK_STREAM_POLL_MS` (30 s), applied twice: to the lapse,
  because `MAX_STREAM_DURATION_MS` closes each relay stream after 14 minutes and
  `handleStreamError` drops panes to `offline` briefly about a hundred times a night; and to the
  bar close, because stock bars arrive on a poll (else a 1m pane is stale for the first seconds of
  every minute and `WIDGETBAR_QUOTE_POLL_MS` makes it blink).
- **The 7-day cap** separates an outage from a series that ended. A delisted symbol, or one halted
  past Yahoo's seven-day 1m retention, answers `fresh-unverified` for ever with a correct chart
  (`docs/findings-delisted-symbols-confirmed-fresh.md`). On the wire that is identical to a dark
  upstream; only the tail's age tells them apart, so the chip self-extinguishes.
- **Only vouching transports are judged:** Yahoo venues on the relay and crypto venues
  (`CRYPTO_WEBSOCKET_VENUES`) whose socket watchdog and `onVenueState` feed `feedStatus`. Symbol
  expressions are excluded: their only `degraded` writer is the bootstrap's expression branch and
  nothing writes `live` back.
- Never on a replay-truncated series (`isReplayTruncating`; an armed picker still paints live).
  Aggregation lag is `getAggregationLagMs` (+1 h on Yahoo 4h/8h/12h, where session-anchored hourly
  rows fill epoch-aligned buckets). Derived at render, never stored; the legend runs a 30 s tick so
  a silent lapse still crosses the grace.

Not caught: an upstream answering with merely old rows vouches every tick (open item in `todo.md`:
after bounding the snapshots fallback by age, add a trigger comparing an independent live quote with
the newest bar). A Yahoo-only outage on a US equity with Alpaca credentials is masked while the
Alpaca leg returns settled rows (`fetchStockCandlesForPersistence`). The lake scores `degraded` when
either provider leg rejects, so an Alpaca-only fault lights every closed-bar stock pane after a
grace (an infrastructure fault the toolbar dot also shows).

The chip says *Stale*, not *Delayed*, because it can light beside a grey *Market closed* glyph.
Legend only: watchlist rows read the quote plane, which stays correct, so marking them would
invert the signal. Tests: `tests/candle-series.test.mts` (one failing case per guard),
`tests/stock-stream-route.test.mts` (`tailState`; `session` for an empty chart),
`services/market-data/tests/gapfill.test.mts` (receipt), `tests/e2e/pane-stale.spec.ts`.

## Snapshots (`/api/stocks/snapshots`)

- Up to 50 symbols (`MAX_SYMBOLS`); 15 s in-process cache under `v4:<x|r>:<symbols>` and Redis
  under `stocks:snapshots:v4:<x|r>:<symbols>`. The `extended` flag is in both keys so the two
  shapes never cross; the version moves with the shape so
  a blue-green neighbour's cache is not served. When every symbol fails, the last in-process entry
  for the key is served, else 502 (`todo.md`: bound that fallback by age).
- The session field is always present; `extendedChangePercent` (the move, not the price) only under
  `extended=1`, which the watchlist sends while Ext% is on. The extra intraday request runs only for
  symbols already `pre`/`post`, in waves of `EXTENDED_CONCURRENCY` (8). A failed extended lookup
  drops the extended fields, never the response.
- `highPrice`, `lowPrice`, `volume`, `quoteVolume` are `null` instead of Yahoo's placeholder `0`
  (yields send `0` high/low/volume; FX pairs and many indices such as `^VIX`, `^RUT`, `^FTSE`,
  `^N225` send volume `0`; `DX-Y.NYB` omits the key).
  - `resolveDayRange`: both ends null when either key is missing, or the last price is positive and
    outside the range. Paired because `^TNX`'s low `0` is below its last. Zero alone is not the
    test (`^IRX` prints a real 0, `CL=F` has closed negative), so a last at or below zero skips it.
  - `getVolume()`: null when missing, or `0` on an `INDEX`/`CURRENCY` with no volume on any hourly
    bar in a 5-day lookback. Both signals are needed: type alone blanks `^GSPC`'s real pre-print
    `0`; bars alone blank a five-day halt. Types are named because Yahoo tags one Treasury future
    `FUTURE` or `ALTSYMBOL` per request. `quoteVolume` is nulled with it (`lastPrice * null` is 0).
- Client: both ingestion sites in `chart-workspace.tsx` (watchlist poll, selected-symbol poll) map
  `null` to `NaN` (the "unavailable" value `resolveWatchlistQuote` also uses), printed as `—`; the
  advanced view sorts it with missing values and exports an empty CSV cell. The native app reads
  only `lastPrice`, `priceChange`, `priceChangePercent`.
- Details panel: the volume row stays for indices and bonds (mixed venues), is absent for forex,
  and reads plain `Volume` for indices, breadth, commodities and bonds and `Volume (shares)` for
  stocks (`getBaseVolumeLabel`, `watchlist-page.tsx`). Spec: `design/DESIGN.md` § Symbol details
  widget.
- Gotcha: the range test compares two Yahoo fields that may update at different instants, so a live
  price past a lagging day high reads `—` until a later poll (not observed; `todo.md` checks it in a
  live session). Tests: `tests/stock-snapshots.test.mts`.

## Price tick flash

`PriceFlash` (`features/chart/components/market-session.tsx`) keeps the previous value in a ref and
sets `is-up`/`is-down` on change; a component, not a hook, so it works inside the watchlist row map.
Used on watchlist row prices (table and compact) and right-bar details quotes, extended included;
not on the chart legend or price-scale label, which retick many times a second on crypto. The first
paint never flashes, and a change during a running flash is absorbed (the charted row is
socket-fed and would strobe). `PRICE_FLASH_MS` (520) mirrors `--motion-flash`, which sits with
`--motion-fast` and `--motion-ui` on `:root`. Only the opacity of `.price-flash::before` animates,
with the colour in a normal rule: Lightning CSS drops the `from` frame of a `color-mix()` keyframe,
so the flash would render nothing. `prefers-reduced-motion: reduce` removes it. Spec:
`design/DESIGN.md` → "Price flash", `design/gallery/components/price-flash.html`.

## Symbol search

- The dialog holds the full mixed catalog in the browser;
  `features/chart/lib/symbol-search-request.ts` decides what to ask. `/api/symbols/search`
  (`app/api/symbols/search/route.ts`) goes first after `SYMBOL_SEARCH_DEBOUNCE_MS` (120 ms): ranked
  US equities, ETFs and depositary receipts with market cap, from the local `symbol_directory` via
  the scanner's `GET /symbols`
  ([scanner-engine.md](scanner-engine.md#symbol-directory-and-classification)).
  `lib/symbol-directory-service.ts` is the Next boundary, with a 2 s timeout
  (`SYMBOL_DIRECTORY_TIMEOUT_MS`). When the directory returns fewer than `DIRECTORY_THIN_RESULTS`
  (5) rows, or is unconfigured, slow or down, the route merges Yahoo itself under
  `YAHOO_FALLBACK_TIMEOUT_MS` (1.5 s), capped at `RESULT_LIMIT` (30), and reports who answered in
  `source` (`directory`, `yahoo` or `directory+yahoo`). It caches 60 s (in-process LRU of 200 plus
  Redis `symbols:search:v1:`), serves its stale entry on failure, and answers 502 only when neither
  source answers.
- The client asks `/api/stocks/search` (Yahoo) as a second hop only when `coversLongTail` is false:
  `source` lacks `yahoo` and fewer than `SYMBOL_SEARCH_SUFFICIENT_RESULTS` (10) rows came back (a
  5-9 row directory answer, a failed or timed-out route-side Yahoo call, or a non-OK response).
  `source` exists so a Yahoo answer the route already merged is not fetched again; change the two
  gates together. Yahoo owns indices, international listings and exact single-symbol identity.
  Both merge under `STOCK:`/`INDEX:`.
- Each request has an `AbortController`. A resolved query is not re-asked for 5 minutes (LRU of
  200). A query with an exact non-equity ticker match (`BTCUSDT`) sends nothing.
- `/api/stocks/search` caches 5 minutes (in-process LRU of 200 plus Redis `stocks:search:v4:`,
  versioned so stale regional misses and unvalidated logos are dropped) and shares in-flight calls
  between the dialog and the identity resolver. It then makes one best-effort TradingView global
  scanner request (`fetchTradingViewSearchLogoUrls`) for the returned tickers' `name`/`logoid`,
  waits `SEARCH_LOGO_TIMEOUT_MS` (600 ms), and lets it finish in the background to fill the cache.
  Yahoo exchange labels and suffixes are translated only here (`APC.DE` → `XETR:APC`);
  market-data symbols keep the Yahoo form. A logo id becomes a TradingView CDN SVG only when its
  slug tokens match the company name or a nontrivial ticker. The client adds images to seed rows
  lacking one, keeping a stronger Finnhub logo.
- Both entry points open the dialog on an empty query, which lists the last 20 picks (all tabs,
  newest first) filtered to the active tab, so a tab can show fewer, with status "Recent
  searches"; with none for the tab, the curated catalog. `handleSymbolSearchSelect` records every
  pick (chart and watchlist mode) via `addRecentSymbol`
  (`features/chart/lib/symbol-search-recents.ts`, `MAX_RECENT_SYMBOLS` = 20; a re-pick moves to
  the front instead of duplicating) and stores whole `SymbolSearchOption`s in localStorage under
  `procharting:symbol-search-recents:v1` (`RECENT_SYMBOLS_STORAGE_KEY`, `chart-workspace.tsx`),
  since live rows exist only in memory. Per browser, not synced, kept on sign-out.
- Ranking (`features/chart/lib/symbol-search-ranking.ts`) tiers: exact ticker or base, exact name,
  ticker prefix, name-initials acronym, name prefix, name-word prefix, ticker substring, name
  substring, metadata. Ticker prefix outranks name prefix on purpose (`aa` → `AA`, `AAPL` first).
  Ties: exchange half of an `EXCHANGE:TICKER` query, `popularity` (`log10(marketCap)` for directory
  rows, positional weight for curated crypto and stock seeds; log-scaled so one comparator orders
  every asset class), shorter ticker, catalog order. Queries are diacritic-stripped and lowercased;
  name matching folds `-` to a space, tickers keep it (`BRK-B` is exact). A crypto `.P` suffix
  means the underlying, futures only (`SKHYNIXUSDT.P`); non-crypto `.P` is literal.
- At most `SYMBOL_SEARCH_RESULT_LIMIT` (50) rows render, so a one-character query does not paint
  thousands of DOM nodes; the status row counts all matches. In flight the list reads
  "Searching...", not "No symbols found". Tests:
  `tests/symbol-search-{ranking,request,recents,route}.test.mts`.

## Symbol metadata, logos and exchange marks

- Binance spot pairs (curated and from `/api/binance/tickers`) become `SymbolSearchOption`s in
  `chart-workspace.tsx`. The route joins exchangeInfo with Binance asset metadata for
  `logoUrl`/`fullLogoUrl`, served through `/api/binance/asset-logo`, which proxies only
  `https://bin.bnbstatic.com/*`. Crypto search hydrates from the live `/tickers` catalogs; the
  Binance USD-M catalog (`/api/binance/futures/tickers`) accepts `PERPETUAL` and
  `TRADIFI_PERPETUAL` contracts.
- `SymbolLogo` (`features/chart/components/symbol-logo.tsx`) is the fallback ladder: a deduplicated
  list of the option's `iconUrl`, TradingView's base-currency CDN SVG, then the CoinCap slug
  (`lib/assetIcons.ts`), the last two for crypto venues only. On `onError` it walks
  `data-icon-source-index`; when exhausted it hides the image to reveal a venue glyph, which never
  poses as an official logo. Shared by the header badge, search rows, watchlist rows and details
  widget across `chart-primary-controls`, `symbol-search-panel`, `watchlist-page` and
  `watchlist-dialogs`.
- `ExchangeLogo` (`features/chart/components/exchange-logo.tsx`) draws a decorative mark beside the
  exchange name in search. User-owned SVGs in `public/exchanges` cover Binance, Bybit, Nasdaq and
  NYSE, with spot/futures/index/label aliases mapped to one file; other labels get a deterministic
  two-character SVG monogram. No third-party favicons.

## Market breadth symbols

`INDEX:S5FI` and siblings: the share of an index's members above their own 5/20/50/100/150/200-day
SMA (`FD`, `TW`, `FI`, `OH`, `OF`, `TH`) for the S&P 500, 400, 600, 100, Nasdaq 100, four Dow
averages, Russell 1000/2000/3000 and all US stocks (`S5`, `S4`, `S6`, `S1`, `ND`, `DI`, `DT`, `DU`,
`DC`, `R1`, `R2`, `R3`, `MM`): 78 symbols, computed from lake daily candles since Yahoo lacks them.
The remaining TradingView statistics symbols are open items in `todo.md` (Market breadth).

- **Catalog.** `lib/market-breadth.ts`: symbols, TradingView names (Barchart's Dow abbreviations;
  `MM` is "Percent of Stocks Above N-Day Average"), full index names, `INDEX:` parsing; universe ids
  are the lake's `BREADTH_UNIVERSES` keys. Search rows have popularity −1 and the full name as a
  tag, so real indices win ties and "Dow Jones" reaches "Dow Indu"; with name `-` folding,
  "Nasdaq 100" finds Yahoo's "NASDAQ-100" before the ND rows. `DCTH` is also a stock, so watchlist
  upload (`resolveWatchlistImportSymbols`) needs the `INDEX:` form for breadth. `getSymbolVenue`
  checks breadth tickers first, so `INDEX:^MID` stays an index.
- **Chart.** `breadth` is a derived venue (`isDerivedVenue`): no quote poll, socket, SSE or asset
  details; the HTTP response is the whole feed, so the opening load replaces the series suffix and
  marks the pane live once confirmed. It pages history with `endTime`; each request is capped at
  the non-Yahoo 1,000 bars. Watchlist details treat it as an index.
- **Constituents.** `screenBreadthConstituents` (`lib/backtesterScreen.ts`, separate from
  `screenUniverse`) unions TradingView symbolsets (`SYML:SP;SPX`, `SYML:NASDAQ;NDX`,
  `SYML:DJ;DJI|DJT|DJU|DJA`, `SYML:TVC;RUI`, `SYML:TVC;RUT`). S&P 400/600/100 have no list there or
  on Yahoo, so they read iShares IJH/IJR/OEF holdings
  (`ishares.com/us/products/<id>/<slug>/latest-holdings.csv`, then BlackRock `get-fund-document`).
  Both return 200 HTML for a stale URL, so the body decides: line 1 must be the fund name, columns
  go by header, members are `Asset Class` Equity rows less warrants (swaps kept; cash, futures,
  money-market and collateral codes look like tickers), `BRK B` becomes `BRK-B`, and fewer than
  360/540/90 names fails. `R3` = `RUI` + `RUT` (the backtester
  keeps `SYML:TVC;RUA`). `MM` is one `america` scan: stock, common, NYSE/NASDAQ/AMEX, `is_primary`,
  close above $2. A screen fails if any symbolset is empty or `totalCount` exceeds the rows returned
  (range 8,000), so a broken `RUI` cannot turn `R3` into `R2`. 10-minute cache, stale fallback.
- **App route.** `GET /api/breadth?symbol=S5FI&interval=1d|1w|1M&limit&endTime` posts the screened
  members to the lake's `POST /breadth?universe=<id>`, or the universe alone when the screen fails
  (the lake uses its stored list). Redis caches 60 s (latest) or 10 minutes (`endTime` page);
  identical concurrent reads share one call. Intraday answers 400; no members or no lake answer
  gives 503 with a reason the chart's state panel shows.
- **Kernel** (`services/market-data/src/breadth.ts`): above the N-day SMA exactly when
  `price × (N − 1) > sum of the N − 1 prior closes`. `numeric` running sums, each window difference
  cast to float8 once, so counts do not depend on the read start; within 1e-9 of a tie the product
  is `numeric`, so a price equal to its prior mean is never above. One SQL shape serves the live
  read (latest rows before `endTime`) and the range read of the worker and verify tool (every
  period from a start, 199 prior rows per member). `MM` counts a member only with at least 126
  stored rows through the session (`minPriorRows` 125).
- **Store.** `infra/supabase/migrations/040_market_breadth.sql`: `market_breadth_universes` (built
  and pending lists, change and rebuild bookkeeping), `market_breadth_sessions` (per universe,
  period, session: counted and above-open/high/low/close) and `market_breadth_leases`. Weekly and
  monthly roll up at read time. A built-universe read is one statement; its window starts at
  sessions clearing the half-of-members floor, so a key only some members have does not shift it.
- **Worker.** `BreadthWorker` (`breadth-worker.ts`) runs in the market-data process
  (`BREADTH_WORKER_ENABLED`, default `BACKTEST_WORKER_ENABLED`) under the `breadth` lease, renewed
  and row-locked in every write transaction. Each tick it takes change marks
  (`for update skip locked`), routes them to universes whose built or pending list holds the
  symbol, runs tail passes from the earliest change (at most 45 days back, 5 minutes apart per
  universe), and at most one full build in 10-member chunks at 50% duty. A first build, kernel
  change or list stable 15 minutes rebuilds any time (`MM`'s list change only 02:00-12:00 UTC); a
  change older than 45 days or a build older than 7 days rebuilds in that window once a night. A
  list >10% shorter than the stored one is ignored; a failed pass backs off 5 minutes.
  `GET /breadth/status` reports universes; `npm run verify-breadth` recomputes sessions and exits 1
  on a mismatch.
- **Change marks.** `record_market_series_revision()`
  (`infra/supabase/migrations/037_data_quality.sql`) writes `market_series_revisions.changed_from`
  (earliest changed `stocks`/`1d` time) in the candle writer's transaction. The column is added
  after the trigger DDL, so a replay locks `market_candles` before `market_series_revisions`, the
  order candle writers use.
- **Lake route.** A built universe reads stored rows (no in-flight limit). An unbuilt one of at most
  200,000 daily rows (`BREADTH_UNBUILT_LIVE_MAX_ROWS`; the S&P 500's 5/20/50-day at 300 bars, not a
  Russell list) uses the live kernel, 2 in flight (`BREADTH_MAX_IN_FLIGHT`), each under a 20 s
  `set local statement_timeout` so an abandoned read frees its slot. `MM` or a larger unbuilt read
  answers 503 `retry-after: 60`. No `universe` is the old live read for older app images. A pushed
  list is stored when its hash differs.
- **Coverage.** A session is served only when at least half the members count there and it covers
  95% of the best of the previous 20 sessions, so a partly stored forming session is withheld. Below
  20 members that means all (Dow Utilities waits for 15); 20 and 30 tolerate one. Weekly and
  monthly bars roll up dailies (first open, max high, min low, last close) keyed to their first
  session; the oldest, window-cut bucket is dropped.
- **Limits.** Today's constituents apply to all history. High and low bound the intraday reading
  rather than record it. No live stream, quote row, MCP or ratio-expression support. The S&P 600,
  S&P 100, Dow, `RUI` symbolsets and the `MM` filter fields were not verifiable from the build
  sandbox.
- Tests: `tests/market-breadth.test.mts`; `services/market-data/tests/breadth*.test.mts`,
  `verify-breadth.test.mts`.
