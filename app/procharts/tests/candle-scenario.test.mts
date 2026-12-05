import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAX_SCENARIO_BARS,
  appendScenarioBar,
  applyCandleScenario,
  canAppendScenarioBar,
  createCandleScenario,
  followsCandleScenario,
  getScenarioStartIndex,
  isCandleScenarioTarget,
  isScenarioPriceAccepted,
  padIndicatorSeries,
  removeScenarioBar,
  resetCandleScenario,
  resolveScenarioBar,
  settleScenarioBar,
  updateScenarioBar,
  type CandleScenario,
  type CandleScenarioTarget,
} from '../features/chart/lib/candle-scenario.ts';
import { getTimeAtVirtualIndex } from '../features/chart/lib/drawing-anchors.ts';
import type { Candle } from '../features/chart/types/market.ts';
import {
  computeIndicatorSeries,
  getIndicatorDefinition,
  type ActiveIndicator,
} from '../lib/indicators.ts';

const HOUR_MS = 3_600_000;
const START = Date.UTC(2026, 0, 5);

const TARGET: CandleScenarioTarget = {
  paneIndex: 0,
  symbol: 'BTCUSDT',
  timeframe: '1h',
  tradingHours: 'regular',
};

const buildCandles = (count: number, intervalMs = HOUR_MS): Candle[] =>
  Array.from({ length: count }, (_unused, index) => {
    const open = 100 + Math.sin(index / 5) * 6 + index * 0.1;
    const close = open + Math.cos(index / 3) * 2;
    return {
      time: START + index * intervalMs,
      open,
      high: Math.max(open, close) + 1,
      low: Math.min(open, close) - 1,
      close,
      volume: 500 + index,
    };
  });

const startScenario = (candles: Candle[]): CandleScenario => {
  const scenario = createCandleScenario(TARGET, candles);
  assert.ok(scenario);
  return scenario;
};

test('a scenario cannot start on an empty series', () => {
  assert.equal(createCandleScenario(TARGET, []), null);
});

test('starting freezes a copy of the newest bar', () => {
  const candles = buildCandles(30);
  const newest = candles[29]!;
  const scenario = startScenario(candles);

  assert.deepEqual(scenario.frozenCandle, newest);
  assert.notEqual(scenario.frozenCandle, newest);
  assert.equal(scenario.bars.length, 1);
  assert.deepEqual(
    {
      open: scenario.bars[0]!.open,
      high: scenario.bars[0]!.high,
      low: scenario.bars[0]!.low,
      close: scenario.bars[0]!.close,
    },
    { open: newest.open, high: newest.high, low: newest.low, close: newest.close },
  );
});

test('the frozen bar holds while the feed keeps updating and adding bars', () => {
  const candles = buildCandles(30);
  const scenario = startScenario(candles);
  const frozen = candles[29]!;

  // The feed revises the frozen bar, then closes it and opens two more.
  const ticked = candles.slice();
  ticked[29] = { ...frozen, high: frozen.high + 40, close: frozen.close + 35, volume: 9_999 };
  ticked.push(
    { time: frozen.time + HOUR_MS, open: 500, high: 510, low: 490, close: 505, volume: 1 },
    { time: frozen.time + 2 * HOUR_MS, open: 505, high: 520, low: 500, close: 515, volume: 1 },
  );

  const displayed = applyCandleScenario(ticked, scenario, HOUR_MS);

  assert.equal(displayed.length, 30);
  assert.deepEqual(displayed[29], frozen);
  // The live series is untouched: the scenario is a copy.
  assert.equal(ticked.length, 32);
  assert.equal(ticked[29]!.close, frozen.close + 35);
});

test('every real bar keeps its index and identity', () => {
  const candles = buildCandles(30);
  const displayed = applyCandleScenario(
    candles,
    appendScenarioBar(startScenario(candles)),
    HOUR_MS,
  );

  for (let index = 0; index < 29; index += 1) assert.equal(displayed[index], candles[index]);
  assert.notEqual(displayed, candles);
});

test('an edited frozen bar is redrawn with its own time and volume', () => {
  const candles = buildCandles(30);
  let scenario = startScenario(candles);
  const frozenId = scenario.bars[0]!.id;
  scenario = updateScenarioBar(scenario, frozenId, 'close', 150);
  scenario = updateScenarioBar(scenario, frozenId, 'open', 140);

  const redrawn = applyCandleScenario(candles, scenario, HOUR_MS)[29]!;

  assert.equal(redrawn.time, candles[29]!.time);
  assert.equal(redrawn.volume, candles[29]!.volume);
  assert.equal(redrawn.open, 140);
  assert.equal(redrawn.close, 150);
  assert.equal(redrawn.high, 150);
  assert.equal(redrawn.low, Math.min(candles[29]!.low, 140));
});

