// The S/R level maths behind the scanner's srResistanceDistance / srSupportDistance filters:
// the most recent confirmed pivot high and low of a series of daily bars.
//
// The decisive check is parity — the same bars are run through lib/scannerLevels.ts and
// through the chart's own `sr-breaks` indicator, and the scanner's level has to be the level
// the chart says is in force at the last bar. A scanner that quotes a different level from
// the chart the user then opens would be worse than no scanner at all.
//
// Separate from tests/scanner.test.mts because it reaches into lib/indicators.ts, whose
// extensionless imports are beyond Node's bare type stripping.
//
// Run: npx -y tsx tests/scanner-levels.test.mts

import assert from 'node:assert/strict';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  calculateAutomaticTrendLines,
  calculateVolumeSupportResistance,
  VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  computeIndicatorSeries,
  type Candle,
} from '../lib/indicators';
import {
  scannerLevelColumn,
  scannerTrendlineColumn,
  scannerTrendlinePreviousColumn,
  scannerVolumeLevelColumn,
  scannerVolumeLevelScoreColumn,
  scannerVolumeZoneColumn,
  scannerVolumeZoneScoreColumn,
} from '../lib/scanner';
import {
  requiredLevelBars,
  requiredVolumeLevelBars,
  scannerLevelValues,
  scannerVolumeLevelSnapshotValues,
  scannerVolumeLevelValues,
  scannerVolumeZoneSnapshotValues,
} from '../lib/scannerLevels';
import { aggregateSupportResistanceCandles } from '../../../packages/scanner-core/src/multi-timeframe-support-resistance.ts';
import { scannerTrendlineReadyColumn } from '../../../packages/scanner-core/src/query.ts';
import { requiredTrendlineBars, scannerTrendlineValues } from '../lib/scannerTrendlines';

/** The same seeded walk the indicator tests use, so both suites argue over the same shapes. */
const makeCandles = (count: number, seed = 42): Candle[] => {
  let state = seed >>> 0;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };

  const candles: Candle[] = [];
  let price = 1000;
  const start = Date.UTC(2024, 0, 1);

  for (let i = 0; i < count; i += 1) {
    const open = price;
    const drift = (rand() - 0.5) * 24;
    const closeValue = Math.max(50, open + drift);
    const high = Math.max(open, closeValue) + rand() * 9;
    const low = Math.max(10, Math.min(open, closeValue) - rand() * 9);
    const volume = 100 + rand() * 950;
    candles.push({ time: start + i * 86_400_000, open, high, low, close: closeValue, volume });
    price = closeValue;
  }

  return candles;
};

const chartLevels = (candles: Candle[], leftBars: number, rightBars: number) => {
  const computed = computeIndicatorSeries(
    {
      id: 'sr-breaks-parity',
      definitionId: 'sr-breaks',
      visible: true,
      settings: { period: leftBars, period2: rightBars, percent: 20, showBreaks: false },
    },
    candles,
  );
  // The drawn series is dragged back by rightBars + 1, so the level in force at the last bar
  // is the last one the chart actually draws.
  const lastDrawn = (values: Array<number | null>) => {
    for (let index = values.length - 1; index >= 0; index -= 1) {
      if (values[index] !== null) return values[index] as number;
    }
    return undefined;
  };
  return {
    resistance: lastDrawn(computed.lines[0].values),
    support: lastDrawn(computed.lines[1].values),
  };
};

// --- Parity with the chart, across several geometries and several histories -----------------

for (const [leftBars, rightBars] of [
  [15, 15],
  [5, 5],
  [3, 8],
  [20, 4],
] as const) {
  for (const count of [200, 350, 700]) {
    const candles = makeCandles(count, 42 + count);
    const highs = candles.map((candle) => candle.high);
    const lows = candles.map((candle) => candle.low);
    const scanner = scannerLevelValues(highs, lows, { leftBars, rightBars, timeframe: '1D' });
    const chart = chartLevels(candles, leftBars, rightBars);
    const where = `${leftBars}/${rightBars} over ${count} bars`;

    assert.equal(
      scanner[scannerLevelColumn('srResistanceDistance', leftBars, rightBars)],
      chart.resistance,
      `resistance matches the chart at ${where}`,
    );
    assert.equal(
      scanner[scannerLevelColumn('srSupportDistance', leftBars, rightBars)],
      chart.support,
      `support matches the chart at ${where}`,
    );
  }
}

