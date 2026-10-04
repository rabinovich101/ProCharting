# TradingView iPhone and ProCharting mobile gap report

Observed on 4 October 2026 through iPhone Mirroring in the signed-in TradingView app. ProCharting baseline: `6a1c5641bb49f7615ebd7075614bab56cb2b4c4f`.

ProCharting already has a native Expo app in `app/mobile`. Extend that app around the observed watchlist-to-chart workflow. The largest gaps are editable watchlists, live candles, indicators in separate panes, saved layouts, drawings, and alerts. This is the discovery step; no app implementation is included.

## Evidence and limits

- **Observed** means visible in the actual TradingView iPhone session through computer use. It does not describe every account or plan.
- **Source** means confirmed in this checkout, not verified on a running ProCharting iPhone app.
- **Proposed** means a recommended implementation or acceptance criterion.
- TradingView and ProCharting have separate accounts. A TradingView login does not provide an import API. Its lists, layouts, studies and alerts do not automatically synchronize into ProCharting.
- Credentials, account identifiers, balances, alert prices and raw screenshots are omitted. Visible lists and symbols describe configuration, not holdings.

## Observed configuration

### Watchlists and navigation

The light-themed app has five bottom tabs: Watchlist, Chart, Explore, Community and Menu. Watchlist uses horizontally arranged collection tabs, symbol icons, descriptions, prices, absolute/percentage changes, delayed-data badges and section headings.

The collection picker showed Red list, Asia, cannabis, commodities, currencies, FUTURES, governmentBonds, Sectors, Watchlist and `מניות למעקב`. Membership was not fully inventoried. The selected Watchlist starts with SPX, DJI, DXY, IWM, NDQ, VIX, SPY, QQQ and RSP, followed by a Stocks section with MSFT visible.

Other collection previews include international indices, futures, currencies and government bonds. Exact instrument/venue mapping is therefore needed; stock and Binance coverage alone cannot represent the whole observed configuration.

The list menu exposes Edit, Sort by, News by watchlist, All watchlists and Create new list. Search has All, Stocks, Funds, Futures and Forex categories. Results show instrument type, venue and a plus control; visible examples include OANDA XAUUSD and CME continuous/dated futures. No list mutation was tested.

### Chart and studies

The selected saved layout is **Trading**, showing **SLAB**, **1D**, candles and a USD scale. It has a price pane with volume and two lower study panes. The layout picker also lists **All** with SOLUSDT on 1D and **ETH/SOL** with ETHUSDT/SOLUSDT on 1h. Those layouts were not opened; SLAB's exact venue was not verified.

| Legend | Observed state | Missing detail before an exact match |
| --- | --- | --- |
| Vol | Volume bars visible below price | Style and additional inputs |
| BB 20 SMA close 2 | Hidden, crossed-eye icon | Remaining inputs and style |
| SMA 200 close | Hidden, crossed-eye icon | Offset and style |
| EMA 7 close | Hidden, crossed-eye icon | Offset and style |
| VWAP Year | Hidden, crossed-eye icon | Source, bands and anchor behavior |
| RSI 14 close | Separate pane; purple/yellow lines and red Bear annotations | Smoothing, divergence settings and thresholds |
| MACD 12 26 close | Separate pane; two lines and histogram | Signal length and averaging methods |

Hidden studies must remain configured. Do not assume defaults for settings absent from the legend. The visible RSI annotations alone do not identify all calculation inputs.

### Chart tools, layouts and alerts

The Analysis hub exposes Layout setup, Chart settings, New, Save, Open, Indicators, Compare, Alerts and Bar replay. The indicator catalog has Favorites, Technicals, Fundamentals and community categories; favorite contents were not verified.

The drawing palette has search and categories including Trend tools, Gann and fibonacci, and Patterns. Visible tools include Trendline, Ray, Info Line, Extended line, Trend angle, Horizontal line/ray, Vertical line, Crossline, Parallel channel, Regression trend and Flat top/bottom. No drawing was added or edited.

The interval sheet separates Date range and Interval, shows tick intervals, and offers Add interval and a long-tap favorites hint. No interval was changed or created.

Alerts has search, List/Log tabs, management controls and Create alert. Existing entries include daily crossings of a simple moving average with period 200 and weekly crossings of a horizontal line. Visible statuses include Stopped — Triggered and Stopped — Expired. Active monitoring, exact alert conditions and notification delivery were not tested.

