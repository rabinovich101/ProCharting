import assert from 'node:assert/strict';

import {
  ProScriptError,
  compileProScript,
  runProScript,
  runProScriptIndicator,
  type StrategyCandle,
} from '../lib/strategy.ts';

/* ------------------------------------------------------------------ *
 * Helpers                                                            *
 * ------------------------------------------------------------------ */

const DAY = 24 * 60 * 60 * 1000;

/** Explicit OHLC bar; `time` is derived from the index so bars stay ordered. */
const bar = (
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1_000,
): StrategyCandle => ({ time: DAY * (index + 1), open, high, low, close, volume });

/** Flat bar built from a close, for tests that only care about the close. */
const closeBar = (index: number, close: number, volume = 1_000): StrategyCandle =>
  bar(index, close, close + 1, Math.max(0.01, close - 1), close, volume);

/** Reads one derived series out through the indicator compiler. */
const probe = (definition: string, candles: readonly StrategyCandle[]) =>
  runProScriptIndicator(
    `indicator "Probe"\noverlay = true\nvalue = ${definition}\nplot value`,
    candles,
  ).plots[0].values;

const approximately = (actual: number | null, expected: number, tolerance = 1e-9) => {
  assert.ok(actual !== null, `Expected ${expected}, received null`);
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
};

const ramp = [1, 2, 3, 4, 5].map((close, index) => closeBar(index, close));

/* ------------------------------------------------------------------ *
 * Arithmetic, precedence and offsets                                 *
 * ------------------------------------------------------------------ */

assert.deepEqual(probe('2 + 3 * 4', ramp), [14, 14, 14, 14, 14]);
assert.deepEqual(probe('(2 + 3) * 4', ramp), [20, 20, 20, 20, 20]);
assert.deepEqual(probe('close * 2 - 1', ramp), [1, 3, 5, 7, 9]);
assert.deepEqual(probe('-close', ramp), [-1, -2, -3, -4, -5]);

// Offsets shift right and leave the leading bars undefined.
assert.deepEqual(probe('close[1]', ramp), [null, 1, 2, 3, 4]);
assert.deepEqual(probe('close[2]', ramp), [null, null, 1, 2, 3]);
assert.deepEqual(probe('close - close[1]', ramp), [null, 1, 1, 1, 1]);
assert.deepEqual(probe('close[0]', ramp), [1, 2, 3, 4, 5]);

// Division by zero yields `na` rather than infinity, so downstream comparisons
// simply do not fire.
assert.deepEqual(probe('close / (close - close)', ramp), [null, null, null, null, null]);

// bar_index counts loaded bars from zero.
assert.deepEqual(probe('bar_index', ramp), [0, 1, 2, 3, 4]);

/* ------------------------------------------------------------------ *
 * Comparisons, logic and the conditional                             *
 * ------------------------------------------------------------------ */

assert.deepEqual(probe('close > 3', ramp), [0, 0, 0, 1, 1]);
assert.deepEqual(probe('close > 1 and close < 4', ramp), [0, 1, 1, 0, 0]);
assert.deepEqual(probe('close < 2 or close > 4', ramp), [1, 0, 0, 0, 1]);
assert.deepEqual(probe('not (close > 3)', ramp), [1, 1, 1, 0, 0]);
assert.deepEqual(probe('close > 3 ? 100 : 0', ramp), [0, 0, 0, 100, 100]);

// A comparison against `na` is false, matching v1's rule that a non-finite
// operand never fires.
assert.deepEqual(probe('close[1] > 0', ramp), [0, 1, 1, 1, 1]);
assert.deepEqual(probe('na', ramp), [null, null, null, null, null]);

/* ------------------------------------------------------------------ *
 * highest / lowest                                                   *
 * ------------------------------------------------------------------ */

assert.deepEqual(probe('highest(close, 3)', ramp), [null, null, 3, 4, 5]);
assert.deepEqual(probe('lowest(close, 3)', ramp), [null, null, 1, 2, 3]);

// Offset inside the window: `highest(close[1], 2)` spans bars T-2..T-1.
assert.deepEqual(probe('highest(close[1], 2)', ramp), [null, null, 2, 3, 4]);

// Expiring duplicate extrema keep the same rolling-window semantics.
const duplicateCandles = [4, 1, 4, 2, 2, 5].map((close, index) => closeBar(index, close));
assert.deepEqual(probe('highest(close, 3)', duplicateCandles), [null, null, 4, 4, 4, 5]);
assert.deepEqual(probe('lowest(close, 3)', duplicateCandles), [null, null, 1, 1, 2, 2]);