// --- S/R Vol parity: nearest level on each side from the built-in defaults, per tier -------

/** Every zone the chart drew, with the strength its label carries (`S7· DWM` is a 7). */
const chartVolumeZones = (daily: Candle[], chart: Candle[]) => {
  const computed = computeIndicatorSeries(
    {
      id: 'sr-volume-parity',
      definitionId: 'sr-volume',
      visible: true,
      settings: {},
    },
    chart,
    {
      supportResistanceSources: {
        '1D': daily,
        '1W': aggregateSupportResistanceCandles(daily, '1W'),
        '1M': aggregateSupportResistanceCandles(daily, '1M'),
      },
      timeframe: '1d',
      live: true,
    },
  );
  const finalValue = (values: Array<number | null>) => {
    for (let index = values.length - 1; index >= 0; index -= 1) {
      if (values[index] !== null) return values[index] as number;
    }
    return undefined;
  };
  const levels = (side: 'R' | 'S') =>
    computed.lines
      .filter((line) => line.label.startsWith(side))
      .map((line) => ({
        price: finalValue(line.values),
        score: Number(line.label.match(/^[RS](\d+)/)?.[1]),
      }))
      .filter((level): level is { price: number; score: number } => level.price !== undefined);
  const strongest = (side: 'R' | 'S') =>
    levels(side).reduce<{ price: number; score: number } | undefined>(
      (best, level) =>
        best === undefined ||
        level.score > best.score ||
        (level.score === best.score &&
          (side === 'R' ? level.price < best.price : level.price > best.price))
          ? level
          : best,
      undefined,
    );
  return { resistance: strongest('R'), support: strongest('S') };
};

// The scanner's stored zone is exactly the zone the chart draws, and the chart draws the same
// zone whatever timeframe it is on -- which is the point of anchoring both to the daily history.
for (const count of [450, 700, 1500]) {
  const daily = makeCandles(count, 314 + count);
  const zones = scannerVolumeZoneSnapshotValues(daily);
  const where = `over ${count} daily bars`;
  for (const [side, field] of [
    ['R', 'srVolumeResistanceDistance'],
    ['S', 'srVolumeSupportDistance'],
  ] as const) {
    const chart = chartVolumeZones(daily, daily)[
      side === 'R' ? 'resistance' : 'support'
    ];
    assert.equal(
      zones[scannerVolumeZoneColumn(field)],
      chart?.price,
      `the stored strongest ${side === 'R' ? 'resistance' : 'support'} is the chart's ${where}`,
    );
    assert.equal(
      zones[scannerVolumeZoneScoreColumn(field)],
      chart?.score,
      `its strength matches the chart's label ${where}`,
    );
  }

  // The same zones on a weekly and on an hourly chart, because neither is what they are made of.
  const asDrawn = (chart: Candle[]) =>
    chartVolumeZones(daily, chart).support?.price ?? null;
  assert.equal(
    asDrawn(aggregateSupportResistanceCandles(daily, '1W')),
    asDrawn(daily),
    `the weekly chart draws the daily chart's zones ${where}`,
  );
  assert.equal(
    asDrawn(aggregateSupportResistanceCandles(daily, '1M')),
    asDrawn(daily),
    `the monthly chart draws them too ${where}`,
  );

  // The per-tier keys are still written, unchanged, so a reader on an older compatible row keeps
  // answering through the rebuild. They stay the maths they always were.
  const snapshot = scannerVolumeLevelSnapshotValues(daily);
  for (const tier of ['1D', '1W', '1M'] as const) {
    const tierLevels = calculateVolumeSupportResistance(
      aggregateSupportResistanceCandles(daily, tier),
      {
        pivotBars: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.pivotBars,
        mergePercent: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.mergePercent,
        maxLevels: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.maxLevels,
        minScore: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.minScore,
        lookbackBars: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.lookbackBars,
        fibWeight: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.fibWeightPercent / 100,
      },
    );
    const nearestOf = (kind: 'resistance' | 'support') =>
      tierLevels
        .filter((level) => level.kind === kind)
        .reduce<(typeof tierLevels)[number] | undefined>(
          (closest, level) =>
            closest === undefined ||
            (kind === 'resistance' ? level.price < closest.price : level.price > closest.price)
              ? level
              : closest,
          undefined,
        );
    assert.equal(
      snapshot[scannerVolumeLevelColumn('srVolumeSupportDistance', tier)],
      nearestOf('support')?.price,
      `the legacy ${tier} support key is untouched ${where}`,
    );
    assert.equal(
      snapshot[scannerVolumeLevelScoreColumn('srVolumeSupportDistance', tier)],
      nearestOf('support')?.score,
      `the legacy ${tier} support score is untouched ${where}`,
    );
  }

  if (count === 450) {
    assert.ok(
      Object.keys(snapshot).every((key) => !key.endsWith('@M')),
      'a history too short for a monthly pivot yields no monthly tier',
    );
  }
  if (count === 1500) {
    assert.ok(
      Object.keys(snapshot).some((key) => key.endsWith('@M')),
      'a long history yields a monthly tier',
    );
  }
}

