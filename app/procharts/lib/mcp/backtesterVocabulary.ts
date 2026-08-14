/**
 * The durable backtester's vocabulary, restated for the MCP tool schemas.
 *
 * `app/procharts` cannot import from `services/market-data`: different tsconfig,
 * different runtime, and `packages/mcp/build.mjs` only aliases `@/` into the
 * app. `features/backtester/api.ts` already restates the trade-sort whitelist for the
 * same reason. Keeping the lists in their own dependency-free module lets the
 * service's own test suite import them and assert they still match
 * `INTERVALS`, `BACKTEST_TRADE_SORTS`, and `BACKTEST_RESULT_SORTS`
 * (`services/market-data/tests/backtest-result-sort.test.mts`), so drift fails a
 * test instead of silently producing a 400 at runtime.
 */

/** Mirrors `INTERVALS` in `services/market-data/src/intervals.ts`. */
export const BACKTESTER_TIMEFRAMES = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '8h',
  '12h',
  '1d',
  '1w',
  '1M',
] as const;

/** Mirrors `BACKTEST_RESULT_SORTS` in `services/market-data/src/backtests.ts`. */
export const BACKTESTER_RESULT_SORTS = [
  'ordinal',
  'symbol',
  'barsUsed',
  'netProfit',
  'netReturnPercent',
  'buyAndHoldReturnPercent',
  'maxDrawdownPercent',
  'totalTrades',
  'winRatePercent',
  'exposurePercent',
  'profitFactor',
] as const;

/** Mirrors `BACKTEST_TRADE_SORTS` in `services/market-data/src/backtests.ts`. */
export const BACKTESTER_TRADE_SORTS = [
  'symbol',
  'tradeOrdinal',
  'side',
  'entryTime',
  'exitTime',
  'quantity',
  'entryPrice',
  'exitPrice',
  'totalCommission',
  'netPnl',
  'exitReason',
] as const;

export type BacktesterTimeframe = (typeof BACKTESTER_TIMEFRAMES)[number];
export type BacktesterResultSort = (typeof BACKTESTER_RESULT_SORTS)[number];
export type BacktesterTradeSort = (typeof BACKTESTER_TRADE_SORTS)[number];

/** `BACKTEST_MAX_SELECTED_SYMBOLS`. */
export const BACKTESTER_MAX_SYMBOLS = 500;
/** `BACKTEST_MAX_BARS`. */
export const BACKTESTER_MAX_BARS = 100_000;
/** `BACKTEST_MAX_PAGE_SIZE`. */
export const BACKTESTER_MAX_PAGE_SIZE = 250;
/** `BACKTEST_MAX_SOURCE_BYTES`. */
export const BACKTESTER_MAX_SOURCE_BYTES = 100_000;
/** `BACKTEST_FULL_MIN_COVERAGE`, as a percentage for prose. */
export const BACKTESTER_FULL_MIN_COVERAGE_PERCENT = 90;
/** `BACKTEST_DEFAULT_MAX_ACTIVE_SELECTED_RUNS`. */
export const BACKTESTER_MAX_ACTIVE_SELECTED_RUNS = 8;
/** `BACKTEST_DEFAULT_RETENTION_MS`, in days. */
export const BACKTESTER_RETENTION_DAYS = 30;
