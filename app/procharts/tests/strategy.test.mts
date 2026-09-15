import assert from 'node:assert/strict';

import {
  ProScriptError,
  compileProScriptIndicator,
  compileProScript,
  createStrategyReturnQuantileSketch,
  evaluateCompiledProScriptSignal,
  mergeStrategyReturnQuantileSketches,
  readStrategyReturnQuantile,
  runCompiledProScript,
  runCompiledProScriptCompact,
  runProScriptIndicator,
  runProScript,
  runProScriptCompact,
  selectCompletedStrategyCandles,
  type StrategyCandle,
} from '../lib/strategy.ts';

const candle = (time: number, open: number, close = open, volume = 1_000): StrategyCandle => ({
  time,
  open,
  high: Math.max(open, close) + 1,
  low: Math.max(0.01, Math.min(open, close) - 1),
  close,
  volume,
});

const approximatelyEqual = (actual: number, expected: number, tolerance = 1e-8) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
};

const compiled = compileProScript(`strategy "Confirmed trend"
initial_capital = 25000
commission = .2%
slippage = 0.05%
position_size = 75%
fast = ema(close, 3)
slow = sma(close, 5)
enter long when crossover(fast, slow) and close > slow
exit long when crossunder(fast, slow) or close < slow`);

assert.equal(compiled.version, 1);
assert.equal(compiled.title, 'Confirmed trend');
assert.equal(compiled.initialCapital, 25_000);
assert.equal(compiled.commissionPercent, 0.2);
assert.equal(compiled.slippagePercent, 0.05);
assert.equal(compiled.positionSizePercent, 75);
assert.deepEqual(
  compiled.series.map((definition) => definition.name),
  ['fast', 'slow'],
);
assert.equal(compiled.rules.length, 2);

const compiledIndicator = compileProScriptIndicator(`indicator "Trend ribbon"
overlay = false
average = sma(close, 3)
smooth = ema(average, 2)
strength = rsi(close, 3)
plot average
plot smooth
plot(strength)`);

assert.equal(compiledIndicator.version, 1);
assert.equal(compiledIndicator.title, 'Trend ribbon');
assert.equal(compiledIndicator.pane, 'oscillator');
assert.deepEqual(
  compiledIndicator.series.map((definition) => definition.name),
  ['average', 'smooth', 'strength'],
);
assert.deepEqual(
  compiledIndicator.plots.map((plot) => plot.series),
  ['average', 'smooth', 'strength'],
);
assert.equal(compileProScriptIndicator('indicator "Price overlay"\nplot close').pane, 'price');

const customIndicatorResult = runProScriptIndicator(compiledIndicator.source, [
  candle(1, 1),
  candle(2, 2),
  candle(3, 3),
  candle(4, 4),
  candle(5, 5),
]);

assert.deepEqual(customIndicatorResult.plots[0].values, [null, null, 2, 3, 4]);
assert.deepEqual(customIndicatorResult.plots[1].values, [null, null, null, 2.5, 3.5]);
assert.deepEqual(customIndicatorResult.plots[2].values, [null, null, null, 100, 100]);

assert.throws(
  () => compileProScriptIndicator('indicator "Broken"\nplot missing'),
  (error) =>
    error instanceof ProScriptError &&
    error.line === 2 &&
    /Unknown plot series "missing"/.test(error.message),
);

assert.throws(
  () => compileProScriptIndicator('indicator "No output"\nvalue = ema(close, 3)'),
  (error) => error instanceof ProScriptError && /at least one plot or plotshape/i.test(error.message),
);

// plotshape: a condition reduced to the bars it matched, not a line of values.
const shapeIndicator = compileProScriptIndicator(`indicator "Signal markers"
overlay = true
average = sma(close, 3)
above = close > average
below = close < average
plot average
plotshape above triangle_up
plotshape below triangle_down above`);

