// Run: node --experimental-strip-types --test tests/automatic-trend-forming-contact.test.mts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  calculateAutomaticTrendLines,
  type AutomaticTrendLine,
  type AutomaticTrendLineOptions,
  type Candle,
} from '../../../packages/scanner-core/src/indicators.ts';

const week = 7 * 86_400_000;
const start = Date.UTC(2020, 0, 6);
// Pivot strength 8 confirms a contact four candles after it. The forming contact covers a swing
// two or three candles old; one candle old is still too early.
const options: AutomaticTrendLineOptions = {
  pivotBars: 8,
  lookbackBars: 400,
  minTouches: 3,
  maxLinesPerSide: 3,
  atrTolerance: 0.4,
};
const supportAt = (index: number) => 100 + 0.5 * index;
const swings = [40, 90, 140];

// Lows fall into a rising support in sharp turns at 40 and 90, then turn on it again at 140. The
// first two are confirmed pivots; the third has only the candles after it that `length` leaves.
const makeRisingSupport = (length: number): Candle[] =>
  Array.from({ length }, (_unused, index) => {
    const distance = Math.min(...swings.map((swing) => Math.abs(index - swing)));
    const low = supportAt(index) + 1.2 * distance;
    return {
      time: start + index * week,
      open: low + 1.65,
      high: low + 3,
      low,
      close: low + 1.95,
      volume: 1_000,
    };
  });

const reflect = (candles: Candle[]): Candle[] =>
  candles.map((candle) => ({
    ...candle,
    open: 1_000 - candle.open,
    high: 1_000 - candle.low,
    low: 1_000 - candle.high,
    close: 1_000 - candle.close,
  }));

const findRisingSupport = (lines: AutomaticTrendLine[]) =>
  lines.find((line) => line.kind === 'support' && Math.abs(line.slope - 0.5) < 1e-9);

const describe = (lines: AutomaticTrendLine[]) =>
  JSON.stringify(
    lines.map(({ kind, slope, anchorIndices, lastTouchIndex, touches }) => ({
      kind,
      slope,
      anchorIndices,
      lastTouchIndex,
      touches,
    })),
  );

test('a swing two candles old that price has left completes the line', () => {
  const lines = calculateAutomaticTrendLines(makeRisingSupport(143), options);
  const support = findRisingSupport(lines);
  assert.ok(support, describe(lines));
  assert.deepEqual(support.anchorIndices, [40, 90]);
  assert.equal(support.touches, 3);
  assert.equal(support.lastTouchIndex, 140, 'the forming swing is the third touch');
  assert.equal(support.broken, false);
});

test('one candle after the swing is not yet a touch', () => {
  const lines = calculateAutomaticTrendLines(makeRisingSupport(142), options);
  assert.equal(findRisingSupport(lines), undefined, describe(lines));
});

test('a swing a later candle has reached past is not a touch', () => {
  const candles = makeRisingSupport(143);
  const last = candles.length - 1;
  // Only the wick dips below the swing: the close stays far clear of the line and the low stays
  // outside the live band, so the later-candle rule alone decides.
  candles[last] = { ...candles[last], low: candles[140].low - 0.2 };
  const lines = calculateAutomaticTrendLines(candles, options);
  assert.equal(findRisingSupport(lines), undefined, describe(lines));
});

test('a swing price has not closed clear of yet is not a touch', () => {
  const candles = makeRisingSupport(143);
  const last = candles.length - 1;
  // Low 1.0 above the line (outside the 0.6 live band), close 1.0 above it (inside the 1.2
  // contact tolerance): nothing has turned on the line yet.
  const low = supportAt(last) + 1;
  candles[last] = { ...candles[last], open: low + 0.5, high: low + 1.5, low, close: low };
  const lines = calculateAutomaticTrendLines(candles, options);
  assert.equal(findRisingSupport(lines), undefined, describe(lines));
});

