# How a candle is rendered in ProCharting

Source snapshot: September 12, 2026, commit `d7d13b3e88fd45b104fd8a165bede13dd62f97af`.

Your Next.js chart loads and validates candle data, puts it in the pane's candle array, and paints the visible candles with **Canvas 2D**. React manages the data and settings; `drawCandleBodies()` draws the actual wick and body.

This report follows the chart in `app/procharts/features/chart/components/chart-workspace.tsx`, with the regular **Candles** style selected. The reusable GPU renderers under `packages/` are a separate rendering path. The graph describes the checked-out source; it does not claim a trace of a production session.

[Open the visual flow graph](flow.html) · [Vector graph](flow.svg) · [Infographic: regular filled Candles](infographic.png)

## 1. The main flow

Read the arrows as data moving toward pixels. Dashed arrows are optional preview/live inputs.

```mermaid
flowchart TD
    A["Choose symbol + timeframe"] --> B["openPaneSeries() / initial load effect"]
    B --> C["Choose load size<br/>getInitialCandleLoadBars()"]
    C --> D["Share identical in-flight requests<br/>CandleRequestPool.acquire()"]
    D --> E["fetchMarketCandleBatch()<br/>fetchSingleSymbolCandles()"]
    E --> F{"getSymbolVenue()"}
    F -->|Stocks, indices, forex, commodities, bonds| G["GET /api/stocks"]
    F -->|Crypto| H["GET /api/binance or /api/bybit<br/>including derivative route variants"]
    G --> I["OHLCV tuples + confirmation header"]
    H --> I
    I --> J["parseCandles()<br/>parseCanonicalCandleFields()"]
    J --> K["mergeOrderedCandleSeries()<br/>check load identity + authority"]
    K --> L["setChartPanes()<br/>chartPanes[paneIndex].candles"]
    CACHE["Saved candle snapshot<br/>preview; not live confirmation"] -.-> L
    CRYPTO["Exchange WebSocket<br/>handleCryptoCandle() + frame batch"] -.-> L
    STOCK["/api/stocks/stream<br/>SSE canonical bars + corrections"] -.-> L
    L --> M["displayPanes → paneStatesRef<br/>React render marks chart dirty"]
    M --> N["animate()<br/>paint only when dirty"]
    N --> O["paintChartSurfaces() → drawChart()"]
    O --> P["Visible candles + chart geometry<br/>xForIndex() + priceToY()"]
    P --> Q["drawCandleBodies(..., 'filled')"]
    Q --> R["CanvasRenderingContext2D<br/>stroke() wick + fillRect() body"]
    N --> RAF["requestAnimationFrame(animate)"]
    RAF --> N
```

The effect calls `animate()` immediately; `requestAnimationFrame()` schedules later checks. A clean frame does not repaint. Pointer changes also mark the chart dirty; the optional countdown can request a repaint every 250 ms.

## 2. Which API supplies the candle?

The client uses `getSymbolVenue()` and `VENUE_KLINES_ENDPOINT`. It strips the app's venue prefix before sending the provider symbol. These are **candle endpoints**; ticker, profile, and symbol-search endpoints are not the source of chart OHLCV.

| Selected market | Your HTTP API | Server data source |
| --- | --- | --- |
| Binance spot, e.g. `BTCUSDT` | `/api/binance` | `https://api.binance.com/api/v3/klines` |
| Binance USD-M, e.g. `BINANCE_FUTURES:BTCUSDT` | `/api/binance/futures` | `https://fapi.binance.com/fapi/v1/klines` |
| Binance COIN-M | `/api/binance/coinm` | `https://dapi.binance.com/dapi/v1/klines` |
| Bybit spot | `/api/bybit` | `https://api.bybit.com/v5/market/kline`, category `spot` |
| Bybit linear futures | `/api/bybit?category=linear` | Same Bybit API, category `linear` |
| Bybit inverse futures | `/api/bybit?category=inverse` | Same Bybit API, category `inverse` |
| Stocks, indices, forex, commodities, bonds | `/api/stocks` | `${MARKET_DATA_URL}/candles`, backed by the market-data lake |

The Binance routes forward klines through `fetchUpstreamKlines()`, which shares/caches upstream work. Bybit translates the interval and returns its list in reverse order so the client receives oldest-first candles.

An illustrative opening request for `STOCK:AAPL` on the daily timeframe is:

```text
GET /api/stocks?symbol=AAPL&interval=1d&limit=300&partial=true
```

`300` is an example, not a fixed count. The client calculates the load from pane width and indicator warmup, rounds up in 100-bar buckets, and caps it at the venue's request limit. The normal baseline is 300 bars. `partial=true` is used for opening loads of Yahoo-backed venues, allowing existing canonical history to appear while the full refresh completes.

Other query parameters have specific jobs:

| Parameter | Purpose |
| --- | --- |
| `symbol` | Provider symbol, after stripping the app venue prefix |
| `interval` | Selected timeframe, e.g. `1m`, `1h`, `1d` |
| `limit` | Number of bars requested |
| `endTime` | Upper time bound, in milliseconds, for older history |
| `confirm=true` | Ask for a confirmed current window; bypass immediate stale-snapshot acceptance |

For a ratio expression, `fetchMarketCandleBatch()` fetches both legs in parallel and calls `buildRatioCandles()`. That derived series then enters the same state/rendering path. Its confirmation requires both legs to be confirmed.

## 3. What happens behind `/api/stocks`?

```mermaid
flowchart TD
    A["GET /api/stocks"] --> B{"Historical endTime request?"}
    B -->|Yes| C["fetchLakeCandles()<br/>refreshTail: false"]
    B -->|No| D["Start snapshot read + lake refresh concurrently"]
    D --> E["stockCandleSnapshotStore.get()<br/>L1 / Redis snapshot"]
    D --> F["refreshCurrentStockSnapshot()<br/>fetchLakeCandlesResult()"]
    C --> G["GET market-data service /candles"]
    F --> G
    G --> H["handleCandles() → getLakeCandles()"]
    H --> I["Read canonical rows from PostgreSQL"]
    I --> J{"Missing history / tail needs refresh?"}
    J -->|Yes| K["fetchStockCandlesForPersistence()<br/>Yahoo / Alpaca provider policy"]
    K --> L["Canonicalize period key, validate,<br/>deduplicate + upsert; then re-read"]
    J -->|No| M["Return oldest-first OHLCV tuples"]
    L --> M
    M --> R["Stock route response"]
    E -.->|Eligible snapshot can answer first| R
```

Provider selection is server policy, not a browser choice: the lake uses Yahoo's `https://query2.finance.yahoo.com/v8/finance/chart/{symbol}` and, where configured/eligible, Alpaca's `https://data.alpaca.markets/v2/stocks/{symbol}/bars`. Fresh provider rows are persisted before the lake returns the canonical database series. A partial bootstrap may return existing rows early as degraded.

Yahoo has one special weekly/monthly timestamp step before persistence. It can return a null-OHLC row at the native period start and a valid live row stamped with the moving quote time. The empty row never supplies price or volume. Its raw timestamp only anchors the valid candle to the stable weekly/monthly period start; `canonicalizePeriodCandles()` then validates, deduplicates, and orders the usable candle before it is stored and served. This prevents the current weekly or monthly candle from changing identity on every refresh.

For the current window, a snapshot can win the race and paint quickly while refresh/persistence continues. A snapshot older than 30 seconds gets a 1.5-second refresh grace period. A successful fresh refresh carries `X-Candle-Confirmed: true`; a stale snapshot carries `false`.

**Visible does not automatically mean confirmed live.** For Yahoo venues the client requires the header to equal `true`. Crypto responses are confirmed unless the header explicitly says `false`. Historical stock pages deliberately use `false` because they did not refresh the live tail; this does not make their historical rows invalid. If neither the canonical lake nor an eligible snapshot can supply the request, the stock API returns an error.

## 4. How the API response becomes a candle object

All history paths present the leading tuple fields in this order:

```text
[timeInMilliseconds, open, high, low, close, volume, ...]
          ↓ parseCandles() → parseCanonicalCandleFields()
{ time, open, high, low, close, volume, takerBuyVolume? }
```

Numeric strings become numbers. The parser requires a positive safe-integer timestamp, finite OHLCV values, nonnegative volume, a high at least as large as open/close, and a low at most as small as open/close. Times must be strictly increasing. Invalid rows or ordering reject the HTTP batch rather than silently drawing malformed data. Zero/negative prices are allowed at this client boundary; venue-specific rules live at persistence.

The loader normalizes the ordered series, checks that its symbol/timeframe/load generation still match, and updates `chartPanes`. Newer confirmed live data is protected against an older bootstrap response. `setChartPanes()` also reconciles the settled horizon used to distinguish proven closed history from the forming candle.

