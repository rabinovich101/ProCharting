# Production main-page exploratory QA

Date: 2026-08-28  
Target: https://procharts.thefiscalwire.com/  
Environment: Production, authenticated real test account, Chromium-based in-app browser  
Viewports: 1120×720, 768×1024, and 390×844

## Overall verdict

The core charting experience is healthy: real authentication persists after reload, live crypto and
stock data load, chart navigation and analysis tools work, the scanner returns production data, and
Strategy Lab completes a real backtest. The final browser console contained no warnings or errors.

The production shell has major completeness gaps. Trading connection is a no-op, five visible
right-rail destinations are inert, several symbol-detail buttons do nothing, and Hide does not work
for the tested default price indicators. The current mobile contract also removes many desktop
actions without an alternative menu; whether that is accepted scope or a product gap needs an
explicit decision.

## Highest-priority findings

Priority scale: **P1** is a release blocker involving outage, security, data loss, or unsafe trading;
**P2** is a major visible feature or workflow gap; **P3** is a localized UX issue. No P1 issue was
found in this pass.

| ID | Priority | Area | Finding | Expected behavior |
| --- | --- | --- | --- | --- |
| QA-01 | P2 | Trading | Crypto and Futures tabs are static. Pressing **Connect** closes the dialog but produces no connected-broker or trading state. | A successful connection flow, or an honest disabled/coming-soon state that cannot be mistaken for a working broker integration. |
| QA-02 | P2 | Right rail | Calendars, Community, Notifications, Products, and Help accept focus but leave the previous panel unchanged with both pointer and Enter activation. | Open the named destination, or render a clear unavailable state. |
| QA-03 | P2 requirement gap | Mobile | Replay, undo/redo, layouts/save, quick search, settings, fullscreen, snapshot, trade, publish, and the entire widget rail disappear at 390 px with no replacement menu. Existing mobile automation expects the compact shell, so feature parity is not currently a tested requirement. | Decide the intended mobile scope. If these actions must remain available, add a compact overflow/navigation pattern and update the mobile acceptance contract. |
| QA-04 | P2 | Default price-indicator legend | **Hide Volume** and **Hide Moving Average Simple** do nothing with pointer or Enter. Settings and More actions work. | Toggle the affected indicator visibility and update the accessible label to Show. |
| QA-05 | P2 | Desktop command bar | At 1120×720, pointer activation did not open Timeframe or Chart Type; Enter did. At 390×844, pointer activation worked. | Identical, reliable activation across responsive layouts and input methods. |
| QA-06 | P2 | Layout menu | Layout setup extends horizontally and slightly below the viewport at 1120×720. | Fit inside the viewport with internal scrolling where needed. |
| QA-07 | P2 | Symbol details | Details-area Advanced view, Customize, and More take focus but do nothing with pointer or Enter. | Open the named view/menu or be visibly disabled. |
| QA-08 | P3 | Indicators | A no-match search leaves a blank result body with no explanation or recovery action. | Show a concise “No indicators found” state and a clear-search action. |

## Numbered production flow

### 1. Signed-out entry — Healthy

The public chart shell and real market data rendered, and Log in / Sign up were discoverable.

![Signed-out production chart](01-signed-out-main.png)

### 2. Real login and reload — Healthy

The configured production test account logged in successfully. Authentication survived a reload,
the chart returned to Feed live, and no credential values or account identifier were retained in
this report.

![Authenticated production chart](02-authenticated-main-safe.png)

### 3. Primary chart controls — Mixed

Symbol search loaded BTCUSDT and real AAPL data. All market-category tabs activated. Undo/redo,
the alert editor, replay, chart settings, quick search, snapshot menu, timeframe selection, and
chart-type selection worked. The desktop pointer inconsistency for Timeframe and Chart Type remains
QA-05. A create-trigger-edit-delete alert lifecycle was intentionally not run in production.

### 4. Indicators, drawing tools, and panes — Mixed

Indicator filtering, category switching, settings, and More actions worked. Every drawing group,
cursor mode, Measure, Zoom, and Weak magnet were exercised; the session was restored to Cross and
Magnet Off. Pane movement, collapse/restore, and maximize/restore worked. Hide is broken for the
tested Volume and Moving Average Simple legend controls, and the no-result state is blank.

![Blank indicator no-result state](17-indicator-empty-state-safe.png)

### 5. Layout, snapshot, trade, and publish — Mixed

Layout selection, snapshot choices, publishing menus, and the custom ProScript editor opened. No
idea or indicator was published. The layout menu overflows, trading does not establish a connection,
fullscreen could not be verified, and opening a generated snapshot in a new tab was blocked by the
browser surface.

