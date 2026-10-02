# MCP server

The MCP tool server for LLM clients (scanning, ProScript backtests, US-stock condition scans,
durable backtest runs) and its stdio and hosted transports.

## Tools and code layout

Twelve tools. `get_scanner_capabilities`, `scan_market` (stocks, indices, crypto spot and
futures), `backtest_proscript` (candles plus `runProScript`) and `validate_proscript` (compile
only) are self-contained; `scan_us_stocks_proscript` is a stateless lake read; `screen_us_stocks`,
`start_us_backtest`, `get_us_backtest`, `list_us_backtest_results`, `list_us_backtest_trades`,
`cancel_us_backtest` and `get_us_backtest_guide` make up the durable `/backtester` family.

Logic lives once in `app/procharts/lib/mcp/`: `candles.ts` (Binance, Bybit and stock-lake candles
to epoch-ms `StrategyCandle[]`), `tools.ts` (JSON Schema, handlers, row trimming with
`trimScannerRow`/`trimBacktestResultRow`, equity/trade caps), `server.ts`
(`createProChartingMcpServer`, a fresh low-level SDK `Server` per consumer, plain JSON Schema, no
zod), `scanner-*.ts`, `backtester.ts`, and `backtesterVocabulary.ts` (copies of the service's
`INTERVALS` and result/trade sort lists, since the app cannot import `services/market-data`;
`services/market-data/tests/backtest-result-sort.test.mts` fails on drift). Tests:
`app/procharts/tests/mcp-{backtester,candles,scanner,scanner-protocol}.test.mts`.

## Transports and tool scope

- stdio, `packages/mcp`: the entry `packages/mcp/src/index.ts` calls
  `createProChartingMcpServer()` with the default (full) `McpToolScope`. Do not pass a scope there:
  stdio is the only transport that serves the durable tools. esbuild `build.mjs` bundles
  `lib/mcp` and the scanner/strategy providers, maps `@/` to `app/procharts`, shims `server-only`
  (empty) and `@/lib/redis-cache` (in-memory TTL map). Runs as `node packages/mcp/dist/index.js`
  with no app runtime.
- Hosted, `app/procharts/app/api/mcp/route.ts`: stateless streamable HTTP
  (`WebStandardStreamableHTTPServerTransport`, `sessionIdGenerator: undefined`, fresh server per
  request). Public like `/api/scanner`: no auth, no CORS headers (browsers need a server-side
  connector). It passes `McpToolScope` `{ durableBacktester: false }`: a run is a bare UUID with
  no owner, so the five run tools there would bypass the bearer check and per-user/per-IP rate
  limits on `/api/backtester/runs`. `listMcpTools` and `callMcpTool` both honour the scope. All
  other tools are served on both transports.
- `listMcpTools` lists `scan_us_stocks_proscript`, `get_us_backtest` and the two list tools only
  when a host is configured, and `start`/`cancel_us_backtest` only with
  `PROCHARTING_MCP_ENABLE_RUNS=1` as well; `screen_us_stocks` and the guide always. A tool sure to
  error is worse than an absent one.
- ProScript source parses into the closed ProScript grammar: no arbitrary code, filesystem,
  network, environment or database API.

## Scanner capability discovery and query parity

`get_scanner_capabilities` returns field catalog and query metadata (optionally narrowed by
`fields`) without fetching data; it describes syntax, not provider availability. Built by
`scanner-capabilities.ts` from shared scanner constants; `scanner-schema.ts` describes filter
settings, `scanner-input.ts` validates arguments.

`scan_market` carries every filter setting through: level strength, custom trend lines, volume
zones, VWAP options, comparison target timeframes, indicator identity and signal windows, index
membership (union, narrows to stocks). Invalid or inactive filters are rejected, not dropped, so
a screen never silently broadens; dynamic sorts use the validated sort contract. Caps: 20
filters, 100 rows. Responses add `appliedQuery`, `nextOffset` and `localSeries` coverage;
pagination re-runs the live query. The strict executor rejects incomplete required
calculations, and catalog availability does not imply history, completed custom snapshots or
provider parity. Read-only. See [scanner-engine.md](scanner-engine.md),
[scanner-fields.md](scanner-fields.md).

