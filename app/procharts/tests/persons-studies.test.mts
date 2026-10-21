// John Person's PMC and PPS against thinkorswim's own SKHY 1D chart (fixture), plus the alignment,
// gap and warm-up rules the fixture cannot reach.
//
// Run: npx -y tsx --test tests/persons-studies.test.mts

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  alignBenchmarkCloses,
  calculatePersonsMarketCatcher,
  calculatePersonsPivotStudy,
} from '../../../packages/scanner-core/src/persons-studies.ts';
import {
  computeIndicatorSeries,
  getIndicatorColorLabel,
  getIndicatorDefinition,
  getIndicatorLegendSuffix,
  getIndicatorSettingLabel,
  type Candle,
  type IndicatorSeriesContext,
} from '../lib/indicators.ts';

type BarRow = [number, number, number, number, number, number];
type Stage = 'outperforming' | 'weakening' | 'lagging' | 'improving';

interface ThinkorswimFixture {
  skhy: BarRow[];
  spy: BarRow[];
  thinkorswim: {
    pmcLegend: { diff: number; average: number };
    ppsLegend: { slow: number; fast: number };
    pmcFirstPlottedIndex: number;
    ppsFirstPlottedIndex: number;
    pmcHistogramStages: Record<string, Stage>;
    pmcAverageSegments: Record<string, 'rising' | 'falling'>;
    ppsArrows: Array<{ index: number; direction: 'buy' | 'sell' }>;
    ppsAxisBubbles: { buySignal: number; sellSignal: number };
  };
}

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/thinkorswim-persons-skhy-1d.json', import.meta.url), 'utf8'),
) as ThinkorswimFixture;

const toCandles = (rows: BarRow[]): Candle[] =>
  rows.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));

const skhy = toCandles(fixture.skhy);
const spy = toCandles(fixture.spy);
const lastIndex = skhy.length - 1;
const tos = fixture.thinkorswim;

const compute = (definitionId: string, candles: Candle[], context?: IndicatorSeriesContext) => {
  const definition = getIndicatorDefinition(definitionId);
  return computeIndicatorSeries(
    { id: `${definitionId}-test`, definitionId, visible: true, settings: { ...definition.defaults } },
    candles,
    context,
  );
};

const pmcDefaults = getIndicatorDefinition('pmc').defaults;
const stageColors: Record<Stage, string | undefined> = {
  outperforming: pmcDefaults.color,
  weakening: pmcDefaults.secondaryColor,
  lagging: pmcDefaults.tertiaryColor,
  improving: pmcDefaults.quaternaryColor,
};

const hourlyCandles = (closes: number[], start = Date.UTC(2026, 0, 5, 14, 30)): Candle[] =>
  closes.map((close, index) => ({
    time: start + index * 3_600_000,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1,
  }));

test('PMC on SKHY matches thinkorswim: legend values, first bar, every stage and segment colour', () => {
  const pmc = compute('pmc', skhy, { timeframe: '1d', benchmarkCandles: spy });
  const diff = pmc.histogram ?? [];
  const average = pmc.lines[0]!;

  // thinkorswim prints four decimals.
  assert.equal(diff[lastIndex]!.toFixed(4), tos.pmcLegend.diff.toFixed(4));
  assert.equal(average.values[lastIndex]!.toFixed(4), tos.pmcLegend.average.toFixed(4));

  diff.forEach((value, index) => {
    const isPlotted = index >= tos.pmcFirstPlottedIndex;
    assert.equal(value !== null, isPlotted, `Diff on bar ${index}`);
    assert.equal(average.values[index] !== null, isPlotted, `DiffMA on bar ${index}`);
  });

  for (const [index, stage] of Object.entries(tos.pmcHistogramStages)) {
    assert.equal(pmc.histogramColors?.[Number(index)], stageColors[stage], `stage on bar ${index}`);
  }
  for (const [index, direction] of Object.entries(tos.pmcAverageSegments)) {
    const expected = direction === 'rising' ? pmcDefaults.quinaryColor : pmcDefaults.senaryColor;
    assert.equal(average.colors?.[Number(index)], expected, `DiffMA segment into bar ${index}`);
  }
  assert.equal(average.joinColorChanges, true);
});

test('PPS on SKHY matches thinkorswim: legend values, first bar, all 11 arrows and their prices', () => {
  const pps = compute('pps', skhy);
  const [slow, fast] = pps.lines;

  assert.equal(slow!.values[lastIndex]!.toFixed(2), tos.ppsLegend.slow.toFixed(2));
  assert.equal(fast!.values[lastIndex]!.toFixed(2), tos.ppsLegend.fast.toFixed(2));
  slow!.values.forEach((value, index) => {
    assert.equal(value !== null, index >= tos.ppsFirstPlottedIndex, `slowAvg on bar ${index}`);
    assert.equal(fast!.values[index] !== null, index >= tos.ppsFirstPlottedIndex, `fastAvg on bar ${index}`);
  });

  const arrows = (pps.markers ?? []).map((marker) => ({
    index: marker.index,
    direction: marker.shape === 'arrowUp' ? 'buy' : 'sell',
  }));
  assert.deepEqual(arrows, tos.ppsArrows);

  // thinkorswim's price-axis bubbles show the last BuySignal and SellSignal values.
  const lastBuy = (pps.markers ?? []).filter((marker) => marker.shape === 'arrowUp').at(-1);
  const lastSell = (pps.markers ?? []).filter((marker) => marker.shape === 'arrowDown').at(-1);
  assert.equal(lastBuy?.price, tos.ppsAxisBubbles.buySignal);
  assert.equal(lastBuy?.position, 'below');
  assert.equal(lastSell?.price, tos.ppsAxisBubbles.sellSignal);
  assert.equal(lastSell?.position, 'above');
});

