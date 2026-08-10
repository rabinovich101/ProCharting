import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

import {
  runProScript,
  selectCompletedStrategyCandles,
  type StrategyCandle,
} from '../lib/strategy.ts';
import {
  STRATEGY_BATCH_MAX_BARS,
  runStrategyBatch,
  summarizeStrategyBatch,
  type StrategyBatchStock,
  type StrategyBatchSuccess,
} from '../lib/strategyBatch.ts';

const SOURCE = `strategy "Batch parity"
initial_capital = 10000
commission = 0.1%
slippage = 0.05%
position_size = 80%
fast = ema(close, 2)
slow = sma(close, 3)
enter long when crossover(fast, slow)
exit long when crossunder(fast, slow)`;

const START = Date.UTC(2026, 0, 5, 14, 30);
const AS_OF = START + 9.5 * 60_000;

const makeCandles = (offset: number): StrategyCandle[] =>
  Array.from({ length: 10 }, (_unused, index) => {
    const open = 100 + offset + Math.sin(index * 1.7) * 5;
    const close = open + Math.cos(index * 1.3) * 2;
    return {
      time: START + index * 60_000,
      open,
      high: Math.max(open, close) + 1,
      low: Math.min(open, close) - 1,
      close,
      volume: 10_000 + index * 100,
    };
  });

const stocks: StrategyBatchStock[] = [
  { symbol: ' aapl ', name: 'Apple', exchange: 'NASDAQ' },
  { symbol: 'MSFT', name: 'Microsoft', exchange: 'NASDAQ' },
  { symbol: 'AAPL', name: 'Duplicate Apple', exchange: 'NASDAQ' },
  { symbol: 'FAIL', name: 'Unavailable', exchange: 'NYSE' },
  { symbol: 'NEW', name: 'New listing', exchange: 'NYSE' },
];

const candlesBySymbol: Record<string, StrategyCandle[]> = {
  AAPL: makeCandles(0),
  MSFT: makeCandles(20),
  NEW: makeCandles(40).slice(0, 1),
};
const waits: Record<string, number> = { AAPL: 20, MSFT: 2, FAIL: 12, NEW: 1 };
const requests: Array<{ symbol: string; endTime: number; limit: number }> = [];
const progress: number[] = [];
let activeLoads = 0;
let maxActiveLoads = 0;

const batch = await runStrategyBatch({
  source: SOURCE,
  stocks,
  timeframe: '1m',
  requestedBars: Number.MAX_SAFE_INTEGER,
  asOf: AS_OF,
  concurrency: 2,
  loadCandles: async (symbol, _timeframe, request) => {
    activeLoads += 1;
    maxActiveLoads = Math.max(maxActiveLoads, activeLoads);
    requests.push({ symbol, endTime: request.endTime, limit: request.limit });
    await delay(waits[symbol]);
    activeLoads -= 1;
    if (symbol === 'FAIL') throw new Error('Provider unavailable');
    return candlesBySymbol[symbol];
  },
  onProgress: (update) => progress.push(update.completed),
});

assert.deepEqual(
  batch.rows.map((row) => row.stock.symbol),
  ['AAPL', 'MSFT', 'FAIL', 'NEW'],
  'results preserve normalized catalog order rather than response order',
);
assert.deepEqual(
  batch.rows.map((row) => row.status),
  ['success', 'success', 'error', 'error'],
);
assert.equal(batch.rows[2].status === 'error' && batch.rows[2].error, 'Provider unavailable');
assert.match(batch.rows[3].status === 'error' ? batch.rows[3].error : '', /Fewer than two/);
assert.equal(batch.requestedBars, STRATEGY_BATCH_MAX_BARS);
assert.equal(maxActiveLoads, 2, 'the worker pool respects the requested concurrency');
assert.deepEqual(progress, [1, 2, 3, 4]);
assert.equal(requests.length, 4, 'duplicate symbols are loaded only once');
assert.ok(requests.every((request) => request.endTime === AS_OF));
assert.ok(requests.every((request) => request.limit === STRATEGY_BATCH_MAX_BARS));

const aaplRow = batch.rows[0];
assert.equal(aaplRow.status, 'success');
if (aaplRow.status === 'success') {
  const completed = selectCompletedStrategyCandles(candlesBySymbol.AAPL, '1m', AS_OF);
  assert.equal(completed.length, 9, 'the shared unfinished final candle is excluded');
  assert.deepEqual(
    aaplRow.result,
    runProScript(SOURCE, completed),
    'a batch-of-one engine result is identical to the existing direct engine path',
  );
}

const successes = batch.rows.filter((row) => row.status === 'success');
const initialCapital = successes.reduce((sum, row) => sum + row.result.metrics.initialCapital, 0);
const netProfit = successes.reduce((sum, row) => sum + row.result.metrics.netProfit, 0);
const trades = successes.reduce((sum, row) => sum + row.result.metrics.totalTrades, 0);
const wins = successes.reduce((sum, row) => sum + row.result.metrics.winningTrades, 0);
assert.equal(batch.summary.requested, 4);
assert.equal(batch.summary.succeeded, 2);
assert.equal(batch.summary.failed, 2);
assert.equal(batch.summary.capitalWeightedReturnPercent, (netProfit / initialCapital) * 100);
assert.equal(batch.summary.totalTrades, trades);
assert.equal(batch.summary.winRatePercent, trades > 0 ? (wins / trades) * 100 : 0);
assert.equal(
  batch.summary.profitable,
  successes.filter((row) => row.result.metrics.netProfit > 0).length,
);
assert.equal(
  batch.summary.medianReturnPercent,
  successes
    .map((row) => row.result.metrics.netProfitPercent)
    .sort((left, right) => left - right)
    .reduce((sum, value) => sum + value, 0) / successes.length,
  'two-symbol median is the midpoint of the ordered returns',
);
assert.equal(
  batch.summary.worstDrawdownPercent,
  Math.max(...successes.map((row) => row.result.metrics.maxDrawdownPercent)),
);
const grossProfit = successes.reduce((sum, row) => sum + row.result.metrics.grossProfit, 0);
const grossLoss = successes.reduce((sum, row) => sum + row.result.metrics.grossLoss, 0);
assert.equal(
  batch.summary.profitFactor,
  grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Number.POSITIVE_INFINITY : null,
);

