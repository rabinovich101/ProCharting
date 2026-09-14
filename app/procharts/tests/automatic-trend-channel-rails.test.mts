// Run: node --experimental-strip-types --test tests/automatic-trend-channel-rails.test.mts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  averageTrueRangeValues,
  calculateAutomaticTrendLines,
  normalizeAutomaticTrendLineOptions,
  type AutomaticTrendLine,
  type Candle,
} from '../../../packages/scanner-core/src/indicators.ts';

// The chart the report was made from: PLTR daily, Auto TL 9 / 15000 / 3 / 3 / 0.40 ATR.
const fixture: { bars: Array<[number, number, number, number, number, number]> } = JSON.parse(
  readFileSync(
    new URL(
      '../../../docs/benchmarks/auto-trend-generalization-2026-09-12/fixtures/PLTR-1d.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const daily: Candle[] = fixture.bars.map(([time, open, high, low, close, volume]) => ({
  time,
  open,
  high,
  low,
  close,
  volume,
}));
const options = normalizeAutomaticTrendLineOptions({
  pivotBars: 9,
  lookbackBars: 15000,
  minTouches: 3,
  maxLinesPerSide: 3,
  atrTolerance: 0.4,
});
const asOf = (date: string): Candle[] => {
  const [year, month, day] = date.split('-').map(Number);
  const cut = Date.UTC(year, month - 1, day, 23, 59, 59);
  return daily.filter((bar) => bar.time <= cut);
};
const dateOf = (candles: Candle[], index: number | null): string =>
  index === null ? '' : new Date(candles[index].time).toISOString().slice(0, 10);
const anchoredAt = (candles: Candle[], line: AutomaticTrendLine, first: string, second: string) =>
  dateOf(candles, line.anchorIndices[0]) === first &&
  dateOf(candles, line.anchorIndices[1]) === second;
const valueAt = (line: AutomaticTrendLine, index: number) => line.intercept + line.slope * index;

// The user's hand-drawn channel: resistance from the 2025-11-03 peak through the 2026-06-01
// high, support through the 2025-11-21 and 2026-04-10 lows.
const channelTop = (candles: Candle[], lines: AutomaticTrendLine[]) =>
  lines.find(
    (line) => line.kind === 'resistance' && anchoredAt(candles, line, '2025-11-03', '2026-06-01'),
  );
const channelBottom = (candles: Candle[], lines: AutomaticTrendLine[]) =>
  lines.find(
    (line) => line.kind === 'support' && anchoredAt(candles, line, '2025-11-21', '2026-04-10'),
  );

test('the falling channel is drawn holding while price is inside it', () => {
  const candles = asOf('2026-07-31');
  const lines = calculateAutomaticTrendLines(candles, options);
  const top = channelTop(candles, lines);
  const bottom = channelBottom(candles, lines);
  assert.ok(top && !top.broken, 'the channel top holds on 2026-07-31');
  assert.ok(bottom && !bottom.broken, 'the channel bottom holds on 2026-07-31');
  assert.equal(bottom.touches, 4);
  assert.ok(lines.every((line) => line.kind !== 'support' || line.slope < 0));
});

test('the rail price left behind stays with the rail price broke, carrying its break', () => {
  for (const cut of ['2026-08-14', '2026-08-28', '2026-09-11']) {
    const candles = asOf(cut);
    const lastIndex = candles.length - 1;
    const atr = averageTrueRangeValues(candles, 14)[lastIndex]!;
    const lines = calculateAutomaticTrendLines(candles, options);
    const top = channelTop(candles, lines);
    assert.ok(top?.broken, `${cut}: the channel top is kept as broken`);
    assert.equal(dateOf(candles, top.breakIndex), '2026-08-04');
    const bottom = channelBottom(candles, lines);
    assert.ok(bottom, `${cut}: the channel bottom is still drawn`);
    // Far below price -- the distance bound alone would have removed it -- and marked with
    // the break of the rail price actually went through, so no scan counts it as in force.
    assert.ok(candles[lastIndex].close - valueAt(bottom, lastIndex) > 6 * atr);
    assert.equal(bottom.broken, true);
    assert.equal(bottom.breakIndex, top.breakIndex);
    for (const support of lines.filter((line) => line.kind === 'support')) {
      assert.ok(support.slope < 0, `${cut}: every support is a rail of the falling channel`);
      assert.equal(support.breakIndex, top.breakIndex);
    }
  }
});

// The August rally's rising line from the 2026-06-25 low spent most of July under price. It
// was never drawn while it held, so it cannot appear the day it breaks: a broken line is one
// that would have been drawn the bar before.
test('a support that first appears as broken is not drawn', () => {
  for (const cut of ['2026-09-09', '2026-09-10', '2026-09-11']) {
    const candles = asOf(cut);
    const lines = calculateAutomaticTrendLines(candles, options);
    assert.ok(
      lines.every((line) => line.kind !== 'support' || line.slope < 0),
      `${cut}: no rising support is drawn`,
    );
  }
});

// A falling channel: two parallel rails price swings between, then a gap up out of the top.
const day = 86_400_000;
const makeFallingChannel = (exitAtr: number): Candle[] => {
  const top = (index: number) => 200 - 0.3 * index;
  const width = 30;
  const period = 40;
  const bars: Candle[] = [];
  for (let index = 0; index < 320; index += 1) {
    const phase = (index % period) / period;
    // A triangle wave between the rails: lows on the bottom rail, highs on the top rail.
    const position = phase < 0.5 ? 1 - phase * 2 : (phase - 0.5) * 2;
    const mid = top(index) - width + width * position;
    bars.push({
      time: Date.UTC(2024, 0, 1) + index * day,
      open: mid - 0.5,
      high: mid + 1,
      low: mid - 1,
      close: mid + 0.5,
      volume: 1_000,
    });
  }
  // Average true range of the channel bars is about 2.5; the exit is measured in it.
  const exit = top(320) + exitAtr * 2.5;
  for (let index = 320; index < 340; index += 1) {
    bars.push({
      time: Date.UTC(2024, 0, 1) + index * day,
      open: exit - 0.5,
      high: exit + 1,
      low: exit - 1,
      close: exit + 0.5,
      volume: 1_000,
    });
  }
  return bars;
};
const channelOptions = normalizeAutomaticTrendLineOptions({
  pivotBars: 5,
  lookbackBars: 750,
  minTouches: 3,
  maxLinesPerSide: 3,
  atrTolerance: 0.35,
});

test('a synthetic channel keeps both rails after a break out of the top', () => {
  const candles = makeFallingChannel(3);
  const lines = calculateAutomaticTrendLines(candles, channelOptions);
  const resistance = lines.find((line) => line.kind === 'resistance');
  const support = lines.find((line) => line.kind === 'support');
  assert.ok(resistance?.broken, 'the top rail is kept as broken');
  assert.ok(support, 'the bottom rail is drawn as the other rail of the broken channel');
  assert.equal(support.broken, true);
  assert.equal(support.breakIndex, resistance.breakIndex);
  assert.ok(Math.abs(support.slope - resistance.slope) < 0.05);
});

test('a rail is not drawn when the rail price broke is itself out of reach', () => {
  const candles = makeFallingChannel(9);
  const lines = calculateAutomaticTrendLines(candles, channelOptions);
  assert.equal(lines.length, 0);
});