![Layout menu overflow](03-layout-setup-safe.png)

![Production broker catalog](15-trade-dialog-safe.png)

### 6. Watchlist and symbol details — Mixed

Watchlist data, section collapse/restore, settings, list actions, add-symbol search, all ten asset
tabs, and the advanced table worked. Mutating actions such as share, upload, clear, rename, and
delete were inspected but not submitted. The symbol-details Advanced view, Customize, and More
buttons are inert.

![Advanced Watchlist table](16-watchlist-advanced-safe.png)

### 7. Alert panel, Object Tree, and Data Window — Healthy within safe scope

Alerts and Log tabs, search, reversible sorting, and empty states worked. Object Tree lists the
active series; Data Window shows current OHLC and indicator values. Creating, triggering,
persisting, editing, and deleting a real alert remain unverified because those actions mutate the
production account.

![Alerts panel](04-right-rail-alerts-safe.png)

![Object Tree](05-right-rail-object-tree-safe.png)

![Data Window](06-right-rail-data-window-safe.png)

### 8. Scanner and Strategy Lab — Healthy

The production scanner loaded 12,461 stock results. Asset filters, scanner tabs, table/performance
views, and AAPL search worked. Strategy Lab opened Overview, Trades, and Language Guide, reran the
default strategy to Complete, and closed cleanly.

![Production scanner results](07-right-rail-screeners.png)

![Strategy Lab results](08-right-rail-strategy-tester-safe.png)

### 9. Remaining right-rail destinations — Failed

Calendars, Community, Notifications, Products, and Help only take focus; the previously selected
panel remains visible and no error or unavailable message appears.

![Help focused while the prior panel remains](09-inert-right-rail-safe.png)

### 10. Tablet reflow — Healthy with compression

At 768×1024 the chart, watchlist, details, drawing rail, and widget rail remain usable. The chart is
narrow but no blocking overlap was observed, and the widget bar could be hidden and restored.

![Tablet viewport](10-tablet-768x1024-safe.png)

### 11. Mobile reflow — Mixed

At 390×844 the chart and key dialogs fit. Symbol-search and indicator category rows use horizontal
scrolling, which makes later categories less discoverable. Many desktop features disappear without
a mobile overflow menu, matching the current automated mobile-shell contract; product should decide
whether that compact contract is sufficient.

![Mobile chart](11-mobile-390x844-safe.png)

![Mobile symbol search](12-mobile-symbol-search-safe.png)

![Mobile indicators](13-mobile-indicators-safe.png)

![Mobile alert editor](14-mobile-alert-safe.png)

### 12. Final state and console — Healthy

The production session was restored to BTCUSDT, 1D, Candles, Cross cursor, Magnet Off, Feed live,
with the Watchlist open and no dialog remaining. The final console log contained no warnings or
errors, and the temporary viewport override was cleared.

## Accessibility and UX risks

- Focusable no-op controls provide neither a result nor status feedback, which is especially
  confusing for keyboard and assistive-technology users.
- Pointer activation differs by viewport for Timeframe and Chart Type.
- The blank indicator result body does not explain the state or recovery path.
- Under the current compact-shell contract, mobile users cannot discover or reach many desktop
  capabilities; this needs a product-scope decision before it is treated as a regression.
- Screenshot review and keyboard spot checks do not establish WCAG conformance; reading order,
  screen-reader announcements, contrast, zoom beyond the tested breakpoints, and complete focus
  traversal still require dedicated testing.

## Evidence limits and production safety

- Fullscreen and snapshot-new-tab behavior were limited by the in-app browser rather than a proven
  application error.
- No broker/OAuth connection, real trade, public publish, upload, deletion, password flow, logout,
  or destructive watchlist/layout action was completed.
- Existing repository Playwright suites were not redirected to production. They hard-code a local
  server, inject fake sessions, and include destructive mutations such as creating/deleting alerts,
  overwriting layouts, changing watchlists, and exercising auth/admin flows.
- This pass used Chromium. Firefox, WebKit, real mobile Safari, and long-duration WebSocket recovery
  remain outside this run.

## Recommended fix order

1. Make the Trade and five inert right-rail destinations honest and functional, or remove/disable
   their production affordances.
2. Decide the intended mobile feature scope; if parity is required, restore hidden actions through
   an overflow/navigation pattern and update the mobile acceptance contract.
3. Repair Hide for the tested default price indicators and the three inert symbol-detail controls.
4. Fix desktop pointer activation for Timeframe/Chart Type and contain the layout menu.
5. Add indicator empty-state copy, then run a dedicated keyboard and screen-reader pass.