The broker picker and Paper Trading surface were encountered while inspecting the chart toolbar. No order was submitted. Broker connection state before and after was not established; this pass does not claim broker behavior or configuration preservation.

### Symbol detail

Tapping SPX opens a sheet above the watchlist: identity/venue, delayed badge, quote/change, range return, candle preview, range buttons and Trade. Below it are Overview, News, Minds and Ideas tabs and a news teaser. The overflow exposes Share and Notes; a chart share preview was visible. Nothing was shared. Full fundamentals, Notes contents and trade execution were not explored. Exploration ended on the original Watchlist.

## Gap matrix

P0 is the proposed first implementation slice, P1 follows after it is reliable, and P2 is later scope. These are recommendations, not approval to implement every feature.

| Capability | ProCharting native baseline — source | Gap and proposed priority |
| --- | --- | --- |
| Foundation/navigation | Expo 57 / RN 0.86; Watchlist and Chart flows exist; Explore/Community disabled. [Package](../app/mobile/package.json), [navigation](../app/mobile/components/bottom-navigation.tsx) | Extend the existing app. **P0:** complete the core watchlist/chart workflow. **P2:** define native Explore and Community separately. |
| Account lists | Reads ProCharting `user_watchlists`, preserves sections/order, refreshes on login/foreground/manual refresh and every 15 seconds. [API](../app/mobile/features/watchlist/api/account-watchlists-api.ts), [hook](../app/mobile/features/watchlist/lib/use-account-watchlists.ts) | **P0:** create/rename lists; add/remove/reorder symbols and sections; retry failed writes; verify owner isolation and web/native sync. Membership is currently read-only. |
| Configuration transfer | Native auth/data belongs to ProCharting; no TradingView import in the inspected flow | **P0:** explicitly map observed lists and instruments. Preserve unsupported rows with an explanation. Import/recreation is additional work. |
| Freshness | Quotes poll every 30 seconds; candle history only reloads on dependency change/retry. [Quotes](../app/mobile/features/watchlist/lib/use-watchlist-quotes.ts), [candles](../app/mobile/features/chart/lib/use-candles.ts) | **P0:** refresh/stream active candles with background/resume and reconnection handling. A changing header currently does not imply an updating plotted candle. |
| Chart and history | Candles/line/area, pan, pinch, hold crosshair, fullscreen; initially newest 150 of 500 bars; eleven intervals/eight ranges. [Chart](../app/mobile/features/chart/components/chart-screen.tsx), [renderer](../app/mobile/features/chart/components/candle-chart.tsx), [timeframes](../app/mobile/features/chart/lib/timeframes.ts) | **P0:** observed pane composition and compact controls. **P1:** earlier-history paging and reset view, then custom/favorite intervals. Tick data needs backend support. Gesture quality is unverified on device. |
| Indicators | Tool sheet offers chart type, details, symbol and interval; no native study system. [Tools](../app/mobile/features/chart/components/chart-tools-sheet.tsx) | **P0:** Volume, RSI and MACD panes; BB/SMA/EMA/VWAP inputs and visibility. Verify missing parameters and calculation parity before claiming a layout match. |
| Layout persistence | Chart interval/style/fullscreen are component-local state. [Chart state](../app/mobile/features/chart/components/chart-screen.tsx) | **P0:** persist symbol/venue, timeframe, type, studies, inputs, visibility and pane order. **P1:** named account layouts and web/native compatibility. |
| Drawings | No native drawing editor or persistence | **P1:** horizontal line, trendline and channel with touch editing, undo and persistence. Other tools follow actual usage; palette presence does not establish frequency of use. |
| Alerts | No native alerts/push; web alerts require an open chart and loaded source. [Alert boundary](architecture/chart-controls.md) | **P1:** owner-scoped definitions, server evaluation, lifecycle/history and device push. Porting the web dialog cannot supply background iPhone alerts. |
| Search/coverage | Stock/index search plus Binance spot catalog. [Search](../app/mobile/features/chart/api/search-api.ts) | **P0:** venue-qualified identity and add-to-watchlist. **P1:** map futures, FX, bonds and international indices to actual backend coverage; never substitute a different instrument. |
| Symbol detail | Quote, session, range return, chart, previous close and details sheet. [Screen](../app/mobile/features/chart/components/symbol-screen.tsx) | **P1:** sourced news/overview and chart handoff polish. **P2:** notes/share and additional fundamentals with defined data contracts. |
| Auth | ProCharting Supabase email, Google/GitHub OAuth and SecureStore. [Auth](../app/mobile/features/auth/lib/use-mobile-auth.ts) | Foundation exists. Native OAuth needs installed development-build/device verification. TradingView credentials/session are not reusable authentication. |
| Orientation/theme | Portrait lock and light appearance. [Config](../app/mobile/app.json) | Light appearance matches the observed screen. Landscape/dark-mode requirements remain unconfirmed. |
| Scanner/community/trading | No native scanner/community implementation; web scanner/backend is separate | **P2:** native scanner may reuse backend contracts. Community and broker execution need separate scope. |
| Offline/push | Persistent session and in-memory stale quotes; no durable market-data cache or native push found | **P0:** candle reconnection and explicit candle freshness states, alongside existing stale-quote handling. **P2:** durable offline cache. Push belongs to the alert work above. |