test('PMC without benchmark bars paints the no-data pane rather than zeros', () => {
  assert.equal(compute('pmc', skhy, { timeframe: '1d' }).noData, true);
  assert.equal(compute('pmc', skhy, { timeframe: '1d', benchmarkCandles: [] }).noData, true);
});

test('PMC is the percent-change difference with an average seeded on the first Diff', () => {
  const closes = [100, 102, 101, 105, 110, 108, 115];
  const benchmark = [50, 50.5, 51, 50, 52, 53, 52.5];
  const { diff, average } = calculatePersonsMarketCatcher(closes, benchmark, 2, 3);
  const expectedDiff = closes.map((close, index) =>
    index < 2 ? null : 100 * (close / closes[index - 2]! - 1) - 100 * (benchmark[index]! / benchmark[index - 2]! - 1),
  );

  // The first Diff (bar 2) seeds the average and is not drawn.
  assert.equal(diff[2], null);
  assert.equal(average[2], null);
  let expectedAverage = expectedDiff[2]!;
  for (let index = 3; index < closes.length; index += 1) {
    expectedAverage += 0.5 * (expectedDiff[index]! - expectedAverage);
    assert.ok(Math.abs(diff[index]! - expectedDiff[index]!) < 1e-12, `Diff on bar ${index}`);
    assert.ok(Math.abs(average[index]! - expectedAverage) < 1e-12, `DiffMA on bar ${index}`);
  }
});

test('PMC leaves a gap where the benchmark has no bar and resumes the average after it', () => {
  const closes = [100, 101, 102, 103, 104, 105, 106, 107];
  const full = [200, 201, 199, 202, 203, 204, 202, 205];
  const gapped = full.map((value, index) => (index === 5 ? null : value));
  const complete = calculatePersonsMarketCatcher(closes, full, 2, 3);
  const withGap = calculatePersonsMarketCatcher(closes, gapped, 2, 3);

  // Bar 5 is missing, and bar 7 reads it as its base.
  assert.equal(withGap.diff[5], null);
  assert.equal(withGap.diff[7], null);
  assert.equal(withGap.average[5], null);
  assert.equal(withGap.diff[6], complete.diff[6]);
  // The average skips the gap instead of restarting.
  const resumed = withGap.average[4]! + 0.5 * (complete.diff[6]! - withGap.average[4]!);
  assert.ok(Math.abs(withGap.average[6]! - resumed) < 1e-12);
});

test('benchmark alignment: daily bars by UTC date, intraday by the newest bar since the previous one', () => {
  const day = (date: string, hour = 0, minute = 0) =>
    Date.parse(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);
  const bar = (time: number, close: number): Candle => ({ time, open: close, high: close, low: close, close, volume: 1 });

  // A crypto day opens at 00:00Z, the stock session bar for the same date at 13:30Z.
  const cryptoDays = ['2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19'].map((date, index) =>
    bar(day(date), 10 + index),
  );
  const spyDays = [bar(day('2026-10-16', 13, 30), 700), bar(day('2026-10-19', 13, 30), 710)];
  assert.deepEqual(alignBenchmarkCloses(cryptoDays, spyDays, '1d'), [700, null, null, 710]);

  // A crypto 14:00 hour reads the 13:30 stock hour opened inside it; after the close nothing.
  const cryptoHours = [13, 14, 15, 20, 21].map((hour, index) => bar(day('2026-10-16', hour), index));
  const spyHours = [13, 14, 15, 19].map((hour, index) => bar(day('2026-10-16', hour, 30), 600 + index));
  assert.deepEqual(alignBenchmarkCloses(cryptoHours, spyHours, '1h'), [null, 600, 601, 603, null]);

  // The same session clock matches bar for bar.
  const stockHours = hourlyCandles([1, 2, 3]);
  const benchmarkHours = hourlyCandles([7, 8, 9]);
  assert.deepEqual(alignBenchmarkCloses(stockHours, benchmarkHours, '1h'), [7, 8, 9]);
});

test('PPS starts both averages on the bar the longer one first exists', () => {
  const candles = hourlyCandles(Array.from({ length: 30 }, (_, index) => 100 + Math.sin(index) * 5));
  const study = calculatePersonsPivotStudy(candles, 4, 7);
  assert.deepEqual(
    study.fast.slice(0, 7).map((value) => value !== null),
    [false, false, false, false, false, false, true],
  );
  const reversed = calculatePersonsPivotStudy(candles, 9, 3);
  assert.equal(reversed.fast[7], null);
  assert.equal(reversed.slow[7], null);
  assert.notEqual(reversed.fast[8], null);
  assert.notEqual(reversed.slow[8], null);
});

test('legend inputs and dialog labels', () => {
  assert.equal(getIndicatorLegendSuffix(getIndicatorDefinition('pmc'), {}), 'SPY 20 7');
  assert.equal(getIndicatorLegendSuffix(getIndicatorDefinition('pps'), {}), '4 7');
  assert.equal(getIndicatorSettingLabel('pmc', 'signalPeriod'), 'Average length');
  assert.equal(getIndicatorSettingLabel('pps', 'period2'), 'Slow length');
  assert.equal(getIndicatorColorLabel('pmc', 'quaternaryColor'), 'Improving');
  assert.equal(getIndicatorColorLabel('pps', 'quaternaryColor'), 'Sell signal');
});
