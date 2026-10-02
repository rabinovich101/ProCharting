# Strategy Lab and backtesting

ProScript compilation and simulation, the chart's inline Strategy Lab, the durable `/backtester`
service and its result contracts, the sandboxed Python beta, and the `/docs` site.

## Product boundary

- The right-rail `Strategy tester` control (`rail-pine` icon) opens the docked Strategy Lab. No
  surface claims Pine compatibility: TradingView ships no embeddable Pine compiler and excludes Pine
  from its own libraries, so Pine import is a separate licensing and conformance project.
- Out of scope: limit and stop-limit orders, pyramiding, multi-symbol or multi-timeframe requests,
  optimization, live trading. Each needs wider execution and data contracts.

## ProScript engine (`packages/proscript/src/index.ts`)

- The shared, deterministic strategy boundary; `app/procharts/lib/strategy.ts` re-exports it for
  the app and MCP. It parses line-oriented ProScript v1 into a typed AST and evaluates only
  enumerated series, indicators, conditions and orders: no JavaScript evaluation, no DOM, network,
  wall clock, storage, randomness or app state.
- Limits: 20,000 characters, 400 lines, 32 series, 16 rules, lookback and offset 2,000, 100,000
  bars per run. `ProScriptError` carries the 1-based source line.
- Full, precompiled and compact execution share one engine. Compact serves metric-only callers;
  the durable worker does one full run per symbol to persist metrics and trades without rerunning.
- Settings and defaults: `initial_capital` 10,000, `position_size` 100% of equity, `commission`
  0.10%, adverse `slippage` 0.05% (both accept 0-25%).
- Series: `open`, `high`, `low`, `close`, `volume`, `bar_index`. One grammar for values and
  conditions, loosest first: `?:`, `or`, `and`, comparison, `+ -`, `* /`, unary `-`/`not`,
  `[offset]`, primary. Truthy means finite and non-zero; comparisons yield 1 or 0, so
  `trend = close > sma50` is a reusable series.
- Any operand takes a constant offset (`close[1]`). A non-finite operand makes a comparison false,
  so warm-up bars do not fire rules. Division by zero gives `na`; `na` masks a bar out of a window.
- Functions: `sma`, `ema`, Wilder `rsi`, Wilder `rma`, `highest`, `lowest` over
  `(source, length)`; `atr(length)` (true range smoothed with `rma`);
  `percentile(source, length, rank)` (nearest rank, rank 0-1, full window required, `na` skipped);
  `crossover` and `crossunder`. Lengths and ranks must be literals.
- Expressions are materialised once per run, cached by AST node. Monotonic windows (extrema) and a
  coordinate-compressed rank index (percentile) avoid per-bar rescans, which keeps the public
  5,000-bar MCP envelope bounded at the compiler ceilings.

### Broker model

- Candles must be validated, strictly ascending and unique. Indicators read only current and
  earlier bars and stay unavailable through warm-up.
- Rules run after a bar closes and fill at the next bar's open, never on the signal close. One
  position at a time; an opposite entry reverses it; every executed side pays costs. Exit reasons:
  `rule`, `reversal`, `stop`, `end-of-data` (a position open at the end closes at the final close).
- `stop_loss` and `trailing_stop` (`<multiple> * <series>` or `<pct>%`) trigger inside the bar; a
  gap through the level fills at the open as `stop`. The stop measures from the fill, the trail
  from the best close since entry; with both, the tighter level governs.
- The risk unit is sampled at the signal bar (the bar before the fill), since the fill bar's value
  is unknowable at its open. An unavailable, non-finite or non-positive distance disables that
  control for the entry; there is no fallback distance and the trade is not rejected.
- Results: equity and drawdown series, closed-trade ledger, direction-neutral metrics, buy-and-hold
  comparison, exposure, tested bar count and the properties used.

## Inline Strategy Lab (`features/strategy/components/StrategyLab.tsx`)