## Candle windowing (`backtest_proscript`)

- Window: `bars` plus optional `startDate`/`endDate` (`YYYY-MM-DD` or ISO). A bare end date covers
  its day, future ends clamp to now, `startDate >= endDate` is rejected. `bars` is a maximum and
  takes the newest candles in the window on every market.
- The MCP never calls Yahoo itself: label `yahoo` reads the persisted lake (`fetchLakeCandles`).
  An unpinned end sends `refreshTail`, so the lake may refresh the tail from its provider. An
  unpinned start omits `startTime` (indexed latest-N path). A pinned start beyond what the bar cap
  needs is bounded by `CALENDAR_MS_PER_BAR` (intraday 6x, daily 1.6x, weekly 1.1x session
  padding). Retention, gap-fill and tail refresh belong to the lake, so Yahoo's 60/730-day live
  limits are not reapplied.
- Caps: stocks/indices 5,000 (lake endpoint), Binance futures 1,500, Binance spot and Bybit 1,000.
- Binance takes the window as `startTime`/`endTime`, Bybit as `start`/`end`; both return the
  oldest `limit` candles once a start is set, so `resolveCryptoRange` narrows the window from the
  left to `bars` first (exact: crypto trades 24/7).
- Responses carry actual `range` and `testedBars`, plus `requestedRange` when a date is pinned.

## Batch sweeps over stdio

`scripts/mcp-backtest-sweep.mjs` (dependency-free JSON-RPC client) spawns the stdio binary, pages
`scan_market` and runs `backtest_proscript` per symbol and strategy with a bounded worker pool and
backoff retries, writing CSV plus a summary; per-response equity curves make such sweeps
impractical in a chat context. `scripts/verify-backtest-sweep.mjs` recomputes a sample
independently. Durable runs replace this for US stocks; the scripts remain for crypto, Yahoo
symbols and offline CSVs. Warm-up is consumed inside the window (`ema(n)` resolves at bar `n-1`,
`rsi(n)` at `n`): load leading history, then scope with the per-bar `equityCurve`
(`downsampleEquity` thins it only above `MAX_EQUITY_POINTS` 500), baselined on the close before
the window so a position carried in from warm-up lands in the right period.

## Stateless US-stock condition scans (`scan_us_stocks_proscript`)

