# Expose the `/backtester` through the ProCharting MCP server

Request: "what we can add to our MCP server for this project from a new page /backtester".

## Problem

The MCP server exposes 3 tools. `backtest_proscript` is in-process and **single-symbol**: it returns
metrics + trades + an equity curve in one call, so a universe sweep is impossible in a transcript
(`ARCHITECTURE.md`, "Batch sweeps over the stdio transport" — the reason
`scripts/mcp-backtest-sweep.mjs` exists).

The `/backtester` page already solves that server-side: `services/market-data/src/backtests.ts` runs
durable multi-symbol jobs over the US-stock candle lake, stores every per-symbol result and trade in
Postgres, and returns a compact portfolio summary. None of it was reachable over MCP.

## Decisions

1. Write tools register only under `PROCHARTING_MCP_ENABLE_RUNS=1`; `scope:'full'` additionally needs
   `PROCHARTING_MCP_ENABLE_FULL_SCOPE=1`. The hosted `/api/mcp` is public and unauthenticated, and
   enqueueing a run is the first *write* on it.
2. No default host. Durable tools need `MARKET_DATA_URL` or `PROCHARTING_API_URL` and error naming
   both — a durable run necessarily sends `strategySource` to a server, so the README's stdio privacy
   promise stays a deliberate opt-out.
3. All 7 tools: `screen_us_stocks`, `start_us_backtest`, `get_us_backtest`,
   `list_us_backtest_results`, `list_us_backtest_trades`, `cancel_us_backtest`,
   `get_us_backtest_guide`.
4. `scope:'full'` is refused below `1d` (migration 009 allows it; a chat message should not start
   "1m across every US ticker" by accident). Selected scope keeps every timeframe.

## Checklist

- [x] 1. Service: `BACKTEST_RESULT_SORTS` + `isBacktestResultSort`; `getBacktestResults` sort/direction;
      `BacktestResultsPage` fields; `BacktestApi` threading.
- [x] 2. Service: `handleBacktestResults` sort/direction validation.
- [x] 3. Service tests green; `/backtester` page unaffected.
- [x] 4. `app/procharts/lib/mcp/backtester.ts` — base resolution, path map, fetch + error mapping.
- [x] 5. `app/procharts/lib/backtesterGuide.ts`; repoint `GuidePanel`.
- [x] 6. `parseMarketCapFilter` in `lib/universeFilters.ts`; repoint `screen/route.ts`.
- [x] 7. Tools: helpers, 7 handlers, 7 definitions, gated `listMcpTools()`, dispatcher, routing
      description prefix on `backtest_proscript`.
- [x] 8. `app/procharts/tests/mcp-backtester.test.mts` + package.json wiring.
- [x] 9. Typecheck and lint clean, app and service.
- [x] 10. `node packages/mcp/build.mjs`; bundle starts and lists tools.
- [x] 11. Protocol smoke over stdio, flags on and off; live run against the hosted deployment.
- [x] 12. Docs: README tool table, configuration table, transport amendment, troubleshooting rows;
      ARCHITECTURE "Durable multi-symbol runs over MCP" + sweep-script amendment.
- [x] 13. Commit, push, clean.

## Review

**What was added.** Seven MCP tools covering the `/backtester` lifecycle —
`screen_us_stocks`, `start_us_backtest`, `get_us_backtest`,
`list_us_backtest_results`, `list_us_backtest_trades`, `cancel_us_backtest`,
`get_us_backtest_guide` — plus the service-side result ranking that makes them
usable. The server goes from 3 tools to 10 (5 with nothing configured).

**Files.** New: `lib/mcp/backtester.ts` (HTTP client), `lib/mcp/backtesterVocabulary.ts`
(the service's whitelists, restated where a test can guard them),
`lib/backtesterGuide.ts` (guide copy shared with the page), and two test files.
Changed: `services/market-data/src/backtests.ts` + `src/server.ts` (result sort),
`lib/mcp/tools.ts` (+7 tools, trimming, gating), `lib/mcp/server.ts`
(`listMcpTools()`), `lib/universeFilters.ts` (`parseMarketCapFilter`, lifted out
of the screen route), `BacktesterClient.tsx` (GuidePanel reads the shared copy),
`README.md`, `ARCHITECTURE.md`.

**Two things worth remembering.**

1. `profitFactor` could not be a plain jsonb cast. `normalizeStrategyMetrics`
   stores `null` for an *infinite* factor and records that only in
   `profitFactorState`, so sorting on the number alone buries the best symbols.
   The clause is a `case` mapping `'infinite'` to `'Infinity'::double precision`
   and `'undefined'` (no trades) to null, with `nulls last` in **both**
   directions so queued and errored symbols never lead a page.
2. The live smoke test caught a real bug: production runs the unpatched service,
   which ignores the new sort parameter and answers in symbol order — while the
   tool cheerfully echoed the sort it had asked for. It now echoes what the
   service actually did and warns when they differ, because a model reads the
   first row as the best symbol.

**Verification.** 18 app tests + 122 service tests green; typecheck and lint
clean on both; all 22 generated order clauses executed against the local
Postgres; the 29-test backtester Playwright suite passes and the Language guide
tab renders word-for-word as before; the stdio bundle lists 5/8/10 tools as the
environment allows; and a real 3-symbol run against the hosted deployment
completed and paged back through the MCP tools.

**Deliberately out of scope.** The CSV/PDF export endpoints (streamed binary
does not fit a JSON tool result), and wiring the new sort into the page's
Symbols tab headers — the service now supports it, which is a good follow-up.
