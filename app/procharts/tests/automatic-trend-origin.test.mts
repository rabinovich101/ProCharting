import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  calculateAutomaticTrendLines,
  type AutomaticTrendLineOptions,
  type Candle,
} from '../../../packages/scanner-core/src/indicators.ts';

const DAY_MS = 86_400_000;
const options: AutomaticTrendLineOptions = {
  pivotBars: 9,
  lookbackBars: 1500,
  minTouches: 3,
  maxLinesPerSide: 2,
  atrTolerance: 0.35,
};

const readFixture = (interval: '1d' | '1w'): Candle[] => {
  const fixture: { bars: Array<[number, number, number, number, number, number]> } = JSON.parse(
    readFileSync(
      new URL(
        `../../../docs/benchmarks/auto-trend-generalization-2026-09-12/fixtures/ADBE-${interval}.json`,
        import.meta.url,
      ),
      'utf8',
    ),
  );
  return fixture.bars.map(([time, open, high, low, close, volume]) => ({
    time,
    open,
    high,
    low,
    close,
    volume,
  }));
};

const daily = readFixture('1d');
const originIndex = 845;
const originPrice = 638.25;
// The frozen source has two snapshots of the September 8 trading day.
const distinctDaily = [
  ...new Map(daily.map((bar) => [Math.floor(bar.time / DAY_MS), bar])).values(),
];

const toWeekly = (candles: Candle[]): Candle[] => {
  const weeks = new Map<number, Candle>();
  for (const candle of candles) {
    const day = Math.floor(candle.time / DAY_MS) * DAY_MS;
    const monday = day - ((new Date(day).getUTCDay() + 6) % 7) * DAY_MS;
    const previous = weeks.get(monday);
    weeks.set(
      monday,
      previous
        ? {
            ...previous,
            high: Math.max(previous.high, candle.high),
            low: Math.min(previous.low, candle.low),
            close: candle.close,
            volume: previous.volume + candle.volume,
          }
        : { ...candle, time: monday },
    );
  }
  return [...weeks.values()];
};

test('ADBE daily resistance begins on the February 2024 move high with the most edge contacts', () => {
  assert.equal(daily.length, 1500);
  assert.equal(daily[originIndex].high, originPrice);
  const resistance = calculateAutomaticTrendLines(daily, options).filter(
    (line) => line.kind === 'resistance',
  );
  const primary = resistance[0];
  assert.ok(primary);
  assert.equal(primary.firstIndex, originIndex);
  assert.deepEqual(primary.anchorIndices, [originIndex, 1312]);
  assert.equal(primary.values[originIndex], originPrice);
  assert.ok(primary.values.slice(0, originIndex).every((value) => value === null));
  assert.equal(primary.touches, 4);
  assert.ok(Math.abs(primary.values.at(-1)! - 252.37598375079438) < 0.01);
  assert.ok(resistance.every((line) => line.touches <= primary.touches));

  const previousCyclePeak = daily.findIndex((bar) => bar.high > 699);
  assert.ok(previousCyclePeak >= 0 && previousCyclePeak < originIndex);
  assert.ok(resistance.every((line) => line.firstIndex !== previousCyclePeak));
});

test('mirroring the ADBE move preserves the origin and candle-edge contacts for support', () => {
  const mirrored = daily.map((candle) => ({
    ...candle,
    open: 1000 - candle.open,
    high: 1000 - candle.low,
    low: 1000 - candle.high,
    close: 1000 - candle.close,
  }));
  const support = calculateAutomaticTrendLines(mirrored, options).find(
    (line) => line.kind === 'support',
  );
  assert.ok(support);
  assert.equal(support.firstIndex, originIndex);
  assert.deepEqual(support.anchorIndices, [originIndex, 1312]);
  assert.equal(support.values[originIndex], 1000 - originPrice);
  assert.equal(support.touches, 4);
  assert.ok(Math.abs(support.values.at(-1)! - (1000 - 252.37598375079438)) < 0.01);
});

test('price scaling preserves the ADBE origin, anchor pair, and touches', () => {
  for (const scale of [0.01, 10]) {
    const scaled = daily.map((candle) => ({
      ...candle,
      open: candle.open * scale,
      high: candle.high * scale,
      low: candle.low * scale,
      close: candle.close * scale,
    }));
    const resistance = calculateAutomaticTrendLines(scaled, options).find(
      (line) => line.kind === 'resistance',
    );
    assert.ok(resistance);
    assert.equal(resistance.firstIndex, originIndex);
    assert.deepEqual(resistance.anchorIndices, [originIndex, 1312]);
    assert.equal(resistance.touches, 4);
    assert.ok(Math.abs(resistance.values[originIndex]! / scale - originPrice) < 1e-8);
  }
});

// A still-open breakout leaves the old move-origin path on the chart as what price broke, never
// as a boundary it is still respecting. Both fixtures sit above it, so every fit from the origin
// has to carry its break.
test('a still-open daily breakout keeps the old move-origin resistance only as broken', () => {
  const beforeReturn = daily.filter((bar) => bar.time < Date.UTC(2026, 8, 4));
  assert.equal(beforeReturn.at(-1)?.close, 285.75);
  const lines = calculateAutomaticTrendLines(beforeReturn, options);
  const fromOrigin = lines.filter(
    (line) => line.kind === 'resistance' && line.firstIndex === originIndex,
  );
  assert.ok(fromOrigin.every((line) => line.broken && line.breakIndex! > line.lastTouchIndex));
});

test('the stale August weekly fixture is still above the move-origin resistance', () => {
  const weekly = readFixture('1w');
  const weeklyOrigin = weekly.findIndex((bar) => bar.high === originPrice);
  assert.ok(weeklyOrigin >= 0);
  assert.ok(Math.abs(weekly.at(-1)!.close - 287.02) < 0.01);
  const lines = calculateAutomaticTrendLines(weekly, options);
  const fromOrigin = lines.filter(
    (line) => line.kind === 'resistance' && line.firstIndex === weeklyOrigin,
  );
  assert.ok(fromOrigin.every((line) => line.broken && line.breakIndex! > line.lastTouchIndex));
});

test('weekly bars including the September return retain the same major pivot high', () => {
  const weekly = toWeekly(distinctDaily);
  const weeklyOrigin = weekly.findIndex((bar) => bar.high === originPrice);
  assert.equal(weeklyOrigin, 175);
  assert.equal(weekly.at(-1)?.time, Date.UTC(2026, 8, 7));
  const resistance = calculateAutomaticTrendLines(weekly, options).find(
    (line) => line.kind === 'resistance',
  );
  assert.ok(resistance);
  assert.equal(resistance.firstIndex, weeklyOrigin);
  assert.deepEqual(resistance.anchorIndices, [weeklyOrigin, 272]);
  assert.ok(Math.abs(resistance.values[weeklyOrigin]! - originPrice) < 1e-8);
  assert.ok(resistance.touches >= 3);
  assert.ok(Math.abs(resistance.values.at(-1)! - 251.9258643081505) < 0.01);
});

test('daily recovery does not depend on counting two snapshots of the same trading day', () => {
  assert.equal(distinctDaily.length, daily.length - 1);
  const resistance = calculateAutomaticTrendLines(distinctDaily, options).find(
    (line) => line.kind === 'resistance',
  );
  assert.ok(resistance);
  assert.equal(resistance.firstIndex, originIndex);
  assert.deepEqual(resistance.anchorIndices, [originIndex, 1312]);
  assert.equal(resistance.values[originIndex], originPrice);
  assert.ok(Math.abs(resistance.values.at(-1)! - 252.96600518236812) < 0.01);
});