assert.deepEqual(
  shapeIndicator.shapes.map((shape) => [shape.series, shape.shape, shape.position]),
  [
    ['above', 'triangle_up', 'below'],
    ['below', 'triangle_down', 'above'],
  ],
);

const shapeResult = runProScriptIndicator(shapeIndicator.source, [
  candle(1, 1),
  candle(2, 2),
  candle(3, 3),
  candle(4, 4),
  candle(5, 5),
]);

// Bars 0-1 have no average yet, so the condition is non-finite and never a hit.
assert.deepEqual(shapeResult.shapes[0].indexes, [2, 3, 4]);
assert.deepEqual(shapeResult.shapes[1].indexes, []);
assert.equal(shapeResult.plots.length, 1);

// A study may draw markers and plot nothing at all.
assert.equal(
  compileProScriptIndicator('indicator "Marks only"\nup = close > open\nplotshape up cross')
    .plots.length,
  0,
);

assert.throws(
  () => compileProScriptIndicator('indicator "Bad shape"\nup = close > open\nplotshape up wedge'),
  (error) =>
    error instanceof ProScriptError && error.line === 3 && /Unknown shape "wedge"/.test(error.message),
);

assert.throws(
  () =>
    compileProScriptIndicator(
      'indicator "Bad position"\nup = close > open\nplotshape up cross sideways',
    ),
  (error) =>
    error instanceof ProScriptError && /Unknown position "sideways"/.test(error.message),
);

assert.throws(
  () => compileProScriptIndicator('indicator "Missing"\nplotshape nothere cross'),
  (error) =>
    error instanceof ProScriptError && /Unknown plotshape series "nothere"/.test(error.message),
);

assert.throws(
  () =>
    compileProScriptIndicator(
      'indicator "Twice"\nup = close > open\nplotshape up cross\nplotshape up triangle_up',
    ),
  (error) => error instanceof ProScriptError && /already has a shape/.test(error.message),
);

assert.throws(
  () => compileProScriptIndicator('indicator "Strategy syntax"\nenter long when close > 1'),
  (error) =>
    error instanceof ProScriptError &&
    error.line === 2 &&
    /Unknown indicator statement/.test(error.message),
);

assert.throws(
  () => compileProScriptIndicator('indicator "Duplicate"\nplot close\nplot close'),
  (error) =>
    error instanceof ProScriptError && error.line === 3 && /already plotted/.test(error.message),
);

assert.throws(
  () => compileProScriptIndicator('indicator "Lookback"\nvalue = sma(close, 2001)\nplot value'),
  (error) =>
    error instanceof ProScriptError && error.line === 2 && /between 1 and 2000/.test(error.message),
);

assert.throws(
  () => compileProScript('strategy "Broken"\nthis is not ProScript'),
  (error) =>
    error instanceof ProScriptError && error.line === 2 && error.message.startsWith('Line 2:'),
);

assert.throws(
  () => compileProScript('strategy "Unknown"\nenter long when close > missing'),
  (error) =>
    error instanceof ProScriptError &&
    error.line === 2 &&
    /Unknown series "missing"/.test(error.message),
);

const indicatorResult = runProScript(
  `strategy "Indicator warmup"
average = sma(close, 3)
smooth = ema(close, 3)
strength = rsi(close, 3)
enter long when close > 999999`,
  [candle(1, 1), candle(2, 2), candle(3, 3), candle(4, 4), candle(5, 5)],
);

assert.deepEqual(indicatorResult.series.average, [null, null, 2, 3, 4]);
assert.deepEqual(indicatorResult.series.smooth, [null, null, 2, 3, 4]);
assert.deepEqual(indicatorResult.series.strength, [null, null, null, 100, 100]);
assert.equal(indicatorResult.trades.length, 0);