## Proposed implementation checklist

### 1. Editable watchlists and reliable data

- [ ] Add owner-scoped list/symbol/section mutations in the existing watchlist feature.
- [ ] Preserve venue identifiers, ordering, Hebrew/Unicode names and unsupported entries.
- [ ] Prove a native edit appears on web, survives relaunch and cannot cross accounts.
- [ ] Update active candles; pause/resume safely and recover after network loss.
- [ ] Verify header and plot freshness without silently rewriting settled bars.

### 2. Reproduce the observed Trading layout

- [ ] Inspect missing study inputs before treating the screen as an exact specification.
- [ ] Implement price/volume, RSI and MACD panes with a shared time viewport.
- [ ] Add the observed BB, SMA, EMA and yearly VWAP settings; preserve hidden state.
- [ ] Persist study inputs, visibility, pane order, chart type, symbol and timeframe across relaunch.
- [ ] Verify pan/pinch/crosshair, sheets, fullscreen, legibility and VoiceOver on an iPhone.

### 3. Drawings, alerts and saved work

- [ ] Add a small drawing set with editing, undo and persistence.
- [ ] Define server alert evaluation, owner isolation, trigger/expiry semantics and delivery retries.
- [ ] Verify alert delivery while backgrounded/terminated and permission-denied behavior on an isolated test account.
- [ ] Add history paging and named layout synchronization.

### 4. Broader surfaces

- [ ] Extend instrument coverage against the observed lists, venue by venue.
- [ ] Add sourced symbol news/overview and native scanner when prioritized.
- [ ] Decide separately on Community, broker execution, offline cache, orientation and themes.

## Architecture approach

Use the existing feature-based structure in [the native plan](mobile-architecture.md) and [current mobile architecture](architecture/mobile.md), consistent with the repository's Bulletproof React direction. Keep native UI and gestures in `app/mobile/features/{watchlist,chart,auth}`; introduce alerts/scanner features when implemented. Shared components belong in `app/mobile/components` when they have actual consumers.

Reuse pure contracts, compatible indicator math and authenticated backend APIs. Audit calculations before extracting them. Do not import Next.js components, browser globals, Canvas2D renderers or server secrets into the native bundle. Native rendering and background alert evaluation are separate responsibilities. Apply the React best-practices skill to future Next.js changes and the naming skill to new code.

## Verification

- Computer use inspected the actual TradingView Watchlist, collections, search, symbol detail, configured chart, drawing/interval palettes, indicator catalog, Analysis hub, layouts, Alerts list and Menu.
- **61 existing mobile unit tests passed:** chart API, geometry, viewport, timeframes, watchlist API, selectors and account-watchlist contracts. They validate pure logic, not UI or live providers.
- Playwright attempted: `pnpm --dir app/mobile exec playwright test tests/chart.spec.ts tests/watchlist-sync.spec.ts --workers=2 --trace on`. It stopped before launch: `Command "playwright" not found` (exit 254). This checkout has no root, mobile or web `node_modules`.
- No browser Console/Network evidence was captured. No XcodeBuildMCP tool or repository CLI integration was available. ProCharting native runtime/gestures remain unverified.
- No test server, screenshots, traces or test-results directories were created. No feature-map update is needed for this documentation-only change.

## Remaining discovery

Full collection membership and venue identifiers, all study inputs/styles, favorite indicators, drawings in other layouts, active alert delivery settings, Explore/Community and landscape behavior remain unverified. Inspect these when their implementation slice starts. This is enough to select the first slice, but is not a complete TradingView account export.