/* ------------------------------------------------------------------ *
 * Wilder RMA and ATR                                                 *
 * ------------------------------------------------------------------ */

// TR: bar 0 falls back to high - low, later bars use the 3-way max.
//  0: h10 l8  c9  -> 2
//  1: h12 l9  c11 -> max(3, |12-9|, |9-9|)   = 3
//  2: h13 l11 c12 -> max(2, |13-11|, |11-11|) = 2
//  3: h12 l10 c10 -> max(2, |12-12|, |10-12|) = 2
const atrCandles = [
  bar(0, 9, 10, 8, 9),
  bar(1, 9, 12, 9, 11),
  bar(2, 11, 13, 11, 12),
  bar(3, 12, 12, 10, 10),
];

// atr(2): SMA seed (2+3)/2 = 2.5, then (previous + value) / 2.
const atrValues = probe('atr(2)', atrCandles);
assert.equal(atrValues[0], null);
approximately(atrValues[1], 2.5);
approximately(atrValues[2], (2.5 * 1 + 2) / 2);
approximately(atrValues[3], (2.25 * 1 + 2) / 2);

// rma seeds identically on an arbitrary source.
const rmaValues = probe('rma(close, 2)', ramp);
assert.equal(rmaValues[0], null);
approximately(rmaValues[1], 1.5);
approximately(rmaValues[2], (1.5 + 3) / 2);
approximately(rmaValues[3], (2.25 + 4) / 2);

/* ------------------------------------------------------------------ *
 * Rolling percentile                                                 *
 * ------------------------------------------------------------------ */

// Pine's nearest rank: idx = min(floor(size * rank), size - 1).
// Window [1,2,3,4] at rank 0.5 -> idx 2 -> 3.
assert.deepEqual(probe('percentile(close, 4, 0.5)', ramp), [null, null, null, 3, 4]);
assert.deepEqual(probe('percentile(close, 4, 0)', ramp), [null, null, null, 1, 2]);
assert.deepEqual(probe('percentile(close, 4, 1)', ramp), [null, null, null, 4, 5]);
assert.deepEqual(probe('percentile(close, 4, 0.5)', duplicateCandles), [null, null, null, 4, 2, 4]);

// Masked entries drop out of the window instead of poisoning it, so the rank is
// taken over the surviving values only. This is how Pine's conditional
// `array.push` inside the profiling loop behaves.
//   masked = [na, na, 3, 4, 5]
//   bar 3: finite [3,4]   size 2 -> idx 1 -> 4
//   bar 4: finite [3,4,5] size 3 -> idx 1 -> 4
assert.deepEqual(
  runProScriptIndicator(
    `indicator "Masked"
overlay = true
masked = close > 2 ? close : na
value = percentile(masked, 4, 0.5)
plot value`,
    ramp,
  ).plots[0].values,
  [null, null, null, 4, 4],
);

/* ------------------------------------------------------------------ *
 * Compile-time argument validation                                   *
 * ------------------------------------------------------------------ */

assert.throws(
  () => compileProScript('strategy "Bad"\nx = sma(close)\nenter long when x > 0'),
  (error) =>
    error instanceof ProScriptError && error.line === 2 && /takes 2 arguments/.test(error.message),
);

assert.throws(
  () => compileProScript('strategy "Bad"\nx = percentile(close, 20, 4)\nenter long when x > 0'),
  (error) =>
    error instanceof ProScriptError &&
    error.line === 2 &&
    /percentile rank must be a number between 0 and 1/.test(error.message),
);

assert.throws(
  () => compileProScript('strategy "Bad"\nx = sma(close, 3000)\nenter long when x > 0'),
  (error) =>
    error instanceof ProScriptError && error.line === 2 && /between 1 and 2000/.test(error.message),
);

assert.throws(
  () => compileProScript('strategy "Bad"\nx = close[999999]\nenter long when x > 0'),
  (error) =>
    error instanceof ProScriptError && error.line === 2 && /bar offset must be/.test(error.message),
);

assert.throws(
  () => compileProScript('strategy "Bad"\natr = sma(close, 3)\nenter long when atr > 0'),
  (error) => error instanceof ProScriptError && error.line === 2 && /reserved/.test(error.message),
);