const historyBoundary = [
  candle(Date.UTC(2026, 0, 1), 100),
  candle(Date.UTC(2026, 0, 2), 101),
  candle(Date.UTC(2026, 0, 3), 102),
];
assert.equal(
  selectCompletedStrategyCandles(historyBoundary, '1d', Date.UTC(2026, 0, 3, 12)).length,
  2,
);
assert.equal(selectCompletedStrategyCandles(historyBoundary, '1d', Date.UTC(2026, 0, 4)).length, 3);

const timingResult = runProScript(
  `strategy "Next open"
initial_capital = 100
commission = 0%
slippage = 0%
position_size = 100%
enter long when close > 10
exit long when close < 10`,
  [candle(1, 9, 9), candle(2, 10, 11), candle(3, 20, 20), candle(4, 20, 8), candle(5, 7, 7)],
);

assert.equal(timingResult.trades.length, 1);
assert.equal(timingResult.trades[0].entryIndex, 2);
assert.equal(timingResult.trades[0].entryPrice, 20);
assert.equal(timingResult.trades[0].exitIndex, 4);
assert.equal(timingResult.trades[0].exitPrice, 7);
assert.equal(timingResult.trades[0].exitReason, 'rule');
assert.equal(timingResult.metrics.finalEquity, 35);

const costResult = runProScript(
  `strategy "Trading costs"
initial_capital = 10000
commission = 1%
slippage = 1%
position_size = 100%
enter long when close > 10`,
  [candle(1, 10, 11), candle(2, 100, 105), candle(3, 108, 110)],
);

assert.equal(costResult.trades.length, 1);
assert.equal(costResult.trades[0].entryIndex, 1);
approximatelyEqual(costResult.trades[0].entryPrice, 101);
approximatelyEqual(costResult.trades[0].exitPrice, 108.9);
approximatelyEqual(costResult.trades[0].entryCommission, 100);
approximatelyEqual(costResult.trades[0].exitCommission, (10_000 / 101) * 108.9 * 0.01);
approximatelyEqual(costResult.metrics.finalEquity, 10_000 + costResult.trades[0].netPnl);
assert.equal(costResult.trades[0].exitReason, 'end-of-data');

const reversalResult = runProScript(
  `strategy "Reversal"
initial_capital = 1000
commission = 0%
slippage = 0%
position_size = 100%
enter long when close > 10
enter short when close < 10`,
  [candle(1, 10, 10), candle(2, 11, 11), candle(3, 12, 9), candle(4, 8, 8), candle(5, 7, 7)],
);

assert.equal(reversalResult.trades.length, 2);
assert.equal(reversalResult.trades[0].side, 'long');
assert.equal(reversalResult.trades[0].entryIndex, 2);
assert.equal(reversalResult.trades[0].exitIndex, 3);
assert.equal(reversalResult.trades[0].exitReason, 'reversal');
assert.equal(reversalResult.trades[1].side, 'short');
assert.equal(reversalResult.trades[1].entryIndex, 3);
assert.equal(reversalResult.trades[1].exitIndex, 4);
assert.equal(reversalResult.trades[1].exitReason, 'end-of-data');
assert.equal(
  reversalResult.metrics.tradeStatistics.long.totalTrades +
    reversalResult.metrics.tradeStatistics.short.totalTrades,
  reversalResult.metrics.totalTrades,
);
approximatelyEqual(
  reversalResult.metrics.tradeStatistics.long.netProfit +
    reversalResult.metrics.tradeStatistics.short.netProfit,
  reversalResult.metrics.netProfit,
);

const outcomeSequence = runProScript(
  `strategy "Trade statistics"
initial_capital = 100
commission = 0%
slippage = 0%
position_size = 100%
enter long when bar_index == 0 or bar_index == 2 or bar_index == 4 or bar_index == 6 or bar_index == 8 or bar_index == 10 or bar_index == 12 or bar_index == 14 or bar_index == 16 or bar_index == 18
exit long when bar_index == 1 or bar_index == 3 or bar_index == 5 or bar_index == 7 or bar_index == 9 or bar_index == 11 or bar_index == 13 or bar_index == 15 or bar_index == 17 or bar_index == 19
stop_loss = 10%`,
  [
    100, 100, 110, 100, 110, 100, 100, 100, 110, 100, 110, 100, 90, 100, 90, 100, 100, 100, 90, 100,
    90,
  ].map((price, index) => candle(index * 1_000, price)),
);

