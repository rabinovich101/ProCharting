# ProCharting Architecture

This file is the map: what runs where, how data moves, and which contracts cross areas. The detail
for each area is in a topic file under [`docs/architecture/`](docs/architecture/). Read this page,
then open only the topic you need.

## Keeping these docs current

- Describe the current state. No dated sections, changelog entries, incident write-ups or one-off
  measurements: history lives in git and pull requests. Open items live in `todo.md`.
- Put new detail in the matching topic file and edit it in place. When behaviour changes, rewrite
  the old text instead of appending a correction below it.
- Edit this index only when the system map, a cross-cutting contract or the topic list changes.
  Keep it under 200 lines.
- Code, specs and docs cite some headings by name ([Cited headings](#cited-headings)). Keep those
  headings, or update the citing comment when one moves.
- The 10,694-line file this replaced is in git: `git show a4969942:ARCHITECTURE.md`.

## What runs where

Production is VM 102, serving `tradingvoo.com` through Cloudflare Tunnel. The VM
builds nothing: CI pushes images to GHCR and `scripts/deploy-vm.sh` releases them.

| Component | Code | Role |
| --- | --- | --- |
| Caddy | `infra/proxy/Caddyfile.tmpl` | Owns `127.0.0.1:3000`, proxies to the live app slot |
| App | `app/procharts` | Next.js 15 App Router: chart, scanner, backtester, admin, `/docs`, `/api/*` |
| Market data | `services/market-data` | OHLCV lake in Postgres for stocks, indices, forex, commodities and bonds; durable backtest runs |
| Scanner | `services/scanner` | Precomputed `scanner_metrics` snapshot; answers `POST /scan` as one indexed query; stores SEC, TradingView (scan, quote websocket and symbol description) and Yahoo payout financials for `GET /financials` |
| Data quality | `services/data-quality` | Audits and repairs lake candles and scanner readiness |
| Observability | `services/observability` | Private operational checks, incidents, retained logs and bounded client telemetry for Admin Health |
| Python runner | `services/python-runner` | Sandboxed compiler for the Python strategy beta |
| Alerts | `services/alerts` | Evaluates account chart alerts with email on and sends their emails through Resend; optional, deployed by `scripts/deploy-alerts.sh` |
| Supabase | `infra/supabase` | Self-hosted Auth (GoTrue) and Postgres with RLS; the lake and scanner tables live here too |
| Redis | `infra/redis`, `app/procharts/lib/redis-cache.ts` | Shared API cache, rate limits, distributed admission; one non-persistent instance both app slots use |

The app is released blue-green on two slots (`:3001`, `:3002`) behind Caddy, health-gated, with
`scripts/rollback-vm.sh` as the same path in reverse. `infra/kubernetes` is a delivery path for a
future cluster. CI tests its manifests, but it has never been applied. VM 102 reboots itself every
day at 08:00 Asia/Jerusalem from root's crontab. About 1.5 minutes of site outage follow, and on
2026-10-06 about 40 minutes without scanner capacity.
See [deploy-and-infra.md](docs/architecture/deploy-and-infra.md#vm-102-daily-reboot).

## Repository layout

```
app/procharts/      Next.js product app (app/, features/, lib/, components/)
app/mobile/         Expo native app
packages/           @procharting/* charting library, proscript, scanner-core, mcp, prices
services/           market-data, scanner, data-quality, python-runner, alerts
infra/              supabase, kubernetes, proxy, github-runner
design/             design system: DESIGN.md, tokens, gallery, WORKFLOW.md
docs/architecture/  the topic files below
```

The product chart does not use the `@procharting/core` library. It paints its own Canvas2D in
`features/chart`, and imports only `packages/scanner-core` and `packages/proscript` from
`packages/`. See [repository.md](docs/architecture/repository.md).

## Main data paths

1. **Crypto charts.** The browser loads history through the app's kline proxies (`/api/binance`,
   `/api/bybit`, `/api/crypto`) and streams live bars from the venue WebSockets through
   `crypto-websocket-coordinator.ts`. Crypto is not stored in the lake.
   [chart-data-loading.md](docs/architecture/chart-data-loading.md)
2. **Stock and other lake venues.** The browser calls `/api/stocks`. The app asks the lake, which
   serves Postgres and fetches only missing ranges from Yahoo or Alpaca SIP. Live updates come
   from the `/api/stocks/stream` SSE relay. Nothing bypasses the lake with an unpersisted provider
   row. [market-data-lake.md](docs/architecture/market-data-lake.md)
3. **Quotes and sessions.** Snapshots, extended-hours quotes and the pane `Stale` chip come from
   `/api/stocks/snapshots` and the session model. `/api/stocks/ticks` can tick watchlist
   rows between snapshots; it is off until its data rights are verified.
   [quotes-and-symbols.md](docs/architecture/quotes-and-symbols.md)
4. **Scanner.** `/api/scanner` runs one executor (`lib/scannerServer.ts`). Stock and index rows
   come from `services/scanner`; crypto rows come straight from Binance and Bybit. In the engine,
   triggers on `market_candles` queue snapshot refreshes, and leader-only workers refresh
   fundamentals and the symbol directory. No stock scan waits on a third party. A stock nobody
   charts gets its settled daily bar only from the lake's nightly SIP sweep
   ([market-data-lake.md](docs/architecture/market-data-lake.md#backfill-and-scheduled-maintenance)).
   [scanner engine, worker admission and database pools](docs/architecture/scanner-engine.md),
   [scanner-fields.md](docs/architecture/scanner-fields.md),
   [Community strategy signal parity, readiness, and scan-time freshness](docs/architecture/indicators.md#community-indicator-signals-and-strategies-in-the-scanner)
5. **Backtests.** The chart's Strategy Lab runs ProScript in the browser. `/backtester` creates
   durable runs that `services/market-data` executes.
   [strategy-lab.md](docs/architecture/strategy-lab.md)
6. **MCP.** `/api/mcp` (hosted) and `packages/mcp` (stdio) expose scans and backtests to LLM
   clients over the same engines; stdio also serves SEC financials through `/api/financials`
   (`get_financials`). [mcp-server.md](docs/architecture/mcp-server.md)
   Private health and logs use `/api/observability` and `/api/observability/mcp`, with
   read-only tokens managed at `/admin/health/tokens`.
7. **Accounts.** Supabase Auth owns identities. Saved layouts and watchlists are owner-scoped rows;
   signed-out visitors get the free tier.
   [accounts-and-auth.md](docs/architecture/accounts-and-auth.md)
8. **Financials.** The app's `/api/financials` (signed-in accounts, Bearer token) reads the
   scanner's `GET /financials`, which serves stored documents plus the lake closes the ratio tabs
   need (one read inside the request, never a provider call). The scanner's leader-only financials
   worker (opt-in flag, on for the VM) fetches SEC companyfacts (with the 10-Q XBRL instances a
   quarter's share count needs, and a successor filer's predecessor), TradingView statement
   history, TradingView's quote websocket (paced, budgeted, outside the claim; it also carries the
   company profile and segment revenue, with About from TradingView's symbol description) and
   Yahoo's payout fallback on demand, and the first two for a prewarm list. For ETFs and ETNs it
   also fetches the fund scan, the quote websocket's fund session (holdings, exposure, payouts),
   TradingView's chart websocket (AUM and flows), each a source of its own behind one shared socket
   gate, and the holdings' and issuer's logo ids from TradingView's `global/scan` REST. It stores
   them in migrations 044, 045 and 046's tables. The chart's Financials view (the details header's
   Metrics menu) reads it over the analysis area and computes Statistics and the Overview in the
   browser. All six company tabs are built (Overview, Statements, Statistics, Dividends, Earnings,
   Segments), and a fund's Profile (Overview, Holdings); the view follows the answer's view kind.
   Statements follow TradingView's template for the company (the quote's `report_type`). The
   native app draws them as TradingView's phone page tabs under the symbol page's quote, every pill
   and chart included, reusing the view models and the chart geometry by relative path.
   [financials.md](docs/architecture/financials.md), [mobile.md](docs/architecture/mobile.md)

## Cross-cutting contracts

- **A series tail is not a live price, and a live price does not rewrite a settled bar.** Price
  displays read `selectOpenBarClose`; quote-driven revision of the newest candle is narrowly
  gated. [chart-data-loading.md](docs/architecture/chart-data-loading.md#price-contracts)
- **One render loop.** `ChartWorkspace` owns the only `requestAnimationFrame` loop and repaints
  only when marked dirty.
  [chart-canvas.md](docs/architecture/chart-canvas.md#chart-render-loop-contract)
- **One dismiss stack.** Click-outside and Escape go through `lib/useDismissLayer.ts`, not
  per-surface listeners; a chart menu stops every other key, so the chart's hotkeys cannot fire
  from it.
  [chart-canvas.md](docs/architecture/chart-canvas.md#dismiss-layer-contract)
- **Migrations stay compatible with the previous release**, because they run while it still
  serves. A deploy runs a phase from its first new or edited migration file, and each statement
  waits at most 5 s for a lock. [deploy-and-infra.md](docs/architecture/deploy-and-infra.md#migrations)
- **Public Supabase config is resolved per request**, not baked into the image.
  [accounts-and-auth.md](docs/architecture/accounts-and-auth.md)
- **UI starts in the design system.** `design/DESIGN.md` and `design/WORKFLOW.md` come before app
  code. [repository.md](docs/architecture/repository.md)
- **Every number setting is `NumberInput`** (`components/ui/number-input.tsx`): a typed draft
  while focused, no spinner arrows. Never bind `<input type="number">` straight to a number.
  [repository.md](docs/architecture/repository.md)

## Topic files

| File | Covers |
| --- | --- |
| [repository.md](docs/architecture/repository.md) | Layout, packages, MIT licensing and distribution, chart and worker cleanup, app module boundaries, design system and bundled fonts, lint/typecheck, e2e harness, verification skills |
| [deploy-and-infra.md](docs/architecture/deploy-and-infra.md) | CI, runner placement on a public repository, VM release and rollback, the release agent, migrations (the per-file ledger, the 5 s lock timeout), the Deploy VM build's cache policy (no GHA cache for the app image), VM storage, the Proxmox host NVMe (APST off since its 2026-10-21 hang), the VM's daily 08:00 reboot, scanner availability alerts, GitHub's measured schedule cadence and the VM 104 dispatch timers (scanner monitor; the nightly daily tail at 21:30 UTC with its session guard), the off-host outage monitor (Cloudflare Worker), the domain registration and its registry monitor (the 2026-12-01 expiry), Kubernetes boundary |
| [accounts-and-auth.md](docs/architecture/accounts-and-auth.md) | Supabase runtime and schema, auth flows, bearer-token routes, admin panel, access tiers, saved layouts |
| [observability.md](docs/architecture/observability.md) | Admin health pages, token management, read-only health API/MCP, operational checks (including `quality-stored-basis`: stock series left on another price basis), incidents, durable logs and nested diagnostics, bounded newest-first journal reads, telemetry ingestion and its gap during a deploy's collector swap (an unchanged collector is reused; the CI reporter retries through a swap), logger coverage (including `lake_candles_failed` and `stock_snapshot_failures`) and retention limits |
| [market-data-lake.md](docs/architecture/market-data-lake.md) | Lake schema and service (HTTP API, `GET /candles` time rule, access log), gap-fill (a history page never replaces its newest stored bar), provider rules (a US stock's regular intraday bars end at the early close of a short day; a US stock index's last hourly bar of it is keyed 12:30; the `1h` to `12h` bars of `^VIX`, the Treasury yields and ten more indices are made of 5m rows, because their hourly rows overlap at Yahoo, and so are `^VIX`'s `30m` and the yields' `15m` and `30m` bars, which Yahoo starts at other times in the night session and on short days), reused tickers (the providers serve the new holder's history under the key; the owner-run series reset), the SIP daily price basis check (Alpaca's splits and spin-offs verified against Yahoo by which prices show no false jump, and against the stored series where Yahoo proves nothing), the days without a trade Alpaca serves from before a listing (left out where Yahoo or the lake dates the listing and both of Alpaca's answers agree), the intraday price level (bars of a session whose daily price is refused or not proven are stored on the price of its daily bar, and stored ones that are off are audited after the days have moved, when charted, and in a daily pass), the stored-basis probe (a pass over every stock's stored daily history: a restated one restarts its history walks, a disputed one is kept and reported, one two walks cannot fix is reported; weeks and months follow days verified against splits, missing volume is rebuilt from complete SIP sessions; days only Yahoo has are compared beside SIP's), the windows of an intraday history walk (inside or before what Yahoo keeps, 200 days at most), extended trading hours (the `stocks_extended` venue and its 04:00-anchored grid), daily/weekly/monthly keying (Yahoo 1wk asked from a UTC Monday; an impossible forming week or month rebuilt from the 1d path, one that still holds a price from before a split cut back to its days; a closed week's last day counted once where Yahoo's days prove it), SIP daily bad prints, old bars off the regular session grid (a read-only [census](docs/runbooks/stock-off-grid-legacy-bars-census.sql) and the owner-run [script that moves them to quarantine](docs/runbooks/2026-12-25-off-grid-legacy-bars-quarantine.sql)), repair CLIs, the listing inception marker (migration 053: Yahoo's first trade date, the history-verified first candle, which proves only that Yahoo's daily endpoint has nothing older, and the reader contract for young versus incomplete series, under which a weekly or monthly trade before the first daily bar disproves inception, which the scanner applies to price windows, All-time levels and anchored VWAP; migration 054 re-queues a symbol's daily scanner snapshot when its daily marker changes, and the snapshot worker re-queues its weekly and monthly ones when the daily answer moves), days Alpaca completed later (five NYSE sessions in 2021 and 2022, with both SIP responses checked before adding trades to weeks and months), data-quality service (the lake consistency sweep re-audits SIP daily outliers and the days of a week that holds more volume than they do; the quote audit holds a symbol with no quote for 24 h and asks a non-sentinel symbol at most once per recheck interval; history walks pass unstorable provider rows and an Alpaca bar the lake keeps beside Yahoo's, step past stored history the provider no longer serves, mark only the first bar a window vouched for, and serve prioritized walks first) |
| [chart-data-loading.md](docs/architecture/chart-data-loading.md) | Bar density, opening load, kline proxies, stock routes and SSE, extended trading hours (`session=extended`, the echo, session-aware series keys), crypto sockets, series authority |
| [quotes-and-symbols.md](docs/architecture/quotes-and-symbols.md) | Instruments, sessions and extended hours, snapshots (404 for a symbol with no quote, 502 for a provider failure), stock ticks (off; the shared Yahoo socket, the source comparison, the order of poll answers), price flash, symbol search, market breadth |
| [scanner engine, worker admission and database pools](docs/architecture/scanner-engine.md) | Scanner service, pools and leadership, shared snapshot reads (base rows held per source and joined in process, the cold-start `pg_prewarm` warm-up of the three base-row tables), inactive listings (a scan leaves out a row whose last bar is more than 14 days before the session most rows share, unless 100 rows share that bar, as a stalled refresh leaves them), support diagnostics, refresh queue and the derived `2h` rows, session bars (today's delayed bar for stocks nobody charts; an interactive scan waits at most 3 s for the first overlay read after a start), sweeps and the `/coverage` ready-marker tally, fundamentals, symbol directory, price-window eligibility (a current listing the lake's reader contract proves younger than a New high / New low / Price range window, by its inception marker and no older weekly or monthly trade, is left out and disclosed, never refused; any other series without a candle at the window's opening is incomplete, and strict scans refuse it), All-time levels only for a daily history that reaches inception (a listing the inception marker dates before 1970 never gets them and is disclosed, never refused), cold custom-window reads (the history probe from the window edge, HTTP 202 while a long read runs), where the financials worker and `/financials` sit |
| [financials.md](docs/architecture/financials.md) | SEC statements, TradingView history, the TradingView quote websocket (profile, segment, layout, capital structure and history blocks), TradingView's symbol description (About) and the Yahoo payout fallback, and the fund Profile's sources (fund scan, fund session with its logo lookup, chart websocket, the shared socket gate): sources per view section, identity, normalizers and their known limits, migrations 044, 045 and 046, worker triggers and the quote, Yahoo and fund steps, content revision convergence, provider outages and quiet window, SEC budget, scanner and app API contracts and version skew, ratio data (lake closes, settled close, the browser ratio engine, guards, forward rows, known limits), the Financials view (shell, the `•••` overflow shared by the tab bar and the statement row, and its phone-width rules, data hook, Overview with profile and Segment revenue, Statements, Statistics, Earnings, Dividends and Segments tabs, chart primitives, their bar spacing by analysis area and their columns in Chromium's layout units, value axis, the view's type and the axis columns and label wraps measured from rendered text, the palette and tooltip tones, the tooltip fade and the Metrics and More menus), the MCP tool `get_financials` (SEC-only source rule, outcome mapping), the native client (ETag revalidation, the rules for the libs it shares), operations |
| [scanner-fields.md](docs/architecture/scanner-fields.md) | `/scanner` request path, paging, export, filter builder and its typed-value checks, field families (price extremes and the Price range consolidation screen among them), table views and the pinned header, presets |
| [indicators.md](docs/architecture/indicators.md) | VWAP, MACD divergence, EMA 20/50/100/200, Moving Average Distance, ATR %, PMC and PPS (John Person), Supertrend, slope, Custom ProScript indicators, community signals, volume studies |
| [support-resistance.md](docs/architecture/support-resistance.md) | Multi-timeframe SNR, S/R Vol zones, S/R Breaks, and their scanner filters |
| [alerts.md](docs/architecture/alerts.md) | The alerts service: leader lock, server-side evaluation of every price, volume and drawn-line alert, email on or off, through the app's candle routes (the Alerts list counts these as monitored with no chart open; an open tab announces what the service records), the claim, the email outbox sender (caps, expiry, Resend idempotency, unsubscribe token) |
| [auto-trend-lines.md](docs/architecture/auto-trend-lines.md) | Trend line detector, chart study, scanner fields, settings and coverage |
| [strategy-lab.md](docs/architecture/strategy-lab.md) | ProScript engine, Strategy Lab, `/backtester`, durable runs, Python beta, `/docs` |
| [mcp-server.md](docs/architecture/mcp-server.md) | MCP tools, transports, capability discovery, candle windowing, durable runs, `get_financials` (stdio, SEC-only), the scan tools that return TradingView scan data |
| [chart-workspace.md](docs/architecture/chart-workspace.md) | `/` page ownership, startup path, split panes, the Financials view's workspace gates, navigation, time zone, edit history, deep link |
| [chart-canvas.md](docs/architecture/chart-canvas.md) | ChartWorkspace modules, pane and drawing lifetimes, render loop (and its Financials paint gate) and dismiss contracts, drawings and their persistence |
| [chart-widget-bar.md](docs/architecture/chart-widget-bar.md) | Widget bar, watchlist and its menu (recently used lists), Metrics menu, asset details, performance block, live browser title |
| [chart-controls.md](docs/architecture/chart-controls.md) | Command bar, dialogs, legends, painters, earnings markers (signed-in, from `/api/financials`), the RTH/ETH session switch and pre/post-market shading, bar replay, what-if candles (a frozen and hand-drawn tail that Bollinger Bands, SMA and EMA are recalculated over), price scale, time axis, ratio expressions, alerts |
| [mobile.md](docs/architecture/mobile.md) | Expo app, saved watchlists, native candle freshness, chart-state limits and runtime telemetry, the Financials data layer and what Hermes lacks, the Financials screens (page tabs, fetch on first open, the period table), mobile web chart shell, finger drawing, touch navigation bar and reset gesture, the `Mobile app` CI job's failure evidence artifact |

Related: [docs/mobile-architecture.md](docs/mobile-architecture.md) (native app plan),
[docs/runbooks/](docs/runbooks/), [docs/guidelines.md](docs/guidelines.md) (coding rules).

## Cited headings

| Heading | File | Cited by |
| --- | --- | --- |
| Chart Render Loop Contract | chart-canvas.md | five components under `app/procharts/features/chart/components` |
| Painters | chart-controls.md | `app/procharts/tests/e2e/session-volume-profile.spec.ts` |
| GitHub Actions runner isolation | deploy-and-infra.md | `.github/workflows/ci.yml` |
| Scanner availability monitoring | deploy-and-infra.md | `infra/github-runner/README.md` |
| Outage monitoring | deploy-and-infra.md | `infra/outage-monitor/README.md`, the incident issue body |
| Pane freshness | quotes-and-symbols.md | `docs/findings-delisted-symbols-confirmed-fresh.md` |
| Market breadth symbols | quotes-and-symbols.md | `todo.md` |
| Custom ProScript Indicators | indicators.md | `infra/supabase/migrations/034_proscript_indicators_delete.sql` |