- Single-symbol: it takes the active `ChartPaneState` symbol, timeframe and candles, drops an
  unelapsed newest candle, and auto-runs only when the completed-candle snapshot changes, so live
  ticks do not rerun it. Backfilled older candles widen the next run without touching chart state.
- Shows closed vs loaded bar scope, Overview and trades, and links to `/backtester`; it owns no
  universe or batch state. The source field is a plain textarea; `ProScriptEditor` takes geometry
  from CSS custom properties, so adopting it here is a swap.

## `/backtester` client (`app/procharts/features/backtester/`)

- Editor/Results tabs below 680px. The browser reaches the service only through `/api/backtester/*`
  proxies (`lib/backtester-service.ts`).
- One timeframe control serves Selected and All scopes, kept across switches, with all 11 lake
  intervals. `TIMEFRAME_RECOMMENDED_BARS` in `components/BacktesterClient.tsx` (`30m` 500, `8h`
  900, `12h` 500, `1w` 520, `1M` 120, else 1,000) applies until Bars is edited; the maximum is
  100,000. The defaults are retention-aware, sized to what the lake keeps per interval; a count
  past cached depth fails the 90% coverage floor and turns symbols into failures.
- From/Through: paired UTC dates, both or neither. From is inclusive; Through is inclusive to the
  user and stored as the next exclusive UTC midnight. Blank keeps latest-N bars. Bars stays the
  per-symbol cap inside the window; requested dates are shown apart from actual history bounds.
- An operational tape under the controls shows Processed, Progress, Successful and Failed from the
  polled run snapshot, on every tab and after completion, with no second aggregation path.
- The browser keeps the source and run id, polls compact progress and results, and loads trades
  only while the Trades tab is open. Result and trade pages are 100 rows; trades support symbol
  search and keep target order, then execution order. Candles, series, equity curves and unbounded
  collections never reach the browser.
- CSV/PDF controls appear for terminal runs with at least one processed symbol (cancelled, partial
  and failed-after-progress included); a preflight on the same route surfaces errors first. The
  workbench secondary-link control links to `/docs`.

### Universe picker (`components/UniverseSelectorDialog.tsx`)

- Search accepts one-character tickers and opens with the first 50 symbols. Unfiltered search uses
  the proxied `/api/backtester/universe` and renders at most 50 matches (`SEARCH_LIMIT`).
- Index (S&P 500, Nasdaq 100, Nasdaq, Russell 2000, Russell 3000) and market-cap filters use
  `/api/backtester/screen` (`lib/backtesterScreen.ts`), since the service catalog is symbols-only.
  It calls `scanner.tradingview.com/america/scan` directly (`/scanner` uses `services/scanner`):
  `symbolset` per index, exchange filter for Nasdaq, `market_cap_basic` condition, one request.