assert.equal(outcomeSequence.metrics.metricsSchemaVersion, 2);
assert.equal(outcomeSequence.metrics.totalTrades, 10);
assert.equal(outcomeSequence.metrics.winningTrades, 4);
assert.equal(outcomeSequence.metrics.losingTrades, 4);
assert.equal(outcomeSequence.metrics.tradeStatistics.maxConsecutiveWins, 2);
assert.equal(outcomeSequence.metrics.tradeStatistics.maxConsecutiveLosses, 2);
assert.equal(outcomeSequence.metrics.tradeStatistics.holdingBarsSum, 10);
assert.equal(outcomeSequence.metrics.tradeStatistics.holdingMillisecondsSum, 10_000);
assert.equal(outcomeSequence.metrics.tradeStatistics.rMultipleTrades, 10);
approximatelyEqual(outcomeSequence.metrics.tradeStatistics.rMultipleSum, 0);
assert.equal(outcomeSequence.metrics.tradeStatistics.long.totalTrades, 10);
assert.equal(outcomeSequence.metrics.tradeStatistics.short.totalTrades, 0);
approximatelyEqual(
  outcomeSequence.metrics.tradeStatistics.returnPercentSum,
  outcomeSequence.trades.reduce((sum, trade) => sum + trade.returnPercent, 0),
);
assert.deepEqual(outcomeSequence.metrics.tradeStatistics.largestWinner, {
  netProfit: Math.max(...outcomeSequence.trades.map((trade) => trade.netPnl)),
  returnPercent: outcomeSequence.trades.reduce((largest, trade) =>
    trade.netPnl > largest.netPnl ? trade : largest,
  ).returnPercent,
});
assert.deepEqual(outcomeSequence.metrics.tradeStatistics.largestLoser, {
  netProfit: Math.min(...outcomeSequence.trades.map((trade) => trade.netPnl)),
  returnPercent: outcomeSequence.trades.reduce((largest, trade) =>
    trade.netPnl < largest.netPnl ? trade : largest,
  ).returnPercent,
});
assert.equal(outcomeSequence.metrics.tradeStatistics.returnQuantileSketch.count, 10);
assert.equal(outcomeSequence.metrics.tradeStatistics.returnQuantileSketch.estimated, false);
assert.equal(outcomeSequence.trades[0].holdingBars, 1);
assert.equal(outcomeSequence.trades[0].holdingMilliseconds, 1_000);
assert.ok(outcomeSequence.trades.every((trade) => trade.initialRiskAmount !== null));
assert.equal(reversalResult.metrics.tradeStatistics.rMultipleTrades, 0);
assert.equal(reversalResult.metrics.tradeStatistics.rMultipleSum, 0);
assert.ok(reversalResult.trades.every((trade) => trade.rMultiple === null));

const exactReturnSketch = createStrategyReturnQuantileSketch([5, 1, 4, 2, 3]);
assert.equal(exactReturnSketch.estimated, false);
assert.equal(readStrategyReturnQuantile(exactReturnSketch, 0.5), 3);
assert.equal(
  readStrategyReturnQuantile(
    mergeStrategyReturnQuantileSketches([
      createStrategyReturnQuantileSketch([1, 2]),
      createStrategyReturnQuantileSketch([3, 4]),
    ]),
    0.5,
  ),
  2.5,
);

