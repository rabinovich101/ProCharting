# TODO: ProCharting MCP Server (scan + backtest)

Approved plan: MCP server exposing `scan_market`, `backtest_proscript`, `validate_proscript`
to LLMs, delivered as (a) local stdio package `packages/mcp` and (b) hosted HTTP endpoint
`app/api/mcp` in the Next.js app. Docs: root README.md + ARCHITECTURE.md.

## Checklist

- [x] 1. `TEST/binance-chart-test/lib/mcp/candles.ts` — candle fetch adapters (Binance spot/futures, Bybit spot/linear/inverse, Yahoo)
- [x] 2. `TEST/binance-chart-test/lib/mcp/tools.ts` — tool definitions + handlers (scan_market, backtest_proscript, validate_proscript)
- [x] 3. `TEST/binance-chart-test/lib/mcp/server.ts` — shared MCP `Server` factory (low-level SDK, plain JSON Schema)
- [x] 4. `packages/mcp/` — stdio package (package.json, tsconfig, src/index.ts, shims, build.mjs) + pnpm install
- [x] 5. `TEST/binance-chart-test/app/api/mcp/route.ts` — stateless streamable HTTP endpoint
- [x] 6. Build + typecheck + lint green (packages + TEST app; repo-wide lint has 224 pre-existing errors in unrelated packages, new files are clean)
- [x] 7. Scripted verification: stdio JSON-RPC + HTTP calls return real scan/backtest data
- [x] 8. Playwright smoke test of the app; cleanup temp artifacts
- [x] 9. README.md "MCP Server" section + ARCHITECTURE.md update
- [x] 10. Review section in this file

## Review

**What was built**

- Shared tool core in `TEST/binance-chart-test/lib/mcp/` (new, no changes to existing files):
  - `candles.ts` — keyless candle adapters: Binance spot/futures klines, Bybit v5
    spot/linear/inverse klines, Yahoo via existing `fetchYahooChartData`. All normalized to
    epoch-ms `StrategyCandle[]`; symbol validation mirrors the existing API routes.
  - `tools.ts` — `scan_market` (reuses `loadScannerAssetGroup` + `applyScannerQuery`, trims
    rows to essential + filter/sort fields), `backtest_proscript` (drops the still-open
    candle via `selectCompletedStrategyCandles`, runs `runProScript`, returns metrics +
    newest 200 trades + downsampled equity curve), `validate_proscript` (compile-only,
    line-numbered errors).
  - `server.ts` — low-level SDK `Server` factory with plain JSON Schema (no zod dep).
- Stdio transport: `packages/mcp` — esbuild bundle to a self-contained `dist/index.js`
  (shebang, chmod 755); alias plugin maps the app's `@/` imports and shims `server-only`
  (empty) and `@/lib/redis-cache` (in-memory TTL). tsconfig typechecks against the TEST
  app's strictness level since it compiles that app's files.
- HTTP transport: `TEST/binance-chart-test/app/api/mcp/route.ts` — stateless
  `WebStandardStreamableHTTPServerTransport` (`sessionIdGenerator: undefined`), fresh
  server per request, GET/POST/DELETE; public like `/api/scanner`.
- Deps: `@modelcontextprotocol/sdk@^1.17` (resolved 1.30.0) in `packages/mcp` (pnpm) and in
  the TEST app (npm, for the route); esbuild devDep in `packages/mcp`.
- Docs: README "MCP Server (LLM Tools)" section + layout entry; ARCHITECTURE.md MCP
  boundary section at the top.

**Verification**

- `pnpm install` / `prepare` (workspace build incl. `packages/mcp`) passes.
- `typecheck:packages` and `typecheck:test` both pass. eslint clean on all new files.
- Stdio smoke (spawned JSON-RPC client): initialize, tools/list, `scan_market` spot
  (total=1305 rows), `backtest_proscript` BTCUSDT 1h (299 bars, 8 trades, metrics),
  `validate_proscript` good + bad sources — all pass.
- HTTP smoke (dev server on :3100): initialize, `scan_market` futures with
  `changePercent > 5` filter (141 matches), `backtest_proscript` AAPL 1d via Yahoo
  (299 bars, full metrics) — all pass.
- Playwright: home chart and `/scanner` pages render with live data; only console error is
  a pre-existing external Google Analytics DNS failure, unrelated.
- Temp smoke script, screenshots, dev-server log deleted; old tracked `.playwright-mcp`
  files restored untouched. No git commits made (awaiting user instruction).