/* ------------------------------------------------------------------ *
 * Protective exits                                                   *
 * ------------------------------------------------------------------ */

const stopScript = (risk: string) => `strategy "Stops"
initial_capital = 10000
commission = 0%
slippage = 0%
position_size = 100%
unit = 2
enter long when close > 100
${risk}`;

//  0: close 99   -> no signal
//  1: close 101  -> signal, order queued
//  2: fills at open 101; stop sits at 99, low 100 holds
//  3: low 98 breaches 99 -> fills at the stop, close 99 blocks a re-entry
const stopCandles = [
  bar(0, 99, 100, 98, 99),
  bar(1, 100, 102, 99, 101),
  bar(2, 101, 103, 100, 102),
  bar(3, 101, 101.5, 98, 99),
  bar(4, 99, 100, 98, 99),
];

const stopped = runProScript(stopScript('stop_loss = 1 * unit'), stopCandles);
assert.equal(stopped.trades.length, 1);
assert.equal(stopped.trades[0].exitReason, 'stop');
assert.equal(stopped.trades[0].entryIndex, 2);
assert.equal(stopped.trades[0].entryPrice, 101);
assert.equal(stopped.trades[0].exitIndex, 3);
assert.equal(stopped.trades[0].exitPrice, 99);
approximately(stopped.trades[0].initialRiskAmount ?? Number.NaN, (10_000 / 101) * 2);
approximately(stopped.trades[0].rMultiple ?? Number.NaN, -1);

// A bar that gaps straight through the level cannot fill at the stop price.
const gapCandles = [...stopCandles];
gapCandles[3] = bar(3, 97, 97.5, 96, 97);
const gapped = runProScript(stopScript('stop_loss = 1 * unit'), gapCandles);
assert.equal(gapped.trades.length, 1);
assert.equal(gapped.trades[0].exitReason, 'stop');
assert.equal(gapped.trades[0].exitPrice, 97);

// Percent-of-entry stops measure against the fill price: 101 - 2% = 98.98.
const percentStopped = runProScript(stopScript('stop_loss = 2%'), stopCandles);
assert.equal(percentStopped.trades.length, 1);
approximately(percentStopped.trades[0].exitPrice, 101 * 0.98);

// Trailing stop: seeded from close[1] = 101, lifted to 110 by bar 2's close, so
// the level rises from 99 to 108 and bar 3's low of 107 takes it out.
const trailCandles = [
  bar(0, 99, 100, 98, 99),
  bar(1, 100, 102, 99, 101),
  bar(2, 101, 111, 100, 110),
  bar(3, 109, 110, 107, 108),
  bar(4, 99, 100, 98, 99),
];
const trailed = runProScript(stopScript('trailing_stop = 1 * unit'), trailCandles);
assert.equal(trailed.trades[0].exitReason, 'stop');
assert.equal(trailed.trades[0].exitIndex, 3);
assert.equal(trailed.trades[0].exitPrice, 108);
approximately(trailed.trades[0].initialRiskAmount ?? Number.NaN, (10_000 / 101) * 2);
approximately(trailed.trades[0].rMultiple ?? Number.NaN, 3.5);

// When both protections exist, Average R freezes the tighter entry-time level.
// The 10% fixed stop is 10.1 points away, while the seeded trail is 2 points away.
const tighterProtection = runProScript(
  stopScript('stop_loss = 10%\ntrailing_stop = 1 * unit'),
  stopCandles,
);
assert.equal(tighterProtection.trades.length, 1);
approximately(tighterProtection.trades[0].initialRiskAmount ?? Number.NaN, (10_000 / 101) * 2);

// A seeded trail at or beyond the fill is not adverse risk. Gap-down fills that
// make the entry-time risk zero or negative therefore stay out of Average R.
for (const entryOpen of [99, 98]) {
  const nonAdverseRisk = runProScript(stopScript('trailing_stop = 1 * unit'), [
    bar(0, 99, 100, 98, 99),
    bar(1, 100, 102, 99, 101),
    bar(2, entryOpen, 100, 97, 99),
  ]);
  assert.equal(nonAdverseRisk.trades.length, 1);
  assert.equal(nonAdverseRisk.trades[0].initialRiskAmount, null);
  assert.equal(nonAdverseRisk.trades[0].rMultiple, null);
  assert.equal(nonAdverseRisk.metrics.tradeStatistics.rMultipleTrades, 0);
}