const compressedReturns = Array.from({ length: 1_000 }, (_, index) => index + 1);
const compressedSketch = createStrategyReturnQuantileSketch(compressedReturns, 9);
const repeatedCompressedSketch = createStrategyReturnQuantileSketch(compressedReturns, 9);
assert.deepEqual(compressedSketch, repeatedCompressedSketch);
assert.equal(compressedSketch.estimated, true);
assert.ok(compressedSketch.centroids.length <= 9);
const compressedMedian = readStrategyReturnQuantile(compressedSketch, 0.5);
assert.ok(compressedMedian !== null && Math.abs(compressedMedian - 500.5) <= 56);

assert.throws(
  () =>
    runProScript('strategy "Duplicate"\nenter long when close > 1', [candle(1, 10), candle(1, 11)]),
  /timestamps must be unique and strictly ascending/,
);

assert.throws(
  () =>
    runProScript('strategy "Bad range"\nenter long when close > 1', [
      candle(1, 10),
      { time: 2, open: 10, high: 9, low: 8, close: 10, volume: 1_000 },
    ]),
  /invalid high\/low range/,
);

const sharedCoreSource = `strategy "Shared core equivalence"
initial_capital = 10000
commission = 0.1%
slippage = 0.05%
position_size = 80%
fast = ema(close, 2)
slow = sma(close, 3)
enter long when crossover(fast, slow)
exit long when crossunder(fast, slow)`;
const sharedCoreCandles = [
  candle(1, 10, 10),
  candle(2, 9, 9),
  candle(3, 11, 11),
  candle(4, 13, 13),
  candle(5, 8, 8),
  candle(6, 7, 7),
];
const sharedCoreProgram = compileProScript(sharedCoreSource);
const sourceResult = runProScript(sharedCoreSource, sharedCoreCandles);
const compiledResult = runCompiledProScript(sharedCoreProgram, sharedCoreCandles);
const sourceCompactResult = runProScriptCompact(sharedCoreSource, sharedCoreCandles);
const compiledCompactResult = runCompiledProScriptCompact(sharedCoreProgram, sharedCoreCandles);

assert.deepEqual(compiledResult, sourceResult);
assert.deepEqual(sourceCompactResult.metrics, sourceResult.metrics);
assert.deepEqual(compiledCompactResult.metrics, sourceResult.metrics);
assert.deepEqual(Object.keys(sourceCompactResult), ['metrics']);
assert.deepEqual(Object.keys(compiledCompactResult), ['metrics']);

const compactKeys = new Set<string>();
const collectKeys = (value: unknown) => {
  if (!value || typeof value !== 'object') return;
  for (const [key, nestedValue] of Object.entries(value)) {
    compactKeys.add(key);
    collectKeys(nestedValue);
  }
};
collectKeys(compiledCompactResult);
for (const forbiddenKey of [
  'program',
  'source',
  'candles',
  'series',
  'trades',
  'equity',
  'equityCurve',
]) {
  assert.equal(compactKeys.has(forbiddenKey), false, `Compact result exposed ${forbiddenKey}`);
}

const screenProgram = compileProScript(`strategy "Latest signal"
fast = sma(close, 2)
ret2 = close / close[2] - 1
pole = highest(ret2, 2)
enter long when fast >= 12 and pole >= 0.20
exit long when close < fast`);
const screenEvaluation = evaluateCompiledProScriptSignal(
  screenProgram,
  [candle(1, 10), candle(2, 10), candle(3, 12), candle(4, 14)],
  'enterLong',
);
assert.equal(screenEvaluation.matched, true);
assert.deepEqual(screenEvaluation.matchingRuleLines, [5]);
assert.equal(screenEvaluation.time, 4);
assert.equal(screenEvaluation.values.fast, 13);
approximatelyEqual(screenEvaluation.values.pole ?? Number.NaN, 0.4);
assert.equal(
  evaluateCompiledProScriptSignal(
    screenProgram,
    [candle(1, 10), candle(2, 10), candle(3, 12), candle(4, 14)],
    'exitLong',
  ).matched,
  false,
);

console.log('ProScript parser and deterministic strategy engine passed');