test('an added bar opens flat at the previous close, with no volume', () => {
  const candles = buildCandles(30);
  let scenario = startScenario(candles);
  scenario = updateScenarioBar(scenario, scenario.bars[0]!.id, 'close', 120);
  scenario = appendScenarioBar(scenario);
  scenario = appendScenarioBar(scenario);

  const displayed = applyCandleScenario(candles, scenario, HOUR_MS);

  assert.equal(displayed.length, 32);
  assert.deepEqual(displayed[30], {
    time: candles[29]!.time + HOUR_MS,
    open: 120,
    high: 120,
    low: 120,
    close: 120,
    volume: 0,
  });
  assert.equal(displayed[31]!.time, candles[29]!.time + 2 * HOUR_MS);
  assert.equal(getScenarioStartIndex(displayed.length, scenario), 29);
});

test('an added bar takes the time the axis showed for its empty slot', () => {
  // A stock-like series: five hourly bars a day, so a slot advances more than one interval.
  const sessions = Array.from({ length: 40 }, (_unused, day) =>
    Array.from({ length: 5 }, (_bar, hour) => ({
      time: START + day * 24 * HOUR_MS + (14 + hour) * HOUR_MS,
      open: 50,
      high: 51,
      low: 49,
      close: 50.5,
      volume: 10,
    })),
  ).flat();
  let scenario = startScenario(sessions);
  scenario = appendScenarioBar(appendScenarioBar(appendScenarioBar(scenario)));

  const displayed = applyCandleScenario(sessions, scenario, HOUR_MS);

  for (let offset = 1; offset <= 3; offset += 1) {
    const slotIndex = sessions.length - 1 + offset;
    assert.equal(
      displayed[slotIndex]!.time,
      Math.round(getTimeAtVirtualIndex(slotIndex, sessions, HOUR_MS)),
    );
  }
  assert.ok(displayed[sessions.length]!.time - sessions[sessions.length - 1]!.time > HOUR_MS);
  assert.ok(displayed.every((bar, index) => index === 0 || bar.time > displayed[index - 1]!.time));
});

test('the frozen bar is found by time after history is loaded in front of it', () => {
  const candles = buildCandles(30);
  const scenario = appendScenarioBar(startScenario(candles));
  const older = buildCandles(50).map((bar) => ({ ...bar, time: bar.time - 50 * HOUR_MS }));

  const displayed = applyCandleScenario([...older, ...candles], scenario, HOUR_MS);

  assert.equal(displayed.length, 81);
  assert.equal(displayed[79]!.time, candles[29]!.time);
  assert.equal(displayed[80]!.time, candles[29]!.time + HOUR_MS);
});

test('a half-typed open or close leaves no wick behind', () => {
  const candles = buildCandles(30);
  let scenario = appendScenarioBar(startScenario(candles));
  const added = scenario.bars[1]!;
  const base = added.close;

  // Typing 1, 10, then the price meant, one digit at a time.
  scenario = updateScenarioBar(scenario, added.id, 'close', 1);
  assert.equal(resolveScenarioBar(scenario.bars[1]!).low, 1);
  scenario = updateScenarioBar(scenario, added.id, 'close', base + 5);
  scenario = settleScenarioBar(scenario, added.id);

  assert.deepEqual(scenario.bars[1], {
    id: added.id,
    open: base,
    high: base + 5,
    low: base,
    close: base + 5,
  });
});

test('a high below the body or a low above it is drawn at the body', () => {
  const candles = buildCandles(30);
  let scenario = appendScenarioBar(startScenario(candles));
  const added = scenario.bars[1]!;
  scenario = updateScenarioBar(scenario, added.id, 'close', added.open + 10);
  scenario = updateScenarioBar(scenario, added.id, 'high', added.open - 30);
  scenario = updateScenarioBar(scenario, added.id, 'low', added.open + 30);

  const drawn = resolveScenarioBar(scenario.bars[1]!);
  assert.equal(drawn.high, added.open + 10);
  assert.equal(drawn.low, added.open);

  const settled = settleScenarioBar(scenario, added.id).bars[1]!;
  assert.equal(settled.high, added.open + 10);
  assert.equal(settled.low, added.open);
});

test('a price the scale cannot place is refused', () => {
  const candles = buildCandles(30);
  const scenario = startScenario(candles);
  const frozenId = scenario.bars[0]!.id;

  assert.equal(isScenarioPriceAccepted(scenario, 0), false);
  assert.equal(isScenarioPriceAccepted(scenario, -4), false);
  assert.equal(isScenarioPriceAccepted(scenario, Number.NaN), false);
  assert.equal(updateScenarioBar(scenario, frozenId, 'close', -4), scenario);
  assert.equal(updateScenarioBar(scenario, 999, 'close', 10), scenario);

  // A series that itself trades below zero accepts it.
  const negative = startScenario([
    { time: START, open: -1, high: 2, low: -3, close: 1, volume: 0 },
  ]);
  assert.equal(isScenarioPriceAccepted(negative, -4), true);
});