- `lib/universeFilters.ts` holds the index ids and the market-cap condition grammar (`gt`, `gte`,
  `lt`, `lte`, `eq`, `between`; K/M/B/T values via the scanner's `parseScannerNumber`), shared by
  the picker, the screen route and the `screen_us_stocks` MCP tool (`parseMarketCapFilter`). It
  copies the screener's operator wording but is not used by `/scanner`.
- Screens are cached per index and condition for 10 minutes (64-entry in-process map over Redis,
  stale on error), capped at 4,000 rows, sorted by market cap descending; the text query filters
  them in memory over symbol and company name. `BRK.B` is rewritten to the Yahoo-normalized `BRK-B`.
- Screens return whole so "Add all" covers every match, while the list renders 100 rows at a time
  (`RESULT_PAGE_SIZE`) behind a "Show N more" pager. Bulk-add stops at the 500-symbol run cap,
  which the sort makes the largest 500. Membership is present-day, as the dialog states.
- CSV import (`features/backtester/csvSymbols.ts`, a pure parser for scanner CSV exports with
  Symbol/Ticker aliases): over 50 MiB is rejected before reading; parsing stays within 128 columns
  and 50,000 rows, the scanner CSV export's own bounds (`lib/scannerTable.ts`), so change both
  together; `BRK.B` becomes `BRK-B`; duplicates drop in file order. It replaces only the dialog
  draft (Apply commits). The review list shows optional name and exchange cells; the receipt
  counts duplicate, invalid and over-limit rows; a failure keeps the prior draft. Nothing is
  uploaded: the same ordered `symbols` array goes to `/api/backtester/runs`.

### Editor and diagnostics

- `features/strategy/components/ProScriptEditor.tsx` (`code-editor`): a non-wrapping textarea on
  fixed 21px rows (`--editor-line`); the line-number gutter and row wash move by writing
  `translateY` on `scroll`, not by re-rendering. The row height must stay an integer because rows
  are placed by multiplying it.
- `lib/proscriptDiagnostics.ts` runs `compileProScript` in the browser and marks the error line in
  a strip that jumps the caret there. `BacktesterClient` debounces it 220ms and skips it during a
  run. It is advisory: Run stays enabled and the service decides what compiles.

### Visual layer

- Spec: `design/DESIGN.md § Workbench` (gallery `workbench`, `data-table`, `metrics`,
  `code-editor`): 48px `command-bar` with one filled accent action, `rail` clusters split by
  `divider`, sticky-first-column `data-table`, one `-primary` `metric-tile` per pane,
  `empty-state`, `error-banner`, `pager`. Promoted tokens: `--positive-dense`/`--negative-dense`/
  `--warn-dense` (4.5:1 at 11px on paper, aliasing the chart tones on dark), `--scrim`, and the
  radius/spacing/elevation scales.
- `features/backtester/backtester.module.css` overrides `StrategyLab.module.css` by import order;
  never edit the shared module for `/backtester`, since `/` loads it too.
- Workbench density 12/13/14 (`design/DESIGN.md § Typography`, "Two densities") is set only by
  restating the three canvas `-size` tokens on `.page`. No rule encodes its own density, the chart
  at `/` is untouched, and components borrowed from the inline Strategy Lab re-type by inheritance
  without editing the shared module; do not hard-code sizes per rule. Added roles:
  `--type-cell-label` (14/600), `--type-mono-cell` (13/500), `--type-eyebrow-cap` (12/600 caps).
  `/scanner` keeps the canvas density (10/11/12).
- Light tokens and color scheme (`<main data-theme="light">`). While mounted, `BacktesterClient`
  sets `data-backtester-theme="light"` on `<html>` and restores the prior value on unmount, so
  short-height scrolling and elastic overscroll cannot reveal the app's dark root background. The
  chart's persisted theme is never read or written. Ledger tones stay WCAG-AA at 10px.

## Create route (`app/procharts/app/api/backtester/runs/route.ts`)

- Reserves an auth slot first (20 per IP and 100 global per minute; 8 concurrent, 2 per IP), then
  verifies the Supabase bearer server-side; the order is what stops invalid bearers from
  generating unbounded Supabase auth calls. Then one active create per account plus 8 per user, 30
  per IP and 120 global per 5 minutes, 4 concurrent, 2 per IP, before market-data or the compiler
  is reached. Bad sessions get 401; an auth-service outage is a retryable 503.
- Client IP: `lib/trusted-client-address.ts` reads only the header named by
  `BACKTESTER_TRUSTED_CLIENT_IP_HEADER` (historical name, shared with admin login, scanner export
  and other limiters); unset means one fail-closed `unknown` bucket. The VM deploy sets
  `cf-connecting-ip` because the app is loopback-only behind Cloudflare Tunnel; the Kubernetes base
  sets `x-real-ip`.
- Proxy and market-data each stream-cap create bodies at 128 KiB, so a forged `Content-Length` does
  not help. The proxy deadline covers the body read and upstream call, cancels a stalled reader and
  always releases the slot. The bearer is never forwarded to market-data.
- MCP clients on a public `PROCHARTING_API_URL` send `PROCHARTING_ACCESS_TOKEN`, only over HTTPS or
  loopback HTTP; trusted deployments use `MARKET_DATA_URL`. See [mcp-server.md](mcp-server.md).

## Python beta (`services/python-runner`)

- Used for selected-symbol backtests and chart indicators. `python_runner/compiler.py` parses with
  `ast`, accepts only the direct-import `procharting` SDK and a bounded literal/series/rule grammar,
  and emits ProScript (`python-ast-v1`). Source never reaches `exec`, `eval`, bytecode, import
  loaders, shells or subprocesses; attributes, subscripts, arbitrary calls or imports, functions,
  classes, loops, comprehensions, async, reflection, file or network APIs and dunders have no
  accepted AST path. Bounds: 20,000 characters, 400 lines, 2,000 AST nodes, depth 100, lookback
  2,000, 32 series, 16 rules, request and response size. It receives source text only.
- Isolation (`services/market-data/docker-compose.yml`): `network_mode: none`, HTTP over
  `/run/python-runner/compiler.sock` in a named volume market-data mounts read-only (so the
  compiler has no route to market-data's HTTP mutation surface), user `10001:10001`, read-only
  root, `noexec` tmpfs, no capabilities, `no-new-privileges`, init, 0.5 CPU, 128 MB, 32 PIDs, 4
  concurrent compiles, logs capped at 3 x 10 MB. Directory `0770` and socket `0660`, GID 10001;
  market-data gets supplemental GID 10001 (Kubernetes: `runAsGroup`/`fsGroup`), so a UID/GID 1000
  process cannot reach it.
- Market-data (`src/python-runner.ts`) is the only client: `PYTHON_RUNNER_TIMEOUT_MS` (default
  2,000ms), bounded response, pinned version, and a ProScript recompile of the lowering before
  accepting it. Validation errors are 400; busy, unavailable, incompatible or invalid output is a
  retryable 503 before insertion. `/health` runs a real compile whenever the runner is configured,
  so a dead or incompatible socket marks market-data unready instead of only breaking Python
  creates.

### Python strategies

- `strategy_language` is frozen identity and part of idempotency. Admission stores the Python and
  its validated lowering (`lowered_strategy_source`) with the run and targets in one transaction.
- Workers and cancellation recovery compile only the lowering, so compiler outages or upgrades
  cannot change a queued run. Engine version `python-ast-v1+proscript-v2`; everything downstream
  is the ProScript v2 path. The worker fails a run whose language and engine version disagree.
- The API and migration 014 reject Python full-universe runs. ProScript is the default; browser
  storage keeps one draft per language; restored runs restore their language. MCP durable tools
  submit ProScript only.

### Python-authored indicators

- `features/indicators/components/IndicatorEditorDialog.tsx` has the same `ProScript | Python Beta`
  switch, one buffer per language. ProScript validates in the browser; Python is validated by the
  publish request itself, whose error lands in the same strip.
- The route picks the program kind: `POST /compile` (strategy) or `POST /compile/indicator`
  (`compile_indicator()`); the body stays `{"source": ...}`. Disjoint SDKs: indicators import
  `indicator`, `plot`, `plot_shape` and series functions, never strategy, order or risk calls;
  strategies cannot import `plot`. Indicator mode reserves `indicator`, `overlay`, `plot`,
  `plotshape`, `true`, `false` (ProScript's `INDICATOR_RESERVED_NAMES`). `plot()` and
  `plot_shape()` take a defined or built-in series name, not an expression, because ProScript's
  `plot`/`plotshape` statements take a bare identifier.
- `PythonRunnerClient.compileIndicator()` recompiles with `compileProScriptIndicator`
  (non-indicator output is a 503). Market-data `POST /indicators/compile` (2 in flight, 64 KiB)
  returns source, title and pane; the app calls it server-side only via
  `lib/indicator-python-service.ts`.
- `POST /api/indicators` and `PATCH /api/indicators/[id]` take an optional `language`, lower Python
  first and store ProScript in `source`, so hashing, dedupe, rendering and sharing never need the
  compiler. `language` and `authored_source` (`033_proscript_indicators_authoring.sql`; a CHECK
  requires non-blank source for Python, none for ProScript) let the indicator picker label the
  dialect (`indicators-dropdown.tsx`) and the editor reopen the author's Python; the client drops
  Python rows lacking it. See [indicators.md](indicators.md).

## Durable runs (`services/market-data/src/backtests.ts`)

### Schema (`infra/supabase/migrations/`)

- `008_strategy_backtests.sql`: `strategy_backtest_runs`, ordered `strategy_backtest_targets`,
  compact `strategy_backtest_results`. `009_strategy_backtests_all_timeframes.sql` drops the
  full-run daily-only constraint.
- `010_strategy_backtest_date_windows.sql`: nullable paired `start_time`/`end_before`. `as_of` is a
  separate server-frozen cutoff, so Through covers its whole day without unfinished candles.
- `011_strategy_backtest_trades.sql`: `strategy_backtest_trades` keyed
  `(run_id, symbol, trade_ordinal)`, one JSONB payload per closed trade, cascading from the result.
  Legacy runs have no rows and show an empty ledger.
- `014_strategy_backtest_python.sql`: non-null `strategy_language` (default `proscript`), nullable
  `lowered_strategy_source`, the language allowlist, Python selected-only, and source shape (Python
  requires a lowering, ProScript forbids one). It repairs nullable or wrong-default drift.
- `015_strategy_backtest_large_bar_windows.sql`: the 100,000-bar check, under a versioned name.
- `/health` checks the column contract (including both language columns' type, nullability and
  default), the validated constraints, the versioned bar constraint and the absence of the retired
  daily-only one, so a skipped migration fails health instead of a job.

### Worker and admission

- Frozen inputs: universe version, source and hash, timeframe, bars, optional window and `asOf`.
  Selected runs take at most 500 symbols; full runs must submit the exact current universe version
  so membership cannot change mid-run.
- Workers lease queued or stale-running jobs, compile once, skip persisted `(run_id, symbol)` rows
  on resume, and write each result with its trades in one lease-fenced statement before progress.
- Cancel stops after the active symbol and keeps completed rows; a queued cancel writes its
  terminal summary at once. Stale-cancel recovery rebuilds counters and summary from rows before
  removing sketches; a corrupt frozen row is a bounded integrity failure and the scan continues.
- One queued/running full-US job across replicas (partial unique index). Selected admission takes
  an advisory lock and allows 8 active (`BACKTEST_MAX_ACTIVE_SELECTED_RUNS`), then 429 with
  `Retry-After` passed through the proxy. Not Redis: production Redis persistence is disabled.
- Terminal runs live 30 days (`BACKTEST_RETENTION_DAYS`), deleted hourly in bounded cascading
  batches.

### Universe

- `services/market-data/symbols/us-stocks.txt`, from NASDAQ Trader's `nasdaqtraded.txt`: 12,690
  Yahoo-normalized symbols including ETFs, labelled **US-listed symbols**. Present-day membership
  carries survivorship bias. Its hash is the universe version; the build copies it to
  `dist/services/market-data/symbols/` for the `import.meta.url`-relative lookup.

### Data rules

- 11 intervals, at most 100,000 bars per symbol (execution materializes per-bar arrays in worker
  memory). Cache-only from `market_candles`: missing or short history is a symbol failure, never a
  request-time Yahoo/Alpaca gap-fill.
- Coverage floor: 90% of requested bars; for windows, 90% of the smaller of the cap and a scheduled
  US regular-session estimate (holidays, observed holidays, early closes, Eastern DST, partial
  today, derived-hour alignment; exceptional closures are not modelled). The floor only admits:
  every stored completed candle runs, off-session rows included, so session mix varies by symbol;
  per-row bar counts and history bounds expose that but cannot remove it. Intraday retention is
  shorter than daily.
- The window applies before the Bars cap with no hidden warm-up, so no trade precedes From.
- Window safe times: daily at the next UTC midnight, weekly at Saturday 00:00 UTC, monthly at the
  next month start; dated weekly/monthly rows are canonicalized and deduped by period. Null-window
  runs keep the legacy completion rules so one run never mixes semantics.
- Stock `4h`/`8h`/`12h` epoch buckets wait one extra hourly bar, drop rows whose safe close passes
  `asOf` and read two guard rows, so a restated hourly constituent cannot leak past the cutoff.

### Capital and engine versions

- `BACKTEST_ENGINE_VERSION = 'proscript-v2'`: `initial_capital` is one USD budget split equally
  over the targets; `position_size` applies inside each slice; failed, cancelled or unprocessed
  slices are idle cash with zero P&L. Aggregates pool successful rows and report exact median
  symbol return and worst symbol drawdown: a static equal-allocation model, not a combined equity
  curve. `proscript-v2` marks this total-USD allocation model.
- Active `proscript-v1` jobs resume with per-symbol capital and the successful-row denominator, so
  written rows never mix capital models; completed historical summaries stay unchanged and
  unsupported versions fail safely. Metrics and summaries use JSONB schema version 2
  (`BACKTEST_SUMMARY_SCHEMA_VERSION`) on the existing tables and columns.

### Trades and exports

- `GET /backtests/:id/trades` (app `/api/backtester/runs/:id/trades`): bounded pages with `sort`
  and `direction` over the whole ledger. `sort` must be one of the 11 `BACKTEST_TRADE_SORTS` keys
  (two columns, nine JSONB casts), else 400. The map's fixed SQL expressions are the only path
  into `order by`; a client value is never interpolated. Orderings end in
  `target.ordinal, trade_ordinal`, a total order. The default page reads key columns only.
- `GET /backtests/:id/export/:format` (app `/api/backtester/runs/:id/export/:format`) streams via
  `src/backtest-export.ts`: 1,000-row keyset batches over immutable terminal rows, releasing the
  connection between batches. Symbol and trade counts are verified, so a retention race or
  corruption aborts the file. Disconnect stops queries. Preflight keeps the JSON timeout; the file
  proxy bounds only the wait for headers.
- CSV: one UTF-8 union-schema stream; `record_type` splits run metadata (hash, engine and universe
  versions, error, bounds, timestamps), summary, symbol results and closed trades. Text is escaped
  and formula-neutralized even after leading control whitespace; raw Unicode is preserved.
  Pre-ledger runs say `unavailable_legacy`.
- PDF: landscape, DejaVu fonts, metadata, summary, error, ledger count and status, every symbol
  result with repeated headers and page numbers. No trade rows; it points to the CSV.

## Completed-results Overview contract

- One scorecard ordered outcome, benchmark/risk, trade quality, detail (the questions of the
  pinned `backtesting.py` report, without its visuals or metrics the result model lacks). The
  Outcome band shows `Net profit`, `Capital-weighted return` on the frozen budget and
  successful/failed coverage; the operational tape owns live Processed and Progress.
- `Universe outcome & risk` is per-symbol: `Profitable symbols`, exact `Median symbol return`,
  `Worst single-symbol drawdown`. The Symbols ledger owns `Bars used`, `Actual history (UTC)`,
  `Strategy return`, `Buy & hold return`, `Excess vs buy & hold`, `Max drawdown` (D/W/M history
  date-only, intraday with UTC time; narrow layouts keep both columns accessible and scroll).
- Never implied: aggregate buy-and-hold or excess, final/peak equity, exposure, combined equity,
  portfolio drawdown, annualized return, volatility, Sharpe/Sortino/Calmar, alpha/beta, SQN,
  Kelly. `Run & data window` labels dates and bars as requested bounds.
- All symbols failed: coverage stays, net profit and return show unavailable, the
  `Universe outcome & risk`, trade and direction sections become an all-failed note
  (`Run & data window` stays), and a schema-v2 empty summary is never called "legacy". Directional
  P&L is compact, with the exact two-decimal value as accessible name and hover title.
- Trade aggregates pool closed trades from successful symbols only. Failed symbols count in run
  status and keep their allocation as idle cash in the return denominator. End-of-data exits count.
  A zero-P&L trade is neither winner nor loser but stays in every denominator (win rate, mean and
  median return, expectancy, holding period, sides).

Metric definitions:

- **Net profit**: `sum(netPnl)` over pooled trades, account currency.
- **Capital-weighted return**: `sum(netPnl) / initial_capital * 100`, full frozen budget.
- **Total / winning / losing trades**: all closed; winner `netPnl > 0`, loser `< 0`, flat `= 0`.
- **Win rate**: `winningTrades / totalTrades * 100`.
- **Average winner / loser**: `sum(positive netPnl) / winningTrades`,
  `sum(negative netPnl) / losingTrades` (negative); percent is the subset's mean trade return.
- **Largest winner / loser**: max positive and min negative `netPnl`; percent is that trade's own.
- **Average return / trade**: mean net `returnPercent`.
- **Median return / trade**: median of all pooled `returnPercent` (never of per-symbol medians);
  exact until the sketch compresses, then marked `≈`.
- **P&L profit factor**: `grossProfit / abs(grossLoss)`; profit without loss is `∞`, neither is
  unavailable.
- **Expectancy / trade**: `sum(netPnl) / totalTrades`.
- **Average R multiple**: mean `netPnl / initialRiskAmount` over eligible trades; count shown.
- **Max consecutive wins / losses**: longest run within one symbol; flats reset both; symbol
  timelines are never concatenated.
- **Average holding period**: `sum(exitIndex - entryIndex) / totalTrades` bars, plus wall-clock
  `sum(exitTime - entryTime) / totalTrades`.
- **Long vs short**: disjoint partitions with trades, net P&L, win rate, mean return and profit
  factor; counts and net P&L reconcile exactly to the totals.

Initial risk is frozen at the entry fill: quantity times the adverse distance from the fill to the
tightest protective level at entry, with the unit from the signal bar. Trailing never rewrites it.
A missing, non-finite, zero or non-adverse distance makes the trade ineligible for Average R.

Medians use a deterministic mergeable quantile sketch of at most 33 centroids
(`STRATEGY_RETURN_SKETCH_MAX_CENTROIDS`). Compression sets an `estimated` flag that survives merges.
Centroids may sit in result JSONB while a run is resumable, are stripped from every finalized
per-symbol document in the finalization transaction, and are never exposed. The terminal summary
keeps only the median and its flag.

A missing metrics version is legacy v1. If any successful row lacks complete v2 statistics, the
v2-only fields (return distribution, extrema, R, streaks, holding period, direction) are `null`
and render `—`. Net profit, trade/win/loss counts, win rate, profit factor, average winner/loser
money, expectancy and the per-symbol distribution stay readable from v1 rows.

## External execution oracle

- Checked against `kernc/backtesting.py==0.6.6` on identical OHLCV bytes and UTC timestamps. With
  whole-unit sizing, next-open fills, explicit pre-final-bar exits and aligned commission, long and
  short fixtures matched on bars, times, prices, quantity, gross/net P&L, fees, holding time,
  per-bar equity, drawdown, final equity, return, trade count and win rate, up to 15,000 daily and
  100,000 hourly bars. Fractional runs differ only by floating-point and quantization residue.
- An oracle, not a dependency (AGPL, integer sizing). Normalize these deliberate differences:
  - Sizing: ProScript is fractional from balance and position percent; the reference floors units.
  - Slippage: ProScript applies it at entry and exit; reference `spread` adjusts entry only.
  - Final bar: ProScript closes at the final close; the reference leaves it open by default, and
    its optional finalization follows next-open rules.
  - Exposure: ProScript uses `[entryBar, exitBar)`; the reference includes the exit bar.
  - Max drawdown is negative in the reference, positive here.
  - Profit factor is return-weighted there, pooled dollar P&L here; an all-winning sample is `NaN`
    there and JSON `null` here.

## User documentation (`/docs`)

- Served by the app. The hub covers the public MCP integration (`/docs/mcp-server`, the hosted
  Streamable HTTP endpoint, also in the README) and the virtual Python SDK (`/docs/python-sdk`;
  `procharting` is not an installable package) with pages for getting started, reference,
  execution model, indicators, language and safety, and compiler-checked examples.
- `app/procharts/next.config.ts` wraps the config with Nextra, exact pin `4.2.17` (4.6.1's layout
  schema rejects valid App Router children), keeping the Turbopack root, external server packages
  and Supabase rewrites. `contentDirBasePath: '/docs'` maps `app/procharts/content/`;
  `content/_meta.ts` is the ordered nav contract; `mdx-components.tsx` bridges MDX components.
- `app/procharts/app/docs/[[...mdxPath]]/page.tsx` is the MDX catch-all;
  `app/procharts/app/docs/layout.tsx` owns only the Nextra theme, page map, search, sidebar, TOC,
  repo links and footer (the root layout keeps fonts, analytics, app CSS). `docs.css` sets Nextra
  variables only inside the docs shell, including portaled search results and the fixed mobile
  nav. `DocsThemeBoundary` strips Nextra's theme class and color-scheme style on leaving `/docs`,
  so the docs theme cannot leak into `/backtester` or the chart shell.
- Pagefind writes `public/_pagefind` in `postbuild`, before Docker copies `public`; generated
  search files are not committed. Nextra nav links back to `/backtester`.
- `@headlessui/react` comes through Nextra (`^2.1.2`) with no direct pin; only
  `package-lock.json` holds it at 2.2.8, so a lock refresh can lift it. 2.2.9+ forwards a ref into
  a Fragment and logs React 19 errors in search. Re-pinning is open in `todo.md`. Changing Nextra
  or Headless UI needs browser search and theme regression tests.
- `services/python-runner/python_runner/compiler.py` (imports, grammar, arity, ranges, limits) and
  `packages/proscript/src/index.ts` (bar timing, fill priority, costs, stops, trades) are
  authoritative; review the docs whenever either changes.

## Tests

- `app/procharts/tests/`: `strategy.test.mts`, `strategy-expressions.test.mts`,
  `strategy-batch.test.mts`, `backtester-csv.test.mts`, `backtester-service.test.mts`,
  `mcp-backtester.test.mts`, `indicator-python-service.test.mts`; E2E `e2e/backtester.spec.ts`,
  `e2e/strategy-lab.spec.ts`, `e2e/docs.spec.ts`.
- `services/market-data/tests/`: `backtests`, `backtest-export`, `backtest-export-postgres`,
  `backtest-result-sort`, `backtest-universe`, `python-runner` (`.test.mts`).
- `services/python-runner/tests/`: `test_compiler.py`, `test_server.py`.

## Known gaps (open in `todo.md`)

- Run ownership: run routes authenticate but do not authorize, so any signed-in user holding a run
  id can read, cancel or export it. Planned: an owner column and owner-bound signed export URLs.
- `prepareIndicatorProgram` (`app/procharts/app/api/indicators/_lib.ts`) coerces an unknown
  `language` to `proscript` instead of returning 400.
- Backtest and breadth workers share market-data's 4-connection pool, with no pool telemetry.
- Failing `backtester.spec.ts` cases (Python beta, symbol search, CSV import, pagination).
- The two backtester "Choose symbols" buttons share one accessible name.