test('a visit the last candles are still making takes precedence over the forming swing', () => {
  const candles = makeRisingSupport(143);
  // Candles 141 and 142 stay on the line (within the 0.6 live band) while 142 closes 2.7 above
  // it, so both rules could claim the touch. The live visit dates it at the last candle.
  candles[141] = { ...candles[141], open: 171.5, high: 172.5, low: 170.8, close: 172 };
  candles[142] = { ...candles[142], open: 172, high: 174, low: 171.2, close: 173.7 };
  const lines = calculateAutomaticTrendLines(candles, options);
  const support = findRisingSupport(lines);
  assert.ok(support, describe(lines));
  assert.equal(support.touches, 3);
  assert.equal(support.lastTouchIndex, 142);
});

test('of two equal lows the earlier is the forming contact, as for confirmed pivots', () => {
  const candles = makeRisingSupport(143);
  candles[139] = { ...candles[139], low: candles[140].low };
  const lines = calculateAutomaticTrendLines(candles, options);
  const support = findRisingSupport(lines);
  assert.ok(support, describe(lines));
  assert.equal(support.lastTouchIndex, 139);
});

test('reflection completes the falling resistance the same way', () => {
  const lines = calculateAutomaticTrendLines(reflect(makeRisingSupport(143)), options);
  const resistance = lines.find(
    (line) => line.kind === 'resistance' && Math.abs(line.slope + 0.5) < 1e-9,
  );
  assert.ok(resistance, describe(lines));
  assert.deepEqual(resistance.anchorIndices, [40, 90]);
  assert.equal(resistance.lastTouchIndex, 140);
});

const frozenCostWeekly = (): Candle[] => {
  const fixture = JSON.parse(
    readFileSync(
      new URL(
        '../../../docs/benchmarks/auto-trend-forming-contact-2026-10-07/fixtures/COST-1w.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { bars: Array<[number, number, number, number, number, number]> };
  return fixture.bars.map(([time, open, high, low, close, volume]) => ({
    time,
    open,
    high,
    low,
    close,
    volume,
  }));
};

const reportedOptions: AutomaticTrendLineOptions = {
  pivotBars: 8,
  lookbackBars: 15_000,
  minTouches: 3,
  maxLinesPerSide: 4,
  atrTolerance: 0.4,
  minLengthBars: 0,
  maxLengthBars: 15_000,
};
const isoDate = (candles: Candle[], index: number) =>
  new Date(candles[index].time).toISOString().slice(0, 10);

test('frozen COST weekly draws the support the 2026-09-21 low turned on beside both others', () => {
  const candles = frozenCostWeekly();
  const supports = calculateAutomaticTrendLines(candles, reportedOptions).filter(
    (line) => line.kind === 'support',
  );
  const currentValue = (line: AutomaticTrendLine) =>
    Number((line.values.at(-1) ?? Number.NaN).toFixed(2));
  const current = supports.map(currentValue);
  for (const expected of [939.84, 914.31, 874.26])
    assert.ok(current.includes(expected), `support ${expected}: ${current.join(', ')}`);
  const reported = supports.find((line) => currentValue(line) === 874.26);
  assert.ok(reported, current.join(', '));
  assert.deepEqual(
    reported.anchorIndices.map((index) => isoDate(candles, index)),
    ['2024-08-05', '2025-12-15'],
  );
  assert.equal(isoDate(candles, reported.lastTouchIndex), '2026-09-21');
});

test('frozen COST weekly waits for a second candle after the 2026-09-21 low', () => {
  const candles = frozenCostWeekly().slice(0, -1);
  const supports = calculateAutomaticTrendLines(candles, reportedOptions).filter(
    (line) => line.kind === 'support',
  );
  const anchorDates = supports.map((line) =>
    line.anchorIndices.map((index) => isoDate(candles, index)).join(' '),
  );
  assert.ok(!anchorDates.includes('2024-08-05 2025-12-15'), anchorDates.join(', '));
});
