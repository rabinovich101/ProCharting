# ProCharting verification map

Read this index before choosing proof. These feature areas seed the map; they are
not a claim that every ProCharting feature is covered.

## Preconditions and conventions

- Follow the skill's Launch and Doctor instructions. One run owns port 3100 at a time.
- Use a fresh browser context and the selected spec's own network and account fixtures.
- Prefer roles and accessible names from the existing tests. Read the spec before changing it.
- Drive every entry point affected by the task, record its feature ID, and pair each action
  with the visible result and any persistence or export assertion.
- Inspect Console and Network evidence. Record unreachable paths and missing prerequisites;
  a mocked or skipped path is not verified by a different successful path.
- Preserve textual proof and clean task-created raw artifacts as described in the skill.

## Features

| Feature | User entry points | Existing harness |
| --- | --- | --- |
| [Chart and symbol selection](chart.md) | `/`, `/?symbol=...`, Symbol search | `deep-link-symbol.spec.ts`, `stock-symbols.spec.ts`, `market-breadth.spec.ts`, `chart-layout-account-sync.spec.ts` |
| [Number inputs](chart.md#number-inputs) | Indicator settings Inputs/Visibility, drawing settings, chart alert values, backtester Max bars | `undo-redo.spec.ts -g "cleared indicator Length"`, `chart-vwap-settings.spec.ts`, `auto-trend-lines.spec.ts`, `chart-alerts.spec.ts`, `backtester.spec.ts` |
| [Alerts on drawn lines](chart.md#alerts-on-drawn-lines) | Signed in: select a line drawing → alarm button → Create alert; Settings → Coordinates → Ok; Delete drawing | `chart-alerts.spec.ts -g "drawn line"`, `test:chart-alert-lines` |
| [Chart alerts account sync and email](chart.md#chart-alerts-account-sync) | Signed in: Create alert, Notifications → Send email, Widget bar → Alerts (Alerts and Log tabs), Pause, Delete, Clear log, a toast for a trigger the alerts service records; signed out: an email's unsubscribe link (`/alerts/unsubscribe`) | `chart-alerts.spec.ts -g "syncs alerts\|Send email\|unsubscribe link\|alerts service evaluates\|cannot be reached\|announced once across tabs"`, `test:chart-alert-sync`, `test:chart-alert-unsubscribe`, `test:chart-alerts` |
| [Chart touch navigation bar and reset gesture](chart.md#touch-navigation-bar) | A finger on the chart (phone or tablet), the bottom zoom/scroll/reset bar, two-finger double tap | `mobile-chart-shell.spec.ts`, `test:two-finger-double-tap` |
| [Watchlists](watchlists.md) | Chart right panel, Add symbol, row remove control, symbol details widget, "Watchlist ⌄" menu (Recently used) | `watchlist-add-symbol.spec.ts`, `watchlist-layout-persistence.spec.ts`, `watchlist-recents.spec.ts`, `watchlist-live-ticks.spec.ts`, `watchlist-stock-ticks.spec.ts`, `stock-symbols.spec.ts`, account-sync suites |
| [Details performance tiles](watchlists.md#details-performance-tiles) | Chart right panel details, `/?symbol=STOCK:...`, Price / Total switch | `symbol-performance.spec.ts`, `test:widgetbar-performance-format`, `test:asset-details` |
| [Chart earnings markers](chart.md#earnings-markers) | Signed in, `/?symbol=STOCK:...`: the "E" markers on the price pane's bottom edge, their card, Settings → Events → Earnings | `chart-earnings.spec.ts`, `test:chart-earnings`, `test:design-token-parity` |
| [Chart extended trading hours](chart.md#extended-trading-hours) | Signed in, `/?symbol=STOCK:...` on an intraday timeframe: the RTH/ETH switch in the time-scale strip, its Session menu, Alt+Shift+E, Settings → Symbol → Session | `extended-hours.spec.ts`, `test:extended-hours`, `test:stock-route`, `test:stock-stream`, `test:stock-stream-route` |
| [Chart bars of a short trading day](data-quality.md#early-closes) | `/?symbol=STOCK:...` on `1m` to `12h`, 2026-11-27: the day ends with the bar before 13:00 New York; `INDEX:^GSPC` ends with 13:00 up to `30m` and with 12:30 on `1h` | `services/market-data/tests/early-close.test.mts`, a local lake with saved Yahoo charts and a throwaway chart spec |
| [Chart bars off the regular grid](data-quality.md#old-bars-off-the-regular-grid) | `/?symbol=STOCK:LMT` on `1h`, 2021-03-05: seven bars at half past, none on the full hour (after the owner's script) | the script on a local Postgres with production's rows, a local lake and a throwaway chart spec; `services/market-data/tests/repair-quarantined-candles.test.mts`, `scripts/tests/runbook-apply-gate.test.sh` |
| [Chart VWAP indicator](chart.md#vwap) | Indicators picker → VWAP, legend `Settings for VWAP`, `/?symbol=STOCK:...` for event anchors | `chart-vwap-settings.spec.ts`, `test:vwap`, `test:stock-events`, `test:snr` |
| [Chart Auto Trend Lines](chart.md#auto-trend-lines) | Indicators picker → Auto Trend Lines, legend `Settings for Auto Trend Lines`, `/?symbol=STOCK:COST` on 1W | `auto-trend-lines.spec.ts`, `test:indicators` |
| [Chart EMA 20/50/100/200](chart.md#ema-2050100200) | Indicators → Technicals → EMA 20/50/100/200, legend settings, reload | `ma-distance.spec.ts`, `test:indicators` |
| [Chart Moving Average Distance](chart.md#moving-average-distance) | Indicators picker → Moving Average Distance, legend `Settings for Moving Average Distance`, Timeframe and Chart type menus | `ma-distance.spec.ts`, `test:indicators` |
| [Chart ATR %](chart.md#atr-) | Indicators picker → Average True Range Percent, legend `Settings for Average True Range Percent`, Timeframe and Chart type menus | `atr-percent.spec.ts`, `test:indicators` |
| [Chart PMC and PPS (John Person)](chart.md#pmc-and-pps) | Indicators picker → Persons Market Catcher or Person's Pivot Study, `/?symbol=STOCK:SKHY` on 1D | `persons-studies.spec.ts`, `test:indicators` |
| [Chart what-if candles](chart.md#what-if-candles) | Signed in, Bollinger Bands, SMA or EMA on the chart: the legend row's `More actions` → What-if candles, the floating OHLC panel | `candle-scenario.spec.ts`, `test:candle-scenario` |
| [Chart S/R Vol and SNR](chart.md#sr-vol-and-snr) | Indicators picker → S/R Vol or SNR, `/?symbol=STOCK:IBM` (history from 1970) | `services/market-data` `npm test`, `test:health`, `test:snr`, `test:stock-route` |
| [Financials view](financials.md) | Chart right panel details → Metrics → Financials (stocks: Overview, Statements, Statistics, Dividends, Earnings, Segments) or Profile (funds), Back to chart; on a phone ☰ Menu → Watchlist → Metrics | `financials.spec.ts`, `financials-statistics.spec.ts`, `financials-overview.spec.ts`, `financials-earnings.spec.ts`, `financials-dividends.spec.ts`, `financials-segments.spec.ts`, `financials-profile.spec.ts`, `financials-phone.spec.ts`, `test:financials-view`, `test:financials-route`, `test:asset-details`; the scanner's quote, symbol description and Yahoo sources and the fund logo lookup (`tradingview-symbol-logos`, `financials-fund-sources`) in `services/scanner` `npm test` |
| [Financials native data layer](financials.md#native-data-layer) | No screen yet: the Expo app's `/api/financials` client, poll loop, kind lookup and shared view models; the Expo web proxy for `/api/financials` and `/api/asset-details` | `app/mobile` `pnpm test` (`financials-*.test.mts`, `metro-proxy.test.mts`), `pnpm typecheck`; Hermes behaviour needs a Release build in the iOS Simulator |
| [Financials native screens](financials.md#native-screens) | Expo app: a watchlist row → symbol page → Financials (six pills with their charts) or, for a fund, Profile and Holdings | `app/mobile` `financials*.spec.ts` (Expo web), `financials-shared-charts.test.mts`, `financials-chart-kit.test.mts`; iOS needs a Release build and a probe entry |
| [Financials over MCP](financials.md#mcp-get_financials) | Local stdio MCP with `PROCHARTING_API_URL` and `PROCHARTING_ACCESS_TOKEN`: `get_financials` (the Overview's SEC cards, statements, statistics and the dividends table; TradingView sections `source-not-offered`) | `test:mcp-financials`, `test:mcp-backtester` (tool list and scopes); a live call needs a fresh access token |
| [Scanner](scanner.md) | Screeners rail button, `/scanner`, saved presets, Strategies control | `scanner.spec.ts`, `scanner-proscript-signals.spec.ts` |
| [Scanner session bars](scanner.md#session-bars) | `/scanner` during or after the US session, a stock nobody charts | `services/scanner/tests/session-bars.test.mts`, `session-bars-postgres.test.mts`, `services/data-quality/tests/scanner-audit*.test.mts` |
| [Scanner inactive listings](scanner.md#inactive-listings) | `/scanner` or `/api/scanner` with any stocks screen, e.g. Price range 1M at most 10% | `services/scanner/tests/scan.test.mts`, a local scanner on copied production rows, the read-only `/api/scanner` check |
| [Scanner cold start](scanner.md#sub-features) | `/scanner` or `/api/scanner` in the minutes after a restart (the 06:00 UTC daily reboot, a deploy) | `services/scanner` `npm test` (`scan.test.mts`), `metrics-prewarm-postgres.test.mts`, a local scanner with the session-bar table locked; production: the `base-row prewarm` log line, the "Session prices are still loading" warning and the 06:03-06:28 UTC **Scanner availability** runs |
| [Scanner phone table](scanner.md#phone-table) | `/scanner` at phone width, the results table scrolled sideways | `scanner.spec.ts -g "usable on mobile|frozen Symbol column"` |
| [Scanner Extended hours](scanner.md#extended-hours) | `/scanner` → Add filter → Extended hours · Stocks, or the Extended hours tab | `scanner-extended-hours.spec.ts`, `test:scanner`, `test:scanner-export`, `services/scanner/tests/rows.test.mts` |
| [Scanner Sector checklist](scanner.md#sector-checklist) | `/scanner` → Add filter → Sector, or a Sector chip | `scanner-sector.spec.ts`, `test:scanner`, `services/scanner/tests/scan.test.mts` |
| [Scanner Price range](scanner.md#price-range) | `/scanner` → Add filter → Performance · Stocks → Price range, or a catalog search for "consolidation" | `scanner.spec.ts -g "Price range"`, `test:scanner`, `test:scanner-export`, `test:mcp-scanner`, `services/scanner/tests/scan.test.mts` |
| [Scanner two-hour timeframe](scanner.md#two-hour-timeframe) | `/scanner` → any chip's timeframe → `2 hours` | `services/scanner` `npm test` (`snapshot-worker`, `rows`, `scan`, `refine`, `trendline-settings` tests), `two-hour-rows-postgres.test.mts`, the read-only `/api/scanner` `RSI\|120` vs `RSI\|60` check |
| [Scanner VWAP filter](scanner.md#vwap) | `/scanner` → Add filter → Volume-Weighted Average Price (VWAP) | `scanner.spec.ts -g "VWAP"`, `test:scanner-vwap`, `test:scanner-vwap-mcp`, `services/scanner/tests/vwap-snapshot.test.mts` |
| [Scanner MCP capabilities](scanner.md#mcp) | Hosted `/api/mcp` and local stdio: `get_scanner_capabilities` → `scan_market` | `test:mcp-scanner`, `test:scanner-vwap-mcp`; `docs-smoke.mjs` proves guide rendering only |
| [Backtester universe picker](backtester.md) | `/backtester` → Choose symbols: search, Index chips, Market cap row, Import scanner CSV | `backtester.spec.ts` |
| [Account sign-in](auth.md) | Chart `Log in` / `Sign up`, the `/scanner` and `/backtester` account gate, a failed-OAuth URL `/?error=...` | `email-auth.spec.ts`, `signed-out-auth.spec.ts`, `test:auth-middleware` |
| [Documentation](documentation.md) | Backtester documentation link, `/docs`, desktop sidebar, mobile Menu | `docs.spec.ts`, `docs-smoke.mjs` |
| [Admin service health and logs](health.md) | Admin sections -> Health, `/admin/health`, service pages, API tokens, `/api/observability` and private MCP | `admin-health.spec.ts`, `admin-health-tokens.spec.ts` (dedicated config), `test:health`, collector tests |
| [Runtime telemetry](health.md#runtime-telemetry) | Browser runtime errors and foreground heartbeat on app pages | `runtime-telemetry.spec.ts`, telemetry ingress and shared telemetry unit tests; native/MCP delivery requires separate proof |
| [Release agent](github-actions.md#release-agent) | `procharts-release status` on VM 102, the branch `production-pin` | `scripts/tests/release-agent.test.mjs` |
| [Deploy VM main-only dispatch](github-actions.md#deploy-vm-main-only-dispatch) | **Actions -> Deploy VM -> Run workflow** on a branch other than main | YAML parse of `deploy-vm.yml` with the extracted guard under `bash -e`; job and step conclusions of non-main dispatches |
| [Daily tail main-only dispatch](github-actions.md#daily-tail-main-only-dispatch) | **Actions -> Maintain Daily Market Data -> Run workflow** on a branch other than main | YAML parse of `market-data-daily-tail.yml` with the extracted guard under `bash -e`; job and step conclusions of a non-main dispatch |
| [Chart drawings: parallel channel, regression trend, info line](drawings.md) | Chart left rail, line-tools menu | `drawing-tv-parity.spec.ts`, `test:drawing-tv-parity` |
| [Drawings on indicator panes](drawings.md#drawings-on-indicator-panes) | Signed in, RSI or MACD on the chart: draw on its pane, reload, open or copy a layout | `chart-layout-account-sync.spec.ts -g "RSI"`, `test:chart-layout-persistence` |
| [GitHub Actions runner cleanup, restart policy, placement and scanner dispatch](github-actions.md) | Actions job logs, Runners settings, **Report workflow health** workflow, **Scanner availability** dispatched runs, VM 104 administration | `scripts/tests/github-runner-cleanup.test.sh`, `scripts/tests/github-runner-scanner-dispatch.test.sh`, `scripts/tests/workflow-runners.test.mjs`, `app/procharts/tests/telemetry.test.mts` (reporter retries), live job logs and disk measurements, `systemctl show` restart settings, container `oom_score_adj`, the stale-chip and app-image steps' `memory-report.sh` summaries |

Native mobile, the other chart drawings, indicators other than VWAP, S/R Vol, SNR, Auto Trend Lines, EMA 20/50/100/200, Moving Average Distance, ATR %, PMC and PPS, alerts, replay, custom strategies,
backtest runs and results (beyond the universe picker), admin, and other MCP/service operations have additional tests elsewhere in the repo.
Add a feature file when a task needs their reusable user-flow verification.


[Data-quality operations](data-quality.md) covers private health/status endpoints, provider repairs, scanner readiness, and GitHub incident lifecycle. It supplements scanner UI checks; mocked browser rows do not prove live provider coverage.