const weeklyVolumeCandles = makeCandles(450, 901);
const weeklyVolume = scannerVolumeLevelValues(weeklyVolumeCandles, { timeframe: '1W' });
assert.ok(
  Object.keys(weeklyVolume).length > 0 &&
    Object.keys(weeklyVolume).every((key) => key.endsWith('@W')),
  'S/R Vol values remain isolated by tier',
);
assert.equal(requiredVolumeLevelBars([]), 0);
assert.equal(requiredVolumeLevelBars([{ timeframe: '1D' }]), 400);
assert.equal(
  requiredVolumeLevelBars([{ timeframe: '1D' }, { timeframe: '1W' }]),
  400,
  'each timeframe uses the same shared default lookback budget',
);

// --- The lag, spelled out on a hand-built series --------------------------------------------

// A single spike at index 5, with 2 bars either side. The pivot is knowable at bar 7 and the
// [1] delays it to bar 8, so a series ending at bar 7 must still report nothing.
const spike = (length: number, peakIndex: number) => {
  const highs = Array.from({ length }, (_, index) => (index === peakIndex ? 200 : 100));
  const lows = Array.from({ length }, (_, index) => (index === peakIndex ? 190 : 90 + index * 0.01));
  return { highs, lows };
};

const tooEarly = spike(8, 5);
assert.equal(
  scannerLevelValues(tooEarly.highs, tooEarly.lows, { leftBars: 2, rightBars: 2, timeframe: '1D' })[
    scannerLevelColumn('srResistanceDistance', 2, 2)
  ],
  undefined,
  'a pivot the chart cannot draw yet is not a level',
);

const justInTime = spike(9, 5);
assert.equal(
  scannerLevelValues(justInTime.highs, justInTime.lows, { leftBars: 2, rightBars: 2, timeframe: '1D' })[
    scannerLevelColumn('srResistanceDistance', 2, 2)
  ],
  200,
  'one bar later the same pivot is the level in force',
);

// Nothing at all to work with: the filter gets no value rather than a level off a short window.
assert.deepEqual(
  scannerLevelValues([100, 101, 102], [90, 91, 92], { leftBars: 15, rightBars: 15, timeframe: '1D' }),
  {},
  'a history shorter than one pivot window yields nothing',
);