// Bar 3 still closes at 108, so the entry rule re-arms once the stop has flattened
// the position and bar 4 opens a fresh trade. Bar 4 then trades straight back
// through the new level, which fills the entry and the stop inside one bar.
assert.equal(trailed.trades.length, 2);
assert.equal(trailed.trades[1].entryIndex, 4);
assert.equal(trailed.trades[1].exitIndex, 4);
assert.equal(trailed.trades[1].exitReason, 'stop');

// A wider multiple keeps the position alive through the same pullback.
const wideTrailCandles = [...trailCandles];
wideTrailCandles[4] = bar(4, 105, 106, 104, 105);
const survived = runProScript(stopScript('trailing_stop = 5 * unit'), wideTrailCandles);
assert.equal(survived.trades.length, 1);
assert.equal(survived.trades[0].exitReason, 'end-of-data');
assert.equal(survived.trades[0].exitPrice, 105);

/* ------------------------------------------------------------------ *
 * The stop unit is frozen at the signal bar, not the fill bar        *
 * ------------------------------------------------------------------ */

// `unit` is the bar range. The signal bar (index 1) has a range of 2, while the
// fill bar (index 2) has a range of 40. Reading the fill bar would be lookahead
// and would place the stop far below every subsequent low, so the position would
// never be stopped out.
const frozenScript = `strategy "Frozen unit"
initial_capital = 10000
commission = 0%
slippage = 0%
position_size = 100%
unit = high - low
enter long when close > 100
stop_loss = 1 * unit`;

const frozenCandles = [
  bar(0, 99, 100, 98, 99),
  bar(1, 100, 102, 100, 101),
  bar(2, 101, 141, 101, 102),
  bar(3, 101, 101.5, 98, 99),
  bar(4, 99, 100, 98, 99),
];

const frozen = runProScript(frozenScript, frozenCandles);
assert.equal(frozen.trades.length, 1);
assert.equal(frozen.trades[0].exitReason, 'stop');
// Entry 101 minus the signal bar's range of 2 = 99.
assert.equal(frozen.trades[0].exitPrice, 99);

const compiledFrozen = compileProScript(frozenScript);
assert.deepEqual(compiledFrozen.stopLoss, {
  multiple: 1,
  unit: { kind: 'series', name: 'unit' },
  line: 8,
});
assert.equal(compiledFrozen.trailingStop, null);

/* ------------------------------------------------------------------ *
 * Short-side stops mirror the long side                              *
 * ------------------------------------------------------------------ */

const shortScript = `strategy "Short stops"
initial_capital = 10000
commission = 0%
slippage = 0%
position_size = 100%
unit = 2
enter short when close < 100
stop_loss = 1 * unit`;

const shortCandles = [
  bar(0, 101, 102, 100, 101),
  bar(1, 100, 101, 98, 99),
  bar(2, 99, 100, 97, 98),
  bar(3, 99, 103, 99, 102),
  bar(4, 102, 103, 101, 102),
];

const shorted = runProScript(shortScript, shortCandles);
assert.equal(shorted.trades.length, 1);
assert.equal(shorted.trades[0].side, 'short');
assert.equal(shorted.trades[0].entryPrice, 99);
assert.equal(shorted.trades[0].exitReason, 'stop');
// 99 + 2 = 101, breached by bar 3's high of 103.
assert.equal(shorted.trades[0].exitPrice, 101);
approximately(shorted.trades[0].initialRiskAmount ?? Number.NaN, (10_000 / 99) * 2);
approximately(shorted.trades[0].rMultiple ?? Number.NaN, -1);

/* ------------------------------------------------------------------ *
 * Rule exits still win when no stop is armed                         *
 * ------------------------------------------------------------------ */

const ruleExit = runProScript(
  `strategy "Rule exit"
initial_capital = 10000
commission = 0%
slippage = 0%
position_size = 100%
enter long when close > 100
exit long when close < 100`,
  stopCandles,
);
assert.equal(ruleExit.trades.length, 1);
assert.equal(ruleExit.trades[0].exitReason, 'rule');
// Rule exits queue for the next open rather than filling inside the bar.
assert.equal(ruleExit.trades[0].exitIndex, 4);
assert.equal(ruleExit.trades[0].exitPrice, 99);

console.log('ProScript expression, indicator and protective-exit tests passed');
