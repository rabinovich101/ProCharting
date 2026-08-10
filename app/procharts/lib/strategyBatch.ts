import {
  compileProScript,
  runProScript,
  selectCompletedStrategyCandles,
  type StrategyBacktestResult,
  type StrategyCandle,
} from './strategy.ts';

// Keep one slot free in the market-data service's default four-connection pool so
// an all-catalog run does not crowd out the chart's ordinary candle requests.
export const STRATEGY_BATCH_CONCURRENCY = 3;
export const STRATEGY_BATCH_MAX_BARS = 1_000;

export interface StrategyBatchStock {
  symbol: string;
  name: string;
  exchange: string;
  color?: string;
}

export interface StrategyBatchLoadRequest {
  limit: number;
  endTime: number;
  signal?: AbortSignal;
}

export type LoadStrategyBatchCandles = (
  symbol: string,
  timeframe: string,
  request: StrategyBatchLoadRequest,
) => Promise<readonly StrategyCandle[]>;

export interface StrategyBatchProgress {
  completed: number;
  failed: number;
  index?: number;
  row?: StrategyBatchRow;
  succeeded: number;
  total: number;
}

export interface StrategyBatchSuccess {
  status: 'success';
  stock: StrategyBatchStock;
  result: StrategyBacktestResult;
}

export interface StrategyBatchFailure {
  status: 'error';
  stock: StrategyBatchStock;
  error: string;
}

export type StrategyBatchRow = StrategyBatchSuccess | StrategyBatchFailure;

export interface StrategyBatchSummary {
  requested: number;
  succeeded: number;
  failed: number;
  profitable: number;
  capitalWeightedReturnPercent: number;
  medianReturnPercent: number;
  worstDrawdownPercent: number;
  totalTrades: number;
  winRatePercent: number;
  profitFactor: number | null;
}

export interface StrategyBatchRun {
  asOf: number;
  timeframe: string;
  requestedBars: number;
  rows: StrategyBatchRow[];
  summary: StrategyBatchSummary;
}

interface RunStrategyBatchOptions {
  source: string;
  stocks: readonly StrategyBatchStock[];
  timeframe: string;
  requestedBars: number;
  loadCandles: LoadStrategyBatchCandles;
  asOf?: number;
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (progress: StrategyBatchProgress) => void;
}

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const throwIfAborted = (signal: AbortSignal | undefined) => {
  if (!signal?.aborted) return;
  const error = new Error('The batch backtest was cancelled.');
  error.name = 'AbortError';
  throw error;
};

const normalizeStocks = (stocks: readonly StrategyBatchStock[]) => {
  const seen = new Set<string>();
  const normalized: StrategyBatchStock[] = [];

  for (const stock of stocks) {
    const symbol = stock.symbol.trim().toUpperCase();
    if (!symbol || seen.has(symbol)) continue;
    seen.add(symbol);
    normalized.push({
      symbol,
      name: stock.name.trim() || symbol,
      exchange: stock.exchange.trim(),
      ...(stock.color ? { color: stock.color } : {}),
    });
  }

  return normalized;
};

const median = (values: readonly number[]) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
};

export const summarizeStrategyBatch = (rows: readonly StrategyBatchRow[]): StrategyBatchSummary => {
  const successfulRows = rows.filter(
    (row): row is StrategyBatchSuccess => row.status === 'success',
  );
  const initialCapital = successfulRows.reduce(
    (sum, row) => sum + row.result.metrics.initialCapital,
    0,
  );
  const netProfit = successfulRows.reduce((sum, row) => sum + row.result.metrics.netProfit, 0);
  const totalTrades = successfulRows.reduce((sum, row) => sum + row.result.metrics.totalTrades, 0);
  const winningTrades = successfulRows.reduce(
    (sum, row) => sum + row.result.metrics.winningTrades,
    0,
  );
  const grossProfit = successfulRows.reduce((sum, row) => sum + row.result.metrics.grossProfit, 0);
  const grossLoss = successfulRows.reduce((sum, row) => sum + row.result.metrics.grossLoss, 0);

  return {
    requested: rows.length,
    succeeded: successfulRows.length,
    failed: rows.length - successfulRows.length,
    profitable: successfulRows.filter((row) => row.result.metrics.netProfit > 0).length,
    capitalWeightedReturnPercent: initialCapital > 0 ? (netProfit / initialCapital) * 100 : 0,
    medianReturnPercent: median(successfulRows.map((row) => row.result.metrics.netProfitPercent)),
    worstDrawdownPercent: successfulRows.reduce(
      (worst, row) => Math.max(worst, row.result.metrics.maxDrawdownPercent),
      0,
    ),
    totalTrades,
    winRatePercent: totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0,
    profitFactor:
      grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Number.POSITIVE_INFINITY : null,
  };
};

export const runStrategyBatch = async ({
  source,
  stocks,
  timeframe,
  requestedBars,
  loadCandles,
  asOf = Date.now(),
  concurrency = STRATEGY_BATCH_CONCURRENCY,
  signal,
  onProgress,
}: RunStrategyBatchOptions): Promise<StrategyBatchRun> => {
  throwIfAborted(signal);
  compileProScript(source);

  const normalizedStocks = normalizeStocks(stocks);
  if (normalizedStocks.length === 0) {
    throw new Error('Select at least one stock before running a batch backtest.');
  }

  const limit = Math.min(
    STRATEGY_BATCH_MAX_BARS,
    Math.max(2, Math.floor(Number.isFinite(requestedBars) ? requestedBars : 2)),
  );
  const workerCount = Math.min(
    normalizedStocks.length,
    STRATEGY_BATCH_CONCURRENCY,
    Math.max(1, Math.floor(Number.isFinite(concurrency) ? concurrency : 1)),
  );
  const rows = new Array<StrategyBatchRow>(normalizedStocks.length);
  let cursor = 0;
  let completed = 0;
  let failed = 0;

  const worker = async () => {
    while (cursor < normalizedStocks.length) {
      throwIfAborted(signal);
      const index = cursor;
      cursor += 1;
      const stock = normalizedStocks[index];

      try {
        const candles = await loadCandles(stock.symbol, timeframe, {
          limit,
          endTime: asOf,
          signal,
        });
        throwIfAborted(signal);
        const completedCandles = selectCompletedStrategyCandles(candles, timeframe, asOf);
        if (completedCandles.length < 2) {
          throw new Error('Fewer than two completed candles were available.');
        }
        rows[index] = {
          status: 'success',
          stock,
          result: runProScript(source, completedCandles),
        };
      } catch (error) {
        throwIfAborted(signal);
        failed += 1;
        rows[index] = { status: 'error', stock, error: getErrorMessage(error) };
      }

      completed += 1;
      onProgress?.({
        completed,
        failed,
        index,
        row: rows[index],
        succeeded: completed - failed,
        total: normalizedStocks.length,
      });
    }
  };

  await Promise.all(Array.from({ length: workerCount }, worker));
  throwIfAborted(signal);

  return {
    asOf,
    timeframe,
    requestedBars: limit,
    rows,
    summary: summarizeStrategyBatch(rows),
  };
};