// A monotonic ramp confirms nothing at all: a pivot needs to be the extreme of its whole
// window, and on a straight line the bars on one side always beat it.
const rampHighs = Array.from({ length: 60 }, (_, index) => 100 + index);
const rampLows = rampHighs.map((value) => value - 5);
assert.deepEqual(
  scannerLevelValues(rampHighs, rampLows, { leftBars: 3, rightBars: 3, timeframe: '1D' }),
  {},
  'a series that only rises confirms neither level',
);

// A V turns once, which is a pivot low and nothing else — so the two sides genuinely come
// apart: support is the trough, resistance never confirms.
const vHighs = Array.from({ length: 60 }, (_, index) => 100 + Math.abs(index - 29));
const vLows = vHighs.map((value) => value - 5);
const vLevels = scannerLevelValues(vHighs, vLows, { leftBars: 3, rightBars: 3, timeframe: '1D' });
assert.equal(
  vLevels[scannerLevelColumn('srSupportDistance', 3, 3)],
  95,
  'the trough of a V is the support in force',
);
assert.equal(
  vLevels[scannerLevelColumn('srResistanceDistance', 3, 3)],
  undefined,
  'and a V never confirms a resistance',
);

// --- The timeframe is part of the answer -----------------------------------------------------

// The same series read as weekly bars is a different question from the same series read as
// daily ones, so the values have to land under keys that cannot be confused.
const weekly = scannerLevelValues(vHighs, vLows, { leftBars: 3, rightBars: 3, timeframe: '1W' });
assert.deepEqual(Object.keys(weekly), ['SRS@3:3|1W']);
assert.equal(weekly['SRS@3:3|1W'], 95);
assert.equal(weekly['SRS@3:3'], undefined, 'a weekly level never answers to the daily key');

// --- The bar budget ------------------------------------------------------------------------

assert.equal(requiredLevelBars([]), 0);
assert.equal(requiredLevelBars([{ leftBars: 15, rightBars: 15, timeframe: '1D' }]), 196);
assert.equal(
  requiredLevelBars([
    { leftBars: 5, rightBars: 5, timeframe: '1D' },
    { leftBars: 15, rightBars: 15, timeframe: '1D' },
  ]),
  196,
  'the widest geometry sizes the fetch',
);
assert.equal(
  requiredLevelBars([{ leftBars: 100, rightBars: 100, timeframe: '1D' }]),
  1_216,
  'and the widest geometry the scanner offers still fits under the store ceiling',
);

// --- Auto Trend Lines parity: the nearest line on each side ---------------------------------

// The chart draws the same geometry the scanner measures against, so the two have to agree bar
// for bar. Unlike the horizontal families a trend line can sit either side of price, so "nearest"
// is nearest in absolute terms, not the lowest resistance.
//
// The one place the two part company is a broken structure: the chart keeps it on screen because
// the exit is what a reader is looking at, while `scannerTrendlineValues` drops it before any
// column is written, because a break screen is asking which level is in force now. So the level
// to compare against is the nearest *retained* line, and a nearer broken one is the case that
// proves the rule rather than a disagreement — `drawnResistance` / `drawnSupport` carry it.
//
// The chart's own line objects have no broken flag, because the chart draws both kinds the same
// way. `computeIndicatorSeries` maps the detector's lines one for one and in order, so the flag
// comes from running the detector directly and pairing by index; asserting each drawn last value
// against its detector projection is what keeps that pairing honest, and proves both calls
// resolved the same options. That pairing is an assumption about the chart, asserted on purpose:
// if the chart ever starts filtering, reordering or truncating a detected line, it fails here,
// loudly, rather than quietly comparing the scanner against the wrong line.
const chartTrendlines = (candles: Candle[], where: string) => {
  const computed = computeIndicatorSeries(
    {
      id: 'auto-trendlines-parity',
      definitionId: 'auto-trend-lines',
      visible: true,
      settings: {},
    },
    candles,
  );
  const detected = calculateAutomaticTrendLines(candles, AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS);
  const drawn = computed.lines ?? [];
  assert.equal(drawn.length, detected.length, `the chart draws every detected line at ${where}`);

  const lastIndex = candles.length - 1;
  const lastClose = candles[lastIndex]!.close;
  const paired = detected.map((line, index) => {
    const series = drawn[index]!;
    const value = series.values[series.values.length - 1];
    assert.equal(
      series.label?.startsWith(line.kind === 'resistance' ? 'R' : 'S'),
      true,
      `drawn line ${index} keeps the detector's side at ${where}`,
    );
    assert.equal(
      value,
      line.intercept + line.slope * lastIndex,
      `drawn line ${index} is the detector's own line at ${where}`,
    );
    return { line, value };
  });

  const nearest = (kind: 'resistance' | 'support', retainedOnly: boolean) => {
    const values = paired
      .filter(({ line }) => line.kind === kind && (!retainedOnly || !line.broken))
      .map(({ value }) => value)
      .filter((value): value is number => typeof value === 'number');
    if (values.length === 0) return undefined;
    return values.reduce((best, value) =>
      Math.abs(lastClose - value) < Math.abs(lastClose - best) ? value : best,
    );
  };
  return {
    resistance: nearest('resistance', true),
    support: nearest('support', true),
    // What a reader sees, broken structures included. The scanner deliberately quotes neither.
    drawnResistance: nearest('resistance', false),
    drawnSupport: nearest('support', false),
  };
};

