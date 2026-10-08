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

- The shared, deterministic strategy boundary, re-exported for the app and MCP by
  `app/procharts/lib/strategy.ts`. It parses ProScript v1 into a typed AST and evaluates only
  enumerated series, indicators, conditions and orders: no JavaScript evaluation, DOM, network,
  wall clock, storage, randomness or app state. `ProScriptError` carries the 1-based source line.
- Limits: 20,000 characters, 400 lines, 32 series, 16 rules, lookback and offset 2,000, 100,000
  bars per run. Defaults: `initial_capital` 10,000, `position_size` 100% of equity, `commission`
  0.10%, adverse `slippage` 0.05% (both accept 0-25%).
- Full, precompiled and compact execution share one engine; the durable worker does one full run
  per symbol to persist metrics and trades without rerunning.
- Truthy means finite and non-zero; a non-finite operand makes a comparison false, so warm-up bars
  do not fire rules. Function lengths and ranks must be literals.

### Broker model

- Candles must be validated, strictly ascending and unique; indicators read only current and
  earlier bars. Rules run after a bar closes and fill at the next bar's open, never on the signal
  close. One position at a time; an opposite entry reverses it; every executed side pays costs. A
  position open at the end closes at the final close (`end-of-data`).
- `stop_loss` and `trailing_stop` trigger inside the bar (a gap fills at the open); the stop
  measures from the fill, the trail from the best close since entry, and the tighter level governs.
- The risk unit is sampled at the signal bar, since the fill bar's value is unknowable at its open.
  An unavailable, non-finite or non-positive distance disables that control for the entry, with no
  fallback distance and no rejected trade.

## Inline Strategy Lab (`features/strategy/components/StrategyLab.tsx`)

- Single-symbol, with no universe or batch state. It runs on the active `ChartPaneState` symbol,
  timeframe and candles minus an unelapsed newest candle, and auto-runs only when the
  completed-candle snapshot changes, so live ticks do not rerun it; backfilled older candles widen
  the next run without touching chart state. Its source field is still a plain textarea; adopting
  `ProScriptEditor` (geometry from CSS custom properties) is a swap.

## `/backtester` client (`app/procharts/features/backtester/`)

- The browser reaches the service only through the `/api/backtester/*` proxies
  (`lib/backtester-service.ts`). It keeps the source and run id, polls compact progress and
  results, and loads trades only while the Trades tab is open; candles, series, equity curves and
  unbounded collections never reach it. The operational tape has no second aggregation path.
- Default Bars per timeframe (`TIMEFRAME_RECOMMENDED_BARS`, `components/BacktesterClient.tsx`) are
  sized to lake retention; a count past cached depth fails the 90% coverage floor per symbol.
- From/Through are paired UTC dates, both or neither, both inclusive to the user; Through is stored
  as the next exclusive UTC midnight. Blank keeps latest-N bars; Bars stays the per-symbol cap.
  Results show dates and bars as requested bounds, apart from each symbol's actual history.
- CSV/PDF controls appear for terminal runs with at least one processed symbol.
- `features/strategy/components/ProScriptEditor.tsx` row height (`--editor-line`) must stay an
  integer: rows are placed by multiplying it. Browser diagnostics (`lib/proscriptDiagnostics.ts`)
  are advisory; Run stays enabled and the service decides what compiles.
- Styling (`design/DESIGN.md § Workbench`): `features/backtester/backtester.module.css` overrides
  `StrategyLab.module.css` by import order; never edit the shared module, which `/` also loads.
  Density (`§ Typography`, "Two densities") is set only by restating the three canvas `-size`
  tokens on `.page`, never per rule; `/scanner` keeps the canvas density. While mounted,
  `BacktesterClient` sets `data-backtester-theme="light"` on `<html>` and restores the prior value
  on unmount, so overscroll cannot reveal the dark root background; the chart's persisted theme is
  never read or written. Ledger tones stay WCAG-AA at 10px.

### Universe picker (`components/UniverseSelectorDialog.tsx`)

- Unfiltered search uses the proxied `/api/backtester/universe` and renders at most 50 matches.
- Index and market-cap filters use `/api/backtester/screen` (`lib/backtesterScreen.ts`), which
  calls `scanner.tradingview.com/america/scan` directly because the service catalog is
  symbols-only (`/scanner` uses `services/scanner`). `lib/universeFilters.ts` holds the filter
  grammar, shared with the `screen_us_stocks` MCP tool but not with `/scanner`.