Answers "which stocks match this condition now". The caller writes a ProScript rule and picks
`enterLong`, `exitLong`, `enterShort` or `exitShort` over a symbol list, or an index plus optional
market cap via cached `screenUniverse` (default Russell 3000). Only normalized symbols and the
scan go through `app/procharts/lib/mcp/backtester.ts` to the service's `POST /screens/proscript`
(or the app's read-only `/api/backtester/proscript-screen`); callers never see the origin, SSH,
env, database URL or query text.

`services/market-data/src/proscript-screen.ts` compiles once, rejects missing signals or unknown
sort series before database work, and enforces `1d`/`1w`/`1M`, 3,000 tickers, 1,500 bars each,
32 KiB source, 100 rows and four concurrent 100-symbol batches per scan.
`services/market-data/src/server.ts` caps the body at 256 KiB (the app proxy in
`app/procharts/lib/backtester-service.ts` repeats it) and allows two in-flight scans per process.
`selectBestCoveredCandleTime` (one indexed latest-row lookup per symbol) picks the newest
timestamp with the greatest coverage; tail reads end there and only symbols whose last bar equals
it are evaluated, so one real `asOf` holds, with counts `withHistory`, `atAsOf`, `evaluated`,
`insufficientBars`, `failed`. `evaluateCompiledProScriptSignal` (`packages/proscript`)
materializes OHLCV and declared series once, reads the rules on the final bar and returns
matching lines plus each evidence series' last finite value. It never infers signals from
simulated trades, where an open position would hide a match. No run id, no writes, no provider
fetch, only parameterized `market_candles` reads. Test:
`services/market-data/tests/proscript-screen.test.mts`.

## Durable multi-symbol runs

Runs execute and persist in the market-data service ([strategy-lab.md](strategy-lab.md)); the
transcript reads summaries and ranked pages instead of hundreds of equity curves.

- Client `app/procharts/lib/mcp/backtester.ts`, not `app/procharts/lib/backtester-service.ts` (a
  Next proxy reading env at load): plain `fetch`, no `server-only` or `next/*`, so it bundles into
  stdio; env is read per call because a stdio process outlives any one configuration. Base:
  `MARKET_DATA_URL`, else `PROCHARTING_API_URL`, no default: a run ships `strategySource` to that
  host, so giving up stdio's code-stays-local property takes an explicit setting. Path map, not
  prefix: `/backtests/:id/...` vs `/api/backtester/runs/:id/...`, `/screens/proscript` vs
  `/api/backtester/proscript-screen`. `PROCHARTING_ACCESS_TOKEN` goes only to the app base, never
  over non-loopback HTTP; `PROCHARTING_MCP_TIMEOUT_MS` defaults to 20 s.
- App proxies: the five id routes (detail, results, trades, cancel, export) share
  `isBacktesterRunId` (`app/procharts/lib/backtester-service.ts`) for one 400 boundary; the MCP
  client and the service keep their own validation. `app/procharts/lib/backtester-auth.ts`
  verifies a Supabase bearer: `authenticateBacktesterRequest` on run routes;
  `app/procharts/app/api/backtester/runs/route.ts` calls the halves separately around its
  concurrency reservations. Authentication, not authorization: `proxyBacktesterService` forwards
  no identity and `CreateBacktesterRunBody` has no user, so a run id is a capability among account
  holders, and the export download after `?preflight=1` is an anchor navigation guarded by the id
  alone. Fix (owner record plus short-lived signed export URL): todo.md "Backtester run
  ownership".
- `start_us_backtest` takes nothing the model cannot know: it fetches `universeVersion` for
  `scope: "full"` (stale is a 409) and generates `requestId`, the run's primary key; the returned
  `runId` is also an optional input, so a retry reaches `resolveExistingBacktestRetry` instead of
  duplicating. `scope: "full"` also needs `PROCHARTING_MCP_ENABLE_FULL_SCOPE=1` and timeframe
  `1d`, `1w` or `1M`.
- Dates are exact UTC-midnight epoch ms: `parseUtcMidnight` parses both bounds with
  `parseDateInput`'s `start` edge (the `end` edge fails the modulo check); `handleStartUsBacktest`
  then adds one day to the inclusive end date for the service's exclusive bound, as
  `BacktesterClient` does.
- `trimBacktestResultRow` keeps `symbol`, `status`, `bars`, returns, buy-hold, derived
  `excessReturnPercent`, drawdown, `trades`, win rate, exposure, and `profitFactor` only when
  finite (else `profitFactorState`, so infinite never reads as zero). `verbose` returns full
  metrics and caps a page at 10 rows, since `server.ts` pretty-prints. Compact result pages
  default to 25 rows, trade pages to 50, both max 250 (`BACKTESTER_MAX_PAGE_SIZE`).
- `BACKTEST_RESULT_SORTS` (`services/market-data/src/backtests.ts`), like `BACKTEST_TRADE_SORTS`,
  is a fixed column-to-SQL map with no caller text: identity columns sort directly, metric columns
  cast out of jsonb. `normalizeStrategyMetrics` stores `profitFactor` null when infinite, so a
  plain cast would bury the best symbols; the key is a `case` on `profitFactorState` (`infinite`
  to `'Infinity'::double precision`, no trades to null). `getBacktestResults` orders `nulls last`
  in both directions, then `target.ordinal asc`: queued targets have no result row and error rows
  are constrained to `metrics is null`, so without it `maxDrawdownPercent asc` returns unfinished
  symbols first. Full sort, no index: fine at 500 to 13,000 rows, else materialize a numeric
  column. Older services ignore the sort, so the tool echoes the service's `sort`/`direction` and
  warns on mismatch.
- CSV/PDF exports are not exposed: streamed binary does not fit a JSON tool result.