let trendlineParityLines = 0;
let trendlineBrokenNearer = 0;
// Seeds 1, 5 and 9 join the original three because they are where a broken line lands nearer
// than the retained one — the case `trendlineBrokenNearer` below insists on reaching. Across the
// walk four combos reach it; on the original three seeds only 300/1234 did, so the rule rested
// on a single shape of random walk.
for (const count of [300, 500, 850]) {
  for (const seed of [42, 777, 1234, 1, 5, 9]) {
    const candles = makeCandles(count, seed + count);
    const where = `${count} bars, seed ${seed}`;
    const scanner = scannerTrendlineValues(candles, { timeframe: '1D' });
    const chart = chartTrendlines(candles, where);

    assert.equal(
      scanner[scannerTrendlineColumn('trendlineResistanceDistance')],
      chart.resistance,
      `nearest resistance trend line matches the chart over ${where}`,
    );
    assert.equal(
      scanner[scannerTrendlineColumn('trendlineSupportDistance')],
      chart.support,
      `nearest support trend line matches the chart over ${where}`,
    );
    if (chart.resistance !== undefined) trendlineParityLines += 1;
    if (chart.support !== undefined) trendlineParityLines += 1;
    // A broken line nearer than the retained one is the divergence itself. The two assertions
    // above have just proved the scanner quoted the retained line anyway; count it so the walk
    // can insist the corpus actually reaches this case.
    if (chart.drawnResistance !== chart.resistance) trendlineBrokenNearer += 1;
    if (chart.drawnSupport !== chart.support) trendlineBrokenNearer += 1;

    // The previous-bar companion is only meaningful beside its level, and is a difference from
    // the close rather than a level — checking both keeps a future refactor from swapping them.
    for (const [field, level] of [
      ['trendlineResistanceDistance', chart.resistance],
      ['trendlineSupportDistance', chart.support],
    ] as const) {
      const previous = scanner[scannerTrendlinePreviousColumn(field)];
      if (level === undefined) {
        assert.equal(previous, undefined, `no line means no previous difference at ${where}`);
        continue;
      }
      assert.ok(
        typeof previous === 'number' && Number.isFinite(previous),
        `a drawn ${field} carries its previous-bar difference at ${where}`,
      );
    }
  }
}
assert.ok(
  trendlineParityLines >= 6,
  `the parity walk has to actually draw lines, not agree on nothing (drew ${trendlineParityLines})`,
);
assert.ok(
  trendlineBrokenNearer >= 3,
  'the parity walk has to reach a nearer broken line on several shapes, or the rule that the ' +
    'scanner skips one is asserted against nothing and one detector tweak silently retires it ' +
    `(reached ${trendlineBrokenNearer})`,
);

