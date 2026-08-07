import assert from 'node:assert/strict';

import {
  ProScriptError,
  compileProScriptIndicator,
  compileProScript,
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
assert.equal(
  compileProScriptIndicator('indicator "Price overlay"\nplot close').pane,
  'price',
);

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
  (error) => error instanceof ProScriptError && /at least one plot/i.test(error.message),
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
assert.equal(
  selectCompletedStrategyCandles(historyBoundary, '1d', Date.UTC(2026, 0, 4)).length,
  3,
);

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
const compiledCompactResult = runCompiledProScriptCompact(
  sharedCoreProgram,
  sharedCoreCandles,
);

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

console.log('ProScript parser and deterministic strategy engine passed');
