import assert from 'node:assert/strict';
import test from 'node:test';
import {
  axisDecimals,
  buildChartLayout,
  formatAxisPrice,
} from '../features/chart/lib/chart-geometry.ts';
import { DEFAULT_TIMEFRAME, TIMEFRAMES, findTimeframe } from '../features/chart/lib/timeframes.ts';
import type { Candle } from '../features/chart/types/chart.ts';

const DAY = 86_400_000;
const daily = findTimeframe('3M');
const intraday = findTimeframe('1D');

function series(closes: readonly number[]): Candle[] {
  return closes.map((close, index) => ({
    time: Date.UTC(2026, 0, 1) + index * DAY,
    open: index === 0 ? close : (closes[index - 1] ?? close),
    high: Math.max(close, index === 0 ? close : (closes[index - 1] ?? close)) + 1,
    low: Math.min(close, index === 0 ? close : (closes[index - 1] ?? close)) - 1,
    close,
  }));
}

const options = { width: 402, height: 600, axisWidth: 56, axisHeight: 20, timeframe: daily };

test('lays candles across the plot, leaving the axis gutter free', () => {
  const layout = buildChartLayout(series([10, 12, 11, 14]), options);
  assert.ok(layout);
  assert.equal(layout.plotWidth, 402 - 56);
  assert.equal(layout.plotHeight, 600 - 20 - 8);
  assert.equal(layout.candles.length, 4);
  const pitch = layout.plotWidth / 4;
  assert.equal(layout.candles[0]?.centre, pitch * 0.5);
  assert.equal(layout.candles[3]?.centre, pitch * 3.5);
  // Bodies take 70% of the column, centred, so they never touch their neighbours.
  assert.ok(Math.abs((layout.candles[0]?.bodyWidth ?? 0) - pitch * 0.7) < 1e-9);
  for (const candle of layout.candles) {
    assert.ok(candle.bodyLeft >= 0);
    assert.ok(candle.bodyLeft + candle.bodyWidth <= layout.plotWidth);
  }
});

test('colours a candle by its own open-to-close, and a doji still has a body', () => {
  const layout = buildChartLayout(
    [
      { time: 1, open: 10, high: 11, low: 9, close: 12 },
      { time: 2, open: 12, high: 13, low: 8, close: 9 },
      { time: 3, open: 10, high: 10, low: 10, close: 10 },
    ],
    options,
  );
  assert.ok(layout);
  assert.equal(layout.candles[0]?.direction, 'up');
  assert.equal(layout.candles[1]?.direction, 'down');
  // Unchanged is not a loss.
  assert.equal(layout.candles[2]?.direction, 'up');
  for (const candle of layout.candles) assert.ok(candle.bodyHeight >= 1);
});

test('keeps every drawn pixel inside the plot, including the highest wick', () => {
  const layout = buildChartLayout(series([100, 140, 90, 120, 105]), options);
  assert.ok(layout);
  for (const candle of layout.candles) {
    assert.ok(candle.wickTop >= 0, 'a wick escaped the top of the plot');
    assert.ok(candle.wickBottom <= 8 + layout.plotHeight, 'a wick escaped the bottom');
    assert.ok(candle.wickTop <= candle.wickBottom);
  }
});

test('a flat series still draws instead of dividing by a zero range', () => {
  const layout = buildChartLayout(
    [
      { time: 1, open: 50, high: 50, low: 50, close: 50 },
      { time: 2, open: 50, high: 50, low: 50, close: 50 },
    ],
    options,
  );
  assert.ok(layout);
  for (const candle of layout.candles) {
    assert.ok(Number.isFinite(candle.bodyTop));
    assert.ok(Number.isFinite(candle.wickTop));
  }
  assert.equal(layout.priceTicks.length, 5);
  for (const tick of layout.priceTicks) assert.ok(/^\d/.test(tick.label));
});

test('draws five price ticks on half pixels and four time ticks anchored inward', () => {
  const layout = buildChartLayout(series([10, 12, 11, 14, 13, 15]), options);
  assert.ok(layout);
  assert.equal(layout.priceTicks.length, 5);
  for (const tick of layout.priceTicks) assert.equal(tick.y % 1, 0.5);
  // Descending: the first tick is the top of the range.
  const values = layout.priceTicks.map((tick) => Number(tick.label));
  assert.deepEqual([...values].sort((a, b) => b - a), values);

  assert.equal(layout.timeTicks.length, 4);
  assert.deepEqual(
    layout.timeTicks.map((tick) => tick.anchor),
    ['start', 'middle', 'middle', 'end'],
  );
  for (const tick of layout.timeTicks) {
    assert.ok(tick.x >= 0 && tick.x <= layout.plotWidth);
  }
});

test('refuses to draw without candles or without room', () => {
  assert.equal(buildChartLayout([], options), null);
  assert.equal(buildChartLayout(series([1, 2]), { ...options, width: 56 }), null);
  assert.equal(buildChartLayout(series([1, 2]), { ...options, height: 28 }), null);
});

test('axis precision follows the visible range so labels fit the 56px gutter', () => {
  assert.equal(axisDecimals(90_000), 0);
  assert.equal(axisDecimals(55), 2);
  assert.equal(axisDecimals(0.02), 4);
  // No grouping separators: they cost width the gutter does not have.
  assert.equal(formatAxisPrice(108_420.6, 0), '108421');
  assert.ok(!formatAxisPrice(108_420.6, 0).includes(','));
  assert.equal(formatAxisPrice(-3.5, 1), '−3.5');
});

test('intraday timeframes label a clock, the rest a date', () => {
  const candles = series([10, 11, 12, 13]);
  const clock = buildChartLayout(candles, { ...options, timeframe: intraday });
  const date = buildChartLayout(candles, { ...options, timeframe: daily });
  assert.ok(clock && date);
  assert.match(clock.timeTicks[0]?.label ?? '', /^\d{2}:\d{2}$/);
  assert.match(date.timeTicks[0]?.label ?? '', /^\d{1,2} [A-Z][a-z]{2}$/);
});

test('every timeframe is an interval both history endpoints accept', () => {
  const supported = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']);
  assert.equal(TIMEFRAMES.length, 6);
  assert.deepEqual(
    TIMEFRAMES.map((timeframe) => timeframe.id),
    ['1D', '1W', '1M', '3M', '1Y', '5Y'],
  );
  for (const timeframe of TIMEFRAMES) {
    assert.ok(supported.has(timeframe.interval), `${timeframe.id} uses ${timeframe.interval}`);
    assert.ok(timeframe.limit > 0 && timeframe.limit <= 1000);
  }
  assert.equal(findTimeframe(DEFAULT_TIMEFRAME).id, '3M');
  assert.throws(() => findTimeframe('2D' as never), /Unknown chart timeframe/);
});