// The previous-bar difference is `close − line` one bar back, on the very line that was quoted.
const trendlineSeries = makeCandles(500, 777 + 500);
const trendlineValues = scannerTrendlineValues(trendlineSeries, { timeframe: '1D' });
const resistanceNow = trendlineValues[scannerTrendlineColumn('trendlineResistanceDistance')];
const resistanceBefore = trendlineValues[scannerTrendlinePreviousColumn('trendlineResistanceDistance')];
if (resistanceNow !== undefined && resistanceBefore !== undefined) {
  const chartLines = computeIndicatorSeries(
    { id: 'atl-prev', definitionId: 'auto-trend-lines', visible: true, settings: {} },
    trendlineSeries,
  );
  const quoted = (chartLines.lines ?? []).find(
    (line) => line.values[line.values.length - 1] === resistanceNow,
  );
  assert.ok(quoted, 'the quoted level belongs to a line the chart draws');
  const previousLevel = quoted!.values[quoted!.values.length - 2] as number;
  const previousClose = trendlineSeries[trendlineSeries.length - 2]!.close;
  assert.ok(
    Math.abs(resistanceBefore - (previousClose - previousLevel)) < 1e-9,
    'the previous-bar difference is close − line on the same line',
  );
}

// A trend line read on weekly bars is a different question, so its keys cannot answer the
// daily ones — the same isolation the S/R families rely on.
const weeklyTrendline = scannerTrendlineValues(makeCandles(500, 555), { timeframe: '1W' });
assert.ok(
  Object.keys(weeklyTrendline).every((key) => key.endsWith('|1W')),
  'Auto Trend Line values remain isolated by timeframe',
);
assert.equal(weeklyTrendline['ATLR'], undefined, 'a weekly line never answers to the daily key');

// Too short to hold a pivot window, and a single bar: neither guesses a line. Both still come
// back marked searched, because a scan reads a missing ready marker as "not computed yet" — a
// stock listed yesterday would otherwise stay unmarked forever and report every scan incomplete.
const searchedOnly = { [scannerTrendlineReadyColumn('1D')]: 1 };
assert.deepEqual(scannerTrendlineValues(makeCandles(20, 9), { timeframe: '1D' }), searchedOnly);
assert.deepEqual(scannerTrendlineValues(makeCandles(1, 9), { timeframe: '1D' }), searchedOnly);

assert.equal(requiredTrendlineBars([]), 0);
assert.equal(
  requiredTrendlineBars([{ timeframe: '1D' }]),
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.lookbackBars + 100,
  'the fetch covers the indicator lookback plus an ATR warm-up',
);
assert.equal(
  requiredTrendlineBars([{ timeframe: '1D' }, { timeframe: '1W' }]),
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.lookbackBars + 100,
  'and every timeframe shares that one budget',
);

// --- Cost: one symbol's detection has to stay affordable across a whole scan -----------------

// A scan resolves up to SCANNER_MAX_SLOPE_SYMBOLS (600) symbols, so anything above a few tens of
// milliseconds per symbol would make a trend-line filter unusable. The bound is deliberately
// loose — it is a guard against the pathological case returning, not a benchmark.
const costCandles = makeCandles(AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.lookbackBars + 100, 2_024);
scannerTrendlineValues(costCandles, { timeframe: '1D' });
const costStart = performance.now();
const COST_RUNS = 5;
for (let run = 0; run < COST_RUNS; run += 1) {
  calculateAutomaticTrendLines(costCandles, AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS);
}
const costPerSymbol = (performance.now() - costStart) / COST_RUNS;
assert.ok(
  costPerSymbol < 120,
  `trend-line detection stays affordable per symbol (took ${costPerSymbol.toFixed(1)}ms)`,
);

console.log(
  `Scanner S/R level maths passed (trend-line detection ${costPerSymbol.toFixed(1)}ms/symbol)`,
);