- An unreadable market cap (`marketCapValueError`, worded like the screener's Manual setup) holds
  the screen. No request is sent, the list and Add all are cleared, and the scope line says the
  cap is not applied. The cap is never dropped while the index is screened, because Add all would
  then add an unfiltered set. `capFilter` is memoized on the parsed numbers, so the on-blur
  K/M/B/T rewrite (`compactScannerNumber`) neither refetches nor clears an Add all notice.
- Screens are cached 10 minutes, capped at 4,000 rows by market cap descending, and returned whole
  so "Add all" covers every match up to the 500-symbol run cap. Membership is present-day.
- CSV import (`features/backtester/csvSymbols.ts`) shares its 128-column and 50,000-row bounds with
  the scanner CSV export (`lib/scannerTable.ts`); change both together. It replaces only the
  dialog draft, and nothing is uploaded. Screens and CSV both rewrite `BRK.B` to `BRK-B`.

## Create route (`app/procharts/app/api/backtester/runs/route.ts`)

- It reserves a rate-limited auth slot before verifying the Supabase bearer, so invalid bearers
  cannot generate unbounded Supabase auth calls; create limits (one active per account) apply
  before market-data or the compiler. Bad sessions get 401; an auth outage is a retryable 503.
- Client IP: `lib/trusted-client-address.ts` reads only the header named by
  `BACKTESTER_TRUSTED_CLIENT_IP_HEADER` (also used by admin login, scanner export and other
  limiters); unset means one fail-closed `unknown` bucket. The VM deploy sets `cf-connecting-ip`
  (loopback-only app behind Cloudflare Tunnel); Kubernetes sets `x-real-ip`.
- Proxy and market-data each stream-cap create bodies at 128 KiB, so a forged `Content-Length` does
  not help. The proxy deadline always releases the slot. The bearer never reaches market-data.
- MCP clients on a public `PROCHARTING_API_URL` send `PROCHARTING_ACCESS_TOKEN`, only over HTTPS or
  loopback HTTP; trusted deployments use `MARKET_DATA_URL`. See [mcp-server.md](mcp-server.md).

## Python beta (`services/python-runner`)

- `python_runner/compiler.py` parses with `ast`, accepts only the `procharting` SDK and a bounded
  grammar, and emits ProScript. Source never reaches `exec`, `eval`, bytecode, import loaders,
  shells or subprocesses.
- Isolation (`services/market-data/docker-compose.yml`): `network_mode: none`; HTTP over a Unix
  socket in a named volume market-data mounts read-only, so the compiler has no route to
  market-data's HTTP mutation surface. User `10001:10001`, read-only root, `noexec` tmpfs, no
  capabilities, `no-new-privileges`. Directory `0770` and socket `0660` are GID 10001, which
  market-data gets as a supplemental group (Kubernetes: `runAsGroup`/`fsGroup`); a UID/GID 1000
  process cannot reach the socket.
- Market-data (`src/python-runner.ts`) is the only client: `PYTHON_RUNNER_TIMEOUT_MS` (default
  2,000ms), pinned version, and a ProScript recompile of the lowering before accepting it.
  Validation errors are 400; busy, unavailable, incompatible or invalid output is a retryable 503
  before any run row is inserted. `/health` runs a real compile when the runner is configured, so
  a dead or incompatible socket marks market-data unready.
- Strategies (selected symbols only; the API and migration 014 reject full-universe runs, and 014
  requires a lowering for Python and forbids one for ProScript): admission stores the Python and
  its validated lowering (`lowered_strategy_source`) in one transaction, and workers and cancel
  recovery compile only the lowering, so compiler outages or upgrades cannot change a queued run.
  `strategy_language` is frozen and part of idempotency; the worker fails a run whose language and
  engine version (`python-ast-v1+proscript-v2`) disagree. MCP durable tools submit ProScript only.
- Indicators: `features/indicators/components/IndicatorEditorDialog.tsx` has the same
  `ProScript | Python Beta` switch as `/backtester`; only ProScript validates in the browser, and
  Python errors come from the publish request. The runner's `POST /compile` and
  `POST /compile/indicator` use disjoint SDKs; `plot()` takes a series name because ProScript's
  `plot` takes a bare identifier. The app calls market-data `POST /indicators/compile` server-side
  only (`lib/indicator-python-service.ts`).
  `POST /api/indicators` and `PATCH /api/indicators/[id]` store the lowered ProScript in `source`,
  so hashing, dedupe, rendering and sharing never need the compiler. `language` labels the dialect
  in `indicators-dropdown.tsx`; `authored_source` (`033_proscript_indicators_authoring.sql`, whose
  CHECK requires it non-blank for Python and null for ProScript) reopens the author's Python, and
  the client drops Python rows lacking it. See [indicators.md](indicators.md).

## Durable runs (`services/market-data/src/backtests.ts`)

### Schema and admission

- Tables `strategy_backtest_runs`, `strategy_backtest_targets`, `strategy_backtest_results` and
  `strategy_backtest_trades` (one JSONB row per closed trade; none for legacy runs), from
  `infra/supabase/migrations/` `008_strategy_backtests.sql`,
  `009_strategy_backtests_all_timeframes.sql`, `010_strategy_backtest_date_windows.sql`,
  `011_strategy_backtest_trades.sql`, `014_strategy_backtest_python.sql` and
  `015_strategy_backtest_large_bar_windows.sql`. `/health` checks the column contract and
  constraints, so a skipped migration fails health, not a job.
- `as_of` is a server-frozen cutoff apart from the `start_time`/`end_before` window, so Through
  covers its whole day without unfinished candles.
- Frozen inputs: universe version, source and hash, timeframe, bars, optional window and `asOf`.
  Selected runs take at most 500 symbols; full runs must submit the exact current universe version,
  so membership cannot change mid-run.
- Universe: `services/market-data/symbols/us-stocks.txt`, labelled **US-listed symbols**, with
  present-day survivorship bias. Its hash is the universe version; the build copies it to
  `dist/services/market-data/symbols/` for the `import.meta.url`-relative lookup.
- Workers lease queued or stale-running jobs, skip persisted `(run_id, symbol)` rows on resume, and
  write each result with its trades in one lease-fenced statement before progress advances. Cancel
  lets the active symbol finish and keeps completed rows; a queued cancel is terminal at once.
- One queued/running full-US job across replicas (partial unique index). Selected admission allows
  8 active (`BACKTEST_MAX_ACTIVE_SELECTED_RUNS`) under an advisory lock, then 429 with
  `Retry-After`; not Redis, because production Redis persistence is disabled.
- Terminal runs live 30 days (`BACKTEST_RETENTION_DAYS`), deleted hourly in bounded batches.

### Data rules

- Cache-only from `market_candles`: missing or short history is a symbol failure, never a
  request-time Yahoo/Alpaca gap-fill. At most 100,000 bars per symbol, because execution holds
  per-bar arrays in worker memory.
- Coverage floor: 90% of requested bars, or for windows of the smaller of the cap and a US
  regular-session estimate (exceptional closures are not modelled). It only admits: every stored
  completed candle runs, off-session rows included, so session mix varies by symbol. Intraday
  retention is shorter than daily.
- The window applies before the Bars cap with no hidden warm-up, so no trade precedes From.
  Null-window runs keep the legacy completion rules, so one run never mixes semantics.
- Stock `4h`/`8h`/`12h` buckets read guard rows so a restated hourly bar cannot leak past `asOf`.

### Capital, trades and exports

- `BACKTEST_ENGINE_VERSION = 'proscript-v2'`: `initial_capital` is one USD budget split equally
  over the targets; `position_size` applies inside each slice; failed, cancelled or unprocessed
  slices are idle cash with zero P&L. Active `proscript-v1` jobs resume with per-symbol capital and
  the successful-row denominator, so written rows never mix models; completed historical summaries
  stay unchanged and unsupported versions fail safely. Metrics and summaries use JSONB schema
  version 2 (`BACKTEST_SUMMARY_SCHEMA_VERSION`).
- `GET /backtests/:id/trades` (app `/api/backtester/runs/:id/trades`): `sort` must be a
  `BACKTEST_TRADE_SORTS` key, else 400; only the map's fixed SQL reaches `order by`, so a client
  value is never interpolated. Every ordering ends in `target.ordinal, trade_ordinal`.
- `GET /backtests/:id/export/:format` (app `/api/backtester/runs/:id/export/:format`) streams via
  `src/backtest-export.ts` in keyset batches over immutable terminal rows and verifies symbol and
  trade counts, so a retention race aborts the file; a disconnect stops the queries. A preflight on
  the same route surfaces errors first and keeps the JSON timeout; the file proxy bounds only the
  wait for headers, with no total deadline. CSV is one UTF-8 union-schema stream whose
  `record_type` column separates run metadata, summary, symbol and trade rows; text is
  formula-neutralized even after leading control whitespace and raw Unicode is preserved;
  pre-ledger runs say `unavailable_legacy`. The PDF has no trade rows and points to the CSV.

## Completed-results Overview contract

- One scorecard ordered outcome, benchmark/risk, trade quality, detail, following the pinned
  `backtesting.py` report without metrics the result model lacks.
- `Universe outcome & risk` is per-symbol; buy-and-hold and excess appear only per symbol in the
  Symbols ledger. Never implied: final/peak equity, exposure, combined equity, portfolio drawdown,
  annualized return, volatility, Sharpe/Sortino/Calmar, alpha/beta, SQN, Kelly.
- All symbols failed: coverage stays, net profit and return show unavailable, the
  `Universe outcome & risk`, trade and direction sections become an all-failed note
  (`Run & data window` stays), and a schema-v2 empty summary is never called "legacy".
- Directional P&L shows compact text; its accessible name and hover title carry the exact
  two-decimal value.
- Trade aggregates pool closed trades from successful symbols only; failed symbols keep their
  allocation as idle cash in the return denominator. End-of-data exits count. A zero-P&L trade is
  neither winner nor loser but stays in every denominator.
- Capital-weighted return divides by the full frozen `initial_capital`. Median return / trade is
  over all pooled trades, never per-symbol medians, and is marked `≈` once its sketch
  (`STRATEGY_RETURN_SKETCH_MAX_CENTROIDS`) compresses; centroids are stripped from finalized
  documents and never exposed. Profit factor without a loss is `∞`. Streaks count within one
  symbol. Long and short partitions reconcile exactly to the totals.
- Initial risk is frozen at the entry fill (quantity times the adverse distance to the tightest
  protective level); trailing never rewrites it, and a missing, non-finite, zero or non-adverse
  distance excludes the trade from Average R.
- A missing metrics version is legacy v1. If any successful row lacks complete v2 statistics, the
  run's v2-only fields are `null` and render `—`; net profit, trade counts, win rate, profit factor,
  average winner/loser, expectancy and the per-symbol distribution stay readable from v1 rows.

## External execution oracle

- Checked against `kernc/backtesting.py==0.6.6`, an oracle, not a dependency (AGPL, integer
  sizing): with whole-unit sizing, next-open fills, explicit pre-final-bar exits and aligned
  commission, long and short fixtures matched on every trade field and per-bar equity.
- Deliberate differences to normalize: sizing is fractional here; slippage applies at entry and
  exit here; the final bar closes positions here; exposure excludes the exit bar here; max drawdown
  is positive here; profit factor is pooled dollar P&L here (`null` for an all-winning sample).
  Fractional runs differ only by floating-point and quantization residue.

## User documentation (`/docs`)

- Served by the app: the public MCP integration (`/docs/mcp-server`; README's "MCP Server (AI
  Market Tools)" also documents the hosted endpoint, keep both in sync) and the virtual Python SDK
  (`/docs/python-sdk`; `procharting` is not an installable package).
- `app/procharts/next.config.ts` wraps the config with Nextra, exact pin `4.2.17` (4.6.1's layout
  schema rejects valid App Router children), and must keep the Turbopack root, external server
  packages and Supabase rewrites. `contentDirBasePath: '/docs'` maps `app/procharts/content/`;
  `content/_meta.ts` is the ordered nav contract; `mdx-components.tsx` bridges MDX components.
  Pagefind writes `public/_pagefind` in `postbuild`, before Docker copies `public`; it is not
  committed.
- `app/procharts/app/docs/layout.tsx` owns only the Nextra shell (the root layout keeps fonts,
  analytics and app CSS); `app/procharts/app/docs/[[...mdxPath]]/page.tsx` is the MDX catch-all.
  `docs.css` sets Nextra variables only inside the docs shell, including portaled search results
  and the fixed mobile nav. `DocsThemeBoundary` strips Nextra's theme class and color-scheme style
  on leaving `/docs`, so the docs theme cannot leak into `/backtester` or the chart shell.
- `@headlessui/react` comes through Nextra (`^2.1.2`) with no direct pin; only `package-lock.json`
  holds it at 2.2.8, so a lock refresh can lift it. 2.2.9+ forwards a ref into a Fragment and logs
  React 19 errors in search. Re-pinning is open in `todo.md`. Changing Nextra or Headless UI needs
  browser search and theme regression tests.
- `services/python-runner/python_runner/compiler.py` and `packages/proscript/src/index.ts` are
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