test('added bars can be removed; the frozen bar cannot', () => {
  const candles = buildCandles(30);
  let scenario = appendScenarioBar(appendScenarioBar(startScenario(candles)));
  const [frozen, first, second] = scenario.bars;

  assert.equal(removeScenarioBar(scenario, frozen!.id), scenario);
  scenario = removeScenarioBar(scenario, first!.id);
  assert.deepEqual(
    scenario.bars.map((bar) => bar.id),
    [frozen!.id, second!.id],
  );

  // A later bar never reuses a removed bar's id.
  const next = appendScenarioBar(scenario).bars[2]!;
  assert.ok(!([frozen!.id, first!.id, second!.id] as number[]).includes(next.id));
});

test('reset drops the added bars and restores the frozen prices', () => {
  const candles = buildCandles(30);
  let scenario = startScenario(candles);
  scenario = updateScenarioBar(scenario, scenario.bars[0]!.id, 'close', 400);
  scenario = resetCandleScenario(appendScenarioBar(scenario));

  assert.equal(scenario.bars.length, 1);
  assert.deepEqual(applyCandleScenario(candles, scenario, HOUR_MS)[29], candles[29]);
  assert.equal(applyCandleScenario(candles, scenario, HOUR_MS).length, 30);
});

test('the number of bars is capped', () => {
  let scenario = startScenario(buildCandles(30));
  for (let count = 0; count < MAX_SCENARIO_BARS + 20; count += 1) {
    scenario = appendScenarioBar(scenario);
  }

  assert.equal(scenario.bars.length, MAX_SCENARIO_BARS);
  assert.equal(canAppendScenarioBar(scenario), false);
  assert.equal(appendScenarioBar(scenario), scenario);
});

test('a scenario belongs to one pane, symbol, timeframe and session', () => {
  const scenario = startScenario(buildCandles(30));

  assert.equal(isCandleScenarioTarget(scenario, TARGET), true);
  assert.equal(isCandleScenarioTarget(scenario, { ...TARGET, paneIndex: 1 }), false);
  assert.equal(isCandleScenarioTarget(scenario, { ...TARGET, symbol: 'ETHUSDT' }), false);
  assert.equal(isCandleScenarioTarget(scenario, { ...TARGET, timeframe: '4h' }), false);
  assert.equal(isCandleScenarioTarget(scenario, { ...TARGET, tradingHours: 'extended' }), false);
});

test('Bollinger Bands, SMA and EMA follow a scenario', () => {
  for (const formula of ['bb', 'sma', 'ema'] as const) {
    assert.equal(followsCandleScenario(formula), true);
  }
  for (const formula of ['wma', 'smma', 'bb-percent', 'bb-width', 'rsi', 'vwap'] as const) {
    assert.equal(followsCandleScenario(formula), false);
  }
});

const bollingerIndicator: ActiveIndicator = {
  id: 'bb-test',
  definitionId: 'bb',
  visible: true,
  settings: { ...getIndicatorDefinition('bb').defaults },
};

/** Basis and bands at `index`, straight from the definition: SMA and population deviation. */
const referenceBands = (candles: Candle[], index: number, period: number, multiplier: number) => {
  const closes = candles.slice(index - period + 1, index + 1).map((bar) => bar.close);
  const basis = closes.reduce((sum, close) => sum + close, 0) / period;
  const deviation = Math.sqrt(
    closes.reduce((sum, close) => sum + (close - basis) ** 2, 0) / period,
  );
  return { basis, upper: basis + multiplier * deviation, lower: basis - multiplier * deviation };
};

test('Bollinger Bands over the scenario match the definition on every hypothetical bar', () => {
  const candles = buildCandles(60);
  let scenario = startScenario(candles);
  scenario = updateScenarioBar(scenario, scenario.bars[0]!.id, 'close', 131);
  for (const close of [136, 142.5, 139, 151]) {
    scenario = appendScenarioBar(scenario);
    const added = scenario.bars[scenario.bars.length - 1]!;
    scenario = settleScenarioBar(updateScenarioBar(scenario, added.id, 'close', close), added.id);
  }
  const displayed = applyCandleScenario(candles, scenario, HOUR_MS);
  const series = computeIndicatorSeries(bollingerIndicator, displayed, { timeframe: '1h' });
  const [basis, upper, lower] = series.lines;

  assert.equal(displayed.length, 64);
  for (let index = 59; index < 64; index += 1) {
    const expected = referenceBands(displayed, index, 20, 2);
    assert.ok(Math.abs(basis!.values[index]! - expected.basis) < 1e-9);
    assert.ok(Math.abs(upper!.values[index]! - expected.upper) < 1e-9);
    assert.ok(Math.abs(lower!.values[index]! - expected.lower) < 1e-9);
  }
  // The bars before the frozen one read the same as without a scenario.
  const live = computeIndicatorSeries(bollingerIndicator, candles, { timeframe: '1h' });
  assert.deepEqual(basis!.values.slice(0, 59), live.lines[0]!.values.slice(0, 59));
});

