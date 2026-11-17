# MCP server

The MCP tool server for LLM clients (scanning, ProScript backtests, US-stock condition scans,
durable backtest runs) and its stdio and hosted transports.

## Tools and code layout

Thirteen tools: `get_scanner_capabilities`, `scan_market` (stocks, indices, crypto spot and
futures), `backtest_proscript`, `validate_proscript` (compile only), `scan_us_stocks_proscript`, the
durable `/backtester` family (`screen_us_stocks`, `start_us_backtest`, `get_us_backtest`,
`list_us_backtest_results`, `list_us_backtest_trades`, `cancel_us_backtest`,
`get_us_backtest_guide`) and `get_financials` (the Overview's SEC cards, SEC statements,
statistics and the Dividends FY table,
[financials.md](financials.md#mcp-get_financials-phase-7-waves-1-and-2)). Logic lives once in
`app/procharts/lib/mcp/`: `candles.ts` (Binance, Bybit and lake candles), `tools.ts` (schemas,
handlers, row trimming, caps, `McpToolScope` gate), `financials.ts` (the `/api/financials` client
and the SEC-only section builders), `scanner-schema.ts` (describes filter settings),
`scanner-input.ts` (validates arguments), `server.ts` (a fresh low-level SDK `Server` per consumer
from plain JSON Schema, no zod; `get_financials` answers compact JSON, every other tool
pretty-printed). `backtesterVocabulary.ts` copies the service's intervals and sort lists (the app
cannot import `services/market-data`); `services/market-data/tests/backtest-result-sort.test.mts`
fails on drift. Tests: `app/procharts/tests/mcp-{backtester,candles,scanner,scanner-protocol,financials}.test.mts`.

## TradingView data

- `scan_market` returns TradingView scan data for US stocks: `marketCap` and `sector` on every row,
  each fundamental a scan sorts or filters on (`price_earnings_ttm`, `dividends_yield_current`,
  `recommendation_mark` and the rest of `FUNDAMENTAL_COLUMNS` in
  `services/scanner/src/tradingview.ts`), index membership from its `indexes` column, and session
  bars that fold in TradingView's delayed bar ([scanner-engine.md](scanner-engine.md)).
- `screen_us_stocks` and `scan_us_stocks_proscript` screen TradingView's universe:
  `lib/backtesterScreen.ts` posts to `scanner.tradingview.com/america/scan` with the index
  symbolsets and `market_cap_basic`, and `screen_us_stocks` returns that `marketCap` with
  `includeDetails`, `scan_us_stocks_proscript` on its matched rows.
- `get_financials` serves SEC and lake data only (decision 3: forbid,
  [financials.md](financials.md#mcp-get_financials-phase-7-waves-1-and-2)). TradingView's Terms of
  Use section 3 (read 2026-11-07) license its content for display only and apply that license in
  full to its own MCP Server (section 27). Whether the rule extends to the three scan tools above
  is the owner's open question; they are unchanged.

## Transports and tool scope

- stdio: `packages/mcp/src/index.ts`, bundled by esbuild `build.mjs`, runs as
  `node packages/mcp/dist/index.js` with no app runtime (`server-only` shimmed empty,
  `@/lib/redis-cache` a per-process in-memory map; for its typecheck only, `react` maps to a
  `ReactNode` stand-in, since `features/financials` types reach two type-only imports) and the
  default (full) `McpToolScope`. Do not
  pass a scope there: stdio alone serves the five run tools (`start`/`get`/`cancel_us_backtest`, two
  list tools) and `get_financials`.
- Hosted, `app/procharts/app/api/mcp/route.ts`: stateless streamable HTTP, public like
  `/api/scanner` (no auth, no CORS headers: browsers need a server-side connector). It passes
  `{ durableBacktester: false, accountTools: false }`, honoured by `listMcpTools` and `callMcpTool`:
  a run is a bare UUID with no owner, so the five run tools would bypass the bearer check and rate
  limits on `/api/backtester/runs`; `get_financials` would read as whichever account the server's
  `PROCHARTING_ACCESS_TOKEN` belongs to. The rest run on both transports.
- `listMcpTools` lists `scan_us_stocks_proscript`, `get_us_backtest` and the two list tools only
  with a configured host, `start`/`cancel_us_backtest` only with `PROCHARTING_MCP_ENABLE_RUNS=1`
  too, `get_financials` only with `PROCHARTING_API_URL` and `PROCHARTING_ACCESS_TOKEN` and a URL
  the token may go to (HTTPS or loopback), `screen_us_stocks` and the guide always. A tool sure to error is worse than an absent one (it
  spends the tool budget, invites retries).
- ProScript is a closed grammar: no arbitrary code, filesystem, network, env or database API.

## Scanner capability discovery and query parity

`get_scanner_capabilities` (`scanner-capabilities.ts`) describes fields and query syntax without
fetching data, not provider availability. `scan_market` passes every filter setting through; index
membership filters combine as a union and narrow to stocks. Invalid or inactive filters are
rejected, not dropped, so a screen never silently broadens. Caps: 20 filters, 100 rows. Pagination
re-runs the live query. The strict executor rejects incomplete required calculations, and a catalog
field may still lack history, completed custom snapshots or provider parity. A row whose last bar is
more than 14 days before the snapshot's session is left out and never refuses a call
([scanner-engine.md](scanner-engine.md#inactive-listings)). Read-only. See
[scanner-engine.md](scanner-engine.md), [scanner-fields.md](scanner-fields.md).

## Private health MCP

`POST /api/observability/mcp` is an independent, token-authenticated Streamable HTTP
server implemented in `features/health/server/health-mcp-server.ts`. It advertises only
`get_health_status` and `get_health_logs`; the public `/api/mcp` and stdio tool list stay
unchanged. Both tools are read-only, accept flat validated filters, and return a short
text summary plus JSON and structured content. Log messages are untrusted source data.

Authentication, expiration, revocation and admission apply to initialization and discovery
as well as tool calls. Each request uses a fresh server/transport with JSON responses and
no session ID. GET streams and DELETE sessions are not supported. Requests are bounded
to 16 KiB with a five-second body deadline; the existing collector deadline bounds reads.
Errors contain fixed messages rather than upstream credentials or database details.

See [token storage and access boundaries](observability.md#read-only-access-tokens) and
[client setup](../runbooks/health-api-access.md). Protocol tests live in
`tests/health-mcp.test.mts`; the dedicated health-token Playwright suite exercises both
raw JSON-RPC and the MCP SDK client against real route handlers with isolated persistence.

## Candle windowing (`backtest_proscript`)

- `bars` plus optional `startDate`/`endDate`: a bare end date covers its day, future ends clamp to
  now, `startDate >= endDate` is rejected. `bars` is a maximum and takes the newest candles.
- Label `yahoo` reads the persisted lake, never Yahoo. The lake owns retention, gap-fill and tail
  refresh (an unpinned end requests one), so Yahoo's 60/730-day live limits are not reapplied.
- Caps: stocks/indices 5,000, Binance futures 1,500, Binance spot and Bybit 1,000. Crypto venues
  return the oldest candles once a start is set, so `resolveCryptoRange` narrows from the left.
- Responses carry the tested `range` and `testedBars`, plus `requestedRange` when a date is pinned.
- Batch sweeps over stdio (`scripts/mcp-backtest-sweep.mjs`, checked by
  `scripts/verify-backtest-sweep.mjs`) exist because per-response equity curves swamp a chat;
  durable runs replace them for US stocks, not crypto, Yahoo symbols or offline CSVs. Warm-up is
  consumed inside the window: load leading history, then scope with the `equityCurve` (strided above
  500 points), baselined on the close before the window so a position carried in from warm-up lands
  in the right period.

## Stateless US-stock condition scans (`scan_us_stocks_proscript`)

Answers "which stocks match this condition now" for one ProScript signal over symbols or an index
(default Russell 3000), via `app/procharts/lib/mcp/backtester.ts` to `POST /screens/proscript` or
the app's `/api/backtester/proscript-screen`; callers never see the origin, env or query text.
`services/market-data/src/proscript-screen.ts` allows `1d`/`1w`/`1M`, 3,000 tickers, 1,500 bars,
32 KiB source, 100 rows; `services/market-data/src/server.ts` caps the body at 256 KiB (as does
`app/procharts/lib/backtester-service.ts`) and two in-flight scans per process. Only symbols whose
last bar equals the best-covered newest timestamp are evaluated, so one `asOf` holds. Signals are
read on the final bar, never from simulated trades (an open position would hide a match). Reads only
`market_candles`. Test: `services/market-data/tests/proscript-screen.test.mts`.

## Durable multi-symbol runs

- Runs execute and persist in the market-data service ([strategy-lab.md](strategy-lab.md)), so the
  transcript reads summaries and ranked pages, not equity curves. Client
  `app/procharts/lib/mcp/backtester.ts`, not `app/procharts/lib/backtester-service.ts` (a Next proxy
  reading env at load): no `server-only` or `next/*`, so it bundles into stdio; env is read per call
  since a stdio process outlives any one configuration. Base `MARKET_DATA_URL` (service), else
  `PROCHARTING_API_URL` (app), no default, since a run ships `strategySource` there; each endpoint
  is mapped per base, not by prefix swap. `PROCHARTING_ACCESS_TOKEN` goes only to the app base,
  never over non-loopback HTTP; `PROCHARTING_MCP_TIMEOUT_MS` defaults to 20 s.
- App id routes share `isBacktesterRunId` (one 400 boundary); the MCP client and service each
  validate too. `app/procharts/lib/backtester-auth.ts` checks a Supabase bearer
  (`authenticateBacktesterRequest`; run creation calls its halves separately around concurrency
  reservations) but no identity is forwarded: a run id is a capability among account holders, and
  the export download (an anchor navigation after `?preflight=1`) is open to anyone with the id. Fix
  (owner record, short-lived signed export URL): todo.md "Backtester run ownership".
- `start_us_backtest` fetches `universeVersion` for `scope: "full"` (stale is a 409) and generates
  `requestId`; passing the returned `runId` back makes a retry reuse the run. `scope: "full"` also
  needs `PROCHARTING_MCP_ENABLE_FULL_SCOPE=1` and `1d`, `1w` or `1M`.
- Dates are UTC-midnight epoch ms; both bounds parse with `parseDateInput`'s `start` edge (`end`
  fails the modulo check), then one day is added to the inclusive end for the service's exclusive
  bound, as `BacktesterClient` does.
- `profitFactor` appears only when finite, else `profitFactorState`, so infinite never reads as
  zero. `verbose` returns full metrics, 10 rows a page since `server.ts` pretty-prints; pages
  default to 25 results or 50 trades, max 250.
- Sorts in `services/market-data/src/backtests.ts` are fixed column-to-SQL maps. Infinite
  `profitFactor` is stored null, so a plain cast would rank the best symbols last; a `case` on
  `profitFactorState` sorts it as `'Infinity'::double precision` (no trades: null). Results order
  `nulls last` both ways, then `target.ordinal asc`, since queued and errored targets have null
  metrics; unindexed, fine to 13,000 rows, else materialize a numeric column. Older services ignore
  the sort; the tool echoes the sort the service applied and warns on mismatch.
- CSV/PDF exports are not exposed: streamed binary does not fit a JSON tool result.