const failedOnlySummary = summarizeStrategyBatch(
  batch.rows.filter((row) => row.status === 'error'),
);
assert.deepEqual(failedOnlySummary, {
  requested: 2,
  succeeded: 0,
  failed: 2,
  profitable: 0,
  capitalWeightedReturnPercent: 0,
  medianReturnPercent: 0,
  worstDrawdownPercent: 0,
  totalTrades: 0,
  winRatePercent: 0,
  profitFactor: null,
});

if (aaplRow.status === 'success') {
  const noLossRow: StrategyBatchSuccess = {
    ...aaplRow,
    result: {
      ...aaplRow.result,
      metrics: {
        ...aaplRow.result.metrics,
        grossLoss: 0,
        grossProfit: 25,
      },
    },
  };
  assert.equal(
    summarizeStrategyBatch([noLossRow]).profitFactor,
    Number.POSITIVE_INFINITY,
    'positive gross profit with no gross loss has an infinite profit factor',
  );
}

let invalidSourceLoads = 0;
await assert.rejects(
  runStrategyBatch({
    source: 'strategy "Broken"\nnot valid',
    stocks: stocks.slice(0, 1),
    timeframe: '1m',
    requestedBars: 10,
    loadCandles: async () => {
      invalidSourceLoads += 1;
      return makeCandles(0);
    },
  }),
  /Line 2/,
);
assert.equal(invalidSourceLoads, 0, 'source validation fails before market-data work starts');

await assert.rejects(
  runStrategyBatch({
    source: SOURCE,
    stocks: [],
    timeframe: '1m',
    requestedBars: 10,
    loadCandles: async () => makeCandles(0),
  }),
  /Select at least one stock/,
);

const controller = new AbortController();
controller.abort();
await assert.rejects(
  runStrategyBatch({
    source: SOURCE,
    stocks: stocks.slice(0, 1),
    timeframe: '1m',
    requestedBars: 10,
    loadCandles: async () => makeCandles(0),
    signal: controller.signal,
  }),
  (error) => error instanceof Error && error.name === 'AbortError',
);

const ceilingStocks = Array.from({ length: 7 }, (_unused, index) => ({
  symbol: `CAP${index}`,
  name: `Capacity ${index}`,
  exchange: 'NYSE',
}));
let ceilingActive = 0;
let ceilingMaximum = 0;
await runStrategyBatch({
  source: SOURCE,
  stocks: ceilingStocks,
  timeframe: '1m',
  requestedBars: 10,
  concurrency: 999,
  loadCandles: async () => {
    ceilingActive += 1;
    ceilingMaximum = Math.max(ceilingMaximum, ceilingActive);
    await delay(4);
    ceilingActive -= 1;
    return makeCandles(0);
  },
});
assert.equal(ceilingMaximum, 3, 'callers cannot exceed the production-safe hard ceiling');

const inFlightController = new AbortController();
let startedBeforeAbort = 0;
const cancelledRun = runStrategyBatch({
  source: SOURCE,
  stocks: ceilingStocks,
  timeframe: '1m',
  requestedBars: 10,
  concurrency: 1,
  signal: inFlightController.signal,
  loadCandles: async (_symbol, _timeframe, request) => {
    startedBeforeAbort += 1;
    await delay(100, undefined, { signal: request.signal });
    return makeCandles(0);
  },
});
await delay(5);
inFlightController.abort();
await assert.rejects(
  cancelledRun,
  (error) => error instanceof Error && error.name === 'AbortError',
);
assert.equal(startedBeforeAbort, 1, 'cancellation stops the queue before another stock starts');

const monthlyAsOf = Date.UTC(2026, 7, 15, 12);
const monthlyCandles: StrategyCandle[] = [5, 6, 7].map((month, index) => ({
  time: Date.UTC(2026, month, 1),
  open: 100 + index,
  high: 102 + index,
  low: 99 + index,
  close: 101 + index,
  volume: 1_000 + index,
}));
const monthlyBatch = await runStrategyBatch({
  source: SOURCE,
  stocks: stocks.slice(0, 1),
  timeframe: '1M',
  requestedBars: 10,
  asOf: monthlyAsOf,
  loadCandles: async (_symbol, timeframe, request) => {
    assert.equal(timeframe, '1M');
    assert.equal(request.endTime, monthlyAsOf);
    return monthlyCandles;
  },
});
assert.equal(monthlyBatch.rows[0]?.status, 'success');
if (monthlyBatch.rows[0]?.status === 'success') {
  assert.equal(monthlyBatch.rows[0].result.candles.length, 2);
  assert.equal(
    monthlyBatch.rows[0].result.candles.at(-1)?.time,
    Date.UTC(2026, 6, 1),
    'the shared mid-month cutoff excludes the still-open August monthly candle',
  );
}

console.log('Deterministic multi-stock strategy batch orchestration passed');