/** SMA of `closes` ending at `index`, straight from the definition. */
const referenceSma = (closes: number[], index: number, period: number) =>
  closes.slice(index - period + 1, index + 1).reduce((sum, close) => sum + close, 0) / period;

/** EMA of `closes` at every index: an SMA seed over the first `period`, then 2 / (period + 1). */
const referenceEma = (closes: number[], period: number) => {
  const alpha = 2 / (period + 1);
  const values: number[] = [];
  let previous = referenceSma(closes, period - 1, period);
  for (let index = period - 1; index < closes.length; index += 1) {
    if (index > period - 1) previous = alpha * closes[index]! + (1 - alpha) * previous;
    values[index] = previous;
  }
  return values;
};

const movingAverageIndicator = (definitionId: 'sma' | 'ema'): ActiveIndicator => ({
  id: `${definitionId}-test`,
  definitionId,
  visible: true,
  settings: { ...getIndicatorDefinition(definitionId).defaults },
});

test('SMA and EMA over the scenario match the definition on every hypothetical bar', () => {
  const candles = buildCandles(60);
  let scenario = startScenario(candles);
  scenario = updateScenarioBar(scenario, scenario.bars[0]!.id, 'close', 88);
  for (const close of [84.5, 91, 97.25, 93]) {
    scenario = appendScenarioBar(scenario);
    const added = scenario.bars[scenario.bars.length - 1]!;
    scenario = settleScenarioBar(updateScenarioBar(scenario, added.id, 'close', close), added.id);
  }
  const displayed = applyCandleScenario(candles, scenario, HOUR_MS);
  const closes = displayed.map((bar) => bar.close);
  const period = Number(getIndicatorDefinition('sma').defaults.period);
  assert.equal(period, Number(getIndicatorDefinition('ema').defaults.period));
  assert.equal(displayed.length, 64);

  const sma = computeIndicatorSeries(movingAverageIndicator('sma'), displayed, { timeframe: '1h' });
  const ema = computeIndicatorSeries(movingAverageIndicator('ema'), displayed, { timeframe: '1h' });
  const expectedEma = referenceEma(closes, period);
  for (let index = 59; index < 64; index += 1) {
    assert.ok(Math.abs(sma.lines[0]!.values[index]! - referenceSma(closes, index, period)) < 1e-9);
    assert.ok(Math.abs(ema.lines[0]!.values[index]! - expectedEma[index]!) < 1e-9);
  }
  // The bars before the frozen one read the same as without a scenario.
  for (const definitionId of ['sma', 'ema'] as const) {
    const scenarioLine = (definitionId === 'sma' ? sma : ema).lines[0]!.values;
    const live = computeIndicatorSeries(movingAverageIndicator(definitionId), candles, {
      timeframe: '1h',
    });
    assert.deepEqual(scenarioLine.slice(0, 59), live.lines[0]!.values.slice(0, 59));
  }
});

test('a study that stops at the frozen bar is padded with empty values', () => {
  const padded = padIndicatorSeries(
    {
      lines: [
        {
          label: 'A',
          color: 'red',
          values: [1, 2, null],
          colors: ['red', null, 'red'],
          breakBefore: [false, true, false],
        },
        { label: 'B', color: 'blue', values: [4, 5, 6] },
      ],
      histogram: [1, -1, 2],
      histogramColors: ['red', 'green', 'red'],
      markers: [{ index: 1, price: 2, shape: 'cross', color: 'red', position: 'above' }],
    },
    5,
  );

  assert.deepEqual(padded.lines[0]!.values, [1, 2, null, null, null]);
  assert.deepEqual(padded.lines[0]!.colors, ['red', null, 'red', null, null]);
  assert.deepEqual(padded.lines[0]!.breakBefore, [false, true, false, false, false]);
  assert.deepEqual(padded.lines[1]!.values, [4, 5, 6, null, null]);
  assert.equal(padded.lines[1]!.colors, undefined);
  assert.deepEqual(padded.histogram, [1, -1, 2, null, null]);
  assert.deepEqual(padded.histogramColors, ['red', 'green', 'red', null, null]);
  assert.equal(padded.markers!.length, 1);
});

test('padding leaves a full-length series alone', () => {
  const values = [1, 2, 3];
  const padded = padIndicatorSeries({ lines: [{ label: 'A', color: 'red', values }] }, 3);

  assert.equal(padded.lines[0]!.values, values);
  assert.equal(padded.histogram, undefined);
});