There are two early-display paths: `openPaneSeries()` can synchronously seed saved candles; the load effect can adopt an IndexedDB snapshot if the network has not won yet. Separately, `fetchSingleSymbolCandles()` can adopt a matching pre-hydration HTTP preflight response instead of fetching the same URL again. These are different caches with different roles.

## 5. What happens on a live update?

| Feed | Transport and handler | Effect on the series |
| --- | --- | --- |
| Crypto | `createCryptoWebSocketCoordinator()` → `handleCryptoCandle()` | Buffer by series and candle timestamp, then `flushPendingCryptoCandleFrames()` merges a frame batch. Same timestamp revises a candle; a newer timestamp appends one. |
| Stocks and other Yahoo venues | `EventSource('/api/stocks/stream?...')` → `es.onmessage` | Validate canonical `bars` batches, match symbol/timeframe, apply `applyCanonicalStockCandle()`. An explicit `replaceFrom` removes the old suffix before applying replacement rows. |

Crypto WebSocket addresses are `wss://stream.binance.com:9443/ws`, `wss://fstream.binance.com/market/ws`, `wss://dstream.binance.com/ws`, and `wss://stream.bybit.com/v5/public/{spot|linear|inverse}`. Binance subscribes to `<symbol>@kline_<timeframe>`; Bybit uses `kline.<interval>.<symbol>`.

Stock SSE is a server polling relay: `loadCanonicalTail()` calls `fetchLakeCandlesResult()` for the subscribed timeframe and sends canonical changes. Separate status events establish live/degraded state; a bars payload alone is not freshness proof. The compatibility path for older relays accepts one-minute `bar` events and rolls them into the selected timeframe while keeping them degraded.

Reconnections/gaps trigger canonical history repair before the feed is trusted again. Live updates eventually enter `setChartPanes()`, so they use the same rendering path as the initial load. A new candle only moves the viewport with the latest candle when the user is already following the latest data and replay is off.

Scrolling into the oldest loaded bar, widening the pane, or adding an indicator with more warmup can request history with `endTime = firstCandle.time - 1`. Older bars are prepended and the view indices are shifted to keep the same candles onscreen. Normal history pages start at 120 bars and can grow to cover a deficit. This history-loading effect skips ratio expressions.

## 6. How numbers become pixels

`displayPanes` is the seam between live state and the renderer. During replay it provides a truncated/derived series while leaving the live array intact. `paneStatesRef.current` points to those display panes, and each React render marks the canvas dirty.

On a dirty frame, `paintChartSurfaces()` calls `drawChart()` for each visible price canvas. `drawChart()` then:

1. Reads the pane and calls `canvas.getContext('2d')`.
2. Uses `prepareCanvasForDraw()` and `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)` to make CSS-pixel geometry sharp on the device's pixel grid.
3. Selects the visible indexed candles. Regular candles use the original OHLC; Heikin Ashi first calls `toHeikinAshi()`.
4. Builds the plot area and price range. Automatic scaling uses visible highs/lows, optionally price-indicator values, and 8% padding. A manual range overrides it.
5. Clips to the plot, paints the grid, then dispatches the selected chart style.
6. For `candles` and `heikin-ashi`, calls `drawCandleBodies(seriesPaintEnv, visibleIndexedCandles, 'filled')`.
7. Continues painting indicators, drawings, axis labels, crosshair, and other chart details.

The key equations are:

```text
spacing = chartArea.width / max(1, viewRange.candlesPerView)
bodyWidth = clamp(spacing × 0.64, 1, 12)
x = chartArea.left + (index - viewRange.startIndex + 0.5) × spacing

scaleValue = priceToScaleValue(price, priceScaleMode, priceScaleBase)
ratio = (scaleValue - minPrice) / (maxPrice - minPrice)
y = chartArea.top + (invertPriceScale ? ratio : 1 - ratio) × chartArea.height

bodyTop = min(openY, closeY)
bodyHeight = max(1, abs(closeY - openY))
```

`minPrice` and `maxPrice` here are the active, padded/manual range in scale coordinates. The code guards a zero span with `1`. The scale conversion handles regular, logarithmic, percent, and indexed-to-100 modes. The x position is based on **bar index**, so candles are evenly spaced rather than separated by elapsed wall-clock time.

