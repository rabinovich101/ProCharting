import assert from 'node:assert/strict';
import test from 'node:test';
import {
  axisDecimals,
  buildChartLayout,
  candleIndexAt,
  formatAxisPrice,
  formatAxisTime,
  formatBarTime,
  plotFraction,
  timeLabelMode,
} from '../features/chart/lib/chart-geometry.ts';
import { resolveRange } from '../features/chart/lib/timeframes.ts';
import type { Candle } from '../features/chart/types/chart.ts';

const DAY = 86_400_000;
const daily = resolveRange('3M', 'stocks');
const intraday = resolveRange('1D', 'stocks');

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

test('a left axis moves the plot right by the gutter and its labels to the inset', () => {
  const right = buildChartLayout(series([10, 12, 11, 14]), options);
  const left = buildChartLayout(series([10, 12, 11, 14]), { ...options, axisSide: 'left' });
  assert.ok(right && left);
  assert.equal(right.plotLeft, 0);
  assert.equal(right.axisLabelX, right.plotWidth + 8);
  assert.equal(left.plotLeft, 56);
  assert.equal(left.axisLabelX, 16);
  assert.equal(left.plotWidth, right.plotWidth);
  assert.equal(left.candles[0]?.centre, 56 + (right.candles[0]?.centre ?? 0));
  for (const tick of left.timeTicks) assert.ok(tick.x >= 56);
});

test('line and area paths follow the closes and take the range direction', () => {
  const candles = series([10, 12, 11, 14]);
  const plain = buildChartLayout(candles, options);
  const line = buildChartLayout(candles, { ...options, style: 'line' });
  const area = buildChartLayout(candles, { ...options, style: 'area' });
  assert.ok(plain && line && area);
  assert.equal(plain.linePath, '');
  assert.equal(plain.areaPath, '');
  assert.match(line.linePath, /^M[\d.]+,[\d.]+( L[\d.]+,[\d.]+){3}$/);
  assert.equal(line.areaPath, '');
  assert.ok(area.areaPath.startsWith('M') && area.areaPath.endsWith(' Z'));
  assert.equal(area.linePath, line.linePath);
  assert.equal(line.direction, 'up');
  const falling = buildChartLayout(series([14, 12, 11, 10]), { ...options, style: 'line' });
  assert.equal(falling?.direction, 'down');
});

test('the previous close is ruled only when it falls inside the drawn range', () => {
  const candles = series([100, 104, 102]);
  const inside = buildChartLayout(candles, { ...options, reference: 101 });
  const above = buildChartLayout(candles, { ...options, reference: 250 });
  const none = buildChartLayout(candles, { ...options, reference: null });
  assert.ok(inside && above && none);
  assert.ok(inside.reference && inside.reference.y % 1 === 0.5);
  assert.equal(above.reference, null);
  assert.equal(none.reference, null);
});

test('the last-price tag sits on a right axis only and names the last close', () => {
  const candles = series([10, 12, 11.5]);
  const right = buildChartLayout(candles, { ...options, lastPrice: true });
  const left = buildChartLayout(candles, { ...options, lastPrice: true, axisSide: 'left' });
  assert.ok(right && left);
  // Axis precision: a two-point span reads to three decimals.
  assert.equal(right.lastPrice?.label, '11.500');
  assert.equal(right.lastPrice?.direction, 'down');
  assert.equal(right.lastPrice?.inRange, true);
  assert.equal(left.lastPrice, null);
  assert.equal(buildChartLayout(candles, options)?.lastPrice, null);
});

test('panned away from the end, the tag names the series close and clamps to the axis', () => {
  const window = series([10, 12, 11.5]);
  const above = buildChartLayout(window, { ...options, lastPrice: true, lastClose: 40 });
  const below = buildChartLayout(window, { ...options, lastPrice: true, lastClose: 1 });
  const inside = buildChartLayout(window, { ...options, lastPrice: true, lastClose: 11 });
  assert.ok(above && below && inside);
  assert.equal(above.lastPrice?.label, '40.000');
  assert.equal(above.lastPrice?.inRange, false);
  assert.equal(above.lastPrice?.y, 8 + 9);
  assert.equal(below.lastPrice?.y, 8 + below.plotHeight - 9);
  assert.equal(inside.lastPrice?.inRange, true);
  // Direction against the window's last close, since the series' last open is not on screen.
  assert.equal(inside.lastPrice?.direction, 'down');
  assert.equal(above.lastPrice?.direction, 'up');
});

test('a window past the end keeps its column pitch and leaves the right empty', () => {
  const three = series([10, 12, 11]);
  const full = buildChartLayout(three, options);
  const windowed = buildChartLayout(three, { ...options, columns: 6 });
  assert.ok(full && windowed);
  assert.equal(windowed.columns, 6);
  assert.equal(windowed.pitch, full.pitch / 2);
  assert.equal(windowed.candles.length, 3);
  assert.ok((windowed.candles[2]?.centre ?? 0) < windowed.plotWidth / 2);
  // Fewer columns than candles is not a thing: the candles win.
  assert.equal(buildChartLayout(three, { ...options, columns: 1 })?.columns, 3);
});

test('the time axis switches to months once more than 400 days are on screen', () => {
  const short = series(Array.from({ length: 30 }, (_entry, index) => 10 + index));
  const long = Array.from({ length: 500 }, (_entry, index) => ({
    time: Date.UTC(2024, 0, 1) + index * DAY,
    open: 10,
    high: 11,
    low: 9,
    close: 10.5,
  }));
  assert.equal(timeLabelMode(short, false), 'day');
  assert.equal(timeLabelMode(long, false), 'month');
  assert.equal(timeLabelMode(long, true), 'clock');
  assert.match(formatAxisTime(Date.UTC(2024, 3, 18), 'month'), /^[A-Z][a-z]{2} 2024$/);
  const layout = buildChartLayout(long, options);
  assert.match(layout?.timeTicks[0]?.label ?? '', /^[A-Z][a-z]{2} 2024$/);
});

test('a finger position reads as a fraction of the plot, clamped', () => {
  const layout = buildChartLayout(series([1, 2, 3]), { ...options, axisSide: 'left' });
  assert.ok(layout);
  assert.equal(plotFraction(layout, 56), 0);
  assert.equal(plotFraction(layout, 56 + layout.plotWidth / 2), 0.5);
  assert.equal(plotFraction(layout, 9_999), 1);
  assert.equal(plotFraction(layout, -50), 0);
});

test('a finger anywhere maps to a candle, clamped at both edges', () => {
  const layout = buildChartLayout(series([1, 2, 3, 4]), { ...options, axisSide: 'left' });
  assert.ok(layout);
  assert.equal(candleIndexAt(layout, -20), 0);
  assert.equal(candleIndexAt(layout, 56 + layout.pitch * 2.5), 2);
  assert.equal(candleIndexAt(layout, 9_999), 3);
});

test('the scrub timestamp reads a clock intraday and a year otherwise', () => {
  const time = Date.UTC(2026, 8, 9, 20, 30);
  assert.match(formatBarTime(time, true), /^\d{1,2} [A-Z][a-z]{2} at \d{2}:\d{2}$/);
  assert.match(formatBarTime(time, false), /^\d{1,2} [A-Z][a-z]{2} 2026$/);
});
