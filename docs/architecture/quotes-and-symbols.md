# Quotes, market sessions and symbol catalogs

How stock, index and breadth instruments are identified, quoted and found: Yahoo snapshots,
session quotes and ticks, the pane `Stale` chip, the price flash, symbol search with logos and exchange marks,
and the derived market breadth symbols. Paths under `app/`, `features/`, `lib/`, `tests/` and
`public/` are in `app/procharts/`; `services/`, `docs/`, `design/`, `infra/` are at the repo root.

## Stock and index instruments

- Stocks are `SymbolSearchOption` entries prefixed `STOCK:`, Yahoo indices `INDEX:`
  (`features/chart/lib/symbol-venue.ts`). Both share the same-origin Yahoo candle, snapshot and SSE
  routes. Prefixes are internal routing; the dialog and command bar show only the public ticker.
- Historical and regular-session candles are authoritative only once the market-data lake stores
  them; HTTP, SSE and MCP fail closed when the lake is unavailable and never serve a direct row.
  Alpaca US equity history is SIP, not IEX; live and forming candles stay Yahoo whole rows until SIP
  is entitled and calendar-complete. Regular-session hourly bars anchor at 09:30 New York and
  respect early closes. Indices and international symbols are Yahoo only. See
  [market-data-lake.md](market-data-lake.md). Yahoo has no public stock WebSocket, so stock and
  index tails arrive over an SSE relay that polls the lake every 10 s
  ([chart-data-loading.md](chart-data-loading.md#stock-sse-stream-apistocksstream)).
- Route validation accepts Yahoo index forms (`^GSPC`, `000001.SS`) and stays character-restricted
  before a URL is built. `/api/stocks/search` keeps Yahoo `INDEX` results as `kind: 'index'`;
  `INDEX_SEEDS` in `lib/marketCatalog.ts` is the browsable index catalog. Indices request no
  fundamentals or Finnhub logo/profile.
- Stock identity enrichment runs on every symbol change, saved-layout restore included. A Finnhub
  logo is accepted only when the profile name and logo path both match the current issuer, so a
  reused ticker (`NYSE:P`) never shows an old issuer's artwork. Browser-visible stock API errors
  never name the upstream provider.

## Market session and extended-hours quote

- `app/api/stocks/_lib.ts` owns session parsing: `getMarketSession()` returns `'pre' | 'regular' |
  'post' | 'closed'` (no windows means `'regular'`); `deriveMarketSessionQuote()` measures the
  extended change against the last regular close, as TradingView does.
- `fetchYahooChartData({ includePrePost })` is reached only through `loadSessionChartShared`
  (`app/api/stocks/session-chart.ts`), a short cache that also shares the in-flight promise, so a
  charted plus watchlisted symbol costs one request. An empty chart still reports its session.
- The relay emits one `session` event per symbol per poll. Extended prints feed only the session
  quote and never enter a regular series. Extended-hours candles (TradingView's ETH) are a series of
  their own, `stocks_extended` in the lake, read with `session=extended`
  ([chart-data-loading.md](chart-data-loading.md#extended-trading-hours-sessionextended)); the
  watchlist and the session quote stay on regular hours.
- Browser: `stockSessions` (keyed by bare ticker) feeds the legend glyph and chip; right-bar details
  prefer it and fall back to the snapshot. The relay covers only charted symbols, so watchlist row
  glyphs (marker column) read the snapshot `session` and the opt-in Ext% column reads `extended=1`
  snapshots. Continuous venues read `'regular'`. Spec: `design/DESIGN.md` → "Market session",
  `design/gallery/components/market-session.html`.

### Pane freshness (`session-stale`)

`isPaneTailStale` (`features/chart/lib/candle-series.ts`) lights a `Stale` chip in the instrument
legend when both hold (the session glyph reports the market, not the feed):

1. **The feed has not vouched for at least one grace.** `feedUnconfirmedSince` is maintained only
   by the `setChartPanes` fold (`reconcileFeedUnconfirmedSince`): it starts on `degraded`,
   `offline`, or `live` over relay `tailState` `fresh-unverified`; carries through `connecting`;
   clears on a verified `live`; drops with the series identity. No `feedStatus` writer sets it.
2. **The newest bar closed more than one grace ago** (plus `getAggregationLagMs`) **and at most
   7 days ago** (`PANE_STALE_MAX_TAIL_AGE_MS`, floored at two intervals).

Why:

- **Positive evidence, no calendar.** A clock or session trigger would light healthy panes (no-print
  minutes, the CME daily halt, weekends; they score `fresh` only because the lake's `gapfill.ts`
  `tailCorrectionStart` anchors to the stored newest bar). Not the `session` event (same failing
  Yahoo request) or `candlesConfirmed` (restored on reconnect): the chip needs a lasting lapse.
- **Unproven tails surface only as `tailState`** on the `status` event. Relay `state` stays `live`
  because the legacy `x-market-data-refresh` header collapses `fresh-unverified` and `deferred` to
  `fresh`; no third `state` token, since `state` gates alerts and the toolbar dot. Either image may
  deploy first (an older lake never emits `fresh-unverified`). A relay that loses the tail claim
  scores `deferred`; its receipt reads `fresh-unverified` once no relay has obtained a bar in three
  buckets ([market-data-lake.md](market-data-lake.md#refresh-verdicts)). How `tailState` gates
  confirmation: [chart-data-loading.md](chart-data-loading.md#stock-current-tail-route-apistocks).
- **Grace** `PANE_STALE_GRACE_MS` = 3 × `STOCK_STREAM_POLL_MS` (30 s), applied to the lapse
  (relay streams close every 14 minutes) and to the bar close (stock bars arrive on a poll).
- **The 7-day cap** separates an outage from a series that ended: a delisted or long-halted symbol
  answers `fresh-unverified` for ever with a correct chart, identical on the wire to a dark upstream
  (`docs/findings-delisted-symbols-confirmed-fresh.md`). Only the tail's age tells them apart, so
  the chip self-extinguishes, and an outage on a series whose tail is over 7 days old is missed.
- **Only vouching transports are judged:** Yahoo venues on the relay and crypto venues
  (`CRYPTO_WEBSOCKET_VENUES`); never a replay-truncated series, and never symbol expressions: their
  only `degraded` writer is the bootstrap and nothing writes `live` back, so they would latch stale.
  Derived at render, never stored; a 30 s legend tick lets a silent lapse cross the grace.

A newest provider row the lake rejects and does not already hold scores `degraded`
([market-data-lake.md](market-data-lake.md#refresh-verdicts)), so a period the boundary drops
lights the chip on its closed predecessor. Not caught: an upstream
answering with merely old rows vouches every tick (open item in `todo.md`:
add a trigger comparing an independent live quote with the newest bar). A Yahoo-only outage on a US
equity with Alpaca credentials is masked while the Alpaca leg returns settled rows; an Alpaca-only fault (the lake scores `degraded` when either leg
rejects) lights every closed-bar stock pane after a grace.

The chip says *Stale*, not *Delayed*, because it can light beside a grey *Market closed* glyph.
Legend only: watchlist rows read the quote plane, which stays correct. Tests:
`tests/candle-series.test.mts` (one failing case per guard), `tests/stock-stream-route.test.mts`,
`services/market-data/tests/gapfill.test.mts` (receipt), `tests/e2e/pane-stale.spec.ts`.

## Snapshots (`/api/stocks/snapshots`)

- Up to 50 symbols. Cache keys include the `extended` flag so the two shapes never cross, and the
  key version moves with the shape so a blue-green neighbour's cache is not served. When every
  symbol fails, the last in-process answer to the same request is served if Yahoo was asked for it at
  most 60 s ago (`STALE_ANSWER_MAX_AGE_MS`). Otherwise the
  answer is 404 `NOT_FOUND` listing `unavailable: [{symbol, reason}]` when every failure is
  Yahoo's own `not_found` or `no_quote_baseline`, and 502 when any failure is an
  `upstream_error`; see [market-data-lake.md](market-data-lake.md#daily-quote-baseline-and-integrity).
  The web watchlist, the details widget and the native watchlist treat both like any non-OK answer
  and keep their last quote; the data-quality quote audit reads the 404's `unavailable` list. Every
  response carries `session` (watchlist row glyphs read it); `extendedChangePercent` (the move, not
  the price) only under `extended=1`, measured from the `lastPrice` beside it; `asOf` is when Yahoo
  was asked, which orders answers that overlap or come from a cache; `extendedTime` is the time on the
  extended print and `extendedAsOf` when Yahoo was asked for it, seconds later than `asOf` in a big
  batch; a failed extended lookup drops only
  the extended fields.
- **Load on Yahoo.** A symbol costs two requests (the hourly and the daily chart) and, in pre- and
  post-market under `extended=1`, a third (the session chart). `shareSymbolLoad` shares them between all
  requests in the process, failures included: the two charts of a symbol are asked for at most once
  every 15 s and never twice at the same time (for the 2,000 symbols asked for last), and each such
  load asks for the session chart at most once. So slow answers do not pile up, and an edited list, a
  second viewer or the selected symbol costs nothing for a symbol that is already being asked for. One
  watchlist in one browser, in requests a minute (`tests/stock-snapshot-load.test.mts`, virtual time):

  | Stocks on the list | First minute | After that | First minute with Ext% | After that |
  | --- | --- | --- | --- | --- |
  | 50 | 400 | 400 | 600 | 600 |
  | 100 | 700 | 600 | 1,050 | 900 |
  | 200 | 800 | 600 | 1,200 | 900 |

  These are not ceilings. The list loads whole again after an edit that changes its stocks or their
  order, a switch of Ext% or a return to a hidden tab, and more viewers ask more often. The bound for the process is per
  *different* symbol: 8 requests a minute, 12 with Ext%. While requests time out each of the two charts
  gets its second attempt, which makes it 16 and 20. Session charts run in waves of 8, so after slow
  ones some of them bunch and a single minute can go over the figures with Ext%. A dot symbol is asked
  for under its second spelling too until one of them answers: one that Yahoo knows under neither costs
  16 a minute, 32 while the second spelling times out. The total grows with the symbols all viewers
  watch together, and nothing caps it. Not counted: a symbol off the list that is selected (8 a
  minute), the chart relay's own session charts, the lake, and the second app process during a deploy.
- Each symbol's two Yahoo charts (hourly quote, daily dated baseline) run with a 4 s deadline per
  attempt and one retry after a timeout or transport failure (`fetchSnapshotChart`); an HTTP
  status, `not_found` or a missing baseline is not retried. The route answers when its slowest
  symbol settles, so this keeps a stalled symbol from costing the whole batch: worst case about
  8 s, inside the data-quality audit's 12 s fetch timeout. Why: on 2026-12-09 from 11:50 UTC
  every 502 on this route took 10.0-10.5 s (undici's 10 s connect timeout, which covers TLS) and
  several sentinel requests were aborted by the audit at 12 s, so all 19 symbols read unavailable.
  The leading reading is slow TLS handshakes to one Yahoo edge, seen from the VM; not proven. The
  `extended=1` lookup still uses the 12 s default.
- `highPrice`, `lowPrice`, `volume`, `quoteVolume` are `null` instead of Yahoo's placeholder `0`.
  `resolveDayRange` nulls both ends when either is missing or a positive last lies outside the
  range; zero alone is not the test (some instruments print real zero or negative prices).
  `getVolume()` nulls a missing key, or a `0` on an `INDEX`/`CURRENCY` with no volume in recent
  hourly bars; type alone or bars alone would blank real zeros. The types are an allowlist because
  Yahoo's quote type is unstable (one Treasury future reads `FUTURE` or `ALTSYMBOL` per request).
  `quoteVolume` is nulled with it (`lastPrice * null` is 0). Both ingestion sites in
  `chart-workspace.tsx` map `null` to `NaN`, printed as `—`. The native app reads only `lastPrice`,
  `priceChange`, `priceChangePercent`.
- Details volume row: `Volume (shares)` for stocks, plain `Volume` for indices, breadth, commodities
  and bonds, none for forex (`getBaseVolumeLabel`, `watchlist-page.tsx`; `design/DESIGN.md` § Symbol
  details widget).
- Gotcha: the range test compares two Yahoo fields that may update at different instants, so a live
  price past a lagging day high could read `—` until a later poll (`todo.md` checks it in a live
  session). Tests: `tests/stock-snapshots.test.mts`. Logs: `service=app&query=stock_snapshot_failures`.
- `previousClose` is Yahoo's hourly `meta.previousClose` unless the preceding daily row closes
  elsewhere and is the session immediately before the quote's (the hourly bars' last earlier date
  equals the row's date) with no dividend or split dated on the quote's session
  (`getPreviousCloseReference`, `_lib.ts`, which reads the daily chart's `events`). Then the
  displayed previous close is that row's official daily close, dated by `previousCloseTime`, and
  the change is computed from it. The two can differ by a sub-cent print: MU on 2026-12-09 had
  `meta.previousClose` 665.0546 against an official 12-08 close of 665.15 (Alpaca SIP agrees),
  which left `previousCloseTime` null and the data-quality audit reporting
  `snapshot_provenance_unavailable` every five minutes. On a dividend or split date the metadata
  close (dividend-adjusted) stays the baseline, undated. A row that is not the preceding session
  (Yahoo's daily answer skipped it) is never used. Only `EQUITY` and `ETF` swap: a currency,
  crypto or index daily row is a different measurement (EURUSD=X, DX-Y.NYB, ^IXIC and BTC-USD all
  differed on 2026-12-09), so those keep the metadata close. Fixture:
  `tests/fixtures/stock-snapshot-mu-2026-12-09-{60m,1d}.json`.
- Most open `snapshot_provenance_unavailable` issues have another cause this rule cannot fix: the
  symbol's last quote is older than the 5-day `SNAPSHOT_LOOKBACK_MS` window (halted, delisted or
  thinly traded listings, warrants, units, OTC), so no daily row precedes the quote date and the
  time stays null.

## Stock ticks (`/api/stocks/ticks`)

An SSE stream that can move the watchlist's stock, index, forex, commodity and bond rows between
polls. **It is off.** The route answers 404 and `/api/stocks/snapshots` says `ticks: false`, so no
browser asks for it, unless the app runs with `STOCK_TICKS_ENABLED=1`.

- **Why it is off.** The source is Yahoo's quote socket (`wss://streamer.finance.yahoo.com/?version=2`),
  which is undocumented, and no right to redistribute its data is verified. It stays off until the
  owner has confirmed those rights or `yahoo-ticks.ts` reads a licensed feed instead:

  | Source | Coverage | Limit |
  | --- | --- | --- |
  | Yahoo's socket (built) | every Yahoo venue, pre and post marked | undocumented, rights not verified |
  | Alpaca Basic | US stocks, IEX trades only | 30 symbols, 1 connection |
  | Alpaca Algo Trader Plus | US stocks, all exchanges | no symbol limit, $99 a month |
  | Finnhub | US stocks, forex, crypto | 1 connection per key; no session on a trade |

  The plans' prices and limits are from their documentation; whether either allows showing the data
  to our users is not checked. The polled quotes come from Yahoo too, without verified rights, and the
  Advanced view exports what it shows as a CSV file (`exportWatchlistCsv`), live quotes included.
- **Who gets it.** Signed-in accounts only (Bearer token, so the client reads the stream with `fetch`,
  `features/chart/lib/stock-tick-connection.ts`). 6 streams and 60 opens a minute per account, which
  needs no client address; 500 streams per process; 200 symbols per stream and 300 different ones
  per account. A response ends after 14 min.
- **One upstream.** `yahooTickHub` (`app/api/stocks/ticks/yahoo-ticks.ts`) holds one socket per app
  process for the union of its viewers' symbols, opens it for the first viewer and closes it 30 s
  after the last. It asks for 1,000 symbols at most; later ones wait for room, and `stock_ticks_full`
  is logged. An account's symbols past its 300 wait for another of its streams to close. It repeats
  the subscription every 15 s, as the yfinance client does, and always asks for `BTC-USD` too: stocks are silent all weekend, so 60 s without any trade
  means a dead socket, which is replaced with 1 s to 60 s backoff. Only a connection that lasted 30 s
  ends the backoff. Four failures in a row log `stock_ticks_unavailable`.
- **Spelling.** `BRK.B` and `AAC.U` are asked as `BRK-B` and `AAC-UN`. `.F`, `.L`, `.T` and `.V` are
  Yahoo's exchange suffixes and stay, so a US class share with one of those letters only polls.
- **Response.** `data: {"ticks":[{symbol, price, time, session}]}`, at most every 250 ms: the newest
  trade per symbol by its own time, regular and extended apart. A trade older than one already sent,
  dated over a minute ahead, or made overnight is dropped.
- **Merging** (`features/chart/lib/stock-tick-merger.ts`, in the browser) goes through every stock
  snapshot poll, also while the feed is off:
  - The regular figures (Last, previous close, range, volume) always come from one answer. Its trade time
    (`quoteTime`) decides, then `asOf`, when the server asked Yahoo; a server from before `asOf` is
    believed in order of arrival. The rule is one function, `canReplaceRegular`:
    - A newer trade, or the same trade in a newer answer, is taken at once.
    - A trade of an earlier exchange day than the held figures is refused for good, however long the
      provider lags. An equal previous close does not help it: after a flat day two sessions have the
      same one. Undated figures belong to the day of the regular session they were answered in.
    - Anything else that contradicts the held figures waits until no new answer has confirmed them for
      2 min: an undated answer; an earlier trade of the same day, which also needs the same previous
      close and no streamed trade that proves the held time; the last dated trade again, after undated
      figures with another price. That is how a wrong trade time is given up. An undated answer on the
      day of the last dated trade that has another previous close never replaces a dated one.
    - A trade time over 60 s ahead of its own answer counts as undated. One from a server without
      `asOf` is given up as soon as a newer answer's `asOf` shows it to lie ahead.
  - What this cannot tell: a lagging answer while nothing dated is held (a page just opened, a symbol off
    the list for over 2 min, a provider that dates nothing), and a lagging answer without a date, which
    is believed after 2 min unless it comes on the day of the last dated trade with another previous
    close. A stock without a trade today keeps an
    undated price the provider has taken back until its next trade.
  - The session comes from the answer with the newest `asOf`. The extended price is dated on its own
    (`extendedTime`, `extendedAsOf`), because the selected symbol's poll does not ask for it. A
    different price of an earlier minute does not replace a newer one. It is dropped when no new answer
    has confirmed it for 2 min, also while no poll is answered at all or the row is off the list.
  - A `regular` trade sets Last, its change from `previousClose`, and widens the day range. A `pre` or
    `post` trade sets only the extended price. Ext% is always measured from the Last shown, so a
    corrected close moves it, and it is empty outside pre and post.
  - A regular trade counts only while the snapshot is in its session and the snapshot's own last trade
    is at most 30 min older. After a break longer than that the opening trade therefore waits for the
    poll that brings the new previous close. Forex has no such break: a trade just after the daily roll
    is measured from the old close until a poll brings the new one, as the polled row is.
  - An extended trade counts only if it is newer than the polled print. `extendedTime` is the start of a
    one-minute candle, which holds its whole minute, or the moment of the question on the quote row that
    ends Yahoo's pre- and post-market charts (any time within 10 s of `extendedAsOf` counts as one). Either holds trades up to 10 s before `extendedAsOf` only
    (Yahoo's chart trails its socket). A trade over 80 s older than the newest answer is a late report and is ignored.
  - Yahoo repeats its last trade with every subscription. The same price at the same time is not news:
    the relay does not send it again and it does not prolong a live quote. Different prices of one second
    count in the order they arrive (`createTradeSequence`, `lib/stock-ticks.ts`).
- **Fallback.** A poll answer can be over a minute old, so a trade outranks it for 80 s (`STOCK_TICK_HOLD_MS`)
  unless the answer has a later one. Then, or when no new answer has come for 2 min, the row goes back to
  the poll. A 5 s sweep does this without waiting for a poll or a trade. A symbol off the list loses
  its streamed quote at once and is forgotten after 2 min; one that stays selected keeps its polled
  figures.
- **Batches.** `/api/stocks/snapshots` answers 50 symbols. The list polls its first 200 stock rows in
  batches (`startSnapshotPolls`): all at first and when a hidden tab comes back after more than two
  turns, one after another, then one batch per turn. Two batches take turns every 5 s, more every 10 s, so a row of a 200-stock
  list waits up to 40 s. The stream asks for the same rows, so each has a snapshot.
- Tests: `tests/stock-ticks-route.test.mts`, `tests/stock-tick-merger.test.mts`,
  `tests/stock-tick-connection.test.mts`, `tests/e2e/watchlist-stock-ticks.spec.ts`.

## Price tick flash

`PriceFlash` (`features/chart/components/market-session.tsx`) colours a price the way TradingView's
watchlist does: the whole number for `PRICE_FLASH_MS` (500ms), then only the digits that changed,
until the next change. `lib/price-tick.ts` finds them, for the native app's rows too. Used through `WbPrice` on the watchlist's
Last (table, compact, Advanced view) and the details price, and directly on the extended-hours
price; not on the chart legend or price-scale label. The first paint is plain, so the details prices
take a `key` per symbol. A ticked price is two text runs: measure `.price-flash`, not its first text
node. Spec: `design/DESIGN.md` → "Price flash", `design/gallery/components/price-flash.html`.

## Symbol search

- `features/chart/lib/symbol-search-request.ts` decides what to ask. `/api/symbols/search` goes
  first: ranked US equities, ETFs and depositary receipts from `symbol_directory` via the scanner
  ([scanner-engine.md](scanner-engine.md#symbol-directory-and-classification)), through
  `lib/symbol-directory-service.ts`. When the directory is thin (fewer than `DIRECTORY_THIN_RESULTS`
  rows) or unavailable, the route merges Yahoo itself and reports who answered in `source`. It
  serves its stale entry on failure and answers 502 only when neither source answers.
- The client asks `/api/stocks/search` (Yahoo) as a second hop only when `coversLongTail` is false
  (`source` lacks `yahoo` and fewer than `SYMBOL_SEARCH_SUFFICIENT_RESULTS` rows). `source` exists
  so a Yahoo answer the route already merged is not fetched again; change the two gates together.
  Yahoo owns indices, international listings and exact single-symbol identity. `/api/stocks/search`
  shares in-flight calls between the dialog and the identity resolver, and is the only place Yahoo
  exchange labels and suffixes are translated (`APC.DE` → `XETR:APC`); market-data symbols keep the
  Yahoo form. Its best-effort TradingView logo is used only when the logo slug matches the company
  name or a nontrivial ticker. Each client request has an `AbortController`; a resolved query is
  not re-asked for 5 minutes, and an exact non-equity ticker match (`BTCUSDT`) sends no request.
- Both entry points open the dialog on an empty query, which lists the last 100 picks (all tabs,
  newest first) filtered to the active tab, so a tab can show fewer; else the curated catalog.
  Recents (`features/chart/lib/symbol-search-recents.ts`, `MAX_RECENT_SYMBOLS`) store whole
  `SymbolSearchOption`s (live rows exist only in memory) in localStorage
  `procharting:symbol-search-recents:v1`: per browser, kept on sign-out.
- Ranking: `features/chart/lib/symbol-search-ranking.ts`. Ticker prefix outranks name prefix on
  purpose (`aa` → `AA`, `AAPL` first). Name matching folds `-` to a space; tickers keep it
  (`BRK-B` is exact). A typed query renders at most `SYMBOL_SEARCH_RESULT_LIMIT` (50) rows (the
  recent list is not ranked or capped by it); the status row counts all matches, and in flight
  the list reads "Searching...", not "No symbols found". Tests:
  `tests/symbol-search-{ranking,request,recents,route}.test.mts`.

## Symbol metadata, logos and exchange marks

- `/api/binance/tickers` adds asset-metadata logo URLs, served through `/api/binance/asset-logo`
  (proxies only `https://bin.bnbstatic.com/*`); its spot pairs and curated ones become
  `SymbolSearchOption`s in `chart-workspace.tsx`. `/api/binance/futures/tickers` (USD-M) accepts
  `PERPETUAL` and `TRADIFI_PERPETUAL` contracts.
- `SymbolLogo` (`features/chart/components/symbol-logo.tsx`) is the shared fallback ladder: the
  option's `iconUrl`, then (crypto venues only) TradingView's base-currency CDN SVG and the CoinCap
  slug (`lib/assetIcons.ts`); when all fail, a venue glyph shows, never posing as an official logo.
- `ExchangeLogo` (`features/chart/components/exchange-logo.tsx`) uses user-owned SVGs in
  `public/exchanges` and a monogram for other labels. No third-party favicons.

## Market breadth symbols

`INDEX:S5FI` and siblings: the share of an index's members above their own 5/20/50/100/150/200-day
SMA for 13 US universes (78 symbols; `MM` is all US stocks), computed from lake daily candles
since Yahoo lacks them. The remaining TradingView statistics symbols are open items in `todo.md`
(Market breadth).

- **Catalog.** `lib/market-breadth.ts`; universe ids are the lake's `BREADTH_UNIVERSES` keys.
  `DCTH` is also a stock, so watchlist upload needs the `INDEX:` form. `getSymbolVenue` checks
  breadth tickers first. `breadth` is a derived venue (`isDerivedVenue`): no quote poll, socket,
  SSE or asset details; the HTTP response is the whole feed.
- **Constituents.** `screenBreadthConstituents` (`lib/backtesterScreen.ts`) unions TradingView
  symbolsets; S&P 400/600/100 read iShares holdings, which answer 200 HTML for a stale URL, so the
  body is validated. `R3` = `RUI` + `RUT` (the backtester keeps `SYML:TVC;RUA`). `MM` is one scan of
  primary common stock on NYSE/NASDAQ/AMEX closing above $2; the kernel counts a member only with at
  least 126 stored rows through the session. A screen fails if any symbolset is empty or truncated.
- **App route.** `GET /api/breadth` posts the screened members to the lake's
  `POST /breadth?universe=<id>`, or the universe alone when the screen fails (the lake then uses its
  stored list). This read path is how the lake learns constituents: it stores a pushed list when its
  hash differs and ignores one more than 10% shorter than the built list, so a real large membership
  drop does not take effect. Intraday answers 400; no members or no lake answer gives 503 with a
  reason the chart's state panel shows.
- **Kernel** `services/market-data/src/breadth.ts`: one SQL shape serves the live read, the
  worker's range read and `verify-breadth`. A price equal to its prior mean is never above.
- **Store.** `infra/supabase/migrations/040_market_breadth.sql`: `market_breadth_universes`,
  `market_breadth_sessions`, `market_breadth_leases`. Weekly and monthly roll up at read time.
- **Lake route.** A built universe reads stored rows; a small unbuilt one runs the live kernel;
  `MM` or a larger unbuilt read answers 503 `retry-after: 60`. No `universe` is the old live read
  for older app images.
- **Worker.** `BreadthWorker` (`breadth-worker.ts`) runs in the market-data process under the
  `breadth` lease (`BREADTH_WORKER_ENABLED`, default `BACKTEST_WORKER_ENABLED`), renewed and
  row-locked in every write transaction so a worker that lost it cannot write. Change marks come
  from `record_market_series_revision()` (`infra/supabase/migrations/037_data_quality.sql`): the
  earliest changed time of `stocks`/`1d` only, in the candle writer's transaction. The migration
  adds the column after the trigger DDL, so a replay locks `market_candles` before
  `market_series_revisions`, the order candle writers use. `GET /breadth/status` reports universes;
  `npm run verify-breadth` exits 1 on a mismatch.
- **Coverage.** A session is served only when at least half the members count there and it covers
  95% of the best of the previous 20 sessions, so a partly stored forming session is withheld.
- **Limits.** Today's constituents apply to all history. High and low bound the intraday reading
  rather than record it. No live stream, quote row, MCP or ratio-expression support. The S&P 600,
  S&P 100, Dow, `RUI` symbolsets and the `MM` filter fields were not verifiable from the build
  sandbox.
- Tests: `tests/market-breadth.test.mts`; `services/market-data/tests/breadth*.test.mts`,
  `verify-breadth.test.mts`.