Inside `drawCandleBodies()`, the renderer draws the wick first with `beginPath()`, `moveTo(x, highY)`, `lineTo(x, lowY)`, `stroke()`. It then draws the body with `fillRect(x - bodyWidth / 2, bodyTop, bodyWidth, bodyHeight)`. The filled candle is green when `close >= open`, otherwise red. A doji still gets a minimum 1 CSS-pixel body height.

For **Hollow Candles**, the same painter uses `strokeRect()` for bullish hollow bodies, and color compares close with the previous close. Volume candles and other chart styles have their own painter branches.

**Session Volume Profile** is the one branch that paints no price series at all: `drawSessionVolumeProfile()` replaces the candles with one volume-by-price histogram per trading session, built in `lib/sessionVolumeProfile.ts` from an hourly source series when the pane is coarser than `1h`. Above `1d` it falls back to `drawCandleBodies()`, because a weekly or monthly bar spans several sessions.

### A concrete example

These are illustrative numbers, not a market quote. Take open `100`, high `110`, low `95`, close `108`; use a regular price range `90–120`, plot top `20`, plot height `300`, spacing `6`, plot left `40`, start index `0`, and candle index `10`.

| Calculation | Result |
| --- | --- |
| Candle center | `x = 103 px` |
| High / low | `y = 120 px / 270 px` |
| Open / close | `y = 220 px / 140 px` |
| Body width | `3.84 px` |
| Wick | Vertical green line from `(103, 120)` to `(103, 270)` |
| Body | Green rectangle at `(101.08, 140)`, width `3.84`, height `80` |

## Source map

Links are pinned to the inspected commit, so the explanation remains reviewable after line numbers move.

| Responsibility | Source |
| --- | --- |
| Venue-to-API mapping | [symbol-venue.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/lib/symbol-venue.ts#L60) |
| HTTP fetch, preflight, tuple parser, ratio branch | [market-data.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/services/market-data.ts#L26) |
| Strict field validation | [candle-validation.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/lib/candle-validation.ts#L20) |
| Request sharing and cancellation | [candle-request-pool.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/lib/candle-request-pool.ts#L25) |
| Stock API, snapshot/refresh race | [stocks/route.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/app/api/stocks/route.ts#L195) |
| Lake HTTP bridge | [lib/market-data.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/lib/market-data.ts#L212) |
| Database read, provider gap fill, persisted canonical result | [gapfill.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/services/market-data/src/gapfill.ts#L277) |
| Provider URLs, policy, and weekly/monthly anchors | [provider URLs](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/services/market-data/src/upstream/stocks.ts#L16), [period canonicalization](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/services/market-data/src/upstream/stocks.ts#L1048) |
| State, settled horizon, replay display seam | [chart-workspace.tsx](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/components/chart-workspace.tsx#L3079) |
| Snapshot seed and initial load | [openPaneSeries](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/components/chart-workspace.tsx#L6423), [load effect](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/components/chart-workspace.tsx#L7720) |
| Crypto transport and client handler | [crypto-websocket-coordinator.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/lib/crypto-websocket-coordinator.ts#L117), [handleCryptoCandle](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/components/chart-workspace.tsx#L8720) |
| Stock server stream and client receiver | [stream/route.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/app/api/stocks/stream/route.ts#L52), [EventSource receiver](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/components/chart-workspace.tsx#L9215) |
| Canvas setup, visibility, geometry and style dispatch | [drawChart](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/components/chart-workspace.tsx#L12562) |
| Dirty-frame scheduler | [paintChartSurfaces / animate](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/components/chart-workspace.tsx#L13172) |
| Wick, body, hollow-mode drawing | [painters/candles.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/lib/painters/candles.ts#L37) |
| Price-to-y conversion | [price-scale.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/lib/price-scale.ts#L26) |
| Initial load size and default spacing | [bar-density.ts](https://github.com/rabinovich101/ProCharting/blob/d7d13b3e88fd45b104fd8a165bede13dd62f97af/app/procharts/features/chart/lib/bar-density.ts#L23) |

## Verification

The function/endpoint names and branches were traced using CodeGraph and focused source inspection. All 21 source links were checked for existing files and valid line anchors, and the worked coordinate example was verified. The graph passed Playwright inspection at desktop/mobile widths with no horizontal overflow; SVG text bounds, browser console, CDP Runtime and CDP Log checks passed. Both graph formats and the infographic were visually reviewed. Application behavior is unchanged.
